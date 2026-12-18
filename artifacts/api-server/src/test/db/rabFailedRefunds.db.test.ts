/**
 * rabFailedRefunds.db.test.ts: a Buddy refund that fails after Stripe took it, and Stripe reports that get lost
 * (migration 4393, services/payments/bookingPayments/failedRefunds.ts, refunds.ts, webhookProcessor.ts).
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

import { _setTestServiceClient } from "../../lib/supabase.ts";
import { createRentABuddyPaymentsRouter } from "../../routes/rentABuddyPayments.ts";
import { confirmBookingPayment, startBookingCheckout } from "../../services/payments/bookingPayments/checkout.ts";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.ts";
import { executePlannedPayouts, planMonthlyPayouts } from "../../services/payments/bookingPayments/payouts.ts";
import { startRecipientOnboarding } from "../../services/payments/bookingPayments/recipients.ts";
import { reconcileRefund, supabaseRefundFinance } from "../../services/payments/bookingPayments/refundReconciliation.ts";
import { requestBookingRefund } from "../../services/payments/bookingPayments/refunds.ts";
import { supabaseBookingPaymentStore } from "../../services/payments/bookingPayments/supabaseStore.ts";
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
  let w: World, sim: StripeSimulator, ms = 0, days = 2, fin: string, fin2: string, exAdmin: string;
  let transport: (r: StripeRequest) => Promise<StripeResponse>;
  const signedIn: Record<string, string> = {};
  /** Payments that a case has already failed for. They stay wrong, and the cases after it are not to blame. */
  const blamed = new Set<string>();

  /** An API worker with a store client, connections, a provider adapter and routes of its own. */
  async function startWorker() {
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
      provider: enforcePaymentPolicy(guardPaymentProvider(createStripeConnectProvider({ env: ENV, nowMs: () => ms, transport: (r) => transport(r) }), () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax }),
      tax, store: supabaseBookingPaymentStore(bridge.client), ledger: paymentLedgerAdapter(bridge.client), paymentsOperational: () => ({ operational: true, reason: "ok" }),
      bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified", newId: randomUUID, now: () => new Date(ms),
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
    two = await startWorker();
    _setTestServiceClient(one.bridge.client);
    fin = await person("fin_one", "admin", true);
    fin2 = await person("fin_two", "admin", true);
    exAdmin = await person("fin_not_admin", "user", true);
    for (const id of [w.id.admin, w.id.ana]) signedIn[id] = id;
  });
  after(async () => { _setTestServiceClient(null as never); await one?.stop(); await two?.stop(); await w?.close(); });
  beforeEach(() => { ms = Math.floor(Date.now() / 1000) * 1000 + 700; transport = sim.transport; });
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
  /** The bank turns the newest refund of this charge down, three days after Stripe took it. */
  async function turnDown(b: Paid, opts: { lowersCharge?: boolean } = {}, ended: "failed" | "canceled" = "failed") {
    ms += 3 * DAY;
    sim.control.settleRefund((await refunds(b)).at(-1)!["refund_ref"], ended, opts);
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
  const giveUp = (refund: string, amountMinor: number, as = fin) => post(as, refund, "give-up", { amountMinor, reason: WHY });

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
  function breakRead(path: string, nth: number, answer: StripeResponse | null) {
    let seen = 0;
    transport = async (r) => {
      if (r.method !== "GET" || !r.path.startsWith(path) || ++seen !== nth) return sim.transport(r);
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
    const first = await giveUp(b.refund, owed), again = await giveUp(b.refund, owed, fin2);
    const [d, ...more] = await decisions(b);
    const said = { refundId: b.refund, decisionId: d!["id"], state: "failed", currency: "USD" };
    assert.deepEqual([first.status, first.body, again.status, { releasedMinor: owed, ...again.body }], [200, { ...said, releasedMinor: owed, replayed: false }, 200, { ...said, releasedMinor: owed, replayed: true }]);
    assert.deepEqual([more, d!["kind"], d!["refund_id"], d!["operator_id"], d!["reason"], d!["currency"], d!["amount"]], [[], "refund_not_repeated", b.refund, fin, WHY, "USD", 0]);
    assert.ok(d!["recorded_at"] >= from && d!["recorded_at"] <= await w.one<Date>("SELECT clock_timestamp()"), "in the database's own time, which is not the API server's here");
    assert.deepEqual(d!["evidence"], { owedMinor: owed, refundRef: stood!["refund_ref"], provider: "stripe" });
    const { updatedAt, ...previous } = d!["previous"];
    assert.deepEqual([previous, Date.parse(updatedAt)], [{ state: "failed", amountMinor: 1100, capturedMinor: 4400, refundedMinor: lowersCharge ? byHand : 1100 }, stood!["updated_at"].getTime()]);
    // Nothing is sent for it any more, and nothing is left to report.
    assert.deepEqual([(await repeat(b.refund)).body["error"], (await back(b)).body["error"], asked(b).length, await reported(b.refund)], ["refund_given_up", "refund_given_up", 1, []]);
    await payOut(b, payout);
    assert.deepEqual([paidOut(b), await payable(b)], [[payout], 0]);
  });

  it("given up after the payout had left: the next month pays out what came back", async () => {
    const b = await failed("given_up_late", { between: (x) => payOut(x, 2700) });
    assert.equal((await giveUp(b.refund, 1100)).status, 200);
    await payOut(b, 1100, 1);
    assert.deepEqual([paidOut(b), await payable(b)], [[2700, 1100], 0]);
  });

  it("two operators give it up at the same moment: one decision, and both are told of it", async () => {
    const b = await failed("two_operators"), lock = await pause(w.db, "rent_buddy_booking_payments", b.payment);
    const both = Promise.all([giveUp(b.refund, 1100, fin), giveUp(b.refund, 1100, fin2)]);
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
    for (const sql of [`UPDATE ${refund("NULL")} WHERE id='${b.refund}'`, `UPDATE ${refund(lit(kept!["id"]))} WHERE id='${other.refund}'`]) assert.equal(await as("service_role", sql), "RB409", sql);
    assert.deepEqual([await decisions(b), await w.one("SELECT public.rab_close_failed_refund($1,$2,1100,$3)", [w.id.admin, other.refund, WHY]), await decisions(other)], [[kept], { refused: "not_a_finance_operator" }, []]);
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
    const b = await failed("who"), body = { amountMinor: 1100, reason: WHY, operatorUserId: fin, operator: fin, p_operator: fin, userId: fin, role: "admin" }, before_ = sim.requests.length;
    for (const what of ["repeat", "give-up"] as const) assert.deepEqual([(await post(null, b.refund, what, body)).status, (await post(w.id.ana, b.refund, what, body)).status, (await post(exAdmin, b.refund, what, body)).status], [401, 403, 403], what);
    const admin = await post(w.id.admin, b.refund, "give-up", body);
    assert.deepEqual([admin.status, admin.body["error"]], [403, "not_a_finance_operator"]);
    await w.db.query("UPDATE public.rab_finance_operators SET revoked_at=now() WHERE user_id=$1", [fin2]);
    assert.equal((await post(fin2, b.refund, "give-up", body)).status, 403, "one whose permission was taken away");
    await w.db.query("UPDATE public.rab_finance_operators SET revoked_at=null WHERE user_id=$1", [fin2]);
    for (const over of [{ reason: undefined }, { reason: " no " }, { amountMinor: undefined }, { amountMinor: "1100" }, { amountMinor: -1 }, { amountMinor: 11.5 }]) assert.equal((await post(fin, b.refund, "give-up", { ...body, ...over })).status, 400, JSON.stringify(over));
    for (const what of ["repeat", "give-up"] as const) assert.deepEqual([(await post(fin, "not-an-id", what, body)).status, (await post(fin, randomUUID(), what, body)).status], [400, 404], what);
    assert.deepEqual([sim.requests.length, await states(b), await decisions(b)], [before_, ["failed"], []], "nothing was read, sent or changed");
    // What the body says of the refund itself is not read either: it goes out on the terms that were decided.
    assert.deepEqual([(await post(w.id.admin, b.refund, "repeat", { amountMinor: 1, reason: "x" })).status, asked(b).map((r) => r.formMap["amount"])], [202, ["1100", "1100"]]);
    const c = await failed("who_operator"), d = await failed("who_gives_up");
    assert.deepEqual([(await post(fin, c.refund, "repeat")).status, asked(c).length], [202, 2]);
    assert.deepEqual([(await post(fin, d.refund, "give-up", { ...body, operatorUserId: fin2 })).status, (await decisions(d)).map((x) => x["operator_id"])], [200, [fin]]);
  });
});
