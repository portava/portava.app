/**
 * rabSinglePayoutPath.db.test.ts: one safe path for monthly Buddy payouts (migration 4394,
 * services/payments/bookingPayments/payoutReconciliation.ts, src/scripts/reconcile-payout).
 *
 *   Ana pays a Buddy USD 44.00 = 40.00 service + 4.00 tax. Commission is 4.00, so 36.00 is the Buddy's to be paid out.
 *   The payout is sent, and the answer to that never arrives. Or it was never sent, and nobody here can tell.
 *
 * The first part runs the real Stripe adapter, production store and routes on the migrated schema, in a database of its
 * own. Stripe is the local simulator (helpers/stripeSimulator.ts), which is not Stripe. Every case asserts the payout, the
 * journal, the audit record and what Stripe was asked to pay, read back from the database and the simulator, never from
 * an answer. The second part runs PR 827's migration 4082 (a copy, in fixtures) before and after 4394, with its own claim.
 *
 * Synthetic people and integer minor units. Skips without LOCAL_DB_URL exactly as the other db tests do.
 */
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import express from "express";
import pg from "pg";

import { _setTestServiceClient } from "../../lib/supabase.ts";
import { createRentABuddyPaymentsRouter } from "../../routes/rentABuddyPayments.ts";
import { quoteBookingCharge } from "../../services/payments/bookingPayments/bookingQuote.ts";
import { supabaseDuplicateDecisions } from "../../services/payments/bookingPayments/changeStore.ts";
import { confirmBookingPayment, startBookingCheckout } from "../../services/payments/bookingPayments/checkout.ts";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import { settleDispute, supabaseDisputeFinance, writeOffDebt } from "../../services/payments/bookingPayments/disputeReconciliation.ts";
import type { DuplicateDecision } from "../../services/payments/bookingPayments/duplicateDecisions.ts";
import { resolveDuplicatePayment, supabaseDuplicateFinance } from "../../services/payments/bookingPayments/duplicateResolution.ts";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.ts";
import { creationOf } from "../../services/payments/bookingPayments/openAttempts.ts";
import { reconcilePayout, supabasePayoutFinance, type PayoutFinance } from "../../services/payments/bookingPayments/payoutReconciliation.ts";
import { executePlannedPayouts, planMonthlyPayouts } from "../../services/payments/bookingPayments/payouts.ts";
import { startRecipientOnboarding } from "../../services/payments/bookingPayments/recipients.ts";
import { requestBookingRefund } from "../../services/payments/bookingPayments/refunds.ts";
import { supabaseBookingPaymentStore } from "../../services/payments/bookingPayments/supabaseStore.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import { guardPaymentProvider, intentHandle } from "../../services/payments/PaymentProvider.ts";
import { enforcePaymentPolicy } from "../../services/payments/providerRegistry.ts";
import { STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV, createStripeConnectProvider, type StripeTransport } from "../../services/payments/StripeConnectProvider.ts";
import { createFakeTaxProvider } from "../../services/payments/TaxProvider.ts";
import { UNRESOLVED } from "../helpers/disputeFixture.ts";
import { createStripeSimulator, type StripeSimulator } from "../helpers/stripeSimulator.ts";
import { HAVE_DB, currentDatabaseUrl } from "./localDb.ts";
import { paidChangeWorld, type World } from "./paidChangeWorld.ts";
import { lit, makeBridge, type BridgeEngine } from "./postgrestSqlBridge.ts";

type Json = Record<string, any>;
const ENV = { STRIPE_SECRET_KEY: "sk_test_local_only", STRIPE_WEBHOOK_SECRET: "whsec_platform_stub", STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_connect_stub",
  [STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV]: "express_platform_liable" } as unknown as NodeJS.ProcessEnv;
const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const ROLLBACK = readFileSync(file("../../../../../db/rollback/2026-12-18-4394-rab-single-payout-path-rollback.sql"), "utf8");
const MIGRATION = readFileSync(file("../../migrations/4394_rab_single_payout_path.sql"), "utf8");
/**
 * Finance's proposal, where it is installed (rabFinanceRollbackProposals.db.test.ts proves its rollback). It changes 4394's guard:
 * it comes off before 4394 and goes on after it.
 */
const PROPOSAL = readFileSync(file("./fixtures/rabDuplicateDecisionsProposal.sql"), "utf8");
const PROPOSAL_ROLLBACK = readFileSync(file("./fixtures/rabDuplicateDecisionsRollbackProposal.sql"), "utf8");
/** PR 827's file, unchanged. It is in no migration directory of this tree. */
const PR_827 = readFileSync(file("../fixtures/pr827-4082-payout-dispatch.sql"), "utf8");
const SCRIPT = file("../../scripts/reconcile-payout");
/** rab_dispatch_guard as 4386 made it. */
const GUARD_4386 = "befd9e33206cd4e562597133b18ed065";
const WHY = "Stripe dashboard checked, case 4394";
const NET = 3600;

/** YYYY-MM, `back` months before this one. */
const month = (back: number) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1)).toISOString().slice(0, 7); };
const refusedWith = async (p: Promise<unknown>) => p.then(() => "allowed", (e: Json) => `${e["code"]} ${e["message"]}`);

describe("Finance settles an unconfirmed Buddy payout, and payouts are off until the owner turns them on", { skip: !HAVE_DB }, () => {
  let w: World, pool: pg.Pool, sim: StripeSimulator, deps: PaymentSliceDeps, finance: PayoutFinance, bridge: ReturnType<typeof makeBridge>;
  let transport: StripeTransport, fin: string, fin2: string, server: import("node:http").Server | undefined;
  const signedIn: Record<string, string> = {};

  before(async () => {
    w = await paidChangeWorld({ payoutsOff: true });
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
    bridge = makeBridge(engine, { url: "https://single-payout-path.invalid", tokens: () => signedIn });
    _setTestServiceClient(bridge.client);
    const person = async (handle: string) => {
      const id = randomUUID();
      await w.db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [id, `${handle}@local.test`]);
      await w.db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,$2,$2,'admin')", [id, handle]);
      return id;
    };
    sim = createStripeSimulator({ env: ENV, nowMs: () => Date.now() }); // one for the suite: its references are unique, as Stripe's are
    fin = await person("fin_one");
    fin2 = await person("fin_two"); // an administrator, and not one of Finance
    await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [fin]);
  });
  after(async () => { server?.close(); _setTestServiceClient(null as never); await pool?.end(); await w?.close(); });

  beforeEach(() => {
    transport = sim.transport;
    const tax = createFakeTaxProvider(), ledger = paymentLedgerAdapter(bridge.client);
    deps = {
      provider: enforcePaymentPolicy(guardPaymentProvider(createStripeConnectProvider({ env: ENV, transport: (r) => transport(r) }), () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax }),
      tax, store: supabaseBookingPaymentStore(bridge.client), ledger, paymentsOperational: () => ({ operational: true, reason: "ok" }),
      bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified", newId: randomUUID, now: () => new Date(),
    } as unknown as PaymentSliceDeps;
    finance = supabasePayoutFinance(bridge.client);
  });
  afterEach(() => {
    assert.deepEqual(sim.violations, [], "every Stripe request was well formed");
    assert.deepEqual(bridge.unmodelled.splice(0), []);
  });

  type Delivery = ReturnType<StripeSimulator["control"]["deliveries"]>[number];
  const hear = async (d: Delivery) => processPaymentWebhook(deps, d);
  const deliver = async () => { const out: number[] = []; for (const d of sim.control.deliveries()) out.push((await hear(d)).httpStatus); return out; };
  /** The requests to pay somebody that reached Stripe, by account, each with its key. */
  const asked = (recipient: string) => sim.requests.filter((r) => r.method === "POST" && r.path === "/v1/payouts" && r.headers["Stripe-Account"] === recipient).map((r) => r.headers["Idempotency-Key"]!);
  /** What Stripe has for an account, newest first. */
  const atStripe = async (recipient: string) => ((await sim.transport({ method: "GET", path: "/v1/payouts", query: [["limit", "100"]], form: [], headers: { Authorization: "Bearer sk_test_x", "Stripe-Account": recipient } })).body as Json)["data"] as Json[];

  /** The reference release puts on a payout, for one made by hand. */
  const label = (id: string) => ({ metadata: { portava_ref_kind: "rab_monthly_payout", portava_ref_id: id } });

  type Earned = { user: string; recipient: string; booking: string; payment: string };
  /** A Buddy with a verified account and one paid booking, completed two months ago. */
  async function earned(name: string): Promise<Earned> {
    const user = randomUUID(), tag = `${name}_${user.slice(0, 8)}`;
    await w.db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [user, `${tag}@local.test`]);
    await w.db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,$2,$3,'user')", [user, tag, name]);
    await w.db.query("INSERT INTO public.rent_buddy_profiles(user_id,city,status,buddy_level) VALUES($1,'Lisbon','active','standard')", [user]);
    const onboarded = await startRecipientOnboarding(deps, { userId: user, country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
    assert.equal(onboarded.httpStatus, 200, JSON.stringify(onboarded));
    const recipient = String(onboarded.body["recipientRef"]);
    sim.control.verifyAccount(recipient);
    await deliver();
    return booked({ user, recipient });
  }
  /** One more paid booking of this Buddy, completed two months ago. */
  async function booked({ user, recipient }: Pick<Earned, "user" | "recipient">): Promise<Earned> {
    const buddy = await w.one<string>("SELECT id FROM public.rent_buddy_profiles WHERE user_id=$1", [user]);
    const booking = await w.one<string>(`INSERT INTO public.rent_buddy_bookings(buddy_id,traveler_id,trip_id,city,country_code,category,booking_date,start_time,duration_h,total_usd,deposit_usd,status,payment_mode)
      VALUES($1,$2,$3,'Lisbon','US','synthetic-service',(now()+interval '2 days')::date,'10:00',2,40,40,'confirmed','full_in_app') RETURNING id`, [buddy, w.id.ana, w.trip]);
    const as = { bookingId: booking, actorUserId: w.id.ana };
    assert.equal((await startBookingCheckout(deps, { ...as, expectedTotalMinor: 4400 })).httpStatus, 201);
    await confirmBookingPayment(deps, { ...as, paymentMethodRef: "pm_card_visa", returnUrl: null, requestKey: "pay" } as never);
    await deliver();
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='completed', completed_at=date_trunc('month',now())-interval '40 days', dispute_window_expires_at=date_trunc('month',now())-interval '39 days' WHERE id=$1", [booking]);
    const payment = await w.one<string>("SELECT id FROM public.rent_buddy_booking_payments WHERE booking_id=$1 AND state='succeeded'", [booking]);
    return { user, recipient, booking, payment };
  }
  async function plan(b: Earned, back = 2): Promise<string> {
    const r = await planMonthlyPayouts(deps, { minimumByCurrency: { USD: 100 } }, month(back));
    assert.equal(r.httpStatus, 200, JSON.stringify(r.body));
    return w.one<string>("SELECT id FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND period=$2 AND state='planned'", [b.recipient, month(back)]);
  }
  const send = async (id: string) => ((await executePlannedPayouts(deps, [id])).body["results"] as Json[])[0]!;
  const UNKNOWN = (payoutId: string) => ({ payoutId, result: "outcome_unknown", unresolved: "payout_outcome_unknown" });
  const enable = () => w.db.query("SELECT public.rab_enable_payouts('database owner','Every record is settled')");
  /** Stripe made the payout, and its answer never came. The events it made are handed back, not delivered. */
  async function unheard(name: string) {
    const b = await earned(name), payout = await plan(b);
    sim.control.deliveries();
    sim.control.loseReplyTo("/v1/payouts");
    assert.deepEqual(await send(payout), UNKNOWN(payout));
    const [made] = await atStripe(b.recipient);
    return { ...b, payout, ref: made!["id"] as string, events: sim.control.deliveries() };
  }
  /** The payout never reached Stripe, and nobody here can tell. */
  async function unsent(name: string) {
    const b = await earned(name), payout = await plan(b);
    transport = async (r) => { if (r.method === "POST" && r.path === "/v1/payouts") throw new Error("socket hang up (stub)"); return sim.transport(r); };
    assert.deepEqual(await send(payout), UNKNOWN(payout));
    transport = sim.transport;
    assert.deepEqual(await atStripe(b.recipient), []);
    return { ...b, payout };
  }
  const aged = (payout: string, hours: number) =>
    w.db.query("UPDATE public.rent_buddy_monthly_payouts SET created_at=now()-make_interval(mins=>$2), updated_at=now()-make_interval(mins=>$2) WHERE id=$1", [payout, Math.round(hours * 60)]);
  const hold = (payout: string) => w.db.query("UPDATE public.rent_buddy_monthly_payouts SET state='held', hold_reason='independent review', held_by=$2, held_at=now() WHERE id=$1", [payout, w.id.admin]);
  const row = async (payout: string) => (await w.all<Json>("SELECT state, payout_ref, failure_code, amount_minor::int AS amount, idempotency_key, resolution, last_snapshot, updated_at FROM public.rent_buddy_monthly_payouts WHERE id=$1", [payout]))[0]!;
  const said = async (payout: string) => { const r = await row(payout); return [r["state"], r["payout_ref"], r["failure_code"]]; };
  const decisions = (payout: string) => w.all<Json>("SELECT id, outcome, payout_ref, operator_id, reason, evidence, previous, recorded_at FROM public.rab_payout_reconciliations WHERE payout_id=$1 ORDER BY recorded_at", [payout]);
  const heldBy = (b: Earned) => w.one<string | null>("SELECT payout_id FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]);
  /** The journal's entries for this payout, by key, and what is still payable to the Buddy. Zero-sum is asserted on the way. */
  async function books(b: Earned & { payout: string }) {
    const rows = await w.all<Json>(`SELECT t.idempotency_key AS key, a.account_type AS account, e.amount_minor::int AS minor FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id
      JOIN public.payment_accounts a ON a.id=e.account_id WHERE t.idempotency_key LIKE 'rabpayout:'||$1||':%' ORDER BY t.created_at, t.id`, [b.payout]);
    assert.equal(rows.reduce((n, r) => n + r["minor"], 0), 0, "the books balance");
    const payable = Number(await w.one("SELECT coalesce(sum(e.amount_minor),0) FROM public.payment_ledger_entries e JOIN public.payment_accounts a ON a.id=e.account_id JOIN public.payment_parties p ON p.id=a.owner_id WHERE a.account_type='user_payable' AND p.profile_id=$1", [b.user]));
    return { moves: [...new Set(rows.map((r) => String(r["key"]).split(":")[2]))], payable };
  }
  /** What the owner's report says of one record. */
  const named = async (record: string) => (await w.all<{ finding: string }>(`SELECT finding FROM (${UNRESOLVED}) r WHERE record=$1 ORDER BY 1`, [record])).map((f) => f.finding);
  const PAID = { moves: ["paid"], payable: 0 }, OWED = async (b: Earned & { payout: string }) => ({ moves: [], payable: (await books(b)).payable });
  const settle = (payout: string, over: Json = {}) => reconcilePayout(deps, finance, { payoutId: payout, operatorUserId: fin, reason: WHY, ...over });
  const refusal = async (payout: string, over: Json = {}) => { const r = await settle(payout, over); return [r.httpStatus, r.body["error"], ...(r.body["why"] ? [r.body["why"]] : [])]; };

  // ── the switch ─────────────────────────────────────────────────────────────

  it("off: the worker is refused before it marks or sends anything. On: it sends. Every change names who and why", async () => {
    const b = await earned("switch"), payout = await plan(b), before = await row(payout);
    assert.deepEqual([await send(payout), await row(payout), asked(b.recipient)], [{ payoutId: payout, result: "payouts_not_enabled" }, before, []]);
    for (const role of ["service_role", "authenticated", "anon"]) for (const call of ["rab_enable_payouts('me','because I can')", "rab_disable_payouts('me','because I can')", "rab_payout_findings()"]) {
      const c = await pool.connect();
      try { await c.query(`BEGIN; SET LOCAL ROLE ${role}`); assert.match(await refusedWith(c.query(`SELECT public.${call}`)), /^42501/, `${role}: ${call}`); } finally { await c.query("ROLLBACK"); c.release(); }
    }
    assert.match(await refusedWith(w.db.query("SELECT public.rab_enable_payouts('','no name')")), /^23514/);
    // A dispute that is not settled keeps them off.
    await w.db.query("SET session_replication_role=replica; UPDATE public.rent_buddy_booking_payments SET state='disputed' WHERE id=" + lit(b.payment) + "; SET session_replication_role=origin");
    assert.match(await refusedWith(enable()), /^RB409 Payouts stay off: nobody has settled 1 of the records/);
    assert.deepEqual((await w.all<Json>("SELECT record, state, finding FROM public.rab_payout_findings()")), [{ record: b.payment, state: "disputed", finding: "disputed_unexplained" }]);
    await w.db.query("SET session_replication_role=replica; UPDATE public.rent_buddy_booking_payments SET state='succeeded' WHERE id=" + lit(b.payment) + "; SET session_replication_role=origin");
    // So does a payout that may have been sent.
    await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded' WHERE id=$1", [payout]);
    assert.match(await refusedWith(enable()), /^RB409 Payouts stay off: nobody has settled 1 of the records/);
    assert.deepEqual((await w.all<Json>("SELECT record, state, finding FROM public.rab_payout_findings()")), [{ record: payout, state: "planned", finding: "payout_outcome_unknown" }]);
    await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET failure_code=NULL WHERE id=$1", [payout]);

    assert.equal(await w.one("SELECT public.rab_enable_payouts('database owner','Every record is settled')"), true);
    assert.equal(await w.one("SELECT public.rab_enable_payouts('database owner','Pressed twice')"), false);
    assert.equal(await w.one("SELECT public.rab_disable_payouts('database owner','A check')"), true);
    assert.equal((await send(payout))["result"], "payouts_not_enabled");
    await enable();
    assert.deepEqual([await send(payout), asked(b.recipient)], [{ payoutId: payout, result: "requested" }, [before["idempotency_key"]]]);
    assert.deepEqual((await w.all<Json>("SELECT enabled, changed_by, reason FROM public.rab_payout_switch ORDER BY id")).map((r) => [r["enabled"], r["changed_by"], r["reason"]]),
      [[true, "database owner", "Every record is settled"], [false, "database owner", "A check"], [true, "database owner", "Every record is settled"]]);
    for (const sql of ["UPDATE public.rab_payout_switch SET reason='changed'", "DELETE FROM public.rab_payout_switch", "TRUNCATE public.rab_payout_switch"]) assert.match(await refusedWith(w.db.query(sql)), /^RB409/, sql);
    await deliver();
  });

  it("turning payouts off waits for a worker that is writing its mark, and stops every later one", async () => {
    const b = await earned("switch_race"), payout = await plan(b), other = await earned("switch_race_2"), second = await plan(other);
    const marking = await w.session(), off = await w.session();
    try {
      await marking.query("BEGIN; SET LOCAL ROLE service_role");
      await marking.query("UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded' WHERE id=$1", [payout]);
      let done = false;
      const disabling = off.query("SELECT public.rab_disable_payouts('database owner','Stop now')").then(() => { done = true; });
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(done, false, "it has not answered while a mark is open");
      await marking.query("COMMIT");
      await disabling;
    } finally { await marking.end(); await off.end(); }
    assert.equal((await send(second))["result"], "payouts_not_enabled");
    assert.match(await refusedWith(enable()), /^RB409 Payouts stay off: nobody has settled 1 of the records/, "the mark that was let through is named");
    await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET failure_code=NULL WHERE id=$1", [payout]);
    await enable();
  });

  /** What Stripe says of a dispute that nobody can settle while it does, what that holds (H1 and H3 in rabDisputedPayouts),
   *  how it is listed, and what the settlement is refused for. */
  const UNSETTLED: Array<[string, Json, number, string, string]> = [
    ["in another currency", { currency: "eur" }, NET, "currency_differs", "evidence_does_not_match"],
    ["lost for more than its charge", { amount: 4401, status: "lost" }, 4401, "exceeds_charge", "exceeds_charge"],
  ];
  for (const [what, said, holds, finding, refused] of UNSETTLED) {
    it(`a dispute ${what} keeps payouts off until the owner sets its payment aside: then the ${holds} it holds stays held, and everything else is paid`, async () => {
      const b = await earned("set_aside"), other = await booked(b), neighbour = await earned("set_aside_neighbour");
      const dispute = sim.control.openDispute(await w.one<string>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment])), event = JSON.parse(sim.control.deliveries()[0]!.rawBody);
      sim.control.changeDispute(dispute, said);
      Object.assign(event.data.object, said);
      assert.equal((await hear(sim.control.sign(JSON.stringify(event), "connect"))).httpStatus, 200);
      const finish = () => settleDispute(deps, supabaseDisputeFinance(bridge.client), { paymentId: b.payment, disputeRef: dispute, operatorUserId: fin, reason: WHY });
      assert.equal((await finish()).body["error"], refused);
      await w.db.query("SELECT public.rab_disable_payouts('database owner','A check')");

      const listed = () => w.all<Json>("SELECT record, finding FROM public.rab_payout_findings()");
      const on = (aside: string[]) => refusedWith(w.db.query("SELECT public.rab_enable_payouts('database owner','Stripe support has the case',$1::uuid[])", [aside]));
      assert.deepEqual(await listed(), [{ record: b.payment, finding }]);
      assert.match(await on([]), /^RB409 Payouts stay off: nobody has settled 1 of the records/);
      assert.match(await on([b.payment, neighbour.payment]), /^RB409 Payouts stay off: a record to set aside is not one that is open/);
      assert.equal(await on([b.payment]), "allowed");
      assert.deepEqual([await w.one("SELECT set_aside FROM public.rab_payout_switch ORDER BY id DESC LIMIT 1"), await listed()], [[b.payment], [{ record: b.payment, finding }]], "the owner's decision is on record, and the dispute is still listed");

      const payout = await plan(b), theirs = await plan(neighbour);
      for (const [p, amount] of [[payout, 2 * NET - holds], [theirs, NET]] as const) {
        assert.deepEqual([(await send(p))["result"], (await row(p))["amount"]], ["requested", amount]);
        sim.control.payPayout((await row(p))["payout_ref"]);
      }
      await deliver();
      assert.deepEqual([await heldBy(other), await books({ ...b, payout }), await books({ ...neighbour, payout: theirs })], [payout, { moves: ["paid"], payable: holds }, PAID]);
      // Stripe corrects its report, and what was held is paid.
      sim.control.changeDispute(dispute, { currency: "usd", amount: 4400, status: "won" });
      assert.equal((await finish()).httpStatus, 200);
      const last = await plan(b, 1);
      assert.deepEqual([(await send(last))["result"], (await row(last))["amount"], await listed()], ["requested", holds, []]);
      sim.control.payPayout((await row(last))["payout_ref"]);
      await deliver();
      assert.deepEqual(await books({ ...b, payout: last }), PAID);
    });
  }

  // ── what Stripe says decides ───────────────────────────────────────────────

  it("a payout that the journal does not owe is neither marked nor sent, and a charge whose books differ keeps payouts off", async () => {
    const b = await earned("unbooked"), payout = await plan(b), before = await row(payout);
    const c = await pool.connect();
    try {
      // The charge earned 36.00, and the books say one cent less.
      await c.query("BEGIN; SET LOCAL session_replication_role=replica");
      await c.query("UPDATE public.payment_ledger_entries e SET amount_minor=e.amount_minor-1 FROM public.payment_transactions t, public.payment_accounts a WHERE t.id=e.transaction_id AND a.id=e.account_id AND a.account_type='user_payable' AND starts_with(t.idempotency_key,'rabpay:'||$1)", [b.payment]);
      await c.query("SET LOCAL session_replication_role=origin; SELECT public.rab_disable_payouts('database owner','Books to check')");
      assert.deepEqual((await c.query("SELECT record, state, finding FROM public.rab_payout_findings()")).rows, [{ record: b.payment, state: "succeeded", finding: "journal_differs_from_payment" }]);
      const on = async (aside: string[]) => { await c.query("SAVEPOINT s"); const r = await refusedWith(c.query("SELECT public.rab_enable_payouts('database owner','The cent was looked into',$1::uuid[])", [aside])); await c.query("ROLLBACK TO s"); return r; };
      assert.match(await on([]), /^RB409 Payouts stay off: nobody has settled 1 of the records/);
      assert.equal(await on([b.payment]), "allowed");
    } finally { await c.query("ROLLBACK"); c.release(); }
    const balance = (by: number) => w.db.query("UPDATE public.payment_account_balances b SET balance_minor=b.balance_minor+$2 FROM public.payment_accounts a JOIN public.payment_parties p ON p.id=a.owner_id WHERE a.id=b.account_id AND a.account_type='user_payable' AND p.profile_id=$1", [b.user, by]);
    await w.db.query("ALTER TABLE public.payment_account_balances DISABLE TRIGGER USER");
    try {
      await balance(-1);
      assert.deepEqual([await send(payout), await row(payout), asked(b.recipient)], [{ payoutId: payout, result: "journal_does_not_cover_payout" }, before, []]);
      await balance(1);
    } finally { await w.db.query("ALTER TABLE public.payment_account_balances ENABLE TRIGGER USER"); }
    assert.deepEqual([(await send(payout))["result"], asked(b.recipient).length], ["requested", 1]);
    await deliver();
  });

  it("paid: refused for 23 hours, then recorded with its evidence and booked once, also when its event comes later", async () => {
    const b = await unheard("paid");
    sim.control.payPayout(b.ref);
    const late = [...b.events, ...sim.control.deliveries()];
    const before = await row(b.payout);
    assert.deepEqual(await refusal(b.payout), [409, "too_early"]);
    await aged(b.payout, 22.9);
    assert.deepEqual(await refusal(b.payout), [409, "too_early"]);
    assert.deepEqual([await said(b.payout), await decisions(b.payout)], [["planned", null, "no_answer_recorded"], []]);
    await aged(b.payout, 23.1);
    const answer = await settle(b.payout), [made, ...more] = await decisions(b.payout), now = await row(b.payout);
    assert.deepEqual([answer.httpStatus, answer.body], [200, { payoutId: b.payout, outcome: "paid", state: "paid", payoutRef: b.ref, reconciliationId: made!["id"], replayed: false }]);
    assert.deepEqual([now["state"], now["payout_ref"], now["failure_code"], now["last_snapshot"]["payoutRef"]], ["paid", b.ref, null, b.ref]);
    assert.deepEqual([more, made!["operator_id"], made!["reason"], made!["previous"]["state"], made!["previous"]["failureCode"], made!["previous"]["payoutRef"]], [[], fin, WHY, "planned", "no_answer_recorded", null]);
    assert.deepEqual([now["resolution"]["outcome"], now["resolution"]["reference"], now["resolution"]["actor"], now["resolution"]["reconciliation"]], ["paid", b.ref, fin, made!["id"]]);
    const { evidence } = made!;
    assert.deepEqual([evidence.provider, evidence.account, evidence.payoutId, evidence.livemode, evidence.complete, evidence.matches, evidence.unlabelled],
      ["stripe", b.recipient, b.payout, false, true, [{ ref: b.ref, state: "paid", amountMinor: NET, currency: "USD" }], []]);
    assert.ok(evidence.requestIds.length >= 2 && evidence.requestIds.every((x: string) => x.startsWith("req_")), "Stripe's own request ids are kept");
    assert.ok(Math.abs(Date.parse(made!["recorded_at"]) - Date.now()) < 60_000, "the time is the database's");
    assert.deepEqual([await books(b), await heldBy(b), asked(b.recipient)], [PAID, b.payout, [before["idempotency_key"]]]);
    const again = await settle(b.payout, { operatorUserId: fin2, reason: "Pressed again by another person" });
    assert.deepEqual([again.httpStatus, again.body["outcome"], again.body["replayed"], again.body["reconciliationId"]], [200, "paid", true, made!["id"]]);
    for (const d of [...late, ...late]) assert.equal((await hear(d)).httpStatus, 200);
    assert.deepEqual([await books(b), (await decisions(b.payout)).length, (await row(b.payout))["state"], await send(b.payout)], [PAID, 1, "paid", { payoutId: b.payout, result: "skipped_paid" }]);
    assert.equal((await atStripe(b.recipient)).length, 1);
  });

  it("a refund made by hand while nobody knows whether the payout arrived: Portava's part of the fee waits, and goes back once Finance finds it paid", async () => {
    const b = await unheard("refunded_meanwhile"), charge = async () => (await w.all<Json>("SELECT intent_ref AS intent, amount_refunded_minor::int AS refunded, platform_fee_refunded_minor::int AS fee FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]))[0]!;
    const owed = async () => w.all<Json>("SELECT payment_id, total_minor::int AS total FROM public.rab_refund_fees_owed((SELECT recipient_party_id FROM public.rent_buddy_monthly_payouts WHERE id=$1),'USD')", [b.payout]);
    sim.control.payPayout(b.ref);
    sim.control.deliveries();
    const { intent } = await charge();
    sim.control.refundByHand(intent, 1100);
    assert.ok((await deliver()).every((x) => x === 200));
    assert.deepEqual([await charge(), await owed(), await named(b.payment)], [{ intent, refunded: 1100, fee: 0 }, [], ["refund_fee_not_returned"]]);
    await aged(b.payout, 24);
    for (const replayed of [false, true]) {
      const answer = await settle(b.payout);
      assert.deepEqual([answer.httpStatus, answer.body["outcome"], answer.body["replayed"]], [200, "paid", replayed]);
      assert.ok((await deliver()).every((x) => x === 200));
      assert.deepEqual([await charge(), await owed(), await named(b.payment), (await books(b)).payable], [{ intent, refunded: 1100, fee: 200 }, [], [], -900]);
    }
  });

  it("the provider's event first: the command finds it settled, and adds neither money nor history", async () => {
    const b = await unheard("event_first");
    sim.control.payPayout(b.ref);
    for (const d of [...b.events, ...sim.control.deliveries()]) assert.equal((await hear(d)).httpStatus, 200);
    const before = await row(b.payout);
    assert.deepEqual([before["state"], before["resolution"], await books(b)], ["paid", null, PAID]);
    const answer = await settle(b.payout);
    assert.deepEqual([answer.httpStatus, answer.body["outcome"], answer.body["replayed"], answer.body["reconciliationId"]], [200, "paid", true, null]);
    assert.deepEqual([await row(b.payout), await books(b), await decisions(b.payout)], [before, PAID, []]);
  });

  it("on its way: it is recorded as it is, keeps its charge, and a later reading or event finishes it", async () => {
    const b = await unheard("on_its_way");
    await aged(b.payout, 30);
    const first = await settle(b.payout);
    assert.deepEqual([first.httpStatus, first.body["outcome"], await said(b.payout), await heldBy(b), (await books(b)).moves], [200, "pending", ["pending", b.ref, null], b.payout, []]);
    assert.deepEqual([(await settle(b.payout)).body["replayed"], (await decisions(b.payout)).length], [true, 1], "read again, nothing is new");
    sim.control.settlePayout(b.ref, "in_transit");
    assert.equal((await settle(b.payout)).body["outcome"], "in_transit");
    sim.control.payPayout(b.ref);
    assert.equal((await settle(b.payout, { operatorUserId: fin2 })).body["outcome"], "paid");
    assert.deepEqual((await decisions(b.payout)).map((d) => [d["outcome"], d["operator_id"]]), [["pending", fin], ["in_transit", fin], ["paid", fin2]]);
    const { resolution } = await row(b.payout);
    assert.deepEqual([resolution["outcome"], resolution["actor"]], ["pending", fin], "the decision on the row is the one that ended the silence, and is never rewritten");
    await deliver();
    assert.deepEqual([await books(b), (await row(b.payout))["state"]], [PAID, "paid"]);
  });

  it("a payout whose reference is known and whose event never came is finished the same way", async () => {
    const b = await earned("no_event"), payout = await plan(b);
    assert.equal((await send(payout))["result"], "requested");
    const ref = (await row(payout))["payout_ref"] as string;
    sim.control.payPayout(ref);
    sim.control.deliveries(); // lost
    const answer = await settle(payout);
    assert.deepEqual([answer.body["outcome"], await said(payout), await books({ ...b, payout }), (await decisions(payout)).map((d) => d["previous"]["payoutRef"])], ["paid", ["paid", ref, null], PAID, [ref]]);
  });

  for (const state of ["failed", "canceled"] as const) it(`${state} at Stripe: it is closed as ${state}, and the next month pays its charge under a new key`, async () => {
    const b = await unheard(state);
    sim.control.settlePayout(b.ref, state);
    await aged(b.payout, 24);
    const answer = await settle(b.payout);
    assert.deepEqual([answer.httpStatus, answer.body["outcome"], answer.body["payoutRef"], await heldBy(b), (await books(b)).moves], [200, state, b.ref, null, []]);
    for (const d of [...b.events, ...sim.control.deliveries()]) assert.equal((await hear(d)).httpStatus, 200);
    const next = await plan(b, 1);
    assert.deepEqual([await heldBy(b), (await row(next))["amount"], (await send(next))["result"], new Set(asked(b.recipient)).size], [next, NET, "requested", 2]);
    await deliver();
  });

  it("paid, and returned by the bank afterwards: the later event is followed, reversed once and owed again", async () => {
    const b = await unheard("returned"), owed = await OWED(b);
    sim.control.payPayout(b.ref);
    sim.control.deliveries();
    await aged(b.payout, 24);
    assert.equal((await settle(b.payout)).body["outcome"], "paid");
    assert.deepEqual(await books(b), PAID);
    sim.control.settlePayout(b.ref, "failed");
    const events = sim.control.deliveries();
    for (const d of [...events, ...events]) assert.equal((await hear(d)).httpStatus, 200);
    const now = await books(b);
    assert.deepEqual([(await row(b.payout))["state"], now.payable, now.moves.length, await heldBy(b)], ["failed", owed.payable, 2, null]);
    assert.deepEqual([(await settle(b.payout)).body["replayed"], (await decisions(b.payout)).map((d) => d["outcome"])], [true, ["paid"]]);
  });

  it("not sent: refused until nobody can send it, then closed. The next month pays its charge under a new key, and the old key is never used again", async () => {
    const b = await unsent("not_sent"), key = (await row(b.payout))["idempotency_key"];
    assert.deepEqual(asked(b.recipient), []);
    assert.deepEqual(await refusal(b.payout), [409, "too_early"]);
    await aged(b.payout, 23.5);
    assert.deepEqual(await refusal(b.payout), [409, "not_conclusive", "window_open"], "one already on its way may still arrive");
    assert.deepEqual([await decisions(b.payout), await said(b.payout), await heldBy(b)], [[], ["planned", null, "no_answer_recorded"], b.payout], "nothing changed, still blocked");
    await aged(b.payout, 24.1);
    const answer = await settle(b.payout);
    assert.deepEqual([answer.httpStatus, answer.body["outcome"], answer.body["state"], answer.body["payoutRef"], answer.body["replayed"]], [200, "not_sent", "canceled", null, false]);
    assert.deepEqual([await said(b.payout), await heldBy(b), (await books(b)).moves, (await decisions(b.payout)).map((d) => [d["outcome"], d["payout_ref"], d["evidence"]["matches"]])], [["canceled", null, "not_sent"], null, [], [["not_sent", null, []]]]);
    assert.deepEqual([(await settle(b.payout, { operatorUserId: fin2 })).body["replayed"], (await decisions(b.payout)).length], [true, 1]);
    assert.deepEqual(await send(b.payout), { payoutId: b.payout, result: "skipped_canceled" });
    // Planning the same month again does not bring the closed one back.
    await planMonthlyPayouts(deps, { minimumByCurrency: { USD: 100 } }, month(2));
    assert.deepEqual([(await row(b.payout))["state"], await heldBy(b)], ["canceled", null]);
    const next = await plan(b, 1);
    assert.equal((await send(next))["result"], "requested");
    sim.control.payPayout((await row(next))["payout_ref"]);
    await deliver();
    assert.deepEqual([asked(b.recipient), (await row(next))["idempotency_key"] === key, await books({ ...b, payout: next }), (await atStripe(b.recipient)).length], [[(await row(next))["idempotency_key"]], false, PAID, 1]);
  });

  it("found at Stripe after it was closed as not sent: the event is refused and kept until Finance reads it, and is then followed", async () => {
    const b = await unsent("found_later");
    await aged(b.payout, 25);
    assert.equal((await settle(b.payout)).body["outcome"], "not_sent");
    sim.control.deliveries();
    const ref = sim.control.payoutByHand(b.recipient, NET, label(b.payout));
    const [event] = sim.control.deliveries();
    const heard = await hear(event!);
    assert.ok(heard.httpStatus >= 500, "it is not acknowledged, so Stripe keeps reporting it");
    assert.equal(await w.one("SELECT count(*)::int FROM public.payment_webhook_events WHERE provider_event_id=$1 AND processed_at IS NULL", [JSON.parse(event!.rawBody).id]), 1, "and it stays visible");
    assert.deepEqual([await said(b.payout), await heldBy(b), (await books(b)).moves], [["canceled", null, "not_sent"], null, []]);
    const compared = await bodyOf(b.recipient);
    assert.deepEqual(compared["findings"].map((f: Json) => [f["finding"], f["payoutRef"], f["payoutId"], f["recordedState"]]), [["reference_not_recorded", ref, b.payout, "canceled"]]);
    assert.equal((await settle(b.payout)).body["outcome"], "pending");
    assert.deepEqual([await said(b.payout), await heldBy(b), (await decisions(b.payout)).map((d) => d["outcome"])], [["pending", ref, null], b.payout, ["not_sent", "pending"]], "its free charge is back in it");
    sim.control.payPayout(ref);
    for (const d of [event!, ...sim.control.deliveries()]) assert.equal((await hear(d)).httpStatus, 200);
    assert.deepEqual([(await row(b.payout))["state"], await books(b)], ["paid", PAID]);
  });
  const bodyOf = async (recipient: string) => (await import("../../services/payments/bookingPayments/payoutReconciliation.ts")).comparePayouts(deps, finance, { recipientRef: recipient }).then((r) => r.body as Json);

  /** Stripe's report under another event, a minute later. */
  const later = (d: Delivery) => { const e = JSON.parse(d.rawBody); return sim.control.sign(JSON.stringify({ ...e, id: `${e.id}_later`, created: e.created + 60 }), "connect"); };
  const listed = (payout: string) => w.all<Json>("SELECT state, finding FROM public.rab_payout_findings() WHERE record=$1", [payout]);
  /** How a payout ended here, what Stripe reports of it once its charge is in the next payout, and whether its money may have left. */
  const REPORTED: Array<["not sent" | "failed", "pending" | "paid" | "failed" | "canceled", boolean]> = [
    ["not sent", "pending", true], ["not sent", "paid", true], ["failed", "paid", true], ["not sent", "failed", false], ["not sent", "canceled", false],
  ];
  for (const [ended, report, left] of REPORTED) {
    it(`recorded as ${ended} and then reported ${report}: ${left ? "the Buddy's next payout waits until Finance has read Stripe, and the charge is paid once" : "no money left, so the next payout goes"}`, async () => {
      const b = await (ended === "failed" ? unheard : unsent)("reported"), state = ended === "failed" ? "failed" : "canceled";
      if (ended === "failed") { sim.control.settlePayout((b as Json)["ref"], "failed"); await deliver(); }
      else { await aged(b.payout, 25); assert.equal((await settle(b.payout)).body["outcome"], "not_sent"); }
      assert.deepEqual([(await row(b.payout))["state"], await listed(b.payout)], [state, []]);
      const next = await plan(b, 1), before = await row(next);

      const ref = ended === "failed" ? (b as Json)["ref"] as string : sim.control.payoutByHand(b.recipient, NET, label(b.payout));
      if (report === "paid") sim.control.payPayout(ref); else if (report !== "pending") sim.control.settlePayout(ref, report);
      const event = later(sim.control.deliveries().at(-1)!), { store } = deps;
      deps = { ...deps, store: { ...store, payoutReported: async () => ({ ok: false, conflict: false }) } as never };
      assert.ok((await hear(event)).httpStatus >= 500, "not acknowledged, also when the mark could not be written");
      deps = { ...deps, store };
      assert.ok((await hear(event)).httpStatus >= 500);
      assert.deepEqual([await listed(b.payout), await heldBy(b), (await books(b)).moves], [left ? [{ state, finding: "reported_after_it_was_closed" }] : [], next, []]);
      if (left) {
        assert.deepEqual([await send(next), await row(next), asked(b.recipient).includes(before["idempotency_key"])], [{ payoutId: next, result: "earlier_payout_not_settled" }, before, false]);
        assert.equal((await settle(b.payout)).body["outcome"], report);
        assert.deepEqual([await listed(b.payout), (await send(next))["result"]], [[], "carried_forward"], "the next payout would pay the same charge, and the Buddy has that money");
        sim.control.payPayout(ref);
      } else {
        assert.equal((await send(next))["result"], "requested");
        sim.control.payPayout((await row(next))["payout_ref"]);
      }
      await deliver();
      assert.deepEqual([await books({ ...b, payout: left ? b.payout : next }), (await atStripe(b.recipient)).filter((p) => p["status"] === "paid").length], [PAID, 1]);
    });
  }

  it("two at Stripe, another amount, a payout nobody can explain, a list that was cut off: nothing is settled", async () => {
    const twice = await unheard("twice");
    sim.control.payoutByHand(twice.recipient, NET, label(twice.payout));
    sim.control.deliveries(); // not heard
    await aged(twice.payout, 48);
    assert.deepEqual(await refusal(twice.payout), [409, "not_conclusive", "two_payouts_for_one_record"]);

    const other = await unsent("other_amount");
    await aged(other.payout, 48);
    sim.control.payoutByHand(other.recipient, NET - 1, label(other.payout));
    sim.control.deliveries();
    assert.deepEqual(await refusal(other.payout), [409, "amount_differs"]);

    const b = await unsent("unexplained");
    await aged(b.payout, 48);
    // Neither of these can be this payout.
    sim.control.payoutByHand(b.recipient, NET + 1);
    sim.control.payoutByHand(b.recipient, NET, { currency: "eur" });
    sim.control.payoutByHand(b.recipient, -NET, { automatic: true });
    sim.control.payoutByHand(b.recipient, NET, label(twice.payout));
    // An account with more payouts than are read.
    let older = 0;
    transport = async (r) => (r.method === "GET" && r.path === "/v1/payouts" ? { status: 200, body: { object: "list", has_more: true, data: [{ id: `po_older_${++older}`, object: "payout", amount: 1, currency: "usd", status: "paid", metadata: {} }] } } : sim.transport(r));
    assert.deepEqual(await refusal(b.payout), [409, "not_conclusive", "list_incomplete"]);
    transport = sim.transport;
    sim.control.payoutByHand(b.recipient, NET);
    sim.control.deliveries();
    assert.deepEqual(await refusal(b.payout), [409, "not_conclusive", "unexplained_payout"], "it may be this one, made by hand");
    for (const p of [twice, other, b]) assert.deepEqual([await decisions(p.payout), await said(p.payout), await heldBy(p), (await books(p)).moves], [[], ["planned", null, "no_answer_recorded"], p.payout, []]);
  });

  it("a payout of the same amount that moved no money explains nothing and blocks nothing", async () => {
    const b = await unsent("unlabelled_ended");
    await aged(b.payout, 48);
    for (const state of ["failed", "canceled"] as const) sim.control.settlePayout(sim.control.payoutByHand(b.recipient, NET), state);
    sim.control.deliveries();
    assert.equal((await settle(b.payout)).body["outcome"], "not_sent");
    assert.deepEqual((await decisions(b.payout))[0]!["evidence"]["unlabelled"].map((u: Json) => u["state"]).sort(), ["canceled", "failed"], "they are kept in the record");
  });

  // ── closed, planned or stated here, and something else at Stripe ────────────

  /** As 4394 finds a payout that a server from before release's closed: its charge let go, and no reference of the provider. */
  const closedUnproven = (b: Earned & { payout: string }) => w.db.query(`WITH p AS (UPDATE public.rent_buddy_monthly_payouts SET state='failed', failure_code='provider_error', proof_needed='closed_without_reference' WHERE id=$1 RETURNING id)
    UPDATE public.rent_buddy_booking_payments c SET payout_id=NULL FROM p WHERE c.payout_id=p.id`, [b.payout]);
  /** As 4394 finds one that an administrator settled with a typed reference: booked when they called it paid. */
  async function stated(b: Earned & { payout: string }, outcome: "paid" | "failed", ref: string) {
    const c = await w.session();
    try {
      await c.query("SET session_replication_role=replica");
      await c.query(`UPDATE public.rent_buddy_monthly_payouts SET state=$2, payout_ref=$3, failure_code=NULL, proof_needed='closed_on_a_statement',
        resolution=jsonb_build_object('outcome',$2::text,'reference',$3::text,'reason','Checked by hand','actor','somebody','at','2026-12-01T00:00:00.000Z') WHERE id=$1`, [b.payout, outcome, ref]);
    } finally { await c.end(); }
    assert.deepEqual(await send(b.payout), { payoutId: b.payout, result: `skipped_${outcome}` }, "the books and the charge follow the statement");
  }

  it("closed here without Stripe's word, and paid at Stripe: the Buddy gets no other payout until Finance has read it, and is not paid twice", async () => {
    const b = await unheard("closed_paid"), owed = await OWED(b);
    sim.control.payPayout(b.ref);
    sim.control.deliveries(); // lost
    await closedUnproven(b);
    const next = await plan(b, 1), before = await row(next);
    assert.deepEqual([await heldBy(b), await send(next), await row(next)], [next, { payoutId: next, result: "earlier_payout_not_settled" }, before], "its charge is in the next payout already, and that is not sent");
    const answer = await settle(b.payout);
    assert.deepEqual([answer.httpStatus, answer.body["outcome"], await said(b.payout), await books(b)], [200, "paid", ["paid", b.ref, null], PAID]);
    assert.deepEqual([(await decisions(b.payout))[0]!["previous"]["proofNeeded"], (await row(b.payout))["resolution"]["outcome"]], ["closed_without_reference", "paid"]);
    assert.equal((await send(next))["result"], "carried_forward", "the next payout would pay the same charge, and the Buddy has that money");
    assert.deepEqual([asked(b.recipient).length, (await atStripe(b.recipient)).length, owed.payable > 0, await heldBy(b)], [1, 1, true, b.payout], "the charge that is free again goes back to the payout that paid it");
    assert.deepEqual([(await settle(b.payout)).body["replayed"], await heldBy(b)], [true, b.payout]);
  });

  it("closed here without Stripe's word, and not at Stripe: closed for good after 24 hours, and the next payout goes", async () => {
    const b = await unsent("closed_unsent");
    await closedUnproven(b);
    const next = await plan(b, 1);
    await aged(b.payout, 23.9);
    assert.deepEqual(await refusal(b.payout), [409, "not_conclusive", "window_open"]);
    assert.equal((await send(next))["result"], "earlier_payout_not_settled");
    await aged(b.payout, 24.1);
    assert.equal((await settle(b.payout)).body["outcome"], "not_sent");
    assert.deepEqual([await said(b.payout), await heldBy(b), (await send(next))["result"]], [["canceled", null, "not_sent"], next, "requested"]);
    await deliver();
  });

  /** The request of the server on main, which looks at no mark and writes none. */
  async function olderAsks(payout: string, less = 0) {
    const read = await deps.store.getPayout(payout);
    assert.ok(read.ok && read.value);
    const p = read.value, r = await deps.provider.requestPayout({ idempotencyKey: p.idempotencyKey, kind: "payout", recipientRef: p.recipientRef, amount: { amountMinor: p.amountMinor - less, currency: p.currency }, reference: { kind: "rab_monthly_payout", id: p.id } });
    return r.status === "ok" ? "ok" : r.reason;
  }
  /**
   * What that server does with a planned payout: it asks Stripe, and lets the charge go on a refusal. By default Stripe has
   * forgotten the first request, and answers about the balance that the first payout took.
   */
  async function olderServer(b: Earned & { payout: string }, code = "insufficient_balance") {
    if (code === "insufficient_balance") sim.control.forgetKeys();
    if (code === "provider_error") transport = async () => ({ status: 401, body: { error: { type: "invalid_request_error" } } });
    // Stripe is still working on the first request. That server's adapter calls this answer `invalid_request`.
    if (code === "invalid_request") transport = async () => ({ status: 409, body: { error: { type: "invalid_request_error", code: "idempotency_key_in_use" } } });
    assert.equal(await olderAsks(b.payout, code === "idempotency_conflict" ? 100 : 0), code === "invalid_request" ? "provider_unreachable" : code);
    transport = sim.transport;
    const updatedAt = new Date().toISOString();
    const written = [await deps.store.transitionPayout(b.payout, ["planned"], { state: "failed", failureCode: code, updatedAt }), await deps.store.releasePayoutPayments(b.payout, updatedAt)];
    assert.ok(written.every((x) => x.ok), JSON.stringify(written));
  }
  for (const [mark, askedAt] of [["the mark that 4394 made", "NULL"], ["a worker's mark of the day before", "now()-interval '25 hours'"]] as const) {
    it(`an older server asks again under ${mark}, and closes the payout on the refusal: the Buddy gets no other payout until Finance has read Stripe, and is paid once`, async () => {
      const b = await unheard("older_server");
      sim.control.payPayout(b.ref);
      sim.control.deliveries(); // lost
      await w.db.query(`UPDATE public.rent_buddy_monthly_payouts SET asked_at=${askedAt} WHERE id=$1`, [b.payout]);
      await olderServer(b);
      const next = await plan(b, 1), before = await row(next);
      assert.deepEqual([await said(b.payout), await listed(b.payout), await heldBy(b)], [["failed", null, "insufficient_balance"], [{ state: "failed", finding: "closed_without_reference" }], next]);
      assert.deepEqual([await send(next), await row(next), asked(b.recipient).includes(before["idempotency_key"])], [{ payoutId: next, result: "earlier_payout_not_settled" }, before, false]);
      assert.equal((await settle(b.payout)).body["outcome"], "paid");
      assert.deepEqual([(await send(next))["result"], await books(b), (await atStripe(b.recipient)).length], ["carried_forward", PAID, 1]);
    });
  }

  // The key was used with another amount, the first request is still being worked on, or the older server's own key is refused.
  for (const code of ["idempotency_conflict", "invalid_request", "provider_error"]) {
    it(`an older server asks again under a mark of this minute, and closes the payout with ${code}: that is no answer to the first request, so the Buddy gets no other payout until Finance has read Stripe`, async () => {
      const b = await unheard("older_server_now");
      sim.control.payPayout(b.ref);
      sim.control.deliveries(); // lost
      await olderServer(b, code);
      const next = await plan(b, 1), before = await row(next);
      assert.deepEqual([await said(b.payout), await listed(b.payout), await heldBy(b)], [["failed", null, code], [{ state: "failed", finding: "closed_without_reference" }], next]);
      assert.deepEqual([await send(next), await row(next)], [{ payoutId: next, result: "earlier_payout_not_settled" }, before]);
      assert.equal((await settle(b.payout)).body["outcome"], "paid");
      assert.deepEqual([(await send(next))["result"], await books(b), (await atStripe(b.recipient)).length], ["carried_forward", PAID, 1]);
    });
  }

  for (const [what, error, reason, code] of [
    ["the key", [401, { type: "invalid_request_error" }], "provider_error", "payout_rejected:provider_error"], ["the request", [400, { type: "invalid_request_error", code: "parameter_invalid_integer" }], "invalid_request", "payout_rejected:invalid_request"],
    ["the amount", [400, { type: "invalid_request_error", code: "balance_insufficient" }], "insufficient_balance", "insufficient_balance"],
  ] as const) {
    it(`Stripe refuses ${what} of the worker's own first request: that is the answer, so nobody has to prove anything, and the next month pays the charge`, async () => {
      const b = await earned("own_refusal"), payout = await plan(b);
      transport = async (r) => (r.method === "POST" && r.path === "/v1/payouts" ? { status: error[0], body: { error: error[1] } } : sim.transport(r));
      assert.deepEqual(await send(payout), { payoutId: payout, result: `failed:${reason}` });
      transport = sim.transport;
      assert.deepEqual([await said(payout), await listed(payout), await heldBy(b)], [["failed", null, code], [], null]);
      const next = await plan(b, 1);
      assert.equal((await send(next))["result"], "requested");
      sim.control.payPayout((await row(next))["payout_ref"]);
      await deliver();
      assert.deepEqual([await books({ ...b, payout: next }), (await atStripe(b.recipient)).length], [PAID, 1]);
    });
  }

  it("a plan that was sent and then taken back: once it is found paid, the same charge is not paid again", async () => {
    const b = await unheard("taken_back");
    sim.control.payPayout(b.ref);
    sim.control.deliveries(); // lost
    await w.db.query(`WITH p AS (UPDATE public.rent_buddy_monthly_payouts SET state='carried_forward', failure_code=NULL, idempotency_key='taken-back:'||id, booking_payment_ids='{}', carry_reason='charges_changed', proof_needed='closed_without_reference' WHERE id=$1 RETURNING id)
      UPDATE public.rent_buddy_booking_payments c SET payout_id=NULL FROM p WHERE c.payout_id=p.id`, [b.payout]);
    assert.equal((await settle(b.payout)).body["outcome"], "paid");
    assert.deepEqual([await said(b.payout), await books(b)], [["paid", b.ref, null], PAID]);
    await planMonthlyPayouts(deps, { minimumByCurrency: { USD: 100 } }, month(1));
    assert.deepEqual(await w.all("SELECT state FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND id<>$2", [b.recipient, b.payout]), [{ state: "carried_forward" }], "the Buddy is owed nothing");
  });

  /**
   * An older server sends the plan, hears no answer and writes nothing. Another run of the month had put a charge in it that it
   * does not list, so this worker takes the plan back, and the next one has both charges.
   */
  async function sentAndTakenBack(name: string) {
    const b = await earned(name), payout = await plan(b), other = await booked(b);
    sim.control.deliveries();
    await w.db.query("UPDATE public.rent_buddy_booking_payments SET payout_id=$1 WHERE id=$2", [payout, other.payment]);
    assert.deepEqual([await send(payout), (await row(payout))["state"], await heldBy(b), await heldBy(other)], [{ payoutId: payout, result: "payments_changed" }, "carried_forward", null, null]);
    const next = await plan(b, 1);
    assert.deepEqual([await lists(payout), await heldBy(b), await heldBy(other), (await row(next))["amount"]], [[[], [b.payment]], next, next, 2 * NET]);
    return { ...b, payout, other, next };
  }
  /** Its payout at Stripe is paid. It is made by hand, so that the account may go below zero, as one at Stripe can. */
  const turnsUp = (b: Earned & { payout: string }) => { const ref = sim.control.payoutByHand(b.recipient, NET, label(b.payout)); sim.control.payPayout(ref); return { ref, events: sim.control.deliveries() }; };
  /** The charges of a payout, and those it gave up when it was taken back. */
  const lists = async (payout: string) => { const [p] = await w.all<Json>("SELECT booking_payment_ids AS now, carried_payment_ids AS before FROM public.rent_buddy_monthly_payouts WHERE id=$1", [payout]); return [p!["now"], p!["before"]]; };

  it("sent by an older server, taken back, and then reported paid: the next payout waits for Finance, and then pays only the other charge", async () => {
    const taken = await sentAndTakenBack("taken_back_reported"), b = { ...taken, ...turnsUp(taken) }, before = await row(b.next);
    for (const d of b.events) assert.ok((await hear(d)).httpStatus >= 500);
    assert.deepEqual([await listed(b.payout), await send(b.next), await row(b.next)], [[{ state: "carried_forward", finding: "reported_after_it_was_closed" }], { payoutId: b.next, result: "earlier_payout_not_settled" }, before]);
    const answer = await settle(b.payout);
    assert.deepEqual([answer.httpStatus, answer.body["outcome"], await said(b.payout), await lists(b.payout)], [200, "paid", ["paid", b.ref, null], [[b.payment], []]]);
    assert.deepEqual([(await send(b.next))["result"], (await row(b.next))["amount"]], ["requested", NET]);
    sim.control.payPayout((await row(b.next))["payout_ref"]);
    for (const d of [...b.events, ...sim.control.deliveries()]) assert.equal((await hear(d)).httpStatus, 200);
    assert.deepEqual([await books(b), (await atStripe(b.recipient)).map((p) => [p["status"], p["amount"]])], [PAID, [["paid", NET], ["paid", NET]]], "72.00 for two charges of 36.00");
  });

  it("sent by an older server, taken back, and its charge paid by the next payout as well: the report names that charge, and Finance writes exactly that off", async () => {
    const b = await sentAndTakenBack("taken_back_twice"), party = await w.one<string>("SELECT recipient_party_id FROM public.rent_buddy_monthly_payouts WHERE id=$1", [b.payout]);
    assert.equal((await send(b.next))["result"], "requested");
    sim.control.payPayout((await row(b.next))["payout_ref"]);
    await deliver();
    for (const d of turnsUp(b).events) assert.ok((await hear(d)).httpStatus >= 500);
    assert.equal((await settle(b.payout)).body["outcome"], "paid");
    const debt = () => w.one<Json>("SELECT public.rab_buddy_debt($1,'USD')", [party]);
    assert.deepEqual([(await books(b)).payable, await debt(), (await named(b.payment)).includes("paid_twice"), (await named(b.other.payment))],
      [-NET, { debtMinor: NET, journalDebtMinor: NET, writtenOffMinor: 0, unusedWriteOffMinor: 0, charges: [{ paymentId: b.payment, shortMinor: NET }] }, true, []]);
    const off = (paymentId: string) => writeOffDebt(supabaseDisputeFinance(bridge.client), { partyId: party, currency: "USD", operatorUserId: fin, reason: WHY, paymentId, amountMinor: NET, seenMinor: NET });
    assert.equal((await off(b.other.payment)).body["error"], "not_this_charge");
    assert.deepEqual([(await off(b.payment)).httpStatus, (await debt())["debtMinor"], (await books(b)).payable, (await named(b.payment)).includes("paid_twice")], [200, 0, 0, false]);
  });

  it("a plan of an older server has no gross amount: it is sent while its charges stand, and taken back once one was refunded", async () => {
    const same = await earned("older_plan"), b = await earned("older_plan_refund"), other = await booked(b);
    const stands = await plan(same), payout = await plan(b);
    await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET gross_minor=NULL WHERE id=ANY($1::uuid[])", [[stands, payout]]);
    assert.deepEqual([(await send(stands))["result"], (await row(stands))["amount"], (await row(payout))["amount"]], ["requested", NET, 2 * NET]);
    sim.control.refundByHand(await w.one<string>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]), 500);
    await deliver();
    assert.deepEqual([await send(payout), (await row(payout))["state"], await heldBy(b), await heldBy(other)], [{ payoutId: payout, result: "payments_changed" }, "carried_forward", null, null]);
    const next = await plan(b);
    assert.deepEqual([(await send(next))["result"], (await row(next))["amount"], await heldBy(b), await heldBy(other)], ["requested", 2 * NET - 500, next, next]);
    sim.control.payPayout((await row(next))["payout_ref"]);
    await deliver();
    assert.deepEqual([await books({ ...b, payout: next }), (await atStripe(b.recipient)).map((p) => p["amount"])], [PAID, [2 * NET - 500]]);
  });

  // ── reported, and not as it is recorded ────────────────────────────────────

  for (const heard of [true, false]) {
    it(`closed on a second payout that failed, and the first one is paid at Stripe${heard ? ": its event, which has another reference, keeps the next payout back, and" : ", unheard:"} Finance settles it on the first one`, async () => {
      const b = await earned("first_of_two"), payout = await plan(b);
      assert.equal((await send(payout))["result"], "requested");
      // An older server had asked a day earlier and heard nothing, and Stripe had forgotten the key since.
      const second = (await row(payout))["payout_ref"] as string;
      await deliver();
      const first = sim.control.payoutByHand(b.recipient, NET, label(payout)), events = sim.control.deliveries();
      sim.control.settlePayout(second, "failed");
      await deliver();
      assert.deepEqual([await said(payout), await listed(payout)], [["failed", second, "account_closed"], []]);
      const next = await plan(b, 1), before = await row(next);
      sim.control.payPayout(first);
      events.push(...sim.control.deliveries());
      if (heard) {
        for (const d of events) assert.ok((await hear(d)).httpStatus >= 500);
        assert.deepEqual([await listed(payout), await send(next), await row(next)], [[{ state: "failed", finding: "reported_after_it_was_closed" }], { payoutId: next, result: "earlier_payout_not_settled" }, before]);
      }
      const answer = await settle(payout), [made] = await decisions(payout);
      assert.deepEqual([answer.httpStatus, answer.body["outcome"], answer.body["payoutRef"], await said(payout)], [200, "paid", first, ["paid", first, null]]);
      assert.deepEqual([made!["previous"]["payoutRef"], made!["evidence"]["matches"].map((m: Json) => [m["ref"], m["state"]]).sort()], [second, [[first, "paid"], [second, "failed"]].sort()], "both stay in the record");
      assert.equal((await send(next))["result"], "carried_forward");
      for (const d of events) assert.equal((await hear(d)).httpStatus, 200);
      assert.deepEqual([await books({ ...b, payout }), (await atStripe(b.recipient)).filter((p) => p["status"] === "paid").length, (await settle(payout)).body["replayed"]], [PAID, 1, true]);
    });
  }

  it("Stripe reports a closed payout as paid with another amount, or its reference was typed on another record: the next payout waits all the same", async () => {
    const amount = await unsent("other_amount_reported"), b = await unsent("reference_elsewhere"), c = await unsent("has_the_reference");
    for (const p of [amount, b]) { await aged(p.payout, 25); assert.equal((await settle(p.payout)).body["outcome"], "not_sent"); }
    const waits = async (p: Earned & { payout: string }) => {
      const next = await plan(p, 1), before = await row(next);
      for (const d of sim.control.deliveries()) assert.ok((await hear(d)).httpStatus >= 500);
      assert.deepEqual([await listed(p.payout), await send(next), await row(next)], [[{ state: "canceled", finding: "reported_after_it_was_closed" }], { payoutId: next, result: "earlier_payout_not_settled" }, before]);
      return next;
    };
    sim.control.deliveries();
    const less = sim.control.payoutByHand(amount.recipient, NET - 100, label(amount.payout)), [made] = sim.control.deliveries();
    sim.control.payPayout(less);
    const blocked = await waits(amount);
    assert.deepEqual([await refusal(amount.payout), (await send(blocked))["result"], (await atStripe(amount.recipient)).length], [[409, "amount_differs"], "earlier_payout_not_settled", 1], "no reading explains the difference, so it stays blocked");
    await aged(amount.payout, 25);
    transport = async (r) => (r.method === "GET" && r.path === "/v1/payouts" ? { status: 200, body: { object: "list", data: [], has_more: false } } : sim.transport(r));
    assert.deepEqual(await refusal(amount.payout), [409, "already_decided"], "a list without the payout that Stripe reported does not say again that it was not sent");
    transport = sim.transport;
    // The bank sends it back, so no money left. Then Stripe repeats the first event, and the payout is settled once more.
    sim.control.settlePayout(less, "failed");
    sim.control.deliveries();
    for (const again of [false, true]) {
      if (again) assert.ok((await hear(made!)).httpStatus >= 500);
      assert.deepEqual(await listed(amount.payout), [{ state: again ? "failed" : "canceled", finding: "reported_after_it_was_closed" }]);
      for (const replayed of [false, true]) { const r = await settle(amount.payout); assert.deepEqual([r.httpStatus, r.body["outcome"], r.body["replayed"]], [200, "failed", replayed], JSON.stringify(r.body)); }
      assert.deepEqual([await listed(amount.payout), await heldBy(amount)], [[], blocked]);
    }
    assert.deepEqual([(await decisions(amount.payout)).map((d) => d["outcome"]), (await row(amount.payout))["amount"], (await send(blocked))["result"]], [["not_sent", "failed", "failed"], NET, "requested"]);
    await deliver();

    const ref = sim.control.payoutByHand(b.recipient, NET, label(b.payout));
    sim.control.payPayout(ref);
    const held = sim.control.deliveries();
    await stated(c, "paid", ref);
    for (const d of held) assert.ok((await hear(d)).httpStatus >= 500);
    const next = await waits(b);
    assert.deepEqual([(await settle(b.payout)).body["outcome"], (await send(next))["result"], await books(b)], ["paid", "carried_forward", PAID]);
  });

  it("an event of another account or provider that names a closed payout, and one that says no money left, keep nothing back", async () => {
    const b = await unsent("named_elsewhere"), neighbour = await earned("names_another");
    await aged(b.payout, 25);
    assert.equal((await settle(b.payout)).body["outcome"], "not_sent");
    sim.control.deliveries();
    sim.control.payPayout(sim.control.payoutByHand(neighbour.recipient, NET, label(b.payout)));
    sim.control.settlePayout(sim.control.payoutByHand(b.recipient, NET - 100, label(b.payout)), "failed");
    const events = sim.control.deliveries().filter((d) => JSON.parse(d.rawBody).type !== "payout.created" || JSON.parse(d.rawBody).account === neighbour.recipient);
    assert.equal(events.length, 3);
    const ref = sim.control.payoutByHand(b.recipient, NET, label(b.payout)), [ours] = sim.control.deliveries();
    sim.control.settlePayout(ref, "canceled"); // unheard
    const provider = (is: string) => w.db.query("UPDATE public.rent_buddy_monthly_payouts SET provider=$2 WHERE id=$1", [b.payout, is]);
    await provider("fake");
    assert.ok((await hear(ours!)).httpStatus >= 500);
    await provider("stripe");
    for (const d of events) assert.ok((await hear(d)).httpStatus >= 500);
    sim.control.deliveries();
    const next = await plan(b, 1);
    assert.deepEqual([await listed(b.payout), (await send(next))["result"]], [[], "requested"]);
  });

  // ── more than one payout at Stripe for one record ──────────────────────────

  for (const ended of ["failed", "canceled"] as const) it(`two at Stripe for one record, one of them ${ended}: the one that paid settles it, and both stay in the evidence`, async () => {
    const b = await unheard("one_of_two"), second = sim.control.payoutByHand(b.recipient, NET - 1, label(b.payout));
    sim.control.settlePayout(second, ended);
    sim.control.payPayout(b.ref);
    sim.control.deliveries(); // lost
    await aged(b.payout, 24);
    for (const replayed of [false, true]) {
      const r = await settle(b.payout);
      assert.deepEqual([r.httpStatus, r.body["outcome"], r.body["payoutRef"], r.body["replayed"]], [200, "paid", b.ref, replayed], JSON.stringify(r.body));
    }
    const made = await decisions(b.payout);
    assert.deepEqual([made.length, made[0]!["evidence"]["matches"].map((m: Json) => [m["ref"], m["state"]]).sort(), await books(b), await heldBy(b)], [1, [[b.ref, "paid"], [second, ended]].sort(), PAID, b.payout]);
    assert.deepEqual((await bodyOf(b.recipient))["findings"].map((f: Json) => [f["finding"], f["payoutRef"]]), [["other_reference", second], ["amount_differs", second]], "it was not paid twice");
  });

  for (const recorded of [false, true]) it(`two at Stripe for one record, and neither moved money${recorded ? ", with one of them recorded here" : ""}: closed once nobody can send it any more, and the next month pays the charge`, async () => {
    const b = await unheard("none_of_two"), second = sim.control.payoutByHand(b.recipient, NET, label(b.payout));
    sim.control.settlePayout(b.ref, "failed");
    sim.control.settlePayout(second, "canceled");
    sim.control.deliveries(); // lost
    if (recorded) await stated(b, "failed", b.ref);
    await aged(b.payout, 23.9);
    assert.deepEqual(await refusal(b.payout), [409, "not_conclusive", "sent_more_than_once"], "it was sent more than once, so once more could be on its way");
    await aged(b.payout, 24.1);
    const [newest] = await atStripe(b.recipient), [ref, state] = recorded ? [b.ref, "failed"] : [newest!["id"], newest!["status"]];
    for (const replayed of [false, true]) {
      const r = await settle(b.payout);
      assert.deepEqual([r.httpStatus, r.body["outcome"], r.body["payoutRef"], r.body["replayed"]], [200, state, ref, replayed], JSON.stringify(r.body));
    }
    assert.deepEqual([(await books(b)).moves, await heldBy(b), (await decisions(b.payout)).length], [[], null, 1]);
    const next = await plan(b, 1);
    assert.equal((await send(next))["result"], "requested");
    sim.control.payPayout((await row(next))["payout_ref"]);
    await deliver();
    assert.deepEqual([await books({ ...b, payout: next }), (await atStripe(b.recipient)).filter((p) => p["status"] === "paid").length], [PAID, 1]);
  });

  // ── two records with each other's reference ────────────────────────────────

  for (const together of [false, true]) it(`two payouts stated paid with each other's reference: both are settled${together ? " at the same moment" : ", in either order"}, and the second still needs its own proof`, async () => {
    const a = await unheard("swapped_a"), b = await unheard("swapped_b");
    for (const p of [a, b]) sim.control.payPayout(p.ref);
    const events = [...a.events, ...b.events, ...sim.control.deliveries()];
    await stated(a, "paid", b.ref);
    await stated(b, "paid", a.ref);
    if (together) {
      const other = await w.session();
      try {
        // Each run gets its own payout in the same instant, and then needs the other one.
        await other.query("BEGIN");
        await other.query("SELECT FROM public.rent_buddy_monthly_payouts WHERE id IN ($1,$2) FOR UPDATE", [a.payout, b.payout]);
        const both = Promise.all([settle(a.payout), settle(b.payout)]);
        while (Number(await w.one("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'")) < 2) await new Promise((r) => setTimeout(r, 20));
        await other.query("COMMIT");
        assert.deepEqual((await both).map((r) => [r.httpStatus, r.body["outcome"]]), [[200, "paid"], [200, "paid"]], JSON.stringify((await both).map((r) => r.body)));
      } finally { await other.end(); }
    } else {
      // Had Stripe itself given that reference to the other record, it would keep it.
      const given = (what: string) => w.db.query(`UPDATE public.rent_buddy_monthly_payouts SET last_snapshot=${what} WHERE id=$1`, [b.payout]);
      await given("jsonb_build_object('payoutRef',payout_ref)");
      assert.deepEqual(await refusal(a.payout), [409, "belongs_to_another_payout"]);
      await given("NULL");
      assert.equal((await settle(a.payout)).body["outcome"], "paid");
      const next = await booked(b).then(() => plan(b, 1));
      assert.deepEqual([await said(a.payout), await said(b.payout), await listed(a.payout), await listed(b.payout), (await send(next))["result"]],
        [["paid", a.ref, null], ["paid", null, null], [], [{ state: "paid", finding: "closed_on_a_statement" }], "earlier_payout_not_settled"]);
      assert.equal((await settle(b.payout)).body["outcome"], "paid");
      assert.equal((await send(next))["result"], "requested");
      const [[first], [second]] = [await decisions(a.payout), await decisions(b.payout)];
      assert.deepEqual([first!["previous"]["payoutRef"], first!["previous"]["referenceTakenFrom"], second!["previous"]["payoutRef"], second!["previous"]["resolution"]["reference"]], [b.ref, b.payout, null, a.ref], "what was typed is kept in the record");
    }
    for (const d of events) assert.equal((await hear(d)).httpStatus, 200);
    assert.deepEqual([await said(a.payout), await said(b.payout), (await books(a)).moves, (await books(b)).moves, (await books(a)).payable], [["paid", a.ref, null], ["paid", b.ref, null], ["paid"], ["paid"], 0]);
    await deliver();
  });

  // ── paid after its return was booked ───────────────────────────────────────

  it("booked, booked back as not sent, and then paid at Stripe after all: it is booked again under a key of its own, once, and so is its return", async () => {
    const b = await unsent("paid_again"), party = await w.one<string>("SELECT recipient_party_id FROM public.rent_buddy_monthly_payouts WHERE id=$1", [b.payout]);
    const keys = async () => (await w.all<{ key: string }>("SELECT idempotency_key AS key FROM public.payment_transactions WHERE idempotency_key LIKE 'rabpayout:'||$1||':%' ORDER BY created_at, id", [b.payout])).map((t) => t.key.split(":").slice(2).join(":"));
    const owes = async () => Number(await w.one("SELECT public.rab_journal_payable($1,'USD',NULL)", [party]));
    await stated(b, "paid", "po_typed_by_hand");
    await aged(b.payout, 25);
    assert.equal((await settle(b.payout)).body["outcome"], "not_sent");
    const next = await plan(b, 1);
    assert.equal((await send(next))["result"], "requested");
    sim.control.payPayout((await row(next))["payout_ref"]);
    await deliver();
    assert.deepEqual([await keys(), (await books(b)).payable], [["paid", "returned"], 0], "premise: the next payout paid the charge");
    const says = (state: string, ref: string | null) => w.db.query(`SET session_replication_role=replica; UPDATE public.rent_buddy_monthly_payouts SET state=${lit(state)}, payout_ref=${ref === null ? "NULL" : lit(ref)} WHERE id=${lit(b.payout)}; SET session_replication_role=origin`);
    await says("paid", "po_typed_again");
    assert.deepEqual([(await send(b.payout))["unresolved"], await keys(), await named(b.payout)], ["payout_not_settled", ["paid", "returned"], ["payout_paid_after_return"]], "nothing is booked again on somebody's word");
    await says("canceled", null);

    const ref = sim.control.payoutByHand(b.recipient, NET, label(b.payout));
    sim.control.payPayout(ref);
    const events = sim.control.deliveries(), { ledger } = deps, down = { ...ledger, post: async () => ({ ok: false, reason: "ledger_unavailable", detail: "stopped" }) } as never;
    for (const d of events) assert.ok((await hear(d)).httpStatus >= 500);
    deps = { ...deps, ledger: down };
    assert.deepEqual(await refusal(b.payout), [503, "recorded_not_booked"]);
    assert.deepEqual([await said(b.payout), await named(b.payout), (await books(b)).payable, await owes()], [["paid", ref, null], ["payout_paid_after_return"], 0, -NET], "not booked yet, and the journal's floor for payouts counts it already");
    deps = { ...deps, ledger };
    const runs = await Promise.all([settle(b.payout), settle(b.payout, { operatorUserId: fin2 }), ...events.map(hear), ...events.map(hear)]);
    assert.ok(runs.slice(0, 2).every((r) => r.httpStatus === 200), JSON.stringify(runs.map((r) => r.body)));
    for (const d of events) assert.equal((await hear(d)).httpStatus, 200);
    assert.deepEqual([(await settle(b.payout)).body["replayed"], await keys(), (await books(b)).payable, await owes(), await named(b.payout)], [true, ["paid", "returned", "paid:2"], -NET, -NET, []], "72.00 left for a charge of 36.00, and the books say so");

    sim.control.settlePayout(ref, "failed");
    const back = sim.control.deliveries();
    deps = { ...deps, ledger: down };
    for (const d of back) assert.ok((await hear(d)).httpStatus >= 500);
    assert.deepEqual([(await row(b.payout))["state"], await named(b.payout)], ["failed", ["payout_ended_not_reversed"]]);
    deps = { ...deps, ledger };
    for (const r of await Promise.all([...back, ...back].map(hear))) assert.ok(r.httpStatus === 200 || r.httpStatus >= 500);
    for (const d of [...back, ...events]) assert.equal((await hear(d)).httpStatus, 200);
    assert.deepEqual([await keys(), (await books(b)).payable, await owes(), await named(b.payout), await heldBy(b)], [["paid", "returned", "paid:2", "returned:2"], 0, 0, [], next]);
  });

  it("stated by an administrator and never proven: Stripe's payout replaces the typed reference, its absence takes the statement back", async () => {
    const failed = await unheard("stated_failed"), paid = await unsent("stated_paid"), right = await unheard("stated_right"), owed = await OWED(paid);
    for (const b of [failed, right]) sim.control.payPayout(b.ref);
    const events = [...failed.events, ...right.events, ...sim.control.deliveries()];
    await stated(failed, "failed", "po_invented");
    const own = sim.control.payoutByHand(paid.recipient, 700);
    await stated(paid, "paid", own);
    await stated(right, "paid", right.ref);
    assert.deepEqual([await books(paid), (await books(failed)).moves, await heldBy(failed)], [PAID, [], null], "premise");
    assert.deepEqual((await w.all<Json>("SELECT finding FROM public.rab_payout_findings() WHERE record=ANY($1::uuid[])", [[failed.payout, paid.payout, right.payout]])).map((f) => f["finding"]), Array(3).fill("closed_on_a_statement"));

    assert.deepEqual([(await settle(failed.payout)).body["outcome"], await said(failed.payout), await books(failed), await heldBy(failed)], ["paid", ["paid", failed.ref, null], PAID, failed.payout]);
    assert.equal((await settle(right.payout)).body["outcome"], "paid");
    await aged(paid.payout, 25);
    assert.deepEqual(await refusal(paid.payout), [409, "not_conclusive", "unexplained_payout"], "the payout that was typed in exists and is on its way, and nothing says whose it is");
    sim.control.settlePayout(own, "failed");
    assert.equal((await settle(paid.payout)).body["outcome"], "not_sent");
    const now = await books(paid);
    assert.deepEqual([await said(paid.payout), now.payable, now.moves, await heldBy(paid)], [["canceled", null, "not_sent"], owed.payable, ["paid", "returned"], null], "the Buddy is owed it again");
    for (const b of [failed, paid, right]) {
      const [decision] = await decisions(b.payout), { resolution } = await row(b.payout);
      assert.deepEqual([resolution["reconciliation"], resolution["actor"], decision!["previous"]["resolution"]["actor"]], [decision!["id"], fin, "somebody"], "the statement is kept in the record");
    }
    sim.control.deliveries();
    for (const d of events) assert.equal((await hear(d)).httpStatus, 200);
    assert.deepEqual([await books(failed), await books(right)], [PAID, PAID]);
  });

  /** What the journal has for this payout, as it is stored. */
  const posted = (b: { payout: string }) => w.all<Json>("SELECT id, external_ref, content_hash FROM public.payment_transactions WHERE idempotency_key LIKE 'rabpayout:'||$1||':%' ORDER BY created_at, id", [b.payout]);
  /** What an administrator typed for a payout they called paid, and what the journal kept of that. */
  for (const [what, typed, kept] of [["another reference", "po_typed_by_hand", "po_typed_by_hand"], ["a text that is no reference", "bank.transfer:12", null]] as const) {
    it(`stated paid with ${what}, and paid at Stripe under its own: one run finishes it, the booking stays as it was, and a later return is followed`, async () => {
      const b = await unheard("typed_wrong"), owed = await OWED(b);
      sim.control.payPayout(b.ref);
      const events = [...b.events, ...sim.control.deliveries()];
      await stated(b, "paid", typed);
      const before = await posted(b);
      assert.deepEqual([await books(b), before.map((t) => t["external_ref"])], [PAID, [kept]], "premise");
      for (const replayed of [false, true]) {
        const r = await settle(b.payout);
        assert.deepEqual([r.httpStatus, r.body["outcome"], r.body["payoutRef"], r.body["replayed"]], [200, "paid", b.ref, replayed], JSON.stringify(r.body));
      }
      for (const d of events) assert.equal((await hear(d)).httpStatus, 200);
      assert.deepEqual([await said(b.payout), await posted(b), await books(b), (await decisions(b.payout)).map((d) => [d["outcome"], d["payout_ref"], d["previous"]["payoutRef"]])], [["paid", b.ref, null], before, PAID, [["paid", b.ref, typed]]]);
      sim.control.settlePayout(b.ref, "failed");
      assert.deepEqual([await deliver(), await books(b), await heldBy(b)], [[200], { moves: ["paid", "returned"], payable: owed.payable }, null]);
    });
  }

  it("stated paid and booked with another amount: what Stripe paid is recorded, and it is not called finished", async () => {
    const b = await unheard("booked_wrong"), amount = (minor: number) => w.db.query(`SET session_replication_role=replica; UPDATE public.rent_buddy_monthly_payouts SET amount_minor=${minor} WHERE id=${lit(b.payout)}; SET session_replication_role=origin`);
    sim.control.payPayout(b.ref);
    const events = [...b.events, ...sim.control.deliveries()];
    await amount(NET - 100);
    await stated(b, "paid", "po_typed_by_hand");
    await amount(NET);
    for (let n = 0; n < 2; n++) assert.deepEqual(await refusal(b.payout), [503, "recorded_not_booked"]);
    for (const d of events) assert.ok((await hear(d)).httpStatus >= 500);
    assert.deepEqual([await said(b.payout), await books(b)], [["paid", b.ref, null], { moves: ["paid"], payable: 100 }], "the journal still says what it said, and the difference is seen");
  });

  it("stated paid by an administrator: Stripe's report that it failed is refused and kept until Finance has read it", async () => {
    const b = await unheard("stated_wrong"), owed = await OWED(b);
    await stated(b, "paid", b.ref);
    sim.control.settlePayout(b.ref, "failed");
    const event = sim.control.deliveries().at(-1)!;
    assert.ok((await hear(event)).httpStatus >= 500);
    assert.deepEqual([(await row(b.payout))["state"], await books(b)], ["paid", PAID]);
    assert.equal((await settle(b.payout)).body["outcome"], "failed");
    assert.deepEqual([(await hear(event)).httpStatus, (await row(b.payout))["state"], (await books(b)).payable, await heldBy(b)], [200, "failed", owed.payable, null]);
  });

  it("planned here and already at Stripe: it is recorded, and never sent a second time", async () => {
    const b = await earned("planned_made"), payout = await plan(b), ref = sim.control.payoutByHand(b.recipient, NET, label(payout));
    sim.control.payPayout(ref);
    sim.control.deliveries(); // lost
    assert.deepEqual([(await settle(payout)).body["outcome"], await said(payout), await books({ ...b, payout }), await heldBy(b)], ["paid", ["paid", ref, null], PAID, payout]);
    assert.deepEqual([await send(payout), asked(b.recipient)], [{ payoutId: payout, result: "skipped_paid" }, []]);
  });

  it("Stripe says something else than it said before: both are named, and nothing is changed", async () => {
    const b = await unheard("contradiction");
    sim.control.settlePayout(b.ref, "failed");
    await aged(b.payout, 24);
    assert.equal((await settle(b.payout)).body["outcome"], "failed");
    sim.control.payPayout(b.ref);
    sim.control.deliveries();
    const before = await row(b.payout), answer = await settle(b.payout);
    assert.deepEqual([answer.httpStatus, answer.body["error"], answer.body["state"], answer.body["providerState"], await row(b.payout)], [409, "provider_disagrees", "failed", "paid", before]);
  });

  it("the payout recorded here is at Stripe without this payout's reference: it is named, and nothing is settled", async () => {
    const b = await earned("not_labelled"), payout = await plan(b), own = sim.control.payoutByHand(b.recipient, 900);
    sim.control.deliveries();
    await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET state='requested', payout_ref=$2 WHERE id=$1", [payout, own]);
    assert.deepEqual(await refusal(payout), [409, "not_conclusive", "recorded_payout_not_labelled"]);
    const found = (await bodyOf(b.recipient))["findings"].map((f: Json) => [f["finding"], f["payoutRef"], f["payoutId"], f["providerState"], f["recordedState"], f["amountMinor"], f["recordedMinor"]]);
    assert.deepEqual(found, [["not_ours", own, null, "pending", null, 900, null], ["reference_not_ours", own, payout, "pending", "requested", 900, NET]]);
    await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET state='canceled', payout_ref=NULL WHERE id=$1", [payout]);
  });

  // ── one charge, paid by two payouts ────────────────────────────────────────

  /** Closed as not sent, and its charge paid by the next payout. Then the first one is at Stripe after all, and paid: the
   *  Buddy got 72.00 for 36.00. */
  async function paidTwice(name: string) {
    const b = await unsent(name);
    await aged(b.payout, 25);
    assert.equal((await settle(b.payout)).body["outcome"], "not_sent");
    const next = await plan(b, 1);
    assert.equal((await send(next))["result"], "requested");
    const first = sim.control.payoutByHand(b.recipient, NET, label(b.payout)), second = (await row(next))["payout_ref"] as string;
    for (const ref of [first, second]) sim.control.payPayout(ref);
    const events = sim.control.deliveries();
    for (const d of events) await hear(d);
    assert.equal((await settle(b.payout)).body["outcome"], "paid");
    for (const d of events) assert.equal((await hear(d)).httpStatus, 200);
    assert.deepEqual([await heldBy(b), await books(b), (await books({ ...b, payout: next })).moves], [next, { moves: ["paid"], payable: -NET }, ["paid"]]);
    const party = await w.one<string>("SELECT recipient_party_id FROM public.rent_buddy_monthly_payouts WHERE id=$1", [next]);
    return { ...b, next, first, second, party, debt: () => w.one<Json>("SELECT public.rab_buddy_debt($1,'USD')", [party]),
      findings: () => w.all<Json>("SELECT record, finding, minor::int FROM public.rab_loss_findings() WHERE record IN ($1,$2)", [b.payment, party]),
      writeOff: async (over: Json = {}) => { const r = await writeOffDebt(supabaseDisputeFinance(bridge.client), { partyId: party, currency: "USD", operatorUserId: fin, reason: WHY, paymentId: b.payment, amountMinor: NET, seenMinor: NET, ...over }); return [r.httpStatus, r.body["error"] ?? r.body["debtMinor"]]; } };
  }
  const nextMonth = (n = 1) => { deps = { ...deps, now: () => new Date(Date.now() + n * 32 * 86_400_000) }; };
  /** What the plan `n` months from now has for this Buddy, sent and paid: its id, or null. */
  async function paidLater(b: Earned, n: number) {
    nextMonth(n);
    assert.equal((await planMonthlyPayouts(deps, { minimumByCurrency: { USD: 100 } }, month(1 - n))).httpStatus, 200);
    const [q] = await w.all<Json>("SELECT id FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND state='planned'", [b.recipient]);
    if (!q) return null;
    assert.equal((await send(q["id"]))["result"], "requested");
    sim.control.payPayout((await row(q["id"]))["payout_ref"]);
    assert.ok((await deliver()).every((x) => x === 200));
    return q["id"] as string;
  }
  /** Earned, and not finalised yet, so that Stripe has the money for a payout and no plan takes it. */
  async function unfinished(b: Earned) {
    const c = await booked(b);
    await w.db.query("UPDATE public.rent_buddy_bookings SET dispute_window_expires_at=now()+interval '300 days' WHERE id=$1", [c.booking]);
    return c;
  }
  /** Everything that Stripe paid this Buddy and did not get back. */
  const paidInAll = async (b: Earned) => (await atStripe(b.recipient)).filter((p) => p["status"] === "paid").reduce((n, p) => n + (p["amount"] as number), 0);

  it("a charge that two payouts paid is named with what the Buddy owes for it, Finance writes exactly that off, once, and later earnings are planned in full", async () => {
    const b = await paidTwice("paid_twice"), other = await earned("paid_twice_neighbour");
    assert.deepEqual([await b.debt(), await b.findings()], [{ debtMinor: NET, journalDebtMinor: NET, writtenOffMinor: 0, unusedWriteOffMinor: 0, charges: [{ paymentId: b.payment, shortMinor: NET }] }, [{ record: b.payment, finding: "paid_twice", minor: NET }]]);
    assert.deepEqual([await b.writeOff({ operatorUserId: fin2 }), await b.writeOff({ amountMinor: NET + 1 }), await b.writeOff({ paymentId: other.payment }), await b.writeOff({ reason: " " })],
      [[403, "not_a_finance_operator"], [409, "more_than_owed"], [409, "not_this_charge"], [400, "invalid_request"]]);
    assert.equal((await books(b)).payable, -NET);
    assert.deepEqual([await b.writeOff(), await b.writeOff()], [[200, 0], [409, "debt_changed"]], "pressed twice, it is written off once");
    assert.deepEqual([(await books(b)).payable, await b.debt(), await b.findings()], [0, { debtMinor: 0, journalDebtMinor: 0, writtenOffMinor: NET, unusedWriteOffMinor: 0, charges: [] }, []]);
    assert.deepEqual(await w.all("SELECT kind, payment_id, payout_id, amount_minor::int AS minor, operator_id, reason, previous->'debtMinor' AS before FROM public.rab_finance_decisions WHERE party_id=$1", [b.party]),
      [{ kind: "debt_written_off", payment_id: b.payment, payout_id: b.payout, minor: NET, operator_id: fin, reason: WHY, before: NET }]);
    await booked(b);
    nextMonth();
    assert.equal((await row(await plan(b, 0)))["amount"], NET);
  });

  it("settled as not sent, then at Stripe after all while the next plan has its charge: that plan is taken back, the charge is the first payout's again, and a refund by hand after it is told from one before it", async () => {
    const b = await unsent("left_after_all");
    await aged(b.payout, 25);
    assert.equal((await settle(b.payout)).body["outcome"], "not_sent");
    const next = await plan(b, 1);
    sim.control.payPayout(sim.control.payoutByHand(b.recipient, NET, label(b.payout)));
    await deliver();
    assert.equal((await settle(b.payout)).body["outcome"], "paid");
    assert.deepEqual([await heldBy(b), (await send(next))["result"], await heldBy(b), await books(b)], [next, "carried_forward", b.payout, PAID]);
    sim.control.refundByHand(await w.one<string>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]), 1100);
    assert.ok((await deliver()).every((x) => x === 200));
    const party = await w.one<string>("SELECT recipient_party_id FROM public.rent_buddy_monthly_payouts WHERE id=$1", [next]);
    assert.deepEqual([await w.one("SELECT platform_fee_refunded_minor::int FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]), (await w.one<Json>("SELECT public.rab_buddy_debt($1,'USD')", [party]))["charges"]],
      [200, [{ paymentId: b.payment, shortMinor: 900 }]]);
  });

  for (const [which, again] of [["first", false], ["second", false], ["second", true]] as const) {
    it(`the ${which} of two payouts for one charge comes back after the debt was written off${again ? ", and the first is settled once more" : ""}: the write-off is named as unused, is never paid out, and Finance takes it back`, async () => {
      const b = await paidTwice(`came_back_${which}`);
      assert.deepEqual(await b.writeOff(), [200, 0]);
      sim.control.settlePayout(b[which], "failed");
      await deliver();
      const unused = [{ record: b.party, finding: "write_off_exceeds_debt", minor: NET }];
      assert.deepEqual([(await books(b)).payable, await b.findings()], [NET, unused], "the Buddy has the 36.00 once, and is owed nothing");
      if (again) assert.deepEqual([(await settle(b.payout)).body["replayed"], await heldBy(b), await b.findings()], [true, b.payout, unused]);
      const planned = async () => (await w.all<Json>("SELECT id, amount_minor::int AS amount FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND state='planned'", [b.recipient]));
      const months = async (n: number) => {
        deps = { ...deps, now: () => new Date(Date.now() + n * 32 * 86_400_000) };
        assert.equal((await planMonthlyPayouts(deps, { minimumByCurrency: { USD: 100 } }, month(1 - n))).httpStatus, 200);
        return planned();
      };
      assert.deepEqual(await months(1), []);
      // Nobody takes it back yet. The Buddy earns 36.00 more, and one more charge, which nobody may pay out yet, is at Stripe.
      await booked(b);
      const open = await booked(b);
      await w.db.query("UPDATE public.rent_buddy_bookings SET dispute_window_expires_at=now()+interval '200 days' WHERE id=$1", [open.booking]);
      const [q] = await months(1);
      assert.deepEqual([q?.["amount"], (await send(q!["id"]))["result"]], [NET, "requested"]);
      sim.control.payPayout((await row(q!["id"]))["payout_ref"]);
      await deliver();
      assert.deepEqual([await months(2), (await atStripe(b.recipient)).filter((p) => p["status"] === "paid").reduce((n, p) => n + p["amount"], 0), await b.findings()], [[], 2 * NET, unused], "72.00 earned, 72.00 paid out");
      const back = await writeOffDebt(supabaseDisputeFinance(bridge.client), { partyId: b.party, currency: "USD", operatorUserId: fin, reason: WHY, amountMinor: null, seenMinor: NET, takeBack: true });
      assert.deepEqual([back.httpStatus, back.body["takenBackMinor"], (await books(b)).payable, await b.findings()], [200, NET, NET, []], "what is left is the last charge");
    });
  }

  it("the second payout comes back and nobody takes the write-off back: the charge belongs to the first payout again, the write-off covers nothing, and no month pays the charge again", async () => {
    const b = await paidTwice("paid_by_a_third"), unused = [{ record: b.party, finding: "write_off_exceeds_debt", minor: NET }];
    assert.deepEqual(await b.writeOff(), [200, 0]);
    sim.control.settlePayout(b.second, "failed");
    await deliver();
    await booked(b);
    await unfinished(b);
    // 72.00 for the two charges, less the 36.00 of the first payout.
    const third = await paidLater(b, 1);
    assert.deepEqual([(await row(third!))["amount"], await heldBy(b), await paidInAll(b), await b.findings()], [NET, b.payout, 2 * NET, unused]);
    assert.deepEqual([await paidLater(b, 2), await paidInAll(b), (await b.debt())["unusedWriteOffMinor"]], [null, 2 * NET, NET], "both charges are paid out, and nothing else");
    const back = await writeOffDebt(supabaseDisputeFinance(bridge.client), { partyId: b.party, currency: "USD", operatorUserId: fin, reason: WHY, amountMinor: null, seenMinor: NET, takeBack: true });
    assert.deepEqual([back.httpStatus, back.body["takenBackMinor"], await b.findings(), (await books({ ...b, payout: third! })).payable], [200, NET, [], NET], "36.00 are left in the journal: the charge that is not finalised");
  });

  it("the second payout comes back and the first is settled again, which takes its charge back: the write-off covers nothing and can be taken back", async () => {
    const b = await paidTwice("settled_again");
    assert.deepEqual(await b.writeOff(), [200, 0]);
    sim.control.settlePayout(b.second, "failed");
    await deliver();
    assert.equal((await settle(b.payout)).httpStatus, 200);
    assert.equal(await heldBy(b), b.payout, "premise: it is in no other payout, so it is the first one's again");
    assert.deepEqual([await b.findings(), await w.one("SELECT public.rab_payout_balance($1,'USD',NULL)::int", [b.party])], [[{ record: b.party, finding: "write_off_exceeds_debt", minor: NET }], 0]);
    const back = await writeOffDebt(supabaseDisputeFinance(bridge.client), { partyId: b.party, currency: "USD", operatorUserId: fin, reason: WHY, amountMinor: null, seenMinor: NET, takeBack: true });
    assert.deepEqual([back.httpStatus, back.body["takenBackMinor"], await b.findings(), (await books(b)).payable], [200, NET, [], 0]);
    assert.deepEqual(await w.all("SELECT kind, payout_id, paid_again_in, amount_minor::int AS minor FROM public.rab_finance_decisions WHERE party_id=$1 ORDER BY recorded_at", [b.party]),
      [["debt_written_off", NET], ["write_off_taken_back", -NET]].map(([kind, minor]) => ({ kind, payout_id: b.payout, paid_again_in: b.next, minor })));
  });

  it("a second payment that later earnings made good is not listed again when another charge is refunded: the refunded one is", async () => {
    const b = await paidTwice("made_good"), two = await booked(b), three = await booked(b);
    await unfinished(b);
    const third = await paidLater(b, 1);
    assert.deepEqual([(await row(third!))["amount"], await b.debt(), await b.findings()], [NET, { debtMinor: 0, journalDebtMinor: 0, writtenOffMinor: 0, unusedWriteOffMinor: 0, charges: [] }, []], "premise: 72.00 less the 36.00");
    sim.control.refundByHand(await w.one<string>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", [two.payment]), 2000);
    assert.ok((await deliver()).every((x) => x === 200));
    assert.deepEqual([(await b.debt())["charges"], await b.findings()], [[{ paymentId: two.payment, shortMinor: 1637 }], []], "20.00 less the 3.63 of the fee that Portava returns");
    for (const paymentId of [b.payment, three.payment]) assert.deepEqual(await b.writeOff({ paymentId, amountMinor: 1637, seenMinor: 1637 }), [409, "not_this_charge"]);
  });

  it("a charge is paid twice after a loss on another was made good: the one that was paid twice is named, not the lost one", async () => {
    const b = await unsent("after_a_loss"), l = await booked(b), dispute = async (intent: string) => { const d = sim.control.openDispute(intent); await deliver(); sim.control.changeDispute(d, { status: "lost" }); return d; };
    await aged(b.payout, 25);
    assert.equal((await settle(b.payout)).body["outcome"], "not_sent");
    const next = await plan(b, 1);
    assert.deepEqual([(await send(next))["result"], (await row(next))["amount"]], ["requested", 2 * NET], "premise: both charges");
    sim.control.payPayout((await row(next))["payout_ref"]);
    await deliver();
    const ref = await dispute(await w.one<string>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", [l.payment]));
    assert.equal((await settleDispute(deps, supabaseDisputeFinance(bridge.client), { paymentId: l.payment, disputeRef: ref, operatorUserId: fin, reason: WHY })).body["outcome"], "lost");
    await booked(b);
    await booked(b);
    await unfinished(b);
    const third = await paidLater(b, 1);
    assert.equal((await row(third!))["amount"], NET, "premise: 72.00 less the 36.00 of the loss");
    nextMonth(0);
    await aged(third!, 0); // planned and paid before what follows
    sim.control.payPayout(sim.control.payoutByHand(b.recipient, NET, label(b.payout)));
    const events = sim.control.deliveries();
    for (const d of events) await hear(d);
    assert.equal((await settle(b.payout)).body["outcome"], "paid");
    for (const d of events) assert.equal((await hear(d)).httpStatus, 200);
    const party = await w.one<string>("SELECT recipient_party_id FROM public.rent_buddy_monthly_payouts WHERE id=$1", [next]);
    assert.deepEqual([await w.one("SELECT public.rab_buddy_debt($1,'USD')->'charges'", [party]), await w.all("SELECT record, finding, minor::int FROM public.rab_loss_findings() WHERE record IN ($1,$2,$3)", [b.payment, l.payment, party])],
      [[{ paymentId: b.payment, shortMinor: NET }], [{ record: b.payment, finding: "paid_twice", minor: NET }]]);
  });

  // ── a hold that comes after the plan ───────────────────────────────────────

  /**
   * One payout for two bookings, and then one of the two people reports cash for the first booking, weeks after it was
   * served. That puts its money on hold (rab_record_cash), and nobody asks whether it is in a payout already.
   */
  async function heldAfterPlanning(name: string) {
    const first = await earned(name), second = await booked(first), payout = await plan(first);
    assert.deepEqual((await row(payout))["amount"], 2 * NET);
    await w.db.query("SET session_replication_role=replica"); // only to say that it was served, as a session with cash is
    await w.db.query("UPDATE public.rent_buddy_bookings SET payment_mode='deposit_plus_cash', rab_quote_version=1, reviewed_total_minor=4000, started_at=completed_at-interval '2 hours' WHERE id=$1", [first.booking]);
    await w.db.query("INSERT INTO public.rab_served_segments SELECT id,buddy_id,started_at,completed_at,4000,'USD','session_ended' FROM public.rent_buddy_bookings WHERE id=$1", [first.booking]);
    await w.db.query("SET session_replication_role=origin");
    await w.db.query("SELECT public.rab_record_cash($1,$2,$3,1,1000,'USD','to_buddy')", [w.id.ana, first.booking, randomUUID()]);
    assert.equal(await w.one("SELECT rab_settlement_hold FROM public.rent_buddy_bookings WHERE id=$1", [first.booking]), true);
    return { first, second, payout };
  }

  it("a hold on one booking after the plan: its money stays, the Buddy's other booking is paid, and the held one once Finance lets it go", async () => {
    const { first, second, payout } = await heldAfterPlanning("held_after_plan");
    assert.equal((await send(payout))["result"], "segment_settlement_review");
    assert.deepEqual([await atStripe(first.recipient), (await row(payout))["state"], await heldBy(first), await heldBy(second)], [[], "carried_forward", null, null], "nothing of the held booking leaves, and nothing waits for it");
    // The same month can be planned again at once. The plan says which charge it leaves out, and why.
    const again = await planMonthlyPayouts(deps, { minimumByCurrency: { USD: 100 } }, month(2));
    assert.deepEqual((again.body["ineligible"] as Json[]).filter((i) => i["paymentId"] === first.payment), [{ paymentId: first.payment, reason: "segment_settlement_review" }]);
    const others = await plan(first);
    assert.notEqual(others, payout);
    assert.equal((await send(others))["result"], "requested");
    assert.deepEqual([(await atStripe(first.recipient)).map((x) => x["amount"]), await heldBy(first), await heldBy(second)], [[NET], null, others], "only the unrelated earnings are paid");
    await w.db.query("SET session_replication_role=replica");
    await w.db.query("UPDATE public.rent_buddy_bookings SET rab_settlement_hold=false WHERE id=$1", [first.booking]);
    await w.db.query("SET session_replication_role=origin");
    const released = await plan(first, 1);
    assert.equal((await send(released))["result"], "requested");
    for (const p of [others, released]) sim.control.payPayout((await row(p))["payout_ref"]);
    await deliver();
    assert.deepEqual([(await atStripe(first.recipient)).map((x) => [x["amount"], x["status"]]), await heldBy(first), (await books({ ...first, payout: released })).payable, (await send(payout))["result"]],
      [[[NET, "paid"], [NET, "paid"]], released, 0, "skipped_carried_forward"], "each charge is paid once");
  });

  // ── a booking that was paid twice ──────────────────────────────────────────

  /**
   * An earlier attempt of this booking that is still open at Stripe, though the booking was paid by a later one. Checkout never
   * leaves two open, so its row is written here. Answers how the traveller's bank completes it, and its payment id.
   */
  async function stillOpen(b: Earned): Promise<{ id: string; ref: string; goesThrough: () => Promise<void> }> {
    const read = await deps.store.listPaymentsForBooking(b.booking); assert.ok(read.ok);
    const p = read.value[0]!, id = randomUUID(), key = `rab-checkout:${b.booking}:late`;
    const quote = await quoteBookingCharge({ serviceMinor: p.components.serviceMinor, tipMinor: p.components.tipMinor, currency: p.amount.currency, buyerMarket: p.buyerMarket, sellerMarket: p.sellerMarket }, deps.tax);
    assert.ok(quote.ok, JSON.stringify(quote));
    const made = await deps.provider.createPaymentIntent(creationOf({ ...p, idempotencyKey: key }, w.id.ana, quote.quote.tax));
    assert.ok(made.status === "ok", JSON.stringify(made));
    const intent = made.value;
    await w.db.query(`INSERT INTO public.rent_buddy_booking_payments SELECT (jsonb_populate_record(p, jsonb_build_object('id',$2::uuid,'attempt_no',2,'idempotency_key',$3::text,'intent_ref',$4::text,'state','awaiting_payment',
      'intent_state','requires_payment_method','amount_captured_minor',0,'platform_fee_collected_minor',0,'settlement',null,'last_snapshot',null,'payout_id',null))).* FROM public.rent_buddy_booking_payments p WHERE p.id=$1`, [p.id, id, key, intent.intentRef]);
    return { id, ref: intent.intentRef, goesThrough: async () => {
      const paid = await deps.provider.confirmPaymentIntent({ idempotencyKey: `${key}:confirm`, intent: intentHandle(intent), paymentMethodRef: "pm_card_visa", returnUrl: null });
      assert.equal(paid.status, "ok", JSON.stringify(paid));
      assert.deepEqual([...new Set(await deliver())], [200]);
      assert.deepEqual(await w.all("SELECT state, amount_captured_minor::int AS captured FROM public.rent_buddy_booking_payments WHERE id=$1", [id]), [{ state: "succeeded", captured: 4400 }]);
    } };
  }
  /** Plan a month, and answer why each of these payments is left out, or null. */
  async function planning(back: number, ...payments: string[]): Promise<(string | null)[]> {
    const r = await planMonthlyPayouts(deps, { minimumByCurrency: { USD: 100 } }, month(back));
    assert.equal(r.httpStatus, 200, JSON.stringify(r.body));
    return payments.map((id) => (r.body["ineligible"] as Json[]).find((i) => i["paymentId"] === id)?.["reason"] ?? null);
  }
  const paidOut = async (b: Earned) => (await atStripe(b.recipient)).map((x) => [x["amount"], x["status"]]);

  /** Whether Finance's proposal for such decisions is in this database (fixtures/rabDuplicateDecisionsProposal.sql). The release is tested without it and with it. */
  const recorded = () => w.one<boolean>("SELECT to_regprocedure('public.rab_resolve_duplicate(uuid,uuid,uuid,text,timestamptz,jsonb)') IS NOT NULL");
  /** What the server is told Finance decided, although no table holds it. */
  const told = (b: Earned, decision: Omit<DuplicateDecision, "id">) => { deps = { ...deps, duplicates: { forBooking: async (id) => ({ ok: true, value: id === b.booking ? [{ id: randomUUID(), ...decision }] : [] }) } }; };
  /** Finance decides. Where the proposal is installed that is a real decision, by the real command. Where it is not, no table can hold it: this is what would be written. */
  async function decide(b: Earned, decision: Omit<DuplicateDecision, "id">): Promise<void> {
    if (!(await recorded())) return told(b, decision);
    const r = await resolveDuplicatePayment(deps, supabaseDuplicateFinance(bridge.client), { paymentId: decision.paymentId, replacesId: decision.replacesId, operatorUserId: fin, reason: WHY });
    assert.deepEqual([r.httpStatus, r.body["outcome"]], [200, `duplicate_${decision.outcome}`], JSON.stringify(r.body));
    deps = { ...deps, duplicates: supabaseDuplicateDecisions(bridge.client) };
    const read = await deps.duplicates!.forBooking(b.booking);
    assert.ok(read.ok);
    assert.deepEqual(read.value.map(({ id: _, ...d }) => d), [decision], "what the database holds is what the server would have been told");
  }

  it("a booking paid twice: neither payment is paid out until one went back and Finance decided it, and the Buddy is paid for it once", async () => {
    const b = await earned("paid_twice"), other = await booked(b), late = await stillOpen(b);
    await late.goesThrough();
    assert.deepEqual(await planning(2, b.payment, late.id, other.payment), ["booking_paid_twice", "booking_paid_twice", null]);
    const others = (await heldBy(other))!;
    assert.deepEqual([(await row(others))["amount"], (await send(others))["result"], await named(b.booking)], [NET, "requested", ["booking_paid_twice"]], "the Buddy's other booking is paid");
    const back = await requestBookingRefund(deps, { bookingId: b.booking, paymentId: late.id, actorUserId: fin, actorIsAdmin: true, trigger: "support_decision", amountMinor: 4400 });
    assert.ok(back.httpStatus < 300, JSON.stringify(back.body));
    await deliver();
    assert.deepEqual([await planning(1, b.payment, late.id), await named(b.booking), await named(late.id), await heldBy(b)], [["booking_paid_twice", null], [], ["second_payment_unresolved"], null], "the refund alone settles nothing");
    const before = deps;
    await decide(b, { paymentId: late.id, outcome: "returned", replacesId: null, lost: [], stays: [b.payment] });
    assert.deepEqual(await planning(1, b.payment, late.id), [null, null]);
    const once = (await heldBy(b))!;
    assert.deepEqual([(await row(once))["amount"], (await send(once))["result"]], [NET, "requested"]);
    deps = before;
    for (const p of [others, once]) sim.control.payPayout((await row(p))["payout_ref"]);
    await deliver();
    assert.deepEqual([await paidOut(b), (await books({ ...b, payout: once })).payable], [[[NET, "paid"], [NET, "paid"]], 0], "two bookings, two payouts, and nothing is left");
  });

  it("the server is told of a decision that no table holds: where decisions are recorded, the database lets no payout leave for it", async () => {
    const b = await earned("only_told"), late = await stillOpen(b), before = deps;
    await late.goesThrough();
    const back = await requestBookingRefund(deps, { bookingId: b.booking, paymentId: late.id, actorUserId: fin, actorIsAdmin: true, trigger: "support_decision", amountMinor: 4400 });
    assert.ok(back.httpStatus < 300, JSON.stringify(back.body));
    await deliver();
    try {
      told(b, { paymentId: late.id, outcome: "returned", replacesId: null, lost: [], stays: [b.payment] });
      assert.deepEqual(await planning(1, b.payment), [null]);
      const payout = (await heldBy(b))!, refused = await recorded();
      assert.equal((await send(payout))["result"], refused ? "second_payment_undecided" : "requested");
      assert.deepEqual([(await atStripe(b.recipient)).length, (await row(payout))["payout_ref"] === null, await heldBy(b)], refused ? [0, true, null] : [1, false, payout]);
    } finally { deps = before; }
  });

  /** The payer disputes the payment. `closes`: Stripe closes the dispute, and says so. */
  async function disputed(payment: string): Promise<{ dispute: string; closes: (status: "lost" | "won", after: number) => Promise<void> }> {
    const dispute = sim.control.openDispute(await w.one<string>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", [payment]));
    const deliveries = sim.control.deliveries(), opened = deliveries.map((d) => JSON.parse(d.rawBody) as Json).find((e) => e["type"] === "charge.dispute.created")!;
    for (const d of deliveries) assert.equal((await hear(d)).httpStatus, 200);
    return { dispute, closes: async (status, after) => {
      sim.control.changeDispute(dispute, { status });
      const event = { ...opened, id: `evt_${dispute}_${status}`, type: "charge.dispute.closed", created: opened["created"] + after, data: { object: { ...opened["data"].object, status } } };
      assert.equal((await hear(sim.control.sign(JSON.stringify(event), "connect"))).httpStatus, 200);
    } };
  }
  /** Finance approved `second` in the place of a payment that was lost in this dispute, with the dispute as the database has it. */
  async function approve(b: Earned, second: string, dispute: string): Promise<void> {
    const read = await deps.store.readDisputeEvidence(b.payment); assert.ok(read.ok);
    const lost = Object.entries(read.value).flatMap(([disputeRef, { accepted }]) => (accepted?.state === "lost" ? [{ disputeRef, amountMinor: accepted.amountMinor, updatedAt: accepted.updatedAt }] : []));
    assert.deepEqual(lost.map((l) => [l.disputeRef, l.amountMinor]), [[dispute, 4400]]);
    await decide(b, { paymentId: second, outcome: "replacement", replacesId: b.payment, lost, stays: [second] });
  }

  it("a payment lost in a dispute and paid again: the second one is paid out once Finance approved it in its place, and the case is Finance's again when the dispute turns", async () => {
    const b = await earned("lost_and_paid_again"), late = await stillOpen(b), before = deps;
    const { dispute, closes } = await disputed(b.payment);
    await closes("lost", 1);
    await late.goesThrough();
    const records = () => w.all<Json>("SELECT id, state, amount_captured_minor::int AS took, amount_refunded_minor::int AS back FROM public.rent_buddy_booking_payments WHERE booking_id=$1 ORDER BY attempt_no", [b.booking]);
    const BOTH = [{ id: b.payment, state: "reversed", took: 4400, back: 0 }, { id: late.id, state: "succeeded", took: 4400, back: 0 }];
    assert.deepEqual([await planning(2, late.id), await records(), await named(b.payment)], [["booking_paid_twice"], BOTH, ["second_payment_unresolved"]], "the lost dispute alone settles nothing");
    try {
      await approve(b, late.id, dispute);
      assert.deepEqual(await planning(2, late.id), [null]);
      const payout = await w.one<string>("SELECT payout_id FROM public.rent_buddy_booking_payments WHERE id=$1", [late.id]);
      assert.deepEqual([(await row(payout))["amount"], await heldBy(b), await records()], [NET, null, BOTH], "the Buddy is paid once, and both payments are as they were");
      // Stripe says something else now. The payout that was planned does not leave, and nothing goes back by itself.
      await closes("won", 2);
      assert.deepEqual([(await send(payout))["result"], await planning(1, late.id), await records()], ["booking_paid_twice", ["booking_paid_twice"], BOTH]);
      const settled = await settleDispute(deps, supabaseDisputeFinance(bridge.client), { paymentId: b.payment, disputeRef: dispute, operatorUserId: fin, reason: WHY, acceptFeeLossMinor: 800 });
      assert.deepEqual([settled.httpStatus, settled.body["outcome"]], [200, "won"], JSON.stringify(settled.body));
      assert.deepEqual([await planning(1, b.payment, late.id), (await records()).map((r) => [r["state"], r["back"]]), await named(b.booking), await paidOut(b)],
        [["booking_paid_twice", "booking_paid_twice"], [["succeeded", 0], ["succeeded", 0]], ["booking_paid_twice"], []], "both have money now: Finance decides again");
    } finally { deps = before; }
  });

  it("the first payment was paid out before it was lost, and the second one is approved in its place: the loss comes off, so the Buddy is paid for the booking once", async () => {
    const b = await earned("paid_out_then_lost"), late = await stillOpen(b), before = deps, payout = await plan(b);
    assert.equal((await send(payout))["result"], "requested");
    sim.control.payPayout((await row(payout))["payout_ref"]);
    await deliver();
    const { dispute, closes } = await disputed(b.payment);
    await closes("lost", 1);
    await late.goesThrough();
    try {
      await approve(b, late.id, dispute);
      assert.deepEqual([await planning(1, late.id), await paidOut(b), (await books({ ...b, payout })).payable], [[null], [[NET, "paid"]], 0], "what the second payment earned makes the loss good, and nothing is left to pay");
      const other = await booked(b);
      assert.deepEqual(await planning(1, late.id, other.payment), [null, null]);
      const next = (await heldBy(other))!;
      assert.deepEqual([(await row(next))["amount"], (await send(next))["result"]], [NET, "requested"], "the Buddy's next booking is paid in full");
      sim.control.payPayout((await row(next))["payout_ref"]);
      await deliver();
      assert.deepEqual([await paidOut(b), (await books({ ...b, payout: next })).payable], [[[NET, "paid"], [NET, "paid"]], 0], "two bookings, two payouts");
    } finally { deps = before; }
  });

  it("a review is opened on a booking while its Buddy's payout is being planned: that charge stays out, and the Buddy's other charge and the next Buddy are planned", async () => {
    const b = await earned("review_meanwhile"), other = await booked(b), next = await earned("review_next"), { store } = deps;
    let opened = false;
    const meanwhile = { ...deps, store: { ...store, movePaymentToPayout: async (...args: Parameters<typeof store.movePaymentToPayout>) => {
      if (args[0].id === b.payment && !opened) { opened = true; await w.db.query("INSERT INTO public.rab_internal_holds(booking_id) VALUES($1)", [b.booking]); }
      return store.movePaymentToPayout(...args);
    } } };
    const r = await planMonthlyPayouts(meanwhile, { minimumByCurrency: { USD: 100 } }, month(1));
    assert.deepEqual([opened, r.httpStatus, (r.body["ineligible"] as Json[]).find((i) => i["paymentId"] === b.payment)?.["reason"]], [true, 200, "held_by_the_database"], JSON.stringify(r.body));
    const theirs = await heldBy(other), others = await heldBy(next);
    assert.deepEqual([await heldBy(b), (await row(theirs!))["amount"], (await row(others!))["amount"]], [null, NET, NET]);
    assert.deepEqual([(await send(theirs!))["result"], (await send(others!))["result"], await paidOut(b)], ["requested", "requested", [[NET, "pending"]]]);
    assert.deepEqual(await planning(1, b.payment), ["segment_settlement_review"], "and the next run sees the review itself");
  });

  it("a payment that goes through late after the plan: nothing of its booking leaves, and one given back by hand is still for Finance to decide", async () => {
    const b = await earned("late_after_plan"), other = await booked(b), late = await stillOpen(b), payout = await plan(b);
    assert.deepEqual((await row(payout))["amount"], 2 * NET);
    await late.goesThrough();
    assert.equal((await send(payout))["result"], "booking_paid_twice");
    assert.deepEqual([await paidOut(b), (await row(payout))["state"], await heldBy(b), await heldBy(other)], [[], "carried_forward", null, null]);
    sim.control.refundByHand(late.ref, 4400);
    await deliver();
    assert.deepEqual(await w.all("SELECT state, amount_refunded_minor::int AS back FROM public.rent_buddy_booking_payments WHERE id=$1", [late.id]), [{ state: "refunded", back: 4400 }]);
    assert.deepEqual([await planning(2, b.payment, other.payment), await named(b.booking), await named(late.id)], [["booking_paid_twice", null], [], ["refund_fee_not_returned", "second_payment_unresolved"]]);
    assert.deepEqual([(await send((await heldBy(other))!))["result"], (await paidOut(b)).map(([amount]) => amount), await heldBy(b)], ["requested", [NET - 800], null], "only the other booking is paid, less the fee that Portava still has of the refund by hand: the report names it");
  });

  // ── how Stripe is read ─────────────────────────────────────────────────────

  it("a server whose clock runs an hour ahead still hears what happened after it read Stripe", async () => {
    const b = await unheard("clock_ahead");
    await aged(b.payout, 24);
    const ahead = createStripeConnectProvider({ env: ENV, transport: (r) => transport(r), nowMs: () => Date.now() + 3_600_000 });
    deps = { ...deps, provider: { ...deps.provider, findPayout: (r) => ahead.findPayout!(r) } };
    assert.equal((await settle(b.payout)).body["outcome"], "pending");
    sim.control.payPayout(b.ref);
    await deliver();
    assert.deepEqual([(await row(b.payout))["state"], await books(b)], ["paid", PAID]);
  });

  it("a server whose clock runs behind marks and sends nothing: Finance would count its 23 hours from too early", async () => {
    const b = await earned("clock_behind"), payout = await plan(b), before = await row(payout), now = deps.now;
    deps = { ...deps, now: () => new Date(Date.now() - 11 * 60_000) };
    assert.deepEqual([await send(payout), await row(payout), asked(b.recipient)], [{ payoutId: payout, result: "server_clock_is_slow" }, before, []]);
    deps = { ...deps, now };
    assert.equal((await send(payout))["result"], "requested");
    await deliver();
  });

  it("the evidence is timed before Stripe was read, starts a day before the payout was planned, and is of the provider that was read", async () => {
    const b = await unheard("evidence_time");
    await aged(b.payout, 24);
    let first = Infinity;
    transport = async (r) => { first = Math.min(first, Date.now()); await new Promise((t) => setTimeout(t, 20)); return sim.transport(r); };
    const elsewhere = { ...deps, provider: { ...deps.provider, id: "fake" } };
    const other = await reconcilePayout(elsewhere, finance, { payoutId: b.payout, operatorUserId: fin, reason: WHY });
    assert.deepEqual([other.httpStatus, other.body["error"], first], [409, "other_provider", Infinity], "Stripe is not read for a payout of another provider");
    assert.equal((await settle(b.payout)).body["outcome"], "pending");
    const [made] = await decisions(b.payout), planned = await w.one<Date>("SELECT created_at FROM public.rent_buddy_monthly_payouts WHERE id=$1", [b.payout]);
    assert.ok(Date.parse(made!["evidence"]["checkedAt"]) <= first);
    assert.equal(Date.parse(made!["evidence"]["since"]), planned.getTime() - 86_400_000);
  });

  it("an account that has left the platform is named as that, and its payout stays blocked", async () => {
    const b = await unheard("left");
    await aged(b.payout, 48);
    for (const [status, code] of [[403, "account_invalid"], [404, "resource_missing"]] as const) {
      transport = async () => ({ status, body: { error: { type: "invalid_request_error", code } } });
      assert.deepEqual(await refusal(b.payout), [503, "account_not_readable"], String(status));
    }
    transport = async () => ({ status: 401, body: { error: { type: "invalid_request_error" } } });
    assert.deepEqual(await refusal(b.payout), [503, "provider_unavailable"], "a key that Stripe refuses says nothing about the account");
    transport = sim.transport;
    assert.deepEqual([await said(b.payout), await send(b.payout)], [["planned", null, "no_answer_recorded"], UNKNOWN(b.payout)]);
  });

  it("Stripe cannot be read, or answers for another account: nothing is settled", async () => {
    const b = await unheard("unreadable");
    await aged(b.payout, 48);
    const broken: Array<[string, StripeTransport]> = [
      ["out of reach", async () => { throw new Error("socket hang up (stub)"); }],
      ["an error", async () => ({ status: 500, body: null })],
      ["another account", async (r) => { const a = await sim.transport(r); if (r.path.startsWith("/v1/accounts/")) (a.body as Json)["id"] = "acct_other"; return a; }],
      ["a list that does not say whether it ended", async (r) => (r.path === "/v1/payouts" ? { status: 200, body: { data: [] } } : sim.transport(r))],
      ["a payout it cannot describe", async (r) => { const a = await sim.transport(r); if (r.path === "/v1/payouts") (a.body as Json)["data"][0]["status"] = "done"; return a; }],
    ];
    for (const [what, t] of broken) {
      transport = t;
      assert.deepEqual(await refusal(b.payout), [503, "provider_unavailable"], what);
    }
    transport = sim.transport;
    assert.deepEqual([await said(b.payout), await decisions(b.payout)], [["planned", null, "no_answer_recorded"], []]);
  });

  // ── what does not match is refused ─────────────────────────────────────────

  it("account, amount, currency, mode, list, age: one wrong part of the evidence and nothing is written", async () => {
    const b = await unheard("evidence");
    await aged(b.payout, 48);
    const read = await deps.store.getPayout(b.payout);
    assert.ok(read.ok && read.value);
    const held = read.value;
    const found = await deps.provider.findPayout!({ recipientRef: b.recipient, reference: { kind: "rab_monthly_payout", id: b.payout }, since: null });
    assert.ok(found.status === "ok" && found.value.matches.length === 1);
    const ours = { ref: b.ref, state: "pending", amountMinor: NET, currency: "USD" };
    const good: Json = { provider: "stripe", account: b.recipient, payoutId: b.payout, livemode: false, since: new Date(Date.now() - 80 * 3_600_000).toISOString(), matches: [ours], unlabelled: [],
      complete: true, requestIds: found.value.requestIds, checkedAt: new Date().toISOString() };
    const snap: Json = JSON.parse(JSON.stringify(found.value.matches[0]));
    const ask = async (evidence: Json | null, snapshot: Json | null, over: Json = {}) =>
      (await w.all<{ r: Json }>("SELECT public.rab_reconcile_payout($1,$2,$3,$4,$5,$6) AS r", [over["operator"] ?? fin, over["payout"] ?? b.payout, over["reason"] ?? WHY, over["seen"] ?? held.updatedAt, evidence && JSON.stringify(evidence), snapshot && JSON.stringify(snapshot)]))[0]!.r;
    const bad: Array<[string, Json, Json | null, string, string?]> = [
      ["another provider", { provider: "fake" }, {}, "evidence_does_not_match"],
      ["another account", { account: "acct_other" }, {}, "evidence_does_not_match"],
      ["no account", { account: null }, {}, "evidence_does_not_match"],
      ["another payout's reading", { payoutId: randomUUID() }, {}, "evidence_does_not_match"],
      ["live mode", { livemode: true }, {}, "evidence_does_not_match"],
      ["no request id of the provider", { requestIds: [] }, {}, "evidence_does_not_match"],
      ["a request id that is nothing", { requestIds: [...found.value.requestIds, null] }, {}, "evidence_does_not_match"],
      ["a request id that is blank", { requestIds: [" "] }, {}, "evidence_does_not_match"],
      ["an amount written as text", { matches: [{ ...ours, amountMinor: String(NET) }] }, {}, "evidence_does_not_match"],
      ["a list that starts after the payout was planned", { since: new Date().toISOString() }, {}, "evidence_does_not_match"],
      ["one payout listed twice", { matches: [ours], unlabelled: [ours] }, {}, "evidence_does_not_match"],
      ["an unknown state", { matches: [{ ...ours, state: "done" }] }, {}, "evidence_does_not_match"],
      ["another amount", { matches: [{ ...ours, amountMinor: NET - 1 }] }, { amount: { amountMinor: NET - 1, currency: "USD" } }, "amount_differs"],
      ["another currency", { matches: [{ ...ours, currency: "EUR" }] }, { amount: { amountMinor: NET, currency: "EUR" } }, "amount_differs"],
      ["a failed one of another amount, and a snapshot of this amount", { matches: [{ ...ours, state: "failed", amountMinor: NET - 1 }] }, { state: "failed" }, "evidence_does_not_match"],
      ["a snapshot that says more than the list", { matches: [ours] }, { state: "paid" }, "evidence_does_not_match"],
      ["a snapshot of another payout", {}, { payoutRef: "po_other" }, "evidence_does_not_match"],
      ["a snapshot of another record", {}, { reference: { kind: "rab_monthly_payout", id: randomUUID() } }, "evidence_does_not_match"],
      ["a snapshot of another account", {}, { recipientRef: "acct_other" }, "evidence_does_not_match"],
      ["no snapshot", {}, null, "evidence_does_not_match"],
      ["a list that was cut off", { complete: false }, {}, "not_conclusive", "list_incomplete"],
      ["an old reading", { checkedAt: new Date(Date.now() - 11 * 60_000).toISOString() }, {}, "not_conclusive", "old_reading"],
      ["two payouts for one record", { matches: [ours, { ...ours, ref: "po_twin" }] }, {}, "not_conclusive", "two_payouts_for_one_record"],
      ["nothing found, and one that nobody can explain", { matches: [], unlabelled: [ours] }, null, "not_conclusive", "unexplained_payout"],
      ["no evidence at all", Object.fromEntries(Object.keys(good).map((k) => [k, null])), null, "evidence_does_not_match"],
    ];
    const before = await row(b.payout);
    for (const [what, e, over, refused, why] of bad) {
      const r = await ask({ ...good, ...e }, over && { ...snap, ...over });
      assert.deepEqual([r["refused"], r["why"]], [refused, why], what);
    }
    assert.equal((await ask(null, null))["refused"], "evidence_does_not_match");
    for (const operator of [w.id.ana, randomUUID()]) assert.equal((await ask(good, snap, { operator }))["refused"], "not_an_administrator");
    for (const reason of ["  no ", "\n\n\t no \r\n\n", "\n\n\n\n\n\n"]) assert.equal((await ask(good, snap, { reason }))["refused"], "invalid_request", JSON.stringify(reason));
    assert.equal((await ask(good, snap, { seen: "2026-01-01T00:00:00Z" }))["refused"], "payout_changed");
    assert.equal((await ask(good, snap, { payout: randomUUID() }))["refused"], "not_found");
    // Stripe's payout is already on another record.
    const elsewhere = await earned("elsewhere"), theirs = await plan(elsewhere);
    await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET state='requested', payout_ref=$2 WHERE id=$1", [theirs, b.ref]);
    assert.equal((await ask(good, snap))["refused"], "belongs_to_another_payout");
    await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET state='canceled', payout_ref=NULL WHERE id=$1", [theirs]);
    assert.deepEqual([await row(b.payout), await decisions(b.payout)], [before, []]);
    assert.equal((await ask(good, snap))["outcome"], "pending", "premise: without a wrong part it is settled");
  });

  it("a payout that was never marked is not Finance's to settle, held or planned", async () => {
    const b = await earned("not_marked"), payout = await plan(b);
    await aged(payout, 48);
    assert.deepEqual(await refusal(payout), [409, "nothing_was_sent"]);
    await hold(payout);
    assert.deepEqual(await refusal(payout), [409, "nothing_was_sent"]);
    assert.deepEqual(await refusal(randomUUID()), [404, "not_found"]);
  });

  it("a held payout that may have been sent is settled like a planned one", async () => {
    const made = await unheard("held_made"), never = await unsent("held_never");
    sim.control.payPayout(made.ref);
    for (const p of [made, never]) { await aged(p.payout, 30); await hold(p.payout); }
    assert.equal(await w.one("SELECT count(*)::int FROM public.rab_payout_findings() WHERE record=ANY($1::uuid[]) AND state='held'", [[made.payout, never.payout]]), 2);
    assert.deepEqual([(await settle(made.payout)).body["outcome"], (await settle(never.payout)).body["outcome"]], ["paid", "not_sent"]);
    assert.deepEqual([await books(made), await heldBy(never), (await decisions(never.payout))[0]!["previous"]["state"]], [PAID, null, "held"]);
    sim.control.deliveries();
  });

  it("nobody can state an outcome: not the API, and not the owner without Finance's record", async () => {
    const b = await unsent("stated");
    await aged(b.payout, 48);
    const as = async (role: string, sql: string) => {
      const c = await pool.connect();
      try { await c.query("BEGIN"); if (role) await c.query(`SET LOCAL ROLE ${role}`); return await refusedWith(c.query(sql)); } finally { await c.query("ROLLBACK"); c.release(); }
    };
    const told = (outcome: string, state: string, ref: string | null, decision: string) => `UPDATE public.rent_buddy_monthly_payouts SET state='${state}', payout_ref=${ref ? `'${ref}'` : "NULL"}, failure_code=NULL,
      resolution=jsonb_build_object('outcome','${outcome}','reference',${ref ? `'${ref}'` : "NULL::text"},'reason','Verified by hand','actor','${fin}','at','2026-12-18T00:00:00.000Z','reconciliation','${decision}') WHERE id='${b.payout}'`;
    for (const role of ["service_role", ""]) {
      assert.match(await as(role, told("paid", "paid", "po_typed", randomUUID())), /invalid payout resolution/, role);
      assert.match(await as(role, told("not_sent", "canceled", null, randomUUID())), /invalid payout resolution/, role);
    }
    const paid = await unheard("stated_elsewhere");
    await aged(paid.payout, 48);
    await settle(paid.payout);
    const [decision] = await decisions(paid.payout);
    assert.match(await as("", told("pending", "pending", paid.ref, decision!["id"])), /invalid payout resolution/, "another payout's record is not this one's");
    assert.match(await as("", `UPDATE public.rent_buddy_monthly_payouts SET resolution=NULL WHERE id='${paid.payout}'`), /immutable/);
    for (const role of ["service_role", "authenticated", "anon"]) for (const sql of ["UPDATE public.rab_payout_reconciliations SET reason='changed'", "DELETE FROM public.rab_payout_reconciliations",
      "INSERT INTO public.rab_payout_switch(enabled,changed_by,reason) VALUES(true,'me','because I can')"]) assert.match(await as(role, sql), /^42501/, `${role}: ${sql}`);
    for (const sql of ["UPDATE public.rab_payout_reconciliations SET reason='changed'", "DELETE FROM public.rab_payout_reconciliations", "TRUNCATE public.rab_payout_reconciliations"]) assert.match(await as("", sql), /^RB409/, sql);
  });

  // ── at the same time ───────────────────────────────────────────────────────

  it("twelve runs at once by two operators, beside Stripe's own events and the worker: one decision at most, one payout, one posting", async () => {
    const b = await unheard("at_once");
    sim.control.payPayout(b.ref);
    const events = [...b.events, ...sim.control.deliveries()];
    await aged(b.payout, 24);
    const [ran] = await Promise.all([
      Promise.all(Array.from({ length: 12 }, (_, i) => settle(b.payout, { operatorUserId: i % 2 ? fin : fin2, reason: `${WHY} run ${i}` }))),
      ...events.flatMap((d) => [hear(d), hear(d)]), send(b.payout), send(b.payout),
    ]);
    assert.ok(ran.every((r) => r.httpStatus === 200 || ["payout_changed", "recorded_not_booked"].includes(String(r.body["error"]))), JSON.stringify(ran.map((r) => r.body)));
    assert.ok(ran.filter((r) => r.body["replayed"] === false).length <= 1);
    for (const d of events) await hear(d);
    assert.equal((await settle(b.payout)).body["replayed"], true);
    assert.ok((await decisions(b.payout)).length <= 1);
    assert.deepEqual([(await row(b.payout))["state"], await books(b), asked(b.recipient).length, (await atStripe(b.recipient)).length], ["paid", PAID, 1, 1]);
  });

  it("two operators at once on a payout that was never sent: one decision, and the charge is let go once", async () => {
    const b = await unsent("two_operators");
    await aged(b.payout, 25);
    const both = await Promise.all([settle(b.payout), settle(b.payout, { operatorUserId: fin2 })]);
    assert.deepEqual(both.map((r) => [r.httpStatus, r.body["outcome"]]), [[200, "not_sent"], [200, "not_sent"]], JSON.stringify(both.map((r) => r.body)));
    assert.deepEqual([both.filter((r) => r.body["replayed"] === false).length, (await decisions(b.payout)).length, await heldBy(b)], [1, 1, null]);
  });

  it("an event recorded while Stripe was being read is not overwritten with the older reading", async () => {
    const b = await unheard("moved");
    await aged(b.payout, 24);
    sim.control.payPayout(b.ref);
    const events = [...b.events, ...sim.control.deliveries()];
    let reads = 0;
    transport = async (r) => { const a = await sim.transport(r); if (r.method === "GET" && r.path === "/v1/payouts" && ++reads === 1) for (const d of events) await hear(d); return a; };
    const answer = await settle(b.payout);
    assert.deepEqual([reads, answer.body["outcome"], answer.body["replayed"], await decisions(b.payout), await books(b)], [2, "paid", true, [], PAID]);
  });

  it("stopped between the record and the books: the next run books it, once", async () => {
    const b = await unheard("stopped");
    sim.control.payPayout(b.ref);
    sim.control.deliveries();
    await aged(b.payout, 24);
    const { ledger } = deps;
    deps = { ...deps, ledger: { ...ledger, post: async () => ({ ok: false, reason: "ledger_unavailable", detail: "stopped" }) } as never };
    const first = await settle(b.payout);
    assert.deepEqual([first.httpStatus, first.body["error"], first.body["outcome"], (await books(b)).moves], [503, "recorded_not_booked", "paid", []]);
    deps = { ...deps, ledger };
    const second = await settle(b.payout);
    assert.deepEqual([second.httpStatus, second.body["replayed"], second.body["reconciliationId"], await books(b)], [200, true, first.body["reconciliationId"], PAID]);
  });

  // ── who, and how ───────────────────────────────────────────────────────────

  describe("through the admin routes and the command", () => {
    let base: string;
    before(async () => {
      const app = express();
      app.use(express.json());
      app.use("/api", createRentABuddyPaymentsRouter(() => deps));
      await new Promise<void>((up) => { server = app.listen(0, "127.0.0.1", () => up()); });
      base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api`;
      for (const id of [fin, fin2, w.id.admin, w.id.ana]) signedIn[id] = id;
    });
    const call = async (as: string | null, path: string, body?: Json) => {
      const r = await fetch(`${base}/admin/rent-a-buddy/${path}`, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...(as ? { authorization: `Bearer ${as}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: r.status, body: await r.json().catch(() => null) as Json };
    };
    const run = (args: string[], env: Json = {}) => new Promise<{ code: number; out: string; err: string }>((done) => {
      execFile(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env["PATH"], RAB_API_URL: base, RAB_ADMIN_TOKEN: fin, ...env } }, (e, out, err) => done({ code: e ? Number((e as Json)["code"]) : 0, out, err }));
    });

    it("any administrator, and nobody else: anyone else is refused before Stripe is read", async () => {
      const b = await unheard("who");
      sim.control.payPayout(b.ref);
      await aged(b.payout, 24);
      const count = sim.requests.length, path = `payouts/${b.payout}/reconcile`, compare = `payout-accounts/${b.recipient}/compare`;
      for (const [p, body] of [[path, { reason: WHY, operatorUserId: fin }], [compare, undefined]] as const) {
        assert.equal((await call(null, p, body)).status, 401, p);
        assert.equal((await call(w.id.ana, p, body)).status, 403, "an administrator named in the body is nobody");
      }
      assert.deepEqual([(await call(fin, `payouts/${b.payout}/resolve-payout`, { outcome: "paid", reference: b.ref, reason: WHY })).body["error"], (await row(b.payout))["state"]], ["replaced_by_reconcile_payout", "planned"]);
      assert.deepEqual([(await call(fin, path, {})).status, (await call(fin, "payouts/not-an-id/reconcile", { reason: WHY })).status, (await call(fin, "payout-accounts/acct%20x/compare")).status], [400, 400, 400]);
      assert.equal((await call(fin, `payouts/${randomUUID()}/reconcile`, { reason: WHY })).status, 404);
      assert.deepEqual([sim.requests.length, await decisions(b.payout)], [count, []]);
      // Whatever else the body claims is not read.
      const made = await call(fin, path, { reason: WHY, outcome: "not_sent", state: "failed", reference: "po_typed", amountMinor: 1 });
      assert.deepEqual([made.status, made.body["outcome"], made.body["payoutRef"], (await decisions(b.payout))[0]!["operator_id"]], [200, "paid", b.ref, fin]);
      sim.control.deliveries();
    });

    it("the command: settled is 0, unfinished or refused is 1, and the token is never printed", async () => {
      const b = await unheard("command");
      const early = await run([b.payout, "--reason", WHY]);
      assert.deepEqual([early.code, early.out, /HTTP 409, too_early/.test(early.err)], [1, "", true]);
      await aged(b.payout, 24);
      const moving = await run([b.payout, "--reason", WHY]);
      assert.deepEqual([moving.code, JSON.parse(moving.out).outcome], [1, "pending"]);
      sim.control.payPayout(b.ref);
      sim.control.deliveries();
      const made = await run([b.payout.toUpperCase(), "--reason", WHY]);
      assert.deepEqual([made.code, JSON.parse(made.out).outcome, made.err], [0, "paid", ""]);
      const again = await run([b.payout, "--reason", WHY]);
      assert.deepEqual([again.code, JSON.parse(again.out).replayed, (await decisions(b.payout)).length], [0, true, 2]);
      const clean = await run(["--compare", b.recipient]);
      assert.deepEqual([clean.code, JSON.parse(clean.out).findings, JSON.parse(clean.out).atProvider], [0, [], 1], clean.err);
      for (const r of [early, moving, made, again, clean]) assert.ok(!(r.out + r.err).includes(fin));
    });

    it("the command: settled and not yet booked is called not finished, and what is settled is printed", async () => {
      const b = await unheard("command_unbooked");
      sim.control.payPayout(b.ref);
      sim.control.deliveries();
      await aged(b.payout, 24);
      const { ledger } = deps;
      deps = { ...deps, ledger: { ...ledger, post: async () => ({ ok: false, reason: "ledger_unavailable", detail: "stopped" }) } as never };
      const half = await run([b.payout, "--reason", WHY]);
      assert.deepEqual([half.code, half.err.startsWith("Not finished (HTTP 503, recorded_not_booked)."), JSON.parse(half.out).outcome, JSON.parse(half.out).payoutRef], [1, true, "paid", b.ref], half.err);
      deps = { ...deps, ledger };
      assert.deepEqual([(await run([b.payout, "--reason", WHY])).code, await books(b)], [0, PAID]);
      // An answer that was lost on the way to the database: it may have been settled.
      const open = { ...finance, settle: async () => ({ ok: false as const, detail: "lost" }) };
      assert.equal((await reconcilePayout(deps, open, { payoutId: b.payout, operatorUserId: fin, reason: WHY })).body["error"], "outcome_unknown");
    });

    it("the command: what is recorded here and what the provider says are both printed when they disagree", async () => {
      const b = await unheard("command_disagrees");
      sim.control.settlePayout(b.ref, "canceled");
      await aged(b.payout, 24);
      assert.equal((await run([b.payout, "--reason", WHY])).code, 0);
      sim.control.payPayout(b.ref);
      sim.control.deliveries();
      const answer = await run([b.payout, "--reason", WHY]);
      assert.deepEqual([answer.code, answer.out, /^Not settled \(HTTP 409, provider_disagrees\)\..* Here: canceled\. At the provider: paid\.$/.test(answer.err.trim())], [1, "", true], answer.err);
    });

    it("the command: a recorded reference that is somebody else's payout at Stripe is a disagreement", async () => {
      const b = await earned("command_not_ours"), payout = await plan(b), own = sim.control.payoutByHand(b.recipient, NET);
      assert.equal((await run(["--compare", b.recipient])).code, 0, "premise: a payout of the Buddy's own is none");
      await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET state='paid', payout_ref=$2 WHERE id=$1", [payout, own]);
      const compared = await run(["--compare", b.recipient]);
      assert.deepEqual([compared.code, JSON.parse(compared.out).findings.map((f: Json) => f["finding"])], [1, ["not_ours", "reference_not_ours"]]);
      sim.control.deliveries();
      await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET state='canceled', payout_ref=NULL WHERE id=$1", [payout]);
    });

    it("the comparison names every disagreement, and changes nothing", async () => {
      const b = await unheard("compare");
      // Paid after it was closed here: a server before release's could let its charge go on a lost answer.
      await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET state='failed', failure_code='payout_rejected' WHERE id=$1", [b.payout]);
      const ghost = randomUUID(), unknown = sim.control.payoutByHand(b.recipient, 100, label(ghost)), own = sim.control.payoutByHand(b.recipient, 200);
      const party = await w.one<string>("SELECT recipient_party_id FROM public.rent_buddy_monthly_payouts WHERE id=$1", [b.payout]);
      const recorded = (period: string, amount: number, state: string, ref: string | null) => w.one<string>(`INSERT INTO public.rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,payout_ref)
        VALUES(gen_random_uuid(),$1,'stripe',$2,'USD',$3,$4,$5,$6,$7) RETURNING id`, [party, period, amount, state, randomUUID(), b.recipient, ref]);
      const lagging = await recorded("2026-01", 300, "requested", null), lag = sim.control.payoutByHand(b.recipient, 300, label(lagging));
      await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET payout_ref=$2 WHERE id=$1", [lagging, lag]);
      const twice = await recorded("2026-02", 400, "requested", null), one = sim.control.payoutByHand(b.recipient, 400, label(twice)), two = sim.control.payoutByHand(b.recipient, 401, label(twice));
      await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET payout_ref=$2 WHERE id=$1", [twice, one]);
      const gone = await recorded("2026-03", 500, "paid", "po_never_seen");
      sim.control.payPayout(lag);
      sim.control.deliveries();
      const snapshot = () => w.one<string>("SELECT md5(string_agg(p::text,'|' ORDER BY id)) FROM public.rent_buddy_monthly_payouts p");
      const before = await snapshot(), posts = sim.requests.filter((r) => r.method !== "GET").length;
      const found = await call(fin, `payout-accounts/${b.recipient}/compare`);
      assert.deepEqual([found.status, found.body["complete"], found.body["atProvider"], found.body["recorded"]], [200, true, 6, 4]);
      assert.deepEqual(found.body["findings"].map((f: Json) => [f["finding"], f["payoutRef"], f["payoutId"]]).sort(), [
        ["reference_not_recorded", b.ref, b.payout], ["unknown_record", unknown, ghost], ["not_ours", own, null], ["state_differs", lag, lagging],
        ["paid_twice", one, twice], ["paid_twice", two, twice], ["other_reference", two, twice], ["amount_differs", two, twice], ["not_at_provider", "po_never_seen", gone],
      ].sort());
      assert.deepEqual([await snapshot(), sim.requests.filter((r) => r.method !== "GET").length], [before, posts]);
      assert.equal((await run(["--compare", b.recipient])).code, 1);
      assert.equal((await call(fin, "payout-accounts/acct_nobody/compare")).status, 503, "an account Stripe does not know proves nothing");
      await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET state='canceled', payout_ref=NULL WHERE id=ANY($1::uuid[])", [[lagging, twice, gone]]);
    });
  });

  // Last: from here on this database has PR 827's column, guard and claim as well.
  it("a payout that carries PR 827's clock is settled from Stripe's own record, and one that never left is planned again under a new key", async () => {
    const never = await unsent("clock_never"), left = await unheard("clock_left"), both = [never, left];
    const hasClock = await w.one<boolean>(`SELECT EXISTS (SELECT FROM pg_attribute
      WHERE attrelid = 'public.rent_buddy_monthly_payouts'::regclass
        AND attname = 'first_dispatch_attempted_at' AND NOT attisdropped)`);
    if (!hasClock) await w.db.query(PR_827);
    else {
      // On a mixed template, reproduce the 4082 backfill only for these two new fixtures.
      await w.db.query(`UPDATE public.rent_buddy_monthly_payouts SET first_dispatch_attempted_at = created_at
        WHERE id IN ($1, $2) AND state IN ('planned','held') AND first_dispatch_attempted_at IS NULL`,
        [never.payout, left.payout]);
    }
    const clock = (id: string) => w.one<string | null>("SELECT first_dispatch_attempted_at::text FROM public.rent_buddy_monthly_payouts WHERE id=$1", [id]);
    const was = await Promise.all(both.map(async (b) => ({ clock: await clock(b.payout), key: (await row(b.payout))["idempotency_key"] })));
    assert.ok(was.every((x) => x.clock !== null), "premise: PR 827 takes both for sent");
    for (const b of both) {
      assert.deepEqual([await said(b.payout), await refusal(b.payout)], [["planned", null, "no_answer_recorded"], [409, "too_early"]], "its wait starts again");
      await aged(b.payout, 24.1);
    }
    assert.deepEqual([(await settle(never.payout)).body["outcome"], (await settle(left.payout)).body["outcome"]], ["not_sent", "pending"]);
    assert.deepEqual([await said(never.payout), await said(left.payout)], [["canceled", null, "not_sent"], ["pending", left.ref, null]]);
    assert.deepEqual(await Promise.all(both.map(async (b) => ({ clock: await clock(b.payout), key: (await row(b.payout))["idempotency_key"] }))), was, "neither the clock nor the key was moved");

    const next = await plan(never, 1);
    assert.deepEqual([(await row(next))["idempotency_key"] === was[0]!.key, await clock(next), (await send(next))["result"]], [false, null, "requested"]);
    for (const ref of [(await row(next))["payout_ref"], left.ref]) sim.control.payPayout(ref);
    await deliver();
    assert.deepEqual([asked(never.recipient), asked(left.recipient), await books({ ...never, payout: next }), await books(left)], [[(await row(next))["idempotency_key"]], [was[1]!.key], PAID, PAID], "each Buddy was paid once");
  });
});

describe("PR 827's payout path is shut, whichever of the two is applied first", { skip: !HAVE_DB }, () => {
  const worlds: World[] = [];
  const world = async () => { const w = await paidChangeWorld({ payoutsOff: true }); worlds.push(w); return w; };
  afterEach(async () => { for (const w of worlds.splice(0)) await w.close(); });
  // Mixed-history templates already contain 4082. Only the five explicit replay tests
  // need its predecessor. Leave the template and all other mixed-history cases intact.
  async function prepare4082Replay(w: World) {
    await w.db.query(`DO $fixture$
    BEGIN
      IF current_database() !~ '^paid_change_[0-9]+_[a-f0-9]{8}$' THEN
        RAISE EXCEPTION '4082 replay requires a disposable paid change database';
      END IF;
      IF EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.rent_buddy_monthly_payouts'::regclass
                 AND attname = 'first_dispatch_attempted_at' AND NOT attisdropped) THEN
        IF EXISTS (SELECT FROM public.rent_buddy_monthly_payouts WHERE first_dispatch_attempted_at IS NOT NULL) THEN
          RAISE EXCEPTION '4082 replay refuses to discard a dispatch attempt';
        END IF;
        DROP TRIGGER guard_payout_dispatch ON public.rent_buddy_monthly_payouts;
        DROP FUNCTION authz.guard_rent_buddy_payout_dispatch();
        DROP FUNCTION public.claim_rent_buddy_payout_dispatch(uuid,timestamptz);
        ALTER TABLE public.rent_buddy_monthly_payouts DROP COLUMN first_dispatch_attempted_at;
      END IF;
    END $fixture$;`);
  }
  const hasProposal = (w: World) => w.one<boolean>("SELECT to_regprocedure('public.rab_payout_guard_extended()') IS NOT NULL");
  /** One database with the release schema as it was before 4394, and what may have been on it. */
  async function older({ replay4082 = false } = {}) {
    const w = await world(), proposal = await hasProposal(w);
    if (proposal) await w.db.query(PROPOSAL_ROLLBACK);
    await w.db.query(ROLLBACK);
    /** 4394, and on it what was there before. */
    const migrate = async () => { await w.db.query(MIGRATION); if (proposal) await w.db.query(PROPOSAL); };
    if (replay4082) await prepare4082Replay(w);
    const party = async (name: string) => {
      const id = randomUUID();
      await w.db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [id, `${name}_${id.slice(0, 8)}@local.test`]);
      await w.db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,$2,$3,'user')", [id, `${name}_${id.slice(0, 8)}`, name]);
      return w.one<string>("INSERT INTO public.payment_parties(kind,profile_id) VALUES('user',$1) RETURNING id", [id]);
    };
    const insert = (over: Json = {}) => {
      const r: Json = { id: randomUUID(), provider: "stripe", period: "2026-11", currency: "USD", amount_minor: 500, state: "planned", idempotency_key: randomUUID(), recipient_ref: "acct_older", created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", ...over };
      return w.one<string>(`INSERT INTO public.rent_buddy_monthly_payouts(${Object.keys(r).join(",")}) VALUES(${Object.keys(r).map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, Object.values(r));
    };
    const buddy = await party("buddy"), debtor = await party("debtor");
    // Paid out 6.00 against nothing that was earned: a Buddy who owes.
    await insert({ recipient_party_id: debtor, period: "2026-09", state: "paid", amount_minor: 600, payout_ref: "po_debt" });
    const planned = await insert({ recipient_party_id: buddy }), held = await insert({ recipient_party_id: buddy, period: "2026-10", state: "held", hold_reason: "independent review", held_by: w.id.admin, held_at: "2026-12-02T00:00:00Z" });
    const owing = await insert({ recipient_party_id: debtor });
    assert.equal(await w.one("SELECT public.rab_payout_balance($1,'USD',$2)::int", [debtor, owing]), -600, "premise: the balance is not what the payout was planned with");
    const at = async (id: string) => (await w.all<Json>("SELECT state, failure_code, amount_minor::int AS amount, to_jsonb(p)->>'first_dispatch_attempted_at' AS clock, to_jsonb(p)->>'updated_at' AS updated_at FROM public.rent_buddy_monthly_payouts p WHERE id=$1", [id]))[0]!;
    /** One statement the way PostgREST runs it for the service key: as its own login role, which takes the role on for the transaction. */
    const asApi = async (sql: string, args: unknown[] = []) => {
      const c = await w.session();
      try {
        // The grant is this transaction's only, and is gone with it.
        await c.query("BEGIN; GRANT service_role TO authenticator; SET LOCAL SESSION AUTHORIZATION authenticator; SET LOCAL ROLE service_role");
        const r = await c.query(sql, args);
        return Object.values(r.rows[0] ?? { none: null })[0] as unknown;
      } catch (e) { return `${(e as Json)["code"]} ${(e as Json)["message"]}`; } finally { await c.query("ROLLBACK"); await c.end(); }
    };
    const claim = async (id: string) => asApi("SELECT public.claim_rent_buddy_payout_dispatch($1,$2)", [id, (await at(id))["updated_at"]]);
    return { w, migrate, party, buddy, debtor, planned, held, owing, insert, at, asApi, claim };
  }
  type Older = Awaited<ReturnType<typeof older>>;
  const FENCE = "23514 payout dispatch belongs to the release worker", CLOSED = "23514 this payout may have been sent: only the answer to it can be recorded";
  const recent = (r: Json) => Date.now() - Date.parse(r["updated_at"]) < 60_000;

  /** What must hold once both are there, in either order. */
  async function shut(o: Older, sentBy827: string | null) {
    for (const id of [o.planned, o.held, o.owing, ...(sentBy827 ? [sentBy827] : [])]) {
      const r = await o.at(id);
      assert.deepEqual([r["failure_code"], r["clock"] !== null, recent(r)], ["no_answer_recorded", true, true], `${r["state"]}: marked, with its wait started again`);
    }
    // The in-window retry writes the clock back as it was, so only planned -> planned shows it.
    await o.w.db.query("UPDATE public.rent_buddy_monthly_payouts SET updated_at=clock_timestamp() WHERE id=$1", [o.planned]);
    const fresh = await o.insert({ recipient_party_id: o.buddy, period: "2026-08" });
    assert.deepEqual([(await o.at(fresh))["clock"], (await o.at(fresh))["failure_code"]], [null, null]);
    await o.w.db.query("GRANT EXECUTE ON FUNCTION public.claim_rent_buddy_payout_dispatch(uuid,timestamptz) TO service_role");
    assert.equal(await o.claim(fresh), FENCE, "a first claim");
    await o.w.db.query("ALTER TABLE public.rent_buddy_monthly_payouts DISABLE TRIGGER USER; UPDATE public.rent_buddy_monthly_payouts SET first_dispatch_attempted_at=now()-interval '1 hour' WHERE id=" + lit(o.planned) + "; ALTER TABLE public.rent_buddy_monthly_payouts ENABLE TRIGGER USER");
    assert.equal(await o.claim(o.planned), FENCE, "a retry inside its 23 hours");
    // A wrapper that runs as the owner is the same path.
    await o.w.db.query(`CREATE FUNCTION public.zz_test_wrapper(p uuid, t timestamptz) RETURNS text LANGUAGE sql SECURITY DEFINER AS 'SELECT public.claim_rent_buddy_payout_dispatch(p,t)'; GRANT EXECUTE ON FUNCTION public.zz_test_wrapper(uuid,timestamptz) TO service_role`);
    assert.equal(await o.asApi("SELECT public.zz_test_wrapper($1,$2)", [fresh, (await o.at(fresh))["updated_at"]]), FENCE);
    const set = "UPDATE public.rent_buddy_monthly_payouts SET ";
    assert.equal(await o.asApi(`${set}first_dispatch_attempted_at=now() WHERE id=$1`, [fresh]), FENCE);
    assert.equal(await o.asApi(`${set}failure_code=NULL WHERE id=$1`, [o.planned]), FENCE, "a mark beside a clock does not come off");
    assert.equal(await o.asApi(`INSERT INTO public.rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,first_dispatch_attempted_at) VALUES(gen_random_uuid(),$1,'stripe','2026-07','USD',5,'planned','with-a-clock','acct_older',now())`, [o.buddy]), FENCE);
    // The owner may carry one over, and it is marked on the way in.
    const carried = await o.insert({ recipient_party_id: o.buddy, period: "2026-07", first_dispatch_attempted_at: "2026-12-01T00:00:00Z" });
    assert.deepEqual([(await o.at(carried))["failure_code"], recent(await o.at(carried))], ["no_answer_recorded", true]);
    // N21: release corrects the amount of a payout that nobody has started to send.
    assert.equal(await o.asApi(`${set}amount_minor=450, updated_at=now() WHERE id=$1 RETURNING amount_minor::int`, [fresh]), 450);
    // The provider's report still lands on a payout that carries a clock.
    assert.equal(await o.asApi(`${set}state='requested', payout_ref='po_late', failure_code=NULL WHERE id=$1 RETURNING state`, [o.planned]), "requested");
    const open = [o.planned, o.held, o.owing, carried, ...(sentBy827 ? [sentBy827] : [])].sort();
    assert.deepEqual((await o.w.all<Json>("SELECT record FROM public.rab_payout_findings()")).map((r) => r["record"]).sort(), open);
    assert.match(await refusedWith(o.w.db.query("SELECT public.rab_enable_payouts('database owner','Too soon')")), new RegExp(`^RB409 Payouts stay off: nobody has settled ${open.length} of the records`));
    assert.match(await refusedWith(o.w.db.query(ROLLBACK)), /may have been sent/);
    await o.w.db.query("ROLLBACK");

    // A real 4082 claim in the first order, a backfilled 4082 clock in the second.
    // A complete provider search found no transfer. Only the release wait moves.
    const id = sentBy827 ?? o.planned;
    const original = await o.at(id);
    assert.ok(original["clock"]);
    const reconcile = () => o.w.one<Json>(`
      SELECT public.rab_reconcile_payout($2,p.id,$3,p.updated_at,
        jsonb_build_object('provider','stripe','account','acct_older','payoutId',p.id,'livemode',p.livemode,
          'since','2026-01-01T00:00:00Z','checkedAt',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'complete',true,'requestIds',jsonb_build_array('req_fixture'),'matches','[]'::jsonb,'unlabelled','[]'::jsonb),
        NULL)
      FROM public.rent_buddy_monthly_payouts p WHERE p.id=$1`, [id, o.w.id.admin, WHY]);
    assert.equal((await reconcile())["refused"], "too_early");
    const ageMark = (minutes: number) => o.w.db.query(
      "UPDATE public.rent_buddy_monthly_payouts SET updated_at=now()-make_interval(mins=>$2) WHERE id=$1", [id, minutes]);
    await ageMark(23 * 60 + 30);
    assert.equal((await reconcile())["why"], "window_open");
    await ageMark(25 * 60);
    const answer = await reconcile();
    assert.deepEqual([answer["outcome"], answer["state"], answer["replayed"]], ["not_sent", "canceled", false]);
    const twice = await reconcile();
    assert.deepEqual([twice["replayed"], twice["reconciliationId"]], [true, answer["reconciliationId"]]);
    assert.equal((await o.at(id))["clock"], original["clock"]);
    assert.deepEqual(await o.w.all("SELECT previous->>'firstDispatchAttemptedAt' AS clock FROM public.rab_payout_reconciliations WHERE payout_id=$1", [id]),
      [{ clock: original["clock"] }]);
  }

  it("4082 first: what it claimed is marked, also for a Buddy who owes, and its server can send nothing more", async () => {
    const o = await older({ replay4082: true });
    await o.w.db.query(PR_827);
    const sent = await o.insert({ recipient_party_id: o.buddy, period: "2026-06" });
    await o.w.db.query("SELECT public.claim_rent_buddy_payout_dispatch($1,$2)", [sent, (await o.at(sent))["updated_at"]]);
    assert.deepEqual([(await o.at(sent))["clock"] !== null, (await o.at(sent))["failure_code"]], [true, null], "premise: release cannot see that PR 827 sent it");
    await o.migrate();
    assert.match(String(await o.claim(sent)), /^42501 permission denied for function/, "the API may not call the claim");
    await shut(o, sent);
  });

  it("4082 last: it still applies, its own backfill is marked, and its claim is refused although it grants it", async () => {
    const o = await older({ replay4082: true });
    await o.migrate();
    for (const id of [o.planned, o.held, o.owing]) assert.deepEqual([(await o.at(id))["failure_code"], (await o.at(id))["clock"], recent(await o.at(id))], ["no_answer_recorded", null, true]);
    // Planned after 4394 for a Buddy who owes, and not sent: 4082 takes it for sent, and it waits for Finance.
    const later = await o.insert({ recipient_party_id: o.debtor, period: "2026-05", created_at: new Date(Date.now() - 3_600_000).toISOString() });
    await o.w.db.query(PR_827);
    assert.deepEqual([(await o.at(later))["failure_code"], recent(await o.at(later))], ["no_answer_recorded", true]);
    assert.equal(await o.claim(later), FENCE);
    await o.w.db.query("DELETE FROM public.rent_buddy_monthly_payouts WHERE id=$1", [later]);
    await shut(o, null);
  });

  it("without 4082: the same marks, and no clock anywhere", async () => {
    const o = await older();
    await o.migrate();
    for (const id of [o.planned, o.held, o.owing]) assert.deepEqual([(await o.at(id))["failure_code"], (await o.at(id))["clock"], recent(await o.at(id))], ["no_answer_recorded", null, true]);
    const fresh = await o.insert({ recipient_party_id: o.buddy, period: "2026-08" });
    assert.equal(await o.asApi("UPDATE public.rent_buddy_monthly_payouts SET amount_minor=450 WHERE id=$1 RETURNING amount_minor::int", [fresh]), 450);
    assert.equal(await o.asApi("UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded' WHERE id=$1", [fresh]), "P0001 payouts_not_enabled");
    // The fence answers for the caller, so it must not run as anybody else, and it must run last.
    assert.deepEqual(await o.w.all("SELECT p.prosecdef AS definer, (SELECT max(tgname COLLATE \"C\") FROM pg_trigger WHERE tgrelid='public.rent_buddy_monthly_payouts'::regclass AND NOT tgisinternal) AS last FROM pg_proc p WHERE p.oid='public.zz_rab_payout_clock_fence()'::regprocedure"),
      [{ definer: false, last: "zz_rab_payout_clock_fence" }]);
  });

  it("closed before 4394 without the provider's reference, or on somebody's word: it needs proof. Closed by the provider, or never sent: it does not", async () => {
    const o = await older(), word = { outcome: "failed", reference: "po_typed", reason: "Checked by hand", actor: "somebody", at: "2026-12-01T00:00:00.000Z" };
    const rows: Array<[string | null, Json]> = [
      ["closed_without_reference", { state: "failed", failure_code: "provider_error" }],
      ["closed_without_reference", { state: "canceled", failure_code: "balance_below_minimum" }],
      ["closed_without_reference", { state: "carried_forward", idempotency_key: "taken-back:1", carry_reason: "charges_changed" }],
      ["closed_on_a_statement", { state: "failed", payout_ref: "po_typed", resolution: word }],
      ["closed_on_a_statement", { state: "paid", payout_ref: "po_typed_2", resolution: { ...word, outcome: "paid", reference: "po_typed_2" } }],
      [null, { state: "carried_forward", carry_reason: "below_minimum" }],
      [null, { state: "failed", payout_ref: "po_failed" }],
      [null, { state: "paid", payout_ref: "po_paid" }],
      [null, { state: "requested", payout_ref: "po_requested" }],
    ];
    const made: Array<[string, string | null]> = [];
    for (const [i, [needs, over]] of rows.entries()) made.push([await o.insert({ recipient_party_id: o.buddy, period: `2025-0${i + 1}`, ...over }), needs]);
    await o.migrate();
    assert.deepEqual(await Promise.all(made.map(([id]) => o.w.one("SELECT proof_needed FROM public.rent_buddy_monthly_payouts WHERE id=$1", [id]))), made.map(([, needs]) => needs));
    assert.deepEqual(await o.w.all("SELECT record, finding FROM public.rab_payout_findings() WHERE finding<>'payout_outcome_unknown' ORDER BY record"),
      made.filter(([, needs]) => needs).map(([record, finding]) => ({ record, finding })).sort((a, b) => (a.record < b.record ? -1 : 1)));
    await o.w.db.query("DELETE FROM public.rent_buddy_monthly_payouts WHERE failure_code='no_answer_recorded'");
    assert.match(await refusedWith(o.w.db.query(ROLLBACK)), /may have been sent/, "what needs proof keeps the rollback out too");
    await o.w.db.query("ROLLBACK");
  });

  it("the owner can leave a payout unsettled by name: the other Buddies are paid, and that one stays blocked", async () => {
    const o = await older(), third = await o.party("third"), other = await o.party("other");
    const closed = await o.insert({ recipient_party_id: third, state: "failed" });
    await o.migrate();
    const open = [o.planned, o.held, o.owing, closed];
    const on = (names: unknown, by = "database owner", why = "Nobody can prove these") => refusedWith(o.w.db.query("SELECT public.rab_enable_payouts($1,$2,$3::uuid[])", [by, why, names]));
    assert.match(await on(open.slice(1)), /^RB409 Payouts stay off: nobody has settled 1 of the records/);
    for (const [what, names] of [["one that is not open", [...open, randomUUID()]], ["one named twice", [...open, closed]], ["nothing at all", [...open, null]], ["no list", null]] as const)
      assert.match(await on(names), /^RB409 Payouts stay off: a record to set aside is not one that is open/, what);
    assert.match(await on(open, "\n\n\n"), /^23514/);
    assert.match(await on(open, undefined, "\n \n \t \r\n"), /^23514/);
    assert.equal(await on(open), "allowed");
    assert.deepEqual(await o.w.all("SELECT enabled, changed_by, set_aside FROM public.rab_payout_switch"), [{ enabled: true, changed_by: "database owner", set_aside: open }]);
    assert.equal((await o.w.all("SELECT FROM public.rab_payout_findings()")).length, 4, "they are still listed");

    const mark = "UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded', updated_at=now() WHERE id=$1 RETURNING state";
    const next = await o.insert({ recipient_party_id: other, period: "2026-08" }), theirs = await o.insert({ recipient_party_id: third, period: "2026-08" });
    assert.equal(await o.asApi(mark, [next]), "P0001 journal_does_not_cover_payout", "nothing in the journal is owed to this Buddy");
    await o.w.db.query(`WITH a AS (SELECT (public.payment_account_ensure(jsonb_build_object('owner_kind','user','profile_id',(SELECT profile_id::text FROM public.payment_parties WHERE id=$1),'account_type','user_payable','currency','USD'))->>'account_id')::uuid AS payable,
        (public.payment_account_ensure(jsonb_build_object('owner_kind','processor','owner_label','stripe','account_type','processor_clearing','currency','USD'))->>'account_id')::uuid AS clearing)
      SELECT public.payment_post_transaction(jsonb_build_object('scope','fixture','idempotency_key','earned','kind','capture','currency','USD','original_currency','USD','original_amount_minor','500','cause_kind','adjustment','cause_id','fixture',
        'subject_kind','experience','subject_id','fixture','attribution_version','fixture','beneficiary_account_id',payable,'occurred_at','2026-12-01T00:00:00Z','entries',jsonb_build_array(
          jsonb_build_object('account_id',payable,'amount_minor','500','entry_reason','principal'),jsonb_build_object('account_id',clearing,'amount_minor','-500','entry_reason','principal')))) FROM a`, [other]);
    assert.deepEqual([await o.asApi(mark, [next]), await o.asApi(mark, [theirs])], ["planned", "P0001 earlier_payout_not_settled"], "a charge that a closed payout let go may be in the next one");
    for (const id of [o.planned, o.owing]) assert.equal(await o.asApi(mark, [id]), FENCE, "and none that is set aside is sent");
  });

  it("what an API server may write to a payout, whatever its version: a plan, and the provider's answer", async () => {
    const o = await older();
    await o.migrate();
    const set = (change: string, id: string) => o.asApi(`UPDATE public.rent_buddy_monthly_payouts SET ${change} WHERE id=$1 RETURNING state`, [id]);
    const PROVEN = "23514 a payout is paid only on the provider's own report of it";
    const paid = (ref: string) => `state='paid', failure_code=NULL, payout_ref='${ref}', last_snapshot=jsonb_build_object('payoutRef','po_1','state','paid')`;
    const refusals: Array<[string, string, string]> = [
      ["asked again, as a worker from before 4386 does", "failure_code='no_answer_recorded', updated_at=now()", FENCE],
      ["closed without an answer", "state='canceled', failure_code='balance_below_minimum'", CLOSED],
      ["taken back", "state='carried_forward', idempotency_key='taken-back:'||id, booking_payment_ids='{}', carry_reason='charges_changed'", CLOSED],
      ["held", "state='held', hold_reason='independent review', held_at=now()", CLOSED],
      ["failed for no reason", "state='failed'", CLOSED],
      ["failed, with a reference", "state='failed', failure_code='provider_error', payout_ref='po_1'", CLOSED],
      ["another amount", "state='requested', failure_code=NULL, payout_ref='po_1', amount_minor=1", CLOSED],
      ["another account", "state='requested', failure_code=NULL, payout_ref='po_1', recipient_ref='acct_other'", CLOSED],
      ["another key", "state='requested', failure_code=NULL, payout_ref='po_1', idempotency_key='another'", CLOSED],
      ["paid at once, whatever the report", paid("po_1"), CLOSED],
      ["said to be proven", "proof_needed='closed_without_reference'", "23514 only the provider's records prove a payout"],
      ["said to have had charges", "carried_payment_ids=ARRAY[id]", "23514 only the database says what a payout carried"],
    ];
    for (const [what, change, why] of refusals) assert.equal(await set(change, o.planned), why, what);
    assert.equal(await set("state='planned', release_reason='review finished'", o.held), CLOSED, "released");
    for (const [what, change, state] of [["the payout", "state='requested', failure_code=NULL, payout_ref='po_1'", "requested"], ["a refusal", "state='failed', failure_code='provider_error'", "failed"]] as const) assert.equal(await set(change, o.planned), state, what);
    assert.equal(await set("failure_code=NULL", o.planned), FENCE, "nothing was sent, says a server that did not write the mark");
    assert.equal(await set("state='requested', failure_code=NULL, payout_ref='po_1'", o.held), "requested", "a held one hears it too");

    const sent = await o.insert({ recipient_party_id: o.buddy, period: "2026-09", state: "requested", payout_ref: "po_1" });
    for (const change of ["state='paid'", "state='paid', last_snapshot='{\"payoutRef\":\"po_1\",\"state\":\"pending\"}'", paid("po_2")]) assert.equal(await set(change, sent), PROVEN, change);
    assert.equal(await set(paid("po_1"), sent), "paid");

    const insert = (over: Json) => { const r: Json = { state: "planned", payout_ref: null, failure_code: null, resolution: null, proof_needed: null, carried_payment_ids: [], refunds_counted: null, settled: null, ...over };
      return o.asApi(`INSERT INTO public.rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,idempotency_key,recipient_ref,state,payout_ref,failure_code,resolution,proof_needed,carried_payment_ids,refunds_counted,settled)
        VALUES(gen_random_uuid(),$1,'stripe','2026-04','USD',5,'new','acct_older',$2,$3,$4,$5,$6,$7,$8,$9) RETURNING state`, [o.buddy, r["state"], r["payout_ref"], r["failure_code"], r["resolution"], r["proof_needed"], r["carried_payment_ids"], r["refunds_counted"], r["settled"]]); };
    for (const over of [{ state: "paid", payout_ref: "po_1" }, { state: "requested", payout_ref: "po_1" }, { state: "failed" }, { payout_ref: "po_1" }, { failure_code: "no_answer_recorded" }, { carried_payment_ids: [randomUUID()] }, { resolution: { outcome: "paid" } }, { proof_needed: "closed_on_a_statement" }, { settled: { x: 1 } }, { refunds_counted: { x: 1 } }])
      assert.equal(await insert(over), "23514 a new payout is a plan and nothing else", JSON.stringify(over));
    for (const state of ["planned", "carried_forward"]) assert.equal(await insert({ state }), state);
    // Whoever takes a plan back, the charges it had are kept.
    const taken = await o.insert({ recipient_party_id: o.buddy, period: "2026-02" }), charges = [randomUUID(), randomUUID()];
    await o.w.db.query("UPDATE public.rent_buddy_monthly_payouts SET booking_payment_ids=$2 WHERE id=$1", [taken, charges]);
    assert.deepEqual(await o.asApi("UPDATE public.rent_buddy_monthly_payouts SET state='carried_forward', idempotency_key='taken-back:'||id, booking_payment_ids='{}' WHERE id=$1 RETURNING jsonb_build_array(booking_payment_ids, carried_payment_ids)", [taken]), [[], charges]);

    // What a server says was refunded when the payout left is left out. The database writes that itself, with a worker's mark.
    const unsent = await o.insert({ recipient_party_id: o.buddy, period: "2026-01" });
    assert.equal(await o.asApi(`UPDATE public.rent_buddy_monthly_payouts SET refunds_counted='{"x":{"refundedMinor":0,"feeReturnedMinor":0}}' WHERE id=$1 RETURNING coalesce(refunds_counted::text,'none')`, [unsent]), "none");
    assert.equal(await o.asApi(`UPDATE public.rent_buddy_monthly_payouts SET settled='{"x":1}' WHERE id=$1 RETURNING coalesce(settled::text,'none')`, [unsent]), "none");

    // The server on main sends, and only then closes what it was refused. It may have sent it before, and lost that answer.
    const fresh = await o.insert({ recipient_party_id: o.buddy, period: "2026-08" });
    const closesWith = (code: string) => `UPDATE public.rent_buddy_monthly_payouts SET state='failed', failure_code='${code}' WHERE id=$1 RETURNING proof_needed`, closes = closesWith("insufficient_balance");
    assert.deepEqual([await o.asApi(closes, [fresh]), await o.asApi(closes, [o.planned])], ["closed_without_reference", "closed_without_reference"], "nobody knows when the first request for these was sent");

    // Release's worker marks first. A refusal is the answer to that request for as long as the provider keeps the answer, when
    // it is one that the provider keeps. Every other one may be the answer to a second request, however fresh the mark is.
    const marked = await o.insert({ recipient_party_id: o.buddy, period: "2026-03" });
    await o.w.db.query("SET session_replication_role=replica; UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded', asked_at=now() WHERE id=" + lit(marked) + "; SET session_replication_role=origin");
    assert.equal(await o.asApi("UPDATE public.rent_buddy_monthly_payouts SET asked_at=now()+interval '1 day', updated_at=now(), state='held', hold_reason='x', held_at=now() WHERE id=$1", [marked]), CLOSED);
    assert.equal(await set("failure_code=NULL, recipient_ref='acct_other'", marked), CLOSED, "not sent after all, and to another account");
    for (const [code, proof] of [["insufficient_balance", null], ["recipient_not_eligible", null], ["payout_rejected", null], ["payout_rejected:provider_error", null],
      ["idempotency_conflict", "closed_without_reference"], ["invalid_request", "closed_without_reference"], ["provider_error", "closed_without_reference"]] as const) assert.equal(await o.asApi(closesWith(code), [marked]), proof, code);
    assert.equal(await set("failure_code=NULL", marked), "planned", "not sent after all");
    await o.w.db.query("UPDATE public.rent_buddy_monthly_payouts SET asked_at=now()-interval '23 hours' WHERE id=$1", [marked]);
    assert.equal(await o.asApi(closes, [marked]), "closed_without_reference", "a refusal a day later is one to a second request");
  });

  it("payouts are not turned on while PR 827's backfill is being written: what it marks is counted", async () => {
    const o = await older({ replay4082: true }), owner = await o.w.session(), on = await o.w.session();
    try {
      await o.w.db.query("DELETE FROM public.rent_buddy_monthly_payouts WHERE state IN ('planned','held')");
      await o.migrate();
      await o.insert({ recipient_party_id: o.buddy });
      await owner.query(PR_827.replace(/COMMIT;\s*$/, ""));
      let done = false;
      const enabling = refusedWith(on.query("SELECT public.rab_enable_payouts('database owner','Every record is settled')")).finally(() => { done = true; });
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(done, false, "it waits for the table");
      await owner.query("COMMIT");
      assert.match(await enabling, /^RB409 Payouts stay off: nobody has settled 1 of the records/);
    } finally { await owner.end(); await on.end(); }
  });

  it("a claim and the migration at the same time: the claim is marked when it was first, and refused when it was not", async () => {
    const o = await older({ replay4082: true }), api = await o.w.session(), owner = await o.w.session();
    try {
      await o.w.db.query(PR_827);
      const call = async (id: string) => { const at = (await o.at(id))["updated_at"]; return () => api.query("SELECT public.claim_rent_buddy_payout_dispatch($1,$2) AS r", [id, at]).then((r) => r.rows[0].r as string); };
      const first = await o.insert({ recipient_party_id: o.buddy, period: "2026-06" }), second = await o.insert({ recipient_party_id: o.buddy, period: "2026-05" });
      // The claim is open: the migration waits, gives up, and has changed nothing.
      const claimFirst = await call(first), claimSecond = await call(second);
      await api.query("BEGIN; SET LOCAL ROLE service_role");
      assert.equal(await claimFirst(), "first");
      assert.match(await refusedWith(owner.query(MIGRATION)), /^55P03/);
      await owner.query("ROLLBACK");
      assert.equal(await o.w.one("SELECT to_regclass('public.rab_payout_switch')"), null);
      await api.query("COMMIT");
      // The migration is open: the claim waits for it, and is then refused.
      await owner.query(MIGRATION.replace(/COMMIT;\s*$/, ""));
      await api.query("BEGIN; SET LOCAL ROLE service_role");
      const waiting = claimSecond();
      await new Promise((r) => setTimeout(r, 200));
      await owner.query("COMMIT");
      assert.equal(await waiting, "changed_concurrently", "it sees the payout as the migration left it");
      await api.query("ROLLBACK");
      assert.deepEqual([(await o.at(first))["failure_code"], (await o.at(second))["failure_code"]], ["no_answer_recorded", "no_answer_recorded"]);
    } finally { await api.end(); await owner.end(); }
  });

  it("the rollback refuses once it has been used, and unused it returns the schema exactly", async () => {
    const w = await world();
    // A restored table can have a NULL ACL while REVOKE materializes its
    // owner-only default. Compare the actual grants, including the owner.
    const shape = async () => (await w.one<string>(`SELECT string_agg(x, E'\\n' ORDER BY x) AS s FROM (
      SELECT 'f '||p.oid::regprocedure||' '||md5(pg_get_functiondef(p.oid))||' '||coalesce(p.proacl::text,'') AS x FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind='f'
      UNION ALL SELECT 't '||c.relname||' '||coalesce(c.relacl,acldefault('r',c.relowner))::text FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind='r'
      UNION ALL SELECT 'c '||attrelid::regclass||' '||attname||' '||format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.rent_buddy_monthly_payouts'::regclass AND attnum>0 AND NOT attisdropped
      UNION ALL SELECT 'g '||tgname||' '||pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal) q`)).split("\n");
    const back = async () => { const r = await refusedWith(w.db.query(ROLLBACK)); if (r !== "allowed") await w.db.query("ROLLBACK"); return r; };
    const guard = () => w.one<string>("SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_dispatch_guard()'::regprocedure");
    const journal = () => w.one<string>("SELECT prosrc FROM pg_proc WHERE oid='public.payment_post_transaction(jsonb)'::regprocedure");
    // The one line of 4386 that 4394 changes in it.
    const once = "v_key='rabpayout:'||rab_confirmed_payout.id::text||':paid'", again = "v_key ~ ('^rabpayout:'||rab_confirmed_payout.id::text||':paid(:[0-9]{1,3})?$')";
    const earlier = readFileSync(file("../../../../../db/rollback/2026-12-18-4386-rab-payout-balance-rollback.sql"), "utf8");
    const refuseEarlier = async (dependency: string) => {
      const before = await shape();
      const reason = await refusedWith(w.db.query(earlier));
      await w.db.query("ROLLBACK");
      assert.match(reason, new RegExp("roll back " + dependency + " first"));
      assert.deepEqual(await shape(), before);
    };
    await refuseEarlier("4394");
    // Finance's proposal changes 4394's guard. Where it is installed, 4394 cannot be taken off under it, and the attempt
    // changes nothing. The proposal goes first, and the rest is the same with it and without it.
    if (await hasProposal(w)) {
      const with_ = await shape();
      assert.match(await back(), /cannot drop function (public\.)?rab_payout_api_guard\(\) because other objects depend on it|cannot drop desired object\(s\) because other objects depend on them/);
      assert.deepEqual(await shape(), with_);
      await w.db.query(PROPOSAL_ROLLBACK);
    }
    const used = await shape(), posts = await journal();
    assert.deepEqual([posts.split(again).length, posts.split(once).length], [2, 1]);
    assert.equal(await back(), "allowed");
    await refuseEarlier("4393");
    const gone = await shape(), ours = /rab_payout_(switch|reconciliations|findings|api_guard)|rab_payouts_enabled|rab_(enable|disable)_payouts|rab_reconcile_payout|zz_rab_payout_clock_fence|rab_charge_released|^f (rab_dispatch_guard|payment_post_transaction)| proof_needed | asked_at | carried_payment_ids | refunds_counted | settled |^f rab_(payout_reported|refund_fees_owed)/;
    assert.deepEqual(gone.filter((l) => !/^f (rab_dispatch_guard|payment_post_transaction)/.test(l)), used.filter((l) => !ours.test(l)));
    assert.deepEqual([await guard(), await journal()], [GUARD_4386, posts.split(again).join(once)]);
    await w.db.query(MIGRATION);
    assert.deepEqual(await shape(), used);
    assert.match(await refusedWith(w.db.query(MIGRATION)), /rab_dispatch_guard is not the one 4386 made/, "it is applied once");
    await w.db.query("ROLLBACK");

    await w.db.query("SELECT public.rab_enable_payouts('database owner','Every record is settled')");
    assert.match(await back(), /payouts have been enabled/);
    assert.deepEqual(await shape(), used);
  });

  /** The planner takes 1000 rows for each nested function: compiling a read of 6 ms took up to 2 s a call on a server that has JIT. */
  it("no money function is compiled before it runs", async () => {
    const readers = (await (await world()).all<{ name: string; off: boolean }>(`SELECT p.proname AS name, coalesce('jit=off'=ANY(p.proconfig),false) AS off FROM pg_proc p
      WHERE p.pronamespace='public'::regnamespace AND p.prosrc ~ 'rab_(sent_payouts|write_offs|payout_position|payout_balance|charge_shortfalls|refund_attempts|refund_position|refund_owed|loss_findings|journal_payable|payment_books|refund_fees_owed)\\('`));
    assert.ok(readers.length > 15, `premise: ${readers.length}`);
    assert.deepEqual(readers.filter((r) => !r.off).map((r) => r.name), []);
  });
  it("4082 applied last grants its claim again, and the rollback takes it away", async () => {
    const w = await world(), may = () => w.one<boolean>("SELECT has_function_privilege('service_role','public.claim_rent_buddy_payout_dispatch(uuid,timestamptz)','EXECUTE')");
    await prepare4082Replay(w);
    await w.db.query(PR_827);
    assert.equal(await may(), true, "premise");
    if (await hasProposal(w)) await w.db.query(PROPOSAL_ROLLBACK);
    await w.db.query(ROLLBACK);
    assert.equal(await may(), false);
  });
});
