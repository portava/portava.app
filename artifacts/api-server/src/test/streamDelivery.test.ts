import assert from "node:assert/strict";
import { test } from "node:test";
import { streamDelivery, type StreamVerdict } from "../lib/streamDelivery.js";
import { PendingStreamWrite, publishToUsers, publishToUsersLocal, subscribe, type TelegraphEvent } from "../lib/telegraphEvents.js";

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
  const sent = Promise.all(replay.map(h.enqueue));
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

for (const verdict of ["refused","unanswered","expired"] as const) {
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

for (const outcome of ["logout","outage","restriction"]) {
  test("mounted stream suppresses post-" + outcome + " activity before the periodic watch", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    let valid = true;
    const client: any = {
      auth: { async getUser() {
        return valid || outcome === "restriction"
          ? {data:{user:{id,app_metadata:{}}},error:null}
          : {data:{user:null},error:{status:outcome === "logout" ? 400 : 503}};
      } },
      from() {
        return {
          select() { return this; }, eq() { return this; },
          async maybeSingle() {
            return {data:{id,account_status:"active",user_account_states:valid ? [] : [{state:"banned",expires_at:null}]},error:null};
          },
        };
      },
    };
    const handler = router.stack.find(layer => layer.route?.path === "/telegraph/stream")?.route?.stack.find((x:any) => x.method === "get");
    assert.ok(handler);
    const req = Object.assign(new EventEmitter(), {method:"GET",headers:{authorization:"Bearer test"},query:{},log:{error(){},warn(){},info(){}}});
    const wire: string[] = [];
    const res = Object.assign(new EventEmitter(), {
      writableEnded:false, destroyed:false, writableLength:0,
      setHeader() {}, writeHead(code:number) { assert.equal(code,200); },
      write(line:string) { wire.push(line); return true; },
      end(this: EventEmitter & { writableEnded: boolean }) { this.writableEnded = true; this.emit("finish"); },
    });
    _setTestServiceClient(client);
    try {
      await handler.handle(req as any,res as any,() => assert.fail("unexpected fallthrough"));
      publishToUsers([id],{type:"typing.started",threadId:"private",payload:{}});
      await flush();
      assert.ok(wire.some(line => line.includes("event: typing.started")));
      valid = false;
      publishToUsers([id],{type:"typing.stopped",threadId:"private",payload:{}});
      await flush();
      assert.ok(!wire.some(line => line.includes("event: typing.stopped")));
      assert.equal(res.writableEnded,true);
      assert.equal(wire.some(line => line.includes("event: access.revoked")),outcome !== "outage");
    } finally {
      res.emit("close");
      _setTestServiceClient(null);
    }
  });
}
