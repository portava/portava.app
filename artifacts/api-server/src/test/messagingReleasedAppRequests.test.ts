/**
 * messagingReleasedAppRequests — the chat requests of the released app against today's routes.
 *
 * A phone that has not been updated goes on asking in the form it was built with. `released` below is that form, taken
 * from src/services/messaging.ts, src/hooks/useMessaging.ts and CancelRequestButton.tsx of the app at 9cb623a50e, the
 * last state of `main` before the requests were changed: the same addresses, no body, and the same reading of an answer.
 * That app knows neither `reason: "already_accepted"` nor `alreadyAccepted`, `acceptUnfinished` or `degraded`. So this
 * suite asks two things: that today's routes still take each request, and that the old reading of the answer is true.
 * The real routes run in child processes against durable, simulated storage. The other direction, today's app and an
 * older server, is in the app: messagingOlderServer.component.test.tsx.
 *
 * NOT here: sending a request. It reads tables this storage does not have; its form has not changed.
 *
 * Run: node --import tsx/esm --test src/test/messagingReleasedAppRequests.test.ts
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  makeWorld, killAfter, nth, ANA, BEN, CLEO, REQUEST, PREVIEW, PAST_LEASE_MS,
  type Api, type Reply, type World,
} from "./helpers/acceptRecoveryWorld.ts";

let w: World;
beforeEach(async () => { w = await makeWorld(); });
afterEach(async () => { await w.close(); });

// ── the released app ─────────────────────────────────────────────────────────

interface Read { ok: boolean; data: any; errorKind?: string; retryable?: boolean; message?: string }
const KNOWN = ["unauthenticated", "forbidden", "not_found", "invalid_payload", "db_error", "rate_limited"];
/** Its apiGet / apiPost and mapApiError: a code it does not know is read as `db_error`, and only these fields are looked at. */
function read(reply: Reply): Read {
  assert.equal(reply.lost, undefined, "fixture check: the server answered");
  if (reply.status >= 200 && reply.status < 300) return { ok: true, data: reply.body };
  const code = reply.body?.error ?? "db_error";
  return {
    ok: false, data: null, errorKind: KNOWN.includes(code) ? code : "db_error",
    retryable: reply.status >= 500 || reply.status === 429, message: reply.body?.message ?? `API ${reply.status}`,
  };
}
const released = (api: Api, who: string) => ({
  incoming: async () => read(await api.call(who, "GET", "/me/message-requests")),
  outgoing: async (userId: string) => read(await api.call(who, "GET", `/users/${userId}/outgoing-request`)),
  accept: async (id = REQUEST) => read(await api.call(who, "POST", `/message-requests/${id}/accept`)),
  decline: async (id = REQUEST) => read(await api.call(who, "POST", `/message-requests/${id}/decline`)),
  cancel: async (id = REQUEST) => read(await api.call(who, "POST", `/message-requests/${id}/cancel`)),
});
/** What its inbox does with an answer to Accept: opens the conversation, or stays on the page. */
const opens = (r: Read): string | null => (r.ok && r.data?.threadId ? r.data.threadId : null);
/** What its Cancel button says of an answer. */
const cancelSays = (r: Read) => (r.ok ? "withdrawn" : r.errorKind === "invalid_payload" ? "Already answered" : "Not cancelled");
/** `res.data.requests` of its inbox. */
const listed = async (person: ReturnType<typeof released>): Promise<any[]> => {
  const r = await person.incoming();
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.data.requests;
};

describe("the released app asks, and today's server answers", () => {
  it("its list draws a request from the fields it knows", async () => {
    const [row, ...more] = await listed(released(await w.api(), BEN));
    assert.equal(more.length, 0);
    assert.deepEqual([row.requestId, row.previewText, row.createdAt.slice(0, 19), row.origin ?? null], [REQUEST, PREVIEW, "2026-12-01T09:00:00", null]);
    assert.equal(row.sender.id, ANA);
    assert.equal(row.sender.handle, "ana");
    // It prints the name and falls back to the handle. None of these may be left out.
    for (const field of ["name", "avatarUrl", "city", "language"]) assert.ok(field in row.sender, field);
  });

  it("Accept opens the conversation, and the request is gone from both sides", async () => {
    const api = await w.api(), ana = released(api, ANA), ben = released(api, BEN);
    assert.deepEqual((await ana.outgoing(BEN)).data, { pending: true, requestId: REQUEST });
    const answer = await ben.accept();
    const [conversation, ...others] = (await w.picture()).conversations;
    assert.equal(others.length, 0);
    assert.deepEqual([opens(answer), answer.data.status], [conversation!.id, "accepted"]);
    assert.deepEqual(await listed(ben), []);
    assert.deepEqual((await ana.outgoing(BEN)).data, { pending: false, requestId: null });
  });

  it("Accept on a second phone opens the same conversation, and makes no second one", async () => {
    const api = await w.api(), first = opens(await released(api, BEN).accept());
    assert.ok(first);
    assert.equal(opens(await released(api, BEN).accept()), first);
    assert.deepEqual((await w.picture()).conversations.map((c) => [c.id, c.messages]), [[first, [PREVIEW]]]);
  });

  it("Accept again after they left the conversation is refused, and does not bring them back", async () => {
    const api = await w.api(), ben = released(api, BEN), thread = opens(await ben.accept());
    assert.equal((await api.call(BEN, "POST", `/threads/${thread}/leave`)).status, 200);
    const again = await ben.accept();
    assert.deepEqual([opens(again), again.errorKind, again.message], [null, "invalid_payload", "Request is already accepted"]);
    assert.deepEqual((await w.picture()).conversations.map((c) => c.active), [1]);
  });

  it("Decline is confirmed, and the request is gone", async () => {
    const ben = released(await w.api(), BEN);
    const answer = await ben.decline();
    assert.deepEqual([answer.ok, answer.data.status], [true, "declined"]);
    assert.deepEqual(await listed(ben), []);
    assert.equal((await w.picture()).request, "declined");
  });

  it("Cancel withdraws it", async () => {
    const api = await w.api();
    assert.equal(cancelSays(await released(api, ANA).cancel()), "withdrawn");
    assert.deepEqual(await listed(released(api, BEN)), []);
    assert.equal((await w.picture()).request, "cancelled");
  });
});

describe("the released app is refused in words it knows", () => {
  /** [what happened first, who asks, what, the words it reads] */
  const CLOSED: Array<[string, (api: Api) => Promise<Read>, (api: Api) => Promise<Read>, string]> = [
    ["decline after an accept", (api) => released(api, BEN).accept(), (api) => released(api, BEN).decline(), "Request is already accepted"],
    ["cancel after an accept", (api) => released(api, BEN).accept(), (api) => released(api, ANA).cancel(), "Request is already accepted"],
    ["accept after a decline", (api) => released(api, BEN).decline(), (api) => released(api, BEN).accept(), "Request is already declined"],
    ["cancel after a decline", (api) => released(api, BEN).decline(), (api) => released(api, ANA).cancel(), "Request is already declined"],
    // Not that release's words: since 2026-12-22 a recipient is not told that it was withdrawn. Its inbox shows none of them.
    ["accept after a cancellation", (api) => released(api, ANA).cancel(), (api) => released(api, BEN).accept(), "This request is no longer available"],
    ["decline after a cancellation", (api) => released(api, ANA).cancel(), (api) => released(api, BEN).decline(), "This request is no longer available"],
  ];
  for (const [what, first, then, message] of CLOSED) {
    it(what, async () => {
      const api = await w.api();
      assert.equal((await first(api)).ok, true);
      const before = await w.picture();
      const answer = await then(api);
      // The words the server of that release used, and nothing that release would try again by itself.
      assert.deepEqual(answer, { ok: false, data: null, errorKind: "invalid_payload", retryable: false, message });
      assert.equal(cancelSays(answer), "Already answered");
      const after = await w.picture();
      assert.deepEqual([after.request, after.conversations], [before.request, before.conversations]);
    });
  }

  it("somebody else's request and one that does not exist", async () => {
    const api = await w.api(), cleo = released(api, CLEO), nowhere = "a9a9a9a9-0000-4000-8000-000000000009";
    for (const what of ["accept", "decline", "cancel"] as const) {
      assert.equal((await cleo[what]()).errorKind, "forbidden", what);
      assert.equal((await cleo[what](nowhere)).errorKind, "not_found", what);
    }
    assert.equal((await w.picture()).request, "pending");
  });
});

describe("an accept that stopped partway, seen by the released app", () => {
  beforeEach(async () => {
    const api = await w.api();
    killAfter(w, api, nth("request:accept"));
    assert.equal((await api.accept()).lost, true, "fixture check: the process died before replying");
    w.gw.after = null;
  });

  it("while it may still be running, nothing claims an acceptance or a decline", async () => {
    const ben = released(await w.api(), BEN);
    for (const answer of [await ben.accept(), await ben.decline()]) {
      // It has no word for "try again shortly": it reads a failure it may repeat, and prints the sentence.
      assert.deepEqual([answer.ok, opens(answer), answer.errorKind, answer.retryable], [false, null, "db_error", true]);
      assert.ok((answer.message ?? "").length > 0);
    }
    assert.deepEqual(await listed(ben), []);
  });

  it("later its list has the request again, and the same Accept finishes it", async () => {
    const ben = released(await w.api({ clockOffsetMs: PAST_LEASE_MS }), BEN);
    const rows = await listed(ben);
    assert.deepEqual(rows.map((r) => [r.requestId, r.previewText, r.sender.id]), [[REQUEST, PREVIEW, ANA]]);
    const answer = await ben.accept();
    const { conversations } = await w.picture();
    assert.equal(conversations.length, 1);
    assert.equal(opens(answer), conversations[0]!.id);
    assert.deepEqual(await listed(ben), []);
  });

  it("later its Decline ends it instead", async () => {
    const ben = released(await w.api({ clockOffsetMs: PAST_LEASE_MS }), BEN);
    const answer = await ben.decline();
    assert.deepEqual([answer.ok, answer.data?.status], [true, "declined"]);
    assert.deepEqual([(await w.picture()).request, await listed(ben)], ["declined", []]);
  });

  it("its Cancel is told that the request was answered, never that it was withdrawn", async () => {
    assert.equal(cancelSays(await released(await w.api({ clockOffsetMs: PAST_LEASE_MS }), ANA).cancel()), "Already answered");
    assert.equal((await w.picture()).request, "accepted");
  });
});
