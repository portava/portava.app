/**
 * changeRefunds — gives back what the agreed changes of a booking owe the traveller. Safe to repeat, to run twice at once,
 * and to stop anywhere.
 *
 * 1. Work out what every change gives back (changeAccounting.ts).
 * 2. Record it, all or nothing. From here on it is owed, whatever happens to this server or to the refund.
 * 3. Ask refunds.ts for each amount that is recorded and not made yet, under the change's own key. That process claims
 *    each refund, sends it once and never sends beside another one, so this file keeps no locks of its own.
 *
 * One charge that is stopped does not keep another charge of the booking from going back.
 *
 * No person asks here. So nothing is sent while a refund of the charge has failed and nobody has decided about it, nor when
 * the Buddy was already paid for the charge: both are answered with the reason and stay owed.
 */
import { randomUUID } from "node:crypto";
import { logger } from "../../../lib/logger.js";
import { disputeHolds, notYetRecorded, planCancellation, planPriceChanges, priceRefundKey, priceRefundRequest, type AdjustmentPart, type Held } from "./changeAccounting.js";
import { workOutObligation } from "./changeObligation.js";
import { chargeClosed, leftToDispute, partStandings, readChanges, refundIncomplete, waitsByItself, type AdjustmentRecord, type ChangeView, type CompensationRecord } from "./changeRecords.js";
import type { PaymentSliceDeps, SliceOutcome } from "./deps.js";
import { requestBookingRefund } from "./refunds.js";

export type ChangeSettlement =
  /** Everything that is owed was made. `compensation`: what Portava still owes the Buddy for delivered service. */
  | { readonly state: "settled"; readonly compensation: CompensationRecord | null }
  /** Ask again later: something is on its way, or could not be read. */
  | { readonly state: "waiting"; readonly reason: string }
  /** A person has to look. What is recorded stays owed. */
  | { readonly state: "held"; readonly reason: string; readonly detail: string };

const waiting = (reason: string): ChangeSettlement => ({ state: "waiting", reason });
const forAPerson = ({ reason, detail }: Held): ChangeSettlement => ({ state: "held", reason, detail });
/** Answers of refunds.ts that a person has to settle. Any other one that is not a success is asked again. */
const FOR_A_PERSON: ReadonlySet<string> = new Set(["refund_failed_before", "prior_payout_review", "refund_given_up", "refunded_by_hand", "refunded_anew", "refund_terms_changed", "amount_exceeds_refundable", "change_not_recorded", "refund_had_twice"]);

const originalPrice = (view: ChangeView): number => [...view.instructions].sort((a, b) => a.revision - b.revision)[0]!.previousServiceMinor;

function toRecord(view: ChangeView, part: AdjustmentPart, request: string, recordedAt: string, coveredBy: string | null = null): AdjustmentRecord {
  const i = view.instructions.find((x) => x.changeId === part.changeId)!;
  return {
    ...part, request, bookingId: view.bookingId, reason: i.cause ?? "price_reduced", initiator: i.initiator, originalServiceMinor: originalPrice(view), previousServiceMinor: i.previousServiceMinor,
    revisedServiceMinor: i.revisedServiceMinor, currency: i.currency, consent: i.consent, delivery: i.delivery, decidedAt: i.decidedAt, recordedAt, coveredBy,
  };
}

/** Two servers may record at the same moment. The second one reads what the first one wrote, and compares. */
const LOOKS = 3;

export async function settleBookingChanges(deps: PaymentSliceDeps, bookingId: string): Promise<ChangeSettlement> {
  for (let look = 1; look <= LOOKS; look++) {
    const view = await readChanges(deps, bookingId);
    if (view === "unreadable") return waiting("store_unavailable");
    if (view === null || !deps.changes) return { state: "settled", compensation: null };
    const now = deps.now().toISOString(), cancelled = planCancellation(view);
    if (!cancelled.ok) return waitsByItself(cancelled.reason) ? waiting(cancelled.reason) : forAPerson(cancelled);

    if (cancelled.value) {
      const { change, trigger, parts, disputed, compensation } = cancelled.value;
      const own = view.recorded.filter((r) => r.changeId === change.changeId && parts.some((p) => p.paymentId === r.paymentId)), fresh = notYetRecorded(parts, own);
      if (!fresh.ok) return forAPerson(fresh);
      const known = await deps.changes.readCompensation(bookingId);
      if (!known.ok) return waiting("store_unavailable");
      if (known.value && known.value.payMinor !== (compensation?.payMinor ?? 0)) return { state: "held", reason: "recorded_differs", detail: "another pay for the delivered part is recorded" };
      const pay = compensation && !known.value ? { ...compensation, bookingId, recordedAt: now } : null;
      if (fresh.value.length > 0 || pay) {
        const w = await deps.changes.record(fresh.value.map((p) => toRecord(view, p, `rab-refund:${p.paymentId}:${trigger}:full`, now)), pay);
        if (!w.ok && w.conflict) continue;
        if (!w.ok) return waiting("store_unavailable");
      }
      // Also ends every attempt that is still open, so this is asked for as long as one is.
      const left = view.charges.filter((c) => parts.some((p) => p.paymentId === c.id) && !chargeClosed(c, view)), stopped: ChangeSettlement[] = [];
      for (const c of left.length > 0 ? left : view.open ? [null] : []) {
        const lacks = c && refundIncomplete(c, view), stop = stops(await requestBookingRefund(deps, { bookingId, ...(c && { paymentId: c.id }), trigger, actorIsAdmin: true, actorUserId: SYSTEM, worker: true }));
        if (stop ?? lacks) stopped.push(stop ?? forAPerson(lacks!));
      }
      if (stopped.length > 0) return worst(stopped);
      if (left.length > 0 || view.open) return waiting("refund_on_its_way");
      // Nothing is left to say about one whose money is all with the traveller.
      const lost = disputeHolds(disputed.filter((id) => !chargeClosed(view.charges.find((c) => c.id === id)!, view)));
      if (lost) return forAPerson(lost);
      return { state: "settled", compensation: pay ?? known.value };
    }

    const plan = await planPriceChanges(deps.tax, view);
    if (!plan.ok) return waitsByItself(plan.reason) ? waiting(plan.reason) : forAPerson(plan);
    if (plan.value === null) return { state: "settled", compensation: null };
    // What was recorded on a charge that counts for nothing by now is done with, whichever refund gave its money back.
    const { parts } = plan.value, recorded = view.recorded.filter((a) => !view.settled.includes(a.paymentId)), known = notYetRecorded(parts, recorded);
    if (!known.ok) return forAPerson(known);
    // Two refunds of one charge go one after the other, so the first one that cannot go stops the rest of that charge.
    const stopped = new Map<string, ChangeSettlement>(), next: AdjustmentPart[] = [], covered = new Set<AdjustmentPart>();
    for (const [p, standing] of partStandings(parts, view)) {
      if (stopped.has(p.paymentId) || standing === "done") continue;
      const dispute = disputeHolds(plan.value.disputed.filter((id) => id === p.paymentId && leftToDispute(id, standing, view)));
      if (dispute) stopped.set(p.paymentId, forAPerson(dispute));
      else if (typeof standing !== "string") stopped.set(p.paymentId, forAPerson(standing));
      else if (standing === "goes_with_all") { const lacks = refundIncomplete(view.charges.find((c) => c.id === p.paymentId)!, view); stopped.set(p.paymentId, lacks ? forAPerson(lacks) : waiting("refund_on_its_way")); }
      else { next.push(p); if (standing === "covered") covered.add(p); }
    }
    const fresh = next.filter((p) => known.value.includes(p));
    if (fresh.length > 0) {
      const saidIn = (p: AdjustmentPart) => (covered.has(p) ? view.covers.filter((x) => x.changeId === p.changeId && x.paymentId === p.paymentId).at(-1)!.id : null);
      const w = await deps.changes.record(fresh.map((p) => toRecord(view, p, priceRefundKey(p.paymentId, p.changeId), now, saidIn(p))), null);
      if (!w.ok && w.conflict) continue;
      if (!w.ok) return waiting("store_unavailable");
    }
    for (const p of next) {
      if (covered.has(p) || stopped.has(p.paymentId)) continue;
      const stop = stops(await requestBookingRefund(deps, { bookingId, paymentId: p.paymentId, trigger: "price_reduced", amountMinor: p.refundMinor, requestKey: priceRefundRequest(p.changeId), actorIsAdmin: true, actorUserId: SYSTEM, worker: true }));
      if (stop) stopped.set(p.paymentId, stop);
    }
    if (stopped.size > 0) return worst([...stopped.values()]);
    const after = await readChanges(deps, bookingId);
    if (after === "unreadable" || after === null) return waiting("store_unavailable");
    return [...partStandings(parts, after).values()].every((standing) => standing === "done") ? { state: "settled", compensation: null } : waiting("refund_on_its_way");
  }
  return waiting("recorded_by_another_call");
}

const BOOKINGS_A_SWEEP = 50, SWEEP_FOR_MS = 120_000;
/** Where the last sweep stopped, so that bookings which stay open never stand in front of the others (as in cancelledBookingStop.ts). */
let stoppedAt: string | null = randomUUID();

/** Ask again for every booking whose changes may not be settled. Returns how many. `toFinance` gets those a person has to look at. */
export async function settleChangedBookings(
  deps: PaymentSliceDeps, toFinance: (bookingId: string, found: Extract<ChangeSettlement, { state: "held" }>) => Promise<void>, until = Date.now() + SWEEP_FOR_MS,
): Promise<number> {
  if (!deps.changes) return 0;
  const done = new Set<string>();
  let wrapped = stoppedAt === null;
  for (;;) {
    const page = await deps.changes.listChangedBookings(stoppedAt);
    if (!page.ok) { logger.warn({ detail: page.detail }, "the changed bookings could not be read"); return done.size; }
    for (const bookingId of page.value.bookingIds) {
      if (!done.has(bookingId)) {
        if (done.size >= BOOKINGS_A_SWEEP || Date.now() >= until) return done.size;
        done.add(bookingId);
        try {
          const found = await settleBookingChanges(deps, bookingId);
          if (deps.obligations) await workOutObligation(deps, bookingId);
          if (found.state === "held") await toFinance(bookingId, found);
        }
        catch (err) { logger.warn({ err, bookingId }, "the changes of a booking await the next try"); }
      }
      stoppedAt = bookingId;
    }
    if (!page.value.last) continue;
    stoppedAt = null;
    if (wrapped) return done.size;
    wrapped = true;
  }
}

/** Refunds.ts records support and Portava itself by role alone, so this name is written nowhere. */
const SYSTEM = "system";

/** What a person has to look at is said before what passes by itself. */
const worst = (stopped: readonly ChangeSettlement[]): ChangeSettlement => stopped.find((s) => s.state === "held") ?? stopped[0]!;

/** Null when the refund was made, or is with the provider. */
function stops(answer: SliceOutcome): ChangeSettlement | null {
  if (answer.httpStatus < 300) return null;
  const error = String(answer.body["error"]);
  // The last look of a full refund: the charge went back in between, or nothing was ever taken.
  if (error === "nothing_to_refund") return null;
  // One that failed at the bank says so once here. From then on refunds.ts waits for a person (refund_failed_before).
  return FOR_A_PERSON.has(error) ? { state: "held", reason: error, detail: String(answer.body["message"]) } : waiting(error);
}
