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
import { confirmBookingPayment, startBookingCheckout } from "../../services/payments/bookingPayments/checkout.ts";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.ts";
import { reconcilePayout, supabasePayoutFinance, type PayoutFinance } from "../../services/payments/bookingPayments/payoutReconciliation.ts";
import { executePlannedPayouts, planMonthlyPayouts } from "../../services/payments/bookingPayments/payouts.ts";
import { startRecipientOnboarding } from "../../services/payments/bookingPayments/recipients.ts";
import { supabaseBookingPaymentStore } from "../../services/payments/bookingPayments/supabaseStore.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import { guardPaymentProvider } from "../../services/payments/PaymentProvider.ts";
import { enforcePaymentPolicy } from "../../services/payments/providerRegistry.ts";
import { STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV, createStripeConnectProvider, type StripeTransport } from "../../services/payments/StripeConnectProvider.ts";
import { createFakeTaxProvider } from "../../services/payments/TaxProvider.ts";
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
      await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [id]);
      return id;
    };
    sim = createStripeSimulator({ env: ENV, nowMs: () => Date.now() }); // one for the suite: its references are unique, as Stripe's are
    fin = await person("fin_one");
    fin2 = await person("fin_two");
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

  /** A Buddy with a verified account and one paid booking, completed two months ago. */
  async function earned(name: string) {
    const user = randomUUID(), tag = `${name}_${user.slice(0, 8)}`;
    await w.db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [user, `${tag}@local.test`]);
    await w.db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,$2,$3,'user')", [user, tag, name]);
    const buddy = await w.one<string>("INSERT INTO public.rent_buddy_profiles(user_id,city,status,buddy_level) VALUES($1,'Lisbon','active','standard') RETURNING id", [user]);
    const booking = await w.one<string>(`INSERT INTO public.rent_buddy_bookings(buddy_id,traveler_id,trip_id,city,country_code,category,booking_date,start_time,duration_h,total_usd,deposit_usd,status,payment_mode)
      VALUES($1,$2,$3,'Lisbon','US','synthetic-service',(now()+interval '2 days')::date,'10:00',2,40,40,'confirmed','full_in_app') RETURNING id`, [buddy, w.id.ana, w.trip]);
    const onboarded = await startRecipientOnboarding(deps, { userId: user, country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
    assert.equal(onboarded.httpStatus, 200, JSON.stringify(onboarded));
    const recipient = String(onboarded.body["recipientRef"]);
    sim.control.verifyAccount(recipient);
    await deliver();
    const as = { bookingId: booking, actorUserId: w.id.ana };
    assert.equal((await startBookingCheckout(deps, { ...as, expectedTotalMinor: 4400 })).httpStatus, 201);
    await confirmBookingPayment(deps, { ...as, paymentMethodRef: "pm_card_visa", returnUrl: null, requestKey: "pay" } as never);
    await deliver();
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='completed', completed_at=date_trunc('month',now())-interval '40 days', dispute_window_expires_at=date_trunc('month',now())-interval '39 days' WHERE id=$1", [booking]);
    const payment = await w.one<string>("SELECT id FROM public.rent_buddy_booking_payments WHERE booking_id=$1 AND state='succeeded'", [booking]);
    return { user, recipient, booking, payment };
  }
  type Earned = Awaited<ReturnType<typeof earned>>;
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
    assert.match(await refusedWith(enable()), /^RB409 Buddy disputes are not settled: disputed_unexplained=1/);
    await w.db.query("SET session_replication_role=replica; UPDATE public.rent_buddy_booking_payments SET state='succeeded' WHERE id=" + lit(b.payment) + "; SET session_replication_role=origin");
    // So does a payout that may have been sent.
    await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded' WHERE id=$1", [payout]);
    assert.match(await refusedWith(enable()), /^RB409 Payouts stay off: 1 may have been sent/);
    assert.deepEqual((await w.all<Json>("SELECT payout_id, state, finding FROM public.rab_payout_findings()")), [{ payout_id: payout, state: "planned", finding: "payout_outcome_unknown" }]);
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
    assert.match(await refusedWith(enable()), /^RB409 Payouts stay off: 1 may have been sent/, "the mark that was let through is named");
    await w.db.query("UPDATE public.rent_buddy_monthly_payouts SET failure_code=NULL WHERE id=$1", [payout]);
    await enable();
  });

  // ── what Stripe says decides ───────────────────────────────────────────────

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

  it("found at Stripe after it was closed as not sent: the event is refused and kept, and so is the command", async () => {
    const b = await unsent("found_later");
    await aged(b.payout, 25);
    assert.equal((await settle(b.payout)).body["outcome"], "not_sent");
    sim.control.deliveries();
    const ref = sim.control.payoutByHand(b.recipient, NET, label(b.payout));
    const [event] = sim.control.deliveries();
    const heard = await hear(event!);
    assert.ok(heard.httpStatus >= 500, "it is not acknowledged, so Stripe keeps reporting it");
    assert.equal(await w.one("SELECT count(*)::int FROM public.payment_webhook_events WHERE provider_event_id=$1 AND processed_at IS NULL", [JSON.parse(event!.rawBody).id]), 1, "and it stays visible");
    assert.deepEqual([await refusal(b.payout), await said(b.payout), (await books(b)).moves], [[409, "found_after_it_was_closed"], ["canceled", null, "not_sent"], []]);
    const compared = await bodyOf(b.recipient);
    assert.deepEqual(compared["findings"].map((f: Json) => [f["finding"], f["payoutRef"], f["payoutId"], f["recordedState"]]), [["reference_not_recorded", ref, b.payout, "canceled"]]);
  });
  const bodyOf = async (recipient: string) => (await import("../../services/payments/bookingPayments/payoutReconciliation.ts")).comparePayouts(deps, finance, { recipientRef: recipient, operatorUserId: fin }).then((r) => r.body as Json);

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
      ["a list that starts after the payout was planned", { since: new Date().toISOString() }, {}, "evidence_does_not_match"],
      ["one payout listed twice", { matches: [ours], unlabelled: [ours] }, {}, "evidence_does_not_match"],
      ["an unknown state", { matches: [{ ...ours, state: "done" }] }, {}, "evidence_does_not_match"],
      ["another amount", { matches: [{ ...ours, amountMinor: NET - 1 }] }, { amount: { amountMinor: NET - 1, currency: "USD" } }, "amount_differs"],
      ["another currency", { matches: [{ ...ours, currency: "EUR" }] }, { amount: { amountMinor: NET, currency: "EUR" } }, "amount_differs"],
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
    assert.equal((await ask(good, snap, { operator: w.id.admin }))["refused"], "not_a_finance_operator");
    assert.equal((await ask(good, snap, { reason: "  no " }))["refused"], "invalid_request");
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
    assert.equal(await w.one("SELECT count(*)::int FROM public.rab_payout_findings() WHERE payout_id=ANY($1::uuid[]) AND state='held'", [[made.payout, never.payout]]), 2);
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

    it("only an administrator who is a Finance operator: anyone else is refused before Stripe is read", async () => {
      const b = await unheard("who");
      sim.control.payPayout(b.ref);
      await aged(b.payout, 24);
      const count = sim.requests.length, path = `payouts/${b.payout}/reconcile`, compare = `payout-accounts/${b.recipient}/compare`;
      for (const [p, body] of [[path, { reason: WHY, operatorUserId: fin }], [compare, undefined]] as const) {
        assert.equal((await call(null, p, body)).status, 401, p);
        assert.equal((await call(w.id.ana, p, body)).status, 403, p);
        const admin = await call(w.id.admin, p, body);
        assert.deepEqual([admin.status, admin.body["error"]], [403, "not_a_finance_operator"], "an operator named in the body is nobody");
        await w.db.query("UPDATE public.rab_finance_operators SET revoked_at=now() WHERE user_id=$1", [fin2]);
        assert.equal((await call(fin2, p, body)).status, 403);
        await w.db.query("UPDATE public.rab_finance_operators SET revoked_at=null WHERE user_id=$1", [fin2]);
      }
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
});

describe("PR 827's payout path is shut, whichever of the two is applied first", { skip: !HAVE_DB }, () => {
  const worlds: World[] = [];
  const world = async () => { const w = await paidChangeWorld({ payoutsOff: true }); worlds.push(w); return w; };
  afterEach(async () => { for (const w of worlds.splice(0)) await w.close(); });
  /** One database with the release schema as it was before 4394, and what may have been on it. */
  async function older() {
    const w = await world();
    await w.db.query(ROLLBACK);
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
    return { w, buddy, debtor, planned, held, owing, insert, at, asApi, claim };
  }
  type Older = Awaited<ReturnType<typeof older>>;
  const FENCE = "23514 payout dispatch belongs to the release worker";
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
    assert.deepEqual((await o.w.all<Json>("SELECT payout_id FROM public.rab_payout_findings()")).map((r) => r["payout_id"]).sort(), open);
    assert.match(await refusedWith(o.w.db.query("SELECT public.rab_enable_payouts('database owner','Too soon')")), new RegExp(`^RB409 Payouts stay off: ${open.length} may`));
    assert.match(await refusedWith(o.w.db.query(ROLLBACK)), /may have been sent/);
    await o.w.db.query("ROLLBACK");
  }

  it("4082 first: what it claimed is marked, also for a Buddy who owes, and its server can send nothing more", async () => {
    const o = await older();
    await o.w.db.query(PR_827);
    const sent = await o.insert({ recipient_party_id: o.buddy, period: "2026-06" });
    await o.w.db.query("SELECT public.claim_rent_buddy_payout_dispatch($1,$2)", [sent, (await o.at(sent))["updated_at"]]);
    assert.deepEqual([(await o.at(sent))["clock"] !== null, (await o.at(sent))["failure_code"]], [true, null], "premise: release cannot see that PR 827 sent it");
    await o.w.db.query(MIGRATION);
    assert.match(String(await o.claim(sent)), /^42501 permission denied for function/, "the API may not call the claim");
    await shut(o, sent);
  });

  it("4082 last: it still applies, its own backfill is marked, and its claim is refused although it grants it", async () => {
    const o = await older();
    await o.w.db.query(MIGRATION);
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
    await o.w.db.query(MIGRATION);
    for (const id of [o.planned, o.held, o.owing]) assert.deepEqual([(await o.at(id))["failure_code"], (await o.at(id))["clock"], recent(await o.at(id))], ["no_answer_recorded", null, true]);
    const fresh = await o.insert({ recipient_party_id: o.buddy, period: "2026-08" });
    assert.equal(await o.asApi("UPDATE public.rent_buddy_monthly_payouts SET amount_minor=450 WHERE id=$1 RETURNING amount_minor::int", [fresh]), 450);
    assert.equal(await o.asApi("UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded' WHERE id=$1", [fresh]), "P0001 payouts_not_enabled");
    // The fence answers for the caller, so it must not run as anybody else, and it must run last.
    assert.deepEqual(await o.w.all("SELECT p.prosecdef AS definer, (SELECT max(tgname COLLATE \"C\") FROM pg_trigger WHERE tgrelid='public.rent_buddy_monthly_payouts'::regclass AND NOT tgisinternal) AS last FROM pg_proc p WHERE p.oid='public.zz_rab_payout_clock_fence()'::regprocedure"),
      [{ definer: false, last: "zz_rab_payout_clock_fence" }]);
  });

  it("a claim and the migration at the same time: the claim is marked when it was first, and refused when it was not", async () => {
    const o = await older(), api = await o.w.session(), owner = await o.w.session();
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
    const shape = async () => (await w.one<string>(`SELECT string_agg(x, E'\\n' ORDER BY x) AS s FROM (
      SELECT 'f '||p.oid::regprocedure||' '||md5(pg_get_functiondef(p.oid))||' '||coalesce(p.proacl::text,'') AS x FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind='f'
      UNION ALL SELECT 't '||c.relname||' '||coalesce(c.relacl::text,'') FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind='r'
      UNION ALL SELECT 'g '||tgname||' '||pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal) q`)).split("\n");
    const back = async () => { const r = await refusedWith(w.db.query(ROLLBACK)); if (r !== "allowed") await w.db.query("ROLLBACK"); return r; };
    const guard = () => w.one<string>("SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_dispatch_guard()'::regprocedure");
    const used = await shape();
    assert.equal(await back(), "allowed");
    const gone = await shape(), ours = /rab_payout_(switch|reconciliations|findings)|rab_payouts_enabled|rab_(enable|disable)_payouts|rab_reconcile_payout|zz_rab_payout_clock_fence|^f rab_dispatch_guard/;
    assert.deepEqual(gone.filter((l) => !/^f rab_dispatch_guard/.test(l)), used.filter((l) => !ours.test(l)));
    assert.equal(await guard(), GUARD_4386);
    await w.db.query(MIGRATION);
    assert.deepEqual(await shape(), used);
    assert.match(await refusedWith(w.db.query(MIGRATION)), /rab_dispatch_guard is not the one 4386 made/, "it is applied once");
    await w.db.query("ROLLBACK");

    await w.db.query("SELECT public.rab_enable_payouts('database owner','Every record is settled')");
    assert.match(await back(), /payouts have been enabled/);
    assert.deepEqual(await shape(), used);
  });
});
