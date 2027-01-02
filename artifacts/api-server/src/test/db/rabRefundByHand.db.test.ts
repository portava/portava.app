/**
 * rabRefundByHand.db.test.ts: refunds somebody made by hand at Stripe, and when a refund of ours may be sent again
 * (refunds.ts, refundReconciliation.ts, StripeConnectProvider.ts, migrations 4392 and 4393).
 *
 *   Ana pays a Buddy USD 44.00, of which 8.00 is Portava's fee, so 36.00 is the Buddy's. Support gives 11.00 back, and 2.00
 *   of the fee goes with it: the Buddy keeps 27.00. The request is lost, and somebody opens Stripe's own pages.
 *
 * The real Stripe adapter, store, worker and Finance command, on the migrated schema in a database of this suite's own.
 * Stripe is the local simulator (helpers/stripeSimulator.ts). One clock drives the server, the adapter and Stripe. It is set
 * back by `ago` hours and only moves forward within a case, so every stored time is one the production code wrote. The
 * database keeps its own clock. What is asserted is read from the database and from Stripe's own records.
 *
 * Synthetic people and integer minor units. Skips without LOCAL_DB_URL exactly as the other db tests do.
 */
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

import { reconcileRescueFinance } from "../../lib/rentBuddyRequestSweeper.ts";
import { _setTestServiceClient } from "../../lib/supabase.ts";
import { confirmBookingPayment, startBookingCheckout } from "../../services/payments/bookingPayments/checkout.ts";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.ts";
import { startRecipientOnboarding } from "../../services/payments/bookingPayments/recipients.ts";
import { reconcileRefund, supabaseRefundFinance, type RefundFinance } from "../../services/payments/bookingPayments/refundReconciliation.ts";
import { requestBookingRefund } from "../../services/payments/bookingPayments/refunds.ts";
import { supabaseBookingPaymentStore } from "../../services/payments/bookingPayments/supabaseStore.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import { guardPaymentProvider } from "../../services/payments/PaymentProvider.ts";
import { enforcePaymentPolicy } from "../../services/payments/providerRegistry.ts";
import { STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV, createStripeConnectProvider, type StripeTransport } from "../../services/payments/StripeConnectProvider.ts";
import { createFakeTaxProvider } from "../../services/payments/TaxProvider.ts";
import { UNRESOLVED, type Finding } from "../helpers/disputeFixture.ts";
import { createStripeSimulator, type StripeSimulator } from "../helpers/stripeSimulator.ts";
import { HAVE_DB, currentDatabaseUrl } from "./localDb.ts";
import { paidChangeWorld, type World } from "./paidChangeWorld.ts";
import { lit, makeBridge, type BridgeEngine } from "./postgrestSqlBridge.ts";

type Json = Record<string, any>;
const ENV = { STRIPE_SECRET_KEY: "sk_test_local_only", STRIPE_WEBHOOK_SECRET: "whsec_platform_stub", STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_connect_stub",
  [STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV]: "express_platform_liable" } as unknown as NodeJS.ProcessEnv;
const WHY = "Stripe dashboard checked, case 4392";
const MINUTE = 1 / 60;

describe("refunds made by hand at Stripe", { skip: !HAVE_DB }, () => {
  let w: World, pool: pg.Pool, sim: StripeSimulator, deps: PaymentSliceDeps, finance: RefundFinance, bridge: ReturnType<typeof makeBridge>;
  let ago = 0, transport: StripeTransport, fin: string;
  const clock = () => Date.now() - ago * 3_600_000;

  before(async () => {
    w = await paidChangeWorld();
    await w.db.query("INSERT INTO public.feature_flags(flag,enabled) VALUES('rent_buddy_enabled',true),('payment_ledger_reads_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
    pool = new pg.Pool({ connectionString: currentDatabaseUrl(), max: 16 });
    const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
    const engine: BridgeEngine = {
      query: async (sql) => last(await pool.query(sql)).rows,
      async request(statements, role, claims) {
        const c = await pool.connect();
        try {
          await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
          let out: pg.QueryResult | undefined;
          for (const s of statements) out = last(await c.query(s));
          await c.query("COMMIT");
          const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
          return typeof v === "string" ? v : JSON.stringify(v ?? null);
        } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
      },
    };
    bridge = makeBridge(engine, { url: "https://refund-by-hand.invalid", tokens: () => ({}) });
    _setTestServiceClient(bridge.client);
    sim = createStripeSimulator({ env: ENV, nowMs: clock });
    fin = randomUUID();
    await w.db.query("INSERT INTO auth.users(id,email) VALUES($1,'fin_hand@local.test')", [fin]);
    await w.db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,'fin_hand','fin_hand','admin')", [fin]);
    await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [fin]);
  });
  after(async () => { _setTestServiceClient(null as never); await pool?.end(); await w?.close(); });

  beforeEach(() => {
    ago = 0;
    transport = sim.transport;
    const tax = createFakeTaxProvider(), ledger = paymentLedgerAdapter(bridge.client);
    deps = {
      provider: enforcePaymentPolicy(guardPaymentProvider(createStripeConnectProvider({ env: ENV, transport: (r) => transport(r), nowMs: clock }), () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax }),
      tax, store: supabaseBookingPaymentStore(bridge.client), ledger, paymentsOperational: () => ({ operational: true, reason: "ok" }),
      bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified", newId: randomUUID, now: () => new Date(clock()),
    } as unknown as PaymentSliceDeps;
    finance = supabaseRefundFinance(bridge.client);
  });
  afterEach(async () => {
    sim.control.deliveries(); // an event nobody delivered in this case never comes
    assert.deepEqual(sim.violations, [], "every Stripe request was well formed");
    assert.deepEqual(bridge.unmodelled.splice(0), []);
    assert.deepEqual(await w.all("SELECT * FROM public.rab_loss_findings() WHERE finding='journal_differs_from_payment'"), [], "the journal says what the payments say");
  });

  // ── the platform ───────────────────────────────────────────────────────────

  /** Stripe's events arrive; with `only`, those of that type, and the others never do. */
  async function deliver(only?: string) {
    for (const d of sim.control.deliveries()) if (!only || JSON.parse(d.rawBody).type === only) {
      const { httpStatus, body } = await processPaymentWebhook(deps, d);
      assert.equal(httpStatus, 200, `${JSON.parse(d.rawBody).type}: ${JSON.stringify(body)}`);
    }
  }
  /** A Buddy with a verified account and one paid booking. */
  async function paid() {
    const user = randomUUID(), tag = `hand_${user.slice(0, 8)}`;
    await w.db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [user, `${tag}@local.test`]);
    await w.db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,$2,$2,'user')", [user, tag]);
    const buddy = await w.one<string>("INSERT INTO public.rent_buddy_profiles(user_id,city,status,buddy_level) VALUES($1,'Lisbon','active','standard') RETURNING id", [user]);
    const booking = await w.one<string>(`INSERT INTO public.rent_buddy_bookings(buddy_id,traveler_id,trip_id,city,country_code,category,booking_date,start_time,duration_h,total_usd,deposit_usd,status,payment_mode)
      VALUES($1,$2,$3,'Lisbon','US','synthetic-service',(now()+interval '2 days')::date,'10:00',2,40,40,'confirmed','full_in_app') RETURNING id`, [buddy, w.id.ana, w.trip]);
    const onboarded = await startRecipientOnboarding(deps, { userId: user, country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
    const recipient = String(onboarded.body["recipientRef"]), as = { bookingId: booking, actorUserId: w.id.ana };
    sim.control.verifyAccount(recipient);
    await deliver();
    assert.equal((await startBookingCheckout(deps, { ...as, expectedTotalMinor: 4400 })).httpStatus, 201);
    await confirmBookingPayment(deps, { ...as, paymentMethodRef: "pm_card_visa", returnUrl: null, requestKey: "pay" } as never);
    await deliver();
    const [p] = await w.all<Json>("SELECT id, intent_ref, state FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [booking]);
    assert.equal(p!["state"], "succeeded");
    return { booking, recipient, payment: p!["id"] as string, intent: p!["intent_ref"] as string };
  }
  type Paid = Awaited<ReturnType<typeof paid>>;
  /** Support presses refund. The same key is the same request. */
  const press = (b: Paid, amountMinor = 1100, requestKey = "refund") =>
    requestBookingRefund(deps, { bookingId: b.booking, actorUserId: w.id.admin, actorIsAdmin: true, trigger: "support_decision", amountMinor, requestKey });
  /** The rescue sweep, with this booking as the only one in its queue. It asks for everything back. */
  const sweep = (b: Paid) => {
    const queue = [{ state: "reconcile", offerId: b.booking, traveler: w.id.ana }];
    return reconcileRescueFinance({ rpc: async () => ({ data: queue.shift() ?? null, error: null }) } as never, deps);
  };
  /** `ask` is carried out, and its request for a refund never reaches Stripe. Nobody here can tell. */
  async function lost(b: Paid, ask: () => Promise<unknown> = () => press(b)) {
    transport = async (r) => { if (r.method === "POST" && r.path === "/v1/refunds") throw new Error("socket hang up (stub)"); return sim.transport(r); };
    await ask();
    transport = sim.transport;
    const open = (await refunds(b)).filter((r) => r["state"] === "pending" && r["ref"] === null);
    assert.equal(open.length, 1, "premise: asked for, and unanswered");
    return open[0]!["id"] as string;
  }
  /** Pressed, and the charge cannot be read before the refund goes out: first by the guard, then by the adapter itself. */
  async function turnedAway(b: Paid, unreadable: 1 | 2) {
    let reads = 0;
    transport = async (r) => { if (r.method === "GET" && r.path.startsWith("/v1/payment_intents/") && ++reads === unreadable) throw new Error("socket hang up (stub)"); return sim.transport(r); };
    const answer = await press(b);
    transport = sim.transport;
    assert.equal((await atStripe(b)).askedRefunds, 0, "premise: nothing was sent");
    return answer;
  }
  const settle = (refund: string, reference?: string) => reconcileRefund(deps, finance, { refundId: refund, operatorUserId: fin, reason: WHY, ...(reference && { reference }) });
  /** What Finance was told, in short. */
  const told = (a: Awaited<ReturnType<typeof settle>>) => a.body["error"] ? [a.httpStatus, a.body["error"], ...(a.body["why"] ? [a.body["why"]] : [])] : [a.httpStatus, a.body["outcome"]];

  // ── what is on record ──────────────────────────────────────────────────────

  const refunds = (b: Paid) => w.all<Json>(`SELECT id, state, refund_ref AS ref, amount_minor::int AS amount, to_jsonb(r)->>'first_sent_at' AS sent_at FROM public.rent_buddy_payment_refunds r WHERE booking_payment_id=$1 ORDER BY created_at, id`, [b.payment]);
  const states = async (b: Paid) => (await refunds(b)).map((r) => [r["state"], r["ref"]]);
  const decisions = (refund: string) => w.all<Json>("SELECT outcome, refund_ref AS ref, evidence FROM public.rab_refund_reconciliations WHERE refund_id=$1 ORDER BY recorded_at", [refund]);
  const findings = (b: Paid) => w.all<Json>("SELECT finding, minor::int AS minor FROM public.rab_loss_findings() WHERE record=$1", [b.payment]);
  const report = async (b: Paid) => (await w.all<Finding>(UNRESOLVED)).filter((f) => f.record === b.payment).map((f) => [f.area, f.finding, f.currency, Number(f.minor)]);
  /** What the journal says Stripe holds, the Buddy has and Portava has (its tax with it) from this booking, and what the payment row says went back. */
  async function books(b: Paid) {
    const rows = await w.all<Json>(`SELECT a.account_type AS account, e.amount_minor::int AS minor FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id
      JOIN public.payment_accounts a ON a.id=e.account_id WHERE t.scope='rab_payments' AND t.cause_id=$1`, [b.booking]);
    const net = (...accounts: string[]) => rows.filter((r) => accounts.includes(r["account"])).reduce((n, r) => n + r["minor"], 0);
    const [p] = await w.all<Json>("SELECT amount_refunded_minor::int AS refunded, platform_fee_refunded_minor::int AS fee FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]);
    return { stripe: 0 - net("processor_clearing"), buddy: net("user_payable"), portava: net("platform_revenue", "tax_withheld"), row: [p!["refunded"], p!["fee"]] };
  }
  /** One refund of 11.00, with its 2.00 of the fee. */
  const BOOKED_1100 = { stripe: 3300, buddy: 2700, portava: 600, row: [1100, 200] };

  // ── Stripe's own pages and records ─────────────────────────────────────────

  const stripe = async (method: "GET" | "POST", path: string, account: string | null, fields: Array<[string, string]>) => {
    const r = await sim.transport({ method, path, query: method === "GET" ? fields : [], form: method === "POST" ? fields : [],
      headers: { Authorization: "Bearer sk_test_by_hand", ...(method === "POST" && { "Idempotency-Key": randomUUID() }), ...(account && { "Stripe-Account": account }) } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as Json;
  };
  const chargeOf = async (b: Paid) => (await stripe("GET", `/v1/payment_intents/${b.intent}`, b.recipient, [["expand[]", "latest_charge"]]))["latest_charge"] as Json;
  /** Somebody refunds the traveller on Stripe's pages, `withFee` when they also return Portava's fee. */
  const byHand = async (b: Paid, amountMinor = 1100, withFee = false): Promise<string> => withFee
    ? (await stripe("POST", "/v1/refunds", b.recipient, [["payment_intent", b.intent], ["amount", String(amountMinor)], ["refund_application_fee", "true"]]))["id"]
    : sim.control.refundByHand(b.intent, amountMinor);
  const feeByHand = async (b: Paid, amountMinor: number) => stripe("POST", `/v1/application_fees/${(await chargeOf(b))["application_fee"]}/refunds`, null, [["amount", String(amountMinor)]]);
  /** What the traveller and the Buddy got back at Stripe, and what this platform asked for: how many refunds, and which returns of the fee. */
  async function atStripe(b: Paid) {
    const charge = await chargeOf(b), feePath = `/v1/application_fees/${charge["application_fee"]}`, ours = sim.requests.filter((r) => r.method === "POST" && r.formMap["metadata[portava_refund_request]"]);
    return { refunded: charge["amount_refunded"], fee: (await stripe("GET", feePath, null, []))["amount_refunded"],
      askedRefunds: ours.filter((r) => r.path === "/v1/refunds" && r.formMap["payment_intent"] === b.intent).length, askedFees: ours.filter((r) => r.path === `${feePath}/refunds`).map((r) => Number(r.formMap["amount"])) };
  }

  // ── sending again ──────────────────────────────────────────────────────────

  it("our refund was lost and the traveller was refunded by hand: no later press sends ours, and Finance settles it once", async () => {
    ago = 26;
    const b = await paid(), refund = await lost(b);
    ago = 25.5;
    const hand = await byHand(b);
    const onlyByHand = { refunded: 1100, fee: 0, askedRefunds: 0, askedFees: [] };
    ago = 25.2;
    await turnedAway(b, 2); // it may be on its way all the same
    // One hour after it was sent, 22 hours after, with Stripe's events, and two presses at once a day after, when Stripe has forgotten the key.
    for (const [later, presses] of [[25, 1], [4, 1], [1, 2]] as const) {
      ago = later;
      if (later === 4) await deliver();
      if (later === 1) sim.control.forgetKeys();
      const answers = await Promise.all(Array.from({ length: presses }, () => press(b)));
      assert.deepEqual([await atStripe(b), await states(b)], [onlyByHand, [["pending", null]]], `${later} hours ago`);
      assert.ok(answers.some((a) => a.httpStatus === 503 && a.body["unresolved"] === "refund_outcome_unknown"), "it can be asked again");
      assert.ok(answers.every((a) => a.httpStatus === 503 || a.body["error"] === "refund_in_progress"), JSON.stringify(answers));
    }
    ago = 0;
    assert.deepEqual(told(await settle(refund)), [409, "not_conclusive", "unexplained_refund"], "never taken for ours unasked");
    assert.deepEqual([told(await settle(refund, hand)), await states(b), (await decisions(refund)).map((d) => [d["outcome"], d["ref"]])], [[200, "made"], [["succeeded", hand]], [["made", hand]]]);
    const again = await press(b);
    assert.deepEqual([again.httpStatus, again.body["replayed"]], [202, true]);
    await deliver();
    assert.deepEqual([await atStripe(b), await books(b), (await refunds(b)).length], [{ ...onlyByHand, fee: 200, askedFees: [200] }, BOOKED_1100, 1]);
  });

  it("the sweep asks for a full refund that was lost, and somebody gave it all back by hand, fee and all: the sweep sends nothing either", async () => {
    ago = 6;
    const b = await paid(), refund = await lost(b, () => sweep(b));
    ago = 5;
    const hand = await byHand(b, 4400, true), onlyByHand = { refunded: 4400, fee: 800, askedRefunds: 0, askedFees: [] };
    ago = 4;
    await sweep(b);
    assert.deepEqual([await atStripe(b), await states(b)], [onlyByHand, [["pending", null]]], "before Stripe's events");
    await deliver();
    ago = 1;
    await sweep(b);
    assert.deepEqual([await atStripe(b), await states(b)], [onlyByHand, [["pending", null]]], "and after them");
    ago = 0;
    assert.deepEqual(told(await settle(refund, hand)), [200, "made"]);
    await sweep(b);
    assert.deepEqual([await atStripe(b), await states(b), (await refunds(b))[0]!["amount"], await books(b)],
      [onlyByHand, [["succeeded", hand]], 4400, { stripe: 0, buddy: 0, portava: 0, row: [4400, 800] }]);
  });

  it("a refund made by hand before ours was asked for is no proof for it, and stops neither its settlement nor its sending", async () => {
    ago = 30;
    const settled = await paid(), sent = await paid(), old = [await byHand(settled), await byHand(sent)];
    await deliver();
    ago = 26;
    const open = await lost(settled);
    ago = 2;
    const waiting = await lost(sent);
    ago = 0;
    assert.deepEqual([told(await settle(open, old[0])), told(await settle(waiting, old[1]))], [[409, "reference_does_not_match"], [409, "reference_does_not_match"]]);
    assert.deepEqual([await states(settled), await decisions(open), await states(sent), await decisions(waiting)], [[["pending", null]], [], [["pending", null]], []]);
    assert.deepEqual([told(await settle(open)), (await states(settled))[0]![0]], [[200, "not_made"], "failed"], "and it is not in the way as unexplained");
    assert.equal((await press(sent)).httpStatus, 202);
    const { refunded, askedRefunds } = await atStripe(sent);
    assert.deepEqual([refunded, askedRefunds, (await states(sent))[0]![0]], [2200, 1, "succeeded"], "two refunds were decided, and two were made");
  });

  it("five minutes are allowed for clocks: four minutes before ours it may stand for it, six minutes before it may not", async () => {
    ago = 2;
    const near = await paid(), far = await paid();
    const refs = new Map<Paid, string>();
    for (const [b, minutes] of [[far, 6], [near, 4]] as const) { ago = 1 + minutes * MINUTE; refs.set(b, await byHand(b)); }
    ago = 1;
    const [a, z] = [await lost(near), await lost(far)];
    ago = 0.5;
    assert.deepEqual([(await press(near)).httpStatus, (await atStripe(near)).askedRefunds], [503, 0]);
    ago = 0;
    assert.deepEqual(told(await settle(a, refs.get(near))), [200, "made"]);
    assert.deepEqual(told(await settle(z, refs.get(far))), [409, "reference_does_not_match"]);
    assert.deepEqual([(await press(far)).httpStatus, (await atStripe(far)).askedRefunds], [202, 1]);
  });

  it("refunded by hand after ours was asked for, and before its first sending: ours is not sent any more, and that one may stand for it", async () => {
    ago = 2;
    const b = await paid();
    await turnedAway(b, 1);
    ago = 1;
    const hand = await byHand(b);
    await deliver();
    ago = 0.5;
    for (let n = 0; n < 2; n++) {
      const again = await press(b);
      assert.deepEqual([again.httpStatus, (await atStripe(b)).askedRefunds, (await states(b))[0]![0]], [503, 0, "requested"], JSON.stringify(again.body));
    }
    ago = 0;
    assert.deepEqual([told(await settle((await refunds(b))[0]!["id"], hand)), (await press(b)).body["replayed"], await states(b)], [[200, "made"], true, [["succeeded", hand]]]);
    assert.deepEqual(await atStripe(b), { refunded: 1100, fee: 200, askedRefunds: 0, askedFees: [200] });
  });

  it("a refund sent before its sending time was kept: the time it was asked for stands in", async () => {
    ago = 25;
    const [b, gone] = [await paid(), await paid()], refs = [await lost(b), await lost(gone)];
    await w.db.query("UPDATE public.rent_buddy_payment_refunds SET first_sent_at=NULL WHERE id=ANY($1)", [refs]);
    ago = 24;
    await byHand(b);
    ago = 4;
    assert.deepEqual([(await press(b)).httpStatus, (await atStripe(b)).askedRefunds], [503, 0]);
    ago = 0;
    assert.deepEqual(told(await settle(refs[1]!)), [200, "not_made"]);
  });

  // ── naming a refund ────────────────────────────────────────────────────────

  for (const ended of ["failed", "canceled"] as const) it(`a refund made by hand that was ${ended} gave nothing back: it cannot be named for ours, and ours is sent`, async () => {
    ago = 2;
    const b = await paid(), refund = await lost(b);
    ago = 1.5;
    const hand = await byHand(b);
    sim.control.settleRefund(hand, ended);
    ago = 0;
    assert.deepEqual([told(await settle(refund, hand)), await states(b), await decisions(refund)], [[409, "reference_does_not_match"], [["pending", null]], []]);
    assert.equal((await press(b)).httpStatus, 202);
    const { refunded, askedRefunds } = await atStripe(b);
    assert.deepEqual([refunded, askedRefunds, (await states(b))[0]![0]], [1100, 1, "succeeded"]);
  });

  it("while ours was sent a moment ago no refund can be named for it, and a few minutes later it can", async () => {
    const b = await paid(), refund = await lost(b), hand = await byHand(b);
    assert.deepEqual([told(await settle(refund, hand)), await states(b), await decisions(refund)], [[409, "not_conclusive", "in_flight"], [["pending", null]], []]);
    await w.db.query("UPDATE public.rent_buddy_payment_refunds SET updated_at=now()-interval '10 minutes' WHERE id=$1", [refund]); // the database's own clock
    assert.deepEqual([told(await settle(refund, hand)), await states(b)], [[200, "made"], [["succeeded", hand]]]);
  });

  it("a refund of another charge, of another amount, or of another request of ours cannot be named for it", async () => {
    ago = 2;
    const other = await paid(), b = await paid(), elsewhere = await byHand(other);
    assert.equal((await press(b, 400, "first")).httpStatus, 202);
    await deliver();
    const first = (await refunds(b))[0]!["ref"];
    ago = 1;
    const refund = await lost(b), smaller = await byHand(b, 500);
    ago = 0;
    assert.deepEqual([told(await settle(refund, elsewhere)), told(await settle(refund, smaller)), told(await settle(refund, first))],
      [[409, "reference_does_not_match"], [409, "amount_differs"], [409, "belongs_to_another_refund"]]);
    assert.deepEqual([await states(b), await decisions(refund)], [[["succeeded", first], ["pending", null]], []]);
  });

  it("one refund by hand stands for one request: another one, asked for minutes later, cannot have it", async () => {
    ago = 5 * MINUTE;
    const b = await paid(), refund = await lost(b);
    ago = 4 * MINUTE;
    const hand = await byHand(b);
    ago = 0;
    assert.deepEqual(told(await settle(refund, hand)), [200, "made"]);
    const next = await lost(b, () => press(b, 1100, "another"));
    assert.deepEqual([told(await settle(next, hand)), await states(b), await decisions(next)], [[409, "belongs_to_another_refund"], [["succeeded", hand], ["pending", null]], []]);
  });

  it("ours was made after all, and somebody refunded by hand as well: the one by hand cannot be named, and ours is recorded", async () => {
    ago = 2;
    const b = await paid();
    sim.control.loseReplyTo("/v1/refunds");
    await press(b);
    const refund = (await refunds(b))[0]!["id"] as string, hand = await byHand(b);
    ago = 0;
    assert.deepEqual([told(await settle(refund, hand)), await states(b)], [[409, "reference_does_not_match"], [["pending", null]]]);
    assert.deepEqual(told(await settle(refund)), [200, "made"]);
    const [[state, ref]] = await states(b) as [[string, string]];
    assert.ok(state === "succeeded" && ref !== hand, ref);
    assert.deepEqual([await atStripe(b), await findings(b)], [{ refunded: 2200, fee: 200, askedRefunds: 1, askedFees: [] }, [{ finding: "refund_fee_not_returned", minor: 200 }]], "the one by hand is left for the report");
  });

  it("one by hand that Stripe has not finished is recorded and stays open; once it has, running it again gives the fee back", async () => {
    ago = 2;
    const b = await paid(), refund = await lost(b), hand = await byHand(b);
    sim.control.settleRefund(hand, "pending" as "failed", { lowersCharge: false });
    ago = 0;
    assert.deepEqual([told(await settle(refund, hand)), await states(b), (await atStripe(b)).askedFees], [[200, "pending"], [["pending", hand]], []]);
    sim.control.settleRefund(hand, "succeeded");
    await deliver();
    assert.deepEqual([await states(b), await findings(b)], [[["succeeded", hand]], [{ finding: "refund_fee_not_returned", minor: 200 }]]);
    assert.deepEqual([told(await settle(refund)), await atStripe(b), await books(b), await findings(b)], [[200, "made"], { refunded: 1100, fee: 200, askedRefunds: 0, askedFees: [200] }, BOOKED_1100, []]);
  });

  it("the evidence says when Stripe made each refund, and the database takes none without it", async () => {
    ago = 3;
    const b = await paid();
    await press(b, 400, "first");
    ago = 2;
    const refund = await lost(b);
    ago = 1;
    const hand = await byHand(b), made = new Map(((await stripe("GET", "/v1/refunds", b.recipient, [["payment_intent", b.intent]]))["data"] as Json[]).map((r) => [r["id"], r["created"] as number]));
    ago = 0;
    const real = finance;
    for (const [ref, seconds] of made) for (const createdAt of [undefined, null, "", "this morning", seconds]) {
      finance = { ...real, settle: (d) => real.settle({ ...d, evidence: { ...d.evidence, refunds: d.evidence.refunds.map((r) => (r.ref === ref ? { ...r, createdAt: createdAt as string } : r)) } }) };
      assert.deepEqual([told(await settle(refund, hand)), await decisions(refund)], [[409, "evidence_does_not_match"], []], `${ref === hand ? "by hand" : "ours"} ${createdAt}`);
    }
    finance = real;
    assert.deepEqual(told(await settle(refund, hand)), [200, "made"]);
    const kept = new Map(((await decisions(refund))[0]!["evidence"]["refunds"] as Json[]).map((r) => [r["ref"], Date.parse(r["createdAt"]) / 1000]));
    assert.deepEqual([kept, kept.size], [made, 2]);
    assert.ok(Math.abs(kept.get(hand)! - [...kept.values()].sort()[0]! - 7200) < 60, "two hours apart, as they were made");
  });

  // ── Portava's part of the fee ──────────────────────────────────────────────

  const isFeeCall = (r: Parameters<StripeTransport>[0]) => r.method === "POST" && r.path.startsWith("/v1/application_fees/");

  it("the refund made by hand left the fee behind: settling ours returns what is due, once, also when the command runs twice at once", async () => {
    ago = 1;
    const [b, half] = [await paid(), await paid()], [refund, halfRefund] = [await lost(b), await lost(half)], [hand, halfHand] = [await byHand(b), await byHand(half)];
    await feeByHand(half, 50);
    ago = 0;
    // Neither call for the fee reaches Stripe before both are on their way.
    const waiting: Array<() => void> = [];
    let open = false;
    const go = () => { open = true; for (const f of waiting.splice(0)) f(); };
    transport = async (r) => { if (isFeeCall(r) && !open) await new Promise<void>((f) => { if (waiting.push(f) === 2) go(); }); return sim.transport(r); };
    assert.deepEqual((await Promise.all([1, 2].map(() => settle(refund, hand).finally(go)))).map(told), [[200, "made"], [200, "made"]]);
    assert.deepEqual(await atStripe(b), { refunded: 1100, fee: 200, askedRefunds: 0, askedFees: [200, 200] }, "asked for twice, returned once");
    transport = sim.transport;
    assert.deepEqual([told(await settle(refund, hand)), told(await settle(refund))], [[200, "made"], [200, "made"]]);
    assert.deepEqual(told(await settle(halfRefund, halfHand)), [200, "made"]);
    await deliver();
    assert.deepEqual([(await atStripe(b)).fee, (await atStripe(b)).askedFees.length, await books(b), (await decisions(refund)).length], [200, 2, BOOKED_1100, 1]);
    assert.deepEqual([await atStripe(half), await books(half)], [{ refunded: 1100, fee: 200, askedRefunds: 0, askedFees: [150] }, BOOKED_1100], "somebody had returned 0.50 of it already");
  });

  it("the refund made by hand returned the fee as well: nothing more is sent", async () => {
    ago = 1;
    const b = await paid(), refund = await lost(b), hand = await byHand(b, 1100, true);
    ago = 0;
    assert.deepEqual([told(await settle(refund, hand)), told(await settle(refund, hand))], [[200, "made"], [200, "made"]]);
    await deliver();
    assert.deepEqual([await atStripe(b), await books(b)], [{ refunded: 1100, fee: 200, askedRefunds: 0, askedFees: [] }, BOOKED_1100]);
  });

  it("the refund made by hand returned the fee as Stripe rounds it, beside one of ours: nothing more is sent", async () => {
    ago = 2;
    const b = await paid();
    await press(b, 104, "first");
    await deliver();
    const refund = await lost(b, () => press(b, 104, "second"));
    ago = 1;
    const hand = await byHand(b, 104, true);
    ago = 0;
    assert.deepEqual([told(await settle(refund, hand)), await atStripe(b)], [[200, "made"], { refunded: 208, fee: 36, askedRefunds: 1, askedFees: [] }]);
  });

  for (const [what, status] of [["is down", 500], ["has too many requests", 429], ["gives no answer", 0], ["refuses the key", 403], ["refuses the request", 400]] as const)
    it(`Stripe ${what} when the fee is returned: the refund stays settled, the answer says the fee is missing, and running it again finishes`, async () => {
      ago = 1;
      const b = await paid(), refund = await lost(b), hand = await byHand(b);
      ago = 0;
      transport = async (r) => {
        if (!isFeeCall(r)) return sim.transport(r);
        if (status) return { status, body: { error: { type: "invalid_request_error" } } };
        await sim.transport(r);
        throw new Error("socket hang up (stub)"); // the fee went back, and nobody here heard of it
      };
      const answer = await settle(refund, hand);
      assert.deepEqual([await states(b), (await decisions(refund)).map((d) => d["outcome"]), await books(b)], [[["succeeded", hand]], ["made"], { stripe: 3300, buddy: 2500, portava: 800, row: [1100, 0] }]);
      assert.deepEqual([told(answer), await findings(b)], [[503, "fee_not_returned"], [{ finding: "refund_fee_not_returned", minor: 200 }]]);
      transport = sim.transport;
      assert.deepEqual([told(await settle(refund, hand)), await atStripe(b), await books(b), await findings(b)], [[200, "made"], { refunded: 1100, fee: 200, askedRefunds: 0, askedFees: [200] }, BOOKED_1100, []]);
    });

  it("money went back by hand and nobody had asked for it here: nothing is sent for the fee, and the report names what is missing", async () => {
    const b = await paid();
    await byHand(b);
    await deliver();
    assert.deepEqual([await findings(b), await report(b)], [[{ finding: "refund_fee_not_returned", minor: 200 }], [["buddy_loss", "refund_fee_not_returned", "USD", 200]]]);
    await byHand(b);
    await deliver();
    assert.deepEqual([await findings(b), await atStripe(b), await refunds(b)], [[{ finding: "refund_fee_not_returned", minor: 400 }], { refunded: 2200, fee: 0, askedRefunds: 0, askedFees: [] }, []]);
    await feeByHand(b, 400);
    await deliver();
    assert.deepEqual([await findings(b), await books(b)], [[], { stripe: 2200, buddy: 1800, portava: 400, row: [2200, 400] }], "returned at Stripe, the line is gone");
  });

  it("the whole charge went back by hand without the fee, unasked: it is booked, and the report names the whole fee", async () => {
    const b = await paid();
    await byHand(b, 4400);
    await deliver();
    assert.deepEqual([(await books(b)).row, await findings(b)], [[4400, 0], [{ finding: "refund_fee_not_returned", minor: 800 }]]);
  });

  it("the whole charge went back by hand without the fee in place of ours: settling ours books it and returns the whole fee", async () => {
    ago = 1;
    const b = await paid(), refund = await lost(b, () => sweep(b)), hand = await byHand(b, 4400);
    ago = 0;
    assert.deepEqual([told(await settle(refund, hand)), await atStripe(b)], [[200, "made"], { refunded: 4400, fee: 800, askedRefunds: 0, askedFees: [800] }]);
    assert.deepEqual(await books(b), { stripe: 0, buddy: 0, portava: 0, row: [4400, 800] });
  });

  it("Stripe rounds the fee of our own refunds down: one or five of them are not named, and one made by hand beside them is", async () => {
    const b = await paid();
    // 2/11 of 1.04 is 18.9 cents. Stripe returns 18 each time: 90 for the five, where 94 are due on 5.20.
    for (let n = 1; n <= 5; n++) {
      assert.equal((await press(b, 104, `part ${n}`)).httpStatus, 202);
      await deliver();
      assert.deepEqual([await findings(b), (await books(b)).row], [[], [104 * n, 18 * n]]);
    }
    await byHand(b);
    await deliver();
    assert.deepEqual(await findings(b), [{ finding: "refund_fee_not_returned", minor: 204 }], "294 are due on 16.20, and 90 are back");
  });

  // ── how long a refund may still be sent ────────────────────────────────────

  it("a call that stopped before the refund was sent leaves it as only asked for, with no first sending", async () => {
    for (const unreadable of [1, 2] as const) {
      const b = await paid(), answer = await turnedAway(b, unreadable);
      assert.deepEqual(told(await settle((await refunds(b))[0]!["id"])), [409, "not_conclusive", "window_open"]);
      assert.deepEqual([answer.httpStatus, answer.body["unresolved"], (await refunds(b)).map((r) => [r["state"], r["sent_at"]])], [503, undefined, [["requested", null]]], `reading ${unreadable}`);
      assert.equal((await press(b)).httpStatus, 202, "and it can be sent at once");
    }
  });

  it("the day starts when the refund was first sent, not when it was asked for", async () => {
    ago = 31;
    const [young, old, again] = [await paid(), await paid(), await paid()];
    ago = 30;
    for (const b of [young, old, again]) await turnedAway(b, 1);
    ago = 25;
    const gone = await lost(old);
    ago = 0.5;
    const [fresh] = [await lost(young), await lost(again)];
    ago = 0;
    assert.deepEqual([told(await settle(fresh)), (await states(young))[0]], [[409, "not_conclusive", "window_open"], ["pending", null]], "asked for 30 hours ago, sent half an hour ago");
    assert.deepEqual([told(await settle(gone)), (await states(old))[0]![0]], [[200, "not_made"], "failed"], "sent 25 hours ago");
    assert.deepEqual([(await press(again)).httpStatus, await atStripe(again)], [202, { refunded: 1100, fee: 200, askedRefunds: 1, askedFees: [] }], "and it may still go out again");
  });

  for (const closed of ["disputed", "refunded"] as const) it(`an unanswered refund on a charge that is ${closed} since is looked up, never sent: found it is settled, not found it stays open`, async () => {
    ago = 3;
    const missing = await paid(), made = await paid();
    await lost(missing);
    sim.control.loseReplyTo("/v1/refunds");
    assert.equal((await press(made)).body["unresolved"], "refund_outcome_unknown");
    const closing = async (b: Paid, rest: number) => { if (closed === "disputed") sim.control.openDispute(b.intent); else await byHand(b, rest, true); };
    ago = 2;
    await closing(missing, 4400);
    await closing(made, 3300);
    await deliver(closed === "disputed" ? "charge.dispute.created" : "charge.refunded"); // the event of our own refund never comes
    const state = (b: Paid) => w.one<string>("SELECT state FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]);
    assert.deepEqual([await state(missing), await state(made), await states(made)], [closed, closed, [["pending", null]]]);
    ago = 1;
    const before = [await atStripe(missing), await atStripe(made)];
    const [no, yes] = [await press(missing), await press(made)];
    assert.deepEqual([await atStripe(missing), await atStripe(made)], before, "nothing was sent");
    assert.deepEqual([before[0]!.askedRefunds, before[1]!.askedRefunds], [0, 1]);
    assert.deepEqual([no.httpStatus, no.body["unresolved"], await states(missing)], [503, "refund_outcome_unknown", [["pending", null]]]);
    assert.ok([200, 202].includes(yes.httpStatus), JSON.stringify(yes.body));
    const [row] = await refunds(made);
    assert.deepEqual([row!["state"], row!["amount"], typeof row!["ref"]], ["succeeded", 1100, "string"]);
  });

  // ── what is on record as made ──────────────────────────────────────────────

  const answer = (ref: string, state = "succeeded") => `'${JSON.stringify({ refundRef: ref, state })}'`;
  const set = (refund: string, fields: string) => `UPDATE public.rent_buddy_payment_refunds SET ${fields} WHERE id='${refund}'`;
  /** What the database says to each statement, as the server's role and as the owner. Nothing is kept. */
  async function tried(statements: string[]) {
    const said: string[] = [], c = await pool.connect();
    try {
      for (const role of ["SET LOCAL ROLE service_role", "RESET ROLE"]) for (const sql of statements) {
        await c.query(`BEGIN; ${role}`);
        said.push(await c.query(sql).then((r) => (r.rowCount === 1 ? "allowed" : "touched nothing"), (e: Json) => e["code"]));
        await c.query("ROLLBACK");
      }
    } finally { c.release(); }
    return said;
  }

  it("no writer can record a refund as made without Stripe's own answer for exactly that refund", async () => {
    const refund = await lost(await paid());
    const copy = (ref: string, snapshot: string) => `INSERT INTO public.rent_buddy_payment_refunds(id,booking_payment_id,provider,idempotency_key,state,reason,amount_minor,currency,refund_platform_fee,requested_by_role,refund_ref,last_snapshot)
      SELECT gen_random_uuid(),booking_payment_id,provider,idempotency_key||':copy','succeeded',reason,amount_minor,currency,refund_platform_fee,requested_by_role,${ref}::text,${snapshot}::jsonb FROM public.rent_buddy_payment_refunds WHERE id='${refund}'`;
    const both = (ref: string, snapshot: string) => [copy(ref, snapshot), set(refund, `state='succeeded',refund_ref=${ref},last_snapshot=${snapshot}`)];
    const wrong = [both("NULL", "NULL"), both("'re_typed'", "NULL"), both("NULL", answer("re_typed")), both("'re_typed'", answer("re_other")), both("'re_typed'", answer("re_typed", "pending")), both("NULL", `'{"state":"succeeded"}'`)].flat();
    assert.deepEqual(await tried(wrong), Array(24).fill("RB409"));
    assert.deepEqual(await tried([copy("'re_typed'", answer("re_typed"))]), ["allowed", "allowed"], "with the answer it is taken");
  });

  it("nor change the reference or the answer of one that was made", async () => {
    const b = await paid();
    await press(b);
    const [made] = await refunds(b);
    assert.equal(made!["state"], "succeeded");
    assert.deepEqual(await tried(["refund_ref='re_typed'", "refund_ref=NULL", "last_snapshot=NULL", `last_snapshot=${answer(made!["ref"], "failed")}`, `last_snapshot=${answer("re_other")}`].map((f) => set(made!["id"], f))), Array(10).fill("RB409"));
    assert.deepEqual(await tried([set(made!["id"], "updated_at=now()")]), ["allowed", "allowed"]);
  });

  it("the owner's report names money that went back and is not in the payment's total, until Stripe's event is booked", async () => {
    const b = await paid();
    await press(b, 400, "first");
    await deliver();
    assert.deepEqual([await report(b), (await books(b)).row], [[], [400, 72]], "one that is booked is not listed");
    await press(b);
    assert.deepEqual([await report(b), (await states(b)).map(([s]) => s), (await books(b)).row], [[["refund", "refund_not_booked", "USD", 1100]], ["succeeded", "succeeded"], [400, 72]]);
    await deliver();
    assert.deepEqual([await report(b), (await books(b)).row], [[], [1500, 272]]);
  });
});
