/**
 * A check-in that says something is wrong becomes a safety alert.
 *
 * Two routes take check-ins: POST …/safety/checkin (rentABuddy.ts) and
 * POST …/check-in (rentABuddySpec.ts). The app uses both, and only the first one
 * told anybody. This is the one list for both of them.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { storeSafetyAlert } from "../services/notifications/buddySafetyAlertNotifier.js";

/** The check-in types, and the same words as an answer, that mean distress. */
export const DISTRESS_CHECKINS: readonly string[] = [
  "uncomfortable", "end_early", "contact_support", "start_safe_return", "unsafe", "emergency_phrase",
];

/**
 * Stores the alert when the check-in means distress. The answer to the person is
 * about their check-in, so it does not depend on this: an alert that could not be
 * stored is logged and tried again (storeSafetyAlert).
 */
export async function alertOnDistress(
  sc: SupabaseClient, log: any,
  checkin: { bookingId: string; booking: any; actorId: string; type: unknown; response: unknown },
): Promise<void> {
  const { bookingId, booking, actorId, type, response } = checkin;
  const says = (word: string) => type === word || response === word;
  if (!DISTRESS_CHECKINS.some(says)) return;

  // The target is the OTHER person, whom the repeat-abuse scan counts by. Except
  // for "end_early": finishing early is often nobody's fault (illness, weather),
  // and naming the other person would be an accusation nobody made.
  let target: string | null = null;
  if (!says("end_early")) {
    if (booking.traveler_id !== actorId) target = booking.traveler_id ?? null;
    else {
      const { data, error } = await sc.from("rent_buddy_profiles").select("user_id").eq("id", booking.buddy_id).maybeSingle();
      if (error) log?.error?.({ err: error, bookingId }, "distress check-in: the other person could not be read — the alert is stored without them");
      target = ((data as any)?.user_id as string | undefined) || null;
    }
  }
  await storeSafetyAlert(sc, log, {
    booking_id: bookingId, actor_user_id: actorId, target_user_id: target,
    event_type: "comfort_check_distress", metadata: { checkin_type: type, response },
  });
}
