/**
 * messagingAcceptRaces — an accept against everything that can land beside it.
 *
 * Each competitor is a separate API process and a separate client. A race is not
 * a timing guess: the named statement is held at the gateway after it arrives
 * and before it is stored, the other side runs to completion, and it is let go.
 *
 * Storage is SIMULATED (SQLite): one statement at a time. That is enough for an
 * interleaving of committed statements, which is what every race here is, and
 * says nothing about row locks inside one statement.
 *
 * Run: node --import tsx/esm --test src/test/messagingAcceptRaces.test.ts
 */
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  makeWorld, seedLegacyHistory, oldConversation, killAfter, nth, gate, ANA, BEN, CLEO, REQUEST, REVERSED, OLD_THREAD, PREVIEW, PAST_LEASE_MS,
  type Fault, type Reply, type World,
} from "./helpers/acceptRecoveryWorld.ts";

let w: World;
beforeEach(async () => { w = await makeWorld(); });
afterEach(async () => { await w.close(); });

const names = (r: Reply) => JSON.stringify(r.body);
const request = async () => (await w.gw.rows("message_requests", { id: REQUEST }))[0]!;
const member = async (user: string) => (await w.gw.rows("message_thread_members", { thread_id: OLD_THREAD, user_id: user }))[0]!;
const blockNow = async (blocker: string, blocked: string) => {
  // routes/blocks.ts: the block row first, then pending requests are cancelled.
  await w.gw.insert("blocks", { blocker_id: blocker, blocked_id: blocked });
  await w.gw.sql("UPDATE message_requests SET status='cancelled' WHERE status='pending'");
};
/** Hold the first statement with this label until `run` has finished. */
async function during(label: string, accepting: () => Promise<Reply>, run: () => Promise<void>): Promise<Reply> {
  const hold = gate();
  const match = nth(label);
  w.gw.before = async (op) => { if (match(op)) await hold.arrive(); };
  const reply = accepting();
  await hold.reached;
  await run();
  hold.open();
  return reply;
}
/** Accept, and lose the process at the first stored statement with this label. */
async function cutShort(label: string, clockOffsetMs = 0): Promise<void> {
  const api = await w.api({ clockOffsetMs });
  killAfter(w, api, nth(label));
  assert.equal((await api.accept()).lost, true, "fixture check: the process died before replying");
  w.gw.after = null;
}

describe("one request, two decisions", () => {
  it("two accepts from two processes: one wins, one conversation, one introduction, one award each", async () => {
    const [a, b] = await Promise.all([w.api(), w.api()]);
    const hold = gate();
    let waiting = 0;
    w.gw.before = async (op) => { if (op.label === "request:accept") { if (++waiting === 2) hold.open(); await hold.arrive(); } };
    const replies = await Promise.all([a.accept(), b.accept()]);
    await w.settle();
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, 400], replies.map(names).join(" "));
    const loser = replies.find((r) => r.status === 400)!;
    assert.match(loser.body.message, /already accepted/);
    assert.equal(loser.body.threadId, undefined);
    const p = await w.picture();
    assert.equal(p.conversations.length, 1);
    assert.deepEqual(p.conversations[0]!.messages, [PREVIEW]);
    assert.deepEqual([p.trust, p.accepted, p.empty], [2, 1, 0]);
  });

  for (const [rival, who] of [["cancel", ANA], ["decline", BEN]] as const) {
    const past = rival === "cancel" ? "cancelled" : "declined";
    it(`${rival} lands first: the accept changes nothing and creates nothing`, async () => {
      const [a, b] = await Promise.all([w.api(), w.api()]);
      const reply = await during("request:accept", () => a.accept(), async () => {
        assert.equal((await b.call(who, "POST", `/message-requests/${REQUEST}/${rival}`)).status, 200);
      });
      await w.settle();
      assert.equal(reply.status, 400);
      if (rival === "cancel") assert.deepEqual(reply.body, { error: "invalid_payload", message: "This request is no longer available", reason: "no_longer_available" }); /* a withdrawal is not told to the person it was sent to (owner decision, 2026-12-22) */ else assert.match(reply.body.message, /already declined/);
      const p = await w.picture();
      assert.deepEqual([p.request, p.conversations.length, p.empty, p.trust, p.accepted], [past, 0, 0, 0, 0]);
    });

    it(`the accept lands first: the ${rival} is refused and the conversation stands`, async () => {
      const [a, b] = await Promise.all([w.api(), w.api()]);
      let reply!: Reply;
      const late = await during(`request:${past}`, () => b.call(who, "POST", `/message-requests/${REQUEST}/${rival}`), async () => { reply = await a.accept(); });
      await w.settle();
      assert.equal(reply.status, 200);
      assert.equal(late.status, 400);
      const p = await w.picture();
      assert.deepEqual([p.request, p.conversations.length, p.conversations[0]!.active], ["accepted", 1, 2]);
    });
  }
});

describe("what a second phone hears after the first one accepted", () => {
  const say = (api: Awaited<ReturnType<World["api"]>>, who: string, what: string) => api.call(who, "POST", `/message-requests/${REQUEST}/${what}`);
  const answers = [["accept", BEN], ["decline", BEN], ["cancel", ANA]] as const;
  const held = { accept: "request:accept", decline: "request:declined", cancel: "request:cancelled" };

  it("both people are told once, and only a later accept hears that it had been accepted already", async () => {
    const api = await w.api();
    const first = await api.accept();
    await w.settle();
    const told = () => w.journal().filter((e) => e.type === "request.accepted").map((e) => [e.to, e.payload]);
    assert.deepEqual(told(), [[[ANA, BEN], { requestId: REQUEST, threadId: first.body.threadId, byUserId: BEN }]]);
    assert.deepEqual(first.body, { status: "accepted", threadId: first.body.threadId, requestId: REQUEST });
    const second = await (await w.api()).accept();
    await w.settle();
    assert.deepEqual([second.status, second.body], [200, { ...first.body, alreadyAccepted: true }]);
    assert.equal(told().length, 1);
  });

  for (const [what, who] of answers) {
    it(`${what}, sent before and stored after the accept was finished: refused, and named`, async () => {
      const [a, b] = await Promise.all([w.api(), w.api()]);
      const late = await during(held[what], () => say(b, who, what), async () => { assert.equal((await a.accept()).status, 200); });
      assert.deepEqual([late.status, late.body.message, late.body.reason], [400, "Request is already accepted", "already_accepted"]);
    });

    it(`${what}, stored after an accept that is not finished: refused, and not called accepted for good`, async () => {
      const [a, b] = await Promise.all([w.api(), w.api()]);
      const late = await during(held[what], () => say(b, who, what), async () => {
        killAfter(w, a, nth("request:accept"));
        assert.equal((await a.accept()).lost, true, "fixture check: the process died before replying");
        w.gw.after = null;
      });
      assert.deepEqual([late.status, late.body.message, late.body.reason], [400, what === "accept" ? "Request is already accepted" : "Request is no longer pending", undefined]);
    });

    it(`${what}, long after: named while the accept had finished, also when someone has left since`, async () => {
      const api = await w.api();
      const { threadId } = (await api.accept()).body;
      if (what !== "accept") assert.deepEqual(((r) => [r.status, r.body.reason])(await say(api, who, what)), [400, "already_accepted"]);
      assert.equal((await api.call(ANA, "POST", `/threads/${threadId}/leave`)).status, 200);
      assert.deepEqual(((r) => [r.status, r.body.reason])(await say(await w.api({ clockOffsetMs: PAST_LEASE_MS }), who, what)), [400, "already_accepted"]);
    });

    it(`${what}, after an accept that never finished and a newer refusal: not called accepted for good`, async () => {
      await cutShort("request:accept");
      const at = new Date(Date.now() + 1000).toISOString();
      await w.gw.insert("message_requests", { id: REVERSED, sender_id: BEN, recipient_id: ANA, status: "declined", created_at: at, responded_at: at });
      const reply = await say(await w.api({ clockOffsetMs: PAST_LEASE_MS }), who, what);
      assert.deepEqual([reply.status, reply.body.reason], [400, undefined]);
    });
  }

  for (const [what, who] of answers.slice(1)) {
    it(`${what}, stored after the accept, when nobody can read how far that got: the general answer`, async () => {
      const [a, b] = await Promise.all([w.api(), w.api()]);
      const late = await during(held[what], () => say(b, who, what), async () => {
        assert.equal((await a.accept()).status, 200);
        w.gw.before = async (op) => op.label.startsWith("read:") ? { error: { status: 503, code: "57014", message: "unavailable" } } : undefined;
      });
      assert.deepEqual([late.status, late.body.message, late.body.reason], [400, "Request is no longer pending", undefined]);
    });
  }
});

describe("an interrupted accept, and more than one attempt to finish it", () => {
  it("while the first attempt may still be running, a retry says so and starts nothing", async () => {
    await cutShort("request:accept");
    const reply = await (await w.api()).accept();
    assert.equal(reply.status, 503, names(reply));
    assert.equal(reply.body.error, "degraded_unavailable");
    assert.equal(reply.body.retryable, true);
    assert.equal((await w.picture()).conversations.length, 0);
  });

  it("three processes finish the same abandoned accept at once: one conversation", async () => {
    await cutShort("request:accept");
    const apis = await Promise.all([1, 2, 3].map(() => w.api({ clockOffsetMs: PAST_LEASE_MS })));
    const hold = gate();
    let waiting = 0;
    w.gw.before = async (op) => { if (op.label === "request:resume") { if (++waiting === 3) hold.open(); await hold.arrive(); } };
    const replies = await Promise.all(apis.map((a) => a.accept()));
    await w.settle();
    assert.equal(replies.filter((r) => r.status === 200).length, 1, replies.map(names).join(" "));
    for (const r of replies.filter((x) => x.status !== 200)) assert.equal(r.body.error, "degraded_unavailable");
    const p = await w.picture();
    assert.equal(p.conversations.length, 1);
    assert.deepEqual(p.conversations[0]!.messages, [PREVIEW]);
    assert.ok(p.trust <= 2 && p.accepted <= 1);
  });

  for (const held of ["thread:create", "read:message_thread_members"] as const) {
    it(`the first process wakes at ${held} after another finished: it adds no second conversation`, async () => {
      const slow = await w.api();
      let finished!: Reply;
      const late = await during(held, () => slow.accept(), async () => {
        finished = await (await w.api({ clockOffsetMs: PAST_LEASE_MS })).accept();
        assert.equal(finished.status, 200, names(finished));
        await slow.advance(PAST_LEASE_MS);
      });
      await w.settle();
      const p = await w.picture();
      assert.equal(p.conversations.length, 1);
      assert.equal(p.empty, 0, "the late process removes the empty thread only it knows about");
      assert.equal(p.request, "accepted", "and does not undo the decision that replaced its own");
      assert.deepEqual(p.conversations[0]!.messages, [PREVIEW]);
      if (late.status === 200) assert.equal(late.body.threadId, finished.body.threadId);
    });
  }

  for (const again of ["request:resume", "thread:create", "request:hold", "members:create", "preview:insert"]) {
    it(`cut short, and cut short again after ${again}: the third attempt finishes it once`, async () => {
      await cutShort("request:accept");
      await cutShort(again, PAST_LEASE_MS);
      const reply = await (await w.api({ clockOffsetMs: 2 * PAST_LEASE_MS })).accept();
      await w.settle();
      assert.equal(reply.status, 200, names(reply));
      const p = await w.picture();
      assert.deepEqual([p.conversations.length, p.conversations[0]!.active, p.conversations[0]!.messages], [1, 2, [PREVIEW]]);
      assert.equal(reply.body.threadId, p.conversations[0]!.id);
      assert.ok(p.trust <= 2 && p.accepted <= 1);
    });
  }

  it("a restore that arrives after another process finished the accept changes nothing", async () => {
    const slow = await w.api();
    const refuse = nth("thread:create");
    const restore = nth("request:restore");
    const hold = gate();
    w.gw.before = async (op): Promise<Fault | void> => {
      if (refuse(op)) return { error: { status: 400, code: "23514", message: "refused by the schedule" } };
      if (restore(op)) await hold.arrive();
      return undefined;
    };
    const pending = slow.accept();
    await hold.reached;
    const finished = await (await w.api({ clockOffsetMs: PAST_LEASE_MS })).accept();
    assert.equal(finished.status, 200, names(finished));
    hold.open();
    const late = await pending;
    assert.equal(late.status, 503);
    assert.equal(late.body.threadId, undefined);
    const p = await w.picture();
    assert.deepEqual([p.request, p.conversations.length], ["accepted", 1]);
  });
});

describe("conversations the two already have", () => {
  it("both are in one: the accept returns it and creates nothing", async () => {
    await oldConversation(w);
    const reply = await (await w.api()).accept();
    await w.settle();
    assert.equal(reply.body.threadId, OLD_THREAD);
    const p = await w.picture();
    assert.deepEqual([p.conversations.length, p.empty], [1, 0]);
    assert.deepEqual(p.conversations[0]!.messages, ["an older message", PREVIEW]);
  });

  it("archived and left: both rejoin the same conversation and the archive choice is not touched", async () => {
    await oldConversation(w, { ana: "2026-11-01T00:00:00.000Z", ben: "2026-11-02T00:00:00.000Z", archived: "2026-10-20T00:00:00.000Z" });
    const reply = await (await w.api()).accept();
    assert.equal(reply.body.threadId, OLD_THREAD);
    for (const user of [ANA, BEN]) {
      assert.equal((await member(user)).left_at, null);
      assert.ok((await member(user)).archived_at);
    }
  });

  it("someone leaves while the accept is rejoining them: the departure stands", async () => {
    await oldConversation(w, { ben: "2026-11-02T00:00:00.000Z" });
    const [a, b] = await Promise.all([w.api(), w.api()]);
    const reply = await during("members:rejoin", () => a.accept(), async () => {
      assert.equal((await b.call(ANA, "POST", `/threads/${OLD_THREAD}/leave`)).status, 200);
    });
    assert.notEqual((await member(ANA)).left_at, null, "a departure newer than the decision was undone");
    assert.notEqual(reply.status, 200);
    assert.equal(reply.body.threadId, undefined);
  });

  it("an event chat of exactly these two is not their direct conversation", async () => {
    // routes/events.ts stores an event's chat with thread_type 'direct'. The
    // next attendee to join would read what is written here.
    await oldConversation(w);
    await w.gw.insert("events", { host_id: BEN, title: "Night market walk", chat_thread_id: OLD_THREAD });
    const reply = await (await w.api()).accept();
    await w.settle();
    assert.equal(reply.status, 200);
    assert.notEqual(reply.body.threadId, OLD_THREAD);
    assert.equal((await w.gw.rows("messages", { thread_id: OLD_THREAD })).some((m) => m.body === PREVIEW), false);
  });

  it("when two already exist, the same one is named whichever was written to last", async () => {
    await seedLegacyHistory(w, async () => {
      const newer = "07070707-0000-4000-8000-000000000007";
      await w.gw.insert("message_threads", { id: newer, created_at: "2026-11-15T00:00:00.000Z" });
      await w.gw.insert("message_thread_members", { thread_id: newer, user_id: ANA }, { thread_id: newer, user_id: BEN });
      await oldConversation(w);
    });
    assert.equal((await w.picture()).conversations.length, 2);
    const api = await w.api();
    const first = await api.accept();
    assert.equal(first.body.threadId, OLD_THREAD, `${first.status} ${names(first)}`);
    await w.settle();
    await w.gw.sql(`UPDATE message_threads SET last_message_at='${new Date(Date.now() + 3_600_000).toISOString()}' WHERE id='${first.body.threadId}'`);
    const opened = await api.call(BEN, "POST", `/users/${ANA}/open-thread`);
    assert.deepEqual([opened.status, opened.body.threadId, opened.body.created], [200, first.body.threadId, false], names(opened));
  });

  it("the other person's own request, accepted afterwards, reaches the same conversation", async () => {
    await w.gw.insert("message_requests", { id: REVERSED, sender_id: BEN, recipient_id: ANA, preview_text: "Hi Ana", created_at: "2026-12-01T10:00:00.000Z" });
    const api = await w.api();
    const first = await api.accept(BEN, REQUEST);
    const second = await api.accept(ANA, REVERSED);
    await w.settle();
    assert.deepEqual([first.status, second.status], [200, 200]);
    assert.equal(second.body.threadId, first.body.threadId);
    const p = await w.picture();
    assert.deepEqual([p.conversations.length, p.empty, p.conversations[0]!.messages.sort()], [1, 0, ["Hi Ana", PREVIEW].sort()]);
  });

  it("a large shared roster does not hide the conversation they have", async () => {
    // PostgREST answers at most db-max-rows rows and says nothing about the rest.
    w.gw.maxRows = 50;
    const circle = "0c0c0c0c-0000-4000-8000-00000000000c";
    await w.gw.insert("message_threads", { id: circle, thread_type: "circle" });
    const crowd = Array.from({ length: 60 }, (_, i) => ({ id: `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111`, handle: `guest${i}` }));
    await w.gw.insert("profiles", ...crowd);
    await w.gw.insert("message_thread_members", { thread_id: circle, user_id: ANA }, ...crowd.map((c) => ({ thread_id: circle, user_id: c.id })));
    await oldConversation(w);
    const reply = await (await w.api()).accept();
    assert.equal(reply.body.threadId, OLD_THREAD, "a second conversation was created beside the first");
    assert.equal((await w.picture()).conversations.length, 1);
  });
});

describe("a block or a lost permission", () => {
  it("a block before the decision is stored cancels the request and the accept loses", async () => {
    const reply = await during("request:accept", async () => (await w.api()).accept(), () => blockNow(BEN, ANA));
    assert.equal(reply.status, 400);
    assert.equal((await w.picture()).conversations.length, 0);
  });

  for (const [blocker, blocked, by] of [[ANA, BEN, "the sender"], [BEN, ANA, "the recipient"]] as const) {
    for (const label of ["read:message_thread_members", "members:create"]) {
      it(`${by} blocks while the accept is at ${label}: no conversation is named, announced or written to`, async () => {
        const reply = await during(label, async () => (await w.api()).accept(), () => blockNow(blocker, blocked));
        await w.settle();
        assert.equal(reply.status, 403, names(reply));
        assert.equal(reply.body.threadId, undefined);
        assert.equal((await w.gw.rows("messages")).length, 0, "the introduction crossed a block");
        const p = await w.picture();
        assert.deepEqual([p.accepted, p.trust], [0, 0]);
      });
    }
  }

  it("a block that cannot be read again is not read as no block", async () => {
    const unreadable = nth("read:blocks", 3);
    w.gw.before = (op) => unreadable(op) || (op.label === "read:blocks" && w.gw.ops.some((o) => o.label === "members:create")) ? { error: { status: 500, code: "57014", message: "timeout" } } : undefined;
    const reply = await (await w.api()).accept();
    assert.equal(reply.status, 503, names(reply));
    assert.equal(reply.body.threadId, undefined);
  });

  it("a retry after a block names nothing, and after the block is lifted it finishes", async () => {
    await cutShort("members:create");
    await w.gw.insert("blocks", { blocker_id: ANA, blocked_id: BEN });
    const refused = await (await w.api({ clockOffsetMs: PAST_LEASE_MS })).accept();
    assert.equal(refused.status, 403, names(refused));
    assert.equal(refused.body.threadId, undefined);
    await w.gw.sql("DELETE FROM blocks");
    const reply = await (await w.api({ clockOffsetMs: PAST_LEASE_MS })).accept();
    assert.equal(reply.status, 200, names(reply));
    assert.equal((await w.picture()).conversations.length, 1);
  });

  it("only the recipient learns anything from a retry", async () => {
    await cutShort("members:create");
    const api = await w.api({ clockOffsetMs: PAST_LEASE_MS });
    const thread = (await w.picture()).conversations[0]!.id;
    for (const who of [ANA, CLEO]) {
      const reply = await api.accept(who);
      assert.equal(reply.status, 403);
      assert.equal(names(reply).includes(thread), false);
      assert.equal(names(reply).includes(ANA), false);
    }
  });

  it("a recipient whose account was suspended gets nothing back", async () => {
    await cutShort("members:create");
    await w.gw.insert("user_account_states", { user_id: BEN, state: "suspended" });
    const reply = await (await w.api({ clockOffsetMs: PAST_LEASE_MS })).accept();
    assert.equal(reply.status, 403, names(reply));
    assert.equal(reply.body.threadId, undefined);
  });

  it("a recipient who finished, then left, is not put back by a stale retry", async () => {
    const api = await w.api();
    const first = await api.accept();
    assert.equal((await api.call(BEN, "POST", `/threads/${first.body.threadId}/leave`)).status, 200);
    const reply = await (await w.api({ clockOffsetMs: PAST_LEASE_MS })).accept();
    assert.equal(reply.status, 400, names(reply));
    assert.equal(reply.body.threadId, undefined);
    assert.equal((await w.picture()).conversations[0]!.active, 1);
  });
});

describe("a later request between the same two, while the accept is stuck", () => {
  const theirs = (created_at: string) => w.gw.insert("message_requests", { id: REVERSED, sender_id: BEN, recipient_id: ANA, created_at });
  const retry = async () => (await w.api({ clockOffsetMs: PAST_LEASE_MS })).accept();

  for (const [when, asked] of [["asked afterwards", null], ["already waiting", "2026-12-01T10:00:00.000Z"]] as const) {
    it(`${when}, and declined since: the old accept does not go round the refusal`, async () => {
      await cutShort("request:accept");
      await theirs(asked ?? new Date().toISOString());
      assert.equal((await (await w.api()).call(ANA, "POST", `/message-requests/${REVERSED}/decline`)).status, 200);
      const reply = await retry();
      assert.equal(reply.status, 400, names(reply));
      const p = await w.picture();
      assert.deepEqual([p.conversations.length, p.empty, p.accepted, p.reversed], [0, 0, 0, "declined"]);
    });
  }

  it("asked afterwards and withdrawn: the old accept does not go round that either", async () => {
    await cutShort("request:accept");
    await theirs(new Date().toISOString());
    assert.equal((await (await w.api()).call(BEN, "POST", `/message-requests/${REVERSED}/cancel`)).status, 200);
    assert.equal((await retry()).status, 400);
    assert.equal((await w.picture()).conversations.length, 0);
  });

  it("still waiting for an answer, or refused before the accept: the accept finishes", async () => {
    await theirs("2026-12-01T10:00:00.000Z");
    await (await w.api({ clockOffsetMs: -60_000 })).call(ANA, "POST", `/message-requests/${REVERSED}/decline`);
    await cutShort("request:accept");
    await w.gw.insert("message_requests", { sender_id: BEN, recipient_id: ANA, created_at: new Date().toISOString() });
    const reply = await retry();
    assert.equal(reply.status, 200, names(reply));
    assert.equal((await w.picture()).conversations.length, 1);
  });

  it("which cannot be read: a retryable refusal, and nothing is opened", async () => {
    await cutShort("request:accept");
    let reads = 0;
    w.gw.before = (op) => op.label === "read:message_requests" && ++reads === 3 ? { error: { status: 500, code: "57014", message: "timeout" } } : undefined;
    const reply = await retry();
    assert.ok(reads >= 3, "fixture check: the read was made");
    assert.equal(reply.status, 503, names(reply));
    assert.equal((await w.picture()).conversations.length, 0);
  });
});

describe("the introduction, when an accept is repeated", () => {
  /** An accept that finished but for its introduction. */
  const withoutIntroduction = async () => { await cutShort("members:create"); return (await w.picture()).conversations[0]!.id; };

  it("one written by an older server, under an id of its own, is recognised", async () => {
    const thread = await withoutIntroduction();
    await w.gw.insert("messages", { thread_id: thread, sender_id: ANA, body: PREVIEW, created_at: (await request()).responded_at });
    assert.equal((await (await w.api()).accept()).body.threadId, thread);
    assert.deepEqual((await w.picture()).conversations[0]!.messages, [PREVIEW]);
  });

  it("is not written in the name of an account that has been deleted", async () => {
    const thread = await withoutIntroduction();
    await w.gw.sql(`UPDATE profiles SET account_status='deleted' WHERE id='${ANA}'`);
    assert.equal((await (await w.api()).accept()).body.threadId, thread);
    assert.deepEqual((await w.picture()).conversations[0]!.messages, []);
  });

  it("is not put back days later, when its absence may be an erasure", async () => {
    const thread = await withoutIntroduction();
    assert.equal((await (await w.api({ clockOffsetMs: 48 * 60 * 60_000 })).accept()).body.threadId, thread);
    assert.deepEqual((await w.picture()).conversations[0]!.messages, []);
  });

  it("does not move the conversation back past a message sent since", async () => {
    const thread = await withoutIntroduction();
    const later = new Date(Date.now() + 3_600_000).toISOString(); // a fixed date here has passed once
    await w.gw.insert("messages", { thread_id: thread, sender_id: BEN, body: "hello", created_at: later });
    await w.gw.sql(`UPDATE message_threads SET last_message_at='${later}' WHERE id='${thread}'`);
    await (await w.api()).accept();
    assert.equal((await w.picture()).conversations[0]!.messages.length, 2);
    assert.equal(Date.parse((await w.gw.rows("message_threads", { id: thread }))[0]!.last_message_at), Date.parse(later));
  });
});

describe("what cannot be read is not called a success", () => {
  for (const label of ["read:message_requests", "read:message_thread_members", "read:message_threads", "read:events"]) {
    it(`a retry that cannot answer ${label} is a retryable refusal`, async () => {
      await cutShort("members:create");
      w.gw.before = (op) => op.label === label ? { error: { status: 500, code: "57014", message: "timeout" } } : undefined;
      const reply = await (await w.api({ clockOffsetMs: PAST_LEASE_MS })).accept();
      assert.equal(reply.status, 503, names(reply));
      assert.equal(reply.body.threadId, undefined);
      const p = await w.picture();
      assert.deepEqual([p.request, p.conversations.length], ["accepted", 1]);
    });
  }

  it("a decision whose reply was lost is reported as unknown, not as a database fault to ignore", async () => {
    const match = nth("request:accept");
    w.gw.after = (op) => match(op) ? { drop: true } : undefined;
    const reply = await (await w.api()).accept();
    assert.equal(reply.status, 503, names(reply));
    assert.equal(reply.body.retryable, true);
  });

  it("a conversation with one person missing is never returned", async () => {
    await cutShort("members:create");
    await w.gw.sql(`DELETE FROM message_thread_members WHERE user_id='${ANA}'`);
    w.gw.before = (op) => op.label === "members:create" ? { error: { status: 500, code: "57014", message: "timeout" } } : undefined;
    const broken = (await w.gw.rows("message_threads"))[0]!.id;
    const reply = await (await w.api({ clockOffsetMs: PAST_LEASE_MS })).accept();
    assert.notEqual(reply.status, 200);
    assert.equal(names(reply).includes(broken), false);
  });
});

it("positive control: an undisturbed accept", async () => {
  const reply = await (await w.api()).accept();
  await w.settle();
  assert.deepEqual([reply.status, reply.body.status, reply.body.requestId], [200, "accepted", REQUEST]);
  const p = await w.picture();
  assert.equal(p.conversations[0]!.id, reply.body.threadId);
  assert.deepEqual([p.conversations.length, p.conversations[0]!.active, p.conversations[0]!.messages, p.trust, p.accepted, p.empty], [1, 2, [PREVIEW], 2, 1, 0]);
  assert.equal((await request()).status, "accepted");
  assert.deepEqual([...w.gw.unmodelled], [], "a table the fixture does not store was consulted");
});

it("asking again after a finished accept names the same conversation and repeats nothing", async () => {
  const first = await (await w.api()).accept();
  await w.settle();
  const before = await w.picture();
  const answered = (await request()).responded_at;
  const again = await (await w.api({ clockOffsetMs: PAST_LEASE_MS })).accept();
  await w.settle();
  assert.equal(again.status, 200, names(again));
  assert.equal(again.body.threadId, first.body.threadId);
  assert.deepEqual(await w.picture(), before);
  assert.equal((await request()).responded_at, answered, "the time of the decision is not rewritten by a retry");
});
