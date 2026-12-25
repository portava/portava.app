/**
 * What people are told about a Trail payment that something else did not end
 * (4395), over the real routers on loopback HTTP, and who may ask to cancel one.
 *
 * A trip, a place on a trip and a review each end at once. A payment that was
 * started ends only at the card processor, so whoever ends the one hears about
 * their own other. 'pending' and 'unknown' are the only two words, and 'unknown'
 * is said whenever the payments could not be read: a failed read is not "none".
 * The payments themselves are tested on the real schema
 * (db/trailPaymentCancellation.db.test.ts).
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { logger } from "../lib/logger.js";
import { _setTestFetch } from "../lib/push.js";
import { wholeTrailReviews } from "../lib/masterRanking/wholeTrail.js";
import { getTrailFareReleaseStatus, runTrailFareReleaseTick, startTrailFareReleaseSweep, stopTrailFareReleaseSweep } from "../lib/trailFareReleaseSweep.js";
import { tellIfEnded, tellMemberLeft, tellTripEnded } from "../domain/trips/policies/trailPaymentNotice.js";
import { _resetTripPushBudget, sendTripPush } from "../domain/trips/policies/tripPush.js";
import adminTrailPaymentsRouter from "../routes/adminTrailPayments.js";
import { closeFareCase, releaseDueHolds } from "../services/payments/trailFareAuthority.js";
import { createFakePaymentProvider } from "../services/payments/FakePaymentProvider.js";
import { makeRulesDb } from "./helpers/fakeTrailRulesDb.js";
import { awaitLoggerTransportReady } from "./helpers/loggerTransportReady.js";
import { noticeAudienceAllowed } from "../services/notifications/noticeAudience.js";
import { makeClient } from "./highlightRouteHarness.js";

const uid = (n: number) => `af000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ADMIN = uid(1), ANA = uid(2), BEN = uid(3), TRIP = uid(4), OLD = uid(5), NEW = uid(6), PAYMENT = uid(7), SESSION = uid(8);
type Answer = { data: any; error: any };
const ok = (data: unknown): Answer => ({ data, error: null });
const FAILED: Answer = { data: null, error: { message: "Synthetic database unavailable" } }, OLDER: Answer = { data: null, error: { code: "SCHEMA_MISSING", message: "4395" } };

/** A started payment with everything the server reads. `pending` undefined is how a database from before 4385 sends it. */
const payment = (pending: boolean | undefined, more: object = {}) => ({
  id: PAYMENT, created_at: "2026-12-18T10:00:00Z", request: OLD, version: uid(20), quote: uid(21), line: 3, provider: "synthetic-desk", amount: 1200, currency: "USD", until: 4_000_000_000,
  last_verified: { at: "2026-12-18T10:00:00Z", captured: 0, refunded: 0, capturable: 1200, state: "requires_capture" }, native_canceled: false, void_requested: false, withdrawn: false, claimed: true, intent: null,
  binding: { trip_id: TRIP, revision_digest: "a".repeat(64), quote_digest: "b".repeat(64), payer: BEN, amount_minor: 1200, currency: "USD",
    native_amount_minor: 1200, issuer: "synthetic-desk", booking: "B-1", native_receipt: "R-1", locator: { trip: TRIP, request: OLD, quote: uid(21), line: 3, receipt: "R-1" },
    settlement: { processor: "fake", chargeModel: "platform", recipientRef: null, recipientCountry: null } },
  ...(pending === undefined ? {} : { capture_pending: pending, cancel_requested: false }), ...more,
});
/** How the database names payers with a started payment. `told`: their notice is on record. */
const due = (...payers: string[]) => ok(payers.map((payer) => ({ trip: TRIP, payer, told: false, since: "2026-12-18T10:00:00Z" })));
const told = (...payers: string[]) => ok(payers.map((payer) => ({ trip: TRIP, payer, told: true, since: null })));
const mine = (...rows: object[]) => ({ trail_fare_instruction: () => ok({ instructions: rows }) });

function world(rpc: Record<string, (args: any) => Answer> = {}) {
  const db = makeRulesDb({
    profiles: [ADMIN, ANA, BEN].map((id) => ({ id, role: id === ADMIN ? "admin" : "user", account_status: "active", expo_push_token: `ExponentPushToken[${id.slice(-1)}]` })),
    trips: [{ id: TRIP, owner_id: ANA, title: "Lisbon" }],
    feature_flags: [{ flag: "push_notifications_enabled", enabled: true }],
  }, { rpc: { notification_insert_unless_duplicate: ({ p_row }) => { notices.push(p_row); return ok({ outcome: "created", row: { id: uid(900 + notices.length), ...p_row } }); }, trail_fare_payer_told: () => ok(null), trail_fare_due_reads: () => ok([]), trail_fare_due_credits: () => ok([]), trail_fare_untold_news: () => ok([]), ...rpc } });
  _setTestClient(db as any, true);
  return { db: db as any, asked: () => db.writes.filter((w) => w.op === "rpc").map((w) => [w.table, w.rows]) };
}
const pushes: any[] = [], notices: any[] = [];
_setTestFetch((async (_url: unknown, init: RequestInit) => {
  const sent = [JSON.parse(String(init.body))].flat();
  pushes.push(...sent);
  return new Response(JSON.stringify({ data: sent.map(() => ({ status: "ok", id: "ticket" })) }), { status: 200 });
}) as typeof fetch);
afterEach(() => { pushes.length = notices.length = 0; _resetTripPushBudget(); });
before(async () => { await awaitLoggerTransportReady(); }); // one test below mocks setTimeout (testTimerLoggerReady)
after(() => { _setTestFetch(null); _clearTestClient(); });
const settled = () => new Promise((r) => setTimeout(r, 25));

describe("ending a trip while a Trail payment has no outcome", () => {
  const ended = async (payers: Answer, repeated = false, more: Record<string, () => Answer> = {}) => {
    const { db } = world({ trail_fare_pending_payers: () => payers, ...more }), headers: Record<string, string> = {};
    await tellTripEnded({ setHeader: (k: string, v: string) => { headers[k] = v; }, appendHeader: () => {} } as any, db, TRIP, ANA, repeated);
    await settled();
    return { told: headers["X-Trail-Payment"] ?? null, stored: notices.splice(0).map((n) => n.user_id), pushed: pushes.splice(0).map((p) => [p.to, p.data.type, p.data.tripId, p.body]) };
  };
  const HIS = [`ExponentPushToken[${BEN.slice(-1)}]`, "trail_payment_pending", TRIP, "Your payment for Lisbon may still go through. It was not cancelled or refunded."];

  it("tells the person acting about their own payment only, and every other payer about theirs", async () => {
    assert.deepEqual(await ended(due(ANA)), { told: "pending", stored: [ANA], pushed: [] }, "also kept in the app: an older app does not read the header");
    assert.deepEqual(await ended(due(BEN)), { told: null, stored: [BEN], pushed: [HIS] }, "somebody else's payment is not the owner's to hear about");
    assert.deepEqual(await ended(due(ANA, BEN)), { told: "pending", stored: [ANA, BEN], pushed: [HIS] });
    assert.deepEqual(await ended(ok([])), { told: null, stored: [], pushed: [] });
  });

  it("a push sent again still reaches the payer whose place ended, and no other trip notice does", async () => {
    const { db } = world({ trail_fare_pending_payers: () => due(BEN) });
    await tellMemberLeft(db, TRIP, BEN);
    const row = notices[0], people = (status: string) => makeClient({ profiles: [{ id: BEN, role: "user", account_status: "active" }], blocks: [], trips: [{ id: TRIP, owner_id: ANA }], trip_members: [{ trip_id: TRIP, user_id: BEN, role: "member", status }] }) as never;
    // As the retry asks it: only what the stored notice says.
    const allowed = (status: string, source_type = row.source_type) => noticeAudienceAllowed(people(status), { userId: row.user_id, actorId: null, category: row.category, sourceType: source_type, sourceId: row.source_id }, {});
    assert.deepEqual([row.event_type, row.source_id, await allowed("left"), await allowed("accepted")], ["trip.payment_pending", TRIP, true, true]);
    assert.deepEqual([await allowed("left", "trips"), await allowed("accepted", "trips")], [false, true], "an ordinary notice of the trip");
    await settled();
  });

  it("says that it could not check when it could not", async () => {
    assert.deepEqual(await ended(FAILED), { told: "unknown", stored: [], pushed: [] });
    assert.deepEqual(await ended(ok("not a list")), { told: "unknown", stored: [], pushed: [] });
  });

  it("before 4395, looks the person's own payment up, and says when that cannot be told either", async () => {
    const before4385 = (more: object) => payment(undefined, more), none = { stored: [], pushed: [] };
    for (const [why, rpc, told] of [
      ["started", mine(payment(false), payment(true)), "pending"],
      ["held, its permission stands", mine(payment(false)), null],
      ["none", mine(), null],
      ["the list cannot be read", { trail_fare_instruction: () => FAILED }, "unknown"],
      ["4385 is missing too: a hold and a started capture look the same", mine(before4385({})), "unknown"],
      ["the same, never sent", mine(before4385({ claimed: false, last_verified: null })), null],
      ["the same, taken", mine(before4385({ last_verified: { at: "2026-12-18T10:00:00Z", captured: 1200, refunded: 0, capturable: 0, state: "succeeded" } })), null],
      ["the same, cancelled", mine(before4385({ last_verified: { at: "2026-12-18T10:00:00Z", captured: 0, refunded: 0, capturable: 0, state: "canceled" } })), null],
    ] as const) assert.deepEqual(await ended(OLDER, false, rpc), { told, ...(told === "pending" ? { stored: [ANA], pushed: [] } : none) }, why);
  });

  it("logs that the other payers cannot be named before 4395, and only then", async (t) => {
    const logged: string[] = [];
    t.mock.method(logger as any, "warn", (_: unknown, text: string) => { logged.push(text); });
    const gap = async (payers: Answer, rpc = {}) => { logged.length = 0; await ended(payers, false, rpc); return logged.filter((text) => /other payers cannot be looked up/.test(text)).length; };
    assert.equal(await gap(OLDER, mine()), 1);
    assert.equal(await gap(due()), 0);
  });

  it("answers a repeated request the same, and notifies whoever was not told the first time and nobody else", async () => {
    assert.deepEqual(await ended(told(ANA, BEN), true), { told: "pending", stored: [], pushed: [] });
    assert.deepEqual(await ended(told(ANA, BEN)), { told: "pending", stored: [], pushed: [] }, "archived after it was cancelled");
    assert.deepEqual(await ended(ok([...told(ANA).data, ...due(BEN).data]), true), { told: "pending", stored: [BEN], pushed: [HIS] });
    // Before 4395 nobody can say who was told.
    assert.deepEqual(await ended(OLDER, true, mine(payment(true))), { told: "pending", stored: [], pushed: [] });
  });

  it("keeps the notice when the push is held back or has no device, and pushes when the notice could not be kept", async () => {
    const title = "Trail payment still pending", body = "Your payment for Lisbon may still go through. It was not cancelled or refunded.", actionUrl = `/trip/${TRIP}?show=payments`;
    const told = async (rpc: Record<string, () => Answer> = {}, change?: (db: any) => void) => {
      const { db, asked } = world({ trail_fare_pending_payers: () => due(BEN), ...rpc });
      change?.(db);
      await tellMemberLeft(db, TRIP, BEN);
      const kept = notices.splice(0).map((n) => [n.user_id, n.category, n.title, n.body, n.action_url, n.source_id]);
      await settled();
      marked.push(asked().filter(([f]: any) => f === "trail_fare_payer_told").map(([, a]: any) => [a.target, a.payer_id]));
      return { kept, pushed: pushes.splice(0).map((p) => [p.title, p.body, p.data.actionUrl, typeof p.data.notificationId]) };
    }, marked: unknown[] = [];
    const KEPT = [[BEN, "trips", title, body, actionUrl, TRIP]];
    assert.deepEqual(await told(), { kept: KEPT, pushed: [[title, body, actionUrl, "string"]] });
    _resetTripPushBudget();
    const { db } = world();
    for (let n = 0; n < 8; n++) await sendTripPush(db, { userId: BEN, tokens: ["ExponentPushToken[3]"] }, { title: "t", body: "b", data: { type: "trip_join_approved", tripId: TRIP } });
    assert.equal(pushes.splice(0).length, 5, "the hour's other pushes are used up");
    assert.deepEqual(await told(), { kept: KEPT, pushed: [[title, body, actionUrl, "string"]] }, "they do not hold this one back");
    assert.deepEqual(await told({}, (db) => { db.tables.profiles.find((p: any) => p.id === BEN).expo_push_token = null; }), { kept: KEPT, pushed: [] });
    assert.deepEqual(marked.splice(0), [[[TRIP, BEN]], [[TRIP, BEN]], [[TRIP, BEN]]], "each is marked once its notice is stored");
    const there = (created_at: string) => (db: any) => { db.tables.notifications = [{ id: uid(99), user_id: BEN, event_type: "trip.payment_pending", source_id: TRIP, created_at }]; };
    const lost = { notification_insert_unless_duplicate: () => FAILED }, again = { notification_insert_unless_duplicate: () => ok({ outcome: "duplicate", reason: "recent" }) };
    assert.deepEqual([await told(lost), marked.splice(0)], [{ kept: [], pushed: [] }, [[]]], "the sweep tries again, and the push goes with the notice");
    assert.deepEqual([await told(again), marked.splice(0)], [{ kept: [], pushed: [] }, [[]]], "a duplicate of something that is not there is not a notice");
    assert.deepEqual([await told({}, there("2026-12-18T10:00:05Z")), marked.splice(0)], [{ kept: [], pushed: [] }, [[[TRIP, BEN]]]], "there already: marked, and nothing is sent again");
    assert.deepEqual([await told({}, there("2026-12-17T10:00:00Z")), marked.splice(0)], [{ kept: KEPT, pushed: [[title, body, actionUrl, "string"]] }, [[[TRIP, BEN]]]], "a notice from before this payment is about another one");
    assert.deepEqual([await told({ trail_fare_payer_told: () => FAILED }), marked.splice(0).length], [{ kept: KEPT, pushed: [[title, body, actionUrl, "string"]] }, 1], "told, although that could not be marked");
    // Before 4395 nothing tries again, so the push is all there is.
    const older = { trail_fare_pending_payers: () => OLDER, ...mine(payment(true)) };
    assert.deepEqual([await told({ ...older, ...lost }), await told({ ...older, ...again }), marked.splice(0)], [{ kept: [], pushed: [[title, body, actionUrl, "undefined"]] }, { kept: [], pushed: [] }, [[], []]]);
  });

  it("an edit that cancels or archives the trip says the same, and any other edit says nothing", async () => {
    for (const [before, after, told] of [["planning", "cancelled", "pending"], ["active", "archived", "pending"], ["cancelled", "archived", "pending"], ["cancelled", "cancelled", null], ["planning", "active", null], ["planning", undefined, null]] as const) {
      const { db, asked } = world({ trail_fare_pending_payers: () => due(ANA) }), headers: Record<string, string> = {};
      await tellIfEnded({ setHeader: (k: string, v: string) => { headers[k] = v; }, appendHeader: () => {} } as any, db, TRIP, ANA, before, after);
      assert.deepEqual([headers["X-Trail-Payment"] ?? null, asked().length > 0], [told, told !== null], `${before} to ${after}`);
    }
  });

  it("a removed member hears about their own payment, and nobody else hears of it", async () => {
    for (const [payers, pushed] of [[due(BEN), [HIS]], [due(ANA, BEN), [HIS]], [due(ANA), []], [told(BEN), []], [due(), []], [FAILED, []]] as const) {
      const { db } = world({ trail_fare_pending_payers: () => payers });
      await tellMemberLeft(db, TRIP, BEN);
      await settled();
      assert.deepEqual(notices.splice(0).map((n) => n.user_id), pushed.map(() => BEN));
      assert.deepEqual(pushes.splice(0).map((p) => [p.to, p.data.type, p.data.tripId, p.body]), pushed, JSON.stringify(payers));
    }
  });
});

describe("over HTTP", () => {
  const app = express();
  app.use(express.json());
  app.use(adminTrailPaymentsRouter);
  app.use("/trips/:tripId/plan/whole-trails", wholeTrailReviews);
  const server = http.createServer(app);
  let base = "";
  before(async () => { await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r())); base = `http://127.0.0.1:${(server.address() as any).port}`; });
  after(() => server.close());
  /** A device session is part of the token when a review is opened. The fake client takes the token's subject for the person. */
  const token = (who: string) => ["e30", Buffer.from(JSON.stringify({ sub: who, session_id: SESSION })).toString("base64url"), "x"].join(".");
  async function call(rpc: Record<string, () => Answer>, who: string, method: string, path: string, body?: unknown) {
    const { db, asked } = world(rpc);
    db.auth.getUser = async (t: string) => ({ data: { user: { id: JSON.parse(Buffer.from(t.split(".")[1]!, "base64url").toString()).sub } }, error: null });
    const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${token(who)}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const logged = db.writes.filter((x: any) => x.table === "admin_access_log").flatMap((x: any) => x.rows).map((x: any) => [x.admin_id, x.record_type, x.record_id, x.action_taken, x.reason]);
    return { status: r.status, body: await r.json() as any, cache: r.headers.get("cache-control"), asked: asked(), logged };
  }
  const review = `/trips/${TRIP}/plan/whole-trails`;

  for (const [history, said] of [[ok({ instructions: [payment(true)] }), "pending"], [FAILED, "unknown"], [ok({ instructions: [payment(false)] }), undefined]] as const) {
    it(`replacing a review, with its payment ${said ?? "not started"}: it is opened, and the answer ${said ? "names the old payment" : "adds nothing"}`, async () => {
      const open = { id: NEW, replaces: OLD, context: uid(10), layout: uid(11), plan: uid(12), attendees: [BEN], payers: [BEN] };
      const r = await call({ open_trail_itinerary: () => ok({ request: NEW, active: true }), trail_fare_instruction: () => history }, BEN, "POST", review, open);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual([r.body.request, r.body.active], [NEW, true]);
      assert.equal(r.body.previous_payment, said, JSON.stringify(r.body));
      assert.deepEqual(r.asked.filter(([f]) => f === "trail_fare_instruction").map(([, a]: any) => [a.actor, a.target, a.request_id, a.op]), [[BEN, TRIP, OLD, "history"]], "his own, of the old review");
    });
  }

  it("a first review asks about no payment, and one that was refused says nothing about any", async () => {
    const open = { id: NEW, replaces: null, context: uid(10), layout: uid(11), plan: uid(12), attendees: [BEN], payers: [BEN] };
    const first = await call({ open_trail_itinerary: () => ok({ request: NEW, active: true }) }, BEN, "POST", review, open);
    assert.deepEqual([first.status, first.body, first.asked.length], [200, { request: NEW, active: true }, 1]);
    const refused = await call({ open_trail_itinerary: () => ok({ error: "conflict" }) }, BEN, "POST", review, { ...open, replaces: OLD });
    assert.deepEqual([refused.status, refused.body.previous_payment, refused.asked.length], [409, undefined, 1]);
  });

  const LISTED = { instruction: PAYMENT, trip: TRIP, request: OLD, payer: BEN, provider: "synthetic-desk", amount: 1200, currency: "USD", linked: true, over: false, capture_started_at: "2026-12-18T10:00:00Z", permission_ended_at: null,
    cancel_requested_at: null, operator_canceled_at: null, operator_case: null, release_tries: 0, release_tried_at: null, last_verified: null, carrier_answered_at: "2026-12-19T13:00:00Z", taken: false, others_unpaid: false, blocks_new_fare: false, share_waiting: true, earlier_payment: null,
    withdrawal_paused: false, withdrawal_requested_at: null, others_withdrawing: false, case_closed_at: null, case_closed_ref: null, refund_refused: false, refund_unanswered: false, refund_accepted: false, refund_after_close: false, credit_held: false, credit_short: false, refund_waiting: false, case_open: false, seen: "c".repeat(64), returned_twice: false, return_owed: 0, returned_outside: 0,
    dispute_open: false, bank_after_return: false, refund_after_return: false, return_corrected: false, refund_undone: false, refund_ended: false, credit_changed: false, by_hand: 0, payer_can_take: 0, with_processor: 0, case_by_hand: 0, promise_void: 0, promise_other: 0, unclaimed: 300, left: 1200, bank_returned: 0, refunded_directly: 0, maybe_replaced: ["credit-1"], refunds: [{ credit: "credit-1", amount: 500, state: "refused", sent: 0, owes: 500, same_as: null, asks: null, guess: false }, { credit: "credit-2", amount: 500, state: "held", sent: 0, owes: 500, same_as: null, asks: "new", guess: false }] };
  // This database does not send a credit back by itself (trailCreditReturn.test.ts has one that does).
  const SHOWN = { ...LISTED, by_itself: [] };
  const cancel = `/admin/trail-payments/${PAYMENT}/cancel`, close = `/admin/trail-payments/${PAYMENT}/close`;
  const ENTRY = uid(90), record = `/admin/trail-payments/${PAYMENT}/returns`, correct = `/admin/trail-payments/returns/${ENTRY}/correct`, BY_HAND = { case: "CASE-1", entry: ENTRY, amount_minor: 600 }, CLOSE = { case: "CASE-1", seen: "c".repeat(64), by_hand_minor: 500 }, find = "/admin/trail-payments/find?word=CASE-1", replaced = `/admin/trail-payments/${PAYMENT}/replaced`, SAME = { case: "CASE-1", entry: ENTRY, credit: "credit-1", same_as: "credit-2" };

  it("only an administrator reads the open payments or asks to cancel one; for anybody else no function is called", async () => {
    const all = { trail_fare_payment_window: () => ok({ payments: [LISTED], next: null }), trail_fare_operator_cancel: () => ok({ error: "conflict" }) };
    for (const [method, path, body] of [["GET", "/admin/trail-payments", undefined], ["POST", cancel, { case: "CASE-1" }], ["POST", close, CLOSE],
      ["GET", "/admin/trail-payments/returns", undefined], ["GET", find, undefined], ["POST", replaced, SAME], ["POST", record, BY_HAND], ["POST", correct, { case: "CASE-1" }]] as const) {
      const r = await call(all, BEN, method, path, body);
      assert.deepEqual([r.status, r.asked], [403, []], path);
    }
    const r = await call(all, ADMIN, "GET", "/admin/trail-payments");
    assert.deepEqual(r.logged, [[ADMIN, "trip", "list", "view", "trail payments"]]);
    assert.deepEqual([r.status, r.body, r.cache], [200, { payments: [SHOWN], next: null }, "private, no-store"]);
    const page = await call({ trail_fare_payment_window: () => ok({ payments: [], next: uid(149) }) }, ADMIN, "GET", `/admin/trail-payments?after=${PAYMENT}`);
    assert.deepEqual([page.body, page.asked], [{ payments: [], next: uid(149) }, [["trail_fare_payment_window", { after_id: PAYMENT }]]]);
    const full = Array.from({ length: 50 }, (_, n) => ({ ...LISTED, instruction: uid(100 + n) }));
    const end = await call({ trail_fare_payment_window: () => ok({ payments: full, next: null }) }, ADMIN, "GET", "/admin/trail-payments");
    assert.deepEqual(end.body, { payments: full.map((x) => ({ ...x, by_itself: [] })), next: null });
  });

  it("closing a case names one too, and is on record whether or not it is refused", async () => {
    const answer = (data: unknown) => ({ trail_fare_operator_close: () => ok(data) });
    for (const bad of [{}, { ...CLOSE, case: "no spaces" }, { ...CLOSE, refund: true }, { case: "CASE-1" }, { ...CLOSE, seen: "c" }, { case: "CASE-1", seen: CLOSE.seen }, { ...CLOSE, by_hand_minor: -1 }]) assert.equal((await call(answer(null), ADMIN, "POST", close, bad)).status, 400, JSON.stringify(bad));
    for (const [data, status, says] of [[{ closed: true }, 200, null], [{ error: "not_found" }, 404, null], [{ error: "own_payment" }, 409, /You are the payer of this payment.*Nothing was changed\. Ask another administrator/], [{ error: "conflict" }, 409, null], [{ error: "refund_waiting" }, 409, /Do not send the money back yourself/],
      [{ error: "dispute_open" }, 409, /bank has not decided.*Do not send any money/], [{ error: "too_much" }, 409, /more than can still go back/], [{ error: "unclear" }, 409, /nobody has said yet what that means/], [{ error: "other_case", case: "CASE-7" }, 409, /Case CASE-7 said that it sends this money back/], [{ error: "changed" }, 409, /changed since the list was read/], [{ error: "already_closed", case: "CASE-7" }, 409, /closed this case already, as CASE-7\. Do not send any money/]] as const) {
      const r = await call(answer(data), ADMIN, "POST", close, CLOSE);
      if (says) assert.match(r.body.message, says);
      assert.deepEqual([r.status, r.logged, r.asked], [status, [[ADMIN, "trip", `trail-payment:${PAYMENT}`, "expand", "asked to close, case CASE-1, 500 by hand"]], [["trail_fare_operator_close", { operator: ADMIN, instruction_id: PAYMENT, case_ref: "CASE-1", seen: CLOSE.seen, by_hand: 500 }]]]);
    }
  });

  it("money returned by hand is recorded and corrected under a case, and is on record whether or not it is refused", async () => {
    const answer = (data: unknown) => ({ trail_fare_operator_return: () => ok(data), trail_fare_operator_correct: () => ok(data) });
    for (const bad of [{}, { ...BY_HAND, case: "no spaces" }, { ...BY_HAND, entry: "1" }, { ...BY_HAND, amount_minor: -1 }, { ...BY_HAND, amount_minor: 1.5 }, { ...BY_HAND, amount_minor: "600" }, { ...BY_HAND, payer: BEN }, { ...BY_HAND, already_sent: "yes" }, { ...BY_HAND, whole: "yes" }, { ...BY_HAND, credit: "" }])
      assert.deepEqual([(await call(answer(null), ADMIN, "POST", record, bad)).status], [400], JSON.stringify(bad));
    for (const [data, status, says] of [[{ entry: ENTRY, owed: 0 }, 200, null], [{ error: "not_found" }, 404, null], [{ error: "own_payment" }, 409, /You are the payer of this payment.*Nothing was changed\. Ask another administrator/], [{ error: "refund_waiting" }, 409, /can still go back by itself/], [{ error: "dispute_open" }, 409, /bank has not decided/],
      [{ error: "other_case", case: "CASE-7" }, 409, /Case CASE-7 already stands for this money/], [{ error: "too_much" }, 409, /more than was charged and has not gone back/], [{ error: "unclear" }, 409, /Answer that first/], [{ error: "not_owed" }, 409, /more than what still has to go back for this refund.*If one transfer was for several refunds, record for each of them/], [{ error: "split" }, 409, /Record for each refund what was sent for it, under the same case, and the rest as sent for something else/], [{ error: "conflict" }, 409, /no such refund or credit any more/],
      [{ error: "which_credit" }, 409, /Say which refund or credit this money is for/], [{ error: "sent_for_it" }, 409, /Money went back already for this credit/], [{ error: "other_entry" }, 409, /another amount on record/]] as const) {
      const r = await call(answer(data), ADMIN, "POST", record, BY_HAND);
      assert.deepEqual([r.status, r.cache, r.logged, r.asked], [status, "private, no-store", [[ADMIN, "trip", `trail-payment:${PAYMENT}`, "expand", "recorded 600 as returned by hand, case CASE-1"]],
        // A database where nobody can take a credit over does not know the first one.
        ["trail_fare_operator_sent", "trail_fare_operator_return"].map((name) => [name, { operator: ADMIN, instruction_id: PAYMENT, entry: ENTRY, case_ref: "CASE-1", amount: 600, already_sent: false, about: null, whole: false }])]);
      assert.equal(r.body.reason, ["refund_waiting", "dispute_open", "other_case", "too_much", "unclear", "not_owed"].includes((data as any).error) ? "already_sent" : ["other_entry", "split"].includes((data as any).error) ? (data as any).error : undefined, "whoever has sent the money already can say so");
      if (says) assert.match(r.body.message, says); else if (status === 200) assert.deepEqual(r.body, data);
    }
    const gone = await call(answer({ error: "too_much" }), ADMIN, "POST", record, { ...BY_HAND, credit: "credit-1", already_sent: true });
    assert.deepEqual([gone.status, gone.body.reason, gone.logged[0]![4], gone.asked], [409, undefined, "recorded 600 as returned by hand, sent already, case CASE-1",
      ["trail_fare_operator_sent", "trail_fare_operator_return"].map((name) => [name, { operator: ADMIN, instruction_id: PAYMENT, entry: ENTRY, case_ref: "CASE-1", amount: 600, already_sent: true, about: "credit-1", whole: false }])]);
    const again = await call(answer({ error: "refund_waiting" }), ADMIN, "POST", record, { ...BY_HAND, already_sent: true });
    assert.deepEqual([again.status, again.body.reason, /at the latest in an hour/.test(again.body.message)], [409, undefined, true], "asking the same question once more would not help");
    // All of one transfer was for this one. For none of the refunds the advice is another one: to record it as that is what was just refused.
    const whole = await call(answer({ entry: ENTRY, owed: 200 }), ADMIN, "POST", record, { ...BY_HAND, credit: "credit-1", already_sent: true, whole: true });
    assert.deepEqual([whole.status, whole.logged[0]![4], (whole.asked[0]![1] as any).whole], [200, "recorded 600 as returned by hand, sent already, all of it for this one, case CASE-1", true]);
    const none = await call(answer({ error: "split" }), ADMIN, "POST", record, { ...BY_HAND, credit: null }); assert.deepEqual([none.status, none.body.reason], [409, "split"]);
    assert.match(none.body.message, /Record first what was sent for the refund, under the same case, and after that what was sent for something else/); assert.doesNotMatch(none.body.message, /the rest as sent for something else/);
    // For none of the refunds is something else than not to say.
    const loose = await call(answer({ entry: ENTRY, owed: 0 }), ADMIN, "POST", record, { ...BY_HAND, credit: null }); assert.deepEqual([loose.status, loose.asked[0]![1].about], [200, ""]);
    for (const [data, status, says] of [[{ entry: ENTRY, owed: 0 }, 200, null], [{ error: "conflict" }, 409, /Nobody asks this about that refund/], [{ error: "which_credit" }, 409, /Say which one it is about/], [{ error: "refund_waiting" }, 409, /may be the same money/], [{ error: "dispute_open" }, 409, /cannot take this credit yet/]] as const) {
      const r = await call(answer(data), ADMIN, "POST", record, { ...BY_HAND, amount_minor: 0 });
      assert.deepEqual([r.status, r.logged], [status, [[ADMIN, "trip", `trail-payment:${PAYMENT}`, "expand", "said that nothing was returned by hand, case CASE-1"]]]);
      assert.equal(r.body.reason, undefined);
      if (says) assert.match(r.body.message, says);
    }
    for (const [data, status] of [[{ corrected: true, owed: 600 }, 200], [{ corrected: true, owed: 600, leaving: true }, 200], [{ error: "not_found" }, 404], [{ error: "own_payment" }, 409]] as const) {
      const r = await call(answer(data), ADMIN, "POST", correct, { case: "CASE-2" });
      assert.deepEqual([r.status, r.logged, r.asked], [status, [[ADMIN, "trip", `trail-return:${ENTRY}`, "expand", "corrected money returned by hand, case CASE-2"]], [["trail_fare_operator_correct", { operator: ADMIN, entry: ENTRY, case_ref: "CASE-2" }]]]);
      if (status === 200) assert.deepEqual(r.body, { leaving: false, ...data }, "an operator hears when the payer's account is on its way out");
      if (status === 409) assert.match(r.body.message, /You are the payer of this payment.*Nothing was changed\. Ask another administrator/);
    }
    const row = { entry: ENTRY, instruction: PAYMENT, trip: TRIP, payer: BEN, provider: "synthetic-desk", amount: 600, currency: "USD", answer: "sent", credit: null, same_as: null, covers: 0, case: "CASE-1", recorded_at: "2026-12-22T10:00:00Z", corrected_at: null, corrected_case: null };
    const list = await call({ trail_fare_operator_returns: () => ok(Array(50).fill(row)) }, ADMIN, "GET", `/admin/trail-payments/returns?before=${ENTRY}`);
    assert.deepEqual([list.status, list.body.returns.length, list.body.next, list.asked, list.logged], [200, 50, ENTRY, [["trail_fare_operator_returns", { before: ENTRY }]], [[ADMIN, "trip", "list", "view", "trail money returned by hand"]]]);
  });

  it("a payment that left the list is found by its number or a case, and one refund can stand for another", async () => {
    const some = { trail_fare_operator_find: () => ok([LISTED]) };
    const r = await call(some, ADMIN, "GET", "/admin/trail-payments/find?word=%20CASE-1%20");
    assert.deepEqual([r.status, r.cache, r.body, r.asked, r.logged], [200, "private, no-store", { payments: [SHOWN], payers: false }, [["trail_fare_operator_find", { word: "CASE-1" }], ["trail_fare_operator_find_payer", { word: "CASE-1" }], ["trail_fare_by_itself", { instruction_ids: [PAYMENT] }]], [[ADMIN, "trip", "list", "view", "looked for a trail payment"]]]);
    for (const bad of ["", "?word=", "?word=ab", `?word=${"a".repeat(129)}`, "?word=CASE-1&word=CASE-2"]) assert.equal((await call(some, ADMIN, "GET", `/admin/trail-payments/find${bad}`)).status, 400, bad);
    const answer = (data: unknown) => ({ trail_fare_operator_replaced: () => ok(data) });
    for (const bad of [{}, { ...SAME, case: "no spaces" }, { ...SAME, credit: "" }, { case: "CASE-1", entry: ENTRY, credit: "credit-1" }, { ...SAME, amount_minor: 1 }, { ...SAME, smaller: "yes" }]) assert.equal((await call(answer(null), ADMIN, "POST", replaced, bad)).status, 400, JSON.stringify(bad));
    for (const [same, data, status, says] of [["credit-2", { entry: ENTRY, owed: 0 }, 200, null], [null, { entry: ENTRY, owed: 0 }, 200, null], ["credit-2", { error: "not_found" }, 404, null], ["credit-2", { error: "own_payment" }, 409, /You are the payer of this payment.*Nothing was changed\. Ask another administrator/], ["credit-2", { error: "refund_waiting" }, 409, /One of the refunds that this is about has no outcome yet.*Nothing was recorded.*close the case/],
      ["credit-2", { error: "other_entry" }, 409, /then corrected/], ["credit-2", { error: "conflict" }, 409, /Somebody has said already what one of them is/], ["credit-2", { error: "smaller" }, 409, /Is its amount the right one\?/], ["credit-2", { error: "other_case", case: "CASE-7" }, 409, /Case CASE-7 said that it sends money for one of these refunds/], [null, { error: "conflict" }, 409, /No money went back without a name/]] as const) {
      const x = await call(answer(data), ADMIN, "POST", replaced, { ...SAME, same_as: same });
      assert.deepEqual([x.status, x.logged, x.asked], [status, [[ADMIN, "trip", `trail-payment:${PAYMENT}`, "expand", "said that one refund stands for another, case CASE-1"]],
        [["trail_fare_operator_replaced", { operator: ADMIN, instruction_id: PAYMENT, entry: ENTRY, case_ref: "CASE-1", refused: "credit-1", instead: same, smaller: false }]]]);
      assert.equal(x.body.reason, ["smaller", "other_entry"].includes((data as any).error) ? (data as any).error : undefined);
      if (says) assert.match(x.body.message, says); else if (status === 200) assert.deepEqual(x.body, data);
    }
    const right = await call(answer({ entry: ENTRY, owed: 0 }), ADMIN, "POST", replaced, { ...SAME, smaller: true });
    assert.deepEqual([right.status, right.logged[0]![4], (right.asked[0]![1] as any).smaller], [200, "said that one refund stands for another, and that the smaller amount is right, case CASE-1", true]);
  });

  it("an operator names a case; what they are told is never more than what the processor said", async () => {
    const answer = (data: unknown) => ({ trail_fare_operator_cancel: () => ok(data), trail_fare_instruction: () => FAILED });
    for (const bad of [{}, { case: "" }, { case: "no spaces" }, { case: "CASE-1", state: "canceled" }]) assert.deepEqual([(await call(answer(null), ADMIN, "POST", cancel, bad)).status], [400], JSON.stringify(bad));
    assert.equal((await call(answer(null), ADMIN, "POST", "/admin/trail-payments/1/cancel", { case: "CASE-1" })).status, 400);
    for (const [error, status] of [["not_found", 404], ["conflict", 409]] as const) {
      const r = await call(answer({ error }), ADMIN, "POST", cancel, { case: "CASE-1" });
      assert.deepEqual([r.status, r.logged], [status, [[ADMIN, "trip", `trail-payment:${PAYMENT}`, "expand", "asked to cancel, case CASE-1"]]], "a refused request is on record too");
    }
    const asked = await call({ ...answer({ instruction: PAYMENT, payer: BEN, trip: TRIP, request: OLD }), trail_fare_instruction: () => ok({ instructions: [] }) }, ADMIN, "POST", cancel, { case: "CASE-1" });
    assert.deepEqual([asked.status, asked.body], [200, { state: "reconciling" }], "recorded, and not called cancelled");
    assert.deepEqual(asked.asked[0], ["trail_fare_operator_cancel", { operator: ADMIN, instruction_id: PAYMENT, case_ref: "CASE-1" }]);
  });
});

describe("the background release", () => {
  const owners = { payments: createFakePaymentProvider(), carriers: new Map() } as any;
  after(() => stopTrailFareReleaseSweep());

  it("a function that is not installed yet says try again later, whoever notices that it is missing", async () => {
    for (const [code, missing] of [["SCHEMA_MISSING", true], ["PGRST202", true], ["42883", true], ["SCHEMA_UNKNOWN", false]] as const) {
      world({ trail_fare_operator_close: () => ({ data: null, error: { code, message: "no such function" } }) });
      await assert.rejects(closeFareCase(ADMIN, PAYMENT, { case: "CASE-1", seen: "c".repeat(64), by_hand_minor: 0 }), { status: 503, code: "degraded_unavailable", missing }, code);
    }
    world({ trail_fare_operator_close: () => FAILED });
    await assert.rejects(closeFareCase(ADMIN, PAYMENT, { case: "CASE-1", seen: "c".repeat(64), by_hand_minor: 0 }), (e: any) => e.status === undefined);
  });

  it("asks nothing without a processor, and reports a failed list as a failure", async () => {
    const none = world({ trail_fare_due_releases: () => ok([]) });
    assert.deepEqual(await runTrailFareReleaseTick(undefined), { tried: 0, released: 0, taken: 0, waiting: 0, since: null });
    assert.deepEqual(none.asked(), [], "where Trail payments are not set up, the database is not asked either");
    world({ trail_fare_due_releases: () => FAILED });
    assert.equal(await runTrailFareReleaseTick(owners), null);
    assert.equal(await runTrailFareReleaseTick(owners), null);
    assert.equal(getTrailFareReleaseStatus().consecutiveFailures, 2);
    const some = world({ trail_fare_due_releases: () => ok([{ instruction: PAYMENT, payer: BEN, trip: TRIP, request: OLD }]), trail_fare_instruction: () => FAILED, trail_fare_unreleased: () => ok({ waiting: 7, since: "2026-12-18T09:00:00Z" }) });
    assert.deepEqual(await runTrailFareReleaseTick(owners), { tried: 1, released: 0, taken: 0, waiting: 7, since: "2026-12-18T09:00:00Z" }, "one that cannot be read stays on the list, and the list is counted as a whole");
    assert.deepEqual(some.asked()[0], ["trail_fare_due_releases", { most: 20, only_instruction: null }]);
    const now = getTrailFareReleaseStatus();
    assert.deepEqual([now.consecutiveFailures, now.waiting, now.waitingSince], [0, 7, "2026-12-18T09:00:00Z"]);
    assert.deepEqual(some.asked().find(([f]) => f === "trail_fare_due_credits"), ["trail_fare_due_credits", { most: 20 }], "refunds without an answer are sent again in the same run");
    world({ trail_fare_due_releases: () => ok([]), trail_fare_unreleased: () => ok({ waiting: 0, since: null }), trail_fare_due_credits: () => FAILED });
    assert.deepEqual([await runTrailFareReleaseTick(owners), getTrailFareReleaseStatus().consecutiveFailures], [null, 1], "a list of refunds that cannot be read is not taken for an empty one");
  });

  it("afterwards tells everybody who was missed, each about their own trip, and a failure there is not a failed release", async () => {
    const released = { trail_fare_due_releases: () => ok([]), trail_fare_unreleased: () => ok({ waiting: 0, since: null }) }, OTHER = uid(40);
    const asked = async (missed: Answer, more: Record<string, () => Answer> = {}) => {
      const w = world({ ...released, trail_fare_pending_payers: () => missed, ...more });
      const run = await runTrailFareReleaseTick(owners); await settled();
      const order = w.asked().map(([f]) => f);
      return { run: run && run.tried, listed: w.asked().filter(([f]) => f === "trail_fare_pending_payers").map(([, a]: any) => a.target), last: order.indexOf("trail_fare_pending_payers") > order.indexOf("trail_fare_due_releases"),
        stored: notices.splice(0).map((n) => [n.user_id, n.source_id]).sort(), pushed: pushes.splice(0).map((p) => [p.to.at(-2), p.data.tripId]).sort() };
    };
    const both = ok([...due(ANA, BEN).data, { ...due(BEN).data[0], trip: OTHER }]);
    assert.deepEqual(await asked(both), { run: 0, listed: [null], last: true, stored: [[ANA, TRIP], [BEN, TRIP], [BEN, OTHER]], pushed: [["2", TRIP], ["3", TRIP], ["3", OTHER]] }, "nobody is acting here, so everybody gets the push too");
    const none = { listed: [null], last: true, stored: [], pushed: [] };
    assert.deepEqual([await asked(due()), await asked(FAILED), await asked(OLDER)], [{ run: 0, ...none }, { run: 0, ...none }, { run: 0, ...none }]);
    assert.equal(getTrailFareReleaseStatus().consecutiveFailures, 0);
    assert.deepEqual((await asked(due(BEN), { trail_fare_due_releases: () => FAILED })).stored, [[BEN, TRIP]], "a release that failed does not keep the notices back");
  });

  it("tells a payer what became of a shared fare, once, and in no case that money came back", async () => {
    const released = { trail_fare_due_releases: () => ok([]), trail_fare_unreleased: () => ok({ waiting: 0, since: null }), trail_fare_pending_payers: () => ok([]) }, marked: any[] = [];
    const run = async (news: Answer, more: Record<string, any> = {}, prepare = (_: any) => {}) => {
      const w = world({ ...released, trail_fare_untold_news: () => news, trail_fare_news_told: (args: any) => { marked.push([args.instruction_id, args.news]); return ok(null); }, ...more }); prepare(w.db);
      const done = await runTrailFareReleaseTick(owners); await settled();
      return { done: !!done, stored: notices.splice(0).map((n) => [n.user_id, n.event_type, n.source_id, n.title, n.body, n.action_url]), pushed: pushes.splice(0).map((p) => [p.to.at(-2), p.data.type, p.title]), marked: marked.splice(0) };
    };
    const say = (news: string, payer = BEN) => ok([{ instruction: PAYMENT, trip: TRIP, payer, news }]), page = `/trip/${TRIP}?show=payments`;
    for (const [news, title, words] of [
      ["others_unpaid", "A shared Trail fare was not fully paid", /^You paid your share for Lisbon.*Your money has not been fully refunded\. Our support team has this on its list\.$/],
      ["hold_ended", "Your Trail hold has ended", /ended before it was charged\. You were not charged\./],
      ["share_ended", "A shared Trail fare can't go ahead", /yours won't be charged\. The hold may still be there\./],
      ["ready", "You can pay your Trail fare now", /is on hold, and nothing stands in the way.*You won't be charged until you confirm it in your payments\.$/],
      ["time_over", "The time to pay a shared Trail fare is over", /yours won't be charged\. The hold may still be there\./],
      ["released", "Your Trail payment was cancelled", /was cancelled\. You were not charged for it\./]] as const) {
      const { done, stored, pushed, marked: told } = await run(say(news));
      assert.deepEqual([done, stored.map((s) => [...s.slice(0, 4), s[5]]), pushed, told], [true, [[BEN, "trip.shared_payment", `${PAYMENT}:${news}`, title, page]], [["3", "trail_payment_pending", title]], [[PAYMENT, news]]]);
      assert.match(stored[0]![4], words);
      assert.doesNotMatch(stored[0]![4], news === "released" ? /refunded/ : /\bwas refunded|\bwas released|cancelled/);
    }
    const none = { done: true, stored: [], pushed: [], marked: [] };
    // It is on record already, and only the mark is missing: the process stopped in between.
    assert.deepEqual(await run(say("hold_ended"), {}, (db) => { db.tables.notifications = [{ id: uid(99), user_id: BEN, event_type: "trip.shared_payment", source_id: `${PAYMENT}:hold_ended`, created_at: "2026-12-01T00:00:00Z" }]; }), { ...none, marked: [[PAYMENT, "hold_ended"]] });
    // It could not be stored: no mark, so the next run tries again.
    assert.deepEqual(await run(say("hold_ended"), { notification_insert_unless_duplicate: () => FAILED }), none);
    assert.deepEqual([await run(FAILED), await run(OLDER), await run(say("paid"))], [none, none, none], "a list that cannot be read is no failed release");
    assert.deepEqual((await run(say("hold_ended"), { trail_fare_due_reads: () => FAILED })).done, false);
    assert.deepEqual((await run(ok([...say("share_ended", ANA).data, { instruction: uid(71), trip: uid(72), payer: BEN, news: "hold_ended" }]))).stored.map((s) => [s[0], s[4]]), [
      [ANA, "Somebody else's share of a fare for Lisbon has ended, so yours won't be charged. The hold may still be there. You can release it in your payments."],
      [BEN, "The hold for your fare on a trip ended before it was charged. You were not charged. Booking this now takes new fares."]], "also when the trip is gone");
  });

  it("gives each payment its own time, and says why one was not released", async () => {
    const due = [1, 2, 3, 4, 5].map((n) => ({ instruction: uid(50 + n), payer: BEN, trip: TRIP, request: OLD })), why: unknown[] = [];
    const { db } = world({ trail_fare_due_releases: () => ok(due), trail_fare_unreleased: () => ok({ waiting: 5, since: null }) }), rpc = db.rpc;
    let asked = 0;
    db.rpc = (name: string, args: any) => name !== "trail_fare_instruction" ? rpc(name, args) : ++asked === 1 ? new Promise(() => {}) : Promise.resolve(FAILED);
    const run = await releaseDueHolds(owners, { limitMs: 30, unfinished: (instruction, reason) => why.push([instruction, reason instanceof Error ? reason.message : reason]) });
    assert.deepEqual([run.tried, asked, run.waiting], [5, 5, 5], "one that never answers holds nobody up");
    assert.deepEqual(why.sort(), [[uid(51), "no answer within 30 ms"], ...due.slice(1).map((d) => [d.instruction, "Trips storage unavailable"])]);
  });

  it("runs once a minute, never two at a time, and not after it was stopped", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let runs = 0;
    world({ trail_fare_due_releases: () => { runs++; return ok([]); }, trail_fare_unreleased: () => ok({ waiting: 0, since: null }) });
    const turn = async () => { for (let n = 0; n < 20; n++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
    startTrailFareReleaseSweep(() => owners); startTrailFareReleaseSweep(() => owners);
    t.mock.timers.tick(59_999); await turn();
    assert.equal(runs, 0);
    for (let n = 1; n <= 3; n++) { t.mock.timers.tick(n === 1 ? 1 : 60_000); await turn(); assert.equal(runs, n); }
    stopTrailFareReleaseSweep();
    t.mock.timers.tick(600_000); await turn();
    assert.equal(runs, 3);
  });
});
