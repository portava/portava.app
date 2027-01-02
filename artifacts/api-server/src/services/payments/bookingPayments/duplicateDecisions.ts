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
 * Either way one payment then counts for nothing, and the other one pays for the booking. Money goes back by a refund,
 * by a bank transfer that Finance confirmed in place of a failed one, or by a lost dispute. The decision names each lost
 * dispute it relies on, as it stood then. When a refund fails at the bank later, or one of those disputes turns out
 * otherwise, the booking waits for Finance again. An old decision does not count for what happened after it: when a
 * dispute was won in the end and the money went back in another way, Finance decides anew.
 *
 * A replacement ends for good once Finance has decided `returned` about the payment that took the place: that one is gone,
 * so the payment it stood for counts again, and nothing has to be decided about it a second time. In the same way a decision
 * that does not hold any more is over once Finance has decided later that this very payment is the one that stays, and that
 * holds: otherwise nothing could ever end it.
 */
import { confirmedMinor, withTransfers, type ConfirmedTransfer } from "./confirmedTransfers.js";
import { heldDispute } from "./disputeEvidence.js";
import type { BookingPaymentRecord, BookingPaymentStore, Read, RefundRecord } from "./model.js";
import { hadTwiceMinor, refundHold } from "./refundAttempts.js";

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
  /** The payments that count beside the one that counts for nothing, as Finance decided it. */
  readonly stays: readonly string[];
}

export interface DuplicateDecisions {
  /** In the order in which they were decided. */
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

/** `booking`: all payments of the booking, and `transfers` those that Finance confirmed for them. A replacement counts only where the payment that Finance named took money of it, and was not returned itself. */
export async function duplicateStanding(
  store: Pick<BookingPaymentStore, "readDisputeEvidence">, refundsOf: RefundsOf, p: BookingPaymentRecord, booking: readonly BookingPaymentRecord[], decisions: readonly DuplicateDecision[],
  transfers: readonly ConfirmedTransfer[] = [],
): Promise<DuplicateStanding> {
  const returned = (id: string) => decisions.filter((d) => d.outcome === "returned" && d.paymentId === id), about = returned(p.id);
  for (const d of decisions) {
    const instead = d.outcome === "replacement" && d.replacesId === p.id ? booking.find((o) => o.id === d.paymentId && o.id !== p.id && o.amountCapturedMinor > 0) : undefined;
    if (!instead) continue;
    const gone = await countsForNothing(store, refundsOf, instead, returned(instead.id), transfers);
    if (gone === "unreadable") return gone;
    if (gone !== "settled") about.push(d);
  }
  const standing = await countsForNothing(store, refundsOf, p, about, transfers);
  if (standing !== "reopened") return standing;
  // The last decision that this very payment stays, and that holds. What was decided before it is over.
  let stays = -1;
  for (const [n, d] of decisions.entries()) {
    const gone = d.stays.length === 1 && d.stays[0] === p.id ? booking.find((o) => o.id === (d.replacesId ?? d.paymentId) && o.amountCapturedMinor > 0) : undefined;
    const now = gone ? await countsForNothing(store, refundsOf, gone, [d], transfers) : "undecided";
    if (now === "unreadable") return now;
    if (now === "settled") stays = n;
  }
  return about.some((d) => decisions.indexOf(d) > stays) ? "reopened" : "undecided";
}

/** Does this payment count for nothing by one of these decisions, all of them about it? */
async function countsForNothing(store: Pick<BookingPaymentStore, "readDisputeEvidence">, refundsOf: RefundsOf, p: BookingPaymentRecord, about: readonly DuplicateDecision[], transfers: readonly ConfirmedTransfer[]): Promise<DuplicateStanding> {
  if (about.length === 0) return "undecided";
  const refunds = await refundsOf(p.id);
  if (!refunds.ok) return "unreadable";
  const own = withTransfers(refunds.value, transfers);
  if (refundHold(p, own)) return "reopened";
  const backMinor = p.amountRefundedMinor + confirmedMinor(transfers, { paymentId: p.id }) + hadTwiceMinor(own);
  if (backMinor >= p.amountCapturedMinor && about.some((d) => d.lost.length === 0)) return "settled";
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
    d.lost.reduce((n, l) => n + l.amountMinor, backMinor) >= p.amountCapturedMinor;
  return about.some(gone) ? "settled" : "reopened";
}
