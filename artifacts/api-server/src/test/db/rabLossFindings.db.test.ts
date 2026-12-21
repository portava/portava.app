/**
 * rabLossFindings.db.test.ts: what a review found wrong about lost Buddy disputes, and what each of those must do now
 * (migration 4393, services/payments/bookingPayments/{disputeReconciliation,webhookProcessor,lossShare}.ts).
 *
 *   Ana pays a Buddy USD 44.00. Portava's fee is 8.00 (4.00 commission, 4.00 tax), so 36.00 is the Buddy's. A dispute lost
 *   for all of it costs the Buddy 36.00 and Portava 8.00; one lost for half, 18.00 and 4.00.
 *
 * The real Stripe adapter, production store, journal and worker, on the migrated schema in a database of this suite's own.
 * Stripe is the local simulator (helpers/stripeSimulator.ts), which is not Stripe. Every amount below was worked out by hand
 * and is read back from the database and from what the simulator was asked, never from an answer alone. After every case the
 * journal still adds up, every balance is its entries, and every payment agrees with the journal.
 *
 * Synthetic people and integer minor units. Skips without LOCAL_DB_URL exactly as the other db tests do.
 */
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as rest } from "node:timers/promises";
import pg from "pg";

import { _setTestServiceClient } from "../../lib/supabase.ts";
import { confirmBookingPayment, startBookingCheckout } from "../../services/payments/bookingPayments/checkout.ts";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import { readDebt, settleDispute, supabaseDisputeFinance, writeOffDebt, writeOffFareLoss, type DisputeFinance } from "../../services/payments/bookingPayments/disputeReconciliation.ts";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.ts";
import { lossShareOf } from "../../services/payments/bookingPayments/paymentWrite.ts";
import { executePlannedPayouts, planMonthlyPayouts } from "../../services/payments/bookingPayments/payouts.ts";
import { startRecipientOnboarding } from "../../services/payments/bookingPayments/recipients.ts";
import { requestBookingRefund, settleReviewedSegment } from "../../services/payments/bookingPayments/refunds.ts";
import { supabaseBookingPaymentStore } from "../../services/payments/bookingPayments/supabaseStore.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import { guardPaymentProvider, type WebhookDelivery } from "../../services/payments/PaymentProvider.ts";
import { enforcePaymentPolicy } from "../../services/payments/providerRegistry.ts";
import { STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV, createStripeConnectProvider, type StripeTransport } from "../../services/payments/StripeConnectProvider.ts";
import { createFakeTaxProvider } from "../../services/payments/TaxProvider.ts";
import { recoverFareChargebacks } from "../../services/payments/trailFareAuthority.ts";
import { UNRESOLVED, pause, reversalSql } from "../helpers/disputeFixture.ts";
import { createStripeSimulator, type StripeSimulator } from "../helpers/stripeSimulator.ts";
import { HAVE_DB, currentDatabaseUrl } from "./localDb.ts";
import { paidChangeWorld, type World } from "./paidChangeWorld.ts";
import { lit, makeBridge, type BridgeEngine } from "./postgrestSqlBridge.ts";

type Json = Record<string, any>;
const ENV = { STRIPE_SECRET_KEY: "sk_test_local_only", STRIPE_WEBHOOK_SECRET: "whsec_platform_stub", STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_connect_stub",
  [STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV]: "express_platform_liable" } as unknown as NodeJS.ProcessEnv;
const WHY = "Stripe dashboard checked, case 4393";
const WHOLE = 4400, HALF = 2200, NET = 3600;
const GUIDE = readFileSync(new URL("../../scripts/finance-disputes.md", import.meta.url), "utf8");
const isFeeReturn = (r: { readonly method: string; readonly path: string }) => r.method === "POST" && r.path.startsWith("/v1/application_fees/");

describe("Lost Buddy disputes: what Finance settles and what it writes off", { skip: !HAVE_DB }, () => {
  let w: World, pool: pg.Pool, sim: StripeSimulator, deps: PaymentSliceDeps, finance: DisputeFinance, bridge: ReturnType<typeof makeBridge>;
  let fin: string, asked = 0, days = 2;
  /** What becomes of a request to give Portava's fee back: "lost" never arrives and may be tried again, "refused" is final. */
  let feeReturns: "done" | "lost" | "refused" = "done";
  /** The code of every request the database refused in this case. */
  let refusals: string[] = [];
  /** Stripe's and the API's clock, when a case stops it. */
  let stopped: number | null = null;
  const nowMs = () => stopped ?? Date.now();
  /** Stops it this many milliseconds into the next second. */
  const stopAt = (ms: number) => { stopped = (Math.floor(Date.now() / 1000) + 1) * 1000 + ms; };
  const seconds = (later = 0) => Math.floor(nowMs() / 1000) + later;

  async function person(handle: string, role = "user") {
    const id = randomUUID(), tag = `${handle}_${id.slice(0, 8)}`;
    await w.db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [id, `${tag}@local.test`]);
    await w.db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,$2,$3,$4)", [id, tag, handle, role]);
    return id;
  }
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
        } catch (e) { refusals.push((e as Json)["code"]); await c.query("ROLLBACK"); throw e; } finally { c.release(); }
      },
    };
    bridge = makeBridge(engine, { url: "https://loss-findings.invalid", tokens: () => ({}) });
    _setTestServiceClient(bridge.client);
    sim = createStripeSimulator({ env: ENV, nowMs });
    // Portava's revenue account sorts before every other one, so a posting that names it takes it first (J).
    await w.db.query("INSERT INTO public.payment_parties(kind,label) VALUES('platform','portava') ON CONFLICT DO NOTHING");
    await w.db.query(`INSERT INTO public.payment_accounts(id,owner_kind,owner_id,account_type,currency,livemode)
      SELECT '00000000-0000-4000-8000-000000000001','platform',id,'platform_revenue','USD',false FROM public.payment_parties WHERE kind='platform' AND label='portava'`);
    fin = await person("fin", "admin");
    await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [fin]);
  });
  after(async () => { _setTestServiceClient(null as never); await pool?.end(); await w?.close(); });

  const beforeCase = () => {
    stopped = null;
    feeReturns = "done";
    asked = sim.requests.length;
    refusals = [];
    const transport: StripeTransport = async (r) => {
      if (feeReturns === "done" || !isFeeReturn(r)) return sim.transport(r);
      if (feeReturns === "lost") throw new Error("socket hang up (stub)");
      return { status: 400, body: { error: { type: "invalid_request_error", message: "(stub)" } } };
    };
    const tax = createFakeTaxProvider();
    deps = {
      provider: enforcePaymentPolicy(guardPaymentProvider(createStripeConnectProvider({ env: ENV, transport, nowMs }), () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax }),
      tax, store: supabaseBookingPaymentStore(bridge.client), ledger: paymentLedgerAdapter(bridge.client), paymentsOperational: () => ({ operational: true, reason: "ok" }),
      bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified", newId: randomUUID, now: () => new Date(nowMs()),
    } as unknown as PaymentSliceDeps;
    finance = supabaseDisputeFinance(bridge.client);
  };
  beforeEach(beforeCase);
  afterEach(async () => {
    assert.deepEqual([sim.violations, bridge.unmodelled.splice(0)], [[], []]);
    assert.deepEqual(await w.all("SELECT currency, sum(amount_minor)::int AS sum FROM public.payment_ledger_entries GROUP BY 1 HAVING sum(amount_minor)<>0"), [], "the journal adds up");
    assert.deepEqual(await w.all(`SELECT b.account_id FROM public.payment_account_balances b LEFT JOIN (SELECT account_id, sum(amount_minor) AS minor FROM public.payment_ledger_entries GROUP BY 1) e USING (account_id)
      WHERE b.balance_minor IS DISTINCT FROM coalesce(e.minor,0)`), [], "every balance is its entries");
    assert.deepEqual(await w.all("SELECT * FROM public.rab_loss_findings() WHERE finding='journal_differs_from_payment'"), [], "every payment agrees with the journal");
    assert.deepEqual(await w.all("SELECT id, amount_minor, settled FROM public.rent_buddy_monthly_payouts WHERE settled IS NOT NULL AND amount_minor<>(SELECT coalesce(sum(v::bigint),0) FROM jsonb_each_text(settled) x(k,v))"), [], "every payout's amount is what it settled for each charge");
    assert.deepEqual(await w.all(`SELECT d FROM (SELECT DISTINCT recipient_party_id AS party, currency FROM public.rent_buddy_booking_payments) p CROSS JOIN LATERAL public.rab_buddy_debt(p.party,p.currency) d
      WHERE (d->>'debtMinor')::bigint < (SELECT coalesce(sum((c->>'shortMinor')::bigint),0) FROM jsonb_array_elements(d->'charges') c)`), [], "the charges listed never add up to more than the debt");
  });

  // ── the world ──────────────────────────────────────────────────────────────

  /** What each event is answered, in order: every one Stripe has sent and nobody heard, or the given ones. */
  const answers = async (events: WebhookDelivery[] = sim.control.deliveries()) => { const out: number[] = []; for (const d of events) out.push((await processPaymentWebhook(deps, d)).httpStatus); return out; };
  const hear = async (events?: WebhookDelivery[]) => { const got = await answers(events); assert.ok(got.every((s) => s === 200), JSON.stringify([got, refusals])); };
  /** An event that was sent before, changed, under an id of its own. */
  function changed(d: WebhookDelivery, over: Json, object: Json = {}): WebhookDelivery {
    const e = JSON.parse(d.rawBody);
    return sim.control.sign(JSON.stringify({ ...e, id: `evt_${randomUUID()}`, ...over, data: { object: { ...e.data.object, ...object } } }), d.endpoint);
  }

  async function buddy(name: string) {
    const user = await person(name);
    const profile = await w.one<string>("INSERT INTO public.rent_buddy_profiles(user_id,city,status,buddy_level) VALUES($1,'Lisbon','active','standard') RETURNING id", [user]);
    const onboarded = await startRecipientOnboarding(deps, { userId: user, country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
    assert.equal(onboarded.httpStatus, 200, JSON.stringify(onboarded));
    const recipient = String(onboarded.body["recipientRef"]);
    sim.control.verifyAccount(recipient);
    await hear();
    return { user, profile, recipient, party: await w.one<string>("SELECT id FROM public.payment_parties WHERE profile_id=$1", [user]) };
  }
  type Buddy = Awaited<ReturnType<typeof buddy>>;
  /** One booking with this Buddy, paid at Stripe, and nobody here has heard of it. */
  async function unheard(b: Buddy) {
    const id = await w.one<string>(`INSERT INTO public.rent_buddy_bookings(buddy_id,traveler_id,trip_id,city,country_code,category,booking_date,start_time,duration_h,total_usd,deposit_usd,status,payment_mode)
      VALUES($1,$2,$3,'Lisbon','US','synthetic-service',(now()+make_interval(days=>$4))::date,'10:00',2,40,40,'confirmed','full_in_app') RETURNING id`, [b.profile, w.id.ana, w.trip, days++]);
    const as = { bookingId: id, actorUserId: w.id.ana };
    const checkout = await startBookingCheckout(deps, { ...as, expectedTotalMinor: WHOLE });
    assert.equal(checkout.httpStatus, 201, JSON.stringify(checkout));
    await confirmBookingPayment(deps, { ...as, paymentMethodRef: "pm_card_visa", returnUrl: null, requestKey: "pay" } as never);
    const [p] = await w.all<Json>("SELECT id, intent_ref FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [id]);
    return { ...b, booking: id, payment: p!["id"] as string, intent: p!["intent_ref"] as string };
  }
  type Paid = Awaited<ReturnType<typeof unheard>>;
  /** One booking with this Buddy, paid, completed and past its dispute window. */
  async function booking(b: Buddy): Promise<Paid> {
    const c = await unheard(b);
    await hear();
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='completed', completed_at=now(), dispute_window_expires_at=now() WHERE id=$1", [c.booking]);
    assert.equal((await row(c))["state"], "succeeded");
    return c;
  }
  const paid = async (name: string) => booking(await buddy(name));

  async function opened(b: Paid, amount = WHOLE) {
    const dispute = sim.control.openDispute(b.intent, { amountMinor: amount }), events = sim.control.deliveries();
    await hear(events);
    return { ...b, dispute, amount, opening: events.find((d) => d.rawBody.includes('"charge.dispute.created"'))! };
  }
  type Disputed = Awaited<ReturnType<typeof opened>>;
  /** Opened five minutes ago by Stripe's clock. */
  async function openedEarlier(b: Paid) { stopped = Date.now() - 300_000; const c = await opened(b); stopped = null; return c; }
  /** What Stripe's event about this dispute says. Stripe's own record may say something else. */
  const report = (c: Disputed, status: string, o: { amount?: number; currency?: string; at?: number } = {}) =>
    changed(c.opening, { type: "charge.dispute.updated", created: o.at ?? seconds() }, { status, amount: o.amount ?? c.amount, currency: o.currency ?? "usd" });
  /** Stripe's record changes, and nobody is told. */
  const atStripe = (c: Disputed, status: string, amount = c.amount) => sim.control.changeDispute(c.dispute, { status, amount });
  /** Stripe closes the dispute, and says so. */
  async function closed(c: Disputed, status: "won" | "lost", o: { amount?: number; at?: number } = {}) {
    atStripe(c, status, o.amount);
    const event = report(c, status, o);
    await hear([event]);
    return event;
  }
  const lost = async (b: Paid, amount = WHOLE) => { const c = await opened(b, amount); return { ...c, loss: await closed(c, "lost") }; };
  /** Lost while Stripe cannot be reached to give Portava's fee back: the loss is booked, and its event will come again. */
  async function unfunded(c: Disputed) {
    atStripe(c, "lost");
    const loss = report(c, "lost");
    feeReturns = "lost";
    assert.deepEqual(await answers([loss]), [503]);
    feeReturns = "done";
    return { ...c, loss };
  }
  const settle = (c: Pick<Disputed, "payment" | "dispute">, acceptFeeLossMinor?: number) =>
    settleDispute(deps, finance, { paymentId: c.payment, disputeRef: c.dispute, operatorUserId: fin, reason: WHY, acceptFeeLossMinor });

  const refund = async (b: Paid, amountMinor: number) => {
    const answer = await requestBookingRefund(deps, { bookingId: b.booking, actorUserId: w.id.admin, actorIsAdmin: true, trigger: "support_decision", amountMinor, requestKey: randomUUID() });
    assert.equal(answer.httpStatus, 202, JSON.stringify(answer));
    await hear();
  };
  /** The bank turns down the only refund of ours on this charge. */
  const turnDown = async (b: Paid) => sim.control.settleRefund(await w.one<string>("SELECT refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [b.payment]), "failed");
  /** The fee a Finance review gives back for the refund of one charge, as 4317 records it, and what it decided to refund, as 4211 does. */
  const review = async (b: Pick<Paid, "booking" | "payment">, tax: number, commission: number, refundMinor?: number) => {
    await w.db.query("SET session_replication_role=replica");
    try {
      if (refundMinor !== undefined) await w.db.query("INSERT INTO public.rab_segment_decisions(booking_id,decided_by,reference,due_minor,currency) VALUES($1,$2,'review',$3,'USD')", [b.booking, w.id.admin, 4000 - refundMinor + tax]);
      await w.db.query("INSERT INTO public.rab_segment_correction_terms(booking_id,payment_id,actor,reference,delivered_ids,tax_credit_minor,commission_credit_minor) VALUES($1,$2,$3,'review','{}',$4,$5)", [b.booking, b.payment, w.id.admin, tax, commission]);
    } finally { await w.db.query("SET session_replication_role=origin"); }
  };

  // ── what is on record ──────────────────────────────────────────────────────

  /** Every amount of Portava's fee that Stripe was asked to give back in this case. */
  const feesSent = () => sim.requests.slice(asked).filter(isFeeReturn).map((r) => Number(r.formMap["amount"]));
  const row = async (b: Pick<Paid, "payment">) => (await w.all<Json>(`SELECT p.state, p.disputes, p.loss_adjustment_minor::int AS adjustment, p.amount_refunded_minor::int AS refunded, p.platform_fee_refunded_minor::int AS fee_back, c.net_minor::int AS net, c.held_minor::int AS held
    FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_charge_position(p) c WHERE p.id=$1`, [b.payment]))[0]!;
  const figures = async (b: Pick<Paid, "payment">) => { const r = await row(b); return [r["state"], r["net"], r["held"], r["adjustment"], r["fee_back"]]; };
  const decisions = (b: { readonly party: string; readonly payment?: string }) => w.all<Json>("SELECT *, amount_minor::int AS amount FROM public.rab_finance_decisions WHERE payment_id=$1 OR party_id=$2 ORDER BY recorded_at", [b.payment ?? null, b.party]);
  /** Every transaction of this booking and payment, with its entries. */
  const journal = (b: Paid) => w.all<Json>(`SELECT t.id, t.kind, t.idempotency_key AS key, t.reverses_transaction_id AS reverses,
      (SELECT jsonb_object_agg(a.account_type, e.amount_minor) FROM public.payment_ledger_entries e JOIN public.payment_accounts a ON a.id=e.account_id WHERE e.transaction_id=t.id) AS entries
    FROM public.payment_transactions t WHERE t.cause_id=$1 OR t.idempotency_key LIKE 'rabpay:'||$2||':%' ORDER BY t.created_at, t.id`, [b.booking, b.payment]);
  /** The journal of one booking, net per account, with a credit above zero. */
  async function books(b: Paid) {
    const net: Json = {};
    for (const t of await journal(b)) for (const [account, minor] of Object.entries(t["entries"] as Json)) net[account] = (net[account] ?? 0) + minor;
    return net;
  }
  /** What each chargeback of this payment took from the Buddy, oldest first, and whether it still stands. */
  const chargebacks = async (b: Paid) => { const all = await journal(b); return all.filter((t) => t["kind"] === "chargeback").map((t) => [t["entries"].user_payable, all.some((r) => r["reverses"] === t["id"]) ? "reversed" : "stands"]); };
  const standing = async (b: Pick<Paid, "payment">) => (await w.all<Json>("SELECT amount_minor::int AS amount FROM public.rab_booked_losses() WHERE payment_id=$1", [b.payment])).map((x) => x["amount"]);
  /** What the Buddy is owed by the journal; below zero is what the Buddy owes. */
  const payable = async (b: Pick<Buddy, "party">) => Number(await w.one("SELECT b.balance_minor FROM public.payment_accounts a JOIN public.payment_account_balances b ON b.account_id=a.id WHERE a.owner_id=$1 AND a.account_type='user_payable' AND a.currency='USD'", [b.party]));
  /** The owner's report, for these records. */
  const listed = async (...records: string[]) => (await w.all<Json>(`SELECT finding, minor::int AS minor FROM (${UNRESOLVED}) r WHERE record=ANY($1) ORDER BY 1`, [records])).map((f) => [f["finding"], f["minor"]]);
  /** An answer, as its status and either why not or what Stripe says became of the dispute. */
  const said = (a: { readonly httpStatus: number; readonly body: Json }) => [a.httpStatus, a.body["error"] ?? a.body["outcome"]];
  /** Why the dispute is held for Finance, or null. */
  const heldFor = async (c: Disputed): Promise<string | null> => (await row(c))["disputes"][c.dispute].reconcile?.reason ?? null;
  const account = (type: string, owner: string | null = null) =>
    w.one<string>("SELECT a.id FROM public.payment_accounts a JOIN public.payment_account_balances b ON b.account_id=a.id WHERE a.account_type=$1 AND ($2::uuid IS NULL OR a.owner_id=$2) AND a.currency='USD' ORDER BY abs(b.balance_minor) DESC LIMIT 1", [type, owner]);
  /** A row as it was left before 4344: `state`, and of its disputes what `kept` says. */
  async function legacy(c: Disputed, state: string, kept: string) {
    await w.db.query("SET session_replication_role=replica");
    try { await w.db.query(`UPDATE public.rent_buddy_booking_payments SET state=$2, disputes=${kept} WHERE id=$1`, [c.payment, state]); } finally { await w.db.query("SET session_replication_role=origin"); }
    assert.deepEqual(await listed(c.payment), [[`${state}_unexplained`, null]], "premise");
  }
  /** One posting straight to the journal: "booked", or the code it was refused with. Kept only when `keep` says so. `first` runs before it, as the API's own role then posts. */
  async function post(p: { scope?: string; kind: string; key: string; debit: string; credit: string; minor: number }, keep = false, first?: (c: pg.PoolClient) => Promise<unknown>): Promise<string> {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      if (first) { await first(c); await c.query("SET LOCAL ROLE service_role"); }
      await c.query("SELECT public.payment_post_transaction($1)", [JSON.stringify({ scope: p.scope ?? "rab_payments", idempotency_key: p.key, kind: p.kind, currency: "USD", original_currency: "USD", original_amount_minor: String(p.minor),
        cause_kind: "adjustment", cause_id: "fixture", subject_kind: "experience", subject_id: "fixture", beneficiary_account_id: p.credit, attribution_version: "fixture", occurred_at: new Date().toISOString(),
        entries: [{ account_id: p.credit, amount_minor: String(p.minor), entry_reason: "adjustment" }, { account_id: p.debit, amount_minor: String(-p.minor), entry_reason: "adjustment" }] })]);
      await c.query(keep ? "COMMIT" : "SET CONSTRAINTS ALL IMMEDIATE");
      return "booked";
    } catch (e) { return String((e as Json)["code"]); } finally { await c.query("ROLLBACK"); c.release(); }
  }
  /** When the payment's row was last written. */
  const written = (b: Paid) => w.one<string>("SELECT updated_at::text FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]);
  const everything = async (b: Paid) => ({ row: await row(b), decisions: await decisions(b), journal: await journal(b) });

  // ── payouts ────────────────────────────────────────────────────────────────

  const month = (n: number) => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + n, 15));
  /** What the plan `n` months from now has for this Buddy: the payout, or null. */
  async function plan(b: Buddy, n = 0) {
    const then = { ...deps, now: () => month(n + 1) };
    assert.equal((await planMonthlyPayouts(then, { minimumByCurrency: { USD: 100 } }, month(n).toISOString().slice(0, 7))).httpStatus, 200);
    const [p] = await w.all<Json>("SELECT id, amount_minor::int AS amount FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND state='planned'", [b.recipient]);
    return p ? { amount: p["amount"] as number, send: async () => (((await executePlannedPayouts(then, [p["id"]])).body["results"] as Json[])[0]!)["result"], id: p["id"] as string } : null;
  }
  /** Plan, send and pay it. `back` is what Stripe says when the bank returns it. */
  async function payOut(b: Buddy, n = 0) {
    const p = await plan(b, n);
    assert.equal(await p?.send(), "requested");
    sim.control.payPayout(await w.one<string>("SELECT payout_ref FROM public.rent_buddy_monthly_payouts WHERE id=$1", [p!.id]));
    const events = sim.control.deliveries(), arrived = events.find((d) => d.rawBody.includes('"payout.paid"'))!;
    await hear(events);
    assert.equal(await w.one("SELECT state FROM public.rent_buddy_monthly_payouts WHERE id=$1", [p!.id]), "paid");
    return { amount: p!.amount, back: () => hear([changed(arrived, { type: "payout.failed", created: seconds(1) }, { status: "failed", failure_code: "account_closed" })]) };
  }
  const debt = async (b: Pick<Buddy, "party">) => {
    const r = await readDebt(finance, { partyId: b.party, currency: "USD", operatorUserId: fin });
    assert.equal(r.httpStatus, 200, JSON.stringify(r));
    return r.body as Json;
  };
  const writeOff = (b: Pick<Paid, "party" | "payment">, amountMinor: number, seenMinor: number) =>
    writeOffDebt(finance, { partyId: b.party, currency: "USD", operatorUserId: fin, reason: WHY, paymentId: b.payment, amountMinor, seenMinor });
  const takeBack = (b: Pick<Buddy, "party">, seenMinor: number) => writeOffDebt(finance, { partyId: b.party, currency: "USD", operatorUserId: fin, reason: WHY, amountMinor: null, seenMinor, takeBack: true });

  /** The debt, and what was written off for a debt that is gone. */
  const owes = async (b: Pick<Buddy, "party">) => { const d = await debt(b); return [d["debtMinor"], d["unusedWriteOffMinor"]]; };
  /** The charges behind the debt, with what of each is not written off. */
  const behind = async (b: Pick<Buddy, "party">) => ((await debt(b))["charges"] as Json[]).map((x) => [x["paymentId"], x["shortMinor"]]);
  /** A Buddy who was paid for `n` charges and then lost every one. */
  async function inDebt(name: string, n = 1) {
    const b = await buddy(name), charges: Paid[] = [], gone: Disputed[] = [];
    for (let i = 0; i < n; i++) charges.push(await booking(b));
    await payOut(b);
    for (const c of charges) gone.push(await lost(c));
    assert.equal(await payable(b), -n * NET);
    return { ...b, gone };
  }

  // ── a trail fare ───────────────────────────────────────────────────────────

  /** A trail fare of 0.60 whose dispute was lost, as 4320's recorder leaves it. */
  async function fare(payer: string) {
    const id = randomUUID(), trip = randomUUID(), tag = `fare_${id.slice(0, 8)}`, dispute = `dp_${tag}`;
    const material = { amount_minor: 60, currency: "USD", settlement: { processor: "fake", chargeModel: "platform", recipientRef: null }, locator: { trip, line: 0, receipt: "receipt" } };
    await w.db.query("INSERT INTO public.trail_fare_bookings VALUES('museum',$1,'{}',gen_random_uuid(),0,$2,'{}',NULL)", [tag, trip]);
    await w.db.query(`INSERT INTO public.trail_fare_instructions(id,request_id,trip_id,version_id,quote_id,line_index,payer,issuer,booking,native_receipt,material,valid_until,claimed_at)
      VALUES($1,gen_random_uuid(),$2,gen_random_uuid(),gen_random_uuid(),0,$3,'museum',$4,'receipt',$5,4102444800,statement_timestamp())`, [id, trip, payer, tag, JSON.stringify(material)]);
    await w.db.query("INSERT INTO public.trail_fare_intent_links(instruction,processor,intent,charge_model,recipient) VALUES($1,'fake',$2,'platform',NULL)", [id, `pi_${tag}`]);
    await w.db.query("INSERT INTO public.trail_fare_disputes VALUES($1,'fake',$2,$3,2,'lost',60,'USD')", [id, dispute, new Date().toISOString()]);
    return { id, dispute };
  }
  const giveUp = (f: Awaited<ReturnType<typeof fare>>) => writeOffFareLoss(finance, { fareId: f.id, disputeRef: f.dispute, operatorUserId: fin, reason: WHY, amountMinor: 60 });
  const bookedBy = (a: { readonly body: Json }) => w.one<Json>("SELECT jsonb_object_agg(a.account_type,e.amount_minor) FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id JOIN public.payment_accounts a ON a.id=e.account_id WHERE t.idempotency_key=$1", [`decision:${a.body["decisionId"]}`]);

  // ── A, W: a loss that was none ─────────────────────────────────────────────

  it("recorded as lost, its fee not returned yet, and Stripe now says won: settling it sends the Buddy no fee", async () => {
    const c = await unfunded(await opened(await paid("no_fee")));
    assert.deepEqual([await figures(c), feesSent()], [["reversed", 0, 0, 800, 0], []], "premise: Portava's 8.00 are booked, and not back at Stripe");
    atStripe(c, "won");
    const answer = await settle(c);
    assert.deepEqual([feesSent(), said(answer), answer.body["feeGivenUpMinor"]], [[], [200, "won"], 0]);
    assert.deepEqual([await figures(c), await payable(c), await standing(c)], [["succeeded", NET, 0, 0, 0], NET, []]);
  });

  it("no later report and no payout run returns the fee while the two reports contradict each other", async () => {
    const b = await buddy("held_fee"), c = await unfunded(await opened(await booking(b)));
    await booking(b);
    await closed(c, "won");
    assert.deepEqual([await heldFor(c), feesSent()], ["outcome_changed", []]);
    await hear([changed(c.loss, {}), report(c, "won", { at: seconds(1) })]);
    const next = await plan(b);
    assert.deepEqual([next?.amount, await next?.send()], [NET, "requested"], "the other charge is paid out, which is when a fee still owed would go back");
    assert.deepEqual([feesSent(), await figures(c)], [[], ["reversed", 0, 0, 800, 0]]);
    atStripe(c, "lost");
    assert.deepEqual([said(await settle(c)), feesSent(), await figures(c)], [[200, "lost"], [800], ["reversed", 0, 0, 0, 800]], "lost for certain: it goes back, once");
  });

  it("the fee went back, the answer was lost, and Stripe now says won: the fee is found and named, and none is sent again", async () => {
    const c = await opened(await paid("answer_lost"));
    atStripe(c, "lost");
    sim.control.loseReplyTo("/refunds");
    assert.deepEqual([await answers([report(c, "lost")]), feesSent(), await figures(c)], [[503], [800], ["reversed", 0, 0, 800, 0]], "premise: Stripe has returned it, and nobody here knows");
    atStripe(c, "won");
    const asks = await settle(c);
    assert.deepEqual([said(asks), asks.body["feeGivenUpMinor"], said(await settle(c, 800))], [[409, "fee_given_up"], 800, [200, "won"]]);
    assert.deepEqual([feesSent(), await figures(c), await payable(c)], [[800], ["succeeded", WHOLE, 0, 0, 800], WHOLE]);
  });

  it("a refund made by hand kept its part of the fee, and the loss after it was none: settling that sends no fee either", async () => {
    const b = await paid("no_refund_fee");
    sim.control.refundByHand(b.intent, 1100);
    await hear();
    const c = await unfunded(await opened(b, 1650));
    atStripe(c, "won");
    assert.deepEqual([said(await settle(c)), feesSent(), await figures(c)], [[200, "won"], [], ["partially_refunded", 2500, 0, 0, 0]]);
  });

  it("a loss and one that is contradicted, and the fee of neither is back: Finance is told to return the part of the sure one alone", async () => {
    const b = await paid("sure_and_unsure");
    feeReturns = "refused";
    await lost(b, HALF);
    const unsure = await lost(b, 1100);
    assert.deepEqual(await listed(b.payment), [["loss_fee_not_returned", 600]], "premise");
    await closed(unsure, "won");
    assert.deepEqual(await listed(b.payment), [["loss_fee_not_returned", 400], ["outcome_changed", 1100]]);
  });

  it("Portava's share of a loss is more than its fee: Finance is not told to fund it while another report contradicts the loss", async () => {
    const b = await paid("unsure_cover");
    await refund(b, WHOLE);
    const c = await lost(b, 1100);
    assert.deepEqual([await figures(b), await listed(b.payment)], [["reversed", 0, 0, 1100, 800], [["loss_cover_not_funded", 1100]]], "premise: all of the fee went with the refund");
    await closed(c, "won");
    assert.deepEqual(await listed(b.payment), [["outcome_changed", 1100]]);
    assert.deepEqual([said(await settle(c)), await figures(b), await listed(b.payment)], [[200, "won"], ["refunded", 0, 0, 0, 800], []]);
  });

  it("two disputes on one charge, one lost and one contradicted: only the lost one counts for the fee", async () => {
    const b = await paid("two_disputes"), sure = await opened(b, HALF), unsure = await opened(b, 1100);
    await unfunded(sure);
    await unfunded(unsure);
    assert.deepEqual(await figures(b), ["reversed", 900, 0, 600, 0], "premise: 33.00 lost, of which 27.00 are the Buddy's and 6.00 Portava's");
    await closed(unsure, "won");
    assert.deepEqual([feesSent(), await figures(b)], [[400], ["reversed", 900, 0, 200, 400]], "half of the charge is lost for certain: half of the fee goes back");
    assert.equal((await settle(unsure)).httpStatus, 200);
    assert.deepEqual([feesSent(), await figures(b), await payable(b), await standing(b)], [[400], ["reversed", 1800, 0, 0, 400], 1800, [HALF]]);
  });

  it("settling a dispute again answers with the decision that was made and writes nothing", async () => {
    stopAt(0);
    const c = await lost(await paid("twice"));
    await closed(c, "won");
    const first = await settle(c, 800), before = [await everything(c), await written(c)];
    assert.deepEqual([first.httpStatus, first.body["feeGivenUpMinor"], (await decisions(c)).map((d) => d["id"])], [200, 800, [first.body["decisionId"]]]);
    for (const accepted of [undefined, 800]) {
      const again = await settle(c, accepted);
      assert.deepEqual([said(again), again.body["decisionId"], again.body["feeGivenUpMinor"]], [[200, "won"], first.body["decisionId"], 800]);
    }
    assert.deepEqual([[await everything(c), await written(c)], await payable(c)], [before, WHOLE]);
  });

  it("settling a dispute again a second later decides nothing and moves nothing", async () => {
    stopAt(0);
    const c = await lost(await paid("twice_later"));
    await closed(c, "won");
    await settle(c, 800);
    // The charge is read again, and its row carries the time of that reading. Everything else stays.
    const all = async () => { const e = await everything(c); return { ...e, row: { ...e.row, updated_at: null, last_snapshot: null } }; };
    const before = await all();
    stopped! += 1000;
    assert.deepEqual([said(await settle(c)), await all()], [[200, "won"], before]);
  });

  // ── B: a refund whose part of the fee never came back ──────────────────────

  it("a refund made by hand kept its part of the fee, then the rest is lost: the total returned is the refund's part and Portava's share, once", async () => {
    const b = await paid("by_hand");
    sim.control.refundByHand(b.intent, 1100);
    await hear();
    assert.deepEqual([await figures(b), feesSent()], [["partially_refunded", 2500, 0, 0, 0], []], "premise: 11.00 went back, and nothing of the fee");
    // With the refund's 2.00 back the Buddy would have earned 27.00 of the 33.00 that are left. Half of it is lost: 13.50 are
    // theirs and 3.00 Portava's. 2.00 + 3.00 = 5.00.
    await lost(b, 1650);
    assert.deepEqual([feesSent(), await figures(b), await payable(b)], [[500], ["reversed", 1350, 0, 0, 500], 1350]);
    assert.deepEqual(await books(b), { processor_clearing: -1650, user_payable: 1350, platform_revenue: 0, tax_withheld: 300 });
    await lost(b, 1650);
    assert.deepEqual([feesSent(), await figures(b), await payable(b)], [[500, 300], ["reversed", 0, 0, 0, 800], 0], "all of it lost: the whole fee, and no more");
  });

  describe("the API and the database work out the same share", () => {
    interface Charge { refunded: number; back: number; lost: number[]; provider?: number; reviewed?: number }
    /** [what no returned fee covers yet, the fee to return in all] for each charge, by lossShareOf and by rab_loss_share. */
    async function shares(charges: Charge[]) {
      const ts: number[][] = [], rows: Json[] = [];
      for (const { refunded, back, lost: minors, provider = 0, reviewed } of charges) {
        const id = randomUUID(), half = (reviewed ?? 0) / 2;
        const disputes = Object.fromEntries(minors.map((amountMinor, i) => [`dp_${i}`, { accepted: { state: "lost" as const, amountMinor, currency: "USD", updatedAt: "2026-12-18T09:00:00.000Z" }, reconcile: null }]));
        const settlement = provider ? { settled: { amountMinor: WHOLE, currency: "USD" }, conversion: null, platformFeeSettled: null, providerFee: { amount: { amountMinor: provider, currency: "USD" }, paidBy: "recipient" as const } } : null;
        const share = lossShareOf({ amount: { amountMinor: WHOLE, currency: "USD" }, refundAllocation: reviewed === undefined ? undefined : { taxCreditMinor: half, commissionCreditMinor: half } },
          { amountCapturedMinor: WHOLE, amountRefundedMinor: refunded, platformFeeCollectedMinor: 800, platformFeeRefundedMinor: back, settlement }, disputes);
        ts.push([share.adjustmentMinor, share.feeTargetMinor]);
        if (reviewed !== undefined) await review({ booking: randomUUID(), payment: id }, half, half);
        rows.push({ id, currency: "USD", amount_captured_minor: WHOLE, amount_refunded_minor: refunded, platform_fee_collected_minor: 800, platform_fee_refunded_minor: back, disputes, settlement });
      }
      const sql = (await w.all<Json>(`SELECT s.adjustment_minor::int AS adjustment, s.fee_target_minor::int AS target FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY x(p,i)
        CROSS JOIN LATERAL public.rab_loss_share(jsonb_populate_record(NULL::public.rent_buddy_booking_payments,x.p)) s ORDER BY i`, [JSON.stringify(rows)])).map((r) => [r["adjustment"], r["target"]]);
      return { ts, sql };
    }

    it("on ten charges worked out by hand", async () => {
      const byHand: Array<[Charge, [number, number]]> = [
        [{ refunded: 0, back: 0, lost: [4400] }, [800, 800]], [{ refunded: 0, back: 0, lost: [1] }, [1, 1]],
        [{ refunded: 1100, back: 0, lost: [1650] }, [400, 500]], [{ refunded: 1100, back: 200, lost: [1650] }, [300, 500]], [{ refunded: 1100, back: 500, lost: [1650] }, [0, 500]],
        [{ refunded: 1100, back: 0, lost: [3300] }, [800, 800]], [{ refunded: 1100, back: 100, lost: [3300] }, [700, 800]],
        // 181 of the fee belongs to a refund of 1000. 2600 × 1001 / 3400 = 765.5 and 2781 × 1001 / 3400 = 818.8, rounded down.
        [{ refunded: 1000, back: 0, lost: [1001] }, [236, 364]],
        // Reviewed: 400 go back for the refund. 2500 × 1650 / 3300 = 1250 and 2900 × 1650 / 3300 = 1450.
        [{ refunded: 1100, back: 0, lost: [1650], reviewed: 400 }, [400, 600]],
        // Stripe took 158 from the Buddy, who earned 3442. Half of it is 1721, and 2200 − 1721 = 479.
        [{ refunded: 0, back: 0, lost: [1100, 1100], provider: 158 }, [479, 479]],
      ];
      const { ts, sql } = await shares(byHand.map(([charge]) => charge)), want = byHand.map(([, share]) => share);
      assert.deepEqual([ts, sql], [want, want]);
    });

    it("on 288 others, one figure after another at its limits", async () => {
      const charges: Charge[] = [];
      for (const refunded of [0, 1, 1100, 2199, 4399, 4400]) for (const back of [0, 1, 200, 800]) for (const minors of [[1], [1650], [1100, 2201], [4400]]) for (const provider of [0, 158, 3600]) charges.push({ refunded, back, lost: minors, provider });
      const { ts, sql } = await shares(charges);
      assert.equal(charges.length, 288);
      assert.deepEqual(charges.flatMap((c, i) => ts[i]!.join() === sql[i]!.join() ? [] : [[c, ts[i], sql[i]]]), []);
    });
  });

  // ── C: a write-off names its charge ────────────────────────────────────────

  it("what was written off for one charge forgives no later one, and never becomes money to pay out", async () => {
    const b = await buddy("later_loss"), one = await booking(b), first = await payOut(b);
    await lost(one);
    assert.equal((await writeOff(one, NET, NET)).httpStatus, 200);
    assert.deepEqual([await owes(b), await payable(b)], [[0, 0], 0]);

    const two = await booking(b);
    assert.equal((await payOut(b, 1)).amount, NET);
    await lost(two);
    assert.deepEqual([await owes(b), await payable(b)], [[NET, 0], -NET], "the second loss is owed again");

    await first.back();
    assert.deepEqual(await owes(b), [NET, NET], "the first charge's write-off covers nothing now, and not the second charge either");
    await booking(b);
    assert.equal(await plan(b, 2), null, "36.00 earned against 36.00 owed");
  });

  it("only the charge that left the debt can be named, and a write-off whose payout came back is taken back once", async () => {
    const b = await buddy("named"), one = await booking(b), first = await payOut(b), two = await booking(b), three = await booking(b), kept = await booking(b);
    assert.equal((await payOut(b, 1)).amount, 3 * NET);
    for (const c of [one, two, three]) await lost(c);
    const stranger = await paid("stranger");
    assert.deepEqual(said(await writeOff(one, NET + 1, 3 * NET)), [409, "not_this_charge"], "more than the charge left");
    assert.deepEqual(said(await writeOff(kept, 1000, 3 * NET)), [409, "not_this_charge"], "a charge of theirs that was paid out and not lost");
    assert.deepEqual(said(await writeOff({ ...b, payment: stranger.payment }, 1000, 3 * NET)), [409, "not_this_charge"], "another Buddy's charge");
    assert.deepEqual([await decisions(b), await owes(b), await payable(b)], [[], [3 * NET, 0], -3 * NET]);

    assert.equal((await writeOff(one, NET, 3 * NET)).httpStatus, 200);
    assert.equal((await writeOff(two, 1000, 2 * NET)).httpStatus, 200);
    assert.deepEqual(said(await writeOff(two, NET, 6200)), [409, "not_this_charge"], "10.00 of it are written off already");
    assert.deepEqual([await owes(b), await payable(b)], [[6200, 0], -6200]);

    await first.back();
    assert.deepEqual([await owes(b), await payable(b), await listed(b.party)], [[6200, NET], -2600, [["payee_owes_platform", 2600], ["write_off_exceeds_debt", NET]]]);
    assert.deepEqual(said(await writeOff(one, 100, 6200)), [409, "take_back_first"]);
    const taken = await takeBack(b, NET);
    assert.deepEqual([taken.httpStatus, taken.body["takenBackMinor"]], [200, NET]);
    assert.deepEqual(said(await takeBack(b, NET)), [409, "debt_changed"], "once");
    assert.deepEqual([await owes(b), await payable(b)], [[6200, 0], -6200]);
    assert.deepEqual((await decisions(b)).map((d) => [d["kind"], d["payment_id"], d["amount"]]),
      [["debt_written_off", one.payment, NET], ["debt_written_off", two.payment, 1000], ["write_off_taken_back", one.payment, -NET]]);
  });

  it("the debt is shown with the charges behind it", async () => {
    const b = await inDebt("behind", 2), [one, two] = b.gone as [Disputed, Disputed];
    await booking(b);
    assert.deepEqual((await behind(b)).sort(), [[one.payment, NET], [two.payment, NET]].sort());
    await writeOff(one, 1000, 2 * NET);
    assert.deepEqual((await behind(b)).sort(), [[one.payment, NET - 1000], [two.payment, NET]].sort());
  });

  it("what was refunded before its payout is behind no debt: only what a loss took since", async () => {
    const b = await buddy("refunded_first"), one = await booking(b), two = await booking(b);
    await refund(one, 1100);
    assert.equal((await payOut(b)).amount, NET + 2700, "premise: paid out without what went back");
    await lost(two);
    assert.deepEqual([await owes(b), await behind(b), said(await writeOff(one, 900, NET))], [[NET, 0], [[two.payment, NET]], [409, "not_this_charge"]]);
    await lost(one, 3300);
    assert.deepEqual([await owes(b), (await behind(b)).sort()], [[NET + 2700, 0], [[one.payment, 2700], [two.payment, NET]].sort()]);
  });

  it("what was refunded and lost before its payout is behind no debt: only the loss of another charge since", async () => {
    stopAt(0);
    const b = await buddy("refunded_and_lost_first"), one = await booking(b), two = await booking(b);
    await refund(one, 1100);
    await lost(one, 1100);
    assert.equal((await payOut(b)).amount, NET + 1800, "premise: 27.00 were left of the charge, and 9.00 of those were lost");
    stopped! += 2000;
    await lost(two);
    assert.deepEqual([await owes(b), await behind(b), said(await writeOff(one, 900, NET))], [[NET, 0], [[two.payment, NET]], [409, "not_this_charge"]]);
  });

  it("an open dispute is behind no debt, and brings back none that a later payout made good", async () => {
    stopAt(0);
    const b = await buddy("open_beside"), one = await booking(b);
    await payOut(b);
    await lost(one);
    const two = await booking(b);
    await booking(b);
    assert.equal((await payOut(b, 1)).amount, NET, "premise: the loss was made good");
    stopped! += 2000;
    const c = await opened(two), held = await owes(b);
    assert.deepEqual([await behind(b), said(await writeOff(one, NET, held[0] as number)), said(await writeOff(two, NET, held[0] as number))], [[], [409, "not_this_charge"], [409, "not_this_charge"]]);
    await closed(c, "lost");
    assert.deepEqual([await owes(b), await behind(b)], [[NET, 0], [[two.payment, NET]]]);
  });

  it("a loss that a later payout made good is behind no debt: it is not listed, and nothing is written off for it or paid out", async () => {
    stopAt(0);
    const b = await buddy("made_good"), one = await booking(b);
    await payOut(b);
    await lost(one);
    const two = await booking(b);
    await booking(b);
    assert.deepEqual([(await payOut(b, 1)).amount, await owes(b)], [NET, [0, 0]], "premise: 72.00 earned, less the 36.00 owed");
    const none = await behind(b);
    stopped! += 2000;
    const c = await lost(two), after = await behind(b), answer = said(await writeOff(one, NET, NET));
    atStripe(c, "won");
    assert.equal((await settle(c, 800)).httpStatus, 200);
    // They had 72.00 for the two charges that stand and 36.00 that were taken back, so only the 8.00 of the fee are left.
    assert.deepEqual([none, after, answer, (await plan(b, 2))?.amount], [[], [[two.payment, NET]], [409, "not_this_charge"], 800]);
  });

  for (const [name, now, given, back, left] of [
    // The Buddy has the 36.00 they were paid, and the 8.00 of Portava's fee that went back for the loss.
    ["was none", { status: "won" }, 800, NET, 800],
    // Half of it is lost: the charge has 18.00 for the Buddy again, and 4.00 of the fee that Portava gave back too much.
    ["was half as much", { amount: HALF }, 400, 2200, 0],
  ] as const) it(`two losses written off and one of them ${name}: settling it takes back that much of its own write-off and leaves the other`, async () => {
    const b = await inDebt("written_off", 2), [one, two] = b.gone as [Disputed, Disputed];
    await writeOff(one, NET, 2 * NET);
    await writeOff(two, NET, NET);
    assert.deepEqual([await owes(b), await payable(b)], [[0, 0], 0]);
    sim.control.changeDispute(one.dispute, now);
    const answer = await settle(one, given);
    assert.deepEqual([answer.httpStatus, answer.body["writeOffTakenBackMinor"], await owes(b), await payable(b)], [200, back, [0, 0], left]);
    assert.deepEqual((await decisions(b)).filter((d) => d["kind"] === "write_off_taken_back").map((d) => [d["payment_id"], d["amount"]]), [[one.payment, -back]]);
  });

  /** Paid out, half of it lost and that half written off, and then the other half lost too. */
  async function bothHalves(name: string, writtenOff = 1800) {
    const b = await paid(name);
    await payOut(b);
    const one = await lost(b, HALF);
    if (writtenOff) assert.equal((await writeOff(b, writtenOff, 1800)).httpStatus, 200);
    const two = await lost(b, HALF);
    assert.deepEqual(await owes(b), [NET - writtenOff, 0], "premise: what is not written off is owed");
    return { ...b, one, two };
  }
  /** Settled by what Stripe says now, giving up `fee`: [the answer, what was taken back, debt and unused write-off, payable]. */
  async function settled(c: Disputed, fee: number, now: "won" | "lost" = "won", amount?: number) {
    await closed(c, now, { amount });
    const answer = await settle(c, fee);
    return [...said(answer), answer.body["writeOffTakenBackMinor"], await owes(c), await payable(c)];
  }

  it("the first loss was written off and was none: the later loss is owed, exactly as if nothing had been written off", async () => {
    // The charge has 22.00 for the Buddy again: 18.00, and 4.00 of the fee that went back for nothing. 36.00 were paid out.
    for (const writtenOff of [1800, 0]) {
      const b = await bothHalves("later_loss_owed", writtenOff);
      assert.deepEqual(await settled(b.one, 400), [200, "won", writtenOff, [1400, 0], -1400], `${writtenOff} written off`);
      assert.deepEqual([await behind(b), await listed(b.party)], [[[b.payment, 1400]], [["payee_owes_platform", 1400]]]);
    }
  });

  for (const part of [0, 900, 1000, 1800]) it(`the first loss is written off, ${part / 100}.00 of the second too, and the second was none: the first stays forgiven and nothing is owed`, async () => {
    const b = await bothHalves("first_forgiven");
    if (part) assert.equal((await writeOff(b, part, 1800)).httpStatus, 200);
    assert.deepEqual(await settled(b.two, 400), [200, "won", 400 + part, [0, 0], 0], "14.00 stand: what the first loss still takes");
    assert.deepEqual([(await debt(b))["writtenOffMinor"], await plan(b, 1)], [1400, null], "and none of it is paid out");
  });

  it("one write-off for two losses: it keeps the part of the one that stands, and is gone with the other", async () => {
    const b = await bothHalves("one_for_both", 0);
    assert.equal((await writeOff(b, NET, NET)).httpStatus, 200);
    assert.deepEqual(await settled(b.one, 400), [200, "won", 2200, [0, 0], 0]);
    assert.deepEqual(await settled(b.two, 400), [200, "won", 1400, [0, 0], 800], "Portava's 8.00 of fee went back for nothing");
    assert.equal((await plan(b, 1))?.amount, 800, "only that is paid out");
  });

  for (const [which, fee, owed, standing] of [["one", 200, 1400, 0], ["two", 400, 0, 300]] as const) it(`a loss that was written off was half as much, and then the ${which === "one" ? "same" : "later"} one was none: what still stands covers the first loss alone`, async () => {
    const b = await bothHalves("smaller_first");
    // 11.00 of A take 9.00, less the 2.00 of fee that went back too much. The 18.00 of B are owed as before.
    assert.deepEqual(await settled(b.one, 200, "lost", 1100), [200, "lost", 1100, [1800, 0], -1800]);
    assert.deepEqual(await settled(b[which], fee), [200, "won", 700 - standing, [owed, 0], 0 - owed]);
  });

  for (const [how, gone] of [["lost", (c: Paid) => lost(c)], ["refunded", (c: Paid) => refund(c, WHOLE)]] as const) it(`22.00 refunded by hand after the payout, and the next charge is ${how}: the Buddy's 18.00 are behind the refunded charge and can be written off`, async () => {
    const b = await buddy(`late_refund_${how}`), one = await booking(b);
    await payOut(b);
    const two = await booking(b);
    sim.control.refundByHand(one.intent, HALF);
    await hear();
    await gone(two);
    assert.deepEqual([await owes(b), await payable(b), await behind(b)], [[1800, 0], -1800, [[one.payment, 1800]]]);
    assert.deepEqual(said(await writeOff(two, 1, 1800)), [409, "not_this_charge"]);
    assert.equal((await writeOff(one, 1800, 1800)).httpStatus, 200);
    assert.deepEqual([await owes(b), await payable(b), await behind(b), await listed(b.party)], [[0, 0], 0, [], []]);
  });

  it("22.00 of each of two charges refunded by hand after their payout, and a third is lost: each stands for its own 18.00", async () => {
    const b = await buddy("two_refunds"), one = await booking(b), two = await booking(b);
    await payOut(b);
    const three = await booking(b);
    for (const c of [one, two]) { sim.control.refundByHand(c.intent, HALF); await hear(); }
    await lost(three);
    assert.deepEqual([await owes(b), (await behind(b)).sort()], [[NET, 0], [[one.payment, 1800], [two.payment, 1800]].sort()]);
  });

  it("22.00 refunded on one charge before its payout and on another after it: the debt is behind the second, whichever was made first", async () => {
    // The two are told apart by nothing but the payout, so six Buddies: by chance alone all six would come out right once in 64 times.
    for (let i = 0; i < 6; i++) {
      const b = await buddy(`refund_before_after_${i}`), one = await booking(b);
      await refund(one, HALF);
      assert.equal((await payOut(b)).amount, 1800);
      const two = await booking(b);
      assert.equal((await payOut(b, 1)).amount, NET);
      const three = await booking(b);
      sim.control.refundByHand(two.intent, HALF);
      await hear();
      await lost(three);
      assert.deepEqual([await owes(b), await behind(b)], [[1800, 0], [[two.payment, 1800]]], `Buddy ${i}`);
    }
  });

  it("a fee that was given up was paid out as well, and then half is lost: all of that debt is behind the charge and can be written off", async () => {
    const b = await paid("paid_the_fee");
    assert.deepEqual(await settled(await lost(b, HALF), 400), [200, "won", 0, [0, 0], 4000]);
    assert.equal((await payOut(b)).amount, 4000);
    await lost(b, HALF);
    assert.deepEqual([await owes(b), await behind(b)], [[HALF, 0], [[b.payment, HALF]]], "18.00 of the loss and the 4.00");
    for (const [amount, seen] of [[1800, HALF], [400, 400]] as const) assert.equal((await writeOff(b, amount, seen)).httpStatus, 200);
    assert.deepEqual([await owes(b), await payable(b), await listed(b.party)], [[0, 0], 0, []]);
  });

  it("half was lost, 8.00 of the 18.00 written off and the rest repaid, and then it was only a quarter: the 8.00 end first, and only what is left is paid out", async () => {
    const b = await paid("improved_one");
    await payOut(b);
    const c = await lost(b, HALF);
    assert.equal((await writeOff(b, 800, 1800)).httpStatus, 200);
    await booking(b);
    assert.deepEqual([(await payOut(b, 1)).amount, await owes(b)], [2600, [0, 0]], "premise: the other 10.00 came off the next 36.00");
    // The charge has 11.00 more for the Buddy: 9.00 of the loss, and 2.00 of fee that went back too much. 8.00 of it was forgiven.
    assert.deepEqual(await settled(c, 200, "lost", 1100), [200, "lost", 800, [0, 0], 300]);
    const next = await plan(b, 2);
    assert.deepEqual([next?.amount, await next?.send(), await listed(b.party, b.payment)], [300, "requested", []]);
  });

  for (const [writtenOff, paidOut, left] of [[1800, 5400, 400], [0, NET, 2200]] as const) it(`both halves lost, ${writtenOff / 100}.00 of the 36.00 written off and the rest repaid, and the second was none: ${left / 100}.00 are left to pay out`, async () => {
    const b = await bothHalves(`improved_half_${writtenOff}`, 0);
    if (writtenOff) assert.equal((await writeOff(b, writtenOff, NET)).httpStatus, 200);
    await booking(b);
    await booking(b);
    assert.deepEqual([(await payOut(b, 1)).amount, await owes(b)], [paidOut, [0, 0]], "premise: 72.00 earned, less what was still owed");
    assert.deepEqual(await settled(b.two, 400), [200, "won", writtenOff, [0, 0], left]);
    assert.equal((await plan(b, 2))?.amount, left);
  });

  for (const beside of [false, true]) it(`the fee given up for a loss that was none was paid out ${beside ? "with another charge's" : "by itself"}, and that payout comes back after the whole charge was lost and written off: what rested on it ends`, async () => {
    const b = await buddy("credit_back"), one = await booking(b), other = beside ? await booking(b) : null;
    await payOut(b);
    for (const c of other ? [one, other] : [one]) assert.deepEqual((await settled(await lost(c, 1100), 200)).slice(0, 4), [200, "won", 0, [0, 0]]);
    const credit = await payOut(b, 1);
    assert.equal(credit.amount, beside ? 400 : 200, "premise: 2.00 of each charge's fee");
    await lost(one);
    assert.deepEqual([await owes(b), await behind(b)], [[3800, 0], [[one.payment, 3800]]], "premise: 36.00 and the 2.00");
    assert.equal((await writeOff(one, 3800, 3800)).httpStatus, 200);
    assert.deepEqual([await owes(b), await payable(b)], [[0, 0], 0]);
    await credit.back();
    // 36.00 were paid out for the charge in the end, and only those are forgiven.
    const rest = beside ? 200 : 0;
    assert.deepEqual([await owes(b), await listed(b.party), (await plan(b, 2))?.amount ?? 0], [[0, 200], [["write_off_exceeds_debt", 200]], rest], "the other charge's 2.00 are owed again, and nothing else");
    const taken = await takeBack(b, 200);
    assert.deepEqual([taken.httpStatus, taken.body["takenBackMinor"], await owes(b), await payable(b), await listed(b.party)], [200, 200, [0, 0], rest, []]);
  });

  it("a dispute that was settled as won is lost again: what was taken back with it is owed until a new decision writes it off", async () => {
    const b = await bothHalves("lost_again");
    assert.deepEqual(await settled(b.one, 400), [200, "won", 1800, [1400, 0], -1400], "premise: its write-off ended with it");
    // All is lost again, and the 4.00 that were given up cover Portava's part of it.
    assert.deepEqual(await settled(b.one, 0, "lost"), [200, "lost", 0, [NET, 0], -NET]);
    assert.deepEqual([await behind(b), await listed(b.party)], [[[b.payment, NET]], [["payee_owes_platform", NET]]]);
    assert.equal((await writeOff(b, 1800, NET)).httpStatus, 200);
    assert.deepEqual([await owes(b), (await decisions(b)).filter((d) => d["party_id"]).map((d) => [d["kind"], d["amount"]])],
      [[1800, 0], [["debt_written_off", 1800], ["write_off_taken_back", -1800], ["debt_written_off", 1800]]]);
  });

  for (const smaller of [false, true]) it(`both halves written off, the first won and lost again, and then the second was ${smaller ? "a quarter and then " : ""}none: the decisions know only the losses they were made for`, async () => {
    const b = await bothHalves("knows_its_losses", 0);
    assert.equal((await writeOff(b, NET, NET)).httpStatus, 200);
    // The 22.00 are the first loss and its fee. What stands covers the second, and nothing covers the first when it is lost again.
    assert.deepEqual((await settled(b.one, 400)).slice(0, 4), [200, "won", 2200, [0, 0]]);
    assert.deepEqual((await settled(b.one, 0, "lost")).slice(0, 4), [200, "lost", 0, [2200, 0]]);
    // 11.00 take 9.00, less the 2.00 of fee that went back too much: 7.00 stay forgiven, and the 18.00 of the first are owed.
    if (smaller) assert.deepEqual((await settled(b.two, 200, "lost", 1100)).slice(0, 4), [200, "lost", 700, [1800, 0]]);
    stopped = Date.now() + 5000;
    assert.deepEqual((await settled(b.two, smaller ? 200 : 400)).slice(0, 4), [200, "won", smaller ? 700 : 1400, [1400, 0]]);
    stopped = null;
    const back = (await decisions(b)).filter((d) => d["kind"] === "write_off_taken_back").map((d) => [d["amount"], d["losses"]]), second = [b.two.dispute];
    assert.deepEqual(back, smaller ? [[-2200, second], [-700, second], [-700, []]] : [[-2200, second], [-1400, []]]);
    assert.deepEqual([(await debt(b))["writtenOffMinor"], await behind(b)], [0, [[b.payment, 1400]]]);
  });

  it("a second loss comes in while the first is written off: it waits, the decision knows the first alone, and the first was none", async () => {
    const b = await paid("loss_meanwhile"), blocker = await pool.connect();
    await payOut(b);
    const one = await lost(b, HALF), two = await opened(b, HALF), seen = (await owes(b))[0] as number;
    atStripe(two, "lost");
    let off: ReturnType<typeof writeOff>, heard: Promise<number[]>;
    try {
      await blocker.query("BEGIN; LOCK TABLE public.rab_finance_decisions IN SHARE MODE");
      off = writeOff(b, 1800, seen);
      while (!await w.one<number>("SELECT count(*)::int FROM pg_locks WHERE NOT granted AND relation='public.rab_finance_decisions'::regclass")) await rest(20);
      heard = answers([report(two, "lost")]);
      assert.equal(await Promise.race([heard.then(() => "booked"), rest(1000).then(() => "waits")]), "waits", "everything the decision says was read, and the charge stays as it was read");
    } finally { await blocker.query("COMMIT"); blocker.release(); }
    assert.deepEqual([(await off).httpStatus, await heard], [200, [200]]);
    assert.deepEqual((await decisions(b)).map((d) => [d["kind"], d["amount"], d["losses"], Number(d["charge_net_minor"])]), [["debt_written_off", 1800, [one.dispute], 1800]]);
    assert.deepEqual([await owes(b), await settled(one, 400)], [[1800, 0], [200, "won", 1800, [1400, 0], -1400]]);
  });

  it("write-offs of several charges are taken back while one of those charges is being written: it waits for that before it holds any account", async () => {
    const b = await buddy("order_of_locks"), charges = [await booking(b), await booking(b)], first = await payOut(b);
    for (const c of charges) await lost(c);
    for (const [i, c] of charges.entries()) assert.equal((await writeOff(c, NET, (2 - i) * NET)).httpStatus, 200);
    await first.back();
    assert.deepEqual(await owes(b), [0, 2 * NET], "premise");
    // What rab_write_payment does: the charge first, and then the accounts. It is the last of the two that are taken back.
    const writer = await pool.connect(), last = charges.map((c) => c.payment).sort()[1];
    let taking: ReturnType<typeof takeBack>;
    try {
      await writer.query("BEGIN; SET LOCAL lock_timeout='2s'");
      await writer.query("SELECT 1 FROM public.rent_buddy_booking_payments WHERE id=$1 FOR UPDATE", [last]);
      taking = takeBack(b, 2 * NET);
      while (!await w.one<number>("SELECT count(*)::int FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%rab_write_off_debt%' AND datname=current_database()")) await rest(20);
      await writer.query("SELECT 1 FROM public.payment_accounts WHERE owner_id=$1 ORDER BY id FOR NO KEY UPDATE", [b.party]);
    } finally { await writer.query("ROLLBACK"); writer.release(); }
    const taken = await taking;
    assert.deepEqual([taken.httpStatus, taken.body["takenBackMinor"], await owes(b), await payable(b)], [200, 2 * NET, [0, 0], 0]);
  });

  it("nothing is booked as Finance's without its decision: the API's role can neither post one nor reverse one", async () => {
    const b = await inDebt("no_decision"), [c] = b.gone as [Disputed], other = await paid("somebody_else"), id = randomUUID();
    const [theirs, portava] = [await account("user_payable", b.party), await account("platform_revenue")];
    const tries = (over: Partial<Parameters<typeof post>[0]>, kind: string | null = "debt_written_off", minor = NET) => post({ scope: "rab_finance", kind: "fee", key: `decision:${id}`, debit: portava, credit: theirs, minor: NET, ...over }, false, async (s) => kind &&
      s.query(`INSERT INTO public.rab_finance_decisions(id,kind,payment_id,losses,refunded_minor,charge_net_minor,credit_payouts,party_id,currency,amount_minor,operator_id,reason,evidence,previous) VALUES($1,$2,$3,'{}',0,0,'{}',$4,'USD',$5,$6,$7,'{}','{}')`, [id, kind, c.payment, b.party, minor, fin, WHY]));
    assert.deepEqual([await tries({}), await tries({ debit: theirs, credit: portava }, "write_off_taken_back", -NET)], ["booked", "booked"], "premise: with its decision it is");
    for (const [what, over, kind] of [["no decision", {}, null], ["another one's id", { key: `decision:${randomUUID()}` }], ["no id", { key: "by hand" }], ["another amount", { minor: NET - 1 }], ["another Buddy", { credit: await account("user_payable", other.party) }],
      ["the other way round", { debit: theirs, credit: portava }], ["another kind", { kind: "capture" }]] as Array<[string, Json, null?]>) assert.equal(await tries(over, kind), "RB409", what);

    const { decisionId } = (await writeOff(c, NET, NET)).body, api = await pool.connect();
    await booking(b); // so that the account itself could take the reversal
    try {
      for (const scope of ["rab_finance", "rab_payments"]) {
        await api.query("BEGIN; SET LOCAL ROLE service_role");
        await assert.rejects(api.query(reversalSql(lit(`decision:${decisionId}`), "rab_finance").replace("t.scope,", `${lit(scope)},`)), { code: "RB409" }, `only another decision takes one back: ${scope}`);
        await api.query("ROLLBACK");
      }
    } finally { await api.query("ROLLBACK"); api.release(); }
    assert.deepEqual([(await decisions(b)).length, await payable(b), await owes(b)], [1, NET, [0, 0]]);
  });

  it("a debt that was taken out of the journal under another name: the owner's report has a line for it until it is reversed, and nothing is written off meanwhile", async () => {
    const b = await inDebt("another_name"), [c] = b.gone as [Disputed], key = `by hand ${b.party}`, quiet = await paid("another_name_neighbour");
    assert.deepEqual(await listed(b.party, c.payment), [["payee_owes_platform", NET]]);
    assert.equal(await post({ scope: "anything", kind: "fee", key, debit: await account("platform_revenue"), credit: await account("user_payable", b.party), minor: NET }, true, async () => undefined), "booked", "premise: the API's own role can");
    const d = await debt(b);
    assert.deepEqual([d["debtMinor"], d["journalDebtMinor"], await listed(b.party, c.payment, quiet.party, quiet.payment)], [NET, 0, [["payee_balance_unexplained", NET]]]);
    assert.deepEqual([said(await writeOff(c, NET, NET)), await decisions(b)], [[409, "journal_differs"], []]);
    await booking(b); // the journal lets nobody but a chargeback take the account below zero
    await w.db.query(reversalSql(lit(key), "anything"));
    assert.deepEqual([await owes(b), await payable(b), await listed(b.party, c.payment)], [[NET, 0], 0, []]);
  });

  // ── D: an ordinary refund after a reviewed one ─────────────────────────────

  for (const [name, tax, commission, then, back, after] of [
    // 44.00 − 22.00 is the ordinary half: 4.00 of the fee, 2.00 of it tax.
    ["more", 200, 200, 1100, 600, { processor_clearing: -2200, user_payable: 2000, platform_revenue: 0, tax_withheld: 200 }],
    ["less", 50, 50, 1100, 300, { processor_clearing: -2200, user_payable: 1700, platform_revenue: 250, tax_withheld: 250 }],
    // 22.06 of 44.00 is 4.01 of the fee, and 2.00 of it tax. One more unit of the fee is allowed for rounding, which makes it 2.01.
    ["more", 200, 200, 1106, 601, { processor_clearing: -2194, user_payable: 1995, platform_revenue: 0, tax_withheld: 199 }],
  ] as const) it(`a reviewed refund that returned ${name} of the fee than its proportion, then an ordinary one of ${then / 100}: the tax goes back in proportion`, async () => {
    const b = await paid("reviewed");
    await review(b, tax, commission);
    assert.equal((await settleReviewedSegment(deps, { bookingId: b.booking, adminUserId: w.id.admin }, { state: "refund_due", refundDueMinor: 1100 }))?.httpStatus, 202);
    await hear();
    assert.deepEqual([(await row(b))["refunded"], (await row(b))["fee_back"], (await books(b))["tax_withheld"]], [1100, tax + commission, 400 - tax], "premise: the reviewed amounts");
    await refund(b, then);
    assert.deepEqual([(await row(b))["refunded"], (await row(b))["fee_back"], await books(b)], [1100 + then, back, after]);
  });

  // The Buddy had 14.00, 2.00 of the fee for the ordinary refund and what the review gave. Half of that is theirs to bear.
  for (const [given, had, revenue, tax] of [[0, 1600, 0, 300], [200, 1800, 0, 200], [400, 2000, -100, 200]] as const) it(`11.00 refunded by a review with ${given / 100}.00 of the fee, 11.00 the ordinary way, and half of the rest lost: the Buddy bears ${had / 200}.00, and no tax moves`, async () => {
    const b = await paid("reviewed_loss");
    await review(b, given / 2, given / 2, 1100);
    assert.equal((await settleReviewedSegment(deps, { bookingId: b.booking, adminUserId: w.id.admin }, { state: "refund_due", refundDueMinor: 1100 }))?.httpStatus, 202);
    await hear();
    await refund(b, 1100);
    assert.deepEqual([await figures(b), (await books(b))["tax_withheld"]], [["partially_refunded", had, 0, 0, given + 200], tax], "premise");
    const c = await lost(b, 1100), portava = 1100 - had / 2;
    assert.deepEqual([await figures(b), await payable(b), await listed(b.payment)], [["reversed", had / 2, 0, 0, given + 200 + portava], had / 2, []]);
    assert.deepEqual(await books(b), { processor_clearing: -1100, user_payable: had / 2, platform_revenue: revenue, tax_withheld: tax });
    await closed(c, "won");
    const asks = await settle(c);
    assert.deepEqual([said(asks), asks.body["feeGivenUpMinor"], said(await settle(c, portava))], [[409, "fee_given_up"], portava, [200, "won"]], "what went back for the loss, and nothing of the refunds' part");
    assert.deepEqual([await figures(b), await payable(b)], [["partially_refunded", had + portava, 0, 0, given + 200 + portava], had + portava]);
  });

  // What a review gives is known, so no more of a fee that was given up for a loss counts as the refund's than the ordinary refund took.
  for (const [given, ordinary, fee, tax] of [[0, 0, 267, 400], [0, 1100, 300, 300], [100, 0, 234, 350], [200, 0, 200, 300]] as const) it(`11.00 refunded by a review with ${given / 100}.00 of the fee${ordinary ? ", 11.00 the ordinary way," : ""} and a loss of 11.00 that was none: the ${fee / 100} given up for it are Portava's own, and no tax moves`, async () => {
    const b = await paid("reviewed_none");
    await review(b, given / 2, given / 2, 1100);
    assert.equal((await settleReviewedSegment(deps, { bookingId: b.booking, adminUserId: w.id.admin }, { state: "refund_due", refundDueMinor: 1100 }))?.httpStatus, 202);
    await hear();
    if (ordinary) await refund(b, ordinary);
    const back = given + ordinary * 800 / WHOLE, had = NET - 1100 - ordinary + back, before = await books(b);
    assert.deepEqual([await figures(b), before["tax_withheld"]], [["partially_refunded", had, 0, 0, back], tax], "premise");
    const c = await lost(b, 1100);
    assert.equal((await books(b))["tax_withheld"], tax);
    assert.deepEqual(await settled(c, fee), [200, "won", 0, [0, 0], had + fee]);
    assert.deepEqual([await figures(b), await books(b)], [["partially_refunded", had + fee, 0, 0, back + fee], { ...before, user_payable: had + fee, platform_revenue: before["platform_revenue"] - fee }]);
  });

  it("the review's refund cannot be read while a loss comes in: nothing is booked from half of it, and the next event books it once", async () => {
    const b = await paid("review_unreadable"), store = deps.store;
    await review(b, 0, 0, 1100);
    assert.equal((await settleReviewedSegment(deps, { bookingId: b.booking, adminUserId: w.id.admin }, { state: "refund_due", refundDueMinor: 1100 }))?.httpStatus, 202);
    await hear();
    await refund(b, 1100);
    const c = await opened(b, 1100), event = report(c, "lost"), before = [await figures(b), await journal(b), feesSent()];
    atStripe(c, "lost");
    let failed = 0;
    const no: any = new Proxy({}, { get: (_t, k) => k === "then" ? (ok: never, bad: never) => { failed++; return Promise.resolve({ data: null, error: { message: "timeout (stub)" } }).then(ok, bad); } : () => no });
    (deps as Json)["store"] = supabaseBookingPaymentStore(new Proxy(bridge.client as any, { get: (t, k) => k === "from" ? (name: string) => name === "rab_segment_decisions" ? no : t.from(name) : typeof t[k] === "function" ? t[k].bind(t) : t[k] }));
    assert.deepEqual([await answers([event]), failed > 0], [[503], true]);
    (deps as Json)["store"] = store;
    assert.deepEqual([await figures(b), await journal(b), feesSent()], before);
    // 16.00 of 22.00 were the Buddy's. 8.00 of the lost 11.00 are, and 3.00 Portava's.
    assert.deepEqual([await answers([event]), await figures(b), await payable(b), feesSent(), await listed(b.payment)], [[200], ["reversed", 800, 0, 0, 500], 800, [...(before[2] as number[]), 300], []]);
  });

  // ── F: an account below zero because of one charge ─────────────────────────

  it("a Buddy who owes for one charge: a refund of another that was not paid out is booked", async () => {
    const b = await inDebt("owes_refund"), c = await booking(b);
    await refund(c, 1100);
    assert.deepEqual([await figures(c), await payable(b), (await books(c))["user_payable"]], [["partially_refunded", 2700, 0, 0, 200], -900, 2700]);
  });

  it("a Buddy who owes for other charges: Portava's share of a loss that was none is taken back", async () => {
    const b = await inDebt("owes_share", 2);
    feeReturns = "refused";
    const c = await lost(await booking(b));
    assert.deepEqual([await figures(c), await payable(b)], [["reversed", 0, 0, 800, 0], -2 * NET], "premise: the fee never goes back, so Portava's 8.00 stand in the journal");
    atStripe(c, "won");
    await hear([report(c, "won")]);
    const answer = await settle(c);
    assert.deepEqual([said(answer), refusals], [[200, "won"], []]);
    assert.deepEqual([await figures(c), await payable(b), await books(c)], [["succeeded", NET, 0, 0, 0], -NET, { processor_clearing: -4400, user_payable: NET, platform_revenue: 400, tax_withheld: 400 }]);
  });

  // ── refunds that somebody makes by hand after the Buddy was paid ────────────

  describe("a refund made by hand at Stripe after the Buddy was paid for the charge comes off their next payouts, and Portava bears its part", () => {
    /** One charge, paid out in full: 36.00. */
    const paidOut = async (name: string) => { const b = await paid(name); assert.equal((await payOut(b)).amount, NET); return b; };
    const byHand = async (b: Pick<Paid, "intent">, minor: number) => { const ref = sim.control.refundByHand(b.intent, minor), events = sim.control.deliveries(); await hear(events); return { ref, events }; };
    /** What went back, what of the fee did, the balance, the open debt, and what the report says of the charge and the Buddy. */
    const stands = async (b: Paid) => { const r = await row(b); return [r["state"], r["refunded"], r["fee_back"], await payable(b), (await owes(b))[0], await listed(b.payment, b.party)]; };
    const owing = (minor: number) => [["payee_owes_platform", minor]];
    const bookingSays = (b: Paid) => w.one("SELECT payment_status FROM public.rent_buddy_bookings WHERE id=$1", [b.booking]);

    it("11.00 of 44.00: 9.00 are the Buddy's and 2.00 Portava's, and the 9.00 come off the next payout", async () => {
      const b = await paidOut("hand_part");
      await byHand(b, 1100);
      assert.deepEqual([await stands(b), feesSent(), await behind(b), refusals], [["partially_refunded", 1100, 200, -900, 900, owing(900)], [200], [[b.payment, 900]], []]);
      assert.deepEqual([await books(b), await bookingSays(b)], [{ processor_clearing: -3300 - 200 + 200, user_payable: 2700, platform_revenue: 300, tax_withheld: 300 }, "partial"]);
      await booking(b);
      assert.deepEqual([(await payOut(b, 1)).amount, await stands(b)], [2700, ["partially_refunded", 1100, 200, 0, 0, []]]);
    });

    it("all of it, and the Buddy earns nothing more: 36.00 stay in the report, and only Finance's decision ends them", async () => {
      const b = await paidOut("hand_whole");
      await byHand(b, WHOLE);
      assert.deepEqual([await stands(b), feesSent(), await bookingSays(b)], [["refunded", WHOLE, 800, -NET, NET, owing(NET)], [800], "refunded"]);
      assert.deepEqual([await plan(b, 1), await stands(b)], [null, ["refunded", WHOLE, 800, -NET, NET, owing(NET)]], "a month later nothing was written off by itself");
      assert.equal((await writeOff(b, NET, NET)).httpStatus, 200);
      assert.deepEqual([await stands(b), (await decisions(b)).map((d) => [d["kind"], d["amount"], d["operator_id"], d["reason"]])], [["refunded", WHOLE, 800, 0, 0, []], [["debt_written_off", NET, fin, WHY]]]);
    });

    it("a second one on the same charge, and every event again, late and out of order: each counts once", async () => {
      const b = await paidOut("hand_twice"), first = await byHand(b, 1100);
      assert.deepEqual(await stands(b), ["partially_refunded", 1100, 200, -900, 900, owing(900)]);
      sim.control.refundByHand(b.intent, 1100);
      const second = sim.control.deliveries();
      await hear([...second].reverse());
      const now = ["partially_refunded", HALF, 400, -1800, 1800, owing(1800)], booked = (await journal(b)).length;
      assert.deepEqual([await stands(b), feesSent()], [now, [200, 200]]);
      await hear([...first.events, ...second, ...first.events.map((d) => changed(d, {}))]);
      assert.deepEqual([await stands(b), feesSent(), (await journal(b)).length], [now, [200, 200], booked]);
    });

    it("half had gone back before the payout with its fee: only the part that was paid out is the Buddy's debt", async () => {
      const b = await paid("hand_after_ours");
      await refund(b, HALF);
      assert.equal((await payOut(b)).amount, 1800);
      await byHand(b, 1100);
      assert.deepEqual([await stands(b), feesSent()], [["partially_refunded", 3300, 600, -900, 900, owing(900)], [200]]);
    });

    it("11.00 had gone back by hand before the payout and kept its fee: that fee still waits for Finance, and the later one goes back by itself", async () => {
      const b = await paid("hand_both_sides");
      await byHand(b, 1100);
      assert.deepEqual([(await payOut(b)).amount, feesSent(), await listed(b.payment)], [2500, [], [["refund_fee_not_returned", 200]]], "premise");
      await byHand(b, 1100);
      assert.deepEqual([feesSent(), await stands(b)], [[200], ["partially_refunded", HALF, 200, -900, 900, [...owing(900), ["refund_fee_not_returned", 200]]]]);
      await byHand(b, HALF);
      assert.deepEqual([feesSent(), await stands(b)], [[200, 400], ["refunded", WHOLE, 600, -2700, 2700, [...owing(2700), ["refund_fee_not_returned", 200]]]], "27.00 of the 25.00 that were paid out: the 2.00 in the report are still Portava's to give");
    });

    it("half was lost in a dispute, and then the other half is refunded by hand: 18.00 each and 4.00 of fee each, nothing twice", async () => {
      const b = await paidOut("hand_after_loss"), c = await lost(b, HALF);
      assert.deepEqual([feesSent(), await payable(b)], [[400], -1800]);
      await byHand(b, HALF);
      assert.deepEqual([feesSent(), await figures(b), await payable(b), await owes(b), await listed(b.payment, b.party)], [[400, 400], ["reversed", 0, 0, 0, 800], -NET, [NET, 0], owing(NET)]);
      await hear([c.loss, ...sim.control.deliveries()]);
      assert.deepEqual([feesSent(), await payable(b)], [[400, 400], -NET]);
    });

    it("11.00 by hand, and then the other 33.00 are lost in a dispute: 36.00 and the whole fee in all", async () => {
      const b = await paidOut("hand_then_loss");
      await byHand(b, 1100);
      await lost(b, 3300);
      assert.deepEqual([feesSent(), await payable(b), await owes(b), await listed(b.payment, b.party)], [[200, 600], -NET, [NET, 0], owing(NET)]);
    });

    it("while a dispute on the charge is open the fee waits, and when it is won only the refund's part goes back", async () => {
      const b = await paidOut("hand_in_dispute"), c = await opened(b, HALF);
      await byHand(b, 1100);
      assert.deepEqual([feesSent(), (await row(b))["state"], (await row(b))["refunded"], await payable(b)], [[], "disputed", 1100, -1100]);
      await closed(c, "won");
      assert.deepEqual([feesSent(), await stands(b)], [[200], ["partially_refunded", 1100, 200, -900, 900, owing(900)]]);
    });

    for (const [given, sent, short] of [[100, [100], 900], [200, [], 900], [800, [], 300]] as const) it(`whoever refunded 11.00 had given ${given / 100}.00 of the fee back as well: only what is missing of 2.00 is sent`, async () => {
      const b = await paidOut(`hand_fee_${given}`);
      sim.control.refundByHand(b.intent, 1100);
      const events = sim.control.deliveries(), intent = { intentRef: b.intent, chargeModel: "direct" as const, recipientRef: b.recipient };
      assert.equal((await deps.provider.returnPlatformFee({ idempotencyKey: randomUUID(), intent, totalReturnedMinor: given })).status, "ok");
      asked = sim.requests.length;
      await hear([...events, ...sim.control.deliveries()]);
      assert.deepEqual([feesSent(), await stands(b)], [sent, ["partially_refunded", 1100, Math.max(given, 200), -short, short, owing(short)]]);
    });

    it("Stripe's answer to the fee is lost, or the request never arrives: asked again, and it goes back once", async () => {
      for (const how of ["answer", "request"] as const) {
        const b = await paidOut(`hand_lost_${how}`);
        asked = sim.requests.length;
        sim.control.refundByHand(b.intent, 1100);
        const events = sim.control.deliveries().filter((d) => d.rawBody.includes('"charge.refunded"'));
        if (how === "answer") sim.control.loseReplyTo("/refunds"); else feeReturns = "lost";
        assert.deepEqual([await answers(events), await payable(b), (await row(b))["fee_back"], await listed(b.payment)], [[503], -1100, 0, [["refund_fee_not_returned", 200]]], how);
        feeReturns = "done";
        await hear(events);
        assert.deepEqual([feesSent(), await stands(b)], [[200], ["partially_refunded", 1100, 200, -900, 900, owing(900)]], how);
      }
    });

    it("six workers hear of it at once: the fee goes back once", async () => {
      const b = await paidOut("hand_workers");
      sim.control.refundByHand(b.intent, 1100);
      const [event] = sim.control.deliveries().filter((d) => d.rawBody.includes('"charge.refunded"'));
      const events = [event!, ...Array.from({ length: 5 }, () => changed(event!, {}))];
      await Promise.all(events.map((d) => answers([d])));
      await hear(events);
      const now = await deps.provider.getPaymentIntent({ intentRef: b.intent, chargeModel: "direct", recipientRef: b.recipient });
      assert.deepEqual([now.status === "ok" && now.value.platformFeeRefundedMinor, await stands(b)], [200, ["partially_refunded", 1100, 200, -900, 900, owing(900)]]);
    });

    it("Stripe refuses the fee for good: the report keeps it, and it is asked for again before the next payout", async () => {
      const b = await paidOut("hand_refused");
      feeReturns = "refused";
      await byHand(b, 1100);
      assert.deepEqual(await stands(b), ["partially_refunded", 1100, 0, -1100, 1100, [["payee_owes_platform", 1100], ["refund_fee_not_returned", 200]]]);
      await booking(b);
      feeReturns = "done";
      asked = sim.requests.length;
      const next = await plan(b, 1);
      assert.deepEqual([next?.amount, await next?.send(), feesSent()], [2500, "requested", [200]]);
      assert.equal(await w.one("SELECT amount_minor::int FROM public.rent_buddy_monthly_payouts WHERE id=$1", [next!.id]), 2700, "36.00 less the Buddy's 9.00");
    });

    it("the refund fails at the bank later: the debt is gone, and the fee that went back is the Buddy's and counts for the next refund", async () => {
      const b = await paidOut("hand_fails"), { ref } = await byHand(b, 1100);
      sim.control.settleRefund(ref, "failed");
      await hear();
      assert.deepEqual([await stands(b), feesSent()], [["succeeded", 0, 200, 200, 0, []], [200]], "Stripe has no way to take a returned fee back");
      await byHand(b, 1100);
      assert.deepEqual([await stands(b), feesSent()], [["partially_refunded", 1100, 200, -900, 900, owing(900)], [200]]);
    });

    it("the payout is on its way when the refund comes: nothing is taken for paid or not paid until Stripe says which", async () => {
      for (const end of ["paid", "failed"] as const) {
        const b = await paid(`hand_meanwhile_${end}`), p = await plan(b);
        assert.deepEqual([p?.amount, await p?.send()], [NET, "requested"]);
        asked = sim.requests.length;
        await byHand(b, 1100);
        assert.deepEqual([feesSent(), (await row(b))["fee_back"], (await listed(b.payment))], [[], 0, [["refund_fee_not_returned", 200]]], "open, and in the report");
        const po = await w.one<string>("SELECT payout_ref FROM public.rent_buddy_monthly_payouts WHERE id=$1", [p!.id]);
        sim.control.payPayout(po);
        const arrived = sim.control.deliveries().find((d) => d.rawBody.includes('"payout.paid"'))!;
        if (end === "paid") {
          // The payout's own event sees to the fee. Its answer is lost once, and the event comes again.
          feeReturns = "lost";
          assert.deepEqual([await answers([arrived]), await payable(b)], [[503], -1100]);
          feeReturns = "done";
          await hear([arrived]);
          assert.deepEqual([feesSent(), await stands(b)], [[200], ["partially_refunded", 1100, 200, -900, 900, owing(900)]]);
        } else {
          await hear([changed(arrived, { type: "payout.failed" }, { status: "failed", failure_code: "account_closed" })]);
          assert.deepEqual([feesSent(), await stands(b), (await plan(b, 1))?.amount], [[], ["partially_refunded", 1100, 0, 2500, 0, [["refund_fee_not_returned", 200]]], 2500], "not paid out: as for any refund by hand before a payout");
        }
      }
    });

    it("a Buddy who pays Stripe's own fee: the books take the refund although that fee does not come back", async () => {
      const b = await paidOut("hand_stripe_fee"), clearing = await account("processor_clearing");
      const tries = async (minor: number) => post({ kind: "refund", key: `rabpay:${b.payment}:refunded:1`, debit: await account("user_payable", b.party), credit: clearing, minor });
      assert.deepEqual([await tries(NET), await tries(NET + 1)], ["booked", "PL402"]);
      await w.db.query(`UPDATE public.rent_buddy_booking_payments SET settlement=jsonb_set(coalesce(nullif(settlement,'null'),'{}'),'{providerFee}','{"paidBy":"recipient","amount":{"amountMinor":150,"currency":"USD"}}') WHERE id=$1`, [b.payment]);
      assert.deepEqual([await tries(NET + 150), await tries(NET + 151)], ["booked", "PL402"]);
      await w.db.query("UPDATE public.rent_buddy_booking_payments SET settlement=settlement-'providerFee' WHERE id=$1", [b.payment]);
    });
  });

  describe("who may leave a Buddy's account below zero", () => {
    let b: Awaited<ReturnType<typeof inDebt>>, other: Paid, c: Paid, clearing: string;
    before(async () => {
      beforeCase();
      b = await inDebt("may_owe");
      c = await booking(b);
      other = await paid("may_not");
      clearing = await account("processor_clearing");
      assert.equal(await payable(b), 0, "premise: one charge owes 36.00 and the other has 36.00");
    });
    const tries = async (kind: string, key: string, minor: number, party = b.party) => post({ kind, key, debit: await account("user_payable", party), credit: clearing, minor });

    it("a refund of the charge that has the money, up to what it has", async () => {
      assert.deepEqual([await tries("refund", `rabpay:${c.payment}:refunded:1`, NET), await tries("refund", `rabpay:${c.payment}:refunded:1`, NET + 1)], ["booked", "PL402"]);
      assert.equal(await tries("fee", `rabpay:${c.payment}:lossshare:0`, NET + 1), "PL402", "Portava's share of a loss");
    });
    it("no other kind, no other charge and no other party", async () => {
      for (const [kind, key] of [["fee", `rabpay:${c.payment}:providerfee:1`], ["payout", `rabpay:${c.payment}:refunded:1`], ["capture", `rabpay:${c.payment}:refunded:1`],
        ["refund", `rabpay:${b.gone[0]!.payment}:refunded:1`], ["refund", `rabpay:${other.payment}:refunded:1`], ["refund", `rabpay:${randomUUID()}:refunded:1`], ["refund", `rabpayout:${randomUUID()}:paid`]] as const) {
        assert.equal(await tries(kind, key, 1), "PL402", `${kind} ${key}`);
      }
      assert.equal(await tries("refund", `rabpay:${c.payment}:refunded:1`, NET + 1, other.party), "PL402", "another Buddy's account");
    });
    it("no key that only looks like this charge's", async () => {
      for (const minor of [1_000_000, NET + 1]) assert.equal(await tries("refund", `other:${c.payment}:refunded:1`, minor), "PL402", String(minor));
    });
    it("no share of a loss on a charge that has none", async () => {
      assert.equal(await tries("fee", `rabpay:${c.payment}:lossshare:0`, 1), "PL402");
    });
    it("a write-off that Finance takes back: exactly the decision's amount", async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const decide = async (kind: string, minor: number) => (await client.query(`INSERT INTO public.rab_finance_decisions(kind,payment_id,losses,refunded_minor,charge_net_minor,credit_payouts,party_id,currency,amount_minor,operator_id,reason,evidence,previous)
          VALUES($1,$2,'{}',0,0,'{}',$3,'USD',$4,$5,$6,'{}','{}') RETURNING id`, [kind, c.payment, b.party, minor, fin, WHY])).rows[0].id as string;
        const back = await decide("write_off_taken_back", -500), off = await decide("debt_written_off", 500);
        const ask = async (...args: unknown[]) => (await client.query("SELECT public.rab_may_owe($1,$2,$3,$4,$5,$6) AS may", args)).rows[0].may;
        assert.equal(await ask("rab_finance", "fee", `decision:${back}`, b.party, "USD", -500), true);
        for (const args of [["rab_finance", "fee", `decision:${back}`, b.party, "USD", -501], ["rab_finance", "fee", `decision:${back}`, b.party, "USD", -499], ["rab_finance", "fee", `decision:${back}`, b.party, "EUR", -500],
          ["rab_finance", "fee", `decision:${back}`, other.party, "USD", -500], ["rab_finance", "fee", `decision:${off}`, b.party, "USD", -500], ["rab_finance", "fee", `decision:${randomUUID()}`, b.party, "USD", -500],
          ["rab_payments", "fee", `decision:${back}`, b.party, "USD", -500], ["rab_payments", "refund", `rabpay:${c.payment}:refunded:1`, b.party, "EUR", -1], ["trail_fare", "refund", `rabpay:${c.payment}:refunded:1`, b.party, "USD", -1]]) {
          assert.equal(await ask(...args), false, args.join(" "));
        }
      } finally { await client.query("ROLLBACK"); client.release(); }
    });
  });

  it("a booking the Buddy's account cannot take is answered as that, and nothing is written", async () => {
    const b = await buddy("too_low"), c = await booking(b), other = await booking(b);
    sim.control.refundByHand(c.intent, WHOLE);
    await hear();
    feeReturns = "refused";
    await lost(other);
    const undone = await lost(c, 1100);
    // 36.00 − 44.00 for the refunded charge, −36.00 + 36.00 for the lost one; the 11.00 lost after the refund are Portava's.
    assert.deepEqual([await payable(b), (await row(c))["adjustment"]], [-800, 1100], "premise");
    atStripe(undone, "won");
    await hear([report(undone, "won")]);
    const before = await everything(c), answer = await settle(undone);
    assert.deepEqual([said(answer), [...new Set(refusals)]], [[409, "balance_too_low"], ["PL402"]]);
    assert.deepEqual([await everything(c), await payable(b)], [before, -800]);
  });

  /** The journal as it would be if it refused every refund of a charge that was paid out: rab_may_owe allows them. */
  const mayOwe = () => w.one<string>("SELECT pg_get_functiondef('public.rab_may_owe(text,text,text,uuid,text,bigint)'::regprocedure)");
  let allows: string | null = null;
  const strictJournal = async () => {
    allows = await mayOwe();
    const strict = allows.replace("ELSE b.payable_booked>=", "ELSE p.payout_id IS NULL AND b.payable_booked>=");
    assert.notEqual(strict, allows, "premise");
    await w.db.query(strict);
  };
  afterEach(async () => { if (allows !== null) await w.db.query(allows); allows = null; });

  /** Paid out, then 1.00 refunded by hand that the books do not take, then half lost: the loss is booked, and its fee went back at Stripe alone. */
  async function unbooked(name: string) {
    const b = await paid(name);
    await payOut(b);
    await strictJournal();
    sim.control.refundByHand(b.intent, 100);
    const refunded = sim.control.deliveries().filter((d) => d.rawBody.includes('"charge.refunded"'));
    assert.deepEqual(await answers(refunded), [503], "premise");
    const c = await opened(b, HALF), loss = report(c, "lost");
    atStripe(c, "lost");
    assert.deepEqual([await answers([loss]), feesSent(), await figures(c)], [[503], [400], ["reversed", 1800, 0, 400, 0]], "premise");
    return { ...c, refunded, waiting: [loss, ...sim.control.deliveries()] };
  }

  it("a refund the books could not take, and the dispute after it was lost and then won: settling it books both", async () => {
    const c = await unbooked("refund_and_win");
    await closed(c, "won");
    const before = await everything(c), asks = await settle(c);
    assert.deepEqual([said(asks), asks.body["feeGivenUpMinor"], await everything(c)], [[409, "fee_given_up"], 382, before], "4.00 went back, and 0.18 of it belong to the refund");
    assert.deepEqual(said(await settle(c, 382)), [200, "won"]);
    const now = async () => [await figures(c), (await row(c))["refunded"], await payable(c), await owes(c), feesSent()];
    const booked = [["partially_refunded", 3900, 0, 0, 400], 100, 300, [0, 0], [400]];
    assert.deepEqual([await now(), (await decisions(c)).map((d) => d["amount"])], [booked, [382]], "36.00 paid out, and 4.00 less 1.00 left");
    await hear(c.refunded);
    assert.deepEqual([await now(), (await plan(c, 1))?.amount], [booked, 300], "the refund's own event adds nothing");
  });

  it("a refund the books cannot take, and the dispute brings nothing in: refused as that, and nothing is written or sent", async () => {
    const c = await unbooked("refund_and_loss");
    await closed(c, "won");
    atStripe(c, "lost");
    const open = await opened(c, 100);
    for (const d of [c, open]) {
      const before = await everything(c);
      assert.deepEqual([said(await settle(d)), await everything(c), await payable(c), feesSent()], [[409, "balance_too_low"], before, -1800, [400]], d === open ? "still open" : "lost");
    }
  });

  it("a fee that Stripe returned and the books could not take: it is not sent again, the line stays, and the guide says to look first", async () => {
    const c = await unbooked("fee_unbooked");
    assert.deepEqual([await answers(c.waiting), feesSent(), await listed(c.payment, c.party)], [[503, 503], [400], [["loss_fee_not_returned", 400], ["payee_owes_platform", 1800]]]);
    // Nothing here knows that Stripe has returned it. A person who returned the 4.00 in the line would pay it twice.
    assert.match(GUIDE.split("\n").find((l) => l.startsWith("- `loss_fee_not_returned`"))!, /look at what went back already.*Return only what is missing.*Settle the dispute first/);
    await booking(c);
    assert.deepEqual([await answers(c.waiting), feesSent(), await listed(c.payment, c.party), (await row(c))["fee_back"]], [[200, 200], [400, 19], [], 419], "once the account can take both, they are booked, and 0.19 go with the refund");
  });

  it("two losses that were none, settled one after the other: each decision gives up its own part of the fee", async () => {
    const b = await paid("own_part"), losses = [await lost(b, HALF), await lost(b, HALF)];
    for (const c of losses) {
      await closed(c, "won");
      assert.equal((await settle(c)).body["feeGivenUpMinor"], 400);
      assert.deepEqual(said(await settle(c, 400)), [200, "won"]);
    }
    assert.deepEqual([(await decisions(b)).map((d) => d["amount"]), feesSent(), await payable(b)], [[400, 400], [400, 400], WHOLE]);
  });

  it("a fee was given up, and another loss then grows into it: nothing more is given up", async () => {
    const b = await paid("grows"), one = await lost(b, HALF);
    await settled(one, 400);
    const two = await lost(b, 1100);
    await closed(two, "lost", { amount: 3300 });
    const answer = await settle(two);
    assert.deepEqual([said(answer), answer.body["feeGivenUpMinor"], await figures(b), feesSent()], [[200, "lost"], 0, ["reversed", 900, 0, 0, 600], [400, 200]]);
  });

  // 4344 names these rows: written before disputes were kept, or by hand. Such a charge stays held, and no payout can be enabled while one is there.
  for (const [state, kept] of [["reversed", "'{}'"], ["disputed", "disputes"]] as const) it(`an older charge is ${state} and its disputes do not say why: settling one that was won refuses as that, and settles nothing`, async () => {
    const c = await opened(await paid("older"));
    if (kept === "disputes") await closed(c, "won");
    else atStripe(c, "won");
    await legacy(c, state, kept);
    const line = [[`${state}_unexplained`, null]], answer = await settle(c);
    assert.deepEqual([said(answer), answer.body["state"], await decisions(c)], [[409, "state_unexplained"], state, []]);
    assert.deepEqual([await figures(c), await payable(c), await listed(c.payment)], [[state, NET, NET, 0, 0], NET, line]);
  });

  it("an older charge is reversed and no dispute says why: the one that Stripe calls lost does, and is booked", async () => {
    const c = await opened(await paid("older_lost"));
    atStripe(c, "lost");
    await legacy(c, "reversed", "'{}'");
    assert.deepEqual([said(await settle(c)), await figures(c), await payable(c), await listed(c.payment)], [[200, "lost"], ["reversed", 0, 0, 0, 800], 0, []]);
  });

  // ── G: lost for another amount ─────────────────────────────────────────────

  it("lost, and Stripe now names a smaller amount: the loss is booked anew once the fee that went back for it is accepted", async () => {
    const c = await lost(await paid("smaller"));
    await closed(c, "lost", { amount: HALF });
    assert.equal(await heldFor(c), "amount_changed");
    const before = await everything(c), asks = await settle(c);
    assert.deepEqual([said(asks), asks.body["feeGivenUpMinor"], await everything(c)], [[409, "fee_given_up"], 400, before], "8.00 went back and half of it is due");
    const answer = await settle(c, 400);
    assert.deepEqual([said(answer), answer.body["feeGivenUpMinor"]], [[200, "lost"], 400]);
    // 36.00 less the Buddy's half, and the 4.00 that cannot be fetched back.
    assert.deepEqual([await figures(c), await payable(c), await standing(c), feesSent()], [["reversed", 2200, 0, 0, 800], 2200, [HALF], [800]]);
    assert.deepEqual([await chargebacks(c), await listed(c.payment)], [[[-WHOLE, "reversed"], [-HALF, "stands"]], []]);
  });

  it("lost, its fee not returned yet, and Stripe now names a smaller amount: only the fee for that amount goes back", async () => {
    const c = await unfunded(await opened(await paid("smaller_unfunded")));
    await closed(c, "lost", { amount: HALF });
    assert.deepEqual([feesSent(), said(await settle(c)), feesSent()], [[], [200, "lost"], [400]]);
    assert.deepEqual([await figures(c), await payable(c), await standing(c)], [["reversed", 1800, 0, 0, 400], 1800, [HALF]]);
  });

  it("lost, and Stripe now names a larger amount: the rest is booked and the rest of the fee goes back", async () => {
    const c = await lost(await paid("larger"), 1100);
    assert.deepEqual([await figures(c), feesSent()], [["reversed", 2700, 0, 0, 200], [200]]);
    await closed(c, "lost", { amount: 3300 });
    const answer = await settle(c);
    assert.deepEqual([said(answer), answer.body["feeGivenUpMinor"]], [[200, "lost"], 0]);
    assert.deepEqual([await figures(c), await payable(c), await standing(c), feesSent()], [["reversed", 900, 0, 0, 600], 900, [3300], [200, 400]]);
  });

  for (const [was, amount, given] of [["lost", 1100, 400], ["won", 5000, 0]] as const) it(`${was} for 22.00, and won with ${amount / 100}.00 by what Stripe says now: settled, and nothing is lost`, async () => {
    const c = await opened(await paid(`won_after_${was}`), HALF);
    await closed(c, was);
    await closed(c, "won", { amount });
    assert.ok(await heldFor(c), "premise");
    assert.deepEqual([said(await settle(c, given)), await heldFor(c)], [[200, "won"], null]);
    assert.deepEqual([await figures(c), await payable(c), await standing(c)], [["succeeded", NET + given, 0, 0, given], NET + given, []]);
  });

  for (const [name, now, reason, error] of [["more than the charge has", { amount: 5000 }, "amount_changed", "exceeds_charge"], ["another currency", { currency: "eur" }, "currency_differs", "evidence_does_not_match"]] as const) {
    it(`a loss of ${name} stays refused and held`, async () => {
      const c = await lost(await paid("refused"), 1100);
      sim.control.changeDispute(c.dispute, now);
      await hear([report(c, "lost", now)]);
      const before = await everything(c);
      assert.equal(await heldFor(c), reason);
      assert.deepEqual([said(await settle(c)), await everything(c), await payable(c)], [[409, error], before, 2700]);
    });
  }

  it("two losses that are more than the charge has only together: the second stays refused and held", async () => {
    const b = await paid("two_above"), one = await lost(b, 3300), two = await opened(b, HALF);
    await closed(two, "lost");
    const before = await everything(b);
    assert.equal(await heldFor(two), "exceeds_charge");
    assert.deepEqual([said(await settle(two)), await everything(b), await payable(b), await standing(one)], [[409, "exceeds_charge"], before, 900, [3300]]);
  });

  // ── I: lost, won, and lost again ───────────────────────────────────────────

  it("lost, settled as won, and lost again: the second loss is a booking of its own, stands once, and is the one that is undone", async () => {
    const c = await lost(await paid("again")), key = `rabpay:${c.payment}:dispute:${c.dispute}:lost`;
    await closed(c, "won");
    assert.equal((await settle(c, 800)).httpStatus, 200);
    assert.deepEqual([await figures(c), await standing(c)], [["succeeded", WHOLE, 0, 0, 800], []], "premise: undone, and the 8.00 stay with the Buddy");

    const second = await closed(c, "lost", { at: seconds(2) });
    assert.equal(await heldFor(c), "outcome_changed");
    const answer = await settle(c);
    assert.deepEqual([said(answer), answer.body["feeGivenUpMinor"]], [[200, "lost"], 0]);
    assert.deepEqual(await chargebacks(c), [[-WHOLE, "reversed"], [-WHOLE, "stands"]]);
    const keys = (await journal(c)).filter((t) => t["kind"] === "chargeback").map((t) => t["key"]);
    assert.ok(keys[0] === key && new RegExp(`^${key}:[0-9]{13}$`).test(keys[1]), keys.join(" "));
    const stands = async () => assert.deepEqual([await figures(c), await payable(c), await standing(c), await listed(c.payment)], [["reversed", 0, 0, 0, 800], 0, [WHOLE], []]);
    await stands();

    const before = await journal(c);
    await hear([changed(second, {}), report(c, "lost", { at: seconds(3) })]);
    assert.deepEqual(await journal(c), before, "the second loss reported again");
    await stands();

    await closed(c, "won", { at: seconds(4) });
    assert.equal((await settle(c, 800)).httpStatus, 200);
    assert.deepEqual(await chargebacks(c), [[-WHOLE, "reversed"], [-WHOLE, "reversed"]]);
    assert.deepEqual([await figures(c), await payable(c), await standing(c), feesSent()], [["succeeded", WHOLE, 0, 0, 800], WHOLE, [], [800]]);
  });

  it("the journal itself takes no second chargeback for a dispute that has one standing", async () => {
    const c = await lost(await paid("second_chargeback")), key = `rabpay:${c.payment}:dispute:${c.dispute}:lost:1`;
    const [debit, credit] = [await account("user_payable", c.party), await account("processor_clearing")];
    assert.notEqual(await post({ kind: "chargeback", key, debit, credit, minor: WHOLE }), "booked");
  });

  // ── J: two bookings on the same accounts ───────────────────────────────────

  /** Two bookings at once: the second starts while the first has its accounts and waits for the Buddy's balance, and then waits for the first. */
  async function atOnce<A, B>(b: Buddy, first: () => Promise<A>, second: () => Promise<B>): Promise<[A, B]> {
    const balance = await account("user_payable", b.party);
    const gate = await pause({ query: (sql, args) => w.db.query(sql.replace("WHERE id=", "WHERE account_id="), args) }, "payment_account_balances", balance);
    try {
      const one = first();
      await gate.waiting(1);
      const two = second();
      await gate.waiting(2);
      await gate.resume();
      return await Promise.all([one, two]);
    } finally { await gate.resume(); }
  }
  /** Somebody else's posting on two of the accounts a loss is booked on. It takes Portava's first. */
  async function plainPosting(b: Buddy) {
    const [credit, debit] = [await account("user_payable", b.party), await account("platform_revenue")];
    assert.ok(debit < credit, "premise: the other order");
    return () => post({ scope: "fixture", kind: "fee", key: randomUUID(), debit, credit, minor: 100 }, true);
  }

  it("a loss booked at the same time as another posting on the same accounts: no deadlock, and both are booked", async () => {
    const c = await opened(await paid("other_posting")), plain = await plainPosting(c);
    atStripe(c, "lost");
    assert.deepEqual([await atOnce(c, () => answers([report(c, "lost")]), plain), refusals], [[[200], "booked"], []]);
    assert.deepEqual([await figures(c), await payable(c)], [["reversed", 0, 0, 0, 800], 100]);
  });

  it("one charge of a Buddy lost while another is being paid: no deadlock, and both are booked", async () => {
    const b = await buddy("same_time"), one = await opened(await booking(b)), two = await unheard(b), events = sim.control.deliveries();
    atStripe(one, "lost");
    const [loss, capture] = await atOnce(b, () => answers([report(one, "lost")]), () => answers(events));
    assert.deepEqual([loss, [...new Set(capture)], refusals], [[200], [200], []]);
    assert.deepEqual([await figures(one), await figures(two), await payable(b)], [["reversed", 0, 0, 0, 800], ["succeeded", NET, 0, 0, 0], NET]);
  });

  it("a settlement that takes a write-off back, at the same time as another posting: no deadlock, and both are booked", async () => {
    const b = await inDebt("take_back"), [c] = b.gone as [Disputed], plain = await plainPosting(b);
    assert.equal((await writeOff(c, NET, NET)).httpStatus, 200);
    atStripe(c, "won");
    assert.deepEqual([await atOnce(b, async () => said(await settle(c, 800)), plain), refusals], [[[200, "won"], "booked"], []]);
  });

  // ── L, M: reports older and younger than a reading ─────────────────────────

  for (const [is, amount, given, why, state] of [["won", WHOLE, 800, "outcome_changed", "disputed"], ["lost", HALF, 400, "amount_changed", "reversed"]] as const) {
    it(`settled as ${is} for ${amount / 100}.00: an event from before the reading that says 44.00 were lost contradicts nothing; one from after it does`, async () => {
      const c = await openedEarlier(await paid("late_event"));
      await closed(c, "lost", { at: seconds(-120) });
      await closed(c, is, { amount, at: seconds(-90) });
      assert.equal((await settle(c, given)).httpStatus, 200);
      const before = await everything(c);
      await hear([report(c, "lost", { at: seconds(-60) })]);
      assert.deepEqual([await heldFor(c), await everything(c)], [null, before]);
      await hear([report(c, "lost", { at: seconds(5) })]);
      assert.deepEqual([await heldFor(c), (await row(c))["state"], await standing(c)], [why, state, is === "won" ? [] : [amount]]);
    });
  }

  it("settled while it was still open here: nobody decided anything, so an older event that contradicts it holds the dispute again", async () => {
    const c = await openedEarlier(await paid("still_open"));
    atStripe(c, "won");
    assert.deepEqual(said(await settle(c)), [200, "won"]);
    await hear([report(c, "lost", { at: seconds(-60) })]);
    assert.deepEqual([await heldFor(c), (await row(c))["state"]], ["outcome_changed", "disputed"]);
    // This time there is a contradiction to decide, and the decision keeps such events out.
    const decided = await settle(c);
    assert.deepEqual([said(decided), typeof decided.body["decisionId"], await heldFor(c), await figures(c)], [[200, "won"], "string", null, ["succeeded", NET, 0, 0, 0]]);
    await hear([report(c, "lost", { at: seconds(-30) })]);
    assert.deepEqual([await heldFor(c), await figures(c)], [null, ["succeeded", NET, 0, 0, 0]]);
  });

  it("an event from later in the same second as that reading does hold the dispute again", async () => {
    stopAt(600);
    const c = await lost(await paid("same_second"));
    await closed(c, "won");
    assert.equal((await settle(c, 800)).httpStatus, 200);
    stopped! += 300;
    await hear([report(c, "lost")]);
    assert.equal(await heldFor(c), "outcome_changed");
  });

  it("a fee that went back re-reads the charge: a refund from later in the same second is still booked", async () => {
    const c = await opened(await paid("same_second_fee"), HALF);
    stopAt(600);
    await closed(c, "lost");
    assert.deepEqual([feesSent(), await figures(c)], [[400], ["reversed", 1800, 0, 0, 400]]);
    stopped! += 300;
    sim.control.refundByHand(c.intent, 1100);
    await hear();
    // 11.00 back, and of the 33.00 left 22.00 lost: 27.00 × 2/3 = 18.00 are the Buddy's, 4.00 Portava's, 2.00 the refund's fee.
    assert.deepEqual([(await row(c))["refunded"], await figures(c), feesSent()], [1100, ["reversed", 900, 0, 0, 600], [400, 200]]);
  });

  it("a refund that failed re-reads the charge: a refund from later in the same second is still booked", async () => {
    const b = await paid("same_second_refund");
    sim.control.nextRefundIs("pending");
    await refund(b, 1100);
    assert.equal((await row(b))["refunded"], 1100);
    stopAt(600);
    await turnDown(b);
    await hear();
    assert.equal((await row(b))["refunded"], 0, "the bank sent it back");
    stopped! += 300;
    sim.control.refundByHand(b.intent, 500);
    await hear();
    assert.equal((await row(b))["refunded"], 500);
  });

  it("a refund that failed in the same second as the charge's last event: its money is back on the charge all the same", async () => {
    const b = await paid("same_second_fall");
    sim.control.nextRefundIs("pending");
    await refund(b, 1100);
    stopAt(100);
    sim.control.refundByHand(b.intent, 500);
    await hear();
    assert.equal((await row(b))["refunded"], 1600, "premise");
    stopped! += 500;
    await turnDown(b);
    await hear();
    assert.equal((await row(b))["refunded"], 500);
  });

  // ── U: a lost fare whose payer's account is erased ─────────────────────────

  it("a lost fare booked against a payer who is erased afterwards is written off once, against that payer's account", async () => {
    const payer = await person("fare_payer"), f = await fare(payer), kept = await fare(await person("fare_kept"));
    const run = await recoverFareChargebacks(deps.ledger, true);
    assert.deepEqual([run.posted, run.refused, await listed(f.id, kept.id)], [2, {}, []], "premise: both are booked against their payers");
    const owed = await w.one<string>("SELECT a.id FROM public.payment_accounts a JOIN public.payment_parties p ON p.id=a.owner_id WHERE p.profile_id=$1 AND a.account_type='user_receivable'", [payer]);
    const stands = () => w.one("SELECT balance_minor::int FROM public.payment_account_balances WHERE account_id=$1", [owed]);
    await w.db.query("DELETE FROM public.profiles WHERE id=$1", [payer]);
    assert.deepEqual([await stands(), await listed(f.id, kept.id)], [-60, [["booked_against_erased_account", 60]]]);
    const presses = [...await Promise.all([giveUp(f), giveUp(f)]), await giveUp(f)], first = presses[0]!;
    assert.deepEqual(presses.map((a) => [a.httpStatus, a.body["decisionId"], a.body["writtenOffNowMinor"]]), Array(3).fill([200, first.body["decisionId"], 60]));
    assert.equal(presses.filter((a) => a.body["replayed"] === false).length, 1, "twice at once and once more: one decision");
    assert.deepEqual([await bookedBy(first), await stands(), await listed(f.id)], [{ platform_revenue: -60, user_receivable: 60 }, 0, []], "the payer's account stands at nothing, and Portava bears it");
    assert.deepEqual(said(await giveUp(kept)), [409, "payer_still_has_an_account"]);
  });

  it("a lost fare that was never booked is written off as before", async () => {
    const payer = await person("fare_unbooked"), f = await fare(payer);
    await w.db.query("DELETE FROM public.profiles WHERE id=$1", [payer]);
    const answer = await giveUp(f);
    assert.deepEqual([answer.httpStatus, answer.body["replayed"], await bookedBy(answer), await listed(f.id)], [200, false, { platform_revenue: -60, processor_clearing: 60 }, []]);
  });

  // ── V: which charge a debt is from, and what an old write-off still covers ─

  describe("a debt names the charge that took it, and a write-off covers that and nothing later", () => {
    const tick = () => { stopped = (stopped ?? Date.now()) + 3000; };
    const byHand = async (b: Pick<Paid, "intent">, minor: number) => { tick(); const ref = sim.control.refundByHand(b.intent, minor); await hear(); return ref; };
    const fails = async (ref: string) => { tick(); sim.control.settleRefund(ref, "failed"); await hear(); };
    const loses = async (b: Paid, minor: number) => { tick(); return lost(b, minor); };
    /** Stripe says won after all, and Finance settles it. */
    const turnsWon = async (c: Disputed) => {
      tick(); atStripe(c, "won"); await hear([report(c, "won")]); tick();
      const first = await settle(c), again = first.body["error"] === "fee_given_up" ? await settle(c, Number(first.body["feeGivenUpMinor"])) : first;
      assert.equal(again.httpStatus, 200);
    };
    const returned = async (b: Paid, minor: number) => assert.equal((await deps.provider.returnPlatformFee({ idempotencyKey: randomUUID(), totalReturnedMinor: minor,
      intent: { intentRef: b.intent, chargeModel: "direct", recipientRef: b.recipient } })).status, "ok");
    const forgive = async (b: Paid, minor: number, seen = minor) => assert.deepEqual(said(await writeOff(b, minor, seen)), [200, undefined]);
    const pays = async (b: Buddy, n: number) => (await plan(b, n))?.amount ?? 0;
    beforeEach(() => stopAt(0));

    for (const [what, first] of [["a refund by hand", byHand], ["a lost dispute", loses]] as const) it(`${what} that a later payout made good is behind no debt any more: the next debt is the other charge's`, async () => {
      for (let k = 0; k < 3; k++) {
        const one = await paid(`made_good_${k}`);
        await payOut(one);
        await first(one, 1100);
        const gone = (await owes(one))[0] as number, two = await booking(one);
        assert.equal((await payOut(one, 1)).amount, NET - gone);
        assert.deepEqual(await behind(one), []);
        const ref = await byHand(two, 1100);
        assert.deepEqual([await behind(one), said(await writeOff(one, 900, 900))], [[[two.payment, 900]], [409, "not_this_charge"]]);
        await forgive(two, 900);
        await fails(ref);
        assert.deepEqual([await owes(one), await pays(one, 2)], [[0, 900], 200], "the refund failed, so 2.00 of its fee are the Buddy's, and what was written off is nobody's");
      }
    });

    it("two charges in one payout, one refunded before it and one after: the debt is the second one's", async () => {
      for (let k = 0; k < 4; k++) {
        const before = await paid(`one_payout_${k}`);
        await refund(before, 1100);
        const later = await booking(before);
        assert.equal((await payOut(before)).amount, 2700 + NET);
        await byHand(later, 1100);
        assert.deepEqual([await behind(before), said(await writeOff(before, 900, 900))], [[[later.payment, 900]], [409, "not_this_charge"]]);
      }
    });

    it("what a payout held back for an open dispute is not owed again once that is lost", async () => {
      const one = await paid("held_back");
      await payOut(one);
      tick();
      const c = await opened(one, 1100), two = await booking(one);
      assert.equal((await payOut(one, 1)).amount, NET - 1100, "held back from the second charge");
      tick();
      await closed(c, "lost");
      await byHand(two, HALF);
      // 18.00 for the second charge. The first had 11.00 held back and lost 9.00 of it.
      assert.deepEqual([await owes(one), await behind(one)], [[1600, 0], [[two.payment, 1600]]]);
      await forgive(two, 1600);
      assert.deepEqual([await owes(one), await payable(one)], [[0, 0], 0]);
    });

    it("what a charge had gained and then lost again was never paid out for it: no more than was paid out is written off for it", async () => {
      const one = await paid("gained"), two = await booking(one);
      await payOut(one);
      await byHand(two, WHOLE);
      const c = await loses(one, 1100);
      await turnsWon(c); // Portava's 2.00 stay with the Buddy
      await loses(one, HALF);
      const [debtNow] = await owes(one) as [number], { [one.payment]: first, [two.payment]: second } = Object.fromEntries(await behind(one)) as Record<string, number>;
      const now = await w.one<number>("SELECT c.net_minor::int FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_charge_position(p) c WHERE p.id=$1", [one.payment]);
      assert.deepEqual([first, second, debtNow], [NET - now, NET, 2 * NET - now]);
    });

    it("a write-off for a refund that failed does not cover a later one", async () => {
      const b = await paid("later_refund");
      await payOut(b);
      const ref = await byHand(b, 1100);
      await forgive(b, 900);
      await fails(ref);
      assert.deepEqual(await owes(b), [0, 900]);
      await byHand(b, 1100);
      assert.equal((await owes(b))[0], 900);
    });

    it("written off before the fee was back: the fee comes off it, and a second refund is owed in full", async () => {
      const b = await paid("fee_after");
      await payOut(b);
      tick();
      sim.control.refundByHand(b.intent, 1100);
      const events = sim.control.deliveries();
      feeReturns = "lost";
      await answers(events);
      await forgive(b, 1100);
      feeReturns = "done";
      tick();
      await hear(events.map((d) => sim.control.sign(d.rawBody, d.endpoint)));
      await hear();
      await byHand(b, 1100);
      assert.equal((await owes(b))[0], 900);
    });

    // The total that Stripe states is the same whichever of the two failed, so the one written off is taken to be the one that stands.
    it("two equal refunds by hand, the first written off, and then one of them fails: what is left is the one written off", async () => {
      const b = await paid("which_one");
      await payOut(b);
      const ref = await byHand(b, 1100);
      await forgive(b, 900);
      await byHand(b, 1100);
      assert.deepEqual(await owes(b), [900, 0]);
      await fails(ref);
      assert.deepEqual([(await owes(b))[0], await pays(b, 1)], [0, 0]);
    });

    for (const [name, before] of [["credit_back", 0], ["credit_back_refunded", 1100]] as const) it(`a write-off never becomes money to pay out when a payout of credits comes back (${before / 100}.00 refunded first)`, async () => {
      const b = await paid(name);
      if (before) await refund(b, before);
      await payOut(b);
      await turnsWon(await loses(b, 1100));
      const credit = await payOut(b, 1);
      assert.ok(credit.amount > 0, "premise");
      if (before) await loses(b, 3300); else await byHand(b, 1100);
      const [owing] = await owes(b) as [number];
      await forgive(b, owing);
      assert.deepEqual([await owes(b), await pays(b, 2)], [[0, 0], 0]);
      tick();
      await credit.back();
      assert.equal(await pays(b, 2), 0);
    });

    for (const [what, commission, reviewed, kept, hand, paidFirst] of [
      ["20.00 with 2.00 of the fee, then 23.00 of the other 24.00, after the payout", 200, 2000, 1800, 2300, true],
      ["the same before the payout", 200, 2000, 1800, 2300, false],
      ["all of the service and none of the tax, then 2.00 of that", 400, 4000, 0, 200, false]] as const) it(`a review gave back ${what}: it is booked, and the Buddy gives back no more than they had`, async () => {
      const b = await paid("beyond_review");
      await review(b, 0, commission, reviewed);
      sim.control.refundByHand(b.intent, reviewed);
      sim.control.deliveries();
      await returned(b, commission);
      await hear();
      assert.equal(await payable(b), kept, "premise");
      if (paidFirst) assert.equal((await payOut(b)).amount, kept);
      tick();
      sim.control.refundByHand(b.intent, hand);
      assert.deepEqual([(await answers()).filter((x) => x !== 200), refusals], [[], []]);
      const r = await row(b), net = WHOLE - 800 - r["refunded"] + r["fee_back"];
      assert.equal(r["refunded"], reviewed + hand);
      assert.ok(await w.one<number>("SELECT x.fee_target_minor::int FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_loss_share(p) x WHERE p.id=$1", [b.payment]) >= r["refunded"] - NET, "the fee to be back leaves the charge at nothing or more");
      assert.deepEqual([paidFirst ? net >= 0 : true, await payable(b)], [true, paidFirst ? net - kept : net]);
    });

    it("a refund from before the payout failed after it and its money was paid out: the next refund brings its fee back by itself", async () => {
      const b = await paid("failed_since"), ref = await byHand(b, 1100);
      assert.equal((await payOut(b)).amount, 2500);
      await fails(ref);
      assert.equal((await payOut(b, 1)).amount, 1100);
      asked = sim.requests.length;
      await byHand(b, 1100);
      assert.deepEqual(feesSent(), [200]);
    });

    it("Finance returned the fee of a refund from before the payout: a later refund brings its own back by itself", async () => {
      const b = await paid("fee_by_finance");
      await byHand(b, 1100);
      assert.equal((await payOut(b)).amount, 2500);
      tick();
      await returned(b, 200);
      await hear();
      asked = sim.requests.length;
      await byHand(b, 1100);
      assert.deepEqual([feesSent(), (await row(b))["fee_back"]], [[200], 400]);
    });
  });
});
