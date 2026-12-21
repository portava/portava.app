/**
 * Finance settles a refund whose outcome nobody recorded (owner, 2026-12-18; migration 4392).
 *
 * A refund that was sent and never answered stays `pending` with no provider reference, and keeps its charge out of
 * every payout. Asking again settles it for 23 hours (refunds.ts) and the provider's event settles it at any time. This
 * is for the one neither settled.
 *
 * THE OPERATOR DECIDES THAT IT IS SETTLED, NEVER HOW. They give a reason and, for a refund made by hand at the provider,
 * its reference. The outcome is read from the provider here and worked out from that reading in the database, which
 * also checks the operator, writes the audit record and changes the refund in one transaction. Anything the reading does
 * not prove is refused and changes nothing.
 *
 * NO REFUND IS SENT from here, so no run of it, repeated or concurrent, can refund anybody twice. The one thing the provider
 * is asked to do is to give back part of Portava's fee, always as a total, once: what is still due for our refunds of the
 * charge, one that somebody made by hand in place of ours included (webhookProcessor.ts, returnRefundFee), and, with any
 * refund of a charge that also lost a dispute, what is still due for that loss (applyIntent, lossShare.ts).
 *
 * THE MONEY is booked afterwards by applyIntent, the function the provider's own events go through, from the same
 * counters and so under the same journal keys: whichever of the two comes first books it, and the other adds nothing. A
 * run that stopped between the two is finished by running it again.
 */
import type { RefundSearch, RefundSnapshot } from "../PaymentProvider.js";
import { intentHandle } from "../PaymentProvider.js";
import { outcome, refusal, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import { readFail, readOk, type BookingPaymentRecord, type Read, type RefundRecord } from "./model.js";
import { PAYMENT_COLUMNS, REFUND_COLUMNS, projectRefundSnapshot, toPayment, toRefund } from "./supabaseStore.js";
import { applyIntent, feeProblem, returnRefundFee } from "./webhookProcessor.js";

/** The reading, as rab_reconcile_refund takes it and the audit record keeps it. */
export interface RefundEvidence {
  readonly provider: string;
  readonly account: string | null;
  readonly intentRef: string;
  readonly currency: string;
  readonly livemode: boolean;
  readonly capturedMinor: number;
  readonly refundedMinor: number;
  readonly refunds: ReadonlyArray<{ readonly ref: string; readonly state: string; readonly amountMinor: number; readonly currency: string; readonly requestKey: string | null; readonly createdAt: string }>;
  readonly complete: boolean;
  readonly requestIds: readonly string[];
  readonly checkedAt: string;
  /** The only part an operator supplies. */
  readonly namedRef: string | null;
}

/** What 4392 gives Finance. Separate from the payment store: no other code may settle anything through it. */
export interface RefundFinance {
  isOperator(userId: string): Promise<Read<boolean>>;
  load(refundId: string): Promise<Read<{ readonly refund: RefundRecord; readonly payment: BookingPaymentRecord } | null>>;
  settle(decision: { readonly operatorUserId: string; readonly refund: RefundRecord; readonly reason: string; readonly evidence: RefundEvidence; readonly snapshot: RefundSnapshot | null }): Promise<Read<Record<string, unknown>>>;
}

/** One read or command of Finance's. A failure says nothing about whether a command was carried out. */
export async function financeRead<T>(q: PromiseLike<{ data: unknown; error: unknown }>, map: (data: unknown) => T): Promise<Read<T>> {
  try {
    const { data, error } = await q;
    return error ? readFail(String((error as { code?: unknown }).code ?? "finance read failed")) : readOk(map(data));
  } catch {
    return readFail("finance read threw");
  }
}

export const isFinanceOperator = (sc: any, userId: string): Promise<Read<boolean>> => financeRead(sc.rpc("rab_finance_operator", { p_user: userId }), (v) => v === true);

/** Who is asking and why, before anything is read or said about the money. The database checks both again beside the write. */
export async function admitOperator(finance: Pick<RefundFinance, "isOperator">, userId: string, given: unknown): Promise<{ readonly ok: true; readonly reason: string } | { readonly ok: false; readonly answer: SliceOutcome }> {
  const no = (answer: SliceOutcome) => ({ ok: false as const, answer });
  const operator = await finance.isOperator(userId);
  if (!operator.ok) return no(refusal(503, "degraded_unavailable", "Finance's records could not be read. Nothing was changed."));
  if (!operator.value) return no(refusal(403, "not_a_finance_operator", "Only a Finance operator can do this."));
  const reason = typeof given === "string" ? given.trim() : "";
  return reason.length < 5 || reason.length > 2000 ? no(refusal(400, "invalid_request", "A reason of 5 to 2,000 characters is required.")) : { ok: true, reason };
}

export function supabaseRefundFinance(sc: any): RefundFinance {
  const read = financeRead;
  return {
    isOperator: (userId) => isFinanceOperator(sc, userId),
    async load(refundId) {
      const refund = await read(sc.from("rent_buddy_payment_refunds").select(REFUND_COLUMNS).eq("id", refundId).maybeSingle(), (r) => (r ? toRefund(r as Record<string, unknown>) : null));
      if (!refund.ok || refund.value === null) return refund as Read<null>;
      const payment = await read(sc.from("rent_buddy_booking_payments").select(PAYMENT_COLUMNS).eq("id", refund.value.bookingPaymentId).maybeSingle(), (r) => (r ? toPayment(r as Record<string, unknown>) : null));
      if (!payment.ok || payment.value === null) return readFail("the refund's payment could not be read");
      return readOk({ refund: refund.value, payment: payment.value });
    },
    settle: (d) => read(sc.rpc("rab_reconcile_refund", {
      p_operator: d.operatorUserId, p_refund: d.refund.id, p_reason: d.reason, p_seen: d.refund.updatedAt, p_evidence: d.evidence, p_snapshot: projectRefundSnapshot(d.snapshot),
    }), (v) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : { refused: "unreadable_answer" })),
  };
}

/** Why a reading settled nothing, in words an operator can act on. */
const INCONCLUSIVE: Record<string, string> = {
  window_open: "The provider has no such refund yet, and it was asked for less than 24 hours ago. It could still be made. Try again after that.",
  in_flight: "This refund was sent a moment ago and may still be on its way. Try again in a few minutes.",
  list_incomplete: "This charge has more refunds at the provider than could be read, so nothing is proven.",
  totals_disagree: "The provider's refunds do not add up to what it says went back on the charge. Try again shortly.",
  old_reading: "The provider was read too long ago.",
  unexplained_refund: "The provider has a refund on this charge that no record here explains. If somebody made it by hand in place of this one, after this one was asked for, run this again with its reference.",
  two_refunds_for_one_request: "The provider has two refunds for this one request. Settle this with the provider first.",
  recorded_refund_not_found: "The provider does not list the refund recorded here.",
};
const REFUSED: Record<string, readonly [number, string]> = {
  not_a_finance_operator: [403, "Only a Finance operator can settle a refund."],
  invalid_request: [400, "A reason of 5 to 2,000 characters is required."],
  not_found: [404, "Refund not found."],
  refund_changed: [409, "This refund changed while the provider was being read. Run this again."],
  evidence_does_not_match: [409, "What the provider answered does not match this payment. Nothing was changed."],
  reference_does_not_match: [409, "That reference is not a refund that gave this charge's money back after this one was asked for. Nothing was changed."],
  other_refund_recorded: [409, "Another refund of the provider is already recorded here. Nothing was changed."],
  belongs_to_another_refund: [409, "That refund belongs to another request. Nothing was changed."],
  amount_differs: [409, "The provider refunded another amount than was asked for. Nothing was changed."],
  already_closed: [409, "This refund is already closed."],
  already_decided: [409, "Finance has already decided this, and the refund has changed since. Look at its history."],
};

const evidenceOf = (s: RefundSearch, provider: string, checkedAt: string, namedRef: string | null): RefundEvidence => ({
  provider, account: s.intent.recipientRef, intentRef: s.intent.intentRef, currency: s.intent.amount.currency, livemode: s.intent.livemode,
  capturedMinor: s.intent.amountCapturedMinor, refundedMinor: s.intent.amountRefundedMinor,
  refunds: s.seen.map((r) => ({ ref: r.refundRef, state: r.state, amountMinor: r.amount.amountMinor, currency: r.amount.currency, requestKey: r.requestKey, createdAt: r.createdAt })),
  complete: s.complete, requestIds: s.requestIds, checkedAt, namedRef,
});

export interface RefundReconciliationRequest {
  readonly refundId: string;
  /** From the verified token, never from the body. */
  readonly operatorUserId: string;
  readonly reason: unknown;
  readonly reference?: unknown;
}

export async function reconcileRefund(deps: PaymentSliceDeps, finance: RefundFinance, req: RefundReconciliationRequest): Promise<SliceOutcome> {
  const refused = (why: string, extra: Record<string, unknown> = {}) => {
    const [status, message] = REFUSED[why] ?? [503, "This could not be settled now. Nothing was changed."];
    return refusal(status, why, message, extra);
  };
  const admitted = await admitOperator(finance, req.operatorUserId, req.reason);
  if (!admitted.ok) return admitted.answer;
  const { reason } = admitted;
  const reference = req.reference ?? null;
  if (reference !== null && (typeof reference !== "string" || !/^[\w.:-]{1,255}$/.test(reference))) return refusal(400, "invalid_reference", "That is not a provider reference.");
  if (!deps.provider.findRefund) return refusal(503, "capability_not_supported", "The payment provider cannot look a refund up.");

  // Twice, because a provider's event or another operator may settle it while the provider is being read. Reading again
  // then finds it settled, and says so.
  for (let attempt = 1; ; attempt++) {
    const held = await finance.load(req.refundId);
    if (!held.ok) return refusal(503, "degraded_unavailable", "The refund could not be read. Nothing was changed.");
    if (!held.value) return refused("not_found");
    const { refund, payment } = held.value;
    if (refund.provider !== deps.provider.id || payment.provider !== deps.provider.id) return refusal(409, "other_provider", "This refund was made through another payment provider than the one configured.");
    const handle = intentHandle({ intentRef: payment.intentRef ?? "", chargeModel: payment.chargeModel, recipientRef: payment.recipientRef });
    const checkedAt = deps.now().toISOString();
    const search = await deps.provider.findRefund({ intent: handle, requestKey: refund.idempotencyKey, refundRef: refund.refundRef ?? reference });
    if (search.status !== "ok") return refusal(503, "provider_unavailable", "The payment provider could not be read. Nothing was changed.", { reason: search.reason });

    const evidence = evidenceOf(search.value, deps.provider.id, checkedAt, reference);
    const settled = await finance.settle({ operatorUserId: req.operatorUserId, refund, reason, evidence, snapshot: search.value.refund });
    // No answer is not a refusal: it may have been settled. Running this again finds out.
    if (!settled.ok) return refusal(503, "outcome_unknown", "Whether this was recorded is not known. Run this again to find out.");
    const a = settled.value, why = typeof a["refused"] === "string" ? a["refused"] : null;
    if (why === "refund_changed" && attempt < 2) continue;
    if (why === "not_conclusive") return refusal(409, "not_conclusive", INCONCLUSIVE[String(a["why"])] ?? "The provider's answer does not settle this. Nothing was changed.", { why: a["why"] });
    if (why) return refused(why, typeof a["state"] === "string" ? { state: a["state"] } : {});

    const answer = {
      refundId: refund.id, outcome: a["outcome"], state: a["state"], refundRef: search.value.refund?.refundRef ?? null,
      reconciliationId: a["reconciliationId"] ?? null, replayed: a["replayed"] === true,
    };
    // Always, not only for a refund that was made: the same reading may hold money whose own event never came.
    const booked = await applyIntent(deps, search.value.intent, search.value.checkedAt);
    if (booked !== "applied" && booked !== "stale") {
      return refusal(503, "recorded_not_booked", "The refund is settled, and the books could not be brought up to date yet. Run this again to finish.", answer);
    }
    // Portava's part of the fee goes back with it. A refund made by hand in its place may not have returned any. An operator
    // waits for this answer, so a refusal that asking again may not change is named as well.
    if (a["outcome"] === "made" && search.value.refund) {
      const fee = await returnRefundFee(deps, search.value.intent.intentRef, { byHand: !search.value.refund.requestKey });
      if (fee?.state === "pending" || feeProblem(fee) !== null) return refusal(503, "fee_not_returned", "The refund is settled and booked, and Portava's part of the fee could not be given back yet. Run this again to finish.", answer);
    }
    return outcome(200, answer);
  }
}
