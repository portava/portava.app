/**
 * changeObligation — works out what a changed booking still has to pay and what goes back, and records the answer that the
 * capture side and the booking side read (rab_finance_obligation).
 *
 * The amounts come from bookingMoney() alone. The database keeps them together with what they were worked out from, and gives
 * no answer once any of that has changed. So an answer that nobody renewed in time stops a charge and never allows one.
 * With it goes which charges the changes do not keep out of payouts. A payout with any other charge of such a booking is
 * refused, one of an older server that knows nothing of the changes too.
 *
 * Run it after anything that touches such a booking: a price decision, a capture, a refund, a decision of Finance. The sweep
 * in changeRefunds.ts does it for whatever was missed. It may run twice at once and be stopped anywhere.
 */
import { bookingMoney, payableCharges, readChanges, waitsByItself } from "./changeRecords.js";
import type { PaymentSliceDeps } from "./deps.js";
import type { Read, Write } from "./model.js";

/** What was worked out. `held`: nothing can be said, for this reason, and nothing may be charged. `payable`: the charges that may be paid out all the same. */
export type ObligationAnswer = { readonly payable: readonly string[] } & (
  | { readonly held: null; readonly serviceMinor: number; readonly refundMinor: number; readonly currency: string }
  | { readonly held: string });

export interface ObligationRecords {
  /** Everything the amounts of a booking are worked out from, as the database sees it now. */
  basis(bookingId: string): Promise<Read<Readonly<Record<string, unknown>>>>;
  /** `conflict`: the basis is another one by now, so nothing was written. */
  record(bookingId: string, basis: Readonly<Record<string, unknown>>, answer: ObligationAnswer): Promise<Write>;
}

const LOOKS = 3;

/** `answered`: the record is as things stand. `held`: it says why nothing can be charged. `waiting`: ask again later, and until then the database answers nothing. */
export async function workOutObligation(deps: PaymentSliceDeps, bookingId: string): Promise<{ readonly state: "answered" | "held" | "waiting"; readonly reason?: string }> {
  if (!deps.obligations || !deps.changes) return { state: "waiting", reason: "not_installed" };
  for (let look = 1; look <= LOOKS; look++) {
    // Before anything else is read: what changes from here on makes the write fail.
    const basis = await deps.obligations.basis(bookingId);
    if (!basis.ok) return { state: "waiting", reason: "store_unavailable" };
    const view = await readChanges(deps, bookingId);
    if (view === "unreadable") return { state: "waiting", reason: "store_unavailable" };
    if (view === null) return { state: "answered" };
    const money = await bookingMoney(deps, view);
    // Taxes that could not be asked for are asked again. Everything else that is held is an answer.
    if (!money.ok && waitsByItself(money.reason) && money.reason !== "payment_open") return { state: "waiting", reason: money.reason };
    const payable = payableCharges(view), currency = view.instructions[0]?.currency ?? view.charges[0]!.amount.currency;
    const answer: ObligationAnswer = money.ok
      ? { payable, held: null, serviceMinor: money.value.outstanding?.serviceMinor ?? 0, refundMinor: money.value.refundOnItsWayMinor + money.value.refundOwedMinor, currency }
      : { payable, held: money.reason };
    const w = await deps.obligations.record(bookingId, basis.value, answer);
    if (w.ok) return answer.held === null ? { state: "answered" } : { state: "held", reason: answer.held };
    if (!w.conflict) return { state: "waiting", reason: "store_unavailable" };
  }
  return { state: "waiting", reason: "changed_since" };
}
