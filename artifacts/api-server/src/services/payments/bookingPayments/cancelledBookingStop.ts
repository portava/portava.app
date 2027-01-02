/**
 * Cancelling a Buddy booking ends its payment too (owner decisions, 2026-12-18 and 2026-12-19).
 *
 *   Whoever cancels (the traveller, the Buddy, support or the system), the payment provider is asked to end every payment
 *   that is still open. The cancellation stands whatever the provider answers. It is asked again until it confirms, and
 *   until then the payer reads "pending". Money that is taken all the same goes to the normal refund rules.
 *
 *   When the Buddy cancels, money that was paid before goes back too, without a request. After a refund that failed, or a
 *   dispute, a person looks at it first.
 *
 * The order to stop is the cancelled booking itself with a payment that can still be taken: both are stored before
 * anybody is asked, in the same write that cancels the booking. So no way of cancelling can forget it, also not one in SQL,
 * and an interruption loses nothing. The routes ask at once; the sweep finds what is left.
 *
 * `openAttempts.ts` does the ending, as it does for a refund request and for a refund.
 */
import { randomUUID } from "node:crypto";

import { logger } from "../../../lib/logger.js";
import type { CancelReason } from "../PaymentProvider.js";
import { CANCELLED_STATUSES, keptMoney, lostMinor } from "./cancelledBookingPayment.js";
import { outcome, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import type { FirstCapture } from "./ledgerPostings.js";
import type { BookingForPayment, BookingPaymentRecord, BookingPaymentState, Read, RefundRecord } from "./model.js";
import { endBookingAttempts, mayStillBeTaken } from "./openAttempts.js";
import { requestBookingRefund, type RefundTrigger } from "./refunds.js";

export const isCancelled = (b: Pick<BookingForPayment, "status">): boolean => CANCELLED_STATUSES.includes(b.status);
const byTheBuddy = (b: Pick<BookingForPayment, "status">) => b.status === "cancelled_by_buddy";
/** The booking is over, and it was over before its start: the time of the cancellation is the server's own record. */
export const cancelledInTime = (b: BookingForPayment): boolean => isCancelled(b) && !!b.cancelledAt && !!b.startsAt && Date.parse(b.cancelledAt) < Date.parse(b.startsAt);

const REASON: Readonly<Record<string, CancelReason>> = { cancelled_by_traveler: "requested_by_payer", cancelled_by_buddy: "requested_by_recipient" };

/**
 * Which of the owner's refund rules a cancelled booking falls under. The Buddy's cancellation after the start is a full
 * refund without a person first. Null is for support: without its start nobody can say whether the booking had begun (owner,
 * 2026-12-19), and the same goes for the time of the cancellation, unless the start is still to come.
 */
export function refundRule(b: BookingForPayment, now: Date): RefundTrigger | null {
  const start = Date.parse(b.startsAt ?? ""), over = Date.parse(b.cancelledAt ?? "");
  if (!Number.isFinite(start) || (!Number.isFinite(over) && now.getTime() >= start)) return null;
  return b.status === "cancelled_by_buddy" && over >= start ? "provider_cancelled" : "cancelled_before_service";
}
const BY_THE_RULES: readonly string[] = ["cancelled_before_service", "provider_cancelled"];
/** Is it the refund of a cancelled booking that the rules give, and not one that support decided? */
export const isByTheRules = (r: Pick<RefundRecord, "reason">): boolean => BY_THE_RULES.includes(r.reason);

/** The provider or our records may still answer, and asking again cannot refund twice. */
export const asksAgain = (r: SliceOutcome) => r.httpStatus < 300 || r.httpStatus >= 500 || ["refund_in_progress", "payment_reconciling", "cancel_failed"].includes(String(r.body["error"]));

/** The states of a payment that can have money here. */
const HOLDING: readonly BookingPaymentState[] = ["succeeded", "partially_refunded", "disputed", "reversed"];
const known = (time: string | null | undefined) => Number.isFinite(Date.parse(time ?? ""));
const gaveUp = (r: RefundRecord) => r.state === "failed" || r.state === "canceled";

async function refundsOf(deps: PaymentSliceDeps, p: BookingPaymentRecord): Promise<readonly RefundRecord[]> {
  const rows = await deps.store.listRefundsForPayment(p.id);
  if (!rows.ok) throw new Error(rows.detail);
  return rows.value;
}
/** The payment's refunds, and what its disputes left of it. Throws when it cannot be read. */
async function lookInto(deps: PaymentSliceDeps, p: BookingPaymentRecord): Promise<{ readonly rows: readonly RefundRecord[]; readonly disputed: boolean; readonly empty: boolean }> {
  const rows = await refundsOf(deps, p), disputes = await deps.store.readDisputeEvidence(p.id);
  if (!disputes.ok) throw new Error(disputes.detail);
  // A dispute that Portava won leaves the payment as it was before. Only its record still tells.
  return { rows, disputed: p.state === "disputed" || p.state === "reversed" || Object.keys(disputes.value).length > 0, empty: !keptMoney({ ...p, lostMinor: lostMinor(disputes.value) ?? 0 }) };
}

/**
 * Why a person looks at it before money goes back:
 *   "failed_before"  a refund failed. When the traveller cancelled and asks: every refund that the rules give did, because
 *                    each request would send it again as a new one.
 *   "disputed"       there is, or was, a dispute about it
 *   "for_support"    no rule can say what is due
 */
export type PersonFirst = "failed_before" | "disputed" | "for_support";
const personFirst = (found: { readonly rows: readonly RefundRecord[]; readonly disputed: boolean }): PersonFirst | null =>
  found.disputed ? "disputed" : found.rows.some(gaveUp) ? "failed_before" : null;
/** The provider has a refund of it, or has finished one and its own report of that is not booked yet. */
const onItsWay = (p: BookingPaymentRecord, rows: readonly RefundRecord[]) =>
  rows.some((x) => x.state === "pending") || rows.reduce((sum, x) => sum + (x.state === "succeeded" ? x.amountMinor ?? p.amountCapturedMinor : 0), 0) > p.amountRefundedMinor;
const NOTHING_TO_DO = outcome(202, { refunded: false, message: "Nothing else has to be asked for now." });

/** For one payment. `checks`: a person looks first at one whose refund failed, or that was disputed. */
async function askForOne(deps: PaymentSliceDeps, b: BookingForPayment, by: "traveller" | "system", id: string, checks: boolean): Promise<SliceOutcome | PersonFirst> {
  for (let look = 1; ; look++) {
    const payments = await deps.store.listPaymentsForBooking(b.bookingId);
    if (!payments.ok) throw new Error(payments.detail);
    const p = payments.value.find((x) => x.id === id);
    if (!p || p.amountCapturedMinor <= p.amountRefundedMinor) return NOTHING_TO_DO;
    const found = checks ? await lookInto(deps, p) : null, rows = found?.rows ?? await refundsOf(deps, p), own = rows.filter(isByTheRules);
    const why = found ? personFirst(found) : own.length > 0 && own.every(gaveUp) ? "failed_before" : null;
    if (found?.empty || (found && why && onItsWay(p, rows))) return NOTHING_TO_DO;
    if (why) return why;
    const first = own[0], trigger = (first?.reason as RefundTrigger | undefined) ?? refundRule(b, deps.now());
    if (!trigger) return "for_support";
    const role = first?.requestedByRole ?? (by === "system" ? "admin" : "traveler"), asker = role === "buddy" ? b.buddyUserId : b.travelerId;
    const asked = await requestBookingRefund(deps, {
      bookingId: b.bookingId, paymentId: id, trigger, actorIsAdmin: role === "admin", actorUserId: asker ?? "nobody", ...(first && asker === null && role !== "admin" ? { inNameOf: first } : {}),
      ...(by === "system" ? { worker: true as const } : {}),
    });
    // Somebody else asked for it at the same moment, in another name. It is the same refund, so it is asked for in theirs.
    if (asked.body["error"] !== "refund_terms_changed" || first || look === 2) return asked;
  }
}

/**
 * Ask the refund process for a cancelled booking's money, by its rules, in the name of who asks: the traveller, or the
 * system, which acts for Portava as it does for a late booking that was closed. Asking again is the same refund, whoever
 * asks, so it keeps the name of the first, also when that person has left since.
 *
 * Each payment is asked for by itself, or only the one that `only` names: what stands in the way of one does not hold the
 * others up, and one that was returned already is not taken for another.
 *
 * When the system asks, and whoever asks when the Buddy cancelled, a person looks first at a payment whose refund failed or
 * that was disputed. So it makes no difference whether the traveller or the system is first.
 */
export async function refundByTheRules(deps: PaymentSliceDeps, b: BookingForPayment, by: "traveller" | "system", only?: string): Promise<SliceOutcome | PersonFirst> {
  const payments = await deps.store.listPaymentsForBooking(b.bookingId);
  if (!payments.ok) throw new Error(payments.detail);
  let answer: SliceOutcome = NOTHING_TO_DO, person: SliceOutcome | PersonFirst | null = null;
  for (const p of payments.value.filter((x) => x.amountCapturedMinor > x.amountRefundedMinor && (!only || x.id === only))) {
    const asked = await askForOne(deps, b, by, p.id, by === "system" || byTheBuddy(b));
    if (typeof asked === "string" || !asksAgain(asked)) person ??= asked;
    else if (asked.httpStatus > answer.httpStatus) answer = asked;
  }
  return person ?? answer;
}

/** Every attempt ended and nothing was taken: the booking does not wait for a payment any more. */
export async function nothingIsTaken(deps: PaymentSliceDeps, bookingId: string, payments: readonly BookingPaymentRecord[]): Promise<void> {
  if (payments.every((p) => p.amountCapturedMinor === 0 && !mayStillBeTaken(p))) await deps.store.setBookingPaymentStatus(bookingId, "failed", "pending");
}

/** Two clocks, and the provider's counts in whole seconds. */
const CLOCKS_DIFFER_MS = 5_000;
/** Was it taken although the booking was cancelled: by the provider's time, and recorded since? */
const takenAfter = (b: Pick<BookingForPayment, "cancelledAt">, taken: FirstCapture): boolean => {
  const at = Date.parse(b.cancelledAt ?? "");
  return Date.parse(taken.bookedAt) >= at && Date.parse(taken.takenAt) >= at - CLOCKS_DIFFER_MS;
};
/**
 * Does this money go back without a request (owner, 2026-12-19)? Null when no rule can say it.
 *
 *   The Buddy cancelled   all that is still here, whenever it was paid, and before or after the start.
 *   Anybody else did      only what was taken after the cancellation. What was paid before goes back when the traveller asks,
 *                         however late we heard of it, and of what support has refunded in part the rest stays.
 */
async function goesBackByItself(deps: PaymentSliceDeps, b: BookingForPayment, p: BookingPaymentRecord): Promise<boolean | null> {
  if (byTheBuddy(b)) return known(b.startsAt) && known(b.cancelledAt) ? true : null;
  if (p.state === "partially_refunded") return false;
  // Nobody can say whether it was paid before. Support decides, unless the start is still to come: then all of it is due
  // when the traveller asks.
  if (!known(b.cancelledAt)) return refundRule(b, deps.now()) ? false : null;
  const taken = (await deps.ledger.firstCapture?.(p)) ?? { ok: false as const };
  if (!taken.ok) throw new Error("when this payment was taken could not be read");
  return !!taken.value && takenAfter(b, taken.value);
}

/** Money that only a person can decide about, and why. */
export interface ForSupport { readonly booking: BookingForPayment; readonly why: string }

/**
 * End what is still open for one cancelled booking, and ask for the money that goes back by itself. Safe to repeat and to
 * run twice at once. Throws when something cannot be read.
 */
export async function stopCancelledBooking(deps: PaymentSliceDeps, bookingId: string): Promise<ForSupport | null> {
  const read = async () => { const r = await deps.store.listPaymentsForBooking(bookingId); if (!r.ok) throw new Error(r.detail); return r.value; };
  const before = await read();
  if (before.length === 0) return null;
  const found = await deps.store.loadBooking(bookingId);
  if (!found.ok) throw new Error(found.detail);
  const b = found.value;
  if (!b || !isCancelled(b)) return null;
  let after = before;
  if (before.some(mayStillBeTaken)) {
    await endBookingAttempts(deps, bookingId, REASON[b.status] ?? "service_unavailable", before);
    after = await read();
    await nothingIsTaken(deps, bookingId, after);
  }
  let why: string | null = null;
  const unread: unknown[] = [];
  for (const p of after.filter((x) => HOLDING.includes(x.state) && x.amountCapturedMinor > x.amountRefundedMinor)) {
    try { // one that cannot be read does not stand in front of the others
      const goes = await goesBackByItself(deps, b, p);
      if (goes === false) continue;
      if (goes === null) { if (!(await lookInto(deps, p)).empty) why ??= "for_support"; continue; }
      const asked = await refundByTheRules(deps, b, "system", p.id);
      if (typeof asked === "string") why ??= asked;
      else if (!asksAgain(asked)) why ??= String(asked.body["error"]);
    } catch (err) { unread.push(err); }
  }
  if (unread.length > 0 && !why) throw unread[0];
  if (unread.length > 0) logger.warn({ err: unread[0], bookingId }, "a payment of a cancelled booking could not be read, and another one needs a person");
  return why ? { booking: b, why } : null;
}

/** The Buddy cancelled. Why a person looks at the money before it goes back, or null when it goes back by itself. */
export async function whyNotByItself(deps: PaymentSliceDeps, b: BookingForPayment): Promise<PersonFirst | null> {
  if (!known(b.startsAt) || !known(b.cancelledAt)) return "for_support";
  const payments = await deps.store.listPaymentsForBooking(b.bookingId);
  if (!payments.ok) throw new Error(payments.detail);
  for (const p of payments.value.filter((x) => x.amountCapturedMinor > x.amountRefundedMinor)) {
    const found = await lookInto(deps, p), why = found.empty ? null : personFirst(found);
    if (why) return why;
  }
  return null;
}

/** The bookings of a service plan. It can only be discarded where this table exists. */
export async function bookingsOfPlan(sc: any, planId: string): Promise<string[]> {
  const { data, error } = await sc.from("rab_service_members").select("booking_id").eq("plan_id", planId);
  if (error) throw error;
  return (data ?? []).map((m: { booking_id: string }) => m.booking_id);
}

/** Payments of cancelled bookings that may have something left to do, by their id. */
export interface CancelledPaymentsPage {
  readonly rows: readonly { readonly paymentId: string; readonly bookingId: string; readonly due: boolean }[];
  readonly last: boolean;
}
export type CancelledPayments = (after: string | null) => Promise<Read<CancelledPaymentsPage>>;

const PAGE = 200, BOOKINGS_A_SWEEP = 50, SWEEP_FOR_MS = 120_000;
/** Money of a cancelled booking is looked at this long after the cancellation, and after the last change of its payment. */
export const LOOKED_AT_FOR_MS = 30 * 24 * 3_600_000;

/**
 * Where the last sweep stopped, so that those which do not end never stand in front of the others. After a restart it starts
 * at any place: a server that restarts often would otherwise ask for the same ones each time.
 */
let stoppedAt: string | null = randomUUID();

/**
 * Ask again for every cancelled booking with something left to do, and for those that were cancelled without asking. Returns
 * how many. `toSupport` gets those whose money only support can decide about.
 */
export async function stopCancelledPayments(
  deps: PaymentSliceDeps, payments: CancelledPayments, toSupport: (found: ForSupport) => Promise<void>, until = Date.now() + SWEEP_FOR_MS,
): Promise<number> {
  const done = new Set<string>();
  let wrapped = stoppedAt === null;
  for (;;) {
    const page = await payments(stoppedAt);
    if (!page.ok) { logger.warn({ detail: page.detail }, "payments of cancelled bookings could not be read"); return done.size; }
    for (const r of page.value.rows) {
      if (r.due && !done.has(r.bookingId)) {
        if (done.size >= BOOKINGS_A_SWEEP || Date.now() >= until) return done.size;
        done.add(r.bookingId);
        try { const found = await stopCancelledBooking(deps, r.bookingId); if (found) await toSupport(found); }
        catch (err) { logger.warn({ err, bookingId: r.bookingId }, "the payment of a cancelled booking awaits the next try"); }
      }
      stoppedAt = r.paymentId;
    }
    if (!page.value.last) continue;
    stoppedAt = null;
    if (wrapped) return done.size;
    wrapped = true;
  }
}

/** Over the service client. */
export function supabaseCancelledPayments(sc: any, now: () => Date = () => new Date()): CancelledPayments {
  return async (after) => {
    try {
      const since = new Date(now().getTime() - LOOKED_AT_FOR_MS).toISOString();
      const page = async (which: (q: any) => any): Promise<any[] | null> => {
        const q = which(sc.from("rent_buddy_booking_payments")
          .select("id, booking_id, state, intent_ref, intent_state, provider_cancel_owed, amount_captured_minor, amount_refunded_minor, updated_at, rent_buddy_bookings!inner(status, cancelled_at)"));
        const { data, error } = await (after !== null ? q.gt("id", after) : q).order("id", { ascending: true }).limit(PAGE);
        return error || !Array.isArray(data) ? null : data;
      };
      const [written, byBuddy] = await Promise.all([
        page((q) => q.in("rent_buddy_bookings.status", [...CANCELLED_STATUSES])
          .or(`and(amount_captured_minor.eq.0,or(provider_cancel_owed.is.true,and(state.neq.canceled,or(intent_state.is.null,intent_state.neq.canceled)))),and(state.in.(${HOLDING.join()}),updated_at.gte."${since}")`)),
        // Paid long ago, and then the Buddy cancelled: that writes nothing to the payment.
        page((q) => q.eq("rent_buddy_bookings.status", "cancelled_by_buddy").gte("rent_buddy_bookings.cancelled_at", since).in("state", [...HOLDING])),
      ]);
      if (!written || !byBuddy) return { ok: false, detail: "cancelled bookings' payments read failed" };
      // Behind the end of a full page there may be more, so nothing behind the first such end is looked at yet.
      const upTo = [written, byBuddy].filter((l) => l.length >= PAGE).map((l): string => l[l.length - 1].id).sort()[0];
      const rows = [...new Map([...written, ...byBuddy].map((r) => [r.id as string, r])).values()].filter((r) => !upTo || r.id <= upTo).sort((x, y) => (x.id < y.id ? -1 : 1));
      return { ok: true, value: { last: !upTo, rows: rows.map((r) => {
        const booking = r.rent_buddy_bookings, captured = Number(r.amount_captured_minor);
        return { paymentId: r.id, bookingId: r.booking_id,
          due: mayStillBeTaken({ state: r.state, intentRef: r.intent_ref, intentState: r.intent_state, amountCapturedMinor: captured, providerCancelOwed: r.provider_cancel_owed })
            || (HOLDING.includes(r.state) && captured > Number(r.amount_refunded_minor)
              // Of the others only what was written since the cancellation, as every capture after it is, or when its time is missing.
              && (byTheBuddy(booking) || !(Date.parse(r.updated_at) < Date.parse(booking.cancelled_at ?? "")))) };
      }) } };
    } catch { return { ok: false, detail: "cancelled bookings' payments read threw" }; }
  };
}
