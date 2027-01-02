/**
 * messagingAcceptInterruption — what is left when an accept is cut short, and
 * what the recipient gets when they try again.
 *
 * Accepting a message request is several committed writes in a row: the request
 * becomes accepted, a conversation is created, both people join it, the
 * sender's introduction is added. The existing suites prove each write refuses
 * properly when the DATABASE refuses. They cannot prove anything about a process
 * that dies between two of them, or about a write whose reply is lost, because
 * their fixtures live inside the process under test.
 *
 * Here every schedule in helpers/acceptRecoverySchedules.ts runs the real routes
 * and the real supabase-js client in a child process against durable storage on
 * disk. A crash is SIGKILL; a lost reply is a closed socket. Storage is
 * SIMULATED (SQLite): see helpers/acceptRecoveryGateway.ts for what that does
 * not cover.
 *
 * Run: node --import tsx/esm --test src/test/messagingAcceptInterruption.test.ts
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { SIGN_IN_CHECK_LIMIT_MS } from "../lib/signInCheckLimit.js";
import { SCHEDULES, runSchedule, type Record_ } from "./helpers/acceptRecoverySchedules.ts";
import { makeWorld, PREVIEW, type Picture, type Reply } from "./helpers/acceptRecoveryWorld.ts";

const records = new Map<string, Record_>();
before(async () => {
  const queue = [...SCHEDULES];
  await Promise.all(Array.from({ length: 4 }, async () => { for (let s; (s = queue.shift());) records.set(s.id, await runSchedule(s)); }));
});

const introductions = (p: Picture) => p.conversations.flatMap((c) => c.messages).filter((m) => m === PREVIEW).length;
/** A reply that says "accepted" names a conversation both people are active in. */
function honest(reply: Reply, stored: Picture, when: string): void {
  if (reply.body?.threadId === undefined) {
    assert.notEqual(reply.body?.status, "accepted", `${when}: accepted without naming a conversation`);
    return;
  }
  assert.equal(reply.status, 200, when);
  assert.equal(reply.body.status, "accepted", when);
  const named = stored.conversations.find((c) => c.id === reply.body.threadId);
  assert.ok(named, `${when}: the reply names a conversation that is not stored`);
  assert.equal(named.active, 2, `${when}: the reply names a conversation someone is not in`);
}

for (const s of SCHEDULES) {
  describe(s.id, () => {
    const record = () => { const r = records.get(s.id); assert.ok(r?.fired, "fixture check: the accept never reached this point"); return r; };

    it("no reply claims a conversation that is not there", () => {
      const r = record();
      honest(r.first, r.afterFirst, "first reply");
      honest(r.soon, r.afterSoon, "retry at once");
      honest(r.later, r.afterLater, "retry ten minutes later");
    });

    it("trying again reaches the one conversation, with both people in it", () => {
      const r = record();
      assert.equal(r.later.status, 200, JSON.stringify(r.later.body));
      assert.equal(r.afterLater.request, "accepted");
      assert.equal(r.afterLater.conversations.length, 1);
      assert.equal(r.later.body.threadId, r.afterLater.conversations[0]!.id);
      if (r.first.body?.threadId) assert.equal(r.later.body.threadId, r.first.body.threadId, "a retry never names a second conversation");
      if (r.soon.body?.threadId) assert.equal(r.later.body.threadId, r.soon.body.threadId);
    });

    it("the introduction is there once, and nothing is announced or awarded twice", () => {
      const r = record();
      assert.equal(introductions(r.afterLater), 1, "the sender's introduction");
      assert.ok(r.afterLater.trust <= 2, `one award per person at most, saw ${r.afterLater.trust}`);
      assert.ok(r.afterLater.accepted <= 1, `request.accepted at most once, saw ${r.afterLater.accepted}`);
    });
  });
}

describe("a process that starts slowly", () => {
  it("takes the accept only once it can check a sign-in", async () => {
    const w = await makeWorld();
    try {
      w.gw.signInDelays.push(SIGN_IN_CHECK_LIMIT_MS + 200); // a cold process on a busy machine
      const reply = await (await w.api()).accept();
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      assert.equal((await w.picture()).request, "accepted");
    } finally { await w.close(); }
  });
});
