/**
 * rabRefundReconciliation.db.test.ts: Finance settles a Buddy refund nobody heard the end of (migration 4392,
 * services/payments/bookingPayments/refundReconciliation.ts, src/scripts/reconcile-refund).
 *
 *   Ana pays a Buddy USD 44.00 = 40.00 service + 4.00 tax. Commission is 4.00, so 36.00 is the Buddy's to be paid out.
 *   Support decides to give 11.00 back, and the answer to that never arrives.
 *
 * The real Stripe adapter, production store and routes, on the migrated schema in a database of this suite's own. Stripe
 * is the local simulator (helpers/stripeSimulator.ts), which is not Stripe: what Stripe itself answers is checked by
 * src/test/smoke-stripe-refunds.ts with a test key. Every case asserts the refund, the journal, the audit record
 * and how many refunds Stripe was asked to make, read back from the database and the simulator, never from an answer.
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
import { planMonthlyPayouts } from "../../services/payments/bookingPayments/payouts.ts";
import { startRecipientOnboarding } from "../../services/payments/bookingPayments/recipients.ts";
import { reconcileRefund, supabaseRefundFinance, type RefundFinance } from "../../services/payments/bookingPayments/refundReconciliation.ts";
import { requestBookingRefund } from "../../services/payments/bookingPayments/refunds.ts";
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
const ROLLBACK = fileURLToPath(new URL("../../../../../db/rollback/2026-12-18-4392-rab-refund-reconciliation-rollback.sql", import.meta.url));
const LATER = ["../../../../../db/rollback/2026-12-18-4393-rab-loss-share-rollback.sql", "../../migrations/4393_rab_loss_share.sql"].map((f) => readFileSync(new URL(f, import.meta.url), "utf8"));
// Finance's proposal about second payments, where it is installed (rabFinanceRollbackProposals.db.test.ts proves its rollback).
const PROPOSAL_ROLLBACK = readFileSync(new URL("./fixtures/rabDuplicateDecisionsRollbackProposal.sql", import.meta.url), "utf8");
const DRAFT_STANDS_ON_IT = { code: "2BP01" };
// Built on this one, so it goes back first. Its own rollback is proved in rabSinglePayoutPath.db.test.ts.
const PAYOUT_ROLLBACK = fileURLToPath(new URL("../../../../../db/rollback/2026-12-18-4394-rab-single-payout-path-rollback.sql", import.meta.url));
const MIGRATION = fileURLToPath(new URL("../../migrations/4392_rab_refund_reconciliation.sql", import.meta.url));
const BEFORE = fileURLToPath(new URL("../../migrations/4219_rab_finance_case_evidence.sql", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../../scripts/reconcile-refund", import.meta.url));
const WHY = "Stripe dashboard checked, case 4392";

describe("Finance settles an unconfirmed Buddy refund", { skip: !HAVE_DB }, () => {
  let w: World, pool: pg.Pool, sim: StripeSimulator, deps: PaymentSliceDeps, finance: RefundFinance, bridge: ReturnType<typeof makeBridge>;
  let asked0 = 0, transport: StripeTransport, fin: string, fin2: string, server: import("node:http").Server | undefined;
  const signedIn: Record<string, string> = {};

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
    bridge = makeBridge(engine, { url: "https://refund-reconciliation.invalid", tokens: () => signedIn });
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
  after(async () => {
    // Finish HTTP requests before releasing the service client or its database.
    const listening = server;
    try {
      if (listening) await new Promise<void>((resolve, reject) =>
        listening.close(error => error ? reject(error) : resolve()));
    } finally {
      _setTestServiceClient(null as never);
      try { await pool?.end(); } finally { await w?.close(); }
    }
  });

  beforeEach(() => {
    transport = sim.transport;
    asked0 = refundPosts();
    const tax = createFakeTaxProvider(), ledger = paymentLedgerAdapter(bridge.client);
    deps = {
      provider: enforcePaymentPolicy(guardPaymentProvider(createStripeConnectProvider({ env: ENV, transport: (r) => transport(r) }), () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax }),
      tax, store: supabaseBookingPaymentStore(bridge.client), ledger, paymentsOperational: () => ({ operational: true, reason: "ok" }),
      bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified", newId: randomUUID, now: () => new Date(),
    } as unknown as PaymentSliceDeps;
    finance = supabaseRefundFinance(bridge.client);
  });
  afterEach(() => {
    assert.deepEqual(sim.violations, [], "every Stripe request was well formed");
    assert.deepEqual(bridge.unmodelled.splice(0), []);
  });

  const deliver = async () => { const out: number[] = []; for (const d of sim.control.deliveries()) out.push((await processPaymentWebhook(deps, d)).httpStatus); return out; };
  const refundPosts = () => sim.requests.filter((r) => r.method === "POST" && r.path === "/v1/refunds").length;
  /** Refunds Stripe was asked to make in this case. */
  const sentRefunds = () => refundPosts() - asked0;

  /** A Buddy with a verified account and one confirmed booking, not paid yet. */
  async function booked(name: string) {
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
    return { booking, user, recipient };
  }
  /** The same with the booking paid, completed and past its dispute window. */
  async function paid(name: string) {
    const { booking, user, recipient } = await booked(name);
    const as = { bookingId: booking, actorUserId: w.id.ana };
    const checkout = await startBookingCheckout(deps, { ...as, expectedTotalMinor: 4400 });
    assert.equal(checkout.httpStatus, 201, JSON.stringify(checkout));
    await confirmBookingPayment(deps, { ...as, paymentMethodRef: "pm_card_visa", returnUrl: null, requestKey: "pay" } as never);
    await deliver();
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='completed', completed_at=now(), dispute_window_expires_at=now() WHERE id=$1", [booking]);
    const [p] = await w.all<{ id: string; intent_ref: string; state: string }>("SELECT id, intent_ref, state FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [booking]);
    assert.equal(p!.state, "succeeded");
    return { booking, user, recipient, payment: p!.id, intent: p!.intent_ref };
  }
  type Paid = Awaited<ReturnType<typeof paid>>;
  const back = (b: Paid, amountMinor = 1100, requestKey = "refund") =>
    requestBookingRefund(deps, { bookingId: b.booking, actorUserId: w.id.admin, actorIsAdmin: true, trigger: "support_decision", amountMinor, requestKey });
  /** Support's refund was made at Stripe, and its answer never came. */
  async function unheard(name: string, amountMinor = 1100) {
    const b = await paid(name);
    sim.control.loseReplyTo("/v1/refunds");
    assert.equal((await back(b, amountMinor)).body["unresolved"], "refund_outcome_unknown");
    return { ...b, refund: (await refunds(b))[0]!.id as string };
  }
  /** Support's refund never reached Stripe, and nobody here can tell. */
  async function unsent(name: string, amountMinor = 1100) {
    const b = await paid(name);
    transport = async (r) => { if (r.method === "POST" && r.path === "/v1/refunds") throw new Error("socket hang up (stub)"); return sim.transport(r); };
    assert.equal((await back(b, amountMinor)).body["unresolved"], "refund_outcome_unknown");
    transport = sim.transport;
    return { ...b, refund: (await refunds(b))[0]!.id as string };
  }
  const aged = (refund: string, hours: number) =>
    w.db.query("UPDATE public.rent_buddy_payment_refunds SET created_at=now()-make_interval(hours=>$2), first_sent_at=now()-make_interval(hours=>$2), updated_at=now()-make_interval(hours=>$2) WHERE id=$1", [refund, hours]);
  const refunds = (b: Pick<Paid, "payment">) => w.all<Json>("SELECT id, state, refund_ref, amount_minor::int AS amount, idempotency_key FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1 ORDER BY created_at, id", [b.payment]);
  const counters = async (b: Paid) => (await w.all<Json>("SELECT state, amount_refunded_minor::int AS refunded, platform_fee_refunded_minor::int AS fee_back FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]))[0]!;
  const decisions = (refund: string) => w.all<Json>("SELECT id, outcome, refund_ref, operator_id, reason, evidence, previous, recorded_at FROM public.rab_refund_reconciliations WHERE refund_id=$1 ORDER BY recorded_at", [refund]);
  /** The journal of one booking: every transaction's kind, and the net per account. Zero-sum is asserted on the way. */
  async function books(b: Paid) {
    const rows = await w.all<Json>(`SELECT t.id, t.kind, a.account_type AS account, e.amount_minor::int AS minor FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id
      JOIN public.payment_accounts a ON a.id=e.account_id WHERE t.scope='rab_payments' AND t.cause_id=$1 ORDER BY t.created_at, t.id`, [b.booking]);
    const net: Json = {}, kinds = new Map<string, string>();
    for (const r of rows) { net[r["account"]] = (net[r["account"]] ?? 0) + r["minor"]; kinds.set(r["id"], r["kind"]); }
    assert.equal(rows.reduce((n, r) => n + r["minor"], 0), 0, "the books balance");
    return { kinds: [...kinds.values()].sort(), net };
  }
  const settle = (refund: string, over: Json = {}) => reconcileRefund(deps, finance, { refundId: refund, operatorUserId: fin, reason: WHY, ...over });
  const payoutOf = async (b: Paid) => {
    const month = new Date();
    const plan = await planMonthlyPayouts({ ...deps, now: () => new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 15)) }, { minimumByCurrency: { USD: 100 } }, month.toISOString().slice(0, 7));
    const held = (plan.body["ineligible"] as Json[]).find((x) => x["paymentId"] === b.payment);
    return held ? held["reason"] : (await w.all<Json>("SELECT amount_minor::int AS amount FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1", [b.recipient]))[0]?.["amount"] ?? null;
  };
  const AFTER_1100 = { kinds: ["capture", "refund"], net: { processor_clearing: -3300, user_payable: 2700, platform_revenue: 300, tax_withheld: 300 } };

  // ── what Stripe says decides ───────────────────────────────────────────────

  it("made: Stripe has the refund. It is recorded with its evidence, booked once, and the payout is free again", async () => {
    const b = await unheard("made");
    const late = sim.control.deliveries();
    assert.equal(await payoutOf(b), "refund_pending", "premise: the charge is held");
    const before = (await refunds(b))[0]!;
    const asked = sentRefunds();
    const answer = await settle(b.refund);
    const [row] = await refunds(b), [made, ...more] = await decisions(b.refund);
    assert.deepEqual([answer.httpStatus, answer.body["outcome"], answer.body["state"], answer.body["replayed"], answer.body["reconciliationId"]], [200, "made", "succeeded", false, made!["id"]]);
    assert.deepEqual([row!["state"], row!["amount"], row!["refund_ref"]], ["succeeded", 1100, made!["refund_ref"]]);
    assert.deepEqual([more, made!["operator_id"], made!["reason"], made!["previous"]["state"], made!["previous"]["refundRef"]], [[], fin, WHY, before["state"], null]);
    const { evidence } = made!;
    assert.deepEqual([evidence.provider, evidence.account, evidence.intentRef, evidence.currency, evidence.livemode, evidence.capturedMinor, evidence.refundedMinor, evidence.complete, evidence.refunds],
      ["stripe", b.recipient, b.intent, "USD", false, 4400, 1100, true, [{ ref: row!["refund_ref"], state: "succeeded", amountMinor: 1100, currency: "USD", requestKey: before["idempotency_key"], createdAt: evidence.refunds[0].createdAt }]]);
    assert.ok(Math.abs(Date.parse(evidence.refunds[0].createdAt) - Date.parse(made!["recorded_at"])) < 600_000, "and when Stripe made it");
    assert.ok(evidence.requestIds.length >= 3 && evidence.requestIds.every((x: string) => x.startsWith("req_")), "Stripe's own request ids are kept");
    assert.ok(Math.abs(Date.parse(made!["recorded_at"]) - Date.now()) < 60_000);
    assert.deepEqual([await counters(b), await books(b), sentRefunds()], [{ state: "partially_refunded", refunded: 1100, fee_back: 200 }, AFTER_1100, asked]);
    // Delayed webhooks: the same refund, reported by Stripe afterwards, twice.
    for (const d of [...late, ...late]) assert.equal((await processPaymentWebhook(deps, d)).httpStatus, 200);
    assert.deepEqual([await books(b), (await refunds(b)).length, (await decisions(b.refund)).length], [AFTER_1100, 1, 1], "a late report adds nothing");
    assert.equal(await payoutOf(b), 2700);
  });

  it("the provider's event first: the command finds it settled, and adds neither money nor history", async () => {
    const b = await unheard("event_first");
    await deliver();
    const row = await refunds(b), journal = await books(b);
    const answer = await settle(b.refund);
    assert.deepEqual([answer.httpStatus, answer.body["outcome"], answer.body["replayed"], answer.body["reconciliationId"]], [200, "made", true, null]);
    assert.deepEqual([await refunds(b), await books(b), await decisions(b.refund), journal], [row, journal, [], AFTER_1100]);
  });

  it("pending: Stripe has not finished it. It stays blocked until a later reading, or event, is final", async () => {
    const b = await paid("pending");
    sim.control.nextRefundIs("pending");
    sim.control.loseReplyTo("/v1/refunds");
    await back(b);
    const [{ id: refund }] = await refunds(b) as [Json];
    const first = await settle(refund);
    assert.deepEqual([first.httpStatus, first.body["outcome"], first.body["state"]], [200, "pending", "pending"]);
    assert.equal(await payoutOf(b), "refund_pending");
    assert.deepEqual([(await settle(refund)).body["replayed"], (await decisions(refund)).length], [true, 1], "read again, nothing is new");
    sim.control.settleRefund((await refunds(b))[0]!["refund_ref"], "succeeded");
    const second = await settle(refund, { operatorUserId: fin2 });
    assert.deepEqual([second.body["outcome"], (await decisions(refund)).map((d) => [d["outcome"], d["operator_id"]])], ["made", [["pending", fin], ["made", fin2]]]);
    await deliver();
    assert.deepEqual([await books(b), (await refunds(b))[0]!["state"], await payoutOf(b)], [AFTER_1100, "succeeded", 2700]);
  });

  for (const lowersCharge of [true, false]) it(`rejected: the refund failed at Stripe${lowersCharge ? "" : ", which still counts it on the charge"}. It is closed as failed and never as made`, async () => {
    const b = await paid(`rejected_${lowersCharge}`);
    sim.control.nextRefundIs("pending");
    sim.control.loseReplyTo("/v1/refunds");
    await back(b);
    const [{ id: refund }] = await refunds(b) as [Json];
    const ref = await sim.transport({ method: "GET", path: "/v1/refunds", query: [["payment_intent", b.intent]], form: [], headers: { Authorization: "Bearer sk_test_x", "Stripe-Account": b.recipient } });
    sim.control.settleRefund((ref.body as Json)["data"][0]["id"], "failed", { lowersCharge });
    const answer = await settle(refund);
    assert.deepEqual([answer.body["outcome"], answer.body["state"], (await refunds(b))[0]!["state"], (await decisions(refund)).map((d) => d["outcome"])], ["failed", "failed", "failed", ["failed"]]);
    // The books follow Stripe's own counters: here it gave the fee back with the refund, and has not taken it again. The sale
    // stands in full, so all its tax is owed and what Portava gave away is its own (4393).
    assert.deepEqual([(await counters(b))["refunded"], (await books(b)).net], lowersCharge
      ? [0, { processor_clearing: -4400, user_payable: 3800, platform_revenue: 200, tax_withheld: 400 }] : [1100, AFTER_1100.net]);
    // Support may decide again. That is a new refund, under a key of its own.
    const again = await back(b);
    assert.deepEqual([again.httpStatus, (await refunds(b)).map((r) => r["state"])], [202, ["failed", "succeeded"]]);
  });

  it("not made: refused while it could still be sent, then closed once it cannot, and the next request is one refund", async () => {
    const b = await unsent("not_made");
    const early = await settle(b.refund);
    assert.deepEqual([early.httpStatus, early.body["error"], early.body["why"]], [409, "not_conclusive", "window_open"]);
    await aged(b.refund, 23);
    assert.equal((await settle(b.refund)).body["why"], "window_open", "no worker sends it any more, and one already sent may still arrive");
    await aged(b.refund, 25);
    await w.db.query("UPDATE public.rent_buddy_payment_refunds SET updated_at=now() WHERE id=$1", [b.refund]);
    assert.equal((await settle(b.refund)).body["why"], "in_flight");
    assert.deepEqual([await decisions(b.refund), (await refunds(b))[0]!["state"], await payoutOf(b)], [[], "pending", "refund_pending"], "nothing changed, still blocked");
    await aged(b.refund, 25);
    const answer = await settle(b.refund);
    assert.deepEqual([answer.httpStatus, answer.body["outcome"], answer.body["state"], answer.body["refundRef"]], [200, "not_made", "failed", null]);
    assert.deepEqual([(await decisions(b.refund)).map((d) => [d["outcome"], d["refund_ref"], d["evidence"]["refunds"]]), await counters(b), sentRefunds()],
      [[["not_made", null, []]], { state: "succeeded", refunded: 0, fee_back: 0 }, 0]);
    assert.equal((await settle(b.refund)).body["replayed"], true);
    assert.equal((await back(b)).httpStatus, 202);
    await deliver();
    const all = await refunds(b);
    assert.deepEqual([all.map((r) => r["state"]), new Set(all.map((r) => r["idempotency_key"])).size, sentRefunds(), await books(b)], [["failed", "succeeded"], 2, 1, AFTER_1100]);
  });

  it("a full refund has no amount here: it is settled only for everything the other refunds left", async () => {
    const b = await paid("full");
    assert.equal((await back(b, 400, "first")).httpStatus, 202);
    await deliver();
    sim.control.loseReplyTo("/v1/refunds");
    await requestBookingRefund(deps, { bookingId: b.booking, actorUserId: w.id.admin, actorIsAdmin: true, trigger: "safety_issue_upheld" });
    const open = (await refunds(b)).find((r) => r["state"] === "pending")!;
    assert.equal(open["amount"], null, "premise: asked for as everything left");
    const answer = await settle(open["id"]);
    assert.deepEqual([answer.body["outcome"], (await refunds(b)).map((r) => [r["state"], r["amount"]]), (await counters(b))["state"]], ["made", [["succeeded", 400], ["succeeded", 4000]], "refunded"]);
    assert.deepEqual((await books(b)).net, { processor_clearing: 0, user_payable: 0, platform_revenue: 0, tax_withheld: 0 });
  });

  it("a refund made by hand at Stripe: it blocks, until the operator names it and it is this amount", async () => {
    const b = await unsent("by_hand");
    await aged(b.refund, 48);
    const other = sim.control.refundByHand(b.intent, 500);
    assert.equal((await settle(b.refund, { reference: other })).body["error"], "amount_differs");
    const same = sim.control.refundByHand(b.intent, 1100);
    assert.equal((await settle(b.refund)).body["why"], "unexplained_refund", "never taken for ours unasked");
    assert.equal((await settle(b.refund, { reference: "re_unknown" })).body["error"], "reference_does_not_match");
    assert.deepEqual([await decisions(b.refund), (await refunds(b))[0]!["state"]], [[], "pending"]);
    const answer = await settle(b.refund, { reference: same });
    assert.deepEqual([answer.body["outcome"], (await refunds(b))[0]!["refund_ref"], (await decisions(b.refund))[0]!["evidence"]["namedRef"]], ["made", same, same]);
    await deliver();
    assert.deepEqual([(await counters(b))["refunded"], sentRefunds()], [1600, 0]);
  });

  it("another charge's refund, or another request's on this charge, is never taken", async () => {
    const theirs = await unheard("theirs"), mine = await unsent("mine");
    await settle(theirs.refund);
    const ref = (await refunds(theirs))[0]!["refund_ref"];
    await aged(mine.refund, 48);
    assert.equal((await settle(mine.refund, { reference: ref })).body["error"], "reference_does_not_match", "it is not on this charge");
    // A second request on one charge, made and recorded, while the first was never sent.
    const b = await unsent("two_requests");
    await aged(b.refund, 48);
    await w.db.query("UPDATE public.rent_buddy_payment_refunds SET state='refused' WHERE id=$1", [b.refund]);
    assert.equal((await back(b, 1100, "second")).httpStatus, 202);
    await w.db.query("UPDATE public.rent_buddy_payment_refunds SET state='pending', updated_at=now()-interval '2 days' WHERE id=$1", [b.refund]);
    const second = (await refunds(b)).find((r) => r["refund_ref"])!;
    assert.equal((await settle(b.refund, { reference: second["refund_ref"] })).body["error"], "belongs_to_another_refund");
    const answer = await settle(b.refund);
    assert.deepEqual([answer.body["outcome"], (await refunds(b)).map((r) => r["state"]).sort()], ["not_made", ["failed", "succeeded"]]);
  });

  // ── what does not match is refused ─────────────────────────────────────────

  it("payment, account, amount, currency, mode, list, age: one wrong part of the evidence and nothing is written", async () => {
    const b = await unheard("evidence");
    const held = await finance.load(b.refund);
    assert.ok(held.ok && held.value);
    const { refund, payment } = held.value;
    const found = await deps.provider.findRefund!({ intent: { intentRef: payment.intentRef!, chargeModel: payment.chargeModel, recipientRef: payment.recipientRef }, requestKey: refund.idempotencyKey, refundRef: null });
    assert.ok(found.status === "ok" && found.value.refund);
    const s = found.value, ours = { ref: found.value.refund!.refundRef, state: "succeeded", amountMinor: 1100, currency: "USD", requestKey: refund.idempotencyKey, createdAt: new Date().toISOString() };
    const good: Json = { provider: "stripe", account: s.intent.recipientRef, intentRef: s.intent.intentRef, currency: "USD", livemode: false, capturedMinor: 4400, refundedMinor: 1100,
      refunds: [ours], complete: true, requestIds: s.requestIds, checkedAt: new Date().toISOString(), namedRef: null };
    const snap: Json = JSON.parse(JSON.stringify(s.refund));
    const ask = async (evidence: Json, snapshot: Json | null, over: Json = {}) =>
      (await w.all<{ r: Json }>("SELECT public.rab_reconcile_refund($1,$2,$3,$4,$5,$6) AS r", [over["operator"] ?? fin, b.refund, over["reason"] ?? WHY, over["seen"] ?? refund.updatedAt, JSON.stringify(evidence), snapshot && JSON.stringify(snapshot)]))[0]!.r;
    const bad: Array<[string, Json, Json | null, string, string?]> = [
      ["another provider", { provider: "fake" }, {}, "evidence_does_not_match"],
      ["another account", { account: "acct_other" }, {}, "evidence_does_not_match"],
      ["no account", { account: null }, {}, "evidence_does_not_match"],
      ["another payment", { intentRef: "pi_other" }, {}, "evidence_does_not_match"],
      ["another currency", { currency: "EUR" }, {}, "evidence_does_not_match"],
      ["a refund in another currency", { refunds: [{ ...ours, currency: "EUR" }] }, {}, "evidence_does_not_match"],
      ["live mode", { livemode: true }, {}, "evidence_does_not_match"],
      ["more captured than was paid", { capturedMinor: 4401 }, {}, "evidence_does_not_match"],
      ["no request id of the provider", { requestIds: [] }, {}, "evidence_does_not_match"],
      ["one refund listed twice", { refunds: [ours, ours], refundedMinor: 2200 }, {}, "evidence_does_not_match"],
      ["a refund without the time it was made", { refunds: [{ ...ours, createdAt: null }] }, {}, "evidence_does_not_match"],
      ["an unknown state", { refunds: [{ ...ours, state: "done" }] }, {}, "evidence_does_not_match"],
      ["another amount", { refunds: [{ ...ours, amountMinor: 1000 }], refundedMinor: 1000 }, { amount: { amountMinor: 1000, currency: "USD" } }, "amount_differs"],
      ["another request's refund", { refunds: [{ ...ours, requestKey: "other" }], namedRef: ours.ref }, {}, "belongs_to_another_refund"],
      ["a snapshot that says more than the list", { refunds: [{ ...ours, state: "pending" }] }, {}, "evidence_does_not_match"],
      ["a snapshot of another refund", {}, { refundRef: "re_other" }, "evidence_does_not_match"],
      ["no snapshot", {}, null, "evidence_does_not_match"],
      ["a list that was cut off", { complete: false }, {}, "not_conclusive", "list_incomplete"],
      ["a list that does not add up", { refundedMinor: 1101 }, {}, "not_conclusive", "totals_disagree"],
      ["an old reading", { checkedAt: new Date(Date.now() - 11 * 60_000).toISOString() }, {}, "not_conclusive", "old_reading"],
      ["two refunds under one key", { refunds: [ours, { ...ours, ref: "re_twin" }], refundedMinor: 2200 }, {}, "not_conclusive", "two_refunds_for_one_request"],
      ["no evidence at all", Object.fromEntries(Object.keys(good).map((k) => [k, null])), null, "evidence_does_not_match"],
    ];
    const before = await refunds(b);
    for (const [what, e, over, refused, why] of bad) {
      const r = await ask({ ...good, ...e }, over && { ...snap, ...over });
      assert.deepEqual([r["refused"], r["why"]], [refused, why], what);
    }
    assert.equal((await ask(good, snap, { operator: w.id.admin }))["refused"], "not_a_finance_operator");
    assert.equal((await ask(good, snap, { reason: "  no " }))["refused"], "invalid_request");
    assert.equal((await ask(good, snap, { seen: "2026-01-01T00:00:00Z" }))["refused"], "refund_changed");
    assert.deepEqual([await refunds(b), await decisions(b.refund)], [before, []]);
    assert.equal((await ask(good, snap))["outcome"], "made", "premise: without a wrong part it is settled");
  });

  it("no writer can call a refund made without the provider's own answer for it, and no decision can be changed", async () => {
    const b = await unheard("no_evidence");
    const as = async (role: string, sql: string) => {
      const c = await pool.connect();
      try { await c.query("BEGIN"); if (role) await c.query(`SET LOCAL ROLE ${role}`); await c.query(sql); await c.query("ROLLBACK"); return "allowed"; }
      catch (e) { await c.query("ROLLBACK"); return (e as Json)["code"]; } finally { c.release(); }
    };
    const id = `WHERE id='${b.refund}'`;
    assert.equal(await as("service_role", `UPDATE public.rent_buddy_payment_refunds SET state='succeeded' ${id}`), "RB409");
    assert.equal(await as("service_role", `UPDATE public.rent_buddy_payment_refunds SET state='succeeded', refund_ref='re_typed' ${id}`), "RB409");
    assert.equal(await as("", `UPDATE public.rent_buddy_payment_refunds SET state='succeeded', refund_ref='re_typed', last_snapshot='{"refundRef":"re_typed","state":"pending"}' ${id}`), "RB409");
    await settle(b.refund);
    for (const role of ["service_role", "authenticated", "anon"]) {
      for (const sql of ["INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES(gen_random_uuid(),'me')", "UPDATE public.rab_refund_reconciliations SET reason='changed'",
        "DELETE FROM public.rab_refund_reconciliations", "UPDATE public.rab_finance_operators SET revoked_at=null"]) assert.equal(await as(role, sql), "42501", `${role}: ${sql}`);
    }
    for (const sql of ["UPDATE public.rab_refund_reconciliations SET reason='changed'", "DELETE FROM public.rab_refund_reconciliations", "TRUNCATE public.rab_refund_reconciliations"]) assert.equal(await as("", sql), "RB409", sql);
  });

  // ── at the same time ───────────────────────────────────────────────────────

  it("twelve runs at once by two operators, beside Stripe's own events: one decision, one refund, one posting", async () => {
    const b = await unheard("at_once");
    const events = sim.control.deliveries();
    const runs = await Promise.all([
      ...Array.from({ length: 12 }, (_, i) => settle(b.refund, { operatorUserId: i % 2 ? fin : fin2, reason: `${WHY} run ${i}` })),
      ...events.flatMap((d) => [processPaymentWebhook(deps, d), processPaymentWebhook(deps, d)]),
    ]);
    const ran = runs.slice(0, 12);
    assert.ok(ran.every((r) => r.httpStatus === 200 || ["refund_changed", "recorded_not_booked"].includes(String(r.body["error"]))), JSON.stringify(ran.map((r) => r.body)));
    assert.ok(ran.filter((r) => r.body["replayed"] === false).length <= 1);
    for (const d of events) await processPaymentWebhook(deps, d);
    assert.equal((await settle(b.refund)).body["replayed"], true);
    assert.ok((await decisions(b.refund)).length <= 1);
    assert.deepEqual([(await refunds(b)).map((r) => r["state"]), await counters(b), await books(b), sentRefunds()], [["succeeded"], { state: "partially_refunded", refunded: 1100, fee_back: 200 }, AFTER_1100, 1]);
  });

  it("support presses again while Finance reads Stripe: the second press and the command end as one refund", async () => {
    const b = await unheard("pressed");
    await aged(b.refund, 1);
    const both = await Promise.all([back(b), settle(b.refund), back(b), settle(b.refund, { operatorUserId: fin2 })]);
    assert.ok(both.every((r) => [200, 202, 409].includes(r.httpStatus)), JSON.stringify(both.map((r) => r.body)));
    assert.equal((await settle(b.refund)).body["outcome"], "made");
    await deliver();
    assert.deepEqual([(await refunds(b)).length, await books(b), (await counters(b))["refunded"]], [1, AFTER_1100, 1100]);
  });

  it("an event recorded while Stripe was being read is not overwritten with the older reading", async () => {
    const b = await unheard("moved");
    const load = finance.load;
    let reads = 0;
    finance = { ...finance, load: async (id) => { const r = await load(id); if (++reads === 1) await deliver(); return r; } };
    const answer = await settle(b.refund);
    assert.deepEqual([reads, answer.body["outcome"], answer.body["replayed"], await decisions(b.refund), await books(b)], [2, "made", true, [], AFTER_1100]);
  });

  it("stopped between the record and the books: the next run books it, once", async () => {
    const b = await unheard("stopped");
    const { ledger } = deps;
    const stopped = async () => ({ ok: false, reason: "ledger_unavailable", detail: "stopped" });
    deps = { ...deps, ledger: { ...ledger, post: stopped, prepare: stopped } as never };
    const first = await settle(b.refund);
    assert.deepEqual([first.httpStatus, first.body["error"], first.body["outcome"]], [503, "recorded_not_booked", "made"]);
    assert.equal(await payoutOf(b), "refund_pending", "a refund that is not in the books holds its charge");
    deps = { ...deps, ledger };
    const second = await settle(b.refund);
    assert.deepEqual([second.httpStatus, second.body["replayed"], second.body["reconciliationId"], await books(b)], [200, true, first.body["reconciliationId"], AFTER_1100]);
  });

  it("Stripe cannot be read, or answers something else: nothing is settled", async () => {
    const b = await unheard("unreadable");
    const broken: Array<[string, StripeTransport]> = [
      ["out of reach", async () => { throw new Error("socket hang up (stub)"); }],
      ["an error", async () => ({ status: 500, body: null })],
      ["a list that does not say whether it ended", async (r) => r.path === "/v1/refunds" ? { status: 200, body: { data: [] } } : sim.transport(r)],
      ["a refund of another payment", async (r) => { const a = await sim.transport(r); if (r.path === "/v1/refunds") (a.body as Json)["data"][0]["payment_intent"] = "pi_other"; return a; }],
    ];
    for (const [what, t] of broken) {
      transport = t;
      const answer = await settle(b.refund);
      assert.deepEqual([answer.httpStatus, answer.body["error"]], [503, "provider_unavailable"], what);
    }
    transport = sim.transport;
    assert.deepEqual([(await refunds(b))[0]!["state"], await decisions(b.refund)], ["pending", []]);
  });

  // ── who, and how ───────────────────────────────────────────────────────────

  it("a failed attempt is still open at Stripe: a closed rescue waits, every attempt is ended, and what was captured late is refunded", async () => {
    const b = await booked("attempts"), as = { bookingId: b.booking, actorUserId: w.id.ana };
    const state = () => w.one<string>("SELECT public.rab_rescue_finance_state(x) FROM public.rent_buddy_bookings x WHERE id=$1", [b.booking]);
    const attempts = () => w.all<Json>("SELECT id, state, intent_ref, intent_state, provider_cancel_owed AS owed, amount_captured_minor::int AS captured, amount_refunded_minor::int AS refunded FROM public.rent_buddy_booking_payments WHERE booking_id=$1 ORDER BY attempt_no", [b.booking]);
    const noCancel: StripeTransport = async (r) => { if (r.path.endsWith("/cancel")) throw new Error("socket hang up (stub)"); return sim.transport(r); };
    /** One declined attempt whose intent could not be ended, as it was recorded before that was owed (or after, with `owed`). */
    const open = async (owed: boolean) => {
      assert.equal((await startBookingCheckout(deps, { ...as, expectedTotalMinor: 4400 })).httpStatus, 201);
      sim.control.declineNextConfirm("card_declined");
      transport = noCancel;
      assert.equal((await confirmBookingPayment(deps, { ...as, paymentMethodRef: "pm_card_visa", returnUrl: null, requestKey: randomUUID() } as never)).httpStatus, 402);
      transport = sim.transport;
      await deliver();
      await w.db.query("UPDATE public.rent_buddy_booking_payments SET provider_cancel_owed=$2 WHERE booking_id=$1 AND state='failed'", [b.booking, owed]);
    };
    const ask = () => requestBookingRefund(deps, { ...as, actorIsAdmin: false, trigger: "cancelled_before_service", requestKey: "attempts" });
    const late = (intent: string) => deps.provider.confirmPaymentIntent({ idempotencyKey: randomUUID(), intent: { intentRef: intent, chargeModel: "direct", recipientRef: b.recipient }, paymentMethodRef: "pm_card_visa", returnUrl: null } as never);

    assert.equal(await state(), "released", "nothing was ever asked");
    await open(true);
    assert.equal(await state(), "reconcile");
    assert.equal(await w.one("SELECT public.rab_claim_rescue_finance()"), null, "the sweep takes only a closed rescue: the payer may still correct the card");
    await w.db.query("UPDATE public.rent_buddy_booking_payments SET provider_cancel_owed=false WHERE booking_id=$1", [b.booking]);
    assert.equal(await state(), "reconcile", "recorded before its cancellation was owed");
    const [first] = await attempts();
    assert.deepEqual([first!["state"], first!["intent_state"] === "canceled"], ["failed", false]);

    // A second attempt beside the open one, as an older server opened it.
    await w.db.query("UPDATE public.rent_buddy_booking_payments SET state='canceled', intent_state='canceled' WHERE id=$1", [first!["id"]]);
    assert.equal(await state(), "released");
    assert.equal((await startBookingCheckout(deps, { ...as, expectedTotalMinor: 4400 })).httpStatus, 201);
    await w.db.query("UPDATE public.rent_buddy_booking_payments SET state='failed', intent_state=$2 WHERE id=$1", [first!["id"], first!["intent_state"]]);
    const [, second] = await attempts();

    transport = noCancel;
    const unsure = await ask();
    transport = sim.transport;
    assert.equal(unsure.httpStatus, 503, JSON.stringify(unsure));
    assert.deepEqual([unsure.body["error"], unsure.body["openPayments"], unsure.body["canceled"]], ["cancel_failed", 2, undefined]);
    assert.equal(await state(), "reconcile");

    // The first is completed after all. The request now refunds it and ends the second.
    assert.equal((await late(first!["intent_ref"])).status, "ok");
    await deliver();
    const back = await ask();
    assert.equal(back.httpStatus, 202, JSON.stringify(back));
    assert.equal(back.body["openPayments"], undefined);
    assert.notEqual((await late(second!["intent_ref"])).status, "ok");
    await deliver();
    assert.deepEqual((await attempts()).map((x) => [x["state"], x["captured"], x["refunded"], x["owed"]]), [["refunded", 4400, 4400, false], ["canceled", 0, 0, false]]);
    assert.equal(await state(), "refunded");
    assert.equal(await w.one("SELECT payment_status FROM public.rent_buddy_bookings WHERE id=$1", [b.booking]), "refunded");
    assert.equal(sentRefunds(), 1);
  });

  describe("through the admin route and the command", () => {
    let base: string;
    before(async () => {
      const app = express();
      app.use(express.json());
      app.use("/api", createRentABuddyPaymentsRouter(() => deps));
      await new Promise<void>((up) => { server = app.listen(0, "127.0.0.1", () => up()); });
      base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api`;
      for (const id of [fin, fin2, w.id.admin, w.id.ana]) signedIn[id] = id;
    });
    const post = async (as: string | null, refund: string, body: Json) => {
      const r = await fetch(`${base}/admin/rent-a-buddy/refunds/${refund}/reconcile`, { method: "POST", headers: { "content-type": "application/json", ...(as ? { authorization: `Bearer ${as}` } : {}) }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json().catch(() => null) as Json };
    };
    const run = (args: string[], env: Json = {}) => new Promise<{ code: number; out: string; err: string }>((done) => {
      execFile(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env["PATH"], RAB_API_URL: base, RAB_ADMIN_TOKEN: fin, ...env } }, (e, out, err) => done({ code: e ? Number((e as Json)["code"]) : 0, out, err }));
    });

    it("only an administrator who is a Finance operator: anyone else is refused before Stripe is read", async () => {
      const b = await unheard("who");
      const asked = sim.requests.length;
      assert.equal((await post(null, b.refund, { reason: WHY })).status, 401);
      assert.equal((await post(w.id.ana, b.refund, { reason: WHY })).status, 403);
      const admin = await post(w.id.admin, b.refund, { reason: WHY, operatorUserId: fin });
      assert.deepEqual([admin.status, admin.body["error"]], [403, "not_a_finance_operator"], "an operator named in the body is nobody");
      await w.db.query("UPDATE public.rab_finance_operators SET revoked_at=now() WHERE user_id=$1", [fin2]);
      assert.equal((await post(fin2, b.refund, { reason: WHY })).status, 403);
      await w.db.query("UPDATE public.rab_finance_operators SET revoked_at=null WHERE user_id=$1", [fin2]);
      // Being on the list is not enough either: the administrator role goes first.
      await w.db.query("UPDATE public.profiles SET role='user' WHERE id=$1", [fin2]);
      assert.equal((await post(fin2, b.refund, { reason: WHY })).status, 403);
      await w.db.query("UPDATE public.profiles SET role='admin' WHERE id=$1", [fin2]);
      assert.deepEqual([(await post(fin, b.refund, {})).status, (await post(fin, b.refund, { reason: WHY, reference: "re bad" })).status, (await post(fin, "not-an-id", { reason: WHY })).status], [400, 400, 400]);
      assert.equal((await post(fin, randomUUID(), { reason: WHY })).status, 404);
      assert.deepEqual([sim.requests.length, await decisions(b.refund)], [asked, []]);
      // Whatever else the body claims is not read.
      const made = await post(fin, b.refund, { reason: WHY, outcome: "not_made", state: "failed", amountMinor: 1 });
      assert.deepEqual([made.status, made.body["outcome"], (await decisions(b.refund))[0]!["operator_id"]], [200, "made", fin]);
    });

    it("the command: settled is 0, unfinished or refused is 1, misuse is 2, and the token is never printed", async () => {
      const b = await unheard("command");
      const made = await run([b.refund, "--reason", WHY]);
      assert.deepEqual([made.code, JSON.parse(made.out).outcome, made.err], [0, "made", ""]);
      const again = await run([b.refund.toUpperCase(), "--reason", WHY]);
      assert.deepEqual([again.code, JSON.parse(again.out).replayed, (await decisions(b.refund)).length], [0, true, 1]);
      const open = await unsent("command_open");
      const refused = await run([open.refund, "--reason", WHY]);
      assert.deepEqual([refused.code, refused.out, /not_conclusive/.test(refused.err)], [1, "", true]);
      const p = await paid("command_pending");
      sim.control.nextRefundIs("pending");
      sim.control.loseReplyTo("/v1/refunds");
      await back(p);
      const pending = await run([(await refunds(p))[0]!["id"], "--reason", WHY]);
      assert.deepEqual([pending.code, JSON.parse(pending.out).outcome], [1, "pending"]);
      for (const args of [[], [b.refund], [b.refund, "--reason"], [b.refund, "--reason", "no"], ["x", "--reason", WHY], [b.refund, "--outcome", "made"], [b.refund, "--reason", WHY, "--outcome", "made"], [b.refund, "--reason", WHY, "--reason", WHY]]) {
        assert.equal((await run(args)).code, 2, JSON.stringify(args));
      }
      for (const env of [{ RAB_ADMIN_TOKEN: "" }, { RAB_API_URL: "http://api.example.com/api" }, { RAB_API_URL: "" }]) assert.equal((await run([b.refund, "--reason", WHY], env)).code, 2, JSON.stringify(env));
      const down = await run([b.refund, "--reason", WHY], { RAB_API_URL: "http://127.0.0.1:9/api" });
      assert.equal(down.code, 1);
      for (const r of [made, again, refused, pending, down]) assert.ok(!(r.out + r.err).includes(fin));
    });
  });

  // ── taking it back ─────────────────────────────────────────────────────────

  it("the rollback refuses while a decision is on record, and on an unused copy returns the schema exactly", async () => {
    // A restored table can have a NULL ACL while REVOKE materializes its
    // owner-only default. Compare the actual grants, including the owner.
    const shape = async (c: pg.Client) => (await c.query(`SELECT string_agg(x, E'\\n' ORDER BY x) AS s FROM (
      SELECT 'f '||p.oid::regprocedure||' '||md5(pg_get_functiondef(p.oid))||' '||coalesce(p.proacl::text,'') AS x FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind='f'
      UNION ALL SELECT 't '||c.relname||' '||coalesce(c.relacl,acldefault('r',c.relowner))::text FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind='r'
      UNION ALL SELECT 'g '||tgname||' '||pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal) q`)).rows[0].s as string;
    const c = await w.session();
    try {
      await assert.rejects(c.query(readFileSync(ROLLBACK, "utf8")), /decision/i);
      await c.query("ROLLBACK");
      await c.query("ALTER TABLE public.rab_payout_switch DISABLE TRIGGER rps_append_only; DELETE FROM public.rab_payout_switch; ALTER TABLE public.rab_payout_switch ENABLE TRIGGER rps_append_only");
      // Finance's proposal about second payments is built on 4393 and changes 4394's guard. Where it is installed, 4394 cannot be
      // taken off under it, and 4393 not before 4394. The attempts change nothing. The proposal goes first.
      if ((await c.query("SELECT to_regprocedure('public.rab_duplicate_standing(uuid)') IS NOT NULL AS there")).rows[0].there) {
        const with_ = await shape(c);
        await assert.rejects(c.query(readFileSync(PAYOUT_ROLLBACK, "utf8")), DRAFT_STANDS_ON_IT);
        await c.query("ROLLBACK");
        await assert.rejects(c.query(LATER[0]!), /ROLLBACK REFUSED \(4393\)/);
        await c.query("ROLLBACK");
        assert.equal(await shape(c), with_, "the refused attempts changed nothing");
        await c.query(PROPOSAL_ROLLBACK);
        assert.notEqual(await shape(c), with_);
      }
      await c.query(readFileSync(PAYOUT_ROLLBACK, "utf8"));
      const used = await shape(c);
      // The history is set aside on a copy of nobody else's: this suite's own database, its last case.
      await c.query("ALTER TABLE public.rab_refund_reconciliations DISABLE TRIGGER rrr_append_only; DELETE FROM public.rab_refund_reconciliations; ALTER TABLE public.rab_refund_reconciliations ENABLE TRIGGER rrr_append_only");
      await assert.rejects(c.query(readFileSync(ROLLBACK, "utf8")), /ROLLBACK REFUSED .*4393 depends/, "4393 goes first");
      await c.query("ROLLBACK");
      await c.query(LATER[0]!);
      const before_ = await shape(c);
      await c.query(readFileSync(ROLLBACK, "utf8"));
      const gone = await shape(c);
      // 4392 replaces one function. The rollback puts 4219's back, word for word.
      const rescue = (x: string) => x.split("\n").filter((line) => line.startsWith("f rab_rescue_finance_state"));
      assert.equal(rescue(gone).length, 1);
      assert.notDeepEqual(rescue(gone), rescue(before_));
      const body = (f: string) => { const x = readFileSync(f, "utf8"), at = x.indexOf("CREATE OR REPLACE FUNCTION public.rab_rescue_finance_state"); return x.slice(at, x.indexOf("$$;", at)); };
      assert.equal(body(ROLLBACK), body(BEFORE));
      const ours = /rab_rescue_finance_state|^f rab_check_replacement_finance|rab_finance_(operator|record)|rab_refund_(reconciliations|in_flight|success_guard)|rab_reconcile_refund|rbprf_success_guard/;
      assert.equal(gone.split("\n").filter((line) => !/^f rab_(rescue_finance_state|check_replacement_finance)/.test(line)).join("\n"), before_.split("\n").filter((line) => !ours.test(line)).join("\n"));
      assert.ok(gone.length < before_.length);
      await c.query(readFileSync(MIGRATION, "utf8"));
      assert.equal(await shape(c), before_);
      await c.query(LATER[1]!);
      assert.equal(await shape(c), used);
    } finally { await c.end(); }
  });
});
