/**
 * rabFailedRefunds.db.test.ts: a Buddy refund that fails after Stripe took it, and Stripe reports that get lost
 * (migration 4393, services/payments/bookingPayments/failedRefunds.ts, refunds.ts, webhookProcessor.ts).
 * From section 9 on: several refunds of one charge, money given back by hand beside them, and the sweep of a closed rescue.
 * Section 14 is what a decision to give a refund up stands for, and what is owed after it.
 *
 *   Ana pays a Buddy USD 44.00. 8.00 of it is Portava's fee (4.00 commission, 4.00 tax), so 36.00 is the Buddy's. A refund
 *   of 11.00 takes 2.00 of the fee back with it, and leaves the Buddy 27.00. Days later the bank turns the refund down.
 *
 * The real Stripe adapter, production store, journal and routes, on the migrated schema in a database of this suite's own,
 * with two API workers that share nothing but that database. Stripe is the local simulator (helpers/stripeSimulator.ts),
 * which is not Stripe. Every case asserts the rows, the journal and what Stripe was asked for, never an answer alone. After
 * every case the journal adds up, every balance is its entries, and every payment agrees with the journal.
 *
 * Time stands still, so that nothing depends on which second a case runs in. It moves only where a case says so.
 *
 * Synthetic people and integer minor units. Skips without LOCAL_DB_URL exactly as the other db tests do.
 */
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";

import { reconcileRescueFinance } from "../../lib/rentBuddyRequestSweeper.ts";
import { _setTestServiceClient } from "../../lib/supabase.ts";
import { createRentABuddyPaymentsRouter } from "../../routes/rentABuddyPayments.ts";
import { confirmBookingPayment, startBookingCheckout } from "../../services/payments/bookingPayments/checkout.ts";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.ts";
import { executePlannedPayouts, planMonthlyPayouts } from "../../services/payments/bookingPayments/payouts.ts";
import { startRecipientOnboarding } from "../../services/payments/bookingPayments/recipients.ts";
import { reconcileRefund, supabaseRefundFinance } from "../../services/payments/bookingPayments/refundReconciliation.ts";
import type { RefundRecord } from "../../services/payments/bookingPayments/model.ts";
import { attemptOf, fullRefundGivenUp, lastAttempts, paidOutsideMinor, refundPosition, undecidedFailures } from "../../services/payments/bookingPayments/refundAttempts.ts";
import { requestBookingRefund } from "../../services/payments/bookingPayments/refunds.ts";
import { supabaseBookingPaymentStore, toRefund } from "../../services/payments/bookingPayments/supabaseStore.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import { guardPaymentProvider, type WebhookDelivery } from "../../services/payments/PaymentProvider.ts";
import { enforcePaymentPolicy } from "../../services/payments/providerRegistry.ts";
import { STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV, createStripeConnectProvider, type StripeRequest, type StripeResponse } from "../../services/payments/StripeConnectProvider.ts";
import { createFakeTaxProvider } from "../../services/payments/TaxProvider.ts";
import { UNRESOLVED, pause, type Finding } from "../helpers/disputeFixture.ts";
import { createStripeSimulator, type StripeSimulator } from "../helpers/stripeSimulator.ts";
import { HAVE_DB, currentDatabaseUrl } from "./localDb.ts";
import { paidChangeWorld, type World } from "./paidChangeWorld.ts";
import { lit, makeBridge, type BridgeEngine } from "./postgrestSqlBridge.ts";

type Json = Record<string, any>;
const ENV = { STRIPE_SECRET_KEY: "sk_test_local_only", STRIPE_WEBHOOK_SECRET: "whsec_platform_stub", STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_connect_stub",
  [STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV]: "express_platform_liable" } as unknown as NodeJS.ProcessEnv;
const DAY = 86_400_000, WHY = "Bank returned it, case 4393";

const net = (clearing: number, payable: number, revenue: number, tax: number) => ({ processor_clearing: clearing, user_payable: payable, platform_revenue: revenue, tax_withheld: tax });
/** The journal of one charge, by hand: as paid, with 11.00 refunded, and with that money back but the 2.00 of the fee not. */
const PAID = net(-4400, 3600, 400, 400), REFUNDED = net(-3300, 2700, 300, 300), CAME_BACK = net(-4400, 3800, 200, 400);

describe("a Buddy refund that fails, and reports that get lost", { skip: !HAVE_DB }, () => {
  let w: World, sim: StripeSimulator, ms = 0, slow = 0, days = 2, fin: string, fin2: string, exAdmin: string;
  let transport: (r: StripeRequest) => Promise<StripeResponse>;
  const signedIn: Record<string, string> = {};
  /** Payments that a case has already failed for. They stay wrong, and the cases after it are not to blame. */
  const blamed = new Set<string>();

  /** An API worker with a store client, connections, a provider adapter and routes of its own. A `late` one's clock is `slow` ms off. */
  async function startWorker(late = false) {
    const pool = new pg.Pool({ connectionString: currentDatabaseUrl(), max: 8 });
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
    const bridge = makeBridge(engine, { url: "https://failed-refunds.invalid", tokens: () => signedIn }), tax = createFakeTaxProvider();
    const deps = {
      provider: enforcePaymentPolicy(guardPaymentProvider(createStripeConnectProvider({ env: ENV, nowMs: () => ms + (late ? slow : 0), transport: (r) => transport(r) }), () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax }),
      tax, store: supabaseBookingPaymentStore(bridge.client), ledger: paymentLedgerAdapter(bridge.client), paymentsOperational: () => ({ operational: true, reason: "ok" }),
      bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified", newId: randomUUID, now: () => new Date(ms + (late ? slow : 0)),
    } as unknown as PaymentSliceDeps;
    const finance = supabaseRefundFinance(bridge.client), app = express();
    app.use(express.json());
    app.use("/api", createRentABuddyPaymentsRouter(() => deps, () => finance));
    const server = await new Promise<Server>((up) => { const s = app.listen(0, "127.0.0.1", () => up(s)); });
    return { deps, finance, bridge, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin/rent-a-buddy/refunds`, stop: async () => { server.close(); await pool.end(); } };
  }
  type Worker = Awaited<ReturnType<typeof startWorker>>;
  let one: Worker, two: Worker;

  async function person(handle: string, role = "user", operator = false) {
    const id = randomUUID(), tag = `${handle}_${id.slice(0, 8)}`;
    await w.db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [id, `${tag}@local.test`]);
    await w.db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,$2,$3,$4)", [id, tag, handle, role]);
    if (operator) await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [id]);
    return signedIn[id] = id;
  }

  before(async () => {
    w = await paidChangeWorld();
    await w.db.query("INSERT INTO public.feature_flags(flag,enabled) VALUES('rent_buddy_enabled',true),('payment_ledger_reads_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
    sim = createStripeSimulator({ env: ENV, nowMs: () => ms });
    one = await startWorker();
    two = await startWorker(true);
    _setTestServiceClient(one.bridge.client);
    fin = await person("fin_one", "admin", true);
    fin2 = await person("fin_two", "admin", true);
    exAdmin = await person("fin_not_admin", "user", true);
    for (const id of [w.id.admin, w.id.ana]) signedIn[id] = id;
  });
  after(async () => { _setTestServiceClient(null as never); await one?.stop(); await two?.stop(); await w?.close(); });
  beforeEach(() => { ms = Math.floor(Date.now() / 1000) * 1000 + 700; slow = 0; transport = sim.transport; });
  afterEach(async () => {
    await w.db.query("ROLLBACK"); // a case that failed may have left a row held, or reports unheard
    sim.control.deliveries();
    sim.control.changeReads("/v1/application_fees/", null);
    assert.deepEqual(sim.violations, [], "every Stripe request was well formed");
    for (const { bridge } of [one, two]) assert.deepEqual(bridge.unmodelled.splice(0), []);
    assert.deepEqual(await w.all("SELECT currency FROM public.payment_ledger_entries GROUP BY 1 HAVING sum(amount_minor)<>0"), [], "the journal adds up");
    assert.deepEqual(await w.all(`SELECT b.account_id FROM public.payment_account_balances b LEFT JOIN (SELECT account_id, sum(amount_minor) AS minor FROM public.payment_ledger_entries GROUP BY 1) e USING (account_id)
      WHERE b.balance_minor IS DISTINCT FROM coalesce(e.minor,0)`), [], "every balance is its entries");
    const wrong = (await w.all<Json>("SELECT * FROM public.rab_loss_findings() WHERE finding='journal_differs_from_payment'")).filter((f) => !blamed.has(f["record"]));
    for (const f of wrong) blamed.add(f["record"]);
    assert.deepEqual(wrong, [], "every payment agrees with the journal");
  });

  // ── the world ──────────────────────────────────────────────────────────────

  const tell = (d: WebhookDelivery, by = one) => processPaymentWebhook(by.deps, sim.control.sign(d.rawBody, d.endpoint));
  /** Everything Stripe has to say, heard in order. */
  async function hear(events = sim.control.deliveries()) {
    for (const d of events) assert.equal((await tell(d)).httpStatus, 200, d.rawBody);
    return events;
  }
  async function buddy(name: string) {
    const user = await person(name);
    const profile = await w.one<string>("INSERT INTO public.rent_buddy_profiles(user_id,city,status,buddy_level) VALUES($1,'Lisbon','active','standard') RETURNING id", [user]);
    const onboarded = await startRecipientOnboarding(one.deps, { userId: user, country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
    assert.equal(onboarded.httpStatus, 200, JSON.stringify(onboarded));
    const recipient = String(onboarded.body["recipientRef"]);
    sim.control.verifyAccount(recipient);
    await hear();
    return { profile, recipient, party: await w.one<string>("SELECT id FROM public.payment_parties WHERE profile_id=$1", [user]) };
  }
  /** A booking Ana paid for, completed and past its dispute window. Stripe's reports of the payment are still to be heard. */
  async function unheard(b: Awaited<ReturnType<typeof buddy>>) {
    const id = await w.one<string>(`INSERT INTO public.rent_buddy_bookings(buddy_id,traveler_id,trip_id,city,country_code,category,booking_date,start_time,duration_h,total_usd,deposit_usd,status,payment_mode)
      VALUES($1,$2,$3,'Lisbon','US','synthetic-service',(now()+make_interval(days=>$4))::date,'10:00',2,40,40,'confirmed','full_in_app') RETURNING id`, [b.profile, w.id.ana, w.trip, days++]);
    const as = { bookingId: id, actorUserId: w.id.ana }, checkout = await startBookingCheckout(one.deps, { ...as, expectedTotalMinor: 4400 });
    assert.equal(checkout.httpStatus, 201, JSON.stringify(checkout));
    await confirmBookingPayment(one.deps, { ...as, paymentMethodRef: "pm_card_visa", returnUrl: null, requestKey: "pay" } as never);
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='completed', completed_at=now(), dispute_window_expires_at=now() WHERE id=$1", [id]);
    const [p] = await w.all<Json>("SELECT id, intent_ref FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [id]);
    return { ...b, booking: id, payment: p!["id"] as string, intent: p!["intent_ref"] as string };
  }
  async function paid(name: string, b?: Awaited<ReturnType<typeof buddy>>) {
    const x = await unheard(b ?? await buddy(name));
    await hear();
    return x;
  }
  type Paid = Awaited<ReturnType<typeof unheard>>;
  /** Support's own request. Sent again with the same key it is the same decision. */
  const back = (b: Paid, amountMinor = 1100, requestKey = "refund") =>
    requestBookingRefund(one.deps, { bookingId: b.booking, actorUserId: w.id.admin, actorIsAdmin: true, trigger: "support_decision", amountMinor, requestKey });
  /** Everything that is left goes back, for a reason that names no amount. */
  const cancelled = (b: Paid) => requestBookingRefund(one.deps, { bookingId: b.booking, actorUserId: w.id.admin, actorIsAdmin: true, trigger: "provider_cancelled" });
  /** The bank turns a refund of this charge down, the newest unless `which` says another, three days after Stripe took it. */
  async function turnDown(b: Paid, opts: { lowersCharge?: boolean } = {}, ended: "failed" | "canceled" = "failed", which = -1) {
    ms += 3 * DAY;
    sim.control.settleRefund((await refunds(b)).at(which)!["refund_ref"], ended, opts);
  }
  /** A refund that succeeded and then failed. `between` runs while it stands as made. */
  async function failed(name: string, o: { amount?: number; lowersCharge?: boolean; ended?: "failed" | "canceled"; between?: (b: Paid) => Promise<unknown>; b?: Paid } = {}) {
    const b = o.b ?? await paid(name);
    assert.equal((await back(b, o.amount)).httpStatus, 202);
    await hear();
    await o.between?.(b);
    await turnDown(b, { lowersCharge: o.lowersCharge }, o.ended);
    await hear();
    return { ...b, refund: (await refunds(b)).at(-1)!["id"] as string };
  }
  async function post(as: string | null, refund: string, what: "repeat" | "give-up", body: Json = {}, by = one) {
    const r = await fetch(`${by.url}/${refund}/${what}`, { method: "POST", headers: { "content-type": "application/json", ...(as ? { authorization: `Bearer ${as}` } : {}) }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as Json };
  }
  const repeat = (refund: string, by = one) => post(w.id.admin, refund, "repeat", {}, by);
  /** Finance gives it up. Unless a case says otherwise, the traveller was paid all that was owed by bank transfer. */
  const giveUp = (refund: string, amountMinor: number, paidOutsideMinor = amountMinor, as = fin, afterDecisionId?: string) => post(as, refund, "give-up", { amountMinor, paidOutsideMinor, reason: WHY, ...(afterDecisionId && { afterDecisionId }) });
  /** Once more, for one that was given up before and is owed again: it names the decision on record. */
  const giveUpAgain = async (refund: string, amountMinor: number, paidOutsideMinor = amountMinor) =>
    giveUp(refund, amountMinor, paidOutsideMinor, fin, await w.one<string>("SELECT not_repeated_by FROM public.rent_buddy_payment_refunds WHERE id=$1", [refund]));

  /** Stripe decides a dispute of this charge against the Buddy. Its closing report is returned, unheard. */
  async function lost(b: Paid, amountMinor = 4400) {
    const dispute = sim.control.openDispute(b.intent, { amountMinor }), [opening] = await hear();
    ms += DAY;
    sim.control.changeDispute(dispute, { status: "lost" });
    const e = JSON.parse(opening!.rawBody) as Json;
    Object.assign(e, { id: `evt_${randomUUID()}`, type: "charge.dispute.closed", created: Math.floor(ms / 1000) });
    e["data"].object.status = "lost";
    return sim.control.sign(JSON.stringify(e), "connect");
  }

  // ── what Stripe answers, and when ──────────────────────────────────────────

  const typeOf = (d: WebhookDelivery) => (JSON.parse(d.rawBody) as Json)["type"] as string;
  const only = (type: string, events: WebhookDelivery[]) => events.find((d) => typeOf(d) === type) ?? assert.fail(`no ${type} among ${events.map(typeOf)}`);
  /** The `nth` read of `path` from now on is answered with `answer`, or with nothing. Every other request goes through. */
  function breakRead(path: string, nth: number, answer: StripeResponse | null, last = nth) {
    let seen = 0;
    transport = async (r) => {
      if (r.method !== "GET" || !r.path.startsWith(path) || ++seen < nth || seen > last) return sim.transport(r);
      if (!answer) throw new Error("socket hang up (stub)");
      return answer;
    };
  }
  /** No answer to a POST comes back, whether Stripe `had` the request or not. */
  function loseReplies(had: boolean) {
    transport = async (r) => {
      if (r.method !== "POST") return sim.transport(r);
      if (had) await sim.transport(r);
      throw new Error("socket hang up (stub)");
    };
  }
  /** Holds every POST to `path`, before Stripe has it or `after`, until the case lets them go. `met` is when `n` of them are held, and fails once one of the callers is done without. */
  function hold(path: RegExp, n: number, when: "before" | "after" = "before") {
    let go!: () => void, all!: () => void, held = 0;
    const released = new Promise<void>((r) => { go = r; }), arrived = new Promise<void>((r) => { all = r; });
    transport = async (r) => {
      if (r.method !== "POST" || !path.test(r.path)) return sim.transport(r);
      const answer = when === "after" ? await sim.transport(r) : null;
      if (++held === n) all();
      await released;
      return answer ?? sim.transport(r);
    };
    return { go, met: (...work: Array<Promise<unknown>>) => Promise.race([arrived, ...work.map((x) => x.then((r) => assert.fail(`${n} requests to ${path} were expected at once, and one caller ended: ${JSON.stringify(r)}`)))]) };
  }

  // ── what is on record ──────────────────────────────────────────────────────

  const refunds = (b: Pick<Paid, "payment">) => w.all<Json>("SELECT id, state, refund_ref, amount_minor::int AS amount, idempotency_key AS key FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1 ORDER BY created_at, id", [b.payment]);
  const states = async (b: Paid) => (await refunds(b)).map((r) => r["state"]);
  const charge = async (b: Paid) => (await w.all<Json>("SELECT state, amount_refunded_minor::int AS refunded, platform_fee_refunded_minor::int AS fee_back FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]))[0]!;
  /** The journal of one booking: the kind of every transaction, and what each account holds. */
  async function books(b: Paid) {
    const rows = await w.all<Json>(`SELECT t.id, t.kind, a.account_type AS account, e.amount_minor::int AS minor FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id
      JOIN public.payment_accounts a ON a.id=e.account_id WHERE t.scope='rab_payments' AND t.cause_id=$1 ORDER BY t.created_at, t.id`, [b.booking]);
    const held: Json = {}, kinds = new Map<string, string>();
    for (const r of rows) { held[r["account"]] = (held[r["account"]] ?? 0) + r["minor"]; kinds.set(r["id"], r["kind"]); }
    return { kinds: [...kinds.values()].sort(), net: held };
  }
  /** What the journal owes this Buddy, from every charge and payout. */
  const payable = async (b: Pick<Paid, "party">) => Number(await w.one("SELECT b.balance_minor FROM public.payment_accounts a JOIN public.payment_account_balances b ON b.account_id=a.id WHERE a.owner_id=$1 AND a.account_type='user_payable' AND a.currency='USD'", [b.party]));
  const decisions = (b: Pick<Paid, "payment">) => w.all<Json>("SELECT *, amount_minor::int AS amount FROM public.rab_finance_decisions WHERE payment_id=$1 ORDER BY recorded_at", [b.payment]);
  /** What the owner's report says about one refund. */
  const reported = async (refund: string) => (await w.all<Finding>(UNRESOLVED)).filter((f) => f.area === "refund" && f.record === refund).map((f) => [f.finding, Number(f.minor)]);
  const postsTo = (path: RegExp, b: Paid) => sim.requests.filter((r) => r.method === "POST" && path.test(r.path) && (r.headers["Stripe-Account"] ?? b.recipient) === b.recipient);
  /** The refunds Stripe was asked to make for this Buddy. */
  const asked = (b: Paid) => postsTo(/^\/v1\/refunds$/, b);

  /** What Stripe itself says went back on this charge, and of Portava's fee with it. */
  async function atStripe(b: Paid) {
    const get = async (path: string, account: Record<string, string> = {}) => (await sim.transport({ method: "GET", path, query: [["expand[]", "latest_charge"]], form: [], headers: { Authorization: "Bearer sk_test_x", ...account } })).body as Json;
    const ch = (await get(`/v1/payment_intents/${b.intent}`, { "Stripe-Account": b.recipient }))["latest_charge"] as Json;
    return [ch["amount_refunded"], (await get(`/v1/application_fees/${ch["application_fee"]}`))["amount_refunded"]];
  }

  // ── payouts ────────────────────────────────────────────────────────────────

  /** Plan a month, `n` months from now, for everybody. Why this charge is left out of it, or the Buddy's planned payout. */
  async function plan(b: Paid, n = 0): Promise<{ held: string | null; amount: number | null; send: () => Promise<string> }> {
    const d = new Date(), month = (x: number) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + x, 15)), then = { ...one.deps, now: () => month(n + 1) };
    const r = await planMonthlyPayouts(then, { minimumByCurrency: { USD: 100 } }, month(n).toISOString().slice(0, 7));
    assert.equal(r.httpStatus, 200, JSON.stringify(r));
    const held = (r.body["ineligible"] as Json[]).find((x) => x["paymentId"] === b.payment)?.["reason"] ?? null;
    const [p] = await w.all<Json>("SELECT id, amount_minor::int AS amount FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND state='planned'", [b.recipient]);
    return { held, amount: p?.["amount"] ?? null, send: async () => ((await executePlannedPayouts(then, [p!["id"]])).body["results"] as Json[])[0]!["result"] };
  }
  const paidOut = (b: Paid) => postsTo(/^\/v1\/payouts$/, b).map((r) => Number(r.formMap["amount"]));
  /** Where Finance confirms bank transfers (the draft rabDuplicateDecisionsProposal), the Buddy's money waits for that (owner, 2026-12-22). */
  const transfersWait = () => w.one<boolean>("SELECT to_regprocedure('public.rab_transfer_waits(uuid)') IS NOT NULL");
  /** The month's payout is sent, and reaches the Buddy's bank unless it is still `onItsWay`. The journal has it only then. */
  async function payOut(b: Paid, amount: number, n = 0, onItsWay = false) {
    const month = await plan(b, n);
    assert.deepEqual([month.amount, await month.send()], [amount, "requested"]);
    if (!onItsWay) sim.control.payPayout(await w.one<string>("SELECT payout_ref FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND state='requested'", [b.recipient]));
    await hear();
  }

  // ── 1. a refund that fails at the bank ─────────────────────────────────────

  for (const ended of ["failed", "canceled"] as const) it(`turned down by the bank (${ended}): the money is back on the charge and in the books, still owed, and out of payouts`, async () => {
    const b = await failed("turned_down", { ended, between: async (x) => {
      assert.deepEqual([await charge(x), await books(x)], [{ state: "partially_refunded", refunded: 1100, fee_back: 200 }, { kinds: ["capture", "refund"], net: REFUNDED }], "premise: it was made");
    } });
    assert.deepEqual([await states(b), await charge(b), await books(b)], [[ended], { state: "succeeded", refunded: 0, fee_back: 200 }, { kinds: ["capture", "refund", "refund"], net: CAME_BACK }]);
    assert.equal(await w.one("SELECT payment_status FROM public.rent_buddy_bookings WHERE id=$1", [b.booking]), "captured");
    assert.deepEqual(await reported(b.refund), [["refund_failed_not_repeated", 1100]]);
    const month = await plan(b);
    assert.deepEqual([month.held, month.amount], ["refund_failed", null]);
  });

  it("turned down, and Stripe's total still counts it: the totals and the books stay as Stripe has them, and the report names it", async () => {
    const b = await failed("still_counted", { lowersCharge: false });
    assert.deepEqual([await states(b), await charge(b), await books(b)], [["failed"], { state: "partially_refunded", refunded: 1100, fee_back: 200 }, { kinds: ["capture", "refund"], net: REFUNDED }]);
    assert.deepEqual(await reported(b.refund), [["refund_failed_still_counted", 1100]]);
  });

  for (const planned of [false, true]) it(`turned down, and Stripe's total still counts it: ${planned ? "a payout planned before is not sent" : "the charge stays out of payouts"}`, async () => {
    const b = await failed("still_counted_held", { lowersCharge: false, between: async (x) => { if (planned) await plan(x); } }), month = await plan(b);
    if (month.amount !== null) await month.send();
    assert.deepEqual([paidOut(b), planned || month.held !== null], [[], true]);
  });

  it("a refund somebody made by hand is turned down too: the totals and the books are what Stripe's charge says", async () => {
    const b = await paid("by_hand_fails"), ref = sim.control.refundByHand(b.intent, 1100);
    await hear();
    ms += 3 * DAY;
    sim.control.settleRefund(ref, "failed");
    await hear();
    assert.deepEqual([await atStripe(b), await charge(b), (await books(b)).net], [[0, 0], { state: "succeeded", refunded: 0, fee_back: 0 }, PAID]);
  });

  it("turned down in the same second as it was made: it ends failed, as Stripe has it", async () => {
    const b = await paid("same_second");
    assert.equal((await back(b)).httpStatus, 202);
    await hear();
    sim.control.settleRefund((await refunds(b))[0]!["refund_ref"], "failed");
    await hear();
    assert.deepEqual([await states(b), await charge(b), (await books(b)).net], [["failed"], { state: "succeeded", refunded: 0, fee_back: 200 }, CAME_BACK]);
  });

  it("a payout planned while the refund stood as made is not sent, and the Buddy's other charge is paid without it", async () => {
    const other = await paid("planned"), b = await failed("planned", { b: await paid("planned", other), between: async (x) => {
      assert.equal((await plan(x)).amount, 2700 + 3600, "premise: both charges are in it");
    } });
    const month = await plan(b);
    assert.deepEqual([await month.send(), paidOut(b)], ["refund_failed", []]);
    const next = await plan(b);
    assert.deepEqual([next.held, next.amount, await next.send(), paidOut(b)], ["refund_failed", 3600, "requested", [3600]]);
  });

  // ── 2. asked again ─────────────────────────────────────────────────────────

  it("pressed by two workers at the same moment, and again later: one new refund, under a request of its own", async () => {
    const b = await failed("pressed_twice");
    const lock = await pause(w.db, "rent_buddy_payment_refunds"), gate = hold(/^\/v1\/refunds$/, 1), pressed = [repeat(b.refund, one), repeat(b.refund, two)];
    await lock.waiting(2); // both are about to record the new request
    await lock.resume();
    await gate.met(Promise.all(pressed));
    assert.equal((await Promise.race(pressed)).body["error"], "refund_in_progress", "the one that came second, while the first waits for Stripe");
    gate.go();
    assert.deepEqual((await Promise.all(pressed)).map((r) => [r.status, r.body["error"] ?? r.body["state"]]).sort(), [[202, "succeeded"], [409, "refund_in_progress"]]);
    await hear();
    for (const by of [one, two]) assert.equal((await repeat(b.refund, by)).body["replayed"], true);
    assert.equal((await back(b)).body["replayed"], true, "support's own request is the same refund");
    const rows = await refunds(b), sent = asked(b);
    assert.deepEqual([rows.map((r) => [r["state"], r["amount"]]), sent.map((r) => r.formMap["amount"])], [[["failed", 1100], ["succeeded", 1100]], ["1100", "1100"]]);
    assert.deepEqual([sent.map((r) => r.headers["Idempotency-Key"]), new Set(rows.map((r) => r["key"])).size], [rows.map((r) => r["key"]), 2]);
    assert.deepEqual([await charge(b), (await books(b)).net, await reported(b.refund), (await plan(b)).amount], [{ state: "partially_refunded", refunded: 1100, fee_back: 200 }, REFUNDED, [], 2700]);
  });

  for (const stands of ["succeeded", "pending"] as const) it(`a refund that is ${stands} is not asked for again`, async () => {
    const b = await paid("not_failed");
    if (stands === "pending") sim.control.nextRefundIs("pending");
    assert.equal((await back(b)).body["state"], stands);
    const [{ id }] = await refunds(b) as [Json];
    for (const heard of [false, true]) {
      if (heard) await hear();
      const no = await repeat(id);
      assert.deepEqual([no.status, no.body["error"], no.body["state"], asked(b).length], [409, "refund_not_failed", stands, 1]);
    }
    assert.deepEqual(await states(b), [stands]);
  });

  it("part of it went back by hand since: asking again sends no more than is still owed", async () => {
    const b = await failed("part_by_hand");
    sim.control.refundByHand(b.intent, 400);
    await hear();
    assert.deepEqual(await reported(b.refund), [["refund_failed_not_repeated", 700]], "premise");
    await repeat(b.refund);
    const [gone] = await atStripe(b);
    assert.ok(gone <= 1100, `${gone} went back, and 1100 was decided`);
  });

  for (const reached of [true, false]) it(`asked again, and the answer is lost ${reached ? "after" : "before"} Stripe had the request: it stays blocked, and pressing on ends in one refund`, async () => {
    const b = await failed(`lost_${reached}`);
    loseReplies(reached);
    const first = await repeat(b.refund);
    transport = sim.transport;
    assert.deepEqual([first.status, first.body["unresolved"], (await plan(b)).held], [503, "refund_outcome_unknown", "refund_pending"]);
    assert.deepEqual([(await repeat(b.refund, two)).body["error"], asked(b).length], ["refund_in_progress", reached ? 2 : 1], "the first call may still be waiting");
    ms += 4 * 60_000;
    const second = await repeat(b.refund, two);
    assert.deepEqual([second.status, second.body["state"], asked(b).length], [202, "succeeded", 2]);
    await hear();
    assert.deepEqual([await states(b), await charge(b), (await books(b)).net], [["failed", "succeeded"], { state: "partially_refunded", refunded: 1100, fee_back: 200 }, REFUNDED]);
  });

  for (const onItsWay of [false, true]) {
    const left = onItsWay ? "is on its way" : "has left", unbooked = (amount: number) => (onItsWay ? amount : 0);
    it(`the payout ${left}: it is asked again from the money that came back`, async () => {
      const b = await failed("after_payout", { between: (x) => payOut(x, 2700, 0, onItsWay) });
      assert.deepEqual([await payable(b), await reported(b.refund), (await plan(b, 1)).amount], [1100 + unbooked(2700), [["refund_failed_not_repeated", 1100]], null], "the next month leaves it alone");
      assert.deepEqual([(await repeat(b.refund)).status, asked(b).length], [202, 2]);
      await hear();
      assert.deepEqual([await charge(b), (await books(b)).net, await payable(b), (await plan(b, 1)).amount], [{ state: "partially_refunded", refunded: 1100, fee_back: 200 }, REFUNDED, unbooked(2700), null]);
    });

    it(`the payout ${left} and a loss took part of the money that came back: Finance decides, and nothing is sent`, async () => {
      const other = await paid("part_taken"), b = await failed("part_taken", { b: await paid("part_taken", other), between: async (x) => {
        await payOut(x, 2700 + 3600, 0, onItsWay);
        // 5.00 of the other charge is lost. The Buddy bears 5.00 × 36/44 = 4.09 of it, and owes that.
        await hear([await lost(other, 500)]);
        assert.equal(await payable(x), unbooked(6300) - 409, "premise");
      } });
      assert.equal(await payable(b), unbooked(6300) + 1100 - 409);
      const answer = await repeat(b.refund);
      assert.deepEqual([answer.status, answer.body["error"], asked(b).length, await states(b), await reported(b.refund)], [409, "prior_payout_review", 1, ["failed"], [["refund_failed_not_repeated", 1100]]]);
    });
  }

  it("the payout has left and two refunds came back, of which a loss leaves enough for one: only one is asked again", async () => {
    const other = await paid("one_balance"), a = await paid("one_balance", other), b = await paid("one_balance", other);
    for (const x of [a, b]) assert.equal((await back(x)).httpStatus, 202);
    await hear();
    await payOut(a, 2 * 2700 + 3600);
    await hear([await lost(other, 1000)]); // the Buddy bears 10.00 × 36/44 = 8.18
    for (const x of [a, b]) { await turnDown(x); await hear(); }
    assert.equal(await payable(a), 2 * 1100 - 818, "premise");
    const answers = [];
    for (const x of [a, b]) answers.push((await repeat((await refunds(x))[0]!["id"])).status);
    const heard = [];
    for (const d of sim.control.deliveries()) heard.push((await tell(d)).httpStatus);
    assert.deepEqual([answers, asked(a).length, new Set(heard), await payable(a)], [[202, 409], 3, new Set([200]), 1100 - 818]);
  });

  it("the payout has left and Portava got its 2.00 back too: what came back is all there, so it is asked again", async () => {
    const b = await failed("after_payout_fee", { between: async (x) => { await payOut(x, 2700); feeCameBack(); } });
    assert.deepEqual([await payable(b), (await charge(b))["fee_back"]], [900, 0], "premise");
    const again = await repeat(b.refund);
    await hear();
    assert.deepEqual([again.status, asked(b).length, await atStripe(b), await payable(b)], [202, 2, [1100, 200], 0]);
  });

  it("the payout has left and Stripe's total still counts the refund: no money came back, so Finance decides, and nothing is sent", async () => {
    const b = await failed("not_back", { lowersCharge: false, between: async (x) => { await payOut(x, 2700); await paid("not_back", x); } });
    const answer = await repeat(b.refund);
    assert.deepEqual([await payable(b), answer.status, answer.body["error"], asked(b).length, await states(b)], [3600, 409, "prior_payout_review", 1, ["failed"]], "the 36.00 is of another charge, and not for this");
  });

  for (const first of ["repeat", "give-up"] as const) it(`asked again and given up at the same moment, the ${first} first: only that one happens`, async () => {
    const b = await failed(`both_${first}`), lock = await pause(w.db, "rent_buddy_booking_payments", b.payment);
    const press = { repeat: () => repeat(b.refund, two), "give-up": () => giveUp(b.refund, 1100) }, then = first === "repeat" ? "give-up" : "repeat";
    const a = press[first]();
    await lock.waiting(1);
    const c = press[then]();
    await lock.waiting(2);
    await lock.resume();
    const [won, late] = [await a, await c];
    assert.deepEqual([won.status, late.status >= 400, asked(b).length, await states(b), (await decisions(b)).length],
      first === "repeat" ? [202, true, 2, ["failed", "succeeded"], 0] : [200, true, 1, ["failed"], 1], JSON.stringify([won, late]));
    if (first === "repeat") assert.equal(late.body["error"], "asked_again_since");
    assert.equal((await press[then]()).body["error"], first === "repeat" ? "asked_again_since" : "refund_given_up");
  });

  // ── 3. Portava's part of the fee ───────────────────────────────────────────

  /** From now on Stripe says that the 2.00 a failed refund had taken went back to Portava. The simulator leaves it with the Buddy. */
  const feeCameBack = () => sim.control.changeReads("/v1/application_fees/", (a) => ({ ...a, body: { ...(a.body as Json), amount_refunded: (a.body as Json)["amount_refunded"] - 200 } }));

  const FEE: Array<[string, (name: string) => Promise<Paid & { refund: string }>, number[], string, number[]]> = [
    ["stayed with the Buddy: none of it is returned again", (n) => failed(n), [0, 200], "false", [1100, 200]],
    ["came back to Portava too: it is returned again", (n) => failed(n, { between: async () => feeCameBack() }), [0, 0], "true", [1100, 200]],
    ["never went, because Stripe turned the refund down at once: it is returned now", async (n) => {
      const b = await paid(n);
      sim.control.nextRefundIs("failed");
      assert.equal((await back(b)).body["error"], "refund_failed");
      await hear();
      return { ...b, refund: (await refunds(b))[0]!["id"] as string };
    }, [0, 0], "true", [1100, 200]],
    // 22.00 of 44.00 took 4.00 of the fee. With the 11.00 that stands, 33.00 goes back in all, and 6.00 of the fee.
    ["stayed with the Buddy, beside another refund that stands: the two together return no more than is due", async (n) => {
      const b = await paid(n);
      assert.equal((await back(b, 1100, "first")).httpStatus, 202);
      await hear();
      ms += DAY;
      return failed(n, { b, amount: 2200 });
    }, [1100, 600], "false", [3300, 600]],
  ];
  for (const [what, make, before_, returnsFee, after_] of FEE) for (const way of ["the repeat command", "support's own request"]) it(`asked again by ${way}. The fee of the failed refund ${what}`, async () => {
    const b = await make("fee");
    assert.deepEqual([await atStripe(b), (await charge(b))["fee_back"]], [before_, before_[1]], "premise");
    const status = way === "the repeat command" ? (await repeat(b.refund)).status : (await back(b, before_[0] ? 2200 : 1100)).httpStatus;
    await hear();
    assert.deepEqual([status, asked(b).at(-1)!.formMap["refund_application_fee"], await atStripe(b)], [202, returnsFee, after_]);
    const now = await charge(b);
    assert.deepEqual([[now["refunded"], now["fee_back"]], (await books(b)).net], [after_, after_[0] === 1100 ? REFUNDED : net(-1100, 900, 100, 100)]);
  });

  for (const given of [false, true]) it(`a new decision of the same amount, after the refund that failed ${given ? "was given up" : "and was not repeated"}: no second 2.00 of the fee`, async () => {
    const b = await failed("new_decision");
    if (given) assert.equal((await giveUp(b.refund, 1100)).status, 200);
    assert.equal((await back(b, 1100, "another")).httpStatus, 202);
    await hear();
    assert.deepEqual([await atStripe(b), (await books(b)).net], [[1100, 200], REFUNDED]);
  });

  it("asked again while Stripe's total still counts the failed one: one more is sent, and no second 2.00 of the fee", async () => {
    const b = await failed("counted_fee", { lowersCharge: false });
    assert.deepEqual([(await repeat(b.refund)).status, asked(b).length, (await atStripe(b))[0]], [202, 2, 2200], "premise");
    assert.equal((await atStripe(b))[1], 200);
  });

  it("asked again while Stripe's total still counts the failed one: the report still names the 11.00 nobody got", async () => {
    const b = await failed("counted_report", { lowersCharge: false });
    assert.equal((await repeat(b.refund)).status, 202);
    await hear();
    assert.deepEqual([(await charge(b))["refunded"], await reported(b.refund)], [2200, [["refund_failed_still_counted", 1100]]]);
  });

  // ── 4. given up ────────────────────────────────────────────────────────────

  const GIVE_UP: Array<[string, boolean, number, number, number]> = [
    ["the whole 11.00", true, 0, 1100, 3800], // the Buddy's 36.00, and the 2.00 of the fee that Portava did not get back
    ["7.00, the rest having gone back by hand,", true, 400, 700, 3400],
    ["nothing, as Stripe's total still counts it,", false, 0, 0, 2700],
  ];
  for (const [what, lowersCharge, byHand, owed, payout] of GIVE_UP) it(`given up while ${what} is owed: recorded once, as it stood, and the charge is paid out`, async () => {
    const b = await failed("given_up", { lowersCharge });
    if (byHand) { sim.control.refundByHand(b.intent, byHand); await hear(); }
    for (const wrong of [0, 1, 700, 1100, 4400].filter((n) => n !== owed)) {
      const no = await giveUp(b.refund, wrong);
      assert.deepEqual([no.status, no.body["error"], no.body["owedMinor"]], [409, "amount_differs", owed]);
    }
    assert.deepEqual(await decisions(b), []);
    const from = await w.one<Date>("SELECT clock_timestamp()"), [stood] = await w.all<Json>("SELECT refund_ref, updated_at FROM public.rent_buddy_payment_refunds WHERE id=$1", [b.refund]);
    const first = await giveUp(b.refund, owed), again = await giveUp(b.refund, owed, owed, fin2);
    const [d, ...more] = await decisions(b);
    const said = { refundId: b.refund, decisionId: d!["id"], state: "failed", currency: "USD", releasedMinor: owed, paidOutsideMinor: owed };
    assert.deepEqual([first.status, first.body, again.status, again.body], [200, { ...said, replayed: false }, 200, { ...said, replayed: true }]);
    assert.deepEqual([more, d!["kind"], d!["refund_id"], d!["operator_id"], d!["reason"], d!["currency"], d!["amount"]], [[], "refund_not_repeated", b.refund, fin, WHY, "USD", 0]);
    assert.ok(d!["recorded_at"] >= from && d!["recorded_at"] <= await w.one<Date>("SELECT clock_timestamp()"), "in the database's own time, which is not the API server's here");
    assert.deepEqual(d!["evidence"], { owedMinor: owed, paidOutsideMinor: owed, coveredByHandMinor: 1100 - owed, refundRef: stood!["refund_ref"], provider: "stripe" });
    const { updatedAt, ...previous } = d!["previous"];
    assert.deepEqual([previous, Date.parse(updatedAt)], [{ state: "failed", amountMinor: 1100, capturedMinor: 4400, refundedMinor: lowersCharge ? byHand : 1100 }, stood!["updated_at"].getTime()]);
    // Nothing is sent for it any more, and nothing is left to report.
    assert.deepEqual([(await repeat(b.refund)).body["error"], (await back(b)).body["error"], asked(b).length, await reported(b.refund)], ["refund_given_up", "refund_given_up", 1, []]);
    if (owed && (await transfersWait())) { // this server plans it as before, and the database does not let it leave
      const month = await plan(b);
      return assert.deepEqual([month.amount, await month.send(), paidOut(b), await payable(b)], [payout, "transfer_not_confirmed", [], payout]);
    }
    await payOut(b, payout);
    assert.deepEqual([paidOut(b), await payable(b)], [[payout], 0]);
  });

  it("given up after the payout had left: the next month pays out what came back", async () => {
    const b = await failed("given_up_late", { between: (x) => payOut(x, 2700) });
    assert.equal((await giveUp(b.refund, 1100)).status, 200);
    if (await transfersWait()) return assert.deepEqual([(await plan(b, 1)).amount, paidOut(b), await payable(b)], [null, [2700], 1100]);
    await payOut(b, 1100, 1);
    assert.deepEqual([paidOut(b), await payable(b)], [[2700, 1100], 0]);
  });

  it("two operators give it up at the same moment: one decision, and both are told of it", async () => {
    const b = await failed("two_operators"), lock = await pause(w.db, "rent_buddy_booking_payments", b.payment);
    const both = Promise.all([giveUp(b.refund, 1100, 1100, fin), giveUp(b.refund, 1100, 1100, fin2)]);
    await lock.waiting(2);
    await lock.resume();
    const answers = await both, made = await decisions(b);
    assert.deepEqual([made.length, answers.map((r) => [r.status, r.body["decisionId"], r.body["replayed"]]).sort()], [1, [[200, made[0]!["id"], false], [200, made[0]!["id"], true]]]);
    assert.equal(made[0]!["operator_id"], answers[0]!.body["replayed"] ? fin2 : fin, "in the name of the one who made it");
  });

  it("only the last attempt of a refund that failed can be given up", async () => {
    const made = await paid("not_failed");
    await back(made);
    assert.equal((await giveUp((await refunds(made))[0]!["id"], 1100)).body["error"], "refund_not_failed");
    const b = await failed("failed_twice");
    assert.equal((await repeat(b.refund)).status, 202);
    await hear();
    assert.equal((await giveUp(b.refund, 0)).body["error"], "asked_again_since");
    await turnDown(b);
    await hear();
    const last = (await refunds(b)).at(-1)!["id"];
    assert.deepEqual([await reported(b.refund), await reported(last)], [[], [["refund_failed_not_repeated", 1100]]]);
    assert.deepEqual([(await giveUp(b.refund, 1100)).body["error"], (await giveUp(last, 1100)).status, (await decisions(b)).map((d) => d["refund_id"])], ["asked_again_since", 200, [last]]);
  });

  it("a decision is never changed or removed, and nobody gives a refund up without one", async () => {
    const b = await failed("append_only"), other = await failed("append_only_other");
    assert.equal((await giveUp(b.refund, 1100)).status, 200);
    const [kept] = await decisions(b), table = "public.rab_finance_decisions", refund = (id: string) => `public.rent_buddy_payment_refunds SET not_repeated_by=${id}`;
    const as = async (role: string | null, sql: string) => {
      const c = await w.session();
      try { await c.query("BEGIN"); if (role) await c.query(`SET LOCAL ROLE ${role}`); await c.query(sql); return "allowed"; } catch (e) { return (e as Json)["code"]; } finally { await c.end(); }
    };
    const writes = [`UPDATE ${table} SET reason='changed it'`, `DELETE FROM ${table}`, `TRUNCATE ${table} CASCADE`];
    for (const role of ["service_role", "authenticated", "anon"]) for (const sql of [...writes, `INSERT INTO ${table} SELECT * FROM ${table}`]) assert.equal(await as(role, sql), "42501", `${role}: ${sql}`);
    for (const sql of writes) assert.equal(await as(null, sql), "RB409", sql);
    for (const sql of [`UPDATE ${refund("NULL")} WHERE id='${b.refund}'`, `UPDATE ${refund(lit(kept!["id"]))} WHERE id='${other.refund}'`,
      ...[b, other].flatMap((x) => ["given_up_minor=400", "paid_outside_minor=0", "given_up_by_hand_minor=1100"].map((set) => `UPDATE public.rent_buddy_payment_refunds SET ${set} WHERE id='${x.refund}'`))]) assert.equal(await as("service_role", sql), "RB409", sql);
    assert.deepEqual([await decisions(b), await w.one("SELECT public.rab_close_failed_refund($1,$2,1100,1100,$3)", [w.id.admin, other.refund, WHY]), await decisions(other)], [[kept], { refused: "not_a_finance_operator" }, []]);
    // A decision on record stands for exactly the amounts it names, and only for the decision it follows.
    const decision = (refund: string, after: string | null) => `WITH d AS (INSERT INTO ${table}(kind,payment_id,refund_id,currency,amount_minor,operator_id,reason,evidence,previous)
      SELECT 'refund_not_repeated',booking_payment_id,id,currency,0,'${fin}','${WHY}','{"owedMinor":1100,"paidOutsideMinor":400,"coveredByHandMinor":300}',jsonb_build_object('decisionId',${after}) FROM public.rent_buddy_payment_refunds WHERE id='${refund}' RETURNING id) SELECT id FROM d`;
    const set = (decided: string, owed: number, outside: number, hand: number) => `not_repeated_by=${decided},given_up_minor=${owed},paid_outside_minor=${outside},given_up_by_hand_minor=${hand}`;
    const taken = async (x: { refund: string }, after: string | null, values: (id: string) => string) => {
      const c = await w.session();
      try { await c.query("BEGIN"); const id = lit((await c.query(decision(x.refund, after))).rows[0].id); await c.query(`UPDATE public.rent_buddy_payment_refunds SET ${values(id)} WHERE id='${x.refund}'`); return "allowed"; } catch (e) { return (e as Json)["code"]; } finally { await c.end(); }
    };
    const first = lit(kept!["id"]);
    for (const [x, after, values, answer] of [
      [other, "NULL", (id) => set(id, 1100, 400, 300), "allowed"], [other, "NULL", (id) => set(id, 400, 400, 300), "RB409"], [other, "NULL", (id) => set(id, 1100, 0, 300), "RB409"], [other, "NULL", (id) => set(id, 1100, 400, 0), "RB409"],
      [b, first, (id) => set(id, 2200, 1500, 300), "allowed"], [b, "NULL", (id) => set(id, 2200, 1500, 300), "RB409"], [b, first, (id) => set(id, 1100, 400, 300), "RB409"],
    ] as Array<[{ refund: string }, string, (id: string) => string, string]>) assert.equal(await taken(x, after, values), answer, `${after} ${values("d")}`);
  });

  // ── 5. a report that could not be followed up ──────────────────────────────

  const KEY_REFUSED = { status: 401, body: { error: { type: "invalid_request_error" } } }, NOT_FOUND = { status: 404, body: { error: { type: "invalid_request_error", code: "resource_missing" } } }, DOWN = { status: 500, body: null };
  const AS_PAID = { state: "succeeded", refunded: 0, fee_back: 0 }, AS_REFUNDED = { state: "partially_refunded", refunded: 1100, fee_back: 200 }, AS_FAILED = { state: "succeeded", refunded: 0, fee_back: 200 };
  const ONCE_PAID = [AS_PAID, { kinds: ["capture"], net: PAID }], ONCE_REFUNDED = [AS_REFUNDED, { kinds: ["capture", "refund"], net: REFUNDED }], ONCE_BACK = [AS_FAILED, { kinds: ["capture", "refund", "refund"], net: CAME_BACK }];
  // The report, the read that fails, and what is on record after that report alone: the refunds, the charge and its books.
  const LOST: Array<[string, string, string, number, StripeResponse | null, string[], unknown[]]> = [
    ["payment_intent.succeeded", "the fee is not found", "/v1/application_fees/", 1, NOT_FOUND, [], ONCE_PAID],
    ["payment_intent.succeeded", "the key is refused", "/v1/payment_intents/", 1, KEY_REFUSED, [], ONCE_PAID],
    ["charge.refunded", "the fee is not found", "/v1/application_fees/", 1, NOT_FOUND, ["succeeded"], ONCE_REFUNDED],
    ["charge.refunded", "the answer is unreadable", "/v1/payment_intents/", 1, { status: 200, body: { object: "payment_intent" } }, ["succeeded"], ONCE_REFUNDED],
    ["charge.refunded", "Stripe is down", "/v1/payment_intents/", 1, DOWN, ["succeeded"], ONCE_REFUNDED],
    ["application_fee.refunded", "the key is refused", "/v1/payment_intents/", 1, KEY_REFUSED, ["succeeded"], ONCE_REFUNDED],
    ["application_fee.refunded", "there is no answer about its charge", "/v1/charges/", 1, null, ["succeeded"], ONCE_REFUNDED],
    ["refund.created", "there is no answer", "/v1/payment_intents/", 1, null, ["succeeded"], ONCE_PAID], // the charge's own report brings the money
    ["refund.updated", "Stripe is down", "/v1/payment_intents/", 1, DOWN, ["succeeded"], ONCE_PAID],
    ["refund.failed", "there is no answer", "/v1/payment_intents/", 1, null, ["failed"], ONCE_BACK],
    ["refund.failed", "the key is refused", "/v1/payment_intents/", 1, KEY_REFUSED, ["failed"], ONCE_BACK],
    ["refund.failed", "Stripe is down when the charge is read for the books", "/v1/payment_intents/", 2, DOWN, ["failed"], ONCE_BACK],
  ];
  for (const [type, what, path, nth, answer, refunded, booked] of LOST) it(`${type}, and ${what}: Stripe is asked to send it again, and then it is booked, once`, async () => {
    const b = type === "payment_intent.succeeded" ? await unheard(await buddy("report")) : await paid("report");
    if (type === "refund.created") loseReplies(true); // so that this report is the first we hear of it
    if (type === "refund.updated") sim.control.nextRefundIs("pending");
    if (type !== "payment_intent.succeeded") await back(b);
    if (type === "refund.failed") { await hear(); await turnDown(b); }
    if (type === "refund.updated") { await hear(sim.control.deliveries().filter((d) => typeOf(d) === "refund.created")); ms += DAY; sim.control.settleRefund((await refunds(b))[0]!["refund_ref"], "succeeded"); }
    const events = sim.control.deliveries(), report = only(type, events), record = async () => [await states(b), await charge(b), await books(b)], was = await record();
    const processed = () => w.one<number>("SELECT count(*)::int FROM public.payment_webhook_events WHERE provider_event_id=$1 AND processed_at IS NOT NULL", [(JSON.parse(report.rawBody) as Json)["id"]]);
    breakRead(path, nth, answer);
    const first = await tell(report);
    assert.deepEqual([first.httpStatus, first.body["error"], await processed()], [503, "retry_later", 0]);
    assert.deepEqual((await record()).slice(1), was.slice(1), "no money is booked on a reading that failed");
    transport = sim.transport;
    assert.deepEqual([(await tell(report)).httpStatus, await processed(), await record()], [200, 1, [refunded, ...booked]]);
    assert.equal((await tell(report)).body["outcome"], "duplicate");
    for (const d of [...events, ...events]) assert.equal((await tell(d, two)).httpStatus, 200);
    assert.deepEqual(await record(), [refunded, ...(type === "refund.created" ? ONCE_REFUNDED : booked)], "the other reports, and all of them again, add nothing more");
  });

  // ── 6. the same refund, booked again ───────────────────────────────────────

  for (const [amount, made, after_, failure, cameBack] of [
    [4400, { state: "refunded", refunded: 4400, fee_back: 800 }, net(0, 0, 0, 0), { state: "succeeded", refunded: 0, fee_back: 800 }, net(-4400, 4400, -400, 400)],
    [5, { state: "partially_refunded", refunded: 5, fee_back: 0 }, net(-4395, 3595, 400, 400), AS_PAID, PAID], // 8.00 × 5/4400 is less than a cent
  ] as const) it(`a refund of ${amount} that failed twice and then succeeded leaves the books of one refund`, async () => {
    const plain = await paid("plain"), b = await paid("booked_again");
    assert.equal((await back(plain, amount)).httpStatus, 202);
    for (let attempt = 1; attempt <= 3; attempt++) {
      assert.equal((await back(b, amount)).httpStatus, 202);
      await hear();
      assert.deepEqual([await charge(b), (await books(b)).net], [made, after_], `attempt ${attempt} is in the books`);
      if (attempt === 3) break;
      await turnDown(b);
      await hear();
      assert.deepEqual([await charge(b), (await books(b)).net], [failure, cameBack], `attempt ${attempt} is out of them again`);
    }
    assert.deepEqual([await charge(b), (await books(b)).net], [await charge(plain), (await books(plain)).net]);
    assert.deepEqual([await states(b), asked(b).length, (await atStripe(b))[0]], [["failed", "failed", "succeeded"], 3, amount]);
  });

  // ── 7. at the same moment ──────────────────────────────────────────────────

  /** Two steps whose writes queue on one row, in this order. */
  async function queued<A, B>(table: string, id: string, first: () => Promise<A>, second: () => Promise<B>): Promise<[A, B]> {
    const lock = await pause(w.db, table, id), a = first();
    await lock.waiting(1);
    const c = second();
    await lock.waiting(2);
    await lock.resume();
    return [await a, await c];
  }

  for (const first of ["refund.created", "refund.failed"]) it(`two workers hear two answers about one refund at once, ${first} first: it ends failed, and is booked once`, async () => {
    const b = await paid("two_answers");
    loseReplies(true);
    assert.equal((await back(b)).body["unresolved"], "refund_outcome_unknown");
    transport = sim.transport;
    const events = sim.control.deliveries(), [{ id }] = await refunds(b) as [Json];
    ms += 3 * DAY;
    sim.control.settleRefund((JSON.parse(only("refund.created", events).rawBody) as Json)["data"].object.id, "failed");
    const told = [only("refund.created", events), only("refund.failed", sim.control.deliveries())];
    const [a, c] = first === "refund.created" ? told : [told[1], told[0]];
    const [won, late] = await queued("rent_buddy_payment_refunds", id, () => tell(a!, one), () => tell(c!, two));
    assert.deepEqual([won.httpStatus, late.httpStatus], [200, 503], "the second saw a row that had changed, and wrote nothing");
    await hear([c!, a!, ...events]);
    assert.deepEqual([await states(b), await charge(b), await books(b)], [["failed"], AS_FAILED, { kinds: ["capture", "refund"], net: CAME_BACK }]);
  });

  for (const [first, type] of [["the answer", "refund.created"], ["the report", "refund.created"], ["the report", "refund.failed"]] as const)
    it(`the call that asked for a refund and Stripe's own ${type} write its answer at once, ${first} first: one state, one posting`, async () => {
      const b = await paid("answer_and_report"), gate = hold(/^\/v1\/refunds$/, 1, "after"), asking = back(b);
      await gate.met(asking);
      const [{ id }] = await refunds(b) as [Json], events = sim.control.deliveries();
      if (type === "refund.failed") {
        ms += 3 * DAY;
        sim.control.settleRefund((JSON.parse(only("refund.created", events).rawBody) as Json)["data"].object.id, "failed");
        events.push(...sim.control.deliveries());
      }
      const answer = () => { gate.go(); return asking; }, report = () => tell(only(type, events), two);
      const [answered, reported_] = first === "the answer" ? await queued("rent_buddy_payment_refunds", id, answer, report) : (await queued("rent_buddy_payment_refunds", id, report, answer)).reverse() as [Awaited<ReturnType<typeof back>>, Awaited<ReturnType<typeof tell>>];
      assert.deepEqual([answered.httpStatus, answered.body["state"], reported_.httpStatus], type === "refund.failed" ? [422, "failed", 200] : [202, "succeeded", first === "the answer" ? 503 : 200]);
      await hear(events);
      assert.deepEqual([await states(b), asked(b).length, await charge(b), await books(b)],
        type === "refund.failed" ? [["failed"], 1, AS_FAILED, { kinds: ["capture", "refund"], net: CAME_BACK }] : [["succeeded"], 1, AS_REFUNDED, { kinds: ["capture", "refund"], net: REFUNDED }]);
    });

  for (const way of ["up", "down"]) it(`two workers see the totals of a charge go ${way} at once: the change is booked once`, async () => {
    const b = await paid("two_totals");
    assert.equal((await back(b)).httpStatus, 202);
    if (way === "down") { await hear(); await turnDown(b); }
    const report = only(way === "up" ? "charge.refunded" : "refund.failed", sim.control.deliveries());
    const heard = await queued("rent_buddy_booking_payments", b.payment, () => tell(report, one), () => tell(report, two));
    assert.deepEqual([heard.map((r) => r.httpStatus), await charge(b), await books(b)], [[200, 200], ...(way === "up" ? ONCE_REFUNDED : ONCE_BACK)]);
  });

  /** Two workers are about to return Portava's fee on one charge, and then both write what came of it. */
  async function feeReturnedByTwo<T>(b: Paid, start: (by: Worker) => Promise<T>) {
    const gate = hold(/^\/v1\/application_fees\//, 2), both = [start(one), start(two)];
    await gate.met(...both);
    const lock = await pause(w.db, "rent_buddy_booking_payments", b.payment);
    gate.go();
    await lock.waiting(2);
    await lock.resume();
    const answers = await Promise.all(both), events = sim.control.deliveries();
    assert.equal(events.filter((d) => typeOf(d) === "application_fee.refunded").length, 1, "Stripe returned it once");
    await hear(events);
    return answers;
  }

  it("two workers return Portava's fee for one lost dispute at once: Stripe returns it once, and it is booked once", async () => {
    const b = await paid("loss_fee"), closing = await lost(b, 1100); // a part, so that a second return would fit in the fee
    loseReplies(false);
    assert.equal((await tell(closing)).httpStatus, 503);
    // 11.00 left the Buddy's balance. 9.00 of it was theirs, and Portava owes them the 2.00.
    const BORNE = { kinds: ["capture", "chargeback", "fee"], net: net(-3300, 2700, 200, 400) };
    assert.deepEqual([await charge(b), await books(b)], [{ state: "reversed", refunded: 0, fee_back: 0 }, BORNE], "premise: booked, and the fee is not back yet");
    const answers = await feeReturnedByTwo(b, (by) => tell(closing, by));
    assert.deepEqual([answers.map((r) => r.httpStatus), await atStripe(b), await charge(b), await books(b)], [[200, 200], [0, 200], { state: "reversed", refunded: 0, fee_back: 200 }, BORNE]);
    assert.equal(await w.one("SELECT loss_adjustment_minor FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]), "0");
  });

  it("two operators name a refund made by hand at once: Portava's part of the fee goes back with it, once", async () => {
    ms -= 2 * DAY; // Finance may settle it only once Stripe has forgotten the request
    const b = await paid("hand_fee");
    loseReplies(false);
    assert.equal((await back(b)).body["unresolved"], "refund_outcome_unknown");
    const [{ id }] = await refunds(b) as [Json];
    ms += 2 * DAY;
    const reference = sim.control.refundByHand(b.intent, 1100), reason = "Refunded by hand, case 4392";
    const answers = await feeReturnedByTwo(b, (by) => reconcileRefund(by.deps, by.finance, { refundId: id, operatorUserId: by === one ? fin : fin2, reason, reference }));
    assert.deepEqual([answers.map((r) => [r.httpStatus, r.body["outcome"]]), await atStripe(b), await charge(b), (await books(b)).net], [[[200, "made"], [200, "made"]], [1100, 200], AS_REFUNDED, REFUNDED]);
    assert.equal(asked(b).length, 0);
  });

  // ── 8. who may ────────────────────────────────────────────────────────────

  it("through the routes: any administrator asks again, only a Finance operator who is an administrator gives up, and the body names nobody", async () => {
    const b = await failed("who"), body = { amountMinor: 1100, paidOutsideMinor: 1100, reason: WHY, operatorUserId: fin, operator: fin, p_operator: fin, userId: fin, role: "admin" }, before_ = sim.requests.length;
    for (const what of ["repeat", "give-up"] as const) assert.deepEqual([(await post(null, b.refund, what, body)).status, (await post(w.id.ana, b.refund, what, body)).status, (await post(exAdmin, b.refund, what, body)).status], [401, 403, 403], what);
    const admin = await post(w.id.admin, b.refund, "give-up", body);
    assert.deepEqual([admin.status, admin.body["error"]], [403, "not_a_finance_operator"]);
    await w.db.query("UPDATE public.rab_finance_operators SET revoked_at=now() WHERE user_id=$1", [fin2]);
    assert.equal((await post(fin2, b.refund, "give-up", body)).status, 403, "one whose permission was taken away");
    await w.db.query("UPDATE public.rab_finance_operators SET revoked_at=null WHERE user_id=$1", [fin2]);
    for (const over of [{ reason: undefined }, { reason: " no " }, { amountMinor: undefined }, { amountMinor: "1100" }, { amountMinor: -1 }, { amountMinor: 11.5 },
      { paidOutsideMinor: undefined }, { paidOutsideMinor: "0" }, { paidOutsideMinor: -1 }, { paidOutsideMinor: 0.5 }, { paidOutsideMinor: 1101 }]) assert.equal((await post(fin, b.refund, "give-up", { ...body, ...over })).status, 400, JSON.stringify(over));
    for (const what of ["repeat", "give-up"] as const) assert.deepEqual([(await post(fin, "not-an-id", what, body)).status, (await post(fin, randomUUID(), what, body)).status], [400, 404], what);
    assert.deepEqual([sim.requests.length, await states(b), await decisions(b)], [before_, ["failed"], []], "nothing was read, sent or changed");
    // What the body says of the refund itself is not read either: it goes out on the terms that were decided.
    assert.deepEqual([(await post(w.id.admin, b.refund, "repeat", { amountMinor: 1, reason: "x" })).status, asked(b).map((r) => r.formMap["amount"])], [202, ["1100", "1100"]]);
    const c = await failed("who_operator"), d = await failed("who_gives_up");
    assert.deepEqual([(await post(fin, c.refund, "repeat")).status, asked(c).length], [202, 2]);
    assert.deepEqual([(await post(fin, d.refund, "give-up", { ...body, operatorUserId: fin2 })).status, (await decisions(d)).map((x) => x["operator_id"])], [200, [fin]]);
  });

  // ── 9. several refunds of one charge ───────────────────────────────────────

  /** The two ways a refund that failed is asked for again. */
  const WAYS: Array<[string, (refund: string, request: () => ReturnType<typeof back>) => Promise<{ status: number; body: Json }>]> = [
    ["the repeat command", (refund) => repeat(refund)],
    ["the same request", async (_, request) => { const r = await request(); return { status: r.httpStatus, body: r.body }; }],
  ];
  /** Who asks for the 33.00 that the first 11.00 left, and how Stripe is asked for it. */
  const REST: Array<[string, (b: Paid) => ReturnType<typeof back>, string]> = [["support decided", (b) => back(b, 3300, "rest"), "3300"], ["a cancellation asked for", cancelled, "everything"]];
  const amounts = (b: Paid) => asked(b).map((r) => r.formMap["amount"] ?? "everything");
  /** One that is made, heard of, and a day old. */
  async function made(b: Paid, ask: () => ReturnType<typeof back>) {
    assert.equal((await ask()).httpStatus, 202);
    await hear();
    ms += DAY;
    return (await refunds(b)).at(-1)!["id"] as string;
  }
  async function byHand(b: Paid, amount: number) {
    const ref = sim.control.refundByHand(b.intent, amount);
    await hear();
    return ref;
  }

  for (const [who, rest, stated] of REST) for (const [way, again] of WAYS) for (const given of [true, false])
    it(`11.00 and the 33.00 that ${who} both failed, and Finance ${given ? "gave the 11.00 up" : "decided nothing"}: asked again by ${way}, the 33.00 is 33.00`, async () => {
      const b = await paid("both_failed"), first = await made(b, () => back(b, 1100, "first")), other = await made(b, () => rest(b));
      for (const which of [0, 1]) { await turnDown(b, {}, "failed", which); await hear(); }
      if (given) assert.equal((await giveUp(first, 1100)).status, 200);
      assert.deepEqual(await reported(other), [["refund_failed_not_repeated", 3300]], "premise");
      assert.equal((await again(other, () => rest(b))).status, 202);
      await hear();
      assert.deepEqual([amounts(b), await atStripe(b), await reported(other), await payable(b)], [["1100", stated, "3300"], [3300, 800], [], 1100]);
      if (given) return assert.deepEqual([(await repeat(first)).body["error"], (await plan(b)).amount], ["refund_given_up", 1100]);
      assert.deepEqual([await reported(first), (await repeat(first)).status], [[["refund_failed_not_repeated", 1100]], 202], "the 11.00 is asked for by itself");
      await hear();
      assert.deepEqual([amounts(b).slice(2), await atStripe(b), await reported(first), await payable(b)], [["3300", "1100"], [4400, 800], [], 0]);
    });

  it("a cancellation gives back what is left beside the 11.00 that Finance gave up, and another reason adds nothing", async () => {
    const b = await failed("given_up_first");
    assert.equal((await giveUp(b.refund, 1100)).status, 200);
    assert.equal((await cancelled(b)).httpStatus, 202);
    await hear();
    const more = await requestBookingRefund(one.deps, { bookingId: b.booking, actorUserId: w.id.admin, actorIsAdmin: true, trigger: "safety_issue_upheld" });
    assert.deepEqual([more.body["error"], amounts(b), await atStripe(b), (await plan(b)).amount], ["refund_given_up", ["1100", "3300"], [3300, 600], 900]);
  });

  for (const [way, again] of WAYS) it(`a cancellation took in the 11.00 that had failed, and failed as well: with the 11.00 given up, it is for 33.00 when asked again by ${way}`, async () => {
    const b = await failed("taken_in"), all = await made(b, () => cancelled(b));
    await turnDown(b);
    await hear();
    assert.equal((await giveUp(b.refund, 1100)).status, 200);
    assert.equal((await again(all, () => cancelled(b))).status, 202);
    await hear();
    assert.deepEqual([amounts(b), await atStripe(b), await payable(b)], [["1100", "everything", "3300"], [3300, 800], 1100]);
  });

  // 22.00 of 44.00, so that what is left is the same amount.
  const SINCE: Array<[string, (b: Paid) => Promise<unknown>, (b: Paid) => Promise<unknown>, string, string[], number[]]> = [
    ["nothing else happened", async () => {}, async () => {}, "succeeded", ["2200", "2200"], [2200, 400]],
    ["the other 22.00 had gone back before", (b) => made(b, () => back(b, 2200, "another")), async () => {}, "succeeded", ["2200", "2200", "2200"], [4400, 800]],
    ["22.00 was given by hand since", async () => {}, (b) => byHand(b, 2200), "refunded_by_hand", ["2200"], [2200, 400]],
  ];
  for (const [what, before_, since, answer, sent, gone] of SINCE) for (const [way, again] of WAYS) it(`a refund of 22.00 failed, and ${what}: asked again by ${way}, the answer is about this refund`, async () => {
    const b = await paid("half"), refund = await made(b, () => back(b, 2200));
    await before_(b);
    await turnDown(b, {}, "failed", 0);
    await hear();
    await since(b);
    ms += DAY;
    const r = await again(refund, () => back(b, 2200));
    await hear();
    assert.deepEqual([r.body["error"] ?? r.body["state"], r.body["replayed"], amounts(b), await atStripe(b)], [answer, undefined, sent, gone]);
    const { key } = (await refunds(b))[0]!, rows = (await refunds(b)).filter((x) => x["key"].startsWith(key));
    assert.deepEqual(rows.map((x) => [x["key"], x["state"]]), [[key, "failed"], ...(answer === "succeeded" ? [[`${key}:again:2`, "succeeded"]] : [])]);
  });

  it("given by hand since it failed: two workers at once, support's own request and a list that Stripe does not give all send nothing, and Finance ends it", async () => {
    const b = await failed("hand_since");
    ms += DAY;
    await byHand(b, 1100);
    ms += DAY;
    const answers = [...await Promise.all([repeat(b.refund, one), repeat(b.refund, two)]), await repeat(b.refund)].map((r) => [r.status, r.body["error"]]);
    const own = await back(b);
    assert.deepEqual([...answers, [own.httpStatus, own.body["error"]]], Array(4).fill([409, "refunded_by_hand"]));
    breakRead("/v1/refunds", 1, null);
    assert.equal((await repeat(b.refund)).status, 503, "nobody can tell");
    transport = sim.transport;
    assert.deepEqual([amounts(b), await atStripe(b), await states(b)], [["1100"], [1100, 200], ["failed"]]);
    assert.deepEqual([(await giveUp(b.refund, 0)).status, await reported(b.refund), (await plan(b)).amount], [200, [], 2700]);
  });

  for (const stands of ["succeeded", "pending"] as const) it(`support made a new refund after this one had failed, and it is ${stands}: this one is not sent as well, and Finance ends it`, async () => {
    const b = await failed("made_anew");
    if (stands === "pending") sim.control.nextRefundIs("pending");
    const anew = await back(b, 1100, "another");
    assert.deepEqual([anew.httpStatus, anew.body["state"], anew.body["undecidedFailedRefundIds"]], [202, stands, [b.refund]], "support is told what is still open");
    const own = await back(b), answers = [...await Promise.all([repeat(b.refund, one), repeat(b.refund, two)]), { status: own.httpStatus, body: own.body }];
    const other = [409, "refunded_anew", anew.body["refundId"]];
    assert.deepEqual(answers.map((r) => [r.status, r.body["error"], r.body["otherRefundId"]]), [other, other, stands === "pending" ? [409, "refund_in_progress", undefined] : other]);
    assert.deepEqual([amounts(b), await atStripe(b)], [["1100", "1100"], [1100, 200]]);
    if (stands === "pending") sim.control.settleRefund((await refunds(b)).at(-1)!["refund_ref"], "succeeded");
    await hear();
    assert.deepEqual(await reported(b.refund), [["refund_failed_not_repeated", 1100]]);
    assert.deepEqual([(await giveUp(b.refund, 1100, 0)).status, await reported(b.refund), (await plan(b)).amount], [200, [], 2700]);
  });

  for (const which of ["first", "new one"] as const) it(`the new refund that support made failed as well, and the ${which} is asked for again: the other may be the same decision, so it waits for Finance`, async () => {
    const b = await failed("anew_failed"), anew = await made(b, () => back(b, 1100, "another"));
    await turnDown(b);
    await hear();
    const [again, other] = which === "first" ? [b.refund, anew] : [anew, b.refund];
    assert.equal((await repeat(again)).status, 202);
    await hear();
    const answer = await repeat(other);
    assert.deepEqual([answer.status, answer.body["error"], amounts(b), (await atStripe(b))[0]], [409, "refunded_anew", Array(3).fill("1100"), 1100]);
    assert.deepEqual([await reported(other), (await giveUp(other, 1100, 0)).status, await reported(other), (await plan(b)).amount], [[["refund_failed_not_repeated", 1100]], 200, [], 2700]);
  });

  for (const hand of [0, 1100]) it(`all 44.00 failed${hand ? ", 11.00 was given by hand," : ""} and Finance gave it up: what support decides then is a new refund`, async () => {
    const b = await failed("all", { amount: 4400 }), rest = 4400 - hand;
    if (hand) {
      ms += DAY;
      await byHand(b, hand);
      assert.equal((await repeat(b.refund)).body["error"], "refunded_by_hand");
    }
    assert.equal((await giveUp(b.refund, rest, 0)).status, 200);
    ms += DAY;
    const anew = await back(b, rest, "decided anew");
    assert.deepEqual([anew.httpStatus, anew.body["state"], anew.body["amount"], anew.body["undecidedFailedRefundIds"]], [202, "succeeded", { amountMinor: rest, currency: "USD" }, undefined]);
    await hear();
    await back(b, rest, "decided anew"); // the same decision once more
    assert.equal((await back(b, 4400)).body["error"], "refund_given_up");
    assert.deepEqual([amounts(b), await atStripe(b), await states(b), await payable(b)], [["4400", String(rest)], [4400, 800], ["failed", "succeeded"], 0]);
  });

  /** An older server recorded support's refund of all that was left as the charge's one full refund, and named no amount until it was answered. */
  const asOlder = (b: Paid, refund: string, fields = "") => w.db.query(`UPDATE public.rent_buddy_payment_refunds SET idempotency_key='rab-refund:${b.payment}:support_decision:full'${fields} WHERE id=$1`, [refund]);

  for (const older of [false, true]) it(`11.00 failed beside the 33.00 that was left${older ? ", which an older server recorded," : ""} and was given up: a new 11.00 is a new refund, not a receipt for the 33.00`, async () => {
    const b = await paid("not_a_receipt"), first = await made(b, () => back(b, 1100, "first")), rest = await made(b, () => back(b, 3300, "rest"));
    if (older) await asOlder(b, rest);
    await turnDown(b, {}, "failed", 0);
    await hear();
    assert.equal((await giveUp(first, 1100, 0)).status, 200);
    const anew = await back(b, 1100, "decided anew");
    assert.deepEqual([anew.httpStatus, anew.body["amount"], anew.body["replayed"]], [202, { amountMinor: 1100, currency: "USD" }, undefined]);
    await hear();
    const own = await back(b, 3300, "rest");
    assert.deepEqual([own.body["refundId"], own.body["replayed"]], [rest, true], "the 33.00 still answers its own request");
    assert.deepEqual([amounts(b), await atStripe(b), await states(b), await payable(b)], [["1100", "3300", "1100"], [4400, 800], ["failed", "succeeded", "succeeded"], 0]);
  });

  it("an older server asked for all that was left and had no answer: pressed again, it is that request and no other", async () => {
    const b = await paid("older_unanswered");
    loseReplies(false);
    assert.equal((await back(b, 4400)).body["unresolved"], "refund_outcome_unknown");
    transport = sim.transport;
    await asOlder(b, (await refunds(b))[0]!["id"], ", amount_minor=NULL");
    ms += 4 * 60_000;
    assert.equal((await back(b, 4400)).httpStatus, 202);
    assert.deepEqual([(await refunds(b)).map((r) => [r["key"], r["state"], r["amount"]]), amounts(b)], [[[`rab-refund:${b.payment}:support_decision:full`, "succeeded", 4400]], ["everything"]]);
  });

  it("an older server's refund of all that was left failed: pressed again, it is the next attempt of that refund", async () => {
    const b = await failed("older_failed", { amount: 4400 }), key = `rab-refund:${b.payment}:support_decision:full`;
    await asOlder(b, b.refund);
    assert.equal((await back(b, 4400, "never recorded")).httpStatus, 202);
    assert.deepEqual([(await refunds(b)).map((r) => [r["key"], r["state"], r["amount"]]), amounts(b)], [[[key, "failed", 4400], [`${key}:again:2`, "succeeded", 4400]], ["4400", "4400"]]);
  });

  const FEES: Array<[string, number, number, number[], number[]]> = [
    // 22.00 took 4.00 of the fee, and 6.00 is due on 33.00.
    ["33.00: the 2.00 that is missing follows", 0, 3300, [3300, 600], [200]],
    ["22.00, with 11.00 given by hand: nobody decided to return the 2.00 of that", 1100, 2200, [3300, 400], []],
  ];
  for (const [what, hand, amount, gone, returned] of FEES) for (const given of [true, false]) it(`22.00 failed, its 4.00 of the fee stayed with the Buddy, and ${given ? "it was given up" : "nobody decided about it"}. A new refund of ${what}`, async () => {
    const b = await failed("fee_rest", { amount: 2200 });
    if (hand) { ms += DAY; await byHand(b, hand); }
    if (given) assert.equal((await giveUp(b.refund, 2200 - hand, 0)).status, 200);
    ms += DAY;
    assert.equal((await back(b, amount, "another")).httpStatus, 202);
    await hear();
    assert.deepEqual([asked(b).at(-1)!.formMap["refund_application_fee"], await atStripe(b), postsTo(/^\/v1\/application_fees\//, b).slice(-returned.length || Infinity).map((r) => Number(r.formMap["amount"]))], ["false", gone, returned]);
    const due = 4400 - 800 - gone[0]! + gone[1]!;
    assert.deepEqual([await payable(b), (await charge(b))["fee_back"]], [due, gone[1]]);
    if (given) assert.equal((await plan(b)).amount, due);
  });

  // ── 10. after the Buddy's payout, with money given by hand ─────────────────

  for (const [before_, end] of [["for something else", "given up"], ["in place of one that Finance gave up", "given up"], ["in place of one that Finance gave up", "asked again"]] as const)
    it(`11.00 was given by hand ${before_}, the payout left, and then a refund failed: all that came back is held until it is ${end}`, async () => {
      const replaced = before_ !== "for something else", amount = replaced ? 2200 : 1100, left = replaced ? 700 : 1600;
      const x = replaced ? await failed("hand_before") : await paid("hand_before");
      await byHand(x, 1100);
      if (replaced) assert.equal((await giveUp((x as Paid & { refund: string }).refund, 0)).status, 200);
      ms += DAY;
      const refund = await made(x, () => back(x, amount, "later"));
      await payOut(x, left);
      await turnDown(x);
      await hear();
      assert.deepEqual([await payable(x), (await plan(x, 1)).amount, paidOut(x)], [amount, null, [left]], "it is not the Buddy's next payout");
      if (end === "given up") {
        const [[, owed]] = replaced ? await reported(refund) as [[string, number]] : [[null, 0]];
        assert.deepEqual([owed, (await giveUp(refund, owed)).status], [replaced ? 2200 : 0, 200]);
        return assert.equal((await plan(x, 1)).amount, owed && (await transfersWait()) ? null : amount);
      }
      assert.equal((await repeat(refund)).status, 202);
      await hear();
      assert.deepEqual([amounts(x).at(-1), (await atStripe(x))[0], await reported(refund), await payable(x), (await plan(x, 1)).amount], [String(amount), 1100 + amount, [], 0, null]);
    });

  it("11.00 was given by hand, the payout left, and Stripe's total still counts our refund that failed: nothing came back, so none of the Buddy's next earnings is held for it", async () => {
    const b = await paid("hand_still_counted");
    await byHand(b, 1100);
    ms += DAY;
    await made(b, () => back(b));
    await payOut(b, 1600);
    await turnDown(b, { lowersCharge: false });
    await hear();
    await paid("hand_still_counted", b);
    assert.equal((await plan(b, 1)).amount, 3600);
  });

  it("the payout left, 22.00 failed and 10.00 of it was given by hand: the answer says how the rest reaches the traveller, and that way works", async () => {
    const b = await failed("rest_by_hand", { amount: 2200, between: (x) => payOut(x, 1800) });
    ms += DAY;
    await byHand(b, 1000);
    ms += DAY;
    const no = await repeat(b.refund);
    assert.deepEqual([no.status, no.body["error"], /When the Buddy has been paid for this booking already, give the rest back by hand first\./.test(no.body["message"])], [409, "refunded_by_hand", true]);
    assert.deepEqual([await reported(b.refund), (await plan(b, 1)).amount], [[["refund_failed_not_repeated", 1200]], null]);
    await byHand(b, 1200);
    assert.equal((await giveUp(b.refund, 0)).status, 200);
    assert.deepEqual([(await atStripe(b))[0], await payable(b), (await plan(b, 1)).amount, paidOut(b), await reported(b.refund)], [2200, 0, null, [1800], []]);
  });

  // ── 11. what Stripe answered, and nobody heard of since ────────────────────

  const settle = (refund: string, reference?: string) => reconcileRefund(one.deps, one.finance, { refundId: refund, operatorUserId: fin, reason: WHY, ...(reference && { reference }) });

  it("two refunds were answered as made and never reported: the owner's report names them, oldest first, and Finance settles the last one named", async () => {
    ms -= DAY; // the database takes a reading only while it is fresh, and it has a clock of its own
    const b = await paid("not_booked");
    for (const key of ["first", "second"]) { assert.equal((await back(b, 1100, key)).body["state"], "succeeded"); ms += 60_000; }
    sim.control.deliveries(); // none of these ever arrives
    const ids = (await refunds(b)).map((r) => r["id"]), line = async () => (await w.all<Finding>(UNRESOLVED)).filter((f) => f.record === b.payment).map((f) => [f.finding, f.provider_ref, Number(f.minor)]);
    assert.deepEqual([await line(), (await plan(b)).held], [[["refund_not_booked", ids.join(","), 2200]], "refund_pending"]);
    ms += DAY;
    assert.equal((await settle(ids.at(-1))).httpStatus, 200);
    assert.deepEqual([await line(), (await charge(b))["refunded"], (await plan(b)).amount], [[], 2200, 1800]);
  });

  // ── 12. nobody heard of it, and the charge changed since ───────────────────

  for (const [who, rest] of REST) it(`the 33.00 that ${who} was made and nobody heard of it, and the 11.00 before it failed since: Finance settles the 33.00 as made, and the 11.00 can go out again`, async () => {
    ms -= 5 * DAY; // the database takes a reading only while it is fresh, and it has a clock of its own
    const b = await paid("rest_unheard"), first = await made(b, () => back(b, 1100, "first"));
    loseReplies(true);
    assert.equal((await rest(b)).body["unresolved"], "refund_outcome_unknown");
    transport = sim.transport;
    sim.control.deliveries(); // none of these ever arrives
    ms += DAY;
    await turnDown(b, {}, "failed", 0);
    await hear();
    const open = (await refunds(b))[1]!["id"], answer = await settle(open);
    assert.deepEqual([answer.httpStatus, answer.body["outcome"], (await refunds(b)).map((r) => [r["state"], r["amount"]])], [200, "made", [["failed", 1100], ["succeeded", 3300]]]);
    assert.deepEqual([(await charge(b))["refunded"], await payable(b), (await repeat(first)).status], [3300, 1100, 202]);
    await hear();
    assert.deepEqual([amounts(b).slice(2), await atStripe(b), await payable(b)], [["1100"], [4400, 800], 0]);
  });

  for (const forgotten of [false, true]) it(`a checkout whose answer from Stripe was lost, and the booking is cancelled ${forgotten ? "two days" : "a minute"} later: ${forgotten ? "Stripe makes another payment for it, and that one is ended" : "Stripe names the payment it made, and it is ended"}`, async () => {
    const b = await buddy("setup_unheard"), made: string[] = [];
    const booking = await w.one<string>(`INSERT INTO public.rent_buddy_bookings(buddy_id,traveler_id,trip_id,city,country_code,category,booking_date,start_time,duration_h,total_usd,deposit_usd,status,payment_mode)
      VALUES($1,$2,$3,'Lisbon','US','synthetic-service',(now()+make_interval(days=>$4))::date,'10:00',2,40,40,'confirmed','full_in_app') RETURNING id`, [b.profile, w.id.ana, w.trip, 10 + days++]);
    transport = async (r) => { const a = await sim.transport(r); if (r.method === "POST" && r.path === "/v1/payment_intents") { made.push((a.body as Json)["id"]); if (made.length === 1) throw new Error("socket hang up (stub)"); } return a; };
    const as = { bookingId: booking, actorUserId: w.id.ana }, opened = await startBookingCheckout(one.deps, { ...as, expectedTotalMinor: 4400 });
    assert.equal(opened.httpStatus, 503, JSON.stringify(opened));
    const cancel = () => requestBookingRefund(two.deps, { ...as, actorIsAdmin: false, trigger: "cancelled_before_service" });
    const row = async () => (await w.all<Json>("SELECT state, intent_ref AS intent, provider_cancel_owed AS owed FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [booking]))[0]!;
    const early = await cancel();
    assert.deepEqual([early.httpStatus, early.body["error"], await row()], [409, "payment_reconciling", { state: "creating", intent: null, owed: true }], "that checkout may still be running");
    if (forgotten) sim.control.forgetKeys();
    ms += forgotten ? 2 * DAY : 61_000;
    const late = await cancel();
    assert.deepEqual([late.httpStatus, late.body["canceled"]], [200, true], JSON.stringify(late.body));
    const ended = made.at(-1)!;
    assert.deepEqual([new Set(made).size, await row()], [forgotten ? 2 : 1, { state: "canceled", intent: ended, owed: false }]);
    const at = await one.deps.provider.getPaymentIntent({ provider: "stripe", intentRef: ended, chargeModel: "direct", recipientRef: b.recipient } as never);
    assert.equal(at.status === "ok" && at.value.state, "canceled", JSON.stringify(at));
    assert.equal(opened.body["clientSecret"] ?? null, null, "nobody was ever given what it takes to pay the first one");
    await hear();
    assert.equal((await row())["state"], "canceled");
  });

  const everything = 4400;
  const OTHER: Array<[string, (b: Paid) => ReturnType<typeof back>, number, number, boolean, number]> = [
    ["11.00", back, 1100, 400, false, 700], ["11.00", back, 1100, 1500, false, 0], ["11.00", back, 1100, 1100, true, 0],
    ["44.00, as everything that was left,", cancelled, everything, 1500, false, 2900], ["44.00, as everything that was left,", cancelled, everything, everything, true, 0],
  ];
  for (const [what, ask, decided, hand, mayReplace, owed] of OTHER) for (const sent of [true, false]) it(`${what} ${sent ? "was sent and never arrived" : "was never sent"}, and ${hand / 100}.00 was given by hand since: ${mayReplace ? "it may be in its place, so Finance has to name it" : "it cannot be in its place, so ours ends as not made"}`, async () => {
    ms -= 2 * DAY;
    const b = await paid("hand_since_unsent");
    if (sent) loseReplies(false); else breakRead("/v1/payment_intents/", 1, null);
    assert.equal((await ask(b)).httpStatus, 503);
    transport = sim.transport;
    const [{ id, state }] = await refunds(b) as [Json];
    assert.equal(state, sent ? "pending" : "requested", "premise");
    ms += DAY / 2;
    const ref = await byHand(b, hand);
    ms += 1.5 * DAY;
    const unnamed = () => settle(id).then((a) => a.body["why"] ?? a.body["outcome"]), named = () => settle(id, ref).then((a) => a.body["error"] ?? a.body["outcome"]);
    if (mayReplace) return assert.deepEqual([await unnamed(), await named(), await states(b), amounts(b), (await atStripe(b))[0]], ["unexplained_refund", "made", ["succeeded"], [], decided]);
    assert.deepEqual([await named(), await unnamed(), await states(b)], ["amount_differs", "not_made", ["failed"]]);
    const [{ evidence }] = await w.all<Json>("SELECT evidence FROM public.rab_refund_reconciliations WHERE refund_id=$1", [id]) as [Json];
    assert.deepEqual(evidence["refunds"].map((r: Json) => [r["ref"], r["amountMinor"]]), [[ref, hand]], "what was given by hand is in the evidence");
    assert.deepEqual([(await repeat(id)).body["error"], (await plan(b)).held, amounts(b)], ["refunded_by_hand", "refund_failed", []], "nothing leaves until Finance has decided");
    assert.deepEqual([(await giveUp(id, owed)).status, (await plan(b)).amount], [200, 3600 - hand]);
  });

  // ── 13. a rescue that was closed ───────────────────────────────────────────

  /** The booking was a late rescue and is closed: the sweep gives everything back. */
  const closeRescue = (b: Paid) => w.db.query(`INSERT INTO public.rab_late_rescues(offer_id,generation,reported_at,cutoff,policy_version,hard_return_at,close_reason,outcome,closed_at,finance_state,retry_at)
    VALUES($1,1,now(),now(),1,now(),'cutoff_elapsed','closed',now(),'reconcile',now())`, [b.booking]);
  /** The sweep runs once more, and finds everything due that still waits for it. `claimed` happens between its first claim and its request. Returns where this rescue stands, and whether the sweep still comes back to it. */
  async function sweep(b: Paid, claimed: () => Promise<unknown> = async () => {}) {
    await w.db.query("UPDATE public.rab_late_rescues SET retry_at=now()");
    let taken = 0;
    const rpc = async (name: string) => { const r = await one.bridge.client.rpc(name); if (r.data?.offerId === b.booking && !taken++) await claimed(); return r; };
    await reconcileRescueFinance({ rpc } as never, one.deps);
    await hear();
    return [await w.one("SELECT finance_state FROM public.rab_late_rescues WHERE offer_id=$1", [b.booking]), taken > 0];
  }

  for (const outside of [4400, 0]) it(`the sweep's refund of 44.00 failed: the sweep asks no more, a person decides, and given up with ${outside / 100}.00 paid outside it is over`, async () => {
    const b = await paid("rescue_failed");
    await closeRescue(b);
    await sweep(b);
    assert.deepEqual([await sweep(b), amounts(b)], [["refunded", true], ["everything"]], "premise: it was made");
    await turnDown(b);
    await hear();
    await sweep(b);
    for (let n = 0; n < 2; n++) assert.deepEqual([await sweep(b), amounts(b)], [["payment_review", false], ["everything"]]);
    await w.db.query("UPDATE public.rent_buddy_booking_payments SET provider_cancel_owed=true WHERE id=$1", [b.payment]);
    assert.equal(await w.one("SELECT public.rab_rescue_finance_state(x) FROM public.rent_buddy_bookings x WHERE id=$1", [b.booking]), "reconcile", "an attempt that has to be ended is still the sweep's");
    await w.db.query("UPDATE public.rent_buddy_booking_payments SET provider_cancel_owed=false WHERE id=$1", [b.payment]);
    const [{ id }] = await refunds(b) as [Json];
    assert.deepEqual([await reported(id), (await giveUp(id, 4400, outside)).status], [[["refund_failed_not_repeated", 4400]], 200]);
    await sweep(b);
    for (let n = 0; n < 2; n++) assert.deepEqual([await sweep(b), amounts(b), await reported(id)], [["payment_review", false], ["everything"], []]);
  });

  it("support's 11.00 fails after the sweep took the rescue up, and before it asks: nothing is sent", async () => {
    const b = await paid("rescue_taken_up");
    await made(b, () => back(b));
    await closeRescue(b);
    await sweep(b, async () => { await turnDown(b); await hear(); });
    assert.deepEqual([await states(b), amounts(b), await atStripe(b)], [["failed"], ["1100"], [0, 200]]);
    assert.deepEqual([await sweep(b), amounts(b)], [["payment_review", false], ["1100"]]);
  });

  for (const decided of ["gave it up", "asked for it again"]) it(`support's 11.00 failed before the rescue closed: the sweep waits, and once somebody ${decided} it gives back the rest and no more`, async () => {
    const b = await failed("rescue_before"), again = decided === "asked for it again";
    await closeRescue(b);
    await sweep(b);
    assert.deepEqual([await sweep(b), amounts(b)], [["payment_review", false], ["1100"]]);
    assert.equal((again ? await repeat(b.refund) : await giveUp(b.refund, 1100)).status, again ? 202 : 200);
    await hear();
    await sweep(b);
    await sweep(b);
    assert.deepEqual([await sweep(b), amounts(b), (await atStripe(b))[0]], again ? [["refunded", false], ["1100", "1100", "everything"], 4400] : [["payment_review", false], ["1100", "3300"], 3300]);
  });

  // ── 14. what giving a refund up stands for ─────────────────────────────────

  const row = async (refund: string) => Object.values((await w.all<Json>("SELECT given_up_minor::int, paid_outside_minor::int, given_up_by_hand_minor::int FROM public.rent_buddy_payment_refunds WHERE id=$1", [refund]))[0]!);

  for (const sweeps of [false, true]) it(`11.00 failed, a new 11.00 took its place, and the old one was given up with nothing paid outside: ${sweeps ? "the sweep" : "a cancellation"} gives back all 33.00 that are left`, async () => {
    const b = await failed("replaced");
    await made(b, () => back(b, 1100, "in its place"));
    assert.deepEqual([await reported(b.refund), (await giveUp(b.refund, 1100, 0)).status, await row(b.refund), await reported(b.refund)], [[["refund_failed_not_repeated", 1100]], 200, [1100, 0, 0], []]);
    if (sweeps) {
      await closeRescue(b);
      await sweep(b);
      assert.equal((await sweep(b))[0], "refunded");
    } else {
      assert.equal((await cancelled(b)).httpStatus, 202);
      await hear();
    }
    assert.deepEqual([amounts(b), await atStripe(b), await charge(b), await payable(b)], [["1100", "1100", "everything"], [4400, 800], { state: "refunded", refunded: 4400, fee_back: 800 }, 0]);
  });

  it("11.00 failed and was paid by bank transfer: no request sends more than the other 33.00, and support is told what is left", async () => {
    const b = await failed("paid_outside");
    assert.equal((await giveUp(b.refund, 1100)).status, 200);
    ms += DAY;
    for (const [amount, key] of [[4400, "all"], [3301, "one cent more"]] as const) {
      const no = await back(b, amount, key);
      assert.deepEqual([no.httpStatus, no.body["error"], no.body["leftMinor"]], [409, "amount_exceeds_refundable", 3300]);
    }
    assert.deepEqual([amounts(b), await states(b)], [["1100"], ["failed"]], "nothing was recorded or sent");
    assert.equal((await back(b, 3300, "the rest")).httpStatus, 202);
    await hear();
    assert.deepEqual([(await cancelled(b)).body["error"], amounts(b), (await atStripe(b))[0], await payable(b)], ["refund_given_up", ["1100", "3300"], 3300, 900]);
  });

  /** Support's refund of everything failed, and so did one of 11.00 after it. */
  async function bothFailed(name: string) {
    const b = await failed(name, { amount: 4400 }), whole = b.refund, part = await made(b, () => back(b, 1100, "part"));
    await turnDown(b);
    await hear();
    assert.deepEqual([await reported(whole), await reported(part)], [[["refund_failed_not_repeated", 4400]], [["refund_failed_not_repeated", 1100]]], "premise: 44.00 is owed, and not 55.00");
    return { b, whole, part };
  }

  it("44.00 and 11.00 of one charge failed, and the traveller was paid 44.00 outside: nothing is owed for the 11.00, and it is sent by nobody", async () => {
    const { b, whole, part } = await bothFailed("all_outside");
    assert.equal((await giveUp(whole, 4400)).status, 200);
    ms += DAY;
    const no = await repeat(part);
    assert.deepEqual([no.status, no.body["error"], no.body["leftMinor"], (await back(b, 1100, "part")).httpStatus], [409, "amount_exceeds_refundable", 0, 409]);
    assert.deepEqual([(await cancelled(b)).body["error"], await reported(part), await states(b), amounts(b), await atStripe(b)], ["refund_given_up", [], ["failed", "failed"], ["4400", "1100"], [0, 800]]);
    assert.deepEqual([(await giveUp(part, 0)).status, (await plan(b)).amount, await payable(b)], [200, 4400, 4400]);
  });

  it("the 11.00 is asked for again at the moment Finance records that all 44.00 was paid outside: it is looked at once more before it is sent, and stays here", async () => {
    const { b, whole, part } = await bothFailed("outside_meanwhile"), lock = await pause(w.db, "rent_buddy_booking_payments", b.payment), pressed = repeat(part);
    await lock.waiting(1); // it has seen that 11.00 may go, and is about to record it
    assert.equal((await w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,4400,4400,$3)", [fin, whole, WHY]))["replayed"], false);
    await lock.resume();
    const no = await pressed;
    assert.deepEqual([no.status, no.body["error"], no.body["leftMinor"], await states(b), amounts(b)], [409, "amount_exceeds_refundable", 0, ["failed", "failed", "refused"], ["4400", "1100"]]);
  });

  for (const outside of [3300, 0]) it(`44.00 and 11.00 of one charge failed, and 11.00 was paid outside: 33.00 is left of the 44.00, and ${outside ? "paid outside as well it is over" : "support sends it as a new refund"}`, async () => {
    const { b, whole, part } = await bothFailed("part_outside");
    assert.equal((await giveUp(part, 1100)).status, 200);
    assert.deepEqual(await reported(whole), [["refund_failed_not_repeated", 3300]]);
    ms += DAY;
    const no = await repeat(whole), all = await giveUp(whole, 4400);
    assert.deepEqual([no.body["error"], no.body["leftMinor"], all.body["error"], all.body["owedMinor"]], ["amount_exceeds_refundable", 3300, "amount_differs", 3300]);
    assert.deepEqual([(await giveUp(whole, 3300, outside)).status, await row(whole), await reported(whole)], [200, [3300, outside, 0], []]);
    ms += DAY;
    const anew = await back(b, 3300, "anew");
    await hear();
    if (outside) return assert.deepEqual([anew.body["leftMinor"], amounts(b), (await plan(b)).amount], [0, ["4400", "1100"], 4400]);
    assert.deepEqual([anew.httpStatus, amounts(b), await atStripe(b), await payable(b)], [202, ["4400", "1100", "3300"], [3300, 800], 1100]);
  });

  it("44.00 and 11.00 of one charge failed, and 11.00 was given by hand: that covers one of them, and when it comes back 11.00 is owed once", async () => {
    const { b, whole, part } = await bothFailed("hand_for_one");
    ms += DAY;
    const hand = await byHand(b, 1100);
    assert.deepEqual([(await giveUp(whole, 3300)).status, (await giveUp(part, 0)).status, await row(whole), await row(part)], [200, 200, [3300, 3300, 1100], [0, 0, 0]]);
    ms += DAY;
    sim.control.settleRefund(hand, "failed");
    await hear();
    assert.deepEqual([await reported(whole), await reported(part)], [[["refund_failed_not_repeated", 1100]], []]);
    assert.deepEqual([(await giveUpAgain(whole, 1100, 0)).status, await row(whole), await reported(whole), await reported(part)], [200, [4400, 3300, 0], [], []]);
  });

  it("11.00 failed beside 40.00 that arrived: 4.00 is owed for it, and once it is given up nothing is, and a cancellation gives the 4.00 back", async () => {
    const b = await failed("only_four");
    await made(b, () => back(b, 4000, "another"));
    const no = await giveUp(b.refund, 1100, 0);
    assert.deepEqual([await reported(b.refund), no.body["owedMinor"]], [[["refund_failed_not_repeated", 400]], 400]);
    assert.deepEqual([(await giveUp(b.refund, 400, 0)).status, await row(b.refund), await reported(b.refund)], [200, [400, 0, 0], []]);
    const month = await plan(b);
    assert.deepEqual([month.held, month.amount], [null, await payable(b)]);
    assert.equal((await cancelled(b)).httpStatus, 202);
    await hear();
    assert.deepEqual([amounts(b), await atStripe(b), await payable(b)], [["1100", "4000", "everything"], [4400, 800], 0]);
  });

  for (const hand of [0, 1000]) it(`22.00 failed${hand ? ", 10.00 was given by hand," : ""} and a cancellation is on record and unsent: ${(2200 - hand) / 100}.00 is owed for the 22.00, and not what the cancellation asks for`, async () => {
    const b = await paid("beside_unsent"), first = await made(b, () => back(b, 2200)), owed = 2200 - hand;
    if (hand) { await byHand(b, hand); ms += DAY; }
    breakRead("/v1/payment_intents/", 1, null, 2);
    assert.equal((await cancelled(b)).httpStatus, 503);
    transport = sim.transport;
    await turnDown(b, {}, "failed", 0);
    await hear();
    assert.deepEqual((await refunds(b)).map((r) => [r["state"], r["amount"]]), [["failed", 2200], ["requested", null]], "premise");
    assert.deepEqual(await reported(first), [["refund_failed_not_repeated", owed]]);
    assert.deepEqual([(await giveUp(first, owed + 100)).body["owedMinor"], (await giveUp(first, owed)).status, await row(first)], [owed, 200, [owed, owed, hand]]);
  });

  it("22.00 failed, 10.00 of it was given by hand, and another 22.00 that Stripe counts already is on its way: the figures are final once that has ended", async () => {
    const b = await failed("beside_pending", { amount: 2200 });
    ms += DAY;
    await byHand(b, 1000);
    ms += DAY;
    sim.control.nextRefundIs("pending");
    const other = await back(b, 2200, "another");
    assert.deepEqual([other.httpStatus, other.body["state"]], [202, "pending"], JSON.stringify(other.body));
    await hear();
    assert.deepEqual([await reported(b.refund), (await plan(b)).held], [[["refund_failed_still_counted", 2200]], "refund_pending"]);
    sim.control.settleRefund((await refunds(b)).at(-1)!["refund_ref"], "succeeded");
    await hear();
    assert.deepEqual([await reported(b.refund), (await giveUp(b.refund, 1200)).status, await row(b.refund)], [[["refund_failed_not_repeated", 1200]], 200, [1200, 1200, 1000]]);
    const month = await plan(b);
    assert.deepEqual([(await cancelled(b)).body["error"], (await atStripe(b))[0], month.amount], ["refund_given_up", 3200, await payable(b)], "32.00 went back, and 12.00 was paid outside");
  });

  /** 11.00 was given by hand in place of one that failed, Finance gave that one up with nothing owed, and then the bank turned the refund by hand down too. */
  async function cameBack(name: string, o: { between?: (b: Paid & { refund: string }) => Promise<unknown>; heard?: (b: Paid, fails: () => Promise<unknown>) => Promise<unknown> } = {}) {
    const b = await failed(name);
    ms += DAY;
    const hand = await byHand(b, 1100);
    assert.deepEqual([(await giveUp(b.refund, 0)).status, await row(b.refund), await reported(b.refund)], [200, [0, 0, 1100], []], "premise");
    await o.between?.(b);
    const fails = async () => { ms += DAY; sim.control.settleRefund(hand, "failed"); await hear(); };
    await (o.heard ? o.heard(b, fails) : fails());
    assert.deepEqual((await atStripe(b))[0], 0, "premise: the traveller has nothing");
    return b;
  }

  it("given up because money by hand covered it, and that came back: it is owed again, its charge is held, and Finance decides about it once more", async () => {
    let month: Awaited<ReturnType<typeof plan>> | undefined;
    const b = await cameBack("owed_again", { between: async (x) => { month = await plan(x); assert.equal(month.amount, 2700); } });
    assert.deepEqual([await month!.send(), (await plan(b)).held, paidOut(b)], ["refund_failed", "refund_failed", []]);
    assert.deepEqual([await reported(b.refund), (await repeat(b.refund)).body["error"], (await back(b)).body["error"], amounts(b)], [[["refund_failed_not_repeated", 1100]], "refund_given_up", "refund_given_up", ["1100"]]);
    const [d0] = await decisions(b), same = await giveUp(b.refund, 0), other = await giveUp(b.refund, 1100);
    assert.deepEqual([[same.status, same.body["decisionId"], same.body["replayed"], same.body["owedAgainMinor"]], [other.status, other.body["error"], other.body["decisionId"], other.body["owedAgainMinor"]], (await decisions(b)).length],
      [[200, d0!["id"], true, 1100], [409, "already_given_up", d0!["id"], 1100], 1], "a command that names no decision answers with the one on record, and says what is owed again");
    assert.equal((await giveUp(b.refund, 1100, 1100, fin, randomUUID())).body["error"], "already_given_up", "it names another decision");
    const second = await giveUpAgain(b.refund, 1100), [d1, d2, ...more] = await decisions(b);
    assert.deepEqual([second.status, second.body["decisionId"], second.body["replayed"], more], [200, d2!["id"], false, []]);
    const { owedMinor, paidOutsideMinor, coveredByHandMinor } = d2!["evidence"], { decisionId, ...before_ } = d2!["previous"];
    assert.deepEqual([[owedMinor, paidOutsideMinor, coveredByHandMinor], decisionId, [before_["givenUpMinor"], before_["paidOutsideMinor"], before_["coveredByHandMinor"]]], [[1100, 1100, 0], d1!["id"], [0, 0, 1100]]);
    assert.deepEqual([await row(b.refund), await reported(b.refund), await payable(b)], [[1100, 1100, 0], [], 3800]);
    for (const again of [await giveUp(b.refund, 1100, 1100, fin2), await giveUp(b.refund, 1100, 1100, fin, d1!["id"])]) {
      assert.deepEqual([again.body["decisionId"], again.body["replayed"], (await decisions(b)).length], [d2!["id"], true, 2]);
    }
    assert.equal((await cancelled(b)).httpStatus, 202);
    await hear();
    assert.deepEqual([amounts(b), await atStripe(b), (await plan(b)).amount], [["1100", "3300"], [3300, 600], 900]);
  });

  it("owed again, and support sends it as a new refund: the answer names the old one, which is then given up with nothing paid outside", async () => {
    const b = await cameBack("owed_anew"), anew = await back(b, 1100, "another");
    assert.deepEqual([anew.httpStatus, anew.body["undecidedFailedRefundIds"]], [202, [b.refund]]);
    await hear();
    assert.deepEqual([await reported(b.refund), (await giveUpAgain(b.refund, 1100, 0)).status, await reported(b.refund), (await plan(b)).amount], [[["refund_failed_not_repeated", 1100]], 200, [], 2700]);
    assert.equal((await cancelled(b)).httpStatus, 202);
    await hear();
    assert.deepEqual([amounts(b), await atStripe(b), await payable(b)], [["1100", "1100", "everything"], [4400, 800], 0]);
  });

  for (const when of ["before the sweep comes", "after the sweep took the rescue up"]) it(`owed again ${when}: the sweep sends nothing until Finance has decided, and then the 33.00 that were not paid outside`, async () => {
    const early = when === "before the sweep comes";
    const b = await cameBack("owed_rescue", { between: closeRescue, heard: (x, fails) => (early ? fails() : sweep(x, fails)) });
    await sweep(b);
    assert.deepEqual([await sweep(b), amounts(b)], [["payment_review", false], ["1100"]]);
    assert.equal((await giveUpAgain(b.refund, 1100)).status, 200);
    await sweep(b);
    await sweep(b);
    assert.deepEqual([await sweep(b), amounts(b), (await atStripe(b))[0]], [["payment_review", false], ["1100", "3300"], 3300]);
  });

  it("pressed again with another figure: refused with what is on record, and nothing is changed", async () => {
    const b = await failed("another_figure"), first = await giveUp(b.refund, 1100, 400);
    for (const [owed, outside] of [[1100, 0], [1100, 1100], [0, 0], [700, 400]] as const) {
      const no = await giveUp(b.refund, owed, outside);
      assert.deepEqual([no.status, no.body["error"], no.body["decisionId"], no.body["givenUpMinor"], no.body["paidOutsideMinor"]], [409, "already_given_up", first.body["decisionId"], 1100, 400], `${owed} ${outside}`);
    }
    assert.deepEqual([await row(b.refund), (await decisions(b)).length, (await giveUp(b.refund, 1100, 400)).body["replayed"]], [[1100, 400, 0], 1, true]);
    assert.equal((await cancelled(b)).httpStatus, 202);
    await hear();
    assert.deepEqual([amounts(b), (await atStripe(b))[0]], [["1100", "4000"], 4000], "all but the 4.00 that the traveller was paid outside");
  });

  it("11.00 was given by hand for something else, the payout left, and then ours failed: it is asked for again, and until it arrives its money is nobody's next payout", async () => {
    const x = await paid("hand_for_another");
    await byHand(x, 1100);
    ms += DAY;
    const refund = await made(x, () => back(x, 1100, "later"));
    await payOut(x, 1600);
    await turnDown(x);
    await hear();
    loseReplies(false);
    assert.equal((await repeat(refund)).body["unresolved"], "refund_outcome_unknown");
    transport = sim.transport;
    assert.deepEqual([await payable(x), (await plan(x, 1)).amount], [1100, null], "it is on its way");
    ms += 4 * 60_000;
    assert.deepEqual([(await repeat(refund)).status, amounts(x)], [202, ["1100", "1100"]]);
    await hear();
    // Stripe's total counts the 11.00 that was given by hand, and the figures cannot tell that from one it still counts.
    assert.deepEqual([(await atStripe(x))[0], await payable(x), (await plan(x, 1)).amount, await reported(refund)], [2200, 0, null, [["refund_failed_still_counted", 1100]]]);
  });

  it("any sequence of refunds, failures, money by hand and decisions: the server and the database work out the same, and nothing is owed twice", async () => {
    const b = await paid("figures"), captured = 4400, c = await w.session();
    const rows = async (sql: string, args: unknown[] = []) => (await c.query(sql, args)).rows as Json[];
    /** As the owner, without triggers: what the provider and the API would have written. */
    const write = async (sql: string, args: unknown[]) => { await c.query("SET LOCAL session_replication_role=replica"); await c.query(sql, args); await c.query("SET LOCAL session_replication_role=origin"); };
    try {
      await c.query("BEGIN");
      for (let seed = 1; seed <= 120; seed++) {
        await c.query("SAVEPOINT sequence");
        let n = seed * 7919, made_ = 0;
        const roll = (max: number) => { n = (n * 48_271) % 2_147_483_647; return n % max; }, pick = <T>(xs: readonly T[]): T => xs[roll(xs.length)]!;
        /** What the provider counts: our refunds by id, and those made by hand. */
        const counts = new Map<string, number>(), hand = new Map<string, number>(), story: string[] = [];
        for (let step = 0; step < 14; step++) {
          const at = () => [...counts.values(), ...hand.values()].reduce((sum, m) => sum + m, 0);
          const look = async () => {
            const p = { amountCapturedMinor: captured, amountRefundedMinor: at() }, all = (await rows("SELECT * FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [b.payment])).map(toRefund);
            return { p, all, ours: refundPosition(p, all), last: lastAttempts(all), outside: paidOutsideMinor(all) };
          };
          const { p, all, ours: was, last, outside } = await look(), under = all.filter((r) => r.state === "pending"), amountOf = (r: RefundRecord) => r.amountMinor ?? captured;
          const left = captured - Math.max(p.amountRefundedMinor, all.filter((r) => r.state === "succeeded").reduce((sum, r) => sum + amountOf(r), 0)) - outside;
          const set = (id: string, state: string, amount?: number) => write("UPDATE public.rent_buddy_payment_refunds SET state=$2, amount_minor=coalesce($3,amount_minor) WHERE id=$1", [id, state, amount ?? null]);
          const ask = async (key: string, amount: number | null) => {
            const id = randomUUID(), state = pick(["succeeded", "pending"]), minor = amount ?? captured - p.amountRefundedMinor;
            await write("INSERT INTO public.rent_buddy_payment_refunds(id,booking_payment_id,provider,idempotency_key,refund_ref,state,reason,amount_minor,currency,refund_platform_fee,requested_by_role) VALUES($1,$2,'stripe',$3,$4,$5,'support_decision',$6,'USD',true,'admin')",
              [id, b.payment, key, `re_${id}`, state, state === "succeeded" ? minor : amount]);
            if (state === "succeeded") counts.set(id, minor);
            story.push(`${key.split(":").slice(2).join(":")} ${amount} ${state}`);
          };
          let gaveUp: { owed: number; outside: number; alone: boolean } | null = null;
          const move = roll(8), failing = last.filter((r) => r.state === "failed");
          if (move <= 1 && !under.length && left > 0) {
            const everything = roll(3) === 0 && !fullRefundGivenUp(all), key = `rab-refund:${b.payment}:${everything ? `${pick(["provider_cancelled", "service_unavailable"])}:full` : `support_decision:req:${++made_}`}`;
            if (!all.some((r) => r.idempotencyKey === key)) await ask(key, everything ? (outside ? left : null) : Math.min(left, pick([400, 1100, 2200, 3300])));
          } else if (move === 2 && under.length) {
            const r = under[0]!, arrives = roll(2) === 0, minor = r.amountMinor ?? captured - p.amountRefundedMinor;
            await set(r.id, arrives ? "succeeded" : "failed", minor);
            if (arrives) counts.set(r.id, minor);
            story.push(arrives ? "arrives" : "fails on its way");
          } else if (move === 3 && all.some((r) => r.state === "succeeded")) {
            const r = pick(all.filter((x) => x.state === "succeeded")), still = roll(3) === 0;
            await set(r.id, "failed");
            if (!still) counts.delete(r.id);
            story.push(`${amountOf(r)} fails${still ? " and is still counted" : ""}`);
          } else if (move === 4 && !under.length && failing.some((r) => !r.notRepeatedBy && amountOf(r) <= left)) {
            const r = pick(failing.filter((x) => !x.notRepeatedBy && amountOf(x) <= left)), { request, n: attempt } = attemptOf(r.idempotencyKey);
            await ask(`${request}:again:${attempt + 1}`, r.amountMinor);
          } else if (move === 5) {
            const back_ = [...hand.keys(), ...[...counts.keys()].filter((id) => all.find((r) => r.id === id)!.state === "failed")], room = captured - p.amountRefundedMinor - outside - under.reduce((sum, r) => sum + amountOf(r), 0), minor = pick([300, 1100, 1700]);
            if (back_.length && roll(2)) { const id = pick(back_); hand.delete(id); counts.delete(id); story.push("money comes back"); }
            else if (minor <= room) { hand.set(randomUUID(), minor); story.push(`${minor} by hand`); }
          } else if (move >= 6 && failing.length) {
            const r = pick(failing), owed = r.notRepeatedBy ? Math.min(r.givenUpByHandMinor!, was.againMinor) : Math.min(amountOf(r), was.openMinor);
            if (!r.notRepeatedBy || owed > 0) {
              // Nobody pays the traveller outside the provider while another refund is on its way (the guide says so).
              gaveUp = { owed, outside: under.length ? 0 : pick([0, owed, Math.floor(owed / 2)]), alone: last.reduce((sum, x) => sum + (x.notRepeatedBy ? x.givenUpByHandMinor! : amountOf(x)), 0) <= captured - outside };
              const [{ answer }] = await rows("SELECT public.rab_close_failed_refund($1,$2,$3,$4,$5,$6) AS answer", [fin, r.id, owed, gaveUp.outside, WHY, r.notRepeatedBy]) as [Json];
              story.push(`${amountOf(r)} given up: ${owed}, ${gaveUp.outside} outside`);
              assert.equal(answer["replayed"], false, `${JSON.stringify(answer)} after ${story.join(", ")}`);
            }
          }
          const refunded = at();
          await write("UPDATE public.rent_buddy_booking_payments SET amount_refunded_minor=$2::bigint, state=CASE $2::bigint WHEN 0 THEN 'succeeded' WHEN amount_captured_minor THEN 'refunded' ELSE 'partially_refunded' END WHERE id=$1", [b.payment, refunded]);
          const { all: now, ours, outside: paidOutside } = await look(), tell_ = `seed ${seed}: ${story.join(", ")}`;
          const [theirs] = await rows("SELECT x.owed_minor::int AS \"owedMinor\", x.open_minor::int AS \"openMinor\", x.again_minor::int AS \"againMinor\", x.unexplained_minor::int AS \"unexplainedMinor\", x.unclear_minor::int AS \"unclearMinor\" FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_refund_position(p) x WHERE p.id=$1", [b.payment]);
          assert.deepEqual(ours, theirs, tell_);
          assert.ok(ours.owedMinor >= 0 && ours.owedMinor <= Math.max(0, captured - paidOutside - refunded), `${ours.owedMinor} owed, ${tell_}`);
          assert.ok(refunded + paidOutside <= captured, `the traveller has ${refunded + paidOutside}, ${tell_}`);
          const waits = undecidedFailures({ ...p, amountRefundedMinor: refunded }, now).length > 0 || fullRefundGivenUp(now) || (paidOutside > 0 && captured - refunded <= paidOutside);
          const [{ stands }] = await rows("SELECT public.rab_rescue_finance_state(x) AS stands FROM public.rent_buddy_bookings x WHERE id=$1", [b.booking]) as [Json];
          assert.equal(stands, refunded === captured ? (now.some((r) => r.state === "pending") ? stands : "refunded") : now.some((r) => r.state === "pending") ? "requested" : waits ? "payment_review" : now.some((r) => r.state === "succeeded") ? "requested" : "reconcile", tell_);
          if (gaveUp) {
            const fell = was.owedMinor - ours.owedMinor;
            // Another refund that asks for the same money still owes it.
            assert.ok(gaveUp.alone ? fell === gaveUp.owed : fell >= gaveUp.outside && fell <= gaveUp.owed, `${fell} less is owed, ${tell_}`);
          }
        }
        await c.query("ROLLBACK TO SAVEPOINT sequence");
      }
    } finally { await c.query("ROLLBACK"); await c.end(); }
  });

  // ── 15. stopped and asked again, reports that are late, and clocks that differ ─

  const support = (b: Paid, requestKey: string, amountMinor = 1100, by = one) =>
    requestBookingRefund(by.deps, { bookingId: b.booking, actorUserId: w.id.admin, actorIsAdmin: true, trigger: "support_decision", amountMinor, requestKey });
  /** Stripe answers the next refund with `status` and makes none. */
  async function turnedAway<T>(ask: () => Promise<T>, status = 400): Promise<T> {
    transport = async (r) => (r.method === "POST" && r.path === "/v1/refunds" ? { status, body: status === 400 ? { error: { type: "invalid_request_error", code: "insufficient_funds" } } : null } as StripeResponse : sim.transport(r));
    const answer = await ask();
    transport = sim.transport;
    return answer;
  }
  const failsAtTheBank = (b: Paid) => refunds(b).then((all) => turnDown(b, {}, "failed", all.findIndex((r) => r["state"] === "succeeded"))).then(() => hear());
  const theFailed = async (b: Paid) => (await refunds(b)).find((r) => r["state"] === "failed")!["id"] as string;
  /** The booking is cancelled, with the clock of this suite, and what the report says it still holds. */
  const cancelBooking = async (b: Paid) => { await w.db.query("BEGIN"); await w.db.query("SET LOCAL session_replication_role=replica"); await w.db.query("UPDATE public.rent_buddy_bookings SET status='cancelled', cancelled_at=$2, completed_at=NULL WHERE id=$1", [b.booking, new Date(ms)]); await w.db.query("COMMIT"); };
  const stillHeld = async (b: Paid) => (await w.all<Finding>(UNRESOLVED)).filter((f) => f.finding === "cancelled_booking_paid" && f.record === b.payment).map((f) => Number(f.minor));

  for (const [late, press, left] of [["the one by hand", null, 2200], ["our own", "a cancellation", 1100], ["our own", "support's 22.00", 1100]] as const) it(`the traveller was paid 11.00 outside and 11.00 by hand, and Stripe's report of ${late} is late: ${press ?? "a cancellation"} never sends more than is left`, async () => {
    const b = await failed("late_report");
    assert.equal((await giveUp(b.refund, 1100)).status, 200);
    ms += DAY;
    if (press) {
      await byHand(b, 1100);
      ms += DAY;
      assert.equal((await support(b, "second")).httpStatus, 202);
    } else { sim.control.refundByHand(b.intent, 1100); ms += 10 * 60_000; }
    const ask = () => (press === "support's 22.00" ? support(b, "third", 2200) : cancelled(b)), first = await ask();
    assert.deepEqual([first.httpStatus, first.body["leftMinor"]], press === null ? [503, undefined] : press === "a cancellation" ? [202, undefined] : [409, 1100]);
    await hear();
    if (!press) assert.equal((await ask()).httpStatus, 202, "once that is heard");
    await hear();
    assert.equal((await atStripe(b))[0], press === "support's 22.00" ? 2200 : 3300);
    assert.equal(amounts(b).at(-1), String(press === "support's 22.00" ? 1100 : left));
  });

  for (const how of ["Stripe refused it once", "another refund asked for at the same moment stopped it"]) it(`a closed rescue's refund: ${how}, and then less is left: the sweep gives the rest back`, async () => {
    const refusedOnce = how === "Stripe refused it once", part = refusedOnce ? 1100 : 400, b = await paid("rescue_stopped");
    await closeRescue(b);
    if (refusedOnce) {
      await made(b, () => support(b, "part", part));
      await turnedAway(() => sweep(b));
    } else {
      const met: Array<() => void> = [], all = () => new Promise<void>((go) => { met.push(go); if (met.length === 2) for (const f of met.splice(0)) f(); });
      const undo = [one, two].map((by) => {
        const store = by.deps.store as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>, insert = store["insertRefund"]!, update = store["updateRefund"]!;
        store["insertRefund"] = async (...a) => { await all(); const r = await insert(...a); await all(); return r; };
        // Neither gives way before both have seen the other.
        let seen = false;
        store["updateRefund"] = async (...a) => { if (!seen) { seen = true; await all(); } return update(...a); };
        return () => { store["insertRefund"] = insert; store["updateRefund"] = update; };
      });
      const [, other] = await Promise.all([sweep(b), support(b, "part", part, two)]);
      for (const f of undo) f();
      assert.deepEqual([other.body["error"], await states(b)], ["refund_in_progress", ["refused", "refused"]], "premise");
      await made(b, () => support(b, "part", part));
    }
    await failsAtTheBank(b);
    assert.equal((await giveUp(await theFailed(b), part)).status, 200);
    for (let n = 0; n < 4; n++) { ms += DAY; await sweep(b); }
    assert.deepEqual([(await atStripe(b))[0], await sweep(b)], [4400 - part, ["payment_review", false]]);
  });

  it("a person's cancellation that Stripe refused once goes out for what is left by then, and asking often records nothing new", async () => {
    const b = await failed("person_stopped");
    for (let n = 0; n < 3; n++) { ms += DAY; assert.equal((await turnedAway(() => cancelled(b))).httpStatus, 422); }
    const rows = (await refunds(b)).length;
    assert.equal((await giveUp(b.refund, 1100)).status, 200);
    assert.deepEqual([rows, (await cancelled(b)).httpStatus, amounts(b).at(-1)], [2, 202, "3300"]);
    await hear();
    assert.deepEqual(await atStripe(b), [3300, 600]);
  });

  it("a cancelled booking stays in the report with what it still holds until support or Finance has decided", async () => {
    const part = await paid("held_part"), refused = await paid("held_refused"), over = await failed("held_given_up"), none = await paid("held_none"), decided = await paid("held_decided");
    for (const b of [part, refused]) await made(b, () => back(b));
    assert.equal((await giveUp(over.refund, 1100)).status, 200);
    ms += DAY;
    for (const b of [part, refused, over, none, decided]) await cancelBooking(b);
    assert.equal((await turnedAway(() => cancelled(refused))).httpStatus, 422);
    assert.deepEqual(await Promise.all([part, refused, over, none, decided].map(stillHeld)), [[3300], [3300], [3300], [4400], [4400]]);
    ms += DAY;
    assert.equal((await support(decided, "what goes back", 1100)).httpStatus, 202);
    assert.equal((await cancelled(refused)).httpStatus, 202);
    assert.deepEqual([await stillHeld(decided), await stillHeld(refused)], [[], []], "decided, and on its way");
  });

  for (const then of ["is repeated", "is given up"] as const) it(`Stripe refused one 11.00, another was made and failed, and the first is pressed again: the other ${then}, and the traveller has 11.00 once with 2.00 of the fee`, async () => {
    const b = await paid("refused_then_again");
    assert.equal((await turnedAway(() => support(b, "a"))).httpStatus, 422);
    ms += DAY;
    assert.equal((await support(b, "b")).httpStatus, 202);
    await hear();
    await failsAtTheBank(b);
    ms += DAY;
    const other = await theFailed(b), again = await support(b, "a");
    assert.deepEqual([again.httpStatus, again.body["undecidedFailedRefundIds"], asked(b).at(-1)!.formMap["refund_application_fee"]], [202, [other], "false"], "the fee went back with the one that failed");
    await hear();
    ms += DAY;
    const r = then === "is repeated" ? await repeat(other) : await giveUp(other, 1100, 0);
    assert.deepEqual([r.status, r.body["error"]], then === "is repeated" ? [409, "refunded_anew"] : [200, undefined]);
    assert.deepEqual([await atStripe(b), await payable(b)], [[1100, 200], 2700]);
  });

  it("Stripe refused one 11.00 and support made another: the first, pressed again, is not sent, and a new request is", async () => {
    const b = await paid("refused_replaced");
    assert.equal((await turnedAway(() => support(b, "first"))).httpStatus, 422);
    ms += DAY;
    const second = await support(b, "second");
    await hear();
    ms += DAY;
    const no = await support(b, "first");
    assert.deepEqual([no.httpStatus, no.body["error"], no.body["otherRefundId"], /Finance/.test(String(no.body["message"]))], [409, "refunded_anew", second.body["refundId"], false], "nobody has to give it up");
    assert.deepEqual([(await support(b, "third")).httpStatus, amounts(b)], [202, ["1100", "1100"]], "the second and the third");
  });

  it("another server's clock is slow: a refund made there in place of one that failed is still seen as that", async () => {
    const b = await failed("slow_clock");
    slow = -61_000;
    ms += 60_000;
    assert.equal((await support(b, "in its place", 1100, two)).httpStatus, 202);
    await hear();
    ms += 60_000;
    assert.deepEqual([(await repeat(b.refund)).body["error"], (await atStripe(b))[0]], ["refunded_anew", 1100]);
  });

  for (const stopped of ["Stripe turned it away for now", "the process stopped before it was sent"]) it(`another server's clock is fast, and ${stopped}: money given by hand 30 s later is still seen as given since`, async () => {
    const b = await paid("fast_clock");
    slow = 90_000;
    if (stopped === "Stripe turned it away for now") assert.equal((await turnedAway(() => support(b, "refund", 1100, two), 429)).httpStatus, 503);
    else {
      const store = two.deps.store as unknown as Record<string, unknown>, update = store["updateRefund"];
      store["updateRefund"] = async () => { throw new Error("the process stops"); };
      await assert.rejects(support(b, "refund", 1100, two));
      store["updateRefund"] = update;
    }
    assert.deepEqual(await states(b), ["requested"], "premise");
    ms += 30_000;
    const ref = await byHand(b, 1100);
    ms += 30_000;
    assert.equal((await support(b, "refund", 1100, two)).httpStatus, 503);
    const [{ id }] = await refunds(b) as [Json], settled = await reconcileRefund(one.deps, one.finance, { refundId: id, operatorUserId: fin, reason: WHY, reference: ref });
    assert.deepEqual([(await atStripe(b))[0], settled.httpStatus, settled.body["outcome"]], [1100, 200, "made"], "Finance names the one by hand");
  });

  it("nobody heard that it failed, support made another, and Finance reads the failure from Stripe: when it failed is not known, so it is not sent beside the other", async () => {
    const b = await paid("failure_read");
    assert.equal((await support(b, "first")).httpStatus, 202);
    await hear();
    const [{ id, refund_ref }] = await refunds(b) as [Json];
    ms += 3600_000;
    sim.control.settleRefund(refund_ref, "failed");
    sim.control.deliveries(); // lost
    ms += 3600_000;
    assert.equal((await support(b, "in its place")).httpStatus, 202);
    const answers = [], told = sim.control.deliveries();
    for (const d of told) answers.push((await tell(d)).httpStatus);
    assert.deepEqual([answers.includes(503), await atStripe(b)], [true, [1100, 200]], "its fee waits: less is back at Stripe than our books say");
    ms = Date.now();
    const read = await reconcileRefund(one.deps, one.finance, { refundId: id, operatorUserId: fin, reason: WHY });
    assert.deepEqual([read.httpStatus, read.body["outcome"]], [200, "failed"], JSON.stringify(read.body));
    assert.deepEqual([(await repeat(id)).body["error"], (await atStripe(b))[0]], ["refunded_anew", 1100]);
    await hear(told);
    assert.deepEqual(await atStripe(b), [1100, 200]);
  });

  it("the report of a failure came before that of the refund, and the charge could not be read then: asked for again, the fee goes back once", async () => {
    const b = await paid("fee_unread");
    assert.equal((await support(b, "refund")).httpStatus, 202);
    const late = sim.control.deliveries();
    ms += 3_600_000;
    sim.control.settleRefund((await refunds(b))[0]!["refund_ref"], "failed");
    const [failure] = sim.control.deliveries();
    breakRead("/v1/payment_intents/", 2, null);
    assert.equal((await tell(failure!)).httpStatus, 503);
    breakRead("/v1/payment_intents/", 2, null);
    const again = await repeat((await refunds(b))[0]!["id"]);
    transport = sim.transport;
    assert.equal(again.status, 202, JSON.stringify([again.body, amounts(b), await atStripe(b), await charge(b), await states(b)]));
    assert.equal(asked(b).at(-1)!.formMap["refund_application_fee"], "false", "Stripe could not say what is back");
    await hear([...late, failure!]);
    await hear();
    assert.deepEqual([await atStripe(b), await payable(b)], [[1100, 200], 2700]);
  });

  for (const heard of [true, false]) it(`11.00 was given by hand, a cancellation returned the rest with the whole fee, and then the 11.00 by hand failed${heard ? "" : ", which nobody has heard yet"}: no more of the fee goes back when support sends it`, async () => {
    const b = await paid("hand_fee_twice"), hand = await byHand(b, 1100);
    ms += DAY;
    assert.equal((await cancelled(b)).httpStatus, 202);
    await hear();
    assert.deepEqual(await atStripe(b), [4400, 800], "premise");
    ms += DAY;
    sim.control.settleRefund(hand, "failed");
    const late = sim.control.deliveries();
    if (heard) await hear(late);
    const anew = await support(b, "ours", 400);
    if (!heard) return assert.deepEqual([anew.httpStatus, anew.body["error"], await atStripe(b)], [409, "nothing_to_refund", [3300, 800]], "by the books everything is back");
    assert.deepEqual([anew.httpStatus, asked(b).at(-1)!.formMap["refund_application_fee"]], [202, "false"], JSON.stringify(anew.body));
    await hear();
    assert.deepEqual([await atStripe(b), (await charge(b))["refunded"], (await charge(b))["fee_back"]], [[3700, 800], 3700, 800]);
  });

  for (const [minor, what] of [[400, "a small one"], [2200, "one for all that is left by our books"]] as const) it(`support's 22.00 failed with its 4.00 of the fee returned, and nobody heard that yet: the next refund, ${what}, asks Stripe what is back and returns no more`, async () => {
    const b = await paid("unheard_fee");
    assert.equal((await support(b, "first", 2200)).httpStatus, 202);
    await hear();
    ms += DAY;
    sim.control.settleRefund((await refunds(b))[0]!["refund_ref"], "failed");
    const late = sim.control.deliveries();
    assert.deepEqual([await states(b), await atStripe(b)], [["succeeded"], [0, 400]], "premise: our books do not know");
    assert.equal((await support(b, "second", minor)).httpStatus, 202);
    for (const d of sim.control.deliveries()) await tell(d); // before the failure is heard, and more than once
    assert.deepEqual([asked(b).at(-1)!.formMap["refund_application_fee"], await atStripe(b)], ["false", [minor, 400]]);
    await hear(late);
    await hear();
    assert.deepEqual([await atStripe(b), (await charge(b))["fee_back"]], [[minor, 400], 400]);
  });

  it("Finance gave one up as paid outside and never got the answer, and money by hand came back: the same command counts that payment once", async () => {
    const b = await failed("answer_lost", { amount: 2200 });
    ms += DAY;
    const hand = await byHand(b, 1100);
    assert.equal((await giveUp(b.refund, 1100)).status, 200);
    ms += DAY;
    sim.control.settleRefund(hand, "failed");
    await hear();
    const again = await giveUp(b.refund, 1100);
    assert.deepEqual([again.body["replayed"], again.body["owedAgainMinor"], await row(b.refund), await reported(b.refund)], [true, 1100, [1100, 1100, 1100], [["refund_failed_not_repeated", 1100]]]);
    assert.deepEqual([(await giveUpAgain(b.refund, 1100, 0)).status, await row(b.refund), await reported(b.refund)], [200, [2200, 1100, 0], []]);
  });
});
