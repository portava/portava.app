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
import { _setTestFetch } from "../lib/push.js";
import { wholeTrailReviews } from "../lib/masterRanking/wholeTrail.js";
import { getTrailFareReleaseStatus, runTrailFareReleaseTick, startTrailFareReleaseSweep, stopTrailFareReleaseSweep } from "../lib/trailFareReleaseSweep.js";
import { tellMemberLeft, tellTripEnded } from "../domain/trips/policies/trailPaymentNotice.js";
import { _resetTripPushBudget } from "../domain/trips/policies/tripPush.js";
import adminTrailPaymentsRouter from "../routes/adminTrailPayments.js";
import { createFakePaymentProvider } from "../services/payments/FakePaymentProvider.js";
import { makeRulesDb } from "./helpers/fakeTrailRulesDb.js";

const uid = (n: number) => `af000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ADMIN = uid(1), ANA = uid(2), BEN = uid(3), TRIP = uid(4), OLD = uid(5), NEW = uid(6), PAYMENT = uid(7), SESSION = uid(8);
type Answer = { data: any; error: any };
const ok = (data: unknown): Answer => ({ data, error: null });
const FAILED: Answer = { data: null, error: { message: "Synthetic database unavailable" } }, OLDER: Answer = { data: null, error: { code: "SCHEMA_MISSING", message: "4395" } };

function world(rpc: Record<string, () => Answer> = {}) {
  const db = makeRulesDb({
    profiles: [ADMIN, ANA, BEN].map((id) => ({ id, role: id === ADMIN ? "admin" : "user", account_status: "active", expo_push_token: `ExponentPushToken[${id.slice(-1)}]` })),
    trips: [{ id: TRIP, owner_id: ANA, title: "Lisbon" }],
    feature_flags: [{ flag: "push_notifications_enabled", enabled: true }],
  }, { rpc });
  _setTestClient(db as any, true);
  return { db: db as any, asked: () => db.writes.filter((w) => w.op === "rpc").map((w) => [w.table, w.rows]) };
}
const pushes: any[] = [];
_setTestFetch((async (_url: unknown, init: RequestInit) => {
  const sent = [JSON.parse(String(init.body))].flat();
  pushes.push(...sent);
  return new Response(JSON.stringify({ data: sent.map(() => ({ status: "ok", id: "ticket" })) }), { status: 200 });
}) as typeof fetch);
afterEach(() => { pushes.length = 0; _resetTripPushBudget(); });
after(() => { _setTestFetch(null); _clearTestClient(); });
const settled = () => new Promise((r) => setTimeout(r, 25));

describe("ending a trip while a Trail payment has no outcome", () => {
  const ended = async (payers: Answer, repeated = false) => {
    const { db } = world({ trail_fare_pending_payers: () => payers }), headers: Record<string, string> = {};
    await tellTripEnded({ setHeader: (k: string, v: string) => { headers[k] = v; } } as any, db, TRIP, ANA, repeated);
    await settled();
    return { told: headers["X-Trail-Payment"] ?? null, pushed: pushes.splice(0).map((p) => [p.to, p.data.type, p.data.tripId, p.body]) };
  };
  const HIS = [`ExponentPushToken[${BEN.slice(-1)}]`, "trail_payment_pending", TRIP, "Your payment for Lisbon may still go through. It was not cancelled or refunded."];

  it("tells the person acting about their own payment only, and every other payer about theirs", async () => {
    assert.deepEqual(await ended(ok([ANA])), { told: "pending", pushed: [] });
    assert.deepEqual(await ended(ok([BEN])), { told: null, pushed: [HIS] }, "somebody else's payment is not the owner's to hear about");
    assert.deepEqual(await ended(ok([ANA, BEN])), { told: "pending", pushed: [HIS] });
    assert.deepEqual(await ended(ok([])), { told: null, pushed: [] });
  });

  it("says that it could not check when it could not, and nothing where no payment can have been started", async () => {
    assert.deepEqual(await ended(FAILED), { told: "unknown", pushed: [] });
    assert.deepEqual(await ended(ok("not a list")), { told: "unknown", pushed: [] });
    assert.deepEqual(await ended(OLDER), { told: null, pushed: [] });
  });

  it("answers a repeated request the same and pushes to nobody again", async () => {
    assert.deepEqual(await ended(ok([ANA, BEN]), true), { told: "pending", pushed: [] });
  });

  it("a removed member hears about their own payment, and nobody else hears of it", async () => {
    for (const [payers, pushed] of [[ok([BEN]), [HIS]], [ok([ANA, BEN]), [HIS]], [ok([ANA]), []], [ok([]), []], [FAILED, []]] as const) {
      const { db } = world({ trail_fare_pending_payers: () => payers });
      await tellMemberLeft(db, TRIP, BEN);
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
    return { status: r.status, body: await r.json() as any, cache: r.headers.get("cache-control"), asked: asked() };
  }
  const row = (pending: boolean) => ok({ instructions: [{ id: PAYMENT, created_at: "2026-12-18T10:00:00Z", request: OLD, line: 3, capture_pending: pending }] });
  const review = `/trips/${TRIP}/plan/whole-trails`;

  for (const [history, said] of [[row(true), "pending"], [FAILED, "unknown"], [ok({ instructions: [] }), undefined]] as const) {
    it(`replacing a review, with its payment ${said ?? "not started"}: it is opened, and the answer ${said ? "names the old payment" : "adds nothing"}`, async () => {
      const open = { id: NEW, replaces: OLD, context: uid(10), layout: uid(11), plan: uid(12), attendees: [BEN], payers: [BEN] };
      const r = await call({ open_trail_itinerary: () => ok({ request: NEW, active: true }), trail_fare_instruction: () => history }, BEN, "POST", review, open);
      // A payment this test does not describe completely cannot be read either. That is 'unknown', and never 'none'.
      const expected = said === "pending" ? ["pending", "unknown"] : [said];
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual([r.body.request, r.body.active], [NEW, true]);
      assert.ok(expected.includes(r.body.previous_payment), JSON.stringify(r.body));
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

  const LISTED = { instruction: PAYMENT, trip: TRIP, request: OLD, payer: BEN, provider: "synthetic-desk", amount: 1200, currency: "USD", linked: true, capture_started_at: "2026-12-18T10:00:00Z", permission_ended_at: null,
    cancel_requested_at: null, operator_canceled_at: null, operator_case: null, release_tries: 0, release_tried_at: null, last_verified: null };
  const cancel = `/admin/trail-payments/${PAYMENT}/cancel`;

  it("only an administrator reads the open payments or asks to cancel one; for anybody else no function is called", async () => {
    const all = { trail_fare_open_payments: () => ok([LISTED]), trail_fare_operator_cancel: () => ok({ error: "conflict" }) };
    for (const [method, path, body] of [["GET", "/admin/trail-payments", undefined], ["POST", cancel, { case: "CASE-1" }]] as const) {
      const r = await call(all, BEN, method, path, body);
      assert.deepEqual([r.status, r.asked], [403, []], path);
    }
    const r = await call(all, ADMIN, "GET", "/admin/trail-payments");
    assert.deepEqual([r.status, r.body, r.cache], [200, { payments: [LISTED], next: null }, "private, no-store"]);
    const page = await call({ trail_fare_open_payments: () => ok(Array.from({ length: 50 }, (_, n) => ({ ...LISTED, instruction: uid(100 + n) }))) }, ADMIN, "GET", `/admin/trail-payments?after=${PAYMENT}`);
    assert.deepEqual([page.body.next, page.asked], [uid(149), [["trail_fare_open_payments", { after_id: PAYMENT }]]]);
  });

  it("an operator names a case; what they are told is never more than what the processor said", async () => {
    const answer = (data: unknown) => ({ trail_fare_operator_cancel: () => ok(data), trail_fare_instruction: () => FAILED });
    for (const bad of [{}, { case: "" }, { case: "no spaces" }, { case: "CASE-1", state: "canceled" }]) assert.deepEqual([(await call(answer(null), ADMIN, "POST", cancel, bad)).status], [400], JSON.stringify(bad));
    assert.equal((await call(answer(null), ADMIN, "POST", "/admin/trail-payments/1/cancel", { case: "CASE-1" })).status, 400);
    assert.equal((await call(answer({ error: "not_found" }), ADMIN, "POST", cancel, { case: "CASE-1" })).status, 404);
    assert.equal((await call(answer({ error: "conflict" }), ADMIN, "POST", cancel, { case: "CASE-1" })).status, 409);
    const asked = await call({ ...answer({ instruction: PAYMENT, payer: BEN, trip: TRIP, request: OLD }), trail_fare_instruction: () => ok({ instructions: [] }) }, ADMIN, "POST", cancel, { case: "CASE-1" });
    assert.deepEqual([asked.status, asked.body], [200, { state: "reconciling" }], "recorded, and not called cancelled");
    assert.deepEqual(asked.asked[0], ["trail_fare_operator_cancel", { operator: ADMIN, instruction_id: PAYMENT, case_ref: "CASE-1" }]);
  });
});

describe("the background release", () => {
  const owners = { payments: createFakePaymentProvider(), carriers: new Map() } as any;
  after(() => stopTrailFareReleaseSweep());

  it("asks nothing without a processor, and reports a failed list as a failure", async () => {
    const none = world({ trail_fare_due_releases: () => ok([]) });
    assert.deepEqual(await runTrailFareReleaseTick(undefined), { tried: 0, released: 0, taken: 0, waiting: 0 });
    assert.deepEqual(none.asked(), [], "where Trail payments are not set up, the database is not asked either");
    world({ trail_fare_due_releases: () => FAILED });
    assert.equal(await runTrailFareReleaseTick(owners), null);
    assert.equal(await runTrailFareReleaseTick(owners), null);
    assert.equal(getTrailFareReleaseStatus().consecutiveFailures, 2);
    const some = world({ trail_fare_due_releases: () => ok([{ instruction: PAYMENT, payer: BEN, trip: TRIP, request: OLD }]), trail_fare_instruction: () => FAILED });
    assert.deepEqual(await runTrailFareReleaseTick(owners), { tried: 1, released: 0, taken: 0, waiting: 1 }, "one that cannot be read stays on the list");
    assert.deepEqual(some.asked()[0], ["trail_fare_due_releases", { most: 20, only_instruction: null }]);
    const now = getTrailFareReleaseStatus();
    assert.deepEqual([now.consecutiveFailures, now.waiting], [0, 1]);
  });

  it("runs once a minute, never two at a time, and not after it was stopped", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let runs = 0;
    world({ trail_fare_due_releases: () => { runs++; return ok([]); } });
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
