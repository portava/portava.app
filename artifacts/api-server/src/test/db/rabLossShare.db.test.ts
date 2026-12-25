/**
 * rabLossShare.db.test.ts: who bears a lost dispute on a Buddy payment, and that the journal says the same (migration
 * 4393, services/payments/bookingPayments/lossShare.ts, paymentWrite.ts, webhookProcessor.ts).
 *
 *   A traveller pays USD 44.00 = 40.00 service + 4.00 tax. Portava's fee is 8.00: 4.00 commission and the 4.00 tax it
 *   remits. The Buddy earned 36.00. If all of it is lost, the Buddy bears 36.00 and Portava bears 8.00, by giving its
 *   fee back at the provider. Until the provider confirms that, the 8.00 stands in the books as an adjustment.
 *
 *   a  the rule is one rule: SQL and TypeScript agree on thousands of generated charges, and with the owner's wording
 *   b  the same through the provider's own webhooks, by the figures in each account, in whatever order they arrive
 *   c  a payment and what it owes the journal are one write, also when two events arrive at the same moment
 *   d  each finding of the owner's report names its one case, and goes away when that is put right
 *   e  nobody can set the stored share or write a decision around the functions that book them
 *
 * The real webhook worker, store and journal on a copy of the migrated database, dropped afterwards. The provider is the
 * local fake, which signs its webhooks and is not Stripe. `books()` gives each account as the journal has it: credit is
 * positive, so `payable` is what the Buddy is owed and `clearing` is below zero by what the provider still holds.
 * Synthetic people, whole minor units. Skips without LOCAL_DB_URL exactly as the other db tests do.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import { stateWithDisputes, type DisputeEvidence, type DisputeFacts, type HeldDispute } from "../../services/payments/bookingPayments/disputeEvidence.ts";
import { supabaseDisputeFinance, writeOffDebt } from "../../services/payments/bookingPayments/disputeReconciliation.ts";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.ts";
import { planChargebackPosting, type LedgerPosting, type LedgerPostingKind } from "../../services/payments/bookingPayments/ledgerPostings.ts";
import { heldMinor, lossShare, lostMinor, type ChargeFigures } from "../../services/payments/bookingPayments/lossShare.ts";
import type { BookingPaymentRecord, MonthlyPayoutRecord } from "../../services/payments/bookingPayments/model.ts";
import { lossShareOf, planChange, preparePostings } from "../../services/payments/bookingPayments/paymentWrite.ts";
import { netForRecipientMinor } from "../../services/payments/bookingPayments/payouts.ts";
import { supabaseBookingPaymentStore, toPayment, withReviewedRefund } from "../../services/payments/bookingPayments/supabaseStore.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import { FAKE_DEFAULT_MARKETS, createFakePaymentProvider, type FakePaymentProvider } from "../../services/payments/FakePaymentProvider.ts";
import { ensurePaymentAccount } from "../../services/payments/PaymentLedger.ts";
import { intentHandle, type IntentHandle, type PaymentIntentSnapshot, type WebhookDelivery } from "../../services/payments/PaymentProvider.ts";
import { pause, reversalSql } from "../helpers/disputeFixture.ts";
import { LOCAL_ENV, buildCharge, okValue, permutations, verifiedRecipient } from "../helpers/paymentFixtures.ts";
import { HAVE_DB, LOCAL_DB_URL, exec, useDatabase } from "./localDb.ts";
import { lit, makeBridge, type BridgeEngine } from "./postgrestSqlBridge.ts";

type Json = Record<string, any>;
type Role = "anon" | "authenticated" | "service_role" | "postgres";
const RUN = randomUUID().slice(0, 8);
const CLONE = `rab_loss_share_${process.pid}`;
const floor = (a: number, b: number, c: number): number => Number((BigInt(a) * BigInt(b)) / BigInt(c));

// ── a: the rule ──────────────────────────────────────────────────────────────

/** The owner's rule, from its wording and not from either implementation. */
function decided(f: ChargeFigures) {
  const { capturedMinor: C, refundedMinor: R, feeCollectedMinor: F, feeRefundedMinor: G, providerFeeMinor: P, approvedFeeMinor: approved, reviewedRefundMinor: reviewed, lostMinor: L } = f;
  // A review gives the fee back for its own refund. What went back beyond it, the ordinary way, takes its part of the fee as any refund does.
  // And the Buddy never gives back more than the charge earned them: beyond a review that kept most of the fee, Portava bears the rest.
  const beyond = approved !== null && reviewed != null && R > reviewed, most = beyond ? Math.max(0, R - (C - F)) : 0;
  const refundFee = R === 0 ? 0 : R >= C ? F : approved !== null ? Math.min(Math.max(approved + floor(F, Math.max(0, R - (reviewed ?? R)), C), most), F) : floor(F, R, C);
  const left = C - R, earned = C - F - R + Math.min(G, refundFee) - P;
  const buddy = left === 0 ? 0 : floor(Math.max(earned, 0), Math.min(L, left), left), portava = L - buddy;
  // The fee to be back in all counts the refund's own fee as back: a part of it that is missing is not returned twice.
  const owed = L === 0 ? 0 : left === 0 ? L : L - floor(Math.max(C - F - R + refundFee - P, 0), Math.min(L, left), left);
  return { buddy, portava, earned, surplus: Math.max(0, G - refundFee - portava), feeTarget: Math.min(F, refundFee + owed), adjustment: L === 0 ? 0 : Math.max(0, portava - Math.max(0, G - refundFee)) };
}

interface Generated { row: Json; approved: { tax: number; commission: number } | null; due: number | null; evidence: DisputeEvidence; figures: ChargeFigures; traits: string[] }

/** Charges from a fixed seed, so every run checks the same ones. */
function generated(seed: number, count: number): Generated[] {
  let s = seed >>> 0;
  /** A whole number from 0 to `max`. */
  const upTo = (max: number): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * (max + 1));
  };
  const pick = <T>(...of: T[]): T => of[upTo(of.length - 1)]!;
  return Array.from({ length: count }, (_, n) => {
    const traits: string[] = [], id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, currency = "JPY";
    const amount = 1 + upTo(pick(9, 60, 1_000, 5_000, 250_000, 4_000_000_000_000) - 1);
    const tax = pick(0, 0, upTo(Math.floor(amount / 5))), service = amount - tax;
    const commission = pick(0, service, Math.floor(service / 10), upTo(service)), platformTax = pick(0, tax, upTo(tax));
    const captured = pick(amount, amount, amount, upTo(amount));
    const fee = floor(commission + platformTax, captured, amount), refunded = pick(0, 0, captured, upTo(captured)), back = pick(0, fee, upTo(fee));
    const credit = pick(null, null, upTo(fee + 3));
    const approved = credit === null ? null : { tax: Math.floor(credit / 3), commission: credit - Math.floor(credit / 3) };
    // The review stores what the Buddy is due, not what it refunds. One from before 4211 stored neither.
    const reviewed = approved && pick(null, Math.min(refunded, service), upTo(refunded), upTo(captured)), due = reviewed === null ? null : Math.max(0, service + approved!.tax - reviewed);
    const provider = pick(null, { paidBy: "recipient", amount: { amountMinor: upTo(Math.ceil(captured / 4)), currency } }, { paidBy: "platform", amount: { amountMinor: 1 + upTo(20), currency } },
      { paidBy: "recipient", amount: { amountMinor: 1 + upTo(20), currency: "USD" } });

    const evidence: Record<string, HeldDispute> = {}, allLost = upTo(3) === 0;
    for (let i = pick(0, 1, 1, 2, 2, 3, 3), room = amount; i > 0; i--) {
      const kind = allLost ? "lost" : pick("lost", "lost", "lost", "needs_response", "under_review", "won", "lost, contradicted", "open, contradicted", "won, contradicted", "never accepted");
      const some = upTo(amount), facts = (state: DisputeFacts["state"], amountMinor: number, as = currency): DisputeFacts => ({ state, amountMinor, currency: as, updatedAt: "2026-12-16T09:00:00.000Z" });
      let accepted: DisputeFacts | null = null, reason: NonNullable<HeldDispute["reconcile"]>["reason"] | null = null;
      if (kind.startsWith("lost")) {
        if (room === 0) continue;
        accepted = facts("lost", pick(room, upTo(room), upTo(Math.floor(room / 3))));
        room -= accepted.amountMinor;
      } else if (kind !== "never accepted") accepted = facts(kind.startsWith("won") ? "won" : kind.startsWith("open") ? pick("needs_response", "under_review") : kind as DisputeFacts["state"], some);
      if (kind.endsWith("contradicted")) reason = pick("outcome_changed", "amount_changed", "currency_differs", "reopened_after_close", "exceeds_charge", "state_moved", "unreadable");
      if (kind === "never accepted") reason = pick("currency_differs", "exceeds_charge", "unreadable");
      const said = reason === "state_moved" ? accepted! : reason === "currency_differs" ? facts("lost", some, "USD") : facts(pick("needs_response", "won", "lost"), reason === "exceeds_charge" ? amount + some : some);
      evidence[`dp_${i}`] = { accepted, reconcile: reason === "unreadable" ? { state: pick(null, said.state), amountMinor: pick(null, said.amountMinor), currency: pick(null, currency), updatedAt: said.updatedAt, reason }
        : reason && { ...said, reason } };
      traits.push(kind, ...(reason ? [reason] : []));
    }
    const lost = lostMinor(evidence);
    const figures: ChargeFigures = {
      capturedMinor: captured, refundedMinor: refunded, feeCollectedMinor: fee, feeRefundedMinor: back, approvedFeeMinor: credit, lostMinor: lost,
      reviewedRefundMinor: due === null ? null : service + approved!.tax - due,
      providerFeeMinor: provider?.paidBy === "recipient" && provider.amount.currency === currency ? provider.amount.amountMinor : 0,
    };
    traits.push(`disputes ${Object.keys(evidence).length}`, `losses ${Object.values(evidence).filter((d) => d.accepted?.state === "lost").length}`,
      refunded === 0 ? "no refund" : refunded === captured ? "whole refund" : "part refund", back === 0 ? "no fee back" : back === fee ? "all fee back" : "part fee back",
      provider === null ? "no provider fee" : `provider fee ${provider.paidBy} ${provider.amount.currency}`);
    if (amount < 100) traits.push("small");
    if (amount > 1_000_000_000) traits.push("more than 64 bits when multiplied");
    if (commission === 0) traits.push("no commission");
    if (fee === captured && fee > 0) traits.push("the fee is the whole charge");
    if (credit !== null && refunded > 0 && refunded < captured) traits.push("approved fee");
    if (credit !== null && refunded > 0 && refunded < captured && lost > 0) traits.push(due === null ? "lost after a review that names no refund" : refunded > figures.reviewedRefundMinor! ? "lost after a reviewed refund and an ordinary one" : "lost after a reviewed refund alone");
    if (captured < amount) traits.push("captured in part");
    if (lost === 0 && Object.values(evidence).some((d) => d.accepted?.state === "lost")) traits.push("nothing was in the loss");
    if (lost > 0 && refunded > 0 && lost > captured - refunded) traits.push("lost more than was left");
    // What is stored: the rule's own share, none (a loss from before 4393), or another figure altogether.
    const stored = lost > 0 ? pick(decided(figures).adjustment, decided(figures).adjustment, 0, 1 + upTo(amount)) : 0;
    const row = {
      id, booking_id: id, attempt_no: 1, provider: "generated", idempotency_key: id, intent_ref: id, recipient_ref: "acct", recipient_party_id: id, charge_model: "direct",
      state: stateWithDisputes({ state: "succeeded", amountCapturedMinor: captured, amountRefundedMinor: refunded }, evidence), intent_state: "succeeded", currency, amount_minor: amount, service_minor: service,
      payer_fee_minor: 0, tip_minor: 0, tax_minor: tax, commission_minor: commission, platform_payer_fee_minor: 0, platform_tax_minor: platformTax, commission_bps: 0, commission_rule_version: "generated",
      tax_provider: "fake", tax_calculation_refs: [], buyer_market: "US", seller_market: "JP", amount_captured_minor: captured, amount_refunded_minor: refunded, platform_fee_collected_minor: fee,
      platform_fee_refunded_minor: back, loss_adjustment_minor: stored, disputes: evidence, last_snapshot: null, failure_reason: null, provider_cancel_owed: false, payout_id: null, livemode: false,
      settlement: provider && { settled: { amountMinor: captured, currency }, conversion: null, providerFee: provider, platformFeeSettled: null },
      created_at: "2026-12-16T08:00:00Z", updated_at: "2026-12-16T08:00:00Z",
    };
    return { row, approved, due, evidence, figures, traits };
  });
}

describe("who bears a lost dispute, and what the journal says about it", { skip: !HAVE_DB }, () => {
  const CURRENCY = { US: "USD", GB: "GBP", JP: "JPY" } as const;
  interface Side { fake: FakePaymentProvider; deps: PaymentSliceDeps; alter: (s: PaymentIntentSnapshot) => PaymentIntentSnapshot }
  let pool: pg.Pool, gate: pg.Client, bridge: ReturnType<typeof makeBridge>, plain: Side, buddyPaysFee: Side, traveller = "", operator = "", seq = 0;
  const urlFor = (db: string): string => LOCAL_DB_URL.replace(/\/[^/?]*(\?.*)?$/, `/${db}$1`);
  const admin = (sql: string): void => { useDatabase(urlFor("postgres")); try { exec(sql); } finally { useDatabase(urlFor(CLONE)); } };
  const all = async <T = Json>(sql: string, args: unknown[] = []): Promise<T[]> => (await pool.query(sql, args)).rows as T[];
  const one = async <T = string>(sql: string, args: unknown[] = []): Promise<T> => Object.values((await all(sql, args))[0]!)[0] as T;

  async function person(name: string, role = "user"): Promise<string> {
    const id = randomUUID();
    await all("INSERT INTO auth.users(id,email) VALUES($1,$2)", [id, `${name}@local.test`]);
    await all("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,$2,$2,$3)", [id, name, role]);
    return id;
  }

  before(async () => {
    admin(`DROP DATABASE IF EXISTS "${CLONE}";`);
    admin(`CREATE DATABASE "${CLONE}" TEMPLATE "${new URL(LOCAL_DB_URL.replace(/^postgres(ql)?:\/\/\//, "http://local/")).pathname.slice(1)}";`);
    // Whatever an earlier suite left in the shared database is not this one's to report.
    exec(`BEGIN; SET LOCAL session_replication_role=replica; DELETE FROM public.payment_ledger_entries; DELETE FROM public.payment_transactions; DELETE FROM public.payment_account_balances;
      DELETE FROM public.rab_finance_decisions; DELETE FROM public.rent_buddy_payment_refunds; DELETE FROM public.rent_buddy_booking_payments; DELETE FROM public.rent_buddy_monthly_payouts; COMMIT;`);
    pool = new pg.Pool({ connectionString: urlFor(CLONE), max: 8 });
    gate = new pg.Client({ connectionString: urlFor(CLONE) });
    await gate.connect();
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
    bridge = makeBridge(engine, { url: "https://loss-share.invalid", tokens: () => ({}) });
    const store = supabaseBookingPaymentStore(bridge.client), ledger = paymentLedgerAdapter(bridge.client);
    /** A provider under its own name. `alter` changes what its next charge events say. */
    const side = (id: string, processingFeeBps: number): Side => {
      const fake = createFakePaymentProvider({ env: LOCAL_ENV, processingFeeBps, markets: { ...FAKE_DEFAULT_MARKETS, JP: { chargeModels: ["direct"], settlementCurrencies: ["JPY"], presentmentCurrencies: ["JPY"] } } });
      const s: Side = { fake, alter: (x) => x, deps: { store, ledger, now: () => new Date(), provider: {
        ...fake, id,
        async verifyAndParseWebhook(d: WebhookDelivery) {
          const r = await fake.verifyAndParseWebhook(d);
          if (r.status !== "ok") return r;
          const { body } = r.value;
          return { ...r, value: { ...r.value, provider: id, body: body.kind === "payment_intent" ? { ...body, intent: s.alter(body.intent) } : body } };
        },
      } } as unknown as PaymentSliceDeps };
      return s;
    };
    plain = side("fake", 0);
    buddyPaysFee = side("fakefee", 341); // 1.50 of 44.00, rounded down
    traveller = await person(`traveller_${RUN}`);
    operator = await person(`operator_${RUN}`, "admin");
    await all("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [operator]);
  });
  after(async () => { await gate?.end(); await pool?.end(); admin(`DROP DATABASE IF EXISTS "${CLONE}" WITH (FORCE);`); useDatabase(null); });

  /** After every case: each transaction adds up to nothing, every stored balance is its entries, and no request went unmodelled. */
  afterEach(async () => {
    assert.deepEqual(await all("SELECT transaction_id FROM public.payment_ledger_entries GROUP BY 1 HAVING sum(amount_minor)<>0"), []);
    assert.deepEqual(await all(`SELECT b.account_id FROM public.payment_account_balances b LEFT JOIN (SELECT account_id, sum(amount_minor) AS minor, count(*) AS n FROM public.payment_ledger_entries GROUP BY 1) e USING (account_id)
      WHERE (b.balance_minor, b.entry_count) IS DISTINCT FROM (coalesce(e.minor,0), coalesce(e.n,0))`), []);
    assert.deepEqual(bridge.unmodelled.splice(0), []);
  });

  interface Charge { id: string; party: string; recipient: string; intent: IntentHandle; side: Side; currency: string }
  /** A Buddy with a verified account and one charge the provider has taken. Its events wait until the test delivers them. */
  async function charge(o: { market?: keyof typeof CURRENCY; service?: number; commission?: number; side?: Side } = {}): Promise<Charge> {
    const side = o.side ?? plain, market = o.market ?? "US", currency = CURRENCY[market], name = `buddy${++seq}_${RUN}`, user = await person(name);
    const account = await ensurePaymentAccount(bridge.client, { owner: { kind: "user", profileId: user }, accountType: "user_payable", currency });
    assert.ok(account.ok, JSON.stringify(account));
    const party = await one("SELECT owner_id FROM public.payment_accounts WHERE id=$1", [account.accountId]);
    const buddy = await one("INSERT INTO public.rent_buddy_profiles(user_id,city,status,buddy_level) VALUES($1,'Lisbon','active','standard') RETURNING id", [user]);
    const booking = await one(`INSERT INTO public.rent_buddy_bookings(buddy_id,traveler_id,city,country_code,category,booking_date,start_time,duration_h,total_usd,deposit_usd,status,payment_mode)
      VALUES($1,$2,'Lisbon',$3,'synthetic-service',(now()+interval '2 days')::date,'10:00',2,$4,$4,'confirmed','full_in_app') RETURNING id`, [buddy, traveller, market, (o.service ?? 4000) / 100]);
    const recipient = await verifiedRecipient(side.fake, { key: name, country: market, settlementCurrency: currency, profileId: user });
    const ask = await buildCharge({ key: name, recipientRef: recipient, sellerMarket: market, currency, serviceMinor: o.service ?? 4000, commissionMinor: o.commission ?? 400, referenceId: booking });
    const made = okValue(await side.fake.createPaymentIntent(ask)), intent = intentHandle(made), id = randomUUID(), now = new Date().toISOString();
    const row: BookingPaymentRecord = {
      id, bookingId: booking, attemptNo: 1, provider: side.deps.provider.id, idempotencyKey: name, intentRef: made.intentRef, recipientRef: recipient, recipientPartyId: party, chargeModel: "direct", state: "processing",
      intentState: "processing", amount: ask.amount, components: ask.components, platformFee: ask.platformFee, commissionBps: 1000, commissionRuleVersion: "fixture", taxProvider: "fake", taxCalculationRefs: [],
      buyerMarket: "US", sellerMarket: market, amountCapturedMinor: 0, amountRefundedMinor: 0, platformFeeCollectedMinor: 0, platformFeeRefundedMinor: 0, settlement: null, lastSnapshot: null, failureReason: null,
      providerCancelOwed: false, payoutId: null, createdAt: now, updatedAt: now,
    };
    const stored = await side.deps.store.insertPayment(row);
    assert.ok(stored.ok, JSON.stringify(stored));
    okValue(await side.fake.confirmPaymentIntent({ idempotencyKey: `${name}-confirm`, intent, paymentMethodRef: null, returnUrl: null }));
    return { id, party, recipient, intent, side, currency };
  }
  const send = (c: Pick<Charge, "side">, d: WebhookDelivery, deps = c.side.deps) => processPaymentWebhook(deps, d);
  /** The provider's waiting events, taken from it and not delivered. */
  const waiting = (c: Pick<Charge, "side">): WebhookDelivery[] => c.side.fake.control.webhooks.deliver();
  async function tell(c: Pick<Charge, "side">, ...deliveries: WebhookDelivery[]): Promise<void> {
    for (const d of deliveries) { const r = await send(c, d); assert.equal(r.httpStatus, 200, JSON.stringify(r.body)); }
  }
  /** Deliver everything the provider has to say, also about what it was asked meanwhile. */
  async function hear(c: Pick<Charge, "side">): Promise<void> { for (let d = waiting(c); d.length > 0; d = waiting(c)) await tell(c, ...d); }
  const paid = async (o: Parameters<typeof charge>[0] = {}): Promise<Charge> => { const c = await charge(o); await hear(c); return c; };
  /** The provider closes a dispute of `minor` as lost. The two events that say so are not delivered yet. */
  function lose(c: Charge, minor?: number): { opened: WebhookDelivery; lost: WebhookDelivery; ref: string } {
    assert.deepEqual(c.side.fake.control.webhooks.pending(), [], "premise: nothing else is waiting");
    const { disputeRef } = c.side.fake.control.openDispute(c.intent.intentRef, "fraudulent", minor);
    c.side.fake.control.resolveDispute(disputeRef, "lost");
    const [opened, lost] = waiting(c);
    return { opened: opened!, lost: lost!, ref: disputeRef };
  }
  /** The provider refunds `minor`, with the fee that goes with it. Its events are not delivered yet. */
  const refund = async (c: Charge, minor: number) => okValue(await c.side.fake.refundPayment({ idempotencyKey: `${c.id}-refund-${minor}`, intent: c.intent, amountMinor: minor, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false } as never));
  const unreachable = (c: Charge): void => c.side.fake.control.script.failNextOperation("returnPlatformFee", "provider_unreachable");

  const ACCOUNT: Json = { processor_clearing: "clearing", user_payable: "payable", platform_revenue: "revenue", tax_withheld: "tax" };
  /** What the journal has for one payment, by account. */
  async function books(c: Charge): Promise<{ clearing: number; payable: number; revenue: number; tax: number }> {
    const net = { clearing: 0, payable: 0, revenue: 0, tax: 0 } as Json;
    for (const r of await all(`SELECT a.account_type AS account, sum(e.amount_minor)::float8 AS minor FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id
      JOIN public.payment_accounts a ON a.id=e.account_id WHERE t.scope='rab_payments' AND starts_with(t.idempotency_key,'rabpay:'||$1||':') GROUP BY 1`, [c.id])) net[ACCOUNT[r["account"]]] += r["minor"];
    return net as Awaited<ReturnType<typeof books>>;
  }
  /** The transactions booked for one payment, by kind. */
  const booked = async (c: Charge): Promise<string[]> => (await all("SELECT kind FROM public.payment_transactions WHERE scope='rab_payments' AND starts_with(idempotency_key,'rabpay:'||$1||':') ORDER BY kind", [c.id])).map((r) => r["kind"]);
  const row = async (c: Charge) => (await all(`SELECT state, amount_captured_minor::int AS captured, amount_refunded_minor::int AS refunded, platform_fee_refunded_minor::int AS "feeBack", loss_adjustment_minor::int AS adjustment
    FROM public.rent_buddy_booking_payments WHERE id=$1`, [c.id]))[0]!;
  /** One payment exactly as it is stored, with everything the journal holds and every balance. */
  const everything = (c: Charge) => all(`SELECT (SELECT to_jsonb(p)::text FROM public.rent_buddy_booking_payments p WHERE id=$1) AS payment, (SELECT count(*)::int FROM public.payment_transactions) AS transactions,
    (SELECT md5(string_agg(to_jsonb(e)::text,'' ORDER BY id)) FROM public.payment_ledger_entries e) AS entries, (SELECT md5(string_agg(to_jsonb(b)::text,'' ORDER BY account_id)) FROM public.payment_account_balances b WHERE entry_count>0) AS balances`, [c.id]);
  const findings = (c: Charge) => all("SELECT finding, currency, minor::int AS minor FROM public.rab_loss_findings() WHERE record IN ($1,$2) ORDER BY 1", [c.id, c.party]).then((r) => r.map((x) => [x["finding"], x["currency"], x["minor"]]));
  const held = async (c: Charge): Promise<BookingPaymentRecord> => { const r = await c.side.deps.store.findPaymentByIntent(c.side.deps.provider.id, c.intent.intentRef); assert.ok(r.ok && r.value); return r.value; };

  // ── a: one rule ────────────────────────────────────────────────────────────

  it("a1 SQL and TypeScript work out the same share, net and hold for 3,000 charges, and the one the owner decided", async () => {
    const charges = generated(20_261_218, 3_000);
    const db = await pool.connect();
    let answers: Json[];
    try {
      // The rows go into the real table in one statement, so its own checks admit every one of them. Nothing is kept.
      await db.query("BEGIN; SET LOCAL session_replication_role=replica");
      await db.query("INSERT INTO public.rent_buddy_booking_payments SELECT * FROM jsonb_populate_recordset(NULL::public.rent_buddy_booking_payments,$1::jsonb)", [JSON.stringify(charges.map((c) => c.row))]);
      await db.query(`INSERT INTO public.rab_segment_correction_terms(booking_id,payment_id,actor,reference,delivered_ids,tax_credit_minor,commission_credit_minor,tax_reference)
        SELECT id,id,id,'generated','{}',tax,commission,'generated' FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,tax bigint,commission bigint)`, [JSON.stringify(charges.flatMap((c) => (c.approved ? [{ id: c.row["id"], ...c.approved }] : [])))]);
      await db.query("INSERT INTO public.rab_segment_decisions(booking_id,decided_by,reference,due_minor,currency) SELECT id,id,'generated',due,'USD' FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,due bigint)",
        [JSON.stringify(charges.flatMap((c) => (c.due === null ? [] : [{ id: c.row["id"], due: c.due }])))]);
      // `merged`: the same charge with its losses told as one. `kept`: with the rule's own share stored, what is left for the Buddy.
      answers = (await db.query(`SELECT json_agg(json_build_object('id',p.id,'adjustment',s.adjustment_minor,'target',s.fee_target_minor,'net',c.net_minor,'held',c.held_minor,
          'merged',json_build_array(m.adjustment_minor,m.fee_target_minor),'kept',k.net_minor) ORDER BY p.id) AS a
        FROM public.rent_buddy_booking_payments p JOIN jsonb_to_recordset($1::jsonb) AS x(id uuid,merged jsonb) USING (id)
        CROSS JOIN LATERAL public.rab_loss_share(p) s CROSS JOIN LATERAL public.rab_charge_position(p) c CROSS JOIN LATERAL public.rab_loss_share(jsonb_populate_record(p,jsonb_build_object('disputes',x.merged))) m
        CROSS JOIN LATERAL public.rab_charge_position(jsonb_populate_record(p,jsonb_build_object('loss_adjustment_minor',s.adjustment_minor))) k`,
      [JSON.stringify(charges.map((c) => ({ id: c.row["id"], merged: c.figures.lostMinor === 0 ? {} : { dp_all: { accepted: { state: "lost", amountMinor: c.figures.lostMinor, currency: "JPY", updatedAt: "2026-12-16T09:00:00.000Z" }, reconcile: null } } })))])).rows[0]["a"];
    } finally { await db.query("ROLLBACK"); db.release(); }
    assert.equal(answers.length, charges.length);

    const wrong: unknown[] = [], seen = new Map<string, number>();
    const decision = (due: number | null) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: due === null ? null : { due_minor: due }, error: null }) }) }) }) });
    for (const [i, { row: r, approved, due, evidence, figures }] of charges.entries()) {
      for (const t of charges[i]!.traits) seen.set(t, (seen.get(t) ?? 0) + 1);
      const rule = decided(figures), ts = lossShare(figures), sql = answers[i]!;
      const p = toPayment({ ...r, rab_segment_correction_terms: approved && { tax_credit_minor: approved.tax, commission_credit_minor: approved.commission } });
      const read = await withReviewedRefund(decision(due), { ok: true, value: p }), stored = lossShareOf(read.ok && read.value || p, p, evidence);
      const net = netForRecipientMinor(p) - lostMinor(evidence);
      const got = { sql: [sql["adjustment"], sql["target"], sql["net"], sql["held"]], ts: [ts.adjustmentMinor, ts.feeTargetMinor, net, heldMinor(evidence, "JPY", net)], stored: [stored.adjustmentMinor, stored.feeTargetMinor], merged: sql["merged"], kept: sql["kept"], share: [ts.buddyMinor, ts.platformMinor] };
      const want = { sql: got.ts, ts: [rule.adjustment, rule.feeTarget, ...got.ts.slice(2)], stored: [rule.adjustment, rule.feeTarget], merged: [rule.adjustment, rule.feeTarget], kept: figures.lostMinor === 0 ? rule.earned + figures.feeRefundedMinor - Math.min(figures.feeRefundedMinor, rule.feeTarget)
        : rule.earned - rule.buddy + rule.surplus, share: [rule.buddy, rule.portava] };
      // Told in parts: the Buddy never bears more than for the whole, nor less than a moment before.
      let told = 0, bore = 0, parts = true;
      for (const { accepted } of Object.values(evidence)) if (accepted?.state === "lost") {
        const now = lossShare({ ...figures, lostMinor: told += accepted.amountMinor }).buddyMinor;
        parts &&= now >= bore && now <= ts.buddyMinor;
        bore = now;
      }
      const keeps = ts.buddyMinor + ts.platformMinor === figures.lostMinor && ts.buddyMinor >= 0 && ts.buddyMinor <= Math.max(rule.earned, 0) && parts && bore === ts.buddyMinor;
      if (!keeps || JSON.stringify(got) !== JSON.stringify(want)) wrong.push({ got, want, keeps, figures, evidence });
    }
    assert.deepEqual(wrong.slice(0, 2), [], `${wrong.length} of ${charges.length} charges differ`);
    // The generator still makes every kind of charge this case is about.
    for (const t of ["small", "more than 64 bits when multiplied", "no commission", "the fee is the whole charge", "approved fee", "lost after a reviewed refund alone", "lost after a reviewed refund and an ordinary one", "lost after a review that names no refund", "captured in part", "no refund", "part refund", "whole refund", "no fee back", "part fee back", "all fee back",
      "no provider fee", "provider fee recipient JPY", "provider fee platform JPY", "provider fee recipient USD", "disputes 0", "disputes 1", "disputes 2", "disputes 3", "losses 2", "losses 3", "lost more than was left", "nothing was in the loss",
      "lost", "needs_response", "under_review", "won", "lost, contradicted", "open, contradicted", "won, contradicted", "never accepted",
      "outcome_changed", "amount_changed", "currency_differs", "reopened_after_close", "exceeds_charge", "state_moved", "unreadable"]) assert.ok((seen.get(t) ?? 0) >= 25, `${t}: ${seen.get(t) ?? 0} charges`);
  });

  it("a2 the figures themselves, worked out by hand", () => {
    const usd = { capturedMinor: 4400, refundedMinor: 0, feeCollectedMinor: 800, feeRefundedMinor: 0, providerFeeMinor: 0, approvedFeeMinor: null, lostMinor: 4400 };
    const jpy = { ...usd, capturedMinor: 1000, feeCollectedMinor: 99 };
    for (const [what, figures, buddyMinor, platformMinor, feeTargetMinor, adjustmentMinor] of [
      ["all lost", usd, 3600, 800, 800, 800],
      ["all lost, the fee is back", { ...usd, feeRefundedMinor: 800 }, 3600, 800, 800, 0],
      ["half lost", { ...usd, lostMinor: 2200 }, 1800, 400, 400, 400],
      ["a quarter refunded, the rest lost", { ...usd, refundedMinor: 1100, feeRefundedMinor: 200, lostMinor: 3300 }, 2700, 600, 800, 600],
      ["the same, and the approved fee was all of it", { ...usd, refundedMinor: 1100, feeRefundedMinor: 800, approvedFeeMinor: 900, lostMinor: 3300 }, 3300, 0, 800, 0],
      ["11.00 by a review with 4.00 of the fee, 11.00 the ordinary way, half of the rest lost", { ...usd, refundedMinor: 2200, feeRefundedMinor: 600, approvedFeeMinor: 400, reviewedRefundMinor: 1100, lostMinor: 1100 }, 1000, 100, 700, 100],
      ["the same, and what the review refunded is not known", { ...usd, refundedMinor: 2200, feeRefundedMinor: 600, approvedFeeMinor: 400, reviewedRefundMinor: null, lostMinor: 1100 }, 900, 200, 600, 0],
      ["all refunded, then lost", { ...usd, refundedMinor: 4400, feeRefundedMinor: 800 }, 0, 4400, 800, 4400],
      ["the Buddy paid the provider's 150", { ...usd, providerFeeMinor: 150 }, 3450, 950, 800, 950],
      ["no fee", { ...usd, feeCollectedMinor: 0 }, 4400, 0, 0, 0],
      ["the fee is the charge", { ...usd, feeCollectedMinor: 4400 }, 0, 4400, 4400, 4400],
      ["333 of 1000 yen", { ...jpy, lostMinor: 333 }, 300, 33, 33, 33],
      ["666 of 1000 yen", { ...jpy, lostMinor: 666 }, 600, 66, 66, 66],
      ["1000 of 1000 yen", { ...jpy, lostMinor: 1000 }, 901, 99, 99, 99],
      ["nothing lost, a quarter refunded", { ...usd, refundedMinor: 1100, lostMinor: 0 }, 0, 0, 200, 0],
    ] as const) assert.deepEqual(lossShare(figures), { buddyMinor, platformMinor, feeTargetMinor, adjustmentMinor }, what);
  });

  // ── b: through the provider's webhooks ─────────────────────────────────────

  const PAID = { clearing: -4400, payable: 3600, revenue: 400, tax: 400 };
  /** All of it lost: the Buddy is back at nothing, Portava gave its 8.00, and the tax on the service is still owed. */
  const ALL_LOST = { clearing: 0, payable: 0, revenue: -400, tax: 400 };
  const atProvider = (c: Charge) => ({ buddy: c.side.fake.control.balances().recipients[c.recipient]![c.currency]!, portava: c.side.fake.control.balances().platform[c.currency]! });

  it("b1 one whole loss: 36.00 is the Buddy's and 8.00 Portava's, first in the books and then at the provider, once", async () => {
    const c = await paid(), was = atProvider(c), { opened, lost } = lose(c);
    assert.deepEqual([await books(c), was.buddy], [PAID, 3600]);
    await tell(c, opened);
    assert.deepEqual([await books(c), (await row(c))["state"]], [PAID, "disputed"], "an open dispute books nothing");
    unreachable(c);
    assert.equal((await send(c, lost)).httpStatus, 503, "the fee could not go back yet, so the provider sends it again");
    assert.deepEqual([await books(c), await row(c), atProvider(c)], [ALL_LOST, { state: "reversed", captured: 4400, refunded: 0, feeBack: 0, adjustment: 800 }, was], "the books are complete without it");
    await tell(c, lost);
    const after = { buddy: 4400, portava: was.portava - 800 };
    assert.deepEqual([await books(c), await row(c), atProvider(c)], [ALL_LOST, { state: "reversed", captured: 4400, refunded: 0, feeBack: 800, adjustment: 0 }, after], "the 44.00 the provider takes is all there");
    const journal = await booked(c);
    await hear(c);
    await tell(c, lost, opened);
    assert.deepEqual([await books(c), await booked(c), atProvider(c)], [ALL_LOST, journal, after], "told again, nothing is booked or sent again");
    assert.deepEqual(journal, ["capture", "chargeback", "fee"]);
  });

  it("b2 three partial losses, in every order and with late openings, end where one whole loss does", async () => {
    const BUDDY: Record<number, number> = { 1100: 900, 1500: 1227, 1800: 1472, 2600: 2127, 2900: 2372, 3300: 2700, 4400: 3600 }; // floor(3600 × lost / 4400)
    for (const [n, order] of permutations([1100, 1500, 1800]).entries()) {
      const c = await paid(), parts = order.map((minor) => ({ minor, ...lose(c, minor) }));
      if (n % 2 === 0) await tell(c, ...parts.map((p) => p.opened));
      let lost = 0;
      for (const p of parts) {
        await tell(c, p.lost);
        lost += p.minor;
        assert.equal((await books(c)).payable, 3600 - BUDDY[lost]!, `${order.join(", ")}: after ${lost} lost`);
      }
      if (n % 2 === 1) await tell(c, ...parts.map((p) => p.opened));
      await hear(c);
      assert.deepEqual([await books(c), await row(c), (await booked(c)).filter((k) => k === "chargeback").length], [ALL_LOST, { state: "reversed", captured: 4400, refunded: 0, feeBack: 800, adjustment: 0 }, 3], order.join(", "));
    }
  });

  it("b3 a loss heard before the capture: the capture is booked first, and its own late event adds nothing", async () => {
    const c = await charge(), late = waiting(c), { opened, lost } = lose(c);
    assert.deepEqual([(await row(c))["captured"], await booked(c)], [0, []], "premise: nobody heard of the capture");
    await tell(c, lost);
    const after = [await books(c), await row(c), await booked(c)];
    assert.deepEqual(after, [ALL_LOST, { state: "reversed", captured: 4400, refunded: 0, feeBack: 800, adjustment: 0 }, ["capture", "chargeback", "fee"]]);
    await tell(c, ...late, opened, ...late);
    await hear(c);
    assert.deepEqual([await books(c), await row(c), await booked(c)], after);
  });

  it("b4 a refund reported after a full loss is Portava's too, and a refund that then fails is taken back", async () => {
    const c = await paid();
    await tell(c, lose(c).lost);
    await hear(c);
    const { refundRef } = await refund(c, 1100);
    await hear(c);
    // 44.00 lost and 11.00 refunded of 44.00. The Buddy had 27.00 left of it and bears that; Portava bears the other 17.00.
    assert.deepEqual([await books(c), await row(c)], [{ clearing: 1100, payable: 0, revenue: -1400, tax: 300 }, { state: "reversed", captured: 4400, refunded: 1100, feeBack: 800, adjustment: 1100 }]);
    c.side.fake.control.failRefund(refundRef);
    await hear(c);
    assert.deepEqual([await books(c), await row(c)], [ALL_LOST, { state: "reversed", captured: 4400, refunded: 0, feeBack: 800, adjustment: 0 }]);
  });

  it("b5 a quarter refunded, then the rest lost: the Buddy bears 27.00, what they had left, and Portava 6.00", async () => {
    const c = await paid(), was = atProvider(c);
    await refund(c, 1100);
    await hear(c);
    assert.deepEqual([await books(c), atProvider(c)], [{ clearing: -3300, payable: 2700, revenue: 300, tax: 300 }, { buddy: 2700, portava: was.portava - 200 }]);
    await tell(c, lose(c).lost);
    await hear(c);
    assert.deepEqual([await books(c), await row(c), atProvider(c)], [{ clearing: 0, payable: 0, revenue: -300, tax: 300 }, { state: "reversed", captured: 4400, refunded: 1100, feeBack: 800, adjustment: 0 }, { buddy: 3300, portava: was.portava - 800 }]);
  });

  it("b6 no commission: the Buddy bears all they earned, and Portava only the tax it had taken", async () => {
    // In Britain the seller remits the tax, so Portava takes nothing at all from this charge.
    const british = await paid({ market: "GB", commission: 0 });
    assert.deepEqual(await books(british), { clearing: -4800, payable: 4800, revenue: 0, tax: 0 });
    await tell(british, lose(british).lost);
    await hear(british);
    assert.deepEqual([await books(british), await booked(british), await row(british)], [{ clearing: 0, payable: 0, revenue: 0, tax: 0 }, ["capture", "chargeback"], { state: "reversed", captured: 4800, refunded: 0, feeBack: 0, adjustment: 0 }]);
    const american = await paid({ commission: 0 });
    assert.deepEqual(await books(american), { clearing: -4400, payable: 4000, revenue: 0, tax: 400 });
    await tell(american, lose(american).lost);
    await hear(american);
    assert.deepEqual([await books(american), await row(american)], [{ clearing: 0, payable: 0, revenue: -400, tax: 400 }, { state: "reversed", captured: 4400, refunded: 0, feeBack: 400, adjustment: 0 }]);
  });

  it("b7 yen: 1,000 lost in three parts costs the Buddy 901, as in one, though each part alone rounds to 300", async () => {
    const whole = await paid({ market: "JP", service: 1000, commission: 99 });
    assert.deepEqual(await books(whole), { clearing: -1000, payable: 901, revenue: 99, tax: 0 });
    await tell(whole, lose(whole).lost);
    const c = await paid({ market: "JP", service: 1000, commission: 99 });
    for (const [part, left] of [[333, 601], [333, 301], [334, 0]] as const) {
      await tell(c, lose(c, part).lost);
      await hear(c);
      assert.equal((await books(c)).payable, left);
    }
    assert.deepEqual(await books(c), await books(whole));
    assert.deepEqual([await books(c), (await row(c))["feeBack"]], [{ clearing: 0, payable: 0, revenue: 0, tax: 0 }, 99]);
  });

  // ── c: one transaction ─────────────────────────────────────────────────────

  it("c1 the journal refuses the last of several postings: the payment and the books stay as they were, and the event books them all later", async () => {
    /** The real journal, except that the two sides of one kind of posting no longer agree. `asked` lists what was to be booked. */
    const refusing = (c: Charge, kind: LedgerPostingKind, asked: string[]): PaymentSliceDeps => ({ ...c.side.deps, ledger: { ...c.side.deps.ledger, async prepare(p: LedgerPosting) {
      const r = await c.side.deps.ledger.prepare!(p);
      asked.push(p.kind);
      if (!r.ok || p.kind !== kind) return r;
      const [first, ...rest] = r.posting["entries"] as Json[];
      return { ok: true as const, posting: { ...r.posting, entries: [{ ...first, amount_minor: String(Number(first!["amount_minor"]) + 1) }, ...rest] } };
    } } });
    // One event that says it all: captured, the provider's own fee taken, and a quarter refunded.
    const first = await charge({ side: buddyPaysFee });
    await refund(first, 1100);
    const reported = waiting(first).at(-1)!;
    const second = await paid(), { lost } = lose(second);
    for (const [c, event, kinds, after] of [
      [first, reported, ["capture", "fee", "refund"], { clearing: -3150, payable: 2550, revenue: 300, tax: 300 }],
      [second, lost, ["chargeback", "fee"], ALL_LOST],
    ] as const) {
      const before = await everything(c), already = await booked(c), asked: string[] = [], refusals = bridge.failed.length;
      assert.equal((await send(c, event, refusing(c, kinds.at(-1)!, asked))).httpStatus, 503);
      assert.deepEqual(asked, kinds, "premise: the refused posting is the last of them");
      assert.match(bridge.failed.slice(refusals).join("\n"), /rab_commit_payment :: PL002 /, "the database refused it");
      assert.deepEqual(await everything(c), before);
      await tell(c, event);
      assert.deepEqual([await books(c), await booked(c)], [after, [...already, ...kinds].sort()]);
    }
  });

  it("c2 the payment changed since it was read: nothing is written and nothing is booked", async () => {
    const c = await paid(), p = await held(c), { deps } = c.side, at = new Date().toISOString(), refuse = { ok: false, conflict: true };
    const evidence: DisputeEvidence = { dp_c2: { accepted: { state: "lost", amountMinor: 4400, currency: "USD", updatedAt: at }, reconcile: null } };
    const change = planChange(p, {}, evidence, p, at), ready = await preparePostings(deps, change.postings);
    assert.ok(ready.ok);
    const commit = async (over: Partial<BookingPaymentRecord>) => {
      const { ok, conflict } = await deps.store.commitPayment(c.id, { ...p, ...over }, { state: "reversed", disputes: evidence, lossAdjustmentMinor: change.lossAdjustmentMinor, updatedAt: new Date(Date.parse(p.updatedAt) + 5_000).toISOString() }, ready.ready) as Json;
      return { ok, conflict: conflict ?? false };
    };
    const before = await everything(c);
    for (const stale of [{ updatedAt: new Date(Date.parse(p.updatedAt) - 1).toISOString() }, { state: "processing" }, { intentState: "processing" }, { intentState: null }, { amountCapturedMinor: 4399 }, { amountRefundedMinor: 1 }] as const) {
      assert.deepEqual(await commit(stale), refuse, JSON.stringify(stale));
      assert.deepEqual(await everything(c), before, JSON.stringify(stale));
    }
    assert.deepEqual(await commit({}), { ok: true, conflict: false }, "as it was read, it is written");
    assert.deepEqual([await books(c), await booked(c)], [ALL_LOST, ["capture", "chargeback", "fee"]]);
    const written = await everything(c);
    assert.deepEqual([await commit({}), await everything(c)], [refuse, written], "the same write again finds the payment changed");
  });

  /**
   * Two deliveries that have both read the payment before either writes it. `a` is at the lock before `b` starts, so `a`
   * is written first. Returns how often a write of `b` was refused because the payment had changed.
   */
  async function together(c: Charge, a: WebhookDelivery, b: WebhookDelivery): Promise<number> {
    const writes: string[] = [];
    const watched = (who: string): PaymentSliceDeps => ({ ...c.side.deps, store: { ...c.side.deps.store, commitPayment: async (...args: Parameters<PaymentSliceDeps["store"]["commitPayment"]>) => {
      const w = await c.side.deps.store.commitPayment(...args);
      writes.push(`${who} ${w.ok ? "written" : w.conflict ? "refused" : w.detail}`);
      return w;
    } } });
    const lock = await pause(gate, "rent_buddy_booking_payments", c.id), answers = [send(c, a, watched("a"))];
    try { await lock.waiting(1); answers.push(send(c, b, watched("b"))); await lock.waiting(2); } finally { await lock.resume(); }
    for (const r of await Promise.all(answers)) assert.equal(r.httpStatus, 200, JSON.stringify(r.body));
    assert.equal(writes.find((w) => w.endsWith("written")), "a written", writes.join(", "));
    return writes.filter((w) => w === "b refused").length;
  }

  it("c3 a refund and a loss at the same moment, whichever is written first: each is booked once and both count", async () => {
    for (const lossFirst of [true, false]) {
      const c = await paid(), { lost } = lose(c, 2200);
      await refund(c, 1100);
      const refunded = waiting(c).at(-1)!;
      const refused = await together(c, ...(lossFirst ? [lost, refunded] as const : [refunded, lost] as const));
      assert.ok(refused >= 1, "the second one found the payment changed and worked its figures out again");
      await hear(c);
      // 22.00 of the 33.00 left is lost. Of the Buddy's 27.00 that takes 18.00.
      // Both asked for the fee Portava owes. The Buddy's 27.00 at the provider grew by those 4.00 once.
      assert.deepEqual([await books(c), await row(c), await booked(c), atProvider(c).buddy], [{ clearing: -1100, payable: 900, revenue: -100, tax: 300 },
        { state: "reversed", captured: 4400, refunded: 1100, feeBack: 600, adjustment: 0 }, ["capture", "chargeback", "fee", "refund"], 3100], `loss first: ${lossFirst}`);
    }
  });

  it("c4 the same event delivered twice at once is booked once", async () => {
    const a = await paid(), { lost } = lose(a);
    assert.ok(await together(a, lost, lost) >= 1);
    await hear(a);
    assert.deepEqual([await books(a), await booked(a), (await row(a))["feeBack"]], [ALL_LOST, ["capture", "chargeback", "fee"], 800]);
    const b = await paid();
    await refund(b, 1100);
    const refunded = waiting(b).at(-1)!;
    assert.equal(await together(b, refunded, refunded), 1);
    assert.deepEqual([await books(b), await booked(b)], [{ clearing: -3300, payable: 2700, revenue: 300, tax: 300 }, ["capture", "refund"]]);
  });

  // ── d: what the owner's report finds ───────────────────────────────────────

  it("d1 loss_share_not_booked: a loss accepted before 4393. The provider's next report of it books the share", async () => {
    const c = await paid(), { lost, ref } = lose(c), at = new Date().toISOString();
    const evidence = JSON.stringify({ [ref]: { accepted: { state: "lost", amountMinor: 4400, currency: "USD", updatedAt: at }, reconcile: null } });
    await all("UPDATE public.rent_buddy_booking_payments SET state='reversed', disputes=$2::jsonb, updated_at=now() WHERE id=$1", [c.id, evidence]);
    assert.deepEqual(await findings(c), [["journal_differs_from_payment", "USD", -4400], ["loss_share_not_booked", "USD", 800]], "and its chargeback was not booked either");
    assert.ok((await c.side.deps.ledger.post(planChargebackPosting(await held(c), ref, 4400, at))).ok);
    assert.deepEqual(await findings(c), [["loss_share_not_booked", "USD", 800]]);
    await tell(c, lost);
    assert.deepEqual([await findings(c), await books(c)], [[], ALL_LOST]);
  });

  it("d2 loss_fee_not_returned: Portava's share is booked and its fee is not back yet", async () => {
    const c = await paid(), { lost } = lose(c, 1100);
    unreachable(c);
    assert.equal((await send(c, lost)).httpStatus, 503);
    assert.deepEqual(await findings(c), [["loss_fee_not_returned", "USD", 200]], "2.00 of the fee, not all 8.00");
    await tell(c, lost);
    assert.deepEqual([await findings(c), (await row(c))["feeBack"]], [[], 200]);
  });

  it("d3 loss_cover_not_funded: the Buddy had paid the provider's 1.50, so Portava's share is more than its fee", async () => {
    const c = await paid({ side: buddyPaysFee }), { lost } = lose(c);
    assert.deepEqual(await books(c), { clearing: -4250, payable: 3450, revenue: 400, tax: 400 });
    unreachable(c);
    assert.equal((await send(c, lost)).httpStatus, 503);
    assert.deepEqual(await findings(c), [["loss_cover_not_funded", "USD", 150], ["loss_fee_not_returned", "USD", 800]]);
    await tell(c, lost);
    assert.deepEqual([await findings(c), await row(c)], [[["loss_cover_not_funded", "USD", 150]], { state: "reversed", captured: 4400, refunded: 0, feeBack: 800, adjustment: 150 }]);
    // The provider gives its own fee back: nothing is left for Portava to cover.
    c.side.alter = (s) => ({ ...s, updatedAt: new Date(Date.parse(s.updatedAt) + 60_000).toISOString(), settlement: { ...s.settlement!, providerFee: null } });
    try { await hear(c); } finally { c.side.alter = (s) => s; }
    assert.deepEqual([await findings(c), await books(c), (await row(c))["adjustment"]], [[], ALL_LOST, 0]);
  });

  it("d4 journal_differs_from_payment: somebody reversed a booking by hand. Reversing that puts it right", async () => {
    const c = await paid(), { lost, ref } = lose(c);
    await tell(c, lost);
    await hear(c);
    assert.deepEqual(await findings(c), []);
    const key = `rabpay:${c.id}:dispute:${ref}:lost`;
    await all(reversalSql(lit(key)));
    assert.deepEqual(await findings(c), [["journal_differs_from_payment", "USD", -4400]]);
    await all(reversalSql(`'fixture:'||(SELECT id FROM public.payment_transactions WHERE idempotency_key=${lit(key)})`));
    assert.deepEqual(await findings(c), []);
    // The Buddy's part agrees, and what the provider holds does not.
    const other = await paid(), says = (captured: number, fee: number) => all("UPDATE public.rent_buddy_booking_payments SET amount_captured_minor=$2, platform_fee_collected_minor=$3 WHERE id=$1", [other.id, captured, fee]);
    await says(4300, 700);
    assert.deepEqual(await findings(other), [["journal_differs_from_payment", "USD", -100]]);
    await says(4400, 800);
    assert.deepEqual(await findings(other), []);
    // What the provider holds agrees, and the Buddy's part does not: Portava's share was reversed by hand.
    const third = await paid(), part = lose(third, 1100).lost;
    unreachable(third);
    assert.equal((await send(third, part)).httpStatus, 503);
    const share = await one("SELECT idempotency_key FROM public.payment_transactions WHERE scope='rab_payments' AND starts_with(idempotency_key,'rabpay:'||$1||':lossshare:')", [third.id]);
    await all(reversalSql(lit(share)));
    assert.deepEqual(await findings(third), [["journal_differs_from_payment", "USD", 200], ["loss_fee_not_returned", "USD", 200]]);
    await all(reversalSql(`'fixture:'||(SELECT id FROM public.payment_transactions WHERE idempotency_key=${lit(share)})`));
    assert.deepEqual(await findings(third), [["loss_fee_not_returned", "USD", 200]]);
    await tell(third, part);
    assert.deepEqual(await findings(third), []);
  });

  it("d5 write_off_exceeds_debt: a debt was written off and the bank then sent the payout back. Taking it back puts it right", async () => {
    const c = await paid(), { deps, fake } = c.side, id = randomUUID(), now = new Date().toISOString(), finance = supabaseDisputeFinance(bridge.client);
    const payout: MonthlyPayoutRecord = {
      id, recipientPartyId: c.party, provider: "fake", period: "2026-12", currency: "USD", amountMinor: 3600, state: "planned", idempotencyKey: `payout-${id}`, payoutRef: null, recipientRef: c.recipient, bookingPaymentIds: [c.id],
      holdReason: null, heldBy: null, heldAt: null, releasedBy: null, releasedAt: null, releaseReason: null, carryReason: null, failureCode: null, lastSnapshot: null, createdAt: now, updatedAt: now,
    };
    assert.ok((await deps.store.insertPayout(payout)).ok);
    assert.ok((await deps.store.movePaymentToPayout(await held(c), id, now)).ok);
    fake.control.script.returnNextPayout();
    const { payoutRef } = okValue(await fake.requestPayout({ idempotencyKey: payout.idempotencyKey, kind: "payout", recipientRef: c.recipient, amount: { amountMinor: 3600, currency: "USD" }, reference: { kind: "rab_monthly_payout", id } }));
    fake.control.advancePayout(payoutRef);
    assert.equal(fake.control.advancePayout(payoutRef).state, "paid");
    await hear(c);
    await tell(c, lose(c).lost);
    await hear(c);
    const writeOff = (over: Json) => writeOffDebt(finance, { partyId: c.party, currency: "USD", operatorUserId: operator, reason: "Account closed, case 12", amountMinor: null, seenMinor: 3600, ...over });
    const done = await writeOff({ paymentId: c.id, amountMinor: 3600 });
    assert.equal(done.httpStatus, 200, JSON.stringify(done.body));
    assert.deepEqual([await findings(c), done.body["debtMinor"]], [[], 0], "a debt of 36.00, and 36.00 written off");
    assert.equal(fake.control.advancePayout(payoutRef).state, "returned");
    await hear(c);
    assert.deepEqual(await findings(c), [["write_off_exceeds_debt", "USD", 3600]]);
    assert.equal((await writeOff({ takeBack: true })).body["takenBackMinor"], 3600);
    assert.deepEqual([await findings(c), await all("SELECT kind, amount_minor::int AS minor FROM public.rab_finance_decisions WHERE party_id=$1 ORDER BY recorded_at", [c.party])],
      [[], [{ kind: "debt_written_off", minor: 3600 }, { kind: "write_off_taken_back", minor: -3600 }]]);
  });

  it("d6 a healthy payment is never in the report: paid, refunded, disputed, won, or lost and settled", async () => {
    const steps: Array<[string, (c: Charge) => Promise<unknown>]> = [
      ["paid", async () => {}],
      ["refunded in part", (c) => refund(c, 1100)],
      ["refunded", (c) => refund(c, 4400)],
      ["disputed", async (c) => { c.side.fake.control.openDispute(c.intent.intentRef); }],
      ["won", async (c) => { c.side.fake.control.resolveDispute(c.side.fake.control.openDispute(c.intent.intentRef).disputeRef, "won"); }],
      ["lost", async (c) => { c.side.fake.control.resolveDispute(c.side.fake.control.openDispute(c.intent.intentRef).disputeRef, "lost"); }],
      ["refunded in part, then lost in part", async (c) => { await refund(c, 1100); c.side.fake.control.resolveDispute(c.side.fake.control.openDispute(c.intent.intentRef, "fraudulent", 1234).disputeRef, "lost"); }],
    ];
    for (const [what, step] of steps) {
      const c = await paid();
      await step(c);
      await hear(c);
      assert.deepEqual(await findings(c), [], what);
    }
  });

  // ── e: who may write it ────────────────────────────────────────────────────

  /** What the database says to the last of `statements` as `role`, or null when it is let through. Nothing is kept. */
  async function refusal(role: Role, ...statements: string[]): Promise<{ code: string; message: string } | null> {
    const db = await pool.connect();
    try {
      await db.query(`BEGIN; SET LOCAL ROLE ${role}`);
      for (const s of statements.slice(0, -1)) await db.query(s);
      return await db.query(statements.at(-1)!).then(() => null, (e: { code: string; message: string }) => e);
    } finally { await db.query("ROLLBACK"); db.release(); }
  }
  const as = async (role: Role, ...statements: string[]): Promise<string | null> => (await refusal(role, ...statements))?.code ?? null;

  it("e1 the stored share needs a lost dispute, whoever writes it", async () => {
    const c = await paid(), facts = (state: string) => ({ state, amountMinor: 1100, currency: "USD", updatedAt: new Date().toISOString() });
    const set = (state: string, evidence: Json, minor: number) =>
      `UPDATE public.rent_buddy_booking_payments SET state='${state}', disputes=${lit(JSON.stringify(evidence))}, loss_adjustment_minor=${minor}, updated_at=now() WHERE id='${c.id}'`;
    const LOST = { dp_1: { accepted: facts("lost"), reconcile: null } };
    for (const role of ["service_role", "postgres"] as const) {
      for (const [what, state, evidence] of [
        ["no dispute", "succeeded", {}],
        ["an open one", "disputed", { dp_1: { accepted: facts("needs_response"), reconcile: null } }],
        ["one that was won", "succeeded", { dp_1: { accepted: facts("won"), reconcile: null } }],
        ["one that was won and is now said to be lost", "disputed", { dp_1: { accepted: facts("won"), reconcile: { ...facts("lost"), reason: "outcome_changed" } } }],
        ["a loss that was never accepted", "disputed", { dp_1: { accepted: null, reconcile: { ...facts("lost"), currency: "EUR", reason: "currency_differs" } } }],
      ] as const) assert.equal(await as(role, set(state, evidence, 200)), "23514", `${role}: ${what}`);
      assert.equal(await as(role, set("reversed", LOST, 200)), null, `${role}: premise, a lost one may have it`);
      assert.equal(await as(role, set("reversed", LOST, -1)), "23514", `${role}: never below zero`);
      assert.equal(await as(role, set("reversed", LOST, 200), `UPDATE public.rent_buddy_booking_payments SET state='succeeded', disputes='{}', updated_at=now() WHERE id='${c.id}'`), "23514", `${role}: the loss cannot go and leave its share`);
    }
    // Through the function the worker books with, too.
    const p = await held(c), before = await everything(c);
    const w = await c.side.deps.store.commitPayment(c.id, p, { lossAdjustmentMinor: 200, updatedAt: new Date(Date.parse(p.updatedAt) + 5_000).toISOString() }, []);
    assert.deepEqual([w.ok, await everything(c)], [false, before]);
    assert.match(bridge.failed.at(-1)!, /rab_commit_payment :: 23514 .*rbbp_loss_adjustment/);
  });

  it("e2 travellers and Buddies can call and write none of it, and the API's own role cannot write a decision or call what books one", async () => {
    await paid(); // a Buddy for the decision below to be about
    /** Every function of 4393, and whether the API's own role may call it. */
    const functions: Record<string, boolean> = {
      rab_charge_position: true, rab_payout_position: true, rab_payout_balance: true, rab_payout_credits: true, rab_commit_payment: true, rab_buddy_debt: true, rab_write_off_debt: true, rab_settle_dispute: true, rab_write_off_fare_loss: true, rab_loss_share: true, rab_loss_borne: true, rab_write_offs: true,
      rab_write_payment: false, rab_take_back: false, rab_book_decision: false, rab_portava_account: false, rab_loss_findings: false, rab_payment_books: false, rab_charge_shortfalls: false, rab_credit_payouts: false,
    };
    const found = await all<{ name: string; call: string }>(`SELECT proname AS name, 'SELECT * FROM public.'||proname||'('||coalesce((SELECT string_agg('NULL::'||format_type(t,NULL),',' ORDER BY i) FROM unnest(proargtypes) WITH ORDINALITY q(t,i)),'')||')' AS call
      FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname=ANY($1) ORDER BY 1`, [Object.keys(functions)]);
    assert.deepEqual(found.map((f) => f.name), Object.keys(functions).sort(), "one function of each name");
    // By the function's own refusal: one that may be called can still fail with the same code at a table it reads.
    for (const { name, call } of found) for (const role of ["anon", "authenticated", "service_role"] as const)
      assert.equal((await refusal(role, call))?.message === `permission denied for function ${name}`, !(role === "service_role" && functions[name]), `${role}: ${call}`);

    const insert = `INSERT INTO public.rab_finance_decisions(kind,payment_id,losses,refunded_minor,charge_net_minor,credit_payouts,party_id,currency,amount_minor,operator_id,reason,evidence,previous) SELECT 'debt_written_off',id,'{}',0,0,'{}',recipient_party_id,'USD',1,'${operator}','a synthetic decision','{}','{}' FROM public.rent_buddy_booking_payments LIMIT 1`;
    const changes = ["UPDATE public.rab_finance_decisions SET amount_minor=2", "DELETE FROM public.rab_finance_decisions", "TRUNCATE public.rab_finance_decisions CASCADE"];
    const read = "SELECT 1 FROM public.rab_finance_decisions", share = "UPDATE public.rent_buddy_booking_payments SET loss_adjustment_minor=1";
    for (const role of ["anon", "authenticated", "service_role"] as const) for (const s of [insert, ...changes]) assert.equal(await as(role, s), "42501", `${role}: ${s}`);
    for (const role of ["anon", "authenticated"] as const) for (const s of [read, share]) assert.equal(await as(role, s), "42501", `${role}: ${s}`);
    assert.equal(await as("service_role", read), null, "the API may read them");
    // A decision stands for the owner of the database too.
    assert.equal(await as("postgres", insert), null);
    for (const s of changes) assert.equal(await as("postgres", insert, s), "RB409", s);
  });
});
