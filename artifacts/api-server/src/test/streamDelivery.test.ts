import assert from "node:assert/strict";
import { before, mock, test, type TestContext } from "node:test";
import { ASK_AGAIN, SIGNALS_ASK_EVERY_MS, streamDelivery, type StreamVerdict } from "../lib/streamDelivery.js";
import { PendingStreamWrite, publishToUsers, publishToUsersLocal, subscribe, type TelegraphEvent } from "../lib/telegraphEvents.js";
import { awaitLoggerTransportReady } from "./helpers/loggerTransportReady.js";

before(async () => { await awaitLoggerTransportReady(); }); // some tests below mock setTimeout

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function harness() {
  const sent: string[] = [], ends: string[] = [];
  const checks: Array<(answer: StreamVerdict) => void> = [];
  let buffered = 0;
  const queue = streamDelivery({
    check: () => new Promise(resolve => checks.push(resolve)),
    closed: () => false, write: wire => { sent.push(wire); },
    end: reason => { ends.push(reason); }, bufferedBytes: () => buffered,
  });
  return { sent, ends, checks, ...queue, setBuffered(n: number) { buffered = n; } };
}

test("replay frames and resume marker are ordered, arrivals wait for a separate verdict", async () => {
  const h = harness();
  const replay = Array.from({ length: 200 }, (_, i) => String(i)).concat("resumed");
  const sent = Promise.all(replay.map(wire => h.enqueue(wire)));
  await flush();
  const delayed = h.enqueue("live");
  assert.deepEqual(h.sent, []);
  assert.equal(h.checks.length, 1);
  h.checks[0]!("ok");
  assert.ok((await sent).every(Boolean));
  assert.deepEqual(h.sent, replay);
  assert.equal(h.checks.length, 2);
  h.checks[1]!("refused");
  assert.equal(await delayed, false);
  assert.deepEqual(h.sent, replay);
  assert.deepEqual(h.ends, ["refused"]);
});

for (const verdict of ["refused","expired"] as const) {
  test(verdict + " suppresses a pending replay and every subsequent event", async () => {
    const h = harness();
    const replay = h.enqueue("message.created");
    await flush();
    const live = h.enqueue("typing.started");
    h.checks[0]!(verdict);
    assert.deepEqual(await Promise.all([replay,live,h.enqueue("other")]), [false,false,false]);
    assert.deepEqual(h.sent, []);
    assert.deepEqual(h.ends, [verdict]);
  });
}

/** The clock of this test, and a pause after a missing answer that is always the longest one. */
function clock(t: TestContext, random = 1) {
  t.mock.method(Math, "random", () => random);
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2027-01-01T12:00:00Z") });
  t.after(() => mock.timers.reset());
  return async (ms: number) => { mock.timers.tick(ms); await flush(); };
}

test("a missing answer keeps what waits; the next answer lets it through in order, with what came meanwhile", async (t) => {
  const pass = clock(t), h = harness();
  const first = h.enqueue("message 1");
  await flush();
  h.checks[0]!("unanswered"); await flush();
  const second = h.enqueue("message 2");
  await pass(1_999);
  assert.deepEqual([h.checks.length, h.sent, h.ends], [1, [], []], "nothing is sent without an answer, and a new message does not cut the pause short");
  await pass(1);
  assert.equal(h.checks.length, 2);
  const third = h.enqueue("message 3");
  h.checks[1]!("ok");
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.deepEqual(h.sent, ["message 1", "message 2"], "one question for both, and none of it counts for what came after it was asked");
  await flush();
  h.checks[2]!("ok");
  assert.equal(await third, true);
  assert.deepEqual([h.sent, h.ends], [["message 1", "message 2", "message 3"], []]);
});

test("no answer at all: asked again a limited number of times, then closed without a claim", async (t) => {
  const pass = clock(t), h = harness();
  const waiting = h.enqueue("message.created");
  await flush();
  for (let missed = 0; missed < ASK_AGAIN; missed++) {
    h.checks[missed]!("unanswered"); await flush();
    assert.deepEqual([h.ends, h.checks.length], [[], missed + 1]);
    await pass(2_000);
  }
  const live = h.enqueue("typing.started", true);
  h.checks[ASK_AGAIN]!("unanswered");
  assert.deepEqual(await Promise.all([waiting, live, h.enqueue("other")]), [false, false, false]);
  await pass(60_000);
  assert.deepEqual([h.sent, h.ends, h.checks.length], [[], ["unanswered"], ASK_AGAIN + 1]);
});

for (const verdict of ["refused", "expired"] as const) test(`a clear answer after a missing one counts at once: ${verdict}, and nothing is delivered`, async (t) => {
  const pass = clock(t, 0), h = harness();
  const waiting = h.enqueue("message.created");
  await flush();
  h.checks[0]!("unanswered"); await flush();
  await pass(299); assert.equal(h.checks.length, 1);
  await pass(1); assert.equal(h.checks.length, 2, "the shortest pause");
  h.checks[1]!(verdict);
  assert.equal(await waiting, false);
  await pass(60_000);
  assert.deepEqual([h.sent, h.ends, h.checks.length], [[], [verdict], 2]);
});

test("signals share a question: five in a row ask twice, and all arrive in order", async (t) => {
  const pass = clock(t), h = harness();
  const signals = [h.enqueue("typing 1", true)];
  await flush(); h.checks[0]!("ok"); await flush();
  assert.deepEqual(h.sent, ["typing 1"], "the first one waits for nothing but its answer");
  for (let n = 2; n <= 5; n++) { signals.push(h.enqueue(`typing ${n}`, true)); await pass(20); }
  await pass(SIGNALS_ASK_EVERY_MS - 81);
  assert.equal(h.checks.length, 1);
  await pass(1);
  assert.equal(h.checks.length, 2, "asked after the last of them, a second after the question before");
  h.checks[1]!("ok");
  assert.ok((await Promise.all(signals)).every(Boolean));
  assert.deepEqual(h.sent, ["typing 1", "typing 2", "typing 3", "typing 4", "typing 5"]);
});

test("signals that wait share no answer from before a sign-out", async (t) => {
  const pass = clock(t), h = harness();
  void h.enqueue("typing 1", true); await flush(); h.checks[0]!("ok"); await flush();
  const late = h.enqueue("typing 2", true);
  await pass(SIGNALS_ASK_EVERY_MS);
  h.checks[1]!("refused");
  assert.equal(await late, false);
  assert.deepEqual([h.sent, h.ends], [["typing 1"], ["refused"]]);
});

test("a message does not wait for the signals before it, and takes them along in their place", async (t) => {
  clock(t); const h = harness();
  void h.enqueue("typing", true); await flush(); h.checks[0]!("ok"); await flush();
  const both = [h.enqueue("stopped", true)]; await flush();
  assert.equal(h.checks.length, 1);
  both.push(h.enqueue("message")); await flush();
  assert.equal(h.checks.length, 2, "asked at once");
  h.checks[1]!("ok");
  assert.deepEqual(await Promise.all(both), [true, true]);
  assert.deepEqual(h.sent, ["typing", "stopped", "message"]);
});

for (const waits of ["signals", "a missing answer"]) test(`a connection that ends while ${waits} wait asks nothing more`, async (t) => {
  const pass = clock(t), h = harness();
  void h.enqueue("typing 1", true); await flush(); h.checks[0]!(waits === "signals" ? "ok" : "unanswered"); await flush();
  const late = h.enqueue("typing 2", true); await flush();
  h.cancel();
  assert.equal(await late, false);
  await pass(60_000);
  assert.deepEqual([h.checks.length, h.ends], [1, []]);
});

test("what is kept after a missing answer counts towards the limit", async (t) => {
  const pass = clock(t), h = harness();
  const kept = h.enqueue("x".repeat(300 * 1024)); await flush();
  h.checks[0]!("unanswered"); await flush();
  assert.equal(await h.enqueue("y".repeat(300 * 1024)), false);
  assert.equal(await kept, false);
  await pass(60_000);
  assert.deepEqual([h.sent, h.ends, h.checks.length], [[], ["unanswered"], 1]);
});

test("close during validation discards the entire queue and ignores late success", async () => {
  const h = harness();
  const first = h.enqueue("read");
  await flush();
  const late = h.enqueue("second");
  h.cancel();
  h.checks[0]!("ok");
  assert.deepEqual(await Promise.all([first,late]), [false,false]);
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.ends, []);
});

test("socket backlog plus queued bytes is bounded even during validation", async () => {
  const h = harness();
  const first = h.enqueue("abc");
  await flush();
  h.setBuffered(512 * 1024 - 4);
  assert.equal(await h.enqueue("de"), false);
  h.checks[0]!("ok");
  assert.equal(await first, false);
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.ends, ["unanswered"]);
});

for (const remote of [true,false]) for (const allow of [false,true]) {
  test((remote ? "remote" : "local") + " delivery receipt waits for an actual write, allow=" + allow, async () => {
    const h = harness();
    const receipts: number[] = [];
    const stop1 = subscribe("reader", evt => new PendingStreamWrite(h.enqueue(evt.type)));
    const stop2 = subscribe("writer", evt => { receipts.push(Number(evt.payload?.deliveredCount)); });
    try {
      const message: TelegraphEvent = { type:"message.created", threadId:"private", ts:new Date().toISOString(), payload:{ messageId:"test", senderId:"writer" } };
      if (remote) publishToUsersLocal(["reader"],message);
      else publishToUsers(["reader"],message);
      await flush();
      assert.equal(receipts.length,0);
      h.checks[0]!(allow ? "ok" : "refused");
      await flush();
      assert.deepEqual(receipts,allow ? [1] : remote ? [] : [0]);
      assert.equal(h.sent.length,allow ? 1 : 0);
    } finally { stop1(); stop2(); h.cancel(); }
  });
}

// Exercise the actual subscription path without starting a timer-driven server.
import { EventEmitter } from "node:events";
import { _setTestServiceClient } from "../lib/supabase.js";
import router from "../routes/telegraphStream.js";

/** One open stream per person on the mounted route. `answer` is what the sign-in service says now, `rows` what the account gate reads. */
async function streams(ids: string[], t: TestContext) {
  const world = { answer: null as { status: number } | null, rows: [] as object[], asked: 0 };
  const client: any = {
    auth: { async getUser(token: string) { world.asked += 1; return world.answer ? {data:{user:null},error:world.answer} : {data:{user:{id:token,app_metadata:{}}},error:null}; } },
    from() { return { select() { return this; }, eq() { return this; }, async maybeSingle() { return {data:{id:"x",account_status:"active",user_account_states:world.rows},error:null}; } }; },
  };
  const handler = router.stack.find(layer => layer.route?.path === "/telegraph/stream")?.route?.stack.find((x:any) => x.method === "get");
  assert.ok(handler);
  _setTestServiceClient(client);
  const open = [];
  for (const id of ids) {
    const req = Object.assign(new EventEmitter(), {method:"GET",headers:{authorization:`Bearer ${id}`},query:{},log:{error(){},warn(){},info(){}}});
    const wire: string[] = [];
    const res = Object.assign(new EventEmitter(), {
      writableEnded:false, destroyed:false, writableLength:0,
      setHeader() {}, writeHead(code:number) { assert.equal(code,200); },
      write(line:string) { wire.push(line); return true; },
      end(this: EventEmitter & { writableEnded: boolean }) { this.writableEnded = true; this.emit("finish"); },
    });
    t.after(() => { res.emit("close"); });
    await handler.handle(req as any,res as any,() => assert.fail("unexpected fallthrough"));
    open.push({ res, has: (event: string) => wire.some(line => line.includes(`event: ${event}\n`)) });
  }
  t.after(() => { _setTestServiceClient(null); });
  return { world, open };
}
const person = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;

for (const outcome of ["logout","outage","restriction"]) {
  test("mounted stream suppresses post-" + outcome + " activity before the periodic watch", async (t) => {
    const pass = clock(t), { world, open: [stream] } = await streams([person(1)], t);
    publishToUsers([person(1)],{type:"typing.started",threadId:"private",payload:{}});
    await flush();
    assert.ok(stream!.has("typing.started"));
    if (outcome === "restriction") world.rows = [{state:"banned",expires_at:null}]; else world.answer = {status:outcome === "logout" ? 400 : 503};
    publishToUsers([person(1)],{type:"message.created",threadId:"private",payload:{}});
    await flush();
    if (outcome === "outage") {
      assert.equal(stream!.res.writableEnded,false,"no answer says nothing about the person: asked again first");
      for (let missed = 0; missed < ASK_AGAIN; missed++) await pass(2_000);
    }
    assert.equal(stream!.has("message.created"),false);
    assert.equal(stream!.res.writableEnded,true);
    assert.equal(stream!.has("access.revoked"),outcome !== "outage");
  });
}

test("one missed answer during a message to a group closes no stream, and everybody gets the message a moment later", async (t) => {
  const pass = clock(t), ids = Array.from({ length: 20 }, (_, n) => person(n)), { world, open } = await streams(ids, t);
  world.answer = {status:429};
  publishToUsers(ids,{type:"message.created",threadId:"group",payload:{}});
  await flush();
  world.answer = null;
  const count = (what: (s: typeof open[number]) => boolean) => open.filter(what).length;
  assert.deepEqual([count(s => s.res.writableEnded), count(s => s.has("message.created"))], [0, 0]);
  await pass(2_000);
  assert.deepEqual([count(s => s.res.writableEnded), count(s => s.has("message.created"))], [0, 20]);
});

test("five typing events in a row make two questions for each member, not five", async (t) => {
  const pass = clock(t), ids = [person(1), person(2)], { world, open } = await streams(ids, t);
  await pass(SIGNALS_ASK_EVERY_MS);
  world.asked = 0;
  for (let n = 0; n < 5; n++) { publishToUsers(ids,{type:n % 2 ? "typing.stopped" : "typing.started",threadId:"group",payload:{}}); await pass(20); }
  await pass(SIGNALS_ASK_EVERY_MS);
  assert.equal(world.asked, 2 * ids.length);
  assert.ok(open.every(s => s.has("typing.stopped")));
});
