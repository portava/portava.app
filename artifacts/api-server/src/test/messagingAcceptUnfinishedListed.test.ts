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
  makeWorld, oldConversation, killAfter, nth, ANA, BEN, CLEO, REQUEST, REVERSED, OLD_THREAD, PAST_LEASE_MS,
  type Api, type World,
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

  it("declining it is refused and changes nothing; accepting still finishes it", async () => {
    await cutShort("request:accept");
    const api = await later();
    assert.equal((await api.call(BEN, "POST", `/message-requests/${REQUEST}/decline`)).status, 400);
    assert.deepEqual(ids(await list(api)), [REQUEST]);
    assert.equal((await api.accept()).status, 200);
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
