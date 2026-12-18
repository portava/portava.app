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
 *
 * The report is recorded BEFORE any of this, and the row is read again after a
 * posting. Two workers holding different reports therefore cannot both miss the
 * other: the one that posts reads the row after its posting, and the one that
 * writes the row reads the journal after its write.
 *
 * What cannot be settled is returned in words and stays visible on the row: a
 * `paid` payout with no posting. The journal refuses one when a lost dispute has
 * taken the money back first (3822: only a chargeback may take a payee below
 * zero). Who carries that loss is the owner's decision; nothing here makes it.
 */
import type { PaymentSliceDeps } from "./deps.js";
import { planPayoutPaidPosting, planPayoutReturnedPosting, type LedgerPosting } from "./ledgerPostings.js";
import type { MonthlyPayoutState } from "./model.js";

const ATTEMPTS = 5;

/** Nothing was paid out after all. */
export function payoutEnded(state: MonthlyPayoutState): boolean {
  return state === "failed" || state === "returned" || state === "canceled";
}

/** Null when the journal and the charges agree with the recorded payout; otherwise what is still missing. */
export async function settlePayout(deps: PaymentSliceDeps, payoutId: string): Promise<string | null> {
  const post = async (p: LedgerPosting): Promise<string | null> => {
    const r = await deps.ledger.post(p);
    return r.ok ? null : `${r.reason}: ${r.detail}`;
  };
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const read = await deps.store.getPayout(payoutId);
    if (!read.ok || !read.value) return "payout unreadable";
    const payout = read.value;
    // Timed by the provider's own report, so every run posts the same content.
    const at = payout.lastSnapshot?.updatedAt ?? payout.updatedAt;
    const paid = planPayoutPaidPosting(payout, at);
    if (payout.state === "paid") {
      const failure = await post(paid);
      if (failure) return `payout paid and not booked: ${failure}`;
      // The journal answers a repeated key with what it holds, also when somebody has reversed that since.
      const stands = await deps.ledger.booked?.(paid.key);
      if (stands?.ok && !stands.value) return "payout paid and not booked: its booking was reversed";
    } else if (payoutEnded(payout.state)) {
      const booked = await deps.ledger.booked?.(paid.key);
      if (!booked?.ok) return "the journal could not say whether this payout was booked";
      const failure = booked.value ? await post(planPayoutReturnedPosting(payout, at)) : null;
      if (failure) return `payout ended and its booking not reversed: ${failure}`;
      const released = await deps.store.releasePayoutPayments(payout.id, deps.now().toISOString());
      if (!released.ok) return "payment release write failed";
    } else return null;
    const again = await deps.store.getPayout(payoutId);
    if (!again.ok || !again.value) return "payout unreadable";
    if (again.value.state === payout.state) return null;
  }
  return "payout changed concurrently on every attempt";
}
