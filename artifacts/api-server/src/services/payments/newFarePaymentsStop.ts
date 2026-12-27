/**
 * The operator's stop for NEW Trail payments, for docs/qualification/rc-capture-withdrawal/DRAIN.md step 1.
 *
 * With the flag on, nobody gives a new payment permission (`authorize`) and nobody places a new hold (`place_hold`).
 * What is open still settles: capture, release, withdrawal, cancellation, refund, the payment history, the webhooks and
 * the sweep never ask this module, so they also go on while the flag cannot be read.
 *
 * Off by default: no row means that nobody stopped anything. An unreadable flag or an absent client counts as stopped,
 * as for the other `disable_*` switches (lib/featureFlags.ts). A process remembers the answer for up to 15 seconds
 * (lib/hotPathCache.ts), so a request can still open a payment for that long after the flag was set somewhere else.
 */
import { isKillSwitchEngaged, killSwitchStateUnknown, KILL_SWITCH_UNKNOWN_MESSAGE } from "../../lib/featureFlags.js";

const OPENS_A_PAYMENT: ReadonlySet<string> = new Set(["authorize", "place_hold"]);
export const NEW_FARE_PAYMENTS_PAUSED =
  "New payments are paused for a short time while payments are being updated. This request reserved and charged nothing. Please try again later. A payment that is already on hold can still be paid or cancelled.";

/** Why this action may not start now, or null when it may. Both refusals can be tried again later. */
export async function newFarePaymentRefusal(sc: unknown, action: string): Promise<{ message: string; reason: string } | null> {
  if (!OPENS_A_PAYMENT.has(action)) return null;
  if (killSwitchStateUnknown(sc)) return { message: KILL_SWITCH_UNKNOWN_MESSAGE, reason: "payments_unknown" };
  if (await isKillSwitchEngaged(sc, "disable_new_trail_payments")) return { message: NEW_FARE_PAYMENTS_PAUSED, reason: "payments_paused" };
  return null;
}
