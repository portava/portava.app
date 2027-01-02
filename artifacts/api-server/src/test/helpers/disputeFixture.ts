/**
 * Buddy dispute fixtures over a migrated PostgreSQL: the real store, journal
 * adapter and webhook worker, through the psql bridge. Not a test file.
 *
 * Payment rows are inserted in one superuser transaction with
 * session_replication_role = replica, which skips the insert guards and the
 * booking foreign key for that insert only. Everything after it is the
 * worker's own statements as service_role.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { exec, rows, scalar } from "../db/localDb.ts";
import { creatorPsqlClient } from "../db/creatorLedgerPsqlClient.ts";
import { ensurePaymentAccount } from "../../services/payments/PaymentLedger.ts";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.ts";
import { supabaseBookingPaymentStore } from "../../services/payments/bookingPayments/supabaseStore.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import type { DisputeSnapshot, PaymentProvider, PaymentWebhookEvent, WebhookDelivery } from "../../services/payments/PaymentProvider.ts";
import { previousWorker, type Reply } from "./previousDisputeWorker.ts";

export interface HeldRow { state: string; disputes: Record<string, { accepted: Facts | null; reconcile: (Facts & { reason: string }) | null }> }
export interface Facts { state: string; amountMinor: number; currency: string; updatedAt: string }
export interface Report { id: string; tag: string; state: DisputeSnapshot["state"]; at: number; ref?: string; amountMinor?: number; currency?: string }

const START = Date.parse("2026-12-16T09:00:00.000Z");
/** The provider's clock: `m` minutes into the dispute. */
export const at = (m: number): string => new Date(START + m * 60_000).toISOString();

export function disputeFixture(run: string, provider: string) {
  const base = creatorPsqlClient();
  // The bridge models hinted embeds only; the dispute path does not read the correction terms.
  const client = {
    ...base,
    from(table: string) {
      const b = base.from(table);
      if (table !== "rent_buddy_booking_payments") return b;
      const select = b.select;
      b.select = (c?: string) => select(c?.replace(",rab_segment_correction_terms(tax_credit_minor,commission_credit_minor)", ""));
      return b;
    },
  };
  const store = supabaseBookingPaymentStore(client);
  const ledger = paymentLedgerAdapter(client);
  const deps = {
    provider: {
      id: provider,
      // This provider cannot give a platform fee back, so Portava's share of a loss stays an adjustment in the books (4393).
      capabilities: () => ({ exactPlatformFeeReturn: false }),
      // Verification is the provider adapter's job, proven in its own suites; here a delivery IS its event.
      async verifyAndParseWebhook(d: WebhookDelivery) { return { status: "ok", value: JSON.parse(d.rawBody) as PaymentWebhookEvent }; },
    } as unknown as PaymentProvider,
    store, ledger, now: () => new Date(),
  } as unknown as PaymentSliceDeps;
  /** One report of one dispute on the payment `tag`. `at` is the provider's minute. */
  const delivery = (r: Report): WebhookDelivery => ({
    rawBody: JSON.stringify({
      provider, providerEventId: `evt_${r.id}_${run}`, endpoint: "connect", providerEventType: "dispute.updated", livemode: false,
      occurredAt: at(r.at), accountRef: `acct_${run}`,
      body: { kind: "dispute", dispute: {
        disputeRef: r.ref ?? `dp_${r.tag}`, intentRef: `pi_${r.tag}_${run}`, recipientRef: `acct_${run}`, state: r.state,
        amount: { amountMinor: r.amountMinor ?? 4400, currency: r.currency ?? "USD" }, reasonCode: "fraudulent", livemode: false, updatedAt: at(r.at),
      } },
    }),
    headers: {}, endpoint: "connect",
  });
  return {
    client, store, ledger, deps, delivery,
    async account(buddy: string, currency = "USD"): Promise<string> {
      const acct = await ensurePaymentAccount(client, { owner: { kind: "user", profileId: buddy }, accountType: "user_payable", currency });
      if (!acct.ok) throw new Error("the buddy's payable account");
      return scalar(`SELECT owner_id FROM public.payment_accounts WHERE id='${acct.accountId}'`)!;
    },
    /** One captured payment of 4400 minor units for `tag`, in USD unless `currency` says otherwise. */
    seed(party: string, tag: string, o: { state?: string; refunded?: number; currency?: string } = {}): string {
      const id = randomUUID();
      exec(`SET session_replication_role = replica;
        INSERT INTO public.rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,intent_ref,recipient_ref,recipient_party_id,
          charge_model,state,intent_state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,commission_minor,
          platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,
          amount_captured_minor,amount_refunded_minor,platform_fee_collected_minor,updated_at)
        VALUES ('${id}','${randomUUID()}',1,'${provider}','k-${id}','pi_${tag}_${run}','acct_${run}','${party}','direct','${o.state ?? "succeeded"}','succeeded','${o.currency ?? "USD"}',
          4400,4000,0,0,400,400,0,0,1000,'fixture','fake','US','US',4400,${o.refunded ?? 0},400,'2026-12-16T08:00:00Z');
        SET session_replication_role = origin;`, { single: true });
      return id;
    },
    /** A loss as a worker from before 4393 left it when the journal could not be reached: accepted, and nothing booked for it. */
    acceptOnly(id: string, r: Report): void {
      const accepted = { state: "lost", amountMinor: r.amountMinor ?? 4400, currency: r.currency ?? "USD", updatedAt: at(r.at) };
      exec(`SET ROLE service_role; UPDATE public.rent_buddy_booking_payments SET state='reversed', updated_at=now(),
        disputes='${JSON.stringify({ [r.ref ?? `dp_${r.tag}`]: { accepted, reconcile: null } })}' WHERE id='${id}';`, { single: true });
    },
    async current(r: Report): Promise<Reply> {
      const x = await processPaymentWebhook(deps, delivery(r));
      return { httpStatus: x.httpStatus, outcome: (x.body["outcome"] as string | undefined) ?? null };
    },
    previous: (r: Report, faults?: Partial<PaymentSliceDeps["store"]>): Promise<Reply> => previousWorker(deps, delivery(r), client, faults),
  };
}

export const held = (id: string): HeldRow => rows<HeldRow>(`SELECT state, disputes FROM public.rent_buddy_booking_payments WHERE id='${id}'`)[0]!;
/** Each Buddy chargeback of one payment, with its entry count and their sum. */
export const chargebacks = (id: string) => rows<{ ref: string; amount: number; entries: number; sum: number }>(
  `SELECT substring(t.idempotency_key from ':dispute:(.+):lost$') AS ref, t.original_amount_minor AS amount,
          (SELECT count(*) FROM public.payment_ledger_entries e WHERE e.transaction_id=t.id) AS entries,
          (SELECT sum(e.amount_minor) FROM public.payment_ledger_entries e WHERE e.transaction_id=t.id)::int AS sum
     FROM public.payment_transactions t WHERE t.scope='rab_payments' AND t.kind='chargeback' AND t.idempotency_key LIKE 'rabpay:${id}:%' ORDER BY 1`);

/** A person runs the report once. The suites run it a hundred times, and a server that has JIT would compile it each time, for seconds. */
process.env.PGOPTIONS ??= "-c jit=off";
/** The owner's report as its file has it, and its three queries: what is unresolved, what is waiting, and the journal per currency. */
export const REPORT = readFileSync(new URL("../../../sql/rab-dispute-payout-reconciliation.sql", import.meta.url), "utf8");
export const [UNRESOLVED, WAITING, PER_CURRENCY] = REPORT.replace(/--.*$/gm, "").split(";").map((q) => q.trim()).filter((q) => /^(WITH|SELECT)/.test(q)) as [string, string, string];
export interface Finding { area: string; finding: string; record: string | null; provider_ref: string | null; currency: string | null; minor: number | null }

/** What Finance does to a wrong Buddy posting: the journal's own reversal of it, entry for entry. `key` is a SQL expression. */
export const reversalSql = (key: string, scope = "rab_payments"): string => `SELECT public.payment_post_transaction(jsonb_build_object('scope',t.scope,'idempotency_key','fixture:'||t.id,'kind','reversal','reverses_transaction_id',t.id,
  'currency',t.currency,'original_currency',t.original_currency,'original_amount_minor',t.original_amount_minor::text,'cause_kind',t.cause_kind,'cause_id',t.cause_id,'subject_kind',t.subject_kind,
  'subject_id',t.subject_id,'beneficiary_account_id',(SELECT e.account_id FROM public.payment_ledger_entries e WHERE e.transaction_id=t.id AND e.amount_minor<0 LIMIT 1),'attribution_version',t.attribution_version,'occurred_at','2026-12-17T00:00:00Z',
  'entries',(SELECT jsonb_agg(jsonb_build_object('account_id',e.account_id,'amount_minor',(-e.amount_minor)::text,'entry_reason',e.entry_reason)) FROM public.payment_ledger_entries e WHERE e.transaction_id=t.id)))
  FROM public.payment_transactions t WHERE t.scope='${scope}' AND t.idempotency_key=${key}`;

/** Hold one row (or, without an id, every write to the table) in the test's own transaction until `n` sessions wait behind it. */
export async function pause(db: { query(sql: string, args?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> }, table: string, id?: string) {
  await db.query("BEGIN");
  await (id ? db.query(`SELECT 1 FROM public.${table} WHERE id=$1 FOR UPDATE`, [id]) : db.query(`LOCK TABLE public.${table} IN SHARE MODE`));
  return {
    async waiting(n: number): Promise<void> {
      for (let i = 0; i < 400; i++) {
        await db.query("SELECT pg_stat_clear_snapshot()"); // the view is otherwise read once per transaction
        const { rows: [seen] } = await db.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND pid<>pg_backend_pid()");
        if (Number(seen!["n"]) >= n) return;
        await new Promise((done) => setTimeout(done, 25));
      }
      throw new Error(`fewer than ${n} sessions reached the paused ${table}`);
    },
    resume: () => db.query("COMMIT"),
  };
}
