/**
 * rentBuddyEarningsEstimate: what a Buddy would keep of a booking that waits
 * for their answer.
 *
 * The app used to work this out itself, as 90 % of the price, whatever the fee
 * schedule said. It is worked out here now, through the very functions that
 * write the booking's ledger entry (lib/rentBuddyEarningsLedger.ts), so that
 * both are the same sum of the same price and rate:
 *
 *   rate      `resolveFeeSchedule`, the schedule of record for their level,
 *             which refuses a rate that the checkout does not charge.
 *   base      the booking's `total_usd`, never with a tip.
 *   rounding  `platformFeeUsdFor` (whole cents, the fraction is the Buddy's),
 *             then the balance of the entries, as the ledger row is written.
 *
 * It is worked out from the booking as it is now. The ledger entry is written
 * once, when the booking is made, and not again when an extra is added or the
 * rate changes while the request waits, so an entry can be older than this.
 *
 * `null` means "could not be worked out", and the app says so. It is never a
 * zero and never a usual rate in place of the one that could not be read.
 *
 * For the Buddy alone. `mapBooking` answers the traveller too, so the number is
 * added at the Buddy's own list and not there.
 */
import { buildBookingEntries, fromMinor, reconstructBalances } from "./creatorLedgerEntries.js";
import { RENT_BUDDY_FEE_RULE_VERSION } from "./creatorLedgerRows.js";
import { logger } from "./logger.js";
import { describeFeeScheduleFailure, platformFeeUsdFor, resolveFeeSchedule, type FeeScheduleRule } from "./rentBuddyFeeSchedule.js";

/** The share of one booking at a rate that is known, or null. Tips, refunds and taxes are not in it. */
export function buddyShareUsd(booking: any, rule: FeeScheduleRule, buddyUserId: string): number | null {
  const total = booking?.total_usd == null || booking.total_usd === "" ? NaN : Number(booking.total_usd);
  if (!(total > 0)) return null;
  // A booking may carry the rate it was made with (4076), and no payment is taken at another one.
  const booked = booking.booking_rate_terms;
  if (booked != null && booked.buddyCommissionBps !== rule.platformFeeBasisPoints) return null;
  const fee = platformFeeUsdFor(total, rule);
  if (fee === null) return null;
  const built = buildBookingEntries({
    bookingId: String(booking.id ?? ""), beneficiaryUserId: buddyUserId, ruleVersion: RENT_BUDDY_FEE_RULE_VERSION,
    totalUsd: total, tipUsd: 0, platformFeeUsd: fee, travelerServiceFeeUsd: 0, collectedMinor: 0,
  });
  if (built.status !== "built") return null;
  const share = fromMinor(reconstructBalances(built.entries).buddy_payable);
  return Number.isFinite(share) && share > 0 ? share : null;
}

/** The estimate for each of these bookings of one Buddy, in their order. The rate is looked up once, and not at all for an empty list. */
export async function buddyEarningsEstimates(svc: any, buddy: { userId: string; level: unknown }, bookings: readonly any[]): Promise<Array<number | null>> {
  if (bookings.length === 0) return [];
  const schedule = await resolveFeeSchedule(svc, typeof buddy.level === "string" ? buddy.level : null);
  if (schedule.status !== "resolved") {
    logger.warn({ feeScheduleStatus: schedule.status, detail: describeFeeScheduleFailure(schedule) }, "a Buddy's requests are shown without an estimate: the platform fee could not be resolved");
    return bookings.map(() => null);
  }
  return bookings.map((booking) => buddyShareUsd(booking, schedule.rule, buddy.userId));
}
