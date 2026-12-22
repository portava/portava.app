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
import { planCancellation, planPriceChanges, readInstructions, type Checked, supplementsOf, walkPrices, waitsByItself, priceRefundKey, type AdjustmentInstruction, type AdjustmentPart, type ChangeInput, type DeliveredPay, type DeliveryDecision, type HeldReason, type Outstanding, type SupplementLink } from "./changeAccounting.js";
import type { PaymentSliceDeps } from "./deps.js";
import { duplicateStanding } from "./duplicateDecisions.js";
import type { BookingPaymentRecord, Read, RefundRecord, Write } from "./model.js";
import { mayStillBeTaken } from "./openAttempts.js";
import { attemptOf } from "./refundAttempts.js";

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
  readonly refunds: readonly RefundRecord[];
}

/** Null: this booking never changed. "unreadable": nobody can say. */
export async function readChanges(deps: PaymentSliceDeps, bookingId: string): Promise<ChangeView | null | "unreadable"> {
  if (!deps.changes) return null;
  const instructions = await deps.changes.listInstructions(bookingId), links = await deps.changes.listSupplementLinks(bookingId);
  if (!instructions.ok || !links.ok) return "unreadable";
  if (instructions.value.length === 0 && links.value.length === 0) return null;
  const recorded = await deps.changes.listAdjustments(bookingId), delivery = await deps.changes.readDelivery(bookingId), charges = await deps.store.listPaymentsForBooking(bookingId);
  if (!recorded.ok || !delivery.ok || !charges.ok) return "unreadable";
  const refunds: RefundRecord[] = [];
  for (const c of charges.value) {
    const own = await deps.store.listRefundsForPayment(c.id);
    if (!own.ok) return "unreadable";
    refunds.push(...own.value);
  }
  const decisions = deps.duplicates ? await deps.duplicates.forBooking(bookingId) : { ok: true as const, value: [] };
  if (!decisions.ok) return "unreadable";
  const settled: string[] = [], reopened: string[] = [];
  for (const c of charges.value) {
    const standing = await duplicateStanding(deps.store, c, charges.value, refunds.filter((r) => r.bookingPaymentId === c.id), decisions.value);
    if (standing === "unreadable") return "unreadable";
    if (standing === "settled") settled.push(c.id);
    if (standing === "reopened") reopened.push(c.id);
  }
  return { bookingId, instructions: instructions.value, links: links.value, recorded: recorded.value, delivery: delivery.value, charges: charges.value, refunds, settled, reopened, open: charges.value.some(mayStillBeTaken) };
}

/** The charges that pay for an increase the traveller agreed to, by payment id. None where the instructions do not hold. */
export function agreedSupplements(view: ChangeView | null): ReadonlyMap<string, AdjustmentInstruction | null> {
  if (!view) return new Map();
  const taken = view.charges.filter((c) => c.amountCapturedMinor > 0), read = readInstructions(view.instructions, view.bookingId, taken[0]?.amount.currency ?? null);
  return supplementsOf({ ...view, instructions: read.ok ? read.value : [] });
}

/** The refund that carries an adjustment out was made. Whether it is booked is for payouts.ts to say, as for any other. */
export const adjustmentMade = (a: Pick<AdjustmentRecord, "request">, refunds: readonly RefundRecord[]): boolean =>
  refunds.some((r) => r.state === "succeeded" && attemptOf(r.idempotencyKey).request === a.request);

/** Where the money of a changed booking stands. Every amount is in exactly one place. A charge that Finance settled is in none: its money is gone. */
export interface BookingMoney {
  readonly capturedMinor: number;
  /** Gone back for good: booked, and the provider said that it succeeded. */
  readonly refundedMinor: number;
  /** Asked of the provider, and not booked or not confirmed yet. It must not be sent again. */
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

/** What to charge follows from the agreed prices alone. A refund that is owed or on its way is never set off against it: the charge waits for it. */
export async function bookingMoney(deps: Pick<PaymentSliceDeps, "tax">, view: ChangeView): Promise<Checked<BookingMoney>> {
  const cancelled = planCancellation(view);
  if (!cancelled.ok) return cancelled;
  const plan = cancelled.value ? null : await planPriceChanges(deps.tax, view);
  if (plan && !plan.ok) return plan;
  let capturedMinor = 0, refundedMinor = 0, refundOnItsWayMinor = 0, refundOwedMinor = 0;
  for (const c of view.charges.filter((x) => !view.settled.includes(x.id))) {
    const standing = view.refunds.filter((r) => r.bookingPaymentId === c.id && (r.state === "requested" || r.state === "pending" || r.state === "succeeded"));
    const sum = (list: readonly RefundRecord[]) => (list.some((r) => r.amountMinor === null) ? c.amountCapturedMinor : list.reduce((n, r) => n + r.amountMinor!, 0));
    // Stripe counts a refund as refunded from the moment it is made. Until it has succeeded, the money is on its way all the same.
    const gone = Math.max(c.amountRefundedMinor, sum(standing)), onItsWay = Math.min(gone, Math.max(gone - c.amountRefundedMinor, sum(standing.filter((r) => r.state !== "succeeded"))));
    capturedMinor += c.amountCapturedMinor; refundedMinor += gone - onItsWay; refundOnItsWayMinor += onItsWay;
    if (cancelled.value) refundOwedMinor += cancelled.value.disputed.includes(c.id) ? 0 : Math.max(0, c.amountCapturedMinor - gone);
    const parts = plan?.value?.parts.filter((p) => p.paymentId === c.id) ?? [];
    refundOwedMinor += parts.filter((p) => !standing.some((r) => attemptOf(r.idempotencyKey).request === priceRefundKey(c.id, p.changeId))).reduce((n, p) => n + p.refundMinor, 0);
  }
  const outstanding = plan?.value?.outstanding ?? null;
  const chargeWaits = !outstanding ? null : view.open ? "payment_open" : refundOnItsWayMinor + refundOwedMinor > 0 ? "refund_not_settled" : null;
  return { ok: true, value: { capturedMinor, refundedMinor, refundOnItsWayMinor, refundOwedMinor, outstanding, paymentOpen: view.open, chargeWaits, counted: view.charges.filter((c) => c.amountCapturedMinor > 0).map((c) => c.id) } };
}

/**
 * Do the agreed changes of its booking keep this charge out of payouts? `change_not_settled`: something still goes back for
 * them, or a person has to look at them first. Asked again right before a payout is sent.
 */
export function changesHold(p: Pick<BookingPaymentRecord, "id">, view: ChangeView | null): "change_not_settled" | null {
  if (!view || view.instructions.length === 0) return null;
  const HOLD = "change_not_settled" as const;
  const cancelled = planCancellation(view);
  if (!cancelled.ok || cancelled.value) return HOLD; // what a cancelled booking still has goes back
  const walked = walkPrices(view);
  if (!walked.ok) return HOLD;
  const cuts = walked.value?.cuts.filter((c) => c.charge.id === p.id) ?? [];
  return cuts.every((c) => view.recorded.some((r) => r.changeId === c.changeId && r.paymentId === p.id && adjustmentMade(r, view.refunds))) ? null : HOLD;
}

export { waitsByItself, type HeldReason };
