/**
 * duplicateDecisions — a booking that was paid twice, and what Finance decided about it.
 *
 * A second payment is always kept and booked. That its money went back does not settle it: the provider's total does not say
 * who gave it back or why, and neither a refund nor a lost dispute says that the payment which stays is a proper one. The
 * owner decided that a record has to say so, for each payment (2026-12-22). There are two such decisions:
 *
 *   returned      this payment was one too many, and all of it went back.
 *   replacement   this payment takes the place of another one of the booking, and all of that one went back.
 *
 * Either way one payment then counts for nothing, and the other one pays for the booking. Money goes back by a refund or by
 * a lost dispute. The decision names each lost dispute it relies on, as it stood then. When a refund fails at the bank
 * later, or one of those disputes turns out otherwise, the booking waits for Finance again. An old decision does not count
 * for what happened after it: when a dispute was won in the end and the money went back in another way, Finance decides anew.
 *
 * A replacement ends for good once Finance has decided `returned` about the payment that took the place: that one is gone,
 * so the payment it stood for counts again, and nothing has to be decided about it a second time.
 */
import { heldDispute } from "./disputeEvidence.js";
import type { BookingPaymentRecord, BookingPaymentStore, Read, RefundRecord } from "./model.js";
import { refundHold } from "./refundAttempts.js";

/** A lost dispute as Finance saw it: the report that said so, and about how much. */
export interface LossReliedOn {
  readonly disputeRef: string;
  readonly amountMinor: number;
  readonly updatedAt: string;
}

export interface DuplicateDecision {
  readonly id: string;
  readonly paymentId: string;
  readonly outcome: "returned" | "replacement";
  /** The payment that `paymentId` takes the place of. Null for `returned`. */
  readonly replacesId: string | null;
  /** The lost disputes by which money of the payment that counts for nothing went back. Empty: all of it was refunded. */
  readonly lost: readonly LossReliedOn[];
}

export interface DuplicateDecisions {
  forBooking(bookingId: string): Promise<Read<readonly DuplicateDecision[]>>;
}

/**
 *   undecided    Finance decided nothing about this payment.
 *   settled      it counts for nothing, by Finance's decision, and all of its money is gone as the decision says.
 *   reopened     Finance decided so, and it is not so, or not any more. Finance has to look again.
 *   unreadable   nobody can say.
 */
export type DuplicateStanding = "undecided" | "settled" | "reopened" | "unreadable";

type RefundsOf = (paymentId: string) => Promise<Read<readonly RefundRecord[]>>;

/** `booking`: all payments of the booking. A replacement counts only where the payment that Finance named took money of it, and was not returned itself. */
export async function duplicateStanding(
  store: Pick<BookingPaymentStore, "readDisputeEvidence">, refundsOf: RefundsOf, p: BookingPaymentRecord, booking: readonly BookingPaymentRecord[], decisions: readonly DuplicateDecision[],
): Promise<DuplicateStanding> {
  const returned = (id: string) => decisions.filter((d) => d.outcome === "returned" && d.paymentId === id), about = returned(p.id);
  for (const d of decisions) {
    const instead = d.outcome === "replacement" && d.replacesId === p.id ? booking.find((o) => o.id === d.paymentId && o.id !== p.id && o.amountCapturedMinor > 0) : undefined;
    if (!instead) continue;
    const gone = await countsForNothing(store, refundsOf, instead, returned(instead.id));
    if (gone === "unreadable") return gone;
    if (gone !== "settled") about.push(d);
  }
  return countsForNothing(store, refundsOf, p, about);
}

/** Does this payment count for nothing by one of these decisions, all of them about it? */
async function countsForNothing(store: Pick<BookingPaymentStore, "readDisputeEvidence">, refundsOf: RefundsOf, p: BookingPaymentRecord, about: readonly DuplicateDecision[]): Promise<DuplicateStanding> {
  if (about.length === 0) return "undecided";
  const refunds = await refundsOf(p.id);
  if (!refunds.ok) return "unreadable";
  if (refundHold(p, refunds.value)) return "reopened";
  if (p.amountRefundedMinor >= p.amountCapturedMinor && about.some((d) => d.lost.length === 0)) return "settled";
  if (about.every((d) => d.lost.length === 0)) return "reopened";
  const disputes = await store.readDisputeEvidence(p.id);
  if (!disputes.ok) return "unreadable";
  if (Object.values(disputes.value).some((d) => d.reconcile !== null)) return "reopened";
  const stands = (l: LossReliedOn): boolean => {
    const now = heldDispute(disputes.value, l.disputeRef)?.accepted;
    return now?.state === "lost" && now.amountMinor === l.amountMinor && Date.parse(now.updatedAt) === Date.parse(l.updatedAt);
  };
  const gone = (d: DuplicateDecision): boolean =>
    d.lost.length > 0 && new Set(d.lost.map((l) => l.disputeRef)).size === d.lost.length && d.lost.every(stands) &&
    d.lost.reduce((n, l) => n + l.amountMinor, p.amountRefundedMinor) >= p.amountCapturedMinor;
  return about.some(gone) ? "settled" : "reopened";
}
