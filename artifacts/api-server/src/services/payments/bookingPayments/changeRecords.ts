/**
 * changeRecords — where the agreed changes of a booking come from, what Finance recorded for them, and when they keep a
 * charge out of payouts.
 *
 * The booking side writes instructions and never changes one. Finance writes adjustments: one for each change on each charge
 * it touches, BEFORE any money moves. An adjustment is the obligation. A refund that fails, or a server that stops, leaves
 * it standing, and whoever comes next carries it out under the same key (changeRefunds.ts).
 *
 * changeStore.ts reads and writes it. No server is given that yet: its tables need a migration that Codex numbers. Without
 * it no booking has changes, and everything that asks here behaves as it did before.
 */
import { disputeHolds, planCancellation, planPriceChanges, readInstructions, type Checked, supplementsOf, walkPrices, waitsByItself, priceRefundKey, type AdjustmentInstruction, type AdjustmentPart, type ChangeInput, type DeliveredPay, type DeliveryDecision, type Held, type HeldReason, type Outstanding, type SupplementLink } from "./changeAccounting.js";
import { confirmedMinor, transfersOf, withTransfers, type ConfirmedTransfer } from "./confirmedTransfers.js";
import type { PaymentSliceDeps } from "./deps.js";
import { duplicateStanding } from "./duplicateDecisions.js";
import type { BookingPaymentRecord, Read, RefundRecord, Write } from "./model.js";
import { mayStillBeTaken } from "./openAttempts.js";
import { lostMinor } from "./lossShare.js";
import { attemptOf, CLOCKS_MS, ended, fullRefundGivenUp, givenUp, hadTwiceMinor, lastAttempts, paidOutsideMinor, refundHold, refundPosition } from "./refundAttempts.js";

/** An adjustment as it is kept: the amounts by component, the change they come from, and the refund that carries them out. */
export interface AdjustmentRecord extends AdjustmentPart {
  /** The idempotency key of its refund. A cancellation's is the key of the full refund. */
  readonly request: string;
  readonly bookingId: string;
  readonly reason: "price_reduced" | "material_change_declined" | "reconfirmation_expired";
  readonly initiator: AdjustmentInstruction["initiator"];
  /** The first price that was agreed, the one before this change, and the one after it. */
  readonly originalServiceMinor: number;
  readonly previousServiceMinor: number;
  readonly revisedServiceMinor: number;
  readonly currency: string;
  readonly consent: AdjustmentInstruction["consent"];
  readonly delivery: AdjustmentInstruction["delivery"];
  readonly decidedAt: string;
  readonly recordedAt: string;
  /** Finance's decision that other money had given this back already. It then has no refund of its own. */
  readonly coveredBy: string | null;
}

/**
 * Finance's word on money that went back on a charge beside its lower prices: was it given for this change, or for something
 * else? The last one counts, until the change is carried out. One whose own refund was never asked for, or was closed by
 * Finance after it had failed, can still have been paid by other money, so Finance can say so after it was recorded as well.
 */
export interface RefundCover {
  readonly id: string;
  readonly changeId: string;
  readonly paymentId: string;
  readonly covers: boolean;
}

export interface CompensationRecord extends DeliveredPay {
  readonly bookingId: string;
  readonly recordedAt: string;
}

export interface ChangeRecords {
  listInstructions(bookingId: string): Promise<Read<readonly AdjustmentInstruction[]>>;
  listSupplementLinks(bookingId: string): Promise<Read<readonly SupplementLink[]>>;
  listAdjustments(bookingId: string): Promise<Read<readonly AdjustmentRecord[]>>;
  readDelivery(bookingId: string): Promise<Read<DeliveryDecision | null>>;
  readCompensation(bookingId: string): Promise<Read<CompensationRecord | null>>;
  /** In the order in which they were decided. */
  listRefundCovers(bookingId: string): Promise<Read<readonly RefundCover[]>>;
  /** A page of the bookings with a change that may not be settled, in order of their id, after this one. */
  listChangedBookings(after: string | null): Promise<Read<{ readonly bookingIds: readonly string[]; readonly last: boolean }>>;
  /** All of them and the compensation, or nothing. `conflict` when one is there already: then read again. */
  record(adjustments: readonly AdjustmentRecord[], compensation: CompensationRecord | null): Promise<Write>;
}

/** Everything that is known about the changes of one booking, read once. */
export interface ChangeView extends ChangeInput {
  readonly charges: readonly BookingPaymentRecord[];
  readonly recorded: readonly AdjustmentRecord[];
  readonly delivery: DeliveryDecision | null;
  /** With what the traveller has twice of each, and what each lacks (confirmedTransfers.ts). */
  readonly refunds: readonly RefundRecord[];
  readonly covers: readonly RefundCover[];
  /**
   * What disputes took from a charge for good, by payment id: every one of them is closed, and at least one was lost. A
   * charge with one that is open or contradicts itself is not here. The traveller has that money like any refund.
   */
  readonly lost: ReadonlyMap<string, number>;
  /** Bank transfers that Finance confirmed in place of a failed refund. The traveller has that money as well. */
  readonly transfers: readonly ConfirmedTransfer[];
  /** Of the charges that Finance would have to decide about again, those on which nothing goes back any more. */
  readonly closed: readonly string[];
  /** Is the booking cancelled by now, for whatever reason? */
  readonly bookingCancelled: boolean;
  /** Is it paid in the app? What is paid in cash is on no record here. */
  readonly inApp: boolean;
}

/** Null: this booking never changed. "unreadable": nobody can say. */
export async function readChanges(deps: PaymentSliceDeps, bookingId: string): Promise<ChangeView | null | "unreadable"> {
  if (!deps.changes) return null;
  const instructions = await deps.changes.listInstructions(bookingId), links = await deps.changes.listSupplementLinks(bookingId);
  if (!instructions.ok || !links.ok) return "unreadable";
  if (instructions.value.length === 0 && links.value.length === 0) return null;
  const recorded = await deps.changes.listAdjustments(bookingId), delivery = await deps.changes.readDelivery(bookingId), charges = await deps.store.listPaymentsForBooking(bookingId);
  const covers = await deps.changes.listRefundCovers(bookingId), booking = await deps.store.loadBooking(bookingId);
  if (!recorded.ok || !delivery.ok || !charges.ok || !covers.ok || !booking.ok || !booking.value) return "unreadable";
  const rows: RefundRecord[] = [];
  for (const c of charges.value) {
    const own = await deps.store.listRefundsForPayment(c.id);
    if (!own.ok) return "unreadable";
    rows.push(...own.value);
  }
  const lost = new Map<string, number>();
  for (const c of charges.value.filter((x) => x.state === "reversed")) {
    const disputes = await deps.store.readDisputeEvidence(c.id);
    if (!disputes.ok) return "unreadable";
    const closed = Object.values(disputes.value).every((d) => d.reconcile === null && (d.accepted?.state === "lost" || d.accepted?.state === "won"));
    if (closed && lostMinor(disputes.value) > 0) lost.set(c.id, lostMinor(disputes.value));
  }
  const decisions = deps.duplicates ? await deps.duplicates.forBooking(bookingId) : { ok: true as const, value: [] };
  const transfers = await transfersOf(deps, bookingId);
  if (!decisions.ok || !transfers.ok) return "unreadable";
  const refunds = withTransfers(rows, transfers.value);
  const settled: string[] = [], reopened: string[] = [];
  for (const c of charges.value) {
    const standing = await duplicateStanding(deps.store, async (id) => ({ ok: true, value: refunds.filter((r) => r.bookingPaymentId === id) }), c, charges.value, decisions.value, transfers.value);
    if (standing === "unreadable") return "unreadable";
    if (standing === "settled") settled.push(c.id);
    if (standing === "reopened") reopened.push(c.id);
  }
  const view: ChangeView = { bookingId, instructions: instructions.value, links: links.value, recorded: recorded.value, delivery: delivery.value, charges: charges.value, refunds, covers: covers.value, lost, transfers: transfers.value,
    bookingCancelled: booking.value.status.startsWith("cancelled"), inApp: booking.value.paymentMode === "full_in_app", settled, reopened, closed: [], open: charges.value.some(mayStillBeTaken) };
  return { ...view, closed: charges.value.filter((c) => reopened.includes(c.id) && chargeClosed(c, view)).map((c) => c.id) };
}

/** The charges that pay for an increase the traveller agreed to, by payment id. None where the instructions do not hold. */
export function agreedSupplements(view: ChangeView | null): ReadonlyMap<string, AdjustmentInstruction | null> {
  if (!view) return new Map();
  const taken = view.charges.filter((c) => c.amountCapturedMinor > 0), read = readInstructions(view.instructions, view.bookingId, taken[0]?.amount.currency ?? null);
  return supplementsOf({ ...view, instructions: read.ok ? read.value : [] });
}

const requestOf = (r: Pick<RefundRecord, "idempotencyKey">): string => attemptOf(r.idempotencyKey).request;
const byPrice = (r: Pick<RefundRecord, "idempotencyKey">): boolean => requestOf(r).includes(":price_reduced:req:");
const standsNow = (r: Pick<RefundRecord, "state">): boolean => r.state === "requested" || r.state === "pending" || r.state === "succeeded";
const refundsOf = (view: ChangeView, paymentId: string): readonly RefundRecord[] => view.refunds.filter((r) => r.bookingPaymentId === paymentId);
/** What these refunds ask for in all. One without an amount is for everything the charge took. */
const total = (c: Pick<BookingPaymentRecord, "amountCapturedMinor">, list: readonly RefundRecord[]): number =>
  (list.some((r) => r.amountMinor === null) ? c.amountCapturedMinor : list.reduce((n, r) => n + r.amountMinor!, 0));

const lostOn = (c: Pick<BookingPaymentRecord, "id">, view: ChangeView): number => view.lost.get(c.id) ?? 0;

/** Everything the charge took is with the traveller, by whatever refund, by a lost dispute or outside the provider, and no refund of it is open. */
const allGone = (c: BookingPaymentRecord, view: ChangeView): boolean => {
  const own = refundsOf(view, c.id);
  return c.amountRefundedMinor + lostOn(c, view) + paidOutsideMinor(own) + hadTwiceMinor(own) >= c.amountCapturedMinor && refundHold(c, own) === null;
};

/** Nothing of this charge goes back any more: all of it is gone, or Finance closed the refund of everything. */
export const chargeClosed = (c: BookingPaymentRecord, view: ChangeView): boolean => allGone(c, view) || (fullRefundGivenUp(refundsOf(view, c.id)) && refundHold(c, refundsOf(view, c.id)) === null);

/** All of this charge was refunded, and a part of it is missing because the traveller returned what they had twice. Support refunds that by its amount. */
export const refundIncomplete = (c: BookingPaymentRecord, view: ChangeView): Held | null =>
  refundHold(c, refundsOf(view, c.id)) === "refund_incomplete" ? { ok: false, reason: "refund_incomplete", detail: `the refund of everything on ${c.id} lacks what the traveller had twice, and has not any more: ${refundPosition(c, refundsOf(view, c.id)).owedMinor} are missing` } : null;

/** Was this refund first asked for before a change was decided then? Then it was for something else. */
const askedBefore = (r: RefundRecord, decidedAt: string, own: readonly RefundRecord[]): boolean =>
  Math.min(...own.filter((x) => requestOf(x) === requestOf(r)).map((x) => Date.parse(x.createdAt))) < Date.parse(decidedAt) - CLOCKS_MS;
/**
 * Other money went back on this charge that may have been given for a change decided then: a refund that somebody asked for
 * since, or money that no refund of ours explains. A refund that was asked for before the change is for something else.
 */
function otherRefundSince(decidedAt: string, c: BookingPaymentRecord, own: readonly RefundRecord[]): boolean {
  const last = lastAttempts(own);
  if (last.some((r) => !byPrice(r) && !askedBefore(r, decidedAt, own))) return true;
  return c.amountRefundedMinor > last.reduce((n, r) => n + (givenUp(r) ? r.givenUpByHandMinor ?? 0 : r.amountMinor ?? c.amountCapturedMinor), 0);
}

/**
 * What became of the money that one lower price gives back on one charge.
 *
 *   done           it went back by its own refund or with the whole charge, or Finance closed that refund. Whether it is
 *                  booked is for payouts.ts to say, as for any other refund.
 *   goes_with_all  a refund of the whole charge is on its way, so nothing is sent beside it.
 *                  The same where Finance says since that other money paid it, and that money is still gone.
 *   covered        Finance says that other money gave it back already, and that money is still gone. It is to be recorded.
 *   owed           it goes back by a refund of its own. Whether that was asked for, or failed, is for refunds.ts to see.
 *   Held           other money went back that may have been given for this very change, or does not cover it, or not any
 *                  more. Finance says what it was for.
 */
export type PartStanding = "done" | "goes_with_all" | "covered" | "owed" | Held;
const OTHER_REFUND = "other_refund_on_charge" as const;
type Part = Pick<AdjustmentPart, "changeId" | "paymentId" | "refundMinor">;
const lastWord = (part: Pick<Part, "changeId" | "paymentId">, view: ChangeView): boolean | null => view.covers.filter((x) => x.changeId === part.changeId && x.paymentId === part.paymentId).at(-1)?.covers ?? null;
/** Was what this record gives back paid by other money? It was recorded so, or Finance said so since. */
const paidByOther = (a: AdjustmentRecord, view: ChangeView): boolean => a.coveredBy !== null || lastWord(a, view) === true;
const decidedAtOf = (p: Pick<Part, "changeId">, view: ChangeView): string => view.instructions.find((i) => i.changeId === p.changeId)!.decidedAt;
const ownRefund = (a: Pick<Part, "changeId">, c: BookingPaymentRecord, last: readonly RefundRecord[]): RefundRecord | undefined => last.find((r) => requestOf(r) === priceRefundKey(c.id, a.changeId));
/** What went back on this charge beside the refunds of its lower prices, and can have been for a change decided then: by the provider, by a lost dispute or outside the provider. */
const otherMoneySince = (decidedAt: string, c: BookingPaymentRecord, own: readonly RefundRecord[], view: ChangeView): number => {
  const standing = own.filter(standsNow), other = (r: RefundRecord) => !byPrice(r) && !askedBefore(r, decidedAt, own);
  return Math.max(c.amountRefundedMinor, total(c, standing)) - total(c, standing.filter((r) => !other(r))) + lostOn(c, view) + paidOutsideMinor(own.filter(other));
};
/**
 * Other money has to be enough for all that it is said to cover: the changes it paid, by the record or by Finance's word, what
 * it had covered when Finance closed a refund, and `adding`, which are not recorded yet. Each change can only have been paid
 * since it was decided, so this holds from each of them on. A change whose own refund went out needs none of it, whatever was
 * said before that was known. Null when it is enough.
 */
function otherMoneyShort(c: BookingPaymentRecord, own: readonly RefundRecord[], view: ChangeView, adding: readonly Part[] = []): { readonly gone: number; readonly covered: number } | null {
  const last = lastAttempts(own);
  const uses = [
    ...view.recorded.filter((a) => a.paymentId === c.id && ownRefund(a, c, last)?.state !== "succeeded").map((a) => ({ decidedAt: a.decidedAt, minor: paidByOther(a, view) ? a.refundMinor : ownRefund(a, c, last)?.givenUpByHandMinor ?? 0 })),
    ...adding.map((p) => ({ decidedAt: decidedAtOf(p, view), minor: p.refundMinor })),
  ].filter((u) => u.minor > 0);
  for (const { decidedAt } of uses) {
    const gone = otherMoneySince(decidedAt, c, own, view), covered = uses.reduce((n, u) => n + (Date.parse(u.decidedAt) >= Date.parse(decidedAt) ? u.minor : 0), 0);
    if (gone < covered) return { gone, covered };
  }
  return null;
}
/** `before`: the earlier changes that other money on the charge is said to cover and that are not recorded yet. */
function partStanding(part: Part, view: ChangeView, before: readonly Part[] = []): PartStanding {
  const c = view.charges.find((x) => x.id === part.paymentId)!, own = refundsOf(view, c.id), last = lastAttempts(own);
  if (allGone(c, view)) return "done";
  const mine = ownRefund(part, c, last);
  if (mine && givenUp(mine)) return Math.min(mine.givenUpByHandMinor ?? 0, refundPosition(c, own).againMinor) > 0 ? "owed" : "done";
  if (mine) return mine.state === "succeeded" ? "done" : "owed";
  if (last.some((r) => standsNow(r) && requestOf(r).endsWith(":full"))) return "goes_with_all";

  const record = view.recorded.find((x) => x.changeId === part.changeId && x.paymentId === c.id), said = lastWord(part, view);
  if (!record?.coveredBy && said === false) return "owed";
  if (!record?.coveredBy && said === null) {
    // Once it is on record it is asked for. Only a loss can still have come in between.
    if (lostOn(c, view) === 0 && (record || !otherRefundSince(decidedAtOf(part, view), c, own))) return "owed";
    return { ok: false, reason: OTHER_REFUND, detail: `other money went back on ${c.id}, and nobody has said whether it was for ${part.changeId}` };
  }
  const short = otherMoneyShort(c, own, view, record ? [] : [...before, part]);
  if (short) return { ok: false, reason: OTHER_REFUND, detail: `${short.gone} of other money went back on ${c.id} since, and ${short.covered} are said to be for ${part.changeId} and the other changes it paid: ${short.covered - short.gone} are missing` };
  return record ? "done" : "covered";
}
/** The same for all that the changes of a booking give back, in their order: the same money never covers two of them. */
export function partStandings<P extends Part>(parts: readonly P[], view: ChangeView): ReadonlyMap<P, PartStanding> {
  const covered: P[] = [], out = new Map<P, PartStanding>();
  for (const p of parts) {
    const standing = partStanding(p, view, covered.filter((x) => x.paymentId === p.paymentId));
    out.set(p, standing);
    if (standing === "covered") covered.push(p);
  }
  return out;
}
/** Is this charge left to its dispute, for what this part gives back on it? Not where all disputes are closed and Finance can say what the lost money was for. */
export const leftToDispute = (paymentId: string, standing: PartStanding, view: ChangeView): boolean => !(view.lost.has(paymentId) && (standing === "covered" || typeof standing !== "string"));

/** Where the money of a changed booking stands. Every amount is in exactly one place. A charge that Finance settled is in none: its money is gone. */
export interface BookingMoney {
  readonly capturedMinor: number;
  /** Gone back for good: booked, and the provider said that it succeeded, by a bank transfer that Finance confirmed, or lost in a dispute. */
  readonly refundedMinor: number;
  /** Asked of the provider, and not booked or not confirmed yet, or paid outside the provider by a transfer that Finance has not confirmed. It must not be sent again. */
  readonly refundOnItsWayMinor: number;
  /** Goes back for an agreed change, and no refund that stands has asked for it. */
  readonly refundOwedMinor: number;
  /**
   * What the traveller agreed to and has not paid: service only, tax is added by the quote. Null when nothing is, and after
   * a cancellation. While `paymentOpen`, an attempt may still take money: it is not to be asked for again.
   */
  readonly outstanding: Outstanding | null;
  readonly paymentOpen: boolean;
  /**
   * Why `outstanding` must not be charged yet: an attempt may still go through, or a refund has not settled. The owner wants
   * whatever goes back to have gone back first (2026-12-22). Null when nothing stands in the way, or nothing is outstanding.
   */
  readonly chargeWaits: "payment_open" | "refund_not_settled" | null;
  /** Every payment that had taken money when this was worked out, one that Finance settled included. Where another one has since, the figures are out of date. */
  readonly counted: readonly string[];
}

/**
 * What to charge follows from the agreed prices alone. A refund that is owed or on its way is never set off against it: the
 * charge waits for it, whatever that refund is for (owner, 2026-12-22).
 */
export async function bookingMoney(deps: Pick<PaymentSliceDeps, "tax">, view: ChangeView): Promise<Checked<BookingMoney>> {
  const cancelled = planCancellation(view);
  if (!cancelled.ok) return cancelled;
  const plan = cancelled.value ? null : await planPriceChanges(deps.tax, view);
  if (plan && !plan.ok) return plan;
  const price = plan?.value ?? null, over = view.bookingCancelled || cancelled.value !== null;
  // After a dispute that took part of a charge for good, nobody here decides what more the traveller pays.
  const disputed = disputeHolds((price?.disputed ?? []).filter((id) => price!.outstanding || !view.lost.has(id) || allGone(view.charges.find((c) => c.id === id)!, view)));
  if (disputed) return disputed;
  if (plan && !price && view.inApp && !over && view.instructions.length > 0) return { ok: false, reason: "not_paid", detail: "nothing was paid for this booking yet" };
  const standings = partStandings(price?.parts ?? [], view), unclear = [...standings.values()].find((standing): standing is Held => typeof standing !== "string");
  if (unclear) return unclear;
  let capturedMinor = 0, refundedMinor = 0, refundOnItsWayMinor = 0, refundOwedMinor = 0;
  for (const c of view.charges.filter((x) => !view.settled.includes(x.id))) {
    const own = refundsOf(view, c.id), standing = own.filter(standsNow), { owedMinor, unclearMinor } = refundPosition(c, own), parts = price?.parts.filter((p) => p.paymentId === c.id) ?? [];
    if (!over && c.amountCapturedMinor > 0 && parts.reduce((n, p) => n + p.refundMinor, 0) < c.amountCapturedMinor && allGone(c, view)) return { ok: false, reason: "payment_gone_back", detail: `all of ${c.id} went back, and the booking stands` };
    // Stripe counts a refund as refunded from the moment it is made. Until it has succeeded, the money is on its way all the
    // same, and so is what the provider still counts of one that failed.
    const gone = Math.max(c.amountRefundedMinor, total(c, standing)), onItsWay = Math.min(gone, Math.max(gone - c.amountRefundedMinor, total(c, standing.filter((r) => r.state !== "succeeded")), unclearMinor));
    // A bank transfer counts as a refund once Finance has confirmed it, and as one that is on its way before that.
    const outside = paidOutsideMinor(own), confirmed = Math.min(outside, confirmedMinor(view.transfers, { paymentId: c.id }));
    capturedMinor += c.amountCapturedMinor; refundedMinor += gone - onItsWay + lostOn(c, view) + confirmed; refundOnItsWayMinor += onItsWay + outside - confirmed;
    const left = Math.max(0, c.amountCapturedMinor - outside - hadTwiceMinor(own) - lostOn(c, view) - gone);
    if (cancelled.value) refundOwedMinor += cancelled.value.disputed.includes(c.id) || chargeClosed(c, view) ? 0 : left;
    else {
      // Every refund that failed and that nobody closed is owed, one of support as well as one for a lower price.
      const failed = Math.max(0, c.amountRefundedMinor + owedMinor - gone), asked = new Set(lastAttempts(own).map(requestOf));
      const notAsked = parts.filter((p) => !asked.has(priceRefundKey(c.id, p.changeId)) && standings.get(p) === "owed");
      refundOwedMinor += Math.min(left, failed + notAsked.reduce((n, p) => n + p.refundMinor, 0));
    }
  }
  const outstanding = over ? null : price?.outstanding ?? null;
  const chargeWaits = !outstanding ? null : view.open ? "payment_open" : refundOnItsWayMinor + refundOwedMinor > 0 ? "refund_not_settled" : null;
  return { ok: true, value: { capturedMinor, refundedMinor, refundOnItsWayMinor, refundOwedMinor, outstanding, paymentOpen: view.open, chargeWaits, counted: view.charges.filter((c) => c.amountCapturedMinor > 0).map((c) => c.id) } };
}

/**
 * Do the agreed changes of its booking keep this charge out of payouts? Asked again right before a payout is sent.
 *
 *   change_not_settled  something still goes back on it for them, or a person has to look at them first.
 *   change_money_kept   Finance closed the refund of a lower price, because the traveller was paid in another way or not at
 *                       all. The Buddy's balance still has that money, so the payout would be for the old price. Another
 *                       refund of this charge makes up for it once Finance has said that it was made for that change. So does
 *                       the bank transfer that paid the traveller, once Finance has confirmed it: the payout is then less what
 *                       the refund would have taken (payouts.ts).
 *
 * Only what the changes take from this very charge counts. A dispute, or a refund, on another charge of the booking keeps
 * that one's money back and nothing else (owner, 2026-12-18): payouts.ts looks at each charge for that.
 */
export function changesHold(p: Pick<BookingPaymentRecord, "id">, view: ChangeView | null): "change_not_settled" | "change_money_kept" | null {
  if (!view || view.instructions.length === 0) return null;
  const HOLD = "change_not_settled" as const;
  const cancelled = planCancellation(view);
  if (!cancelled.ok || cancelled.value) return HOLD; // what a cancelled booking still has goes back
  const walked = walkPrices(view), c = view.charges.find((x) => x.id === p.id);
  if (!walked.ok || !c) return HOLD;
  const gone = allGone(c, view), cuts = (walked.value?.cuts ?? []).filter((x) => x.charge.id === p.id)
    .map((x) => view.recorded.find((r) => r.changeId === x.changeId && r.paymentId === p.id) ?? { changeId: x.changeId, paymentId: p.id, refundMinor: x.fromMinor - x.toMinor, unrecorded: true });
  if (cuts.some((x) => partStanding(x, view) !== "done" || ("unrecorded" in x && !gone))) return HOLD;
  // What was paid outside the provider counts once Finance has confirmed the transfer.
  const own = refundsOf(view, c.id), last = lastAttempts(own), short = cuts.reduce((n, x) => n + x.refundMinor, 0) - c.amountRefundedMinor - lostOn(c, view) - confirmedMinor(view.transfers, { paymentId: c.id });
  // Money returned by hand made up for what it had covered when Finance closed that refund, and does for what nobody has explained since.
  const closed = cuts.reduce((n, x) => { const mine = ownRefund(x, c, last); return n + (mine && givenUp(mine) && lastWord(x, view) !== true ? Math.max(0, x.refundMinor - (mine.givenUpByHandMinor ?? 0) - confirmedMinor(view.transfers, { refundId: mine.id })) : 0); }, 0);
  // Nobody says which money Finance meant, so a change that it named may have had all that was returned by hand.
  const named = view.recorded.reduce((n, a) => n + (a.paymentId === c.id && paidByOther(a, view) ? a.refundMinor : 0), 0);
  // And what Finance named has to be gone still, also where the change had a refund of its own.
  if (otherMoneyShort(c, own, view)) return "change_money_kept";
  return short > 0 || closed > Math.max(0, refundPosition(c, own).unexplainedMinor - named) ? "change_money_kept" : null;
}

/** The charges of a changed booking that nothing about its changes keeps back. A payout of any other one is refused by the database too. */
export const payableCharges = (view: ChangeView): readonly string[] => view.charges.filter((c) => c.amountCapturedMinor > 0 && !view.settled.includes(c.id) && changesHold(c, view) === null).map((c) => c.id);

export { waitsByItself, type HeldReason };
