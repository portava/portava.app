/**
 * The Buddy webhook worker as it was before 4344, for one dispute delivery. TEST ONLY.
 *
 * 4344 has to hold while this worker is still running, and after its rollback
 * has put it back. A shallow CI checkout does not carry that commit, so this is
 * its dispute path (2617f74b0, webhookProcessor.ts `applyDispute` and the
 * delivery handling around it) with the same calls in the same order:
 * the receipt; on a loss the chargeback FIRST; then a plain, unconditional
 * state write that never mentions `disputes`; then the receipt marked.
 *
 * PREVIOUS_DISPUTE_WORKER names a module exporting `previousWorker` to use
 * instead: the qualification run points it at the code extracted from git.
 */
import { pathToFileURL } from "node:url";
import { planChargebackPosting } from "../../services/payments/bookingPayments/ledgerPostings.ts";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import type { WebhookDelivery } from "../../services/payments/PaymentProvider.ts";

export interface Reply { httpStatus: number; outcome: string | null }
/** `faults` replaces store calls, to stop the worker between two of its steps. */
type Worker = (deps: PaymentSliceDeps, delivery: WebhookDelivery, client: unknown, faults?: Partial<PaymentSliceDeps["store"]>) => Promise<Reply>;

const ported: Worker = async (deps, delivery, _client, faults = {}) => {
  const store = { ...deps.store, ...faults };
  const retry: Reply = { httpStatus: 503, outcome: null };
  const v = await deps.provider.verifyAndParseWebhook(delivery);
  if (v.status !== "ok" || v.value.body.kind !== "dispute") return retry;
  const event = v.value;
  const receipt = await store.recordWebhookEvent(event.provider, event.providerEventId, {
    endpoint: event.endpoint, type: event.providerEventType, occurredAt: event.occurredAt,
  });
  if (!receipt.ok) return retry;
  if (receipt.value.alreadyProcessed) return { httpStatus: 200, outcome: "duplicate" };
  const snap = v.value.body.dispute;
  const found = await store.findPaymentByIntent(deps.provider.id, snap.intentRef);
  if (!found.ok || !found.value) return retry;
  const payment = found.value;
  if (snap.state === "lost") {
    const posted = await deps.ledger.post(planChargebackPosting(payment, snap.disputeRef, snap.amount.amountMinor, event.occurredAt));
    if (!posted.ok) return retry;
  }
  const state = snap.state === "lost" ? "reversed"
    : snap.state === "won" ? (payment.amountRefundedMinor > 0 ? "partially_refunded" : "succeeded")
      : "disputed";
  const w = await store.updatePayment(payment.id, { state, updatedAt: deps.now().toISOString() });
  if (!w.ok) return retry;
  const done = await store.markWebhookEventProcessed(event.provider, event.providerEventId, "applied");
  return done.ok ? { httpStatus: 200, outcome: "applied" } : retry;
};

const override = process.env["PREVIOUS_DISPUTE_WORKER"];
export const previousWorker: Worker = override
  ? ((await import(pathToFileURL(override).href)) as { previousWorker: Worker }).previousWorker
  : ported;
