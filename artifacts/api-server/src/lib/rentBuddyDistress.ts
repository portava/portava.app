/**
 * A check-in that says something is wrong becomes a safety alert.
 *
 * Two routes take check-ins: POST …/safety/checkin (rentABuddy.ts) and
 * POST …/check-in (rentABuddySpec.ts). The app uses both, and only the first one
 * told anybody. This is the one list for both of them.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { storeSafetyAlert } from "../services/notifications/buddySafetyAlertNotifier.js"; import { saidBy } from "./rentBuddySessionNow.js";

/** The check-in types, and the same words as an answer, that mean distress. */
export const DISTRESS_CHECKINS: readonly string[] = [
  "uncomfortable", "end_early", "contact_support", "start_safe_return", "unsafe", "emergency_phrase",
];

/**
 * A person's own words as PostgreSQL can keep them. It refuses a NUL character,
 * and half of an emoji cut off by a length limit, in `text` and in `jsonb` alike,
 * and then the whole report is lost over one unreadable character.
 */
export function storable<T>(value: T): T {
  const clean = (v: any): any =>
    typeof v === "string" ? v.replaceAll("\0", "").replace(/\p{Surrogate}/gu, "\uFFFD")
      : Array.isArray(v) ? v.map(clean)
        : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [clean(k), clean(x)]))
          : v;
  return clean(value);
}

/** How long a check-in waits for its alert, and for the one read before it. */
const ALERT_MS = 3_000;
const OTHER_PERSON_MS = 1_500;
const READ_TIMEOUT = Symbol("Buddy lookup timed out");

/** The user behind the Buddy profile, or null. A late answer counts as none: the alert must not wait for a name. */
async function buddyOf(sc: SupabaseClient, log: any, bookingId: string, profileId: unknown): Promise<string | null | typeof READ_TIMEOUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = { data: null, error: `no answer within ${OTHER_PERSON_MS} ms` };
  const late = new Promise<typeof timeout>((answer) => {
    timer = setTimeout(() => answer(timeout), OTHER_PERSON_MS);
  });
  const read = Promise.resolve(sc.from("rent_buddy_profiles").select("user_id").eq("id", profileId as string).maybeSingle()).catch((error) => ({ data: null, error }));
  const result = await Promise.race([read, late]);
  const { data, error } = result;
  clearTimeout(timer);
  if (error) log?.error?.({ err: error, bookingId }, "distress check-in: the other person could not be read — the alert is stored without them");
  if (result === timeout) return READ_TIMEOUT;
  return ((data as any)?.user_id as string | undefined) || null;
}

/**
 * Stores the alert when the check-in means distress. The answer to the person is
 * about their check-in, so it does not depend on this: an alert that could not be
 * stored is logged and tried again (storeSafetyAlert). Reading the other person
 * and storing share one limit of three seconds.
 *
 * `buddyUserId`: when the caller has read it already. `unnamed`: words that make
 * an alert without naming the other person.
 */
export async function alertOnDistress(
  sc: SupabaseClient, log: any,
  checkin: { bookingId: string; booking: any; actorId: string; type: unknown; response: unknown; buddyUserId?: string; unnamed?: readonly string[] },
): Promise<void> {
  const { bookingId, booking, actorId, type, response } = checkin;
  const says = (word: string) => type === word || response === word;
  if (!DISTRESS_CHECKINS.some(says)) return;
  const until = performance.now() + ALERT_MS;
  let storageBudget = ALERT_MS;

  // The target is the OTHER person, whom the repeat-abuse scan counts by. Except
  // for "end_early": finishing early is often nobody's fault (illness, weather),
  // and naming the other person would be an accusation nobody made.
  let target: string | null = null;
  if (!["end_early", ...(checkin.unnamed ?? [])].some(says)) {
    const other = booking.traveler_id !== actorId ? booking.traveler_id ?? null
      : checkin.buddyUserId || await buddyOf(sc, log, bookingId, booking.buddy_id);
    // A timer can fire just before its nominal deadline. Charge the full timeout
    // only when the timer won, leaving fast lookups their actual unused time.
    if (other === READ_TIMEOUT) storageBudget -= OTHER_PERSON_MS;
    else target = other;
  }
  await storeSafetyAlert(sc, log, {
    booking_id: bookingId, actor_user_id: actorId, target_user_id: target,
    event_type: "comfort_check_distress", metadata: saidBy({ checkin_type: type, response }),
  }, Math.max(0, Math.min(storageBudget, Math.floor(until - performance.now()))));
}
