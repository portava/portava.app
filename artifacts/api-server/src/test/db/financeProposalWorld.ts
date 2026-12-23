/**
 * financeProposalWorld: a database of a suite's own with Finance's proposals over the installed migrations, and the real Stripe
 * adapter, store and webhook code on it. Stripe is the local simulator (helpers/stripeSimulator.ts), which is not Stripe.
 *
 *   Ana pays a Buddy USD 44.00 = 40.00 service + 4.00 tax. Commission is 4.00, so 36.00 is the Buddy's.
 *
 * Used by rabDuplicateDecisions.db.test.ts and rabChangeFinance.db.test.ts. Synthetic people and integer minor units.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

import { _setTestServiceClient } from "../../lib/supabase.ts";
import { quoteBookingCharge } from "../../services/payments/bookingPayments/bookingQuote.ts";
import { supabaseChangeRecords, supabaseConfirmedTransfers, supabaseDuplicateDecisions, supabaseObligations, withAgreedChanges } from "../../services/payments/bookingPayments/changeStore.ts";
import { confirmBookingPayment, startBookingCheckout } from "../../services/payments/bookingPayments/checkout.ts";
import { confirmTransfer, reopenRefund, settleMadeRefund, supabaseTransferFinance, takeBackTransfer } from "../../services/payments/bookingPayments/confirmedTransfers.ts";
import type { PaymentSliceDeps, SliceOutcome } from "../../services/payments/bookingPayments/deps.ts";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.ts";
import { creationOf } from "../../services/payments/bookingPayments/openAttempts.ts";
import { executePlannedPayouts, planMonthlyPayouts } from "../../services/payments/bookingPayments/payouts.ts";
import { startRecipientOnboarding } from "../../services/payments/bookingPayments/recipients.ts";
import { requestBookingRefund } from "../../services/payments/bookingPayments/refunds.ts";
import { supabaseBookingPaymentStore } from "../../services/payments/bookingPayments/supabaseStore.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import { guardPaymentProvider, intentHandle } from "../../services/payments/PaymentProvider.ts";
import { enforcePaymentPolicy } from "../../services/payments/providerRegistry.ts";
import { STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV, createStripeConnectProvider, type StripeTransport } from "../../services/payments/StripeConnectProvider.ts";
import { createFakeTaxProvider } from "../../services/payments/TaxProvider.ts";
import { createStripeSimulator } from "../helpers/stripeSimulator.ts";
import { currentDatabaseUrl } from "./localDb.ts";
import { paidChangeWorld } from "./paidChangeWorld.ts";
import { lit, makeBridge, type BridgeEngine } from "./postgrestSqlBridge.ts";

type Json = Record<string, any>;
const ENV = { STRIPE_SECRET_KEY: "sk_test_local_only", STRIPE_WEBHOOK_SECRET: "whsec_platform_stub", STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_connect_stub",
  [STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV]: "express_platform_liable" } as unknown as NodeJS.ProcessEnv;

export type Earned = { readonly user: string; readonly recipient: string; readonly booking: string; readonly payment: string };
export const NET = 3600;
/** YYYY-MM, `back` months before this one. */
export const month = (back: number) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1)).toISOString().slice(0, 7); };
/** "allowed", or the message of what the database raised. */
export const raised = async (p: Promise<unknown>): Promise<string> => p.then(() => "allowed", (e: Json) => String(e["message"]));

export async function financeProposalWorld(proposals: readonly string[]) {
  const w = await paidChangeWorld({ payoutsOff: true });
  // One that does not install leaves an open connection behind, and the run would wait for it for ever.
  try { for (const sql of proposals) await w.db.query(sql); } catch (e) { await w.db.query("ROLLBACK"); await w.close(); throw e; }
  await w.db.query("INSERT INTO public.feature_flags(flag,enabled) VALUES('rent_buddy_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
  const pool = new pg.Pool({ connectionString: currentDatabaseUrl(), max: 12 });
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
  const bridge = makeBridge(engine, { url: "https://finance-proposals.invalid", tokens: () => ({}) });
  _setTestServiceClient(bridge.client);
  const person = async (handle: string) => {
    const id = randomUUID();
    await w.db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [id, `${handle}@local.test`]);
    await w.db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,$2,$2,'admin')", [id, handle]);
    return id;
  };
  const fin = await person("fin_one"), fin2 = await person("fin_two"); // an administrator, and not one of Finance
  await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [fin]);
  await w.db.query("SELECT public.rab_enable_payouts('database owner','Every record is settled')");

  const sim = createStripeSimulator({ env: ENV, nowMs: () => Date.now() }), tax = createFakeTaxProvider();
  let transport: StripeTransport = sim.transport;
  /** A server that knows Finance's decisions about second payments, and the bank transfers it confirmed. */
  const deps = {
    provider: enforcePaymentPolicy(guardPaymentProvider(createStripeConnectProvider({ env: ENV, transport: (r) => transport(r) }), () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax }),
    tax, store: supabaseBookingPaymentStore(bridge.client), ledger: paymentLedgerAdapter(bridge.client), duplicates: supabaseDuplicateDecisions(bridge.client), transfers: supabaseConfirmedTransfers(bridge.client), paymentsOperational: () => ({ operational: true, reason: "ok" }),
    bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified", newId: randomUUID, now: () => new Date(),
  } as unknown as PaymentSliceDeps;
  /** And one that knows the agreed changes as well. Without their tables it reads nothing and books nothing. */
  const changes = supabaseChangeRecords(bridge.client), withChanges: PaymentSliceDeps = { ...deps, store: withAgreedChanges(deps.store, changes), changes, obligations: supabaseObligations(bridge.client) };

  /** The last calls that the database turned down, to say with an assertion. */
  const trouble = () => bridge.failed.slice(-3).join(" | ");
  const deliver = async (by = deps) => { for (const d of sim.control.deliveries()) assert.equal((await processPaymentWebhook(by, d)).httpStatus, 200, trouble()); };

  /** A Buddy with a verified account and one confirmed booking that Ana has paid. */
  async function paid(name: string, by = deps): Promise<Earned> {
    const user = randomUUID(), tag = `${name}_${user.slice(0, 8)}`;
    await w.db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [user, `${tag}@local.test`]);
    await w.db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,$2,$3,'user')", [user, tag, name]);
    const buddy = await w.one<string>("INSERT INTO public.rent_buddy_profiles(user_id,city,status,buddy_level) VALUES($1,'Lisbon','active','standard') RETURNING id", [user]);
    const onboarded = await startRecipientOnboarding(by, { userId: user, country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
    const recipient = String(onboarded.body["recipientRef"]);
    sim.control.verifyAccount(recipient);
    await deliver(by);
    return booked({ user, recipient, buddy }, by);
  }
  /** One more confirmed booking of this Buddy, paid by Ana as well. */
  async function another(b: Earned, by = deps): Promise<Earned> {
    return booked({ user: b.user, recipient: b.recipient, buddy: await w.one<string>("SELECT buddy_id FROM public.rent_buddy_bookings WHERE id=$1", [b.booking]) }, by);
  }
  async function booked({ user, recipient, buddy }: { user: string; recipient: string; buddy: string }, by: PaymentSliceDeps): Promise<Earned> {
    const booking = await w.one<string>(`INSERT INTO public.rent_buddy_bookings(buddy_id,traveler_id,trip_id,city,country_code,category,booking_date,start_time,duration_h,total_usd,deposit_usd,status,payment_mode)
      VALUES($1,$2,$3,'Lisbon','US','synthetic-service',(now()+interval '2 days')::date,'10:00',2,40,40,'confirmed','full_in_app') RETURNING id`, [buddy, w.id.ana, w.trip]);
    const as = { bookingId: booking, actorUserId: w.id.ana };
    const opened = await startBookingCheckout(by, { ...as, expectedTotalMinor: 4400 });
    assert.equal(opened.httpStatus, 201, JSON.stringify(opened.body));
    await confirmBookingPayment(by, { ...as, paymentMethodRef: "pm_card_visa", returnUrl: null, requestKey: "pay" } as never);
    await deliver(by);
    return { user, recipient, booking, payment: await w.one<string>("SELECT id FROM public.rent_buddy_booking_payments WHERE booking_id=$1 AND state='succeeded'", [booking]) };
  }
  /** The service was given, two months ago. */
  const completed = async (b: Earned): Promise<Earned> => {
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='completed', completed_at=date_trunc('month',now())-interval '40 days', dispute_window_expires_at=date_trunc('month',now())-interval '39 days' WHERE id=$1", [b.booking]);
    return b;
  };
  /**
   * One more payment attempt for this booking. Checkout never leaves two open, so the row is written here: a copy of the first
   * one with these figures. `pays`: the payer confirms it, and it goes through.
   */
  async function attempt(b: Earned, { serviceMinor, tipMinor = 0, columns = {} }: { serviceMinor?: number; tipMinor?: number; columns?: Json } = {}, by = deps): Promise<{ id: string; ref: string; pays: () => Promise<void> }> {
    const read = await by.store.listPaymentsForBooking(b.booking); assert.ok(read.ok);
    const p = read.value[0]!, id = randomUUID(), n = read.value.length + 1, key = `rab-checkout:${b.booking}:late${n}`, service = serviceMinor ?? p.components.serviceMinor;
    const quote = await quoteBookingCharge({ serviceMinor: service, tipMinor, currency: p.amount.currency, buyerMarket: p.buyerMarket, sellerMarket: p.sellerMarket }, by.tax);
    assert.ok(quote.ok, JSON.stringify(quote));
    const { amount: total, components, platformFee } = quote.quote;
    const made = await by.provider.createPaymentIntent(creationOf({ ...p, idempotencyKey: key, amount: total, components, platformFee }, w.id.ana, quote.quote.tax));
    assert.ok(made.status === "ok", JSON.stringify(made));
    // An older server could leave a second ordinary attempt. The capture rules refuse to make one, so it goes in beside them.
    const beside = !columns["supplementary_charge_id"];
    if (beside) await w.db.query("SET session_replication_role=replica");
    await w.db.query(`INSERT INTO public.rent_buddy_booking_payments SELECT (jsonb_populate_record(p, jsonb_build_object('id',$2::uuid,'attempt_no',$5::int,'idempotency_key',$3::text,'intent_ref',$4::text,'state','awaiting_payment',
      'intent_state','requires_payment_method','amount_captured_minor',0,'amount_refunded_minor',0,'platform_fee_collected_minor',0,'platform_fee_refunded_minor',0,'loss_adjustment_minor',0,'settlement',null,'last_snapshot',null,'payout_id',null,'disputes','{}'::jsonb,'capture_class',null,'capture_recorded_at',null,'capture_cleared_at',null,'created_at',clock_timestamp()) || $6::jsonb)).*
      FROM public.rent_buddy_booking_payments p WHERE p.id=$1`, [p.id, id, key, made.value.intentRef, n, JSON.stringify({
      amount_minor: total.amountMinor, service_minor: components.serviceMinor, tip_minor: components.tipMinor, tax_minor: components.taxMinor, commission_minor: platformFee.commissionMinor, platform_tax_minor: platformFee.taxMinor, ...columns })]).finally(() => w.db.query("RESET session_replication_role"));
    return { id, ref: made.value.intentRef, pays: async () => {
      assert.equal((await by.provider.confirmPaymentIntent({ idempotencyKey: `${key}:confirm`, intent: intentHandle(made.value), paymentMethodRef: "pm_card_visa", returnUrl: null })).status, "ok");
      await deliver(by);
      assert.deepEqual(await w.all("SELECT state, amount_captured_minor::int AS took FROM public.rent_buddy_booking_payments WHERE id=$1", [id]), [{ state: "succeeded", took: total.amountMinor }]);
    } };
  }
  /** And it goes through. */
  async function again(b: Earned, more: { tipMinor?: number } = {}, by = deps): Promise<{ id: string; ref: string }> { const { id, ref, pays } = await attempt(b, more, by); await pays(); return { id, ref }; }
  const refund = (b: Earned, paymentId: string, amountMinor = 4400, by = deps) => requestBookingRefund(by, { bookingId: b.booking, paymentId, actorUserId: fin, actorIsAdmin: true, trigger: "support_decision", amountMinor, requestKey: `back-${amountMinor}` });
  const refunded = async (b: Earned, paymentId: string, amountMinor = 4400, by = deps) => { const r = await refund(b, paymentId, amountMinor, by); assert.ok(r.httpStatus < 300, JSON.stringify(r.body)); await deliver(by); };
  /** The payer disputes the payment, all of it or this much. `closes`: Stripe closes the dispute, and says so. */
  async function disputed(payment: string, amountMinor?: number): Promise<{ dispute: string; closes: (status: "lost" | "won", after: number) => Promise<void> }> {
    const dispute = sim.control.openDispute(await w.one<string>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", [payment]), amountMinor === undefined ? {} : { amountMinor });
    const deliveries = sim.control.deliveries(), opened = deliveries.map((d) => JSON.parse(d.rawBody) as Json).find((e) => e["type"] === "charge.dispute.created")!;
    for (const d of deliveries) assert.equal((await processPaymentWebhook(deps, d)).httpStatus, 200);
    return { dispute, closes: async (status, after) => {
      sim.control.changeDispute(dispute, { status });
      const event = { ...opened, id: `evt_${dispute}_${status}`, type: "charge.dispute.closed", created: opened["created"] + after, data: { object: { ...opened["data"].object, status } } };
      assert.equal((await processPaymentWebhook(deps, sim.control.sign(JSON.stringify(event), "connect"))).httpStatus, 200);
    } };
  }
  /** Finance confirms the bank transfer that paid the traveller what this failed refund did not. It left today, and has a reference of its own unless one is given. */
  const transfers = supabaseTransferFinance(bridge.client), today = () => new Date().toISOString().slice(0, 10);
  const transfer = (refundId: string, amountMinor: number, over: Json = {}): Promise<SliceOutcome> =>
    confirmTransfer(transfers, { refundId, amountMinor, currency: "USD", reference: `BANK ${randomUUID().slice(0, 13)}`, paidOn: today(), reason: "Seen on the bank statement", operatorUserId: fin, ...over });
  const transferBack = (confirmationId: string, over: Json = {}): Promise<SliceOutcome> => takeBackTransfer(transfers, { confirmationId, operatorUserId: fin, reason: "The bank sent it back", ...over });
  /** Nobody had paid the traveller outside the provider. By the decision that closed the refund last, unless another one is given. */
  const reopened = async (refundId: string, over: Json = {}): Promise<SliceOutcome> =>
    reopenRefund(transfers, { refundId, closedBy: await w.one<string>("SELECT not_repeated_by FROM public.rent_buddy_payment_refunds WHERE id=$1", [refundId]), operatorUserId: fin, reason: "Entered by mistake", ...over });
  /** The provider made the refund after all, and Finance says how much of the entry arrived by transfer as well. By the decision that closed the refund last. */
  const settledMade = async (refundId: string, twiceMinor: number, over: Json = {}): Promise<SliceOutcome> =>
    settleMadeRefund(transfers, { refundId, twiceMinor, closedBy: await w.one<string>("SELECT not_repeated_by FROM public.rent_buddy_payment_refunds WHERE id=$1", [refundId]), operatorUserId: fin, reason: "Looked at the bank statement", ...over });
  /** Plan a month, and answer why each of these payments is left out, or null. */
  async function planning(back: number, payments: readonly string[], by = deps): Promise<(string | null)[]> {
    const r = await planMonthlyPayouts(by, { minimumByCurrency: { USD: 100 } }, month(back));
    assert.equal(r.httpStatus, 200, JSON.stringify(r.body));
    return payments.map((id) => (r.body["ineligible"] as Json[]).find((i) => i["paymentId"] === id)?.["reason"] ?? null);
  }
  const payoutOf = (payment: string) => w.one<string>("SELECT payout_id FROM public.rent_buddy_booking_payments WHERE id=$1", [payment]);
  const send = async (id: string, by = deps) => ((await executePlannedPayouts(by, [id])).body["results"] as Json[])[0]!["result"];
  const payoutRow = async (id: string) => (await w.all<Json>("SELECT state, amount_minor::int AS amount, payout_ref, failure_code FROM public.rent_buddy_monthly_payouts WHERE id=$1", [id]))[0]!;
  /** What the journal owes this Buddy. */
  const payable = async (b: Earned) => Number(await w.one("SELECT coalesce(sum(e.amount_minor),0) FROM public.payment_ledger_entries e JOIN public.payment_accounts a ON a.id=e.account_id JOIN public.payment_parties p ON p.id=a.owner_id WHERE a.account_type='user_payable' AND p.profile_id=$1", [b.user]));

  return {
    w, sim, bridge, deps, withChanges, fin, fin2, deliver, paid, another, completed, attempt, again, refund, refunded, disputed, transfer, transferBack, reopened, settledMade, planning, payoutOf, send, payoutRow, payable, trouble,
    /** What leaves for Stripe from here on goes through this. Null: straight to the simulator. */
    through: (t: StripeTransport | null) => { transport = t ?? sim.transport; },
    /** After every test: each request to Stripe was well formed, and the database bridge knew every query. */
    checked: () => { transport = sim.transport; assert.deepEqual(sim.violations, []); assert.deepEqual(bridge.unmodelled.splice(0), []); },
    async close() { _setTestServiceClient(null as never); await pool.end(); await w.close(); },
  };
}
export type FinanceWorld = Awaited<ReturnType<typeof financeProposalWorld>>;
