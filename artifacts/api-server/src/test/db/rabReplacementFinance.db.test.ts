/**
 * rabReplacementFinance.db.test.ts: a traveller replaces a Buddy whose booking has a failed payment (migration 4392,
 * endOwedAttempts in services/payments/bookingPayments/openAttempts.ts, POST /rent-a-buddy/bookings).
 *
 *   The card was refused after the bank's check, so the attempt is recorded as failed. The provider keeps it open: the
 *   payer's card form can still complete it. The Buddy releases the booking, and the traveller books another one.
 *
 * And what is left of such a booking (4393): money that came in after the release, a refund of it that the bank turned
 * down, which no sweep sends again and Finance may give up, and what sql/rab-dispute-payout-reconciliation.sql lists.
 *
 * The production route, store and payment code on the migrated schema, in a database of this suite's own. The provider is
 * the local FakePaymentProvider. Every case reads the bookings, the payments and what the provider was asked.
 * Synthetic people and integer minor units. Skips without LOCAL_DB_URL exactly as the other db tests do.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";

import { reconcileRescueFinance } from "../../lib/rentBuddyRequestSweeper.ts";
import { _setTestServiceClient } from "../../lib/supabase.ts";
import rentABuddyRouter from "../../routes/rentABuddy.ts";
import { productionPaymentDeps } from "../../routes/rentABuddyPayments.ts";
import { confirmBookingPayment, startBookingCheckout } from "../../services/payments/bookingPayments/checkout.ts";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import { giveUpFailedRefund, supabaseFailedRefundFinance } from "../../services/payments/bookingPayments/failedRefunds.ts";
import { startRecipientOnboarding } from "../../services/payments/bookingPayments/recipients.ts";
import { requestBookingRefund } from "../../services/payments/bookingPayments/refunds.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import { intentHandle, type WebhookDelivery } from "../../services/payments/PaymentProvider.ts";
import { sharedFakePaymentProvider } from "../../services/payments/providerRegistry.ts";
import { FAKE_TAX_DEFAULT_MARKETS, createFakeTaxProvider } from "../../services/payments/TaxProvider.ts";
import { UNRESOLVED, type Finding } from "../helpers/disputeFixture.ts";
import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { buddyWorld, type Appointment, type BuddyWorld } from "./bookingOwnerBuddyWorld.ts";
import { lit, makeBridge, type BridgeEngine } from "./postgrestSqlBridge.ts";

type Json = Record<string, any>;
const OWED = "prior_payment_reconciliation_required";

describe("replacing a Buddy whose booking has a failed payment", { skip: !HAVE_DB }, () => {
  let w: World, r: BuddyWorld, pool: pg.Pool, deps: PaymentSliceDeps, server: import("node:http").Server, base: string, provider0: string | undefined, bridge: ReturnType<typeof makeBridge>;
  const fake = sharedFakePaymentProvider()!, signedIn: Record<string, string> = {};
  /** Runs once, after the route has made this read and before it does anything about it. */
  let between: { read: RegExp; run: () => Promise<unknown> } | null = null;
  const PAYMENTS = /FROM\s+"?(public"?\."?)?rent_buddy_booking_payments/i, REQUEST = /rab_request_id.*FROM\s+"?(public"?\."?)?rent_buddy_bookings/is;

  before(async () => {
    provider0 = process.env["PAYMENT_PROVIDER"];
    process.env["PAYMENT_PROVIDER"] = "fake";
    w = await bookingOwnerWorld("replace");
    r = await buddyWorld(w);
    pool = new pg.Pool({ connectionString: w.url, max: 12 });
    const last = (x: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(x) ? x.at(-1)! : x);
    const engine: BridgeEngine = {
      query: async (sql) => last(await pool.query(sql)).rows,
      async request(statements, role, claims) {
        const c = await pool.connect();
        try {
          await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
          let out: pg.QueryResult | undefined;
          for (const s of statements) out = last(await c.query(s));
          await c.query("COMMIT");
          if (between && statements.some((s) => /^\s*(SELECT|WITH)/i.test(s) && between!.read.test(s))) { const { run } = between; between = null; await run(); }
          const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
          return typeof v === "string" ? v : JSON.stringify(v ?? null);
        } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
      },
    };
    bridge = makeBridge(engine, { url: "https://replacement-finance.invalid", tokens: () => signedIn });
    _setTestServiceClient(bridge.client);
    // What the route builds for itself, with two people who may deal with each other, and without tax: an appointment is
    // charged exactly its reviewed total (4204).
    deps = { ...productionPaymentDeps(bridge.client), tax: createFakeTaxProvider({ markets: { US: { ...FAKE_TAX_DEFAULT_MARKETS["US"]!, rateBps: 0 } } }), paymentsOperational: () => ({ operational: true, reason: "ok" }),
      bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified", provider: fake } as unknown as PaymentSliceDeps;
    const app = express();
    app.use(express.json());
    app.use((q, _s, next) => { (q as any).log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
    app.use(rentABuddyRouter);
    await new Promise<void>((up) => { server = app.listen(0, "127.0.0.1", () => up()); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => { between = null; await w?.sweep(); });
  after(async () => {
    if (provider0 === undefined) delete process.env["PAYMENT_PROVIDER"]; else process.env["PAYMENT_PROVIDER"] = provider0;
    await new Promise<void>((down) => (server ? server.close(() => down()) : down()));
    _setTestServiceClient(null as never);
    await pool?.end();
    await r?.stopApi();
    await w?.close();
  });

  const deliver = async () => { for (const d of fake.control.webhooks.deliver() as WebhookDelivery[]) assert.ok((await processPaymentWebhook(deps, d)).httpStatus < 500); };
  const payments = (booking: string) => w.root.all<Json>("SELECT id, state, intent_ref, charge_model, recipient_ref, provider_cancel_owed AS owed, amount_captured_minor::int AS captured, amount_refunded_minor::int AS refunded FROM public.rent_buddy_booking_payments WHERE booking_id=$1 ORDER BY attempt_no", [booking]);
  const owed = (b: string) => payments(b).then((all) => all.map((p) => [p["state"], p["owed"], p["captured"]]));
  /** The bookings of this request, oldest first. */
  const request = (a: Appointment) => w.root.all<Json>("SELECT id, status::text AS status, rab_supersedes AS replaces, buddy_id FROM public.rent_buddy_bookings WHERE rab_request_id=$1 ORDER BY created_at, id", [a.booking]);
  const intent = (p: Json) => intentHandle({ intentRef: p["intent_ref"], chargeModel: p["charge_model"], recipientRef: p["recipient_ref"] });
  /** The payer completes the attempt in the card form that is still open. */
  const late = (p: Json) => fake.confirmPaymentIntent({ idempotencyKey: randomUUID(), intent: intent(p), paymentMethodRef: "pm_card_ok", returnUrl: null } as never);
  /** Ending an open attempt always moves it to `canceled`, so this also says whether the provider was asked to. */
  const atProvider = async (p: Json) => { const x = await fake.getPaymentIntent(intent(p)); assert.equal(x.status, "ok"); return (x as any).value.state as string; };
  const OPEN = "requires_payment_method";

  /** The traveller pays this confirmed booking, and the bank refuses the card after its check. */
  async function failedPayment(a: Appointment, booking: string, provider: string) {
    await w.root.all("DELETE FROM public.rent_buddy_payment_recipients WHERE party_id IN (SELECT id FROM public.payment_parties WHERE profile_id=$1)", [provider]);
    const on = await startRecipientOnboarding(deps, { userId: provider, country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
    fake.control.setRecipientOnboarding(String(on.body["recipientRef"]), "verified");
    await deliver();
    const as = { bookingId: booking, actorUserId: a.traveler }, opened = await startBookingCheckout(deps, { ...as, expectedTotalMinor: 4000 });
    assert.equal(opened.httpStatus, 201, JSON.stringify([opened, bridge.failed.slice(-2), bridge.unmodelled]));
    fake.control.script.requireActionOnNextConfirm();
    assert.equal((await confirmBookingPayment(deps, { ...as, paymentMethodRef: "pm_card_ok", returnUrl: null, requestKey: randomUUID() } as never)).httpStatus, 202);
    const [p] = await payments(booking);
    fake.control.completePayerAction(p!["intent_ref"], "failed");
    await deliver();
    assert.deepEqual([await owed(booking), await atProvider(p!)], [[["failed", true, 0]], OPEN], "failed, and still open at the provider");
    return p!;
  }
  /** A confirmed booking that its Buddy released, with one attempt: refused by the bank after its check, or never made. */
  async function released(attempt: "failed" | "none" = "failed"): Promise<Appointment> {
    const a = await r.appointment();
    await a.open();
    for (const id of [a.traveler, ...a.providers]) signedIn[id] = id;
    assert.equal((await a.quote(r.service, a.traveler, "confirm", 0)).receipt?.action, "confirm");
    if (attempt === "failed") await failedPayment(a, a.booking, a.providers[0]!);
    assert.equal((await a.quote(r.service, a.providers[0]!, "release", 1)).receipt?.action, "release");
    return a;
  }

  /** What the app sends to book the other Buddy instead. */
  async function replace(a: Appointment, over: Json = {}, as = a.traveler) {
    const [v] = await w.root.all<Json>("SELECT rab_quote_version AS quote, rab_generation AS generation FROM public.rent_buddy_bookings WHERE id=$1", [a.booking]);
    const start = new Date(a.start * 1000).toISOString();
    const res = await fetch(`${base}/rent-a-buddy/bookings`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${as}` }, body: JSON.stringify({
      appointmentProtocol: 1, openKey: `replace-${a.booking}`, buddyId: a.buddies[1], tripId: a.trip, termsDigest: a.digest, sourceVersion: 1, placeId: "fixture-place", meetupLocation: "Station", timeZone: "UTC",
      bookingDate: start.slice(0, 10), startTime: start.slice(11, 16), durationH: 1, groupSize: 1, city: "fixture-market", category: "fixture-service", reviewedTotalMinor: 4000, paymentMode: "full_in_app",
      replaces: { offerId: a.booking, quoteVersion: v!["quote"], generation: v!["generation"] }, ...over }) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Json };
  }
  const refused = (x: { status: number; body: Json }) => assert.deepEqual([x.status, x.body], [409, { error: OWED }]);

  it("the database refuses a replacement while ending a failed attempt is owed, and takes it once the attempt has ended", async () => {
    const a = await released();
    const generation = (await w.root.one<number>("SELECT rab_generation FROM public.rent_buddy_bookings WHERE id=$1", [a.booking]));
    const offer = () => a.offer(randomUUID(), 1, { booking: a.booking, quote: 1, generation });
    await assert.rejects(offer(), new RegExp(OWED));
    // Whatever state it has: the mark decides.
    await w.root.all("UPDATE public.rent_buddy_booking_payments SET state='canceled' WHERE booking_id=$1", [a.booking]);
    await assert.rejects(offer(), new RegExp(OWED));
    await w.root.all("UPDATE public.rent_buddy_booking_payments SET provider_cancel_owed=false, intent_state='canceled' WHERE booking_id=$1", [a.booking]);
    await offer();
    assert.deepEqual((await request(a)).map((b) => b["replaces"]), [null, a.booking]);
  });

  it("the traveller books another Buddy: the failed attempt is ended first, and can no longer be captured", async () => {
    const a = await released(), [p] = await payments(a.booking);
    const x = await replace(a);
    assert.equal(x.status, 201, JSON.stringify(x.body));
    assert.deepEqual([await atProvider(p!), await owed(a.booking)], ["canceled", [["canceled", false, 0]]]);
    assert.notEqual((await late(p!)).status, "ok");
    assert.deepEqual((await request(a)).map((b) => [b["status"], b["replaces"], b["buddy_id"]]), [["cancelled_by_buddy", null, a.buddies[0]], ["requested", a.booking, a.buddies[1]]]);
  });

  it("the provider does not answer: 409 and no booking, and asking again later goes through", async () => {
    const a = await released();
    fake.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable");
    refused(await replace(a));
    assert.deepEqual([(await request(a)).length, await owed(a.booking)], [1, [["failed", true, 0]]]);
    assert.equal((await replace(a)).status, 201);
    assert.deepEqual([(await request(a)).length, await owed(a.booking)], [2, [["canceled", false, 0]]]);
  });

  for (const heard of [true, false]) it(`the attempt is captured while it is being ended${heard ? "" : ", and its event is late"}: 409, no booking, and the money stays visible and is refunded once`, async () => {
    const a = await released(), [p] = await payments(a.booking);
    let ran = false;
    between = { read: PAYMENTS, run: async () => { ran = true; assert.equal((await late(p!)).status, "ok"); if (heard) await deliver(); } };
    refused(await replace(a));
    assert.deepEqual([ran, (await request(a)).length], [true, 1]);
    await deliver();
    assert.deepEqual(await owed(a.booking), [["succeeded", false, 4000]]);
    refused(await replace(a));
    const back = await requestBookingRefund(deps, { bookingId: a.booking, actorUserId: a.traveler, actorIsAdmin: false, trigger: "cancelled_before_service", requestKey: "replaced" });
    assert.equal(back.httpStatus, 202, JSON.stringify(back));
    await deliver();
    assert.deepEqual((await payments(a.booking)).map((x) => [x["state"], x["captured"], x["refunded"]]), [["refunded", 4000, 4000]]);
    assert.equal((await replace(a)).status, 201, "refunded, so the way is free");
  });

  it("an ordinary replacement asks the provider nothing", async () => {
    const a = await released("none"), other = await released();
    // Armed for the next request to end an attempt, and still armed afterwards: there was none.
    fake.control.script.failNextOperation("cancelPaymentIntent", "provider_unreachable");
    assert.equal((await replace(a)).status, 201);
    assert.equal((await request(a)).length, 2);
    const [p] = await payments(other.booking);
    assert.equal((await fake.cancelPaymentIntent({ idempotencyKey: randomUUID(), intent: intent(p!), reason: "abandoned" })).status, "unavailable");
  });

  it("an attempt that has not failed is left as it is: the replacement waits for it", async () => {
    const a = await released();
    await w.root.all("UPDATE public.rent_buddy_booking_payments SET state='awaiting_payment', provider_cancel_owed=false WHERE booking_id=$1", [a.booking]);
    refused(await replace(a));
    assert.deepEqual([await atProvider((await payments(a.booking))[0]!), (await request(a)).length], [OPEN, 1]);
  });

  for (const when of ["at the same moment", "while the attempt is being ended", "and is done before the attempt is ended", "and is done before the first one looks for the attempt"] as const) it(`a double press, the second ${when}: one replacement, and both hear of it`, async () => {
    const a = await released();
    let second: ReturnType<typeof replace> | undefined;
    if (when === "while the attempt is being ended") between = { read: PAYMENTS, run: async () => { second = replace(a); await new Promise((on) => setTimeout(on, 40)); } };
    if (when.startsWith("and is done")) between = { read: when.endsWith("ended") ? PAYMENTS : REQUEST, run: async () => { second = replace(a); await second; } };
    const first = replace(a);
    if (when === "at the same moment") second = replace(a);
    const both = [await first, await second!];
    assert.deepEqual(both.map((x) => x.status).sort(), [200, 201], JSON.stringify(both.map((x) => x.body)));
    assert.equal(new Set(both.map((x) => x.body["booking"]?.id)).size, 1);
    assert.deepEqual([(await request(a)).length, await owed(a.booking)], [2, [["canceled", false, 0]]]);
    assert.equal((await replace(a)).body["replayed"], true);
  });

  it("an offer that was already replaced: a new request for it ends no attempt of its replacement", async () => {
    const a = await released();
    assert.equal((await replace(a)).status, 201);
    const next = (await request(a))[1]!["id"], [v] = await w.root.all<Json>("SELECT rab_quote_version AS quote, rab_generation AS generation FROM public.rent_buddy_bookings WHERE id=$1", [next]);
    const on = { booking: next, buddy: 1, version: v!["quote"] };
    assert.equal((await a.quote(r.service, a.providers[1]!, "accept", v!["generation"], on)).receipt?.action, "accept");
    assert.equal((await a.quote(r.service, a.traveler, "confirm", v!["generation"], on)).receipt?.action, "confirm");
    const p = await failedPayment(a, next, a.providers[1]!);
    assert.equal((await a.quote(r.service, a.providers[1]!, "release", v!["generation"] + 1, on)).receipt?.action, "release");
    // As it looks to a request for a third Buddy, whom the traveller has not confirmed before (cannot_reissue_quote).
    await w.root.all("WITH quiet AS MATERIALIZED (SELECT set_config('session_replication_role','replica',true) v) DELETE FROM public.rab_action_receipts r USING quiet WHERE v='replica' AND r.booking_id=$1 AND r.action='confirm'", [next]);
    refused(await replace(a, { openKey: "another-press" }));
    assert.deepEqual([await atProvider(p), await owed(next), (await request(a)).length], [OPEN, [["failed", true, 0]], 2]);
  });

  it("someone else's booking, or terms that no longer hold: refused, and the provider is asked nothing", async () => {
    const a = await released(), b = await released();
    const foreign = await replace(a, { tripId: undefined, openKey: "not-mine" }, b.traveler);
    assert.equal(foreign.status >= 400, true, JSON.stringify(foreign.body));
    const other = await replace(b, { replaces: { offerId: a.booking, quoteVersion: 1, generation: 2 } });
    assert.deepEqual([other.status, other.body["error"]], [404, "not_found"]);
    const [v] = await w.root.all<Json>("SELECT rab_quote_version AS quote, rab_generation AS generation FROM public.rent_buddy_bookings WHERE id=$1", [a.booking]);
    const stale = await replace(a, { replaces: { offerId: a.booking, quoteVersion: v!["quote"], generation: v!["generation"] + 1 } });
    assert.deepEqual([stale.status, stale.body["error"]], [409, "cannot_reissue_quote"]);
    for (const one of [a, b]) assert.deepEqual([await atProvider((await payments(one.booking))[0]!), (await request(one)).length, await owed(one.booking)], [OPEN, 1, [["failed", true, 0]]]);
  });

  // ── what is left of a released booking ──────────────────────────────────────
  const cancel = (a: Appointment) => requestBookingRefund(deps, { bookingId: a.booking, actorUserId: a.traveler, actorIsAdmin: false, trigger: "cancelled_before_service", requestKey: "cancel" });
  const refunds = (a: Appointment) => w.root.all<Json>("SELECT id, state, amount_minor::int AS amount, refund_ref AS ref, given_up_minor::int AS given FROM public.rent_buddy_payment_refunds WHERE booking_payment_id IN (SELECT id FROM public.rent_buddy_booking_payments WHERE booking_id=$1) ORDER BY created_at, id", [a.booking]);
  const sent = (a: Appointment) => refunds(a).then((all) => all.map((x) => [x["state"], x["amount"]]));
  /** Released, and paid by the card form that was still open. */
  async function paidAfterRelease() {
    const a = await released(), [p] = await payments(a.booking);
    assert.equal((await late(p!)).status, "ok");
    await deliver();
    assert.deepEqual(await owed(a.booking), [["succeeded", false, 4000]]);
    return a;
  }
  /** The bank turns the last refund down, days later. */
  async function turnedDown(a: Appointment) {
    await deliver();
    const last = (await refunds(a)).at(-1)!;
    fake.control.failRefund(last["ref"]);
    await deliver();
    assert.equal((await refunds(a)).at(-1)!["state"], "failed");
    return last["id"] as string;
  }
  async function finance(refundId: string, amountMinor: number) {
    const operatorUserId = randomUUID();
    await w.root.all("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [operatorUserId, `${operatorUserId}@example.invalid`]);
    await w.root.all("INSERT INTO public.profiles(id,handle,name,role) VALUES ($1,$2,'Local fixture','admin') ON CONFLICT(id) DO UPDATE SET role='admin'", [operatorUserId, `fin_${operatorUserId.slice(0, 8)}`]);
    await w.root.all("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [operatorUserId]);
    const r = await giveUpFailedRefund(supabaseFailedRefundFinance(bridge.client), { refundId, operatorUserId, amountMinor, paidOutsideMinor: amountMinor, reason: "The traveller was paid by bank transfer." });
    assert.equal(r.httpStatus, 200, JSON.stringify(r));
  }
  /** The late rescue of this booking was closed without another Buddy. */
  const rescue = (a: Appointment) => w.root.all(`INSERT INTO public.rab_late_rescues(offer_id,generation,reported_at,cutoff,hard_return_at,policy_version,policy_reference,outcome,close_reason,closed_at,finance_state,retry_at)
    SELECT b.id,1,now(),now(),now(),1,'fixture','closed','cutoff_elapsed',now(),public.rab_rescue_finance_state(b),public.rab_rescue_now() FROM public.rent_buddy_bookings b WHERE b.id=$1`, [a.booking]);
  /** The sweep comes by so many times, two minutes apart, and the provider's events are heard after each. Returns what the rescue was left as. */
  async function sweep(a: Appointment, times = 1) {
    for (; times > 0; times--) {
      await w.root.all("UPDATE public.rab_late_rescues SET retry_at=public.rab_rescue_now()-interval '1 second' WHERE offer_id=$1", [a.booking]);
      await reconcileRescueFinance(bridge.client as never, deps);
      await deliver();
    }
    return w.root.one<string>("SELECT finance_state FROM public.rab_late_rescues WHERE offer_id=$1", [a.booking]);
  }

  it("a closed rescue whose refund the bank turned down waits for Finance: the sweep sends nothing, before and after it was given up, and neither does Cancel", async () => {
    const a = await paidAfterRelease();
    await rescue(a);
    assert.deepEqual([await sweep(a, 2), await sent(a)], ["refunded", [["succeeded", 4000]]]);
    const refund = await turnedDown(a);
    assert.deepEqual([await sweep(a, 3), await sent(a)], ["payment_review", [["failed", 4000]]]);
    await finance(refund, 4000);
    assert.deepEqual([await sweep(a, 3), await sent(a)], ["payment_review", [["failed", 4000]]]);
    const r = await cancel(a);
    assert.deepEqual([r.httpStatus, r.body["error"], (await refunds(a)).map((x) => x["given"])], [409, "refund_given_up", [4000]]);
    assert.deepEqual((await payments(a.booking)).map((p) => [p["captured"], p["refunded"]]), [[4000, 0]]);
  });

  it("Finance gave 11.00 of a closed rescue up: the sweep sends the other 29.00 back, once", async () => {
    const a = await paidAfterRelease();
    const part = await requestBookingRefund(deps, { bookingId: a.booking, actorUserId: a.traveler, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100, requestKey: "part" });
    assert.equal(part.httpStatus, 202, JSON.stringify(part));
    const refund = await turnedDown(a);
    await rescue(a);
    assert.equal(await sweep(a, 2), "payment_review", "nobody has decided yet");
    await finance(refund, 1100);
    const left = [["failed", 1100], ["succeeded", 2900]];
    assert.deepEqual([await sweep(a, 2), await sent(a)], ["payment_review", left]);
    await cancel(a);
    assert.deepEqual([await sweep(a, 3), await sent(a)], ["payment_review", left]);
    assert.deepEqual((await payments(a.booking)).map((p) => [p["state"], p["refunded"]]), [["partially_refunded", 2900]]);
  });

  /** What Finance's report says about these bookings' payments. */
  const reported = async (...of: Appointment[]) => {
    const ids = (await Promise.all(of.map((a) => payments(a.booking)))).flat().map((p) => p["id"]);
    return (await w.root.all<Finding>(UNRESOLVED)).filter((f) => f.area === "payment" && ids.includes(f.record)).map((f) => [f.finding, Number(f.minor)]);
  };

  it("a released booking whose attempt is still open is reported until it has ended, and opening its checkout ends it", async () => {
    const a = await released(), [p] = await payments(a.booking);
    assert.deepEqual(await reported(a), [["payment_end_not_confirmed", 4000]]);
    const r = await startBookingCheckout(deps, { bookingId: a.booking, actorUserId: a.traveler, expectedTotalMinor: 4000 });
    assert.deepEqual([r.httpStatus, r.body["error"], await atProvider(p!)], [409, "booking_not_payable", "canceled"]);
    assert.deepEqual([await reported(a), (await owed(a.booking)).map((x) => x[1])], [[], [false]]);
    assert.notEqual((await late(p!)).status, "ok");
  });

  it("money that came in after the release is reported until its refund is asked for. That of a booking which stands is not", async () => {
    const a = await paidAfterRelease(), b = await paidAfterRelease();
    await w.root.all("WITH quiet AS MATERIALIZED (SELECT set_config('session_replication_role','replica',true) v) UPDATE public.rent_buddy_bookings b SET status='confirmed' FROM quiet WHERE v='replica' AND b.id=$1", [b.booking]);
    assert.deepEqual([await reported(a), await reported(b)], [[["cancelled_booking_paid", 4000]], []]);
    assert.equal((await cancel(a)).httpStatus, 202);
    assert.deepEqual(await reported(a), []);
    await deliver();
    assert.deepEqual([await reported(a), (await payments(a.booking)).map((p) => p["refunded"])], [[], [4000]]);
  });
});
