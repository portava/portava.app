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
