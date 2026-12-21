/**
 * payoutSettlement — makes the journal and the charges agree with what is
 * recorded about a payout. Run after every provider report of it, the repeated
 * and the late ones included, and again when Finance runs the payout again, so
 * whatever an earlier run did not finish is finished by the next one.
 *
 *   recorded paid                        its one `paid` posting
 *   recorded failed, returned, canceled  the reversal of that posting, if it was
 *                                        booked (a provider may report `paid` and
 *                                        then `failed`: Stripe does when a bank
 *                                        sends the money back), and then its
 *                                        charges are let go for the next plan
 *   recorded paid, after its return      one more `paid` posting with its own key,
 *   was booked                           and one more return if that ends too
 *
 * The report is recorded BEFORE any of this, and the row is read again after a
 * posting. Two workers holding different reports therefore cannot both miss the
 * other: the one that posts reads the row after its posting, and the one that
 * writes the row reads the journal after its write. The journal is also read before
 * the row: a return that stands was booked after the row said so, so a row that is
 * read later and says paid was paid again, and is not an old report.
 *
 * A repeated key is answered with what the journal holds, also when somebody has
 * reversed it since. So what counts is which postings still stand, read after
 * posting: for a paid payout `paid` and not `returned`; for an ended one both or
 * neither, each for the last time it was paid. Anything else is a correction made by hand, and is left to a person.
 *
 * What cannot be settled is returned and stays visible on the row: above all a
 * `paid` payout with no posting. The journal refuses one when a lost dispute has
 * taken the money back first (3822: only a chargeback may take a payee below
 * zero). Who carries that loss is the owner's decision; nothing here makes it.
 */
import type { PaymentSliceDeps } from "./deps.js";
import { payoutKey, planPayoutPaidPosting, planPayoutReturnedPosting } from "./ledgerPostings.js";
import type { MonthlyPayoutState } from "./model.js";

const ATTEMPTS = 5;

/** Nothing was paid out after all. */
export function payoutEnded(state: MonthlyPayoutState): boolean {
  return state === "failed" || state === "returned" || state === "canceled";
}

/** `payout_paid_not_booked` only when the journal answered that it has no such payout, or will not take it. */
export interface Unsettled { readonly unresolved: "payout_paid_not_booked" | "payout_not_settled"; readonly detail: string }

/** The last time this payout was paid, or is to be booked as paid: which of its two bookings stand. */
interface Books { readonly nth: number; readonly paid: boolean; readonly back: boolean; readonly ref: string | null | undefined }

/** Null when the journal could not say. A time whose payment and return both stand is over, so the next one counts. */
async function booksOf(deps: PaymentSliceDeps, payoutId: string): Promise<Books | null> {
  for (let nth = 1; nth < 1000; nth++) {
    const [p, b] = [await deps.ledger.booked?.(payoutKey(payoutId, "paid", nth)), await deps.ledger.booked?.(payoutKey(payoutId, "returned", nth))];
    if (!p?.ok || !b?.ok) return null;
    if (!p.value || !b.value) return { nth, paid: p.value, back: b.value, ref: p.externalRef };
  }
  return null;
}

/** Null when the journal and the charges agree with the recorded payout; otherwise what is still missing. */
export async function settlePayout(deps: PaymentSliceDeps, payoutId: string): Promise<Unsettled | null> {
  const open = (detail: string): Unsettled => ({ unresolved: "payout_not_settled", detail });
  const unbooked = (why: string): Unsettled => ({ unresolved: "payout_paid_not_booked", detail: `payout paid and not booked: ${why}` });
  let left = open("payout changed concurrently on every attempt");
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const before = await booksOf(deps, payoutId);
    const read = await deps.store.getPayout(payoutId);
    if (!read.ok || !read.value) return open("payout unreadable");
    const payout = read.value;
    const ended = payoutEnded(payout.state);
    if (!ended && payout.state !== "paid") return null;
    if (!before) return open("the journal could not say whether this payout was booked");
    // Only the provider's own report says that it was paid again.
    if (!ended && before.nth > 1 && !(payout.lastSnapshot?.state === "paid" && payout.lastSnapshot.payoutRef === payout.payoutRef)) return open("its return is booked");
    // Timed by the provider's own report, so every run posts the same content.
    const at = payout.lastSnapshot?.updatedAt ?? payout.updatedAt;
    const paid = planPayoutPaidPosting(payout, at, before.nth), back = planPayoutReturnedPosting(payout, at, before.nth);
    if (!ended || (before.paid && !before.back)) {
      let r = await deps.ledger.post(ended ? back : paid);
      if (!ended && !r.ok && r.reason === "idempotency_conflict") {
        // Booked while somebody's typed reference stood on the row, and found at the provider under its own since. The same
        // posting with the reference it was booked under replays only if nothing else differs. The journal keeps that one.
        const ref = (await booksOf(deps, payoutId))?.ref;
        if (ref !== undefined && ref !== paid.externalRef) r = await deps.ledger.post({ ...paid, externalRef: ref });
      }
      if (!r.ok) return !ended && r.reason === "rejected" ? unbooked(`${r.reason}: ${r.detail}`) : open(`payout ${payout.state} and its booking not ${ended ? "reversed" : "confirmed"}: ${r.reason}: ${r.detail}`);
    }
    const now = await booksOf(deps, payoutId);
    const again = await deps.store.getPayout(payoutId);
    if (!again.ok || !again.value) return open("payout unreadable");
    // Another report was recorded meanwhile, and its worker may have posted too: settle what is recorded now.
    if (again.value.state !== payout.state) continue;
    if (!now) return open("the journal could not say whether this payout is booked");
    if (!ended) return now.back ? open("its return is booked") : now.paid ? null : unbooked("its booking was reversed");
    if (now.paid !== now.back) {
      // Another worker may have booked `paid` since the first look, so look again. What stays like this was corrected by hand.
      left = open(now.back ? "its booking was reversed twice" : "its reversal was reversed");
      continue;
    }
    const released = await deps.store.releasePayoutPayments(payout.id, deps.now().toISOString());
    return released.ok ? null : open("payment release write failed");
  }
  return left;
}
