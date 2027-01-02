/**
 * messagingAcceptUnfinishedListed — an accept that stopped partway is still on the recipient's list.
 *
 * The process that accepts a request can die after the request became accepted and before there was a conversation.
 * Accepting again finishes it (messagingAcceptInterruption.test.ts), but a person can only do that with a request they
 * are shown. The real routes run in child processes against durable, simulated storage; a crash is SIGKILL.
 *
 * Run: node --import tsx/esm --test src/test/messagingAcceptUnfinishedListed.test.ts
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  makeWorld, oldConversation, killAfter, gate, nth, ANA, BEN, CLEO, REQUEST, REVERSED, OLD_THREAD, PAST_LEASE_MS,
  type Api, type Reply, type World,
} from "./helpers/acceptRecoveryWorld.ts";

let w: World;
beforeEach(async () => { w = await makeWorld(); });
afterEach(async () => { await w.close(); });

/** Accept, and lose the process at the first stored statement with this label. */
async function cutShort(label: string): Promise<void> {
  const api = await w.api();
  killAfter(w, api, nth(label));
  assert.equal((await api.accept()).lost, true, "fixture check: the process died before replying");
  w.gw.after = null;
}
const later = () => w.api({ clockOffsetMs: PAST_LEASE_MS });
async function list(api: Api): Promise<any[]> {
  const reply = await api.call(BEN, "GET", "/me/message-requests");
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.equal(reply.body.degraded, undefined);
  return reply.body.requests;
}
const ids = (rows: any[]) => rows.map((r) => r.requestId);
const decline = (api: Api, who = BEN) => api.call(who, "POST", `/message-requests/${REQUEST}/decline`);
/** Holds the first statement with this label until `run` has finished. Lets go of it in any case: the world cannot close otherwise. */
async function during(label: string, asking: () => Promise<Reply>, run: () => Promise<void>): Promise<Reply> {
  const hold = gate(), match = nth(label);
  w.gw.before = async (op) => { if (match(op)) await hold.arrive(); };
  const reply = asking();
  try {
    assert.equal(await Promise.race([hold.reached.then(() => "held"), reply.then((r) => `answered ${r.status}`)]), "held");
    await run();
  } finally { hold.open(); }
  return reply;
}

/**
 * The other order: `slow` is held at `at`, `answer` reads the request as unfinished and is held at its own write `write`.
 * Then the accept goes on and finishes, and only then is the answer written.
 */
async function acceptWakesFirst(at: string, slow: Api, write: (op: any) => boolean, answer: () => Promise<Reply>): Promise<{ accepted: Reply; answered: Reply }> {
  const accept = gate(), writing = gate(), first = nth(at);
  w.gw.before = async (op) => { if (first(op)) await accept.arrive(); else if (write(op)) await writing.arrive(); };
  try {
    const accepting = slow.accept();
    assert.equal(await Promise.race([accept.reached.then(() => "held"), accepting.then((r) => `answered ${r.status}`)]), "held");
    const answering = answer();
    assert.equal(await Promise.race([writing.reached.then(() => "held"), answering.then((r) => `answered ${r.status}`)]), "held");
    accept.open();
    const accepted = await accepting;
    writing.open();
    return { accepted, answered: await answering };
  } finally { accept.open(); writing.open(); }
}

describe("an accept that stopped before there was a conversation", () => {
  for (const [label, rejoin] of [["request:accept", false], ["thread:create", false], ["request:hold", false], ["request:accept", true]] as const) {
    it(`after ${label}${rejoin ? ", with a conversation both had left" : ""}: the recipient sees it, and accepting finishes it`, async () => {
      if (rejoin) await oldConversation(w, { ana: "2026-11-01T00:00:00.000Z", ben: "2026-11-02T00:00:00.000Z" });
      await cutShort(label);
      const api = await later();
      const rows = await list(api);
      assert.deepEqual(ids(rows), [REQUEST]);
      assert.equal(rows[0].acceptUnfinished, true);
      assert.equal(rows[0].sender.id, ANA);
      const reply = await api.accept();
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      assert.equal((await w.picture()).conversations.length, 1);
      assert.deepEqual(await list(api), []);
    });
  }

  it("while its process may still be running, it is not offered", async () => {
    await cutShort("request:accept");
    assert.deepEqual(await list(await w.api()), []);
  });

  it("the recipient can decline it instead: it leaves the list, and accepting it is over", async () => {
    await cutShort("request:accept");
    const api = await later();
    const reply = await decline(api);
    assert.deepEqual([reply.status, reply.body], [200, { status: "declined", requestId: REQUEST }]);
    assert.deepEqual(await list(api), []);
    assert.equal((await api.accept()).status, 400);
    assert.deepEqual(await decline(api).then((r) => [r.status, r.body]), [200, reply.body], "the same decline again gets the same answer, and is told once (below)");
    await w.settle();
    const p = await w.picture();
    assert.deepEqual([p.request, p.conversations.length, p.empty, p.accepted], ["declined", 0, 0, 0]);
    // As with every declined request: its sender hears of it, once, and nobody else.
    assert.deepEqual(w.journal().filter((e) => e.type === "request.declined").map((e) => e.to), [[ANA]]);
  });

  it("stands beside the pending requests, the newest first, and only it is marked", async () => {
    await cutShort("request:accept");
    const older = "a7a7a7a7-0000-4000-8000-000000000007", newer = "a8a8a8a8-0000-4000-8000-000000000008";
    await w.gw.insert("message_requests", { id: older, sender_id: CLEO, recipient_id: BEN, created_at: "2026-11-01T00:00:00.000Z" });
    await w.gw.insert("message_requests", { id: newer, sender_id: CLEO, recipient_id: BEN, created_at: "2026-12-02T00:00:00.000Z" });
    const rows = await list(await later());
    assert.deepEqual(ids(rows), [newer, REQUEST, older]);
    assert.deepEqual(rows.map((r) => r.acceptUnfinished), [undefined, true, undefined]);
  });

  it("a chat of an event with exactly these two does not hide it", async () => {
    await oldConversation(w);
    await w.gw.insert("events", { host_id: ANA, title: "Night market", chat_thread_id: OLD_THREAD });
    await cutShort("request:accept");
    assert.deepEqual(ids(await list(await later())), [REQUEST]);
  });

  it("nobody but the recipient sees it", async () => {
    await cutShort("request:accept");
    const api = await later();
    for (const who of [ANA, CLEO]) assert.deepEqual((await api.call(who, "GET", "/me/message-requests")).body.requests, []);
  });
});

describe("declining an accepted request", () => {
  it("is refused while the accept may still be running, and changes nothing", async () => {
    await cutShort("request:accept");
    const reply = await decline(await w.api());
    assert.deepEqual([reply.status, reply.body.error], [503, "degraded_unavailable"]);
    assert.equal((await (await later()).accept()).status, 200);
  });

  it("is refused once there is a conversation, and after someone left it", async () => {
    const api = await w.api();
    assert.equal((await api.accept()).status, 200);
    assert.equal((await decline(api)).status, 400);
    assert.equal((await api.call(BEN, "POST", `/threads/${(await w.picture()).conversations[0]!.id}/leave`)).status, 200);
    assert.equal((await decline(await later())).status, 400);
    assert.equal((await w.picture()).request, "accepted");
  });

  it("is refused to everybody but the recipient", async () => {
    await cutShort("request:accept");
    const api = await later();
    for (const who of [ANA, CLEO]) assert.equal((await decline(api, who)).status, 403);
    assert.deepEqual(ids(await list(api)), [REQUEST]);
  });

  it("stops a process that was held up and goes on afterwards", async () => {
    const slow = await w.api(), other = await later();
    let declined!: Reply;
    const accepted = await during("thread:create", () => slow.accept(), async () => { declined = await decline(other); });
    assert.equal(declined.status, 200);
    assert.notEqual(accepted.status, 200);
    await w.settle();
    const p = await w.picture();
    assert.deepEqual([p.request, p.conversations.length, p.empty, p.accepted], ["declined", 0, 0, 0]);
  });

  it("stops one that was held up before it put both back into their old conversation", async () => {
    await oldConversation(w, { ana: "2026-11-01T00:00:00.000Z", ben: "2026-11-02T00:00:00.000Z" });
    const slow = await w.api(), other = await later();
    let declined!: Reply;
    const accepted = await during("read:message_thread_members", () => slow.accept(), async () => { declined = await decline(other); });
    assert.equal(declined.status, 200);
    await w.settle();
    const p = await w.picture();
    assert.deepEqual([p.request, p.conversations.map((c) => [c.id, c.active, c.messages.length]), p.empty, p.accepted], ["declined", [[OLD_THREAD, 0, 1]], 0, 0]);
    assert.equal(accepted.status, 503);
  });

  it("#357 a decline after the last lease check keeps both old memberships closed", async () => {
    await oldConversation(w, { ana: "2026-11-01T00:00:00.000Z", ben: "2026-11-02T00:00:00.000Z" });
    const slow = await w.api(), other = await later();
    const accepted = await during("members:rejoin", () => slow.accept(), async () => {
      assert.equal((await decline(other)).status, 200);
    });
    await w.settle();
    const p = await w.picture();
    assert.deepEqual([p.request, p.conversations[0]?.active, p.accepted, p.trust], ["declined", 0, 0, 0]);
    assert.equal(p.conversations[0]?.messages.length, 1);
    assert.notEqual(accepted.status, 200);
    assert.equal(accepted.body.threadId, undefined);
    assert.notEqual(accepted.body.reason, "already_accepted");
  });

  it("#357 a successful rejoin invalidates a decline that read an earlier lease", async () => {
    await oldConversation(w, { ana: "2026-11-01T00:00:00.000Z", ben: "2026-11-02T00:00:00.000Z" });
    const slow = await w.api(), other = await later();
    const { accepted, answered } = await acceptWakesFirst("members:rejoin", slow, nth("request:declined"), () => decline(other));
    await w.settle();
    const p = await w.picture();
    assert.deepEqual([p.request, p.conversations[0]?.active, p.accepted], ["accepted", 2, 1]);
    assert.equal(accepted.status, 200);
    assert.notEqual(answered.status, 200);
    assert.equal(w.journal().filter(e => e.type === "request.declined").length, 0);
  });

  it("#357 a successful first insert invalidates a decline that read an earlier lease", async () => {
    const slow = await w.api(), other = await later();
    const { accepted, answered } = await acceptWakesFirst("members:create", slow, nth("request:declined"), () => decline(other));
    await w.settle();
    const p = await w.picture();
    assert.deepEqual([p.request, p.conversations[0]?.active, p.accepted], ["accepted", 2, 1]);
    assert.equal(accepted.status, 200);
    assert.notEqual(answered.status, 200);
    assert.equal(w.journal().filter(e => e.type === "request.declined").length, 0);
  });

  for (const old of [false, true]) {
    it(`does not count when the held-up process went on after the request was read, ${old ? "old" : "new"} conversation`, async () => {
      if (old) await oldConversation(w, { ana: "2026-11-01T00:00:00.000Z", ben: "2026-11-02T00:00:00.000Z" });
      const slow = await w.api(), other = await later();
      const { accepted, answered } = await acceptWakesFirst(old ? "request:hold" : "thread:create", slow, nth("request:declined"), () => decline(other));
      await w.settle();
      const p = await w.picture();
      assert.deepEqual([p.request, p.conversations.map((c) => c.active), p.empty, p.accepted], ["accepted", [2], 0, 1]);
      assert.deepEqual([accepted.status, answered.status], [200, 503]);
      assert.deepEqual(w.journal().filter((e) => e.type === "request.declined"), []);
    });
  }

  it("the check that did not hear back still offers the request again", async () => {
    const api = await w.api(), held = nth("request:hold");
    w.gw.after = async (op) => held(op) ? { drop: true } : undefined;
    assert.equal((await api.accept()).status, 503);
    w.gw.after = null;
    const p = await w.picture();
    assert.deepEqual([p.request, p.conversations.length, p.empty], ["pending", 0, 0]);
    assert.equal((await api.accept()).status, 200);
  });

  it("a conversation the database refuses after the check still offers the request again", async () => {
    const api = await w.api(), members = nth("members:create");
    w.gw.before = async (op) => members(op) ? { error: { status: 400, code: "23514", message: "refused" } } : undefined;
    assert.equal((await api.accept()).status, 500);
    w.gw.before = null;
    const p = await w.picture();
    assert.deepEqual([p.request, p.conversations.length, p.empty], ["pending", 0, 0]);
  });

  it("and finishing it at the same moment: one of them counts", async () => {
    await cutShort("request:accept");
    const [a, b] = [await later(), await later()];
    let accepted!: Reply;
    const declined = await during("request:declined", () => decline(a), async () => { accepted = await b.accept(); });
    assert.deepEqual([accepted.status, declined.status], [200, 503]);
    const p = await w.picture();
    assert.deepEqual([p.request, p.conversations.length, p.conversations[0]!.active], ["accepted", 1, 2]);
  });
});

describe("a block between the two ends an unfinished accept for good", () => {
  const block = async (api: Api, who: string, whom: string) => assert.equal((await api.call(who, "POST", `/users/${whom}/block`)).status, 200);
  const unblock = (api: Api, who: string, whom: string) => api.call(who, "DELETE", `/users/${whom}/block`);
  const over = async (api: Api) => {
    assert.deepEqual(await list(api), []);
    assert.equal((await api.accept()).status, 400);
    const p = await w.picture();
    assert.deepEqual([p.request, p.conversations.length, p.empty], ["cancelled", 0, 0]);
  };

  for (const [who, whom] of [[BEN, ANA], [ANA, BEN]] as const) {
    it(`${who === BEN ? "the recipient" : "the sender"} blocked the other and lifted it again`, async () => {
      await cutShort("request:accept");
      const api = await later();
      await block(api, who, whom);
      assert.equal((await unblock(api, who, whom)).status, 200);
      await over(api);
    });
  }

  it("declining it across the block, as the app does right after blocking, tells the sender nothing", async () => {
    await cutShort("request:accept");
    const api = await later();
    await block(api, BEN, ANA);
    assert.equal((await decline(api)).status, 200);
    await w.settle();
    assert.deepEqual(w.journal().filter((e) => e.type === "request.declined"), []);
    assert.equal((await unblock(api, BEN, ANA)).status, 200);
    assert.deepEqual([await list(api), (await w.picture()).request], [[], "declined"]);
  });

  it("the block came while the accept was running", async () => {
    const api = await w.api();
    const reply = await during("read:message_thread_members", () => api.accept(), () => w.gw.insert("blocks", { blocker_id: BEN, blocked_id: ANA }));
    assert.equal(reply.status, 403);
    assert.equal((await unblock(api, BEN, ANA)).status, 200);
    await over(await later());
  });

  it("placed and lifted while the accept was running: nobody is put back into the old conversation", async () => {
    await oldConversation(w, { ana: "2026-11-01T00:00:00.000Z", ben: "2026-11-02T00:00:00.000Z" });
    const slow = await w.api(), other = await w.api();
    const reply = await during("read:message_thread_members", () => slow.accept(), async () => {
      await block(other, BEN, ANA);
      assert.equal((await unblock(other, BEN, ANA)).status, 200);
    });
    await w.settle();
    const p = await w.picture();
    assert.deepEqual([p.request, p.conversations.map((c) => [c.id, c.active, c.messages.length]), p.empty, p.accepted], ["cancelled", [[OLD_THREAD, 0, 1]], 0, 0]);
    assert.equal(reply.status, 503);
  });

  it("a block wins before rejoin, and retrying the unblock ends the unfinished acceptance", async () => {
    await oldConversation(w, { ana: "2026-11-01T00:00:00.000Z", ben: "2026-11-02T00:00:00.000Z" });
    const slow = await w.api(), other = await w.api();
    const { accepted, answered } = await acceptWakesFirst("request:hold", slow, (op) => op.label === "request:cancelled" && op.query.has("updated_at"), async () => {
      await block(other, BEN, ANA);
      return unblock(other, BEN, ANA);
    });
    // The lease changed while the first unblock was checking it. The block still
    // applies when the guarded rejoin runs, so neither membership may reopen.
    assert.deepEqual([accepted.status, answered.status], [403, 503]);
    assert.equal(accepted.body.threadId, undefined);
    assert.equal((await w.gw.rows("blocks")).length, 1);
    const before = await w.picture();
    assert.deepEqual([before.request, before.conversations.map(c => c.active), before.accepted], ["accepted", [0], 0]);
    assert.equal((await unblock(other, BEN, ANA)).status, 200);
    assert.equal((await w.gw.rows("blocks")).length, 0);
    assert.equal((await slow.accept()).status, 400);
    await w.settle();
    const after = await w.picture();
    assert.deepEqual([after.request, after.conversations.map(c => [c.active, c.messages.length]), after.accepted, after.trust],
      ["cancelled", [[0, 1]], 0, 0]);
  });

  it("and lifted before the two minutes are over", async () => {
    await cutShort("request:accept");
    const api = await w.api();
    await block(api, BEN, ANA);
    assert.equal((await unblock(api, BEN, ANA)).status, 200);
    await over(await later());
  });

  it("a finished accept stays one: the conversation is there again", async () => {
    const api = await w.api();
    assert.equal((await api.accept()).status, 200);
    await block(api, BEN, ANA);
    assert.equal((await unblock(api, BEN, ANA)).status, 200);
    const p = await w.picture();
    assert.deepEqual([p.request, p.conversations.length, p.conversations[0]!.active], ["accepted", 1, 2]);
  });

  it("when that cannot be stored, the block stays and it can be tried again", async () => {
    await cutShort("request:accept");
    const api = await later();
    await block(api, BEN, ANA);
    for (const broken of [(op: any) => op.label === "request:cancelled", (op: any) => op.label === "read:message_requests", (op: any) => op.label === "read:message_thread_members"]) {
      w.gw.before = (op) => broken(op) ? { error: { status: 503, code: "57014", message: "unavailable" } } : undefined;
      const reply = await unblock(api, BEN, ANA);
      assert.deepEqual([reply.status, reply.body.error], [503, "degraded_unavailable"]);
      assert.equal((await w.gw.rows("blocks")).length, 1);
    }
    w.gw.before = null;
    assert.equal((await unblock(api, BEN, ANA)).status, 200);
    await over(api);
  });

  it("someone with more conversations than the lookup reads can still be unblocked", async () => {
    await cutShort("request:accept");
    const api = await later();
    await block(api, BEN, ANA);
    const at = "2026-11-01T00:00:00.000Z", threads = Array.from({ length: 1000 }, (_, n) => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, "0")}`);
    await w.gw.insert("message_threads", ...threads.map((id) => ({ id, thread_type: "group", created_at: at, updated_at: at, last_message_at: at })));
    await w.gw.insert("message_thread_members", ...threads.map((thread_id) => ({ thread_id, user_id: ANA, joined_at: at })));
    assert.equal((await unblock(api, BEN, ANA)).status, 200);
    assert.equal((await w.gw.rows("blocks")).length, 0);
  });
});

describe("an accepted request that is not offered again", () => {
  it("its conversation is there, also without the introduction", async () => {
    await cutShort("members:create");
    assert.deepEqual(await list(await later()), []);
  });

  it("someone left the conversation since", async () => {
    assert.equal((await (await w.api()).accept()).status, 200);
    await w.gw.sql(`UPDATE message_thread_members SET left_at='${new Date(Date.now() + 1000).toISOString()}' WHERE user_id='${ANA}'`);
    assert.deepEqual(await list(await later()), []);
  });

  it("a request between the two was declined since", async () => {
    await cutShort("request:accept");
    const at = new Date(Date.now() + 1000).toISOString();
    await w.gw.insert("message_requests", { id: REVERSED, sender_id: BEN, recipient_id: ANA, status: "declined", created_at: at, responded_at: at });
    assert.deepEqual(await list(await later()), []);
  });

  for (const [blocker, blocked] of [[ANA, BEN], [BEN, ANA]] as const) {
    it(`${blocker === ANA ? "the sender" : "the recipient"} blocked the other since`, async () => {
      await cutShort("request:accept");
      await w.gw.insert("blocks", { blocker_id: blocker, blocked_id: blocked });
      assert.deepEqual(await list(await later()), []);
    });
  }

  it("the sender's account has been deleted", async () => {
    await cutShort("request:accept");
    await w.gw.sql(`UPDATE profiles SET account_status='deleted' WHERE id='${ANA}'`);
    assert.deepEqual(await list(await later()), []);
  });
});

describe("when it cannot be told", () => {
  for (const table of ["message_thread_members", "message_threads", "events"]) {
    it(`${table} unreadable: the pending requests are listed, and the answer says what is missing`, async () => {
      await oldConversation(w, { ana: "2026-11-01T00:00:00.000Z", ben: "2026-11-02T00:00:00.000Z" });
      await cutShort("request:accept");
      const pending = "a7a7a7a7-0000-4000-8000-000000000007";
      await w.gw.insert("message_requests", { id: pending, sender_id: CLEO, recipient_id: BEN });
      const api = await later();
      w.gw.before = (op) => op.table === table ? { error: { status: 503, code: "57014", message: "unavailable" } } : undefined;
      const reply = await api.call(BEN, "GET", "/me/message-requests");
      assert.equal(reply.status, 200);
      assert.deepEqual(ids(reply.body.requests), [pending]);
      assert.deepEqual(reply.body.degraded, ["unfinished_accepts"]);
    });
  }
});
