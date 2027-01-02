/**
 * What the refunds recorded on one charge still owe the traveller.
 *
 * A refund the provider took can fail at the bank days later. The money comes back to the Buddy's balance, and the
 * traveller is still owed it. It stays out of payouts until the refund is asked for again, or until Finance decides that
 * it is not (4393, rab_close_failed_refund) and how much of it the traveller was paid outside the provider.
 * rab_refund_attempts and rab_refund_position in 4393 are the same rule in SQL.
 */
import type { BookingPaymentRecord, RefundRecord } from "./model.js";

/** The request an attempt belongs to, and which attempt of it this is. */
export function attemptOf(idempotencyKey: string): { readonly request: string; readonly n: number } {
  const again = /^(.*):again:([0-9]{1,6})$/s.exec(idempotencyKey);
  return again ? { request: again[1]!, n: Number(again[2]) } : { request: idempotencyKey, n: 1 };
}

/** The last attempt of each request. One that was refused before it was sent changes nothing about the one before it. */
export function lastAttempts(refunds: readonly RefundRecord[]): RefundRecord[] {
  const last = new Map<string, RefundRecord>();
  for (const r of refunds) {
    if (r.state === "refused") continue;
    const { request, n } = attemptOf(r.idempotencyKey), held = last.get(request);
    if (!held || n > attemptOf(held.idempotencyKey).n) last.set(request, r);
  }
  return [...last.values()];
}

export const ended = (r: Pick<RefundRecord, "state">): boolean => r.state === "failed" || r.state === "canceled";

/** Finance closed this refund, and it stayed failed. One that the provider reports as made after all counts like any other that was made. */
export const givenUp = (r: Pick<RefundRecord, "state" | "notRepeatedBy">): boolean => !!r.notRepeatedBy && ended(r);

/** How far two clocks may be apart: of two servers, or of a server and the provider. rab_reconcile_refund (4392) allows the same. */
export const CLOCKS_MS = 300_000;

/**
 * When an attempt failed. The provider's own time counts when it is earlier: a refund asked for between the bank's no and
 * the report of it may have been made in its place. A later report about the same failure writes nothing (webhookProcessor.ts).
 */
const failedAt = (r: RefundRecord): number => Math.min(Date.parse(r.updatedAt), r.lastSnapshot ? Date.parse(r.lastSnapshot.updatedAt) : Infinity);

/** The earliest it can have been over: when it was stopped, or failed. One that was only looked up may have failed any time after it was made. */
export const overFrom = (r: RefundRecord): number => (r.state === "refused" ? Date.parse(r.updatedAt) : r.lastSnapshot?.lookedUp ? Date.parse(r.createdAt) : failedAt(r));

/**
 * Was this request over at `at`, with no later attempt on its way yet? It failed, or it was refused and whoever asked was
 * told so. `sending` is about to be sent, so it was not on its way.
 */
const failedBy = (at: number, attempts: readonly RefundRecord[], sending: string): boolean => attempts.some((f) => (ended(f) || f.state === "refused") && overFrom(f) <= at + CLOCKS_MS &&
  !attempts.some((later) => later.idempotencyKey !== sending && later.state !== "refused" && attemptOf(later.idempotencyKey).n > attemptOf(f.idempotencyKey).n && Date.parse(later.firstSentAt ?? later.createdAt) <= at));

/**
 * A refund of this charge that stands, when it and the request sent under `key` may be one decision: whichever was asked for
 * second was asked for after the other had failed or been refused, so support may have made it in its place. Both would then
 * reach the traveller. Two that were both made well before either failed are two decisions.
 */
export function standsInPlace(refunds: readonly RefundRecord[], key: string): RefundRecord | undefined {
  const { request } = attemptOf(key), attempts = (of: string) => refunds.filter((r) => attemptOf(r.idempotencyKey).request === of);
  const first = (of: readonly RefundRecord[]) => Math.min(...of.map((r) => Date.parse(r.createdAt))), ours = attempts(request);
  return lastAttempts(refunds).find((r) => {
    const by = attemptOf(r.idempotencyKey).request, theirs = attempts(by);
    return by !== request && !ended(r) && (failedBy(first(theirs), ours, key) || failedBy(first(ours), theirs, key));
  });
}

/**
 * Was another refund of the charge made, or did one fail, since this one was refused? Its instructions then say too little:
 * it goes out as a new attempt, with a time, an amount and a fee of its own, and the old one keeps when it was refused.
 */
export function othersSince(refunds: readonly RefundRecord[], refused: RefundRecord): boolean {
  const { request } = attemptOf(refused.idempotencyKey), since = Date.parse(refused.updatedAt) - CLOCKS_MS;
  return refunds.some((r) => attemptOf(r.idempotencyKey).request !== request && r.state !== "refused" && (Date.parse(r.createdAt) >= since || (ended(r) && failedAt(r) >= since)));
}

type Counted = Pick<BookingPaymentRecord, "amountCapturedMinor" | "amountRefundedMinor">;

/**
 * Does something that came after this refund explain a press for `askedMinor`? It was given up itself, or at least that much
 * was asked for in other refunds of the charge that failed since it was made. An older server kept no request key beside a
 * refund of everything, so a press for the same amount may then be a new decision.
 */
export function overtaken(p: Counted, refunds: readonly RefundRecord[], row: RefundRecord, askedMinor: number): boolean {
  const { request } = attemptOf(row.idempotencyKey), own = (r: RefundRecord) => attemptOf(r.idempotencyKey).request === request, madeAt = Date.parse(row.createdAt);
  const failedSince = refunds.filter((r) => !own(r) && ended(r) && failedAt(r) >= madeAt).reduce((sum, r) => sum + (r.amountMinor ?? p.amountCapturedMinor), 0);
  return refunds.some((r) => own(r) && givenUp(r)) || (failedSince > 0 && failedSince >= askedMinor);
}

export interface RefundPosition {
  /** All that was decided to go back and has not: asked for, confirmed and not booked yet, or failed and neither repeated nor given up. */
  readonly owedMinor: number;
  /** The part of it that no refund on its way asks for: what those that failed may be owed at most. */
  readonly openMinor: number;
  /** The part of that for refunds Finance gave up, because money that covered them came back since. */
  readonly againMinor: number;
  /** What the charge has given back that neither a refund of ours nor one that was given up explains. */
  readonly unexplainedMinor: number;
  /** As much of that as refunds that failed may be covered by. One that was asked for again counts until it is made. */
  readonly unclearMinor: number;
}

/**
 * What was decided to go back on this charge and has not. rab_refund_position in 4393 is the same rule with the same
 * figures. Every refund that is not given up counts in full. Of one that Finance gave up only what money given back by hand
 * had covered counts, so it is owed again when that money comes back. Nothing more than the charge took is owed, less what
 * the traveller was paid outside the provider or has twice. What a refund of everything lacks because of that is owed as well.
 */
export function refundPosition(p: Counted, refunds: readonly RefundRecord[]): RefundPosition {
  const failedOnce = new Set(refunds.filter(ended).map((r) => attemptOf(r.idempotencyKey).request));
  let decided = 0, underWay = 0, failed = 0, byHand = 0, made = 0;
  for (const r of lastAttempts(refunds)) {
    const minor = r.amountMinor ?? p.amountCapturedMinor, going = r.state === "requested" || r.state === "pending";
    if (r.state === "succeeded") made += minor;
    if (givenUp(r)) { byHand += r.givenUpByHandMinor ?? 0; continue; }
    decided += minor;
    if (going) underWay += minor;
    if (ended(r) || (going && failedOnce.has(attemptOf(r.idempotencyKey).request))) failed += minor;
  }
  const most = p.amountCapturedMinor - paidOutsideMinor(refunds) - hadTwiceMinor(refunds), beside = Math.max(0, p.amountRefundedMinor - made);
  const owedOf = (minor: number): number => Math.max(0, Math.min(most, minor) - p.amountRefundedMinor) + shortMinor(refunds);
  const openMinor = owedOf(decided + byHand - underWay), unexplainedMinor = Math.max(0, beside - byHand);
  return { owedMinor: owedOf(decided + byHand), openMinor, againMinor: Math.min(openMinor, Math.max(0, byHand - beside)), unexplainedMinor, unclearMinor: Math.min(failed, unexplainedMinor) };
}

export const refundOwedMinor = (p: Counted, refunds: readonly RefundRecord[]): number => refundPosition(p, refunds).owedMinor;

/**
 * The refunds that failed and that somebody still has to decide about: nobody asked for them again or gave them up, or
 * they were given up and are owed again.
 */
export function undecidedFailures(p: Counted, refunds: readonly RefundRecord[]): RefundRecord[] {
  const { againMinor } = refundPosition(p, refunds);
  return lastAttempts(refunds).filter((r) => ended(r) && (!r.notRepeatedBy || Math.min(r.givenUpByHandMinor ?? 0, againMinor) > 0));
}

/** What was entered as paid to the traveller outside the provider, in place of refunds that failed. */
export const paidOutsideMinor = (refunds: readonly RefundRecord[]): number => refunds.reduce((sum, r) => sum + (ended(r) ? r.paidOutsideMinor ?? 0 : 0), 0);

/** How much of the refunds that were made the traveller has by a transfer as well. It is given back already (rab_twice_standing). */
export const hadTwiceMinor = (refunds: readonly RefundRecord[]): number => refunds.reduce((sum, r) => sum + (ended(r) ? 0 : r.hadTwiceMinor ?? 0), 0);

/** What a refund of everything lacks. The database names one refund of a charge at most. */
const shortMinor = (refunds: readonly RefundRecord[]): number => refunds.reduce((sum, r) => sum + (r.shortMinor ?? 0), 0);

/**
 * How much of a charge no refund sends because of such entries. An entry whose refund was made after all counts here as well:
 * the traveller may have that money twice, until Finance has looked (rab_settle_made_refund). So does what Finance found then: it is
 * given back already, and only what is missing beside it is sent. Read a moment apart, the same money can be on both. The
 * database's guard holds the same back.
 */
export const heldForOutsideMinor = (refunds: readonly RefundRecord[]): number => refunds.reduce((sum, r) => sum + (r.hadTwiceMinor ?? r.paidOutsideMinor ?? 0), 0);

/**
 * What is known of that money. `confirmedMinor`: Finance has confirmed the transfer that brought it. `perhapsTwiceMinor`: it was
 * entered for a refund that was made after all, so the traveller may have it twice. Until Finance has looked, a confirmation of
 * that entry counts for nothing (rab_transfers). The rest was entered, and nobody has confirmed it.
 */
export function outsideKnown(refunds: readonly RefundRecord[]): { readonly confirmedMinor: number; readonly perhapsTwiceMinor: number } {
  let confirmedMinor = 0, perhapsTwiceMinor = 0;
  for (const r of refunds) {
    if (r.hadTwiceMinor !== undefined) confirmedMinor += r.hadTwiceMinor;
    else if (r.state === "succeeded") perhapsTwiceMinor += r.paidOutsideMinor ?? 0;
    else confirmedMinor += Math.min(r.paidOutsideMinor ?? 0, r.confirmedOutsideMinor ?? 0);
  }
  return { confirmedMinor, perhapsTwiceMinor };
}

/** The refunds that were made after all and then failed again, while the traveller has their money by a transfer. */
export const failedAndHad = (refunds: readonly RefundRecord[]): RefundRecord[] => refunds.filter((r) => ended(r) && (r.hadTwiceMinor ?? 0) > 0);

/** How much that is. Support's list of payments shows it, and a further refund of the payment has to state the same figure (`already_has_money`). */
export const alreadyHasMinor = (refunds: readonly RefundRecord[]): number => failedAndHad(refunds).reduce((sum, r) => sum + (r.hadTwiceMinor ?? 0), 0);

/** Finance gave a refund of everything up. Nobody asks for everything on this charge again; support can still decide an amount. */
export const fullRefundGivenUp = (refunds: readonly RefundRecord[]): boolean => refunds.some((r) => !!r.notRepeatedBy && attemptOf(r.idempotencyKey).request.endsWith(":full"));

/** What was decided to go back on this charge in all, and not given up. Portava's fee goes back with that much. */
export const refundDecidedMinor = (p: Counted, refunds: readonly RefundRecord[]): number =>
  Math.min(p.amountCapturedMinor, lastAttempts(refunds).reduce((sum, r) => sum + (givenUp(r) ? 0 : r.amountMinor ?? p.amountCapturedMinor), 0));

/**
 * One failed, and the charge's total counts money that nothing here explains. Either the provider still counts the failed
 * one, or somebody gave money back by hand, in its place or for something else: only a person can tell, so the charge waits.
 * The report names it as refund_failed_still_counted.
 */
export const failedStillCounted = (p: Counted, refunds: readonly RefundRecord[]): boolean => refundPosition(p, refunds).unclearMinor > 0;

/**
 * Why a refund of this charge keeps it out of payouts, or null. `refund_pending`: its own total does not show one yet that
 * was asked for, is on its way, or is confirmed and not booked. Money that went back by hand can make up for one of ours in
 * that total, so the total that the provider stated beside the refund counts as well, until the charge is read later than
 * that (refund_not_booked in sql/rab-dispute-payout-reconciliation.sql is the same rule). `refund_failed`: one failed at the
 * bank, so its money is back with the Buddy and still owed to the traveller, or the provider still counts it as returned.
 * Only somebody can end that: by asking for the refund again, or by a Finance decision not to. `refund_incomplete`: a refund
 * of everything lacks what the traveller had twice and has not any more. Support refunds that by its amount.
 */
export function refundHold(p: BookingPaymentRecord, refunds: readonly RefundRecord[]): "refund_pending" | "refund_failed" | "refund_incomplete" | null {
  if (refunds.some((r) => r.state === "requested" || r.state === "pending")) return "refund_pending";
  const confirmed = refunds.reduce((n, r) => n + (r.state === "succeeded" ? r.amountMinor ?? p.amountCapturedMinor : 0), 0);
  const read = Date.parse(p.lastSnapshot?.updatedAt ?? "");
  const stated = refunds.some(({ state, lastSnapshot: s }) => state === "succeeded" && (s?.chargeRefundedMinor ?? 0) > p.amountRefundedMinor && !(read > Date.parse(s!.chargeReadAt ?? s!.updatedAt)));
  if (confirmed > p.amountRefundedMinor || stated) return "refund_pending";
  const short = shortMinor(refunds);
  if (refundOwedMinor(p, refunds) > short || failedStillCounted(p, refunds)) return "refund_failed";
  return short > 0 ? "refund_incomplete" : null;
}
