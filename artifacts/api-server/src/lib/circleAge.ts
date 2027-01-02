/**
 * The age limit of a trusted circle, asked before an invitation to it is accepted.
 *
 * One function for both accept routes, through lib/circleStanding.ts: POST /circle-invites/:id/accept skipped the limit
 * while POST /me/requests/circle_invite/:id/accept asked for it, so the limit held only for whoever used the second one.
 *
 * "This circle has no age limit" is the PERMISSIVE answer. supabase-js RESOLVES on a database error, so an unreadable
 * `circle_age_settings` looks like an owner without a limit unless `.error` is read. A row that is absent means the owner
 * set no limit; a row that could not be read means that nobody knows. The second is a retryable refusal, here as in
 * GET /circle-age-settings/:ownerId (routes/circleAgeSettings.ts), and so is a missing service client.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAgeEligibilityReason } from "./ageEligibility.js";
import { AGE_CHECK_UNAVAILABLE_MESSAGE, AGE_NOT_VERIFIED_ADULT_MESSAGE, gateAgeFrom } from "./gateAge.js";
import { readVerifiedAgeSignal } from "./travelerVerification.js";

export type CircleAgeRefusal =
  | { code: "degraded_unavailable"; message: string; err: unknown }
  | { code: "age_not_eligible"; reason: string; message: string };
type Log = { warn: (fields: object, message: string) => void };

const SETTINGS_UNAVAILABLE = "Age settings are temporarily unavailable";

/** Why the age limit of `ownerId`'s circle keeps `userId` out, or null. */
export async function circleAgeRefusal(sc: SupabaseClient | null, ownerId: string, userId: string, log: Log): Promise<CircleAgeRefusal | null> {
  if (!sc) return { code: "degraded_unavailable", message: SETTINGS_UNAVAILABLE, err: "no service client" };
  // Three reads at once: the verified age costs no second round trip.
  const [settings, profile, ageSignal] = await Promise.all([
    sc.from("circle_age_settings").select("age_limit_enabled, min_age, max_age").eq("owner_id", ownerId).maybeSingle(),
    sc.from("profiles").select("date_of_birth").eq("id", userId).maybeSingle(),
    readVerifiedAgeSignal(sc, userId),
  ]);
  // An unreadable profile must not become "your profile needs a date of birth", which would be a claim about the person.
  const err = settings.error ?? profile.error;
  if (err) return { code: "degraded_unavailable", message: SETTINGS_UNAVAILABLE, err };

  const limit = settings.data as { age_limit_enabled?: boolean; min_age: number | null; max_age: number | null } | null;
  if (!limit?.age_limit_enabled) return null; // read, and there is no limit
  const dob = (profile.data as { date_of_birth?: string | null } | null)?.date_of_birth ?? null;
  // Through the seam (lib/gateAge.ts): a verified age that contradicts the typed birthday has to reach this decision.
  const age = gateAgeFrom(dob, ageSignal);
  if (age.state === "unreadable") return { code: "degraded_unavailable", message: AGE_CHECK_UNAVAILABLE_MESSAGE, err: "age unresolved" };
  const answer = age.state === "verified_minor"
    ? { eligible: false, reason: "not_verified_adult", publicMessage: AGE_NOT_VERIFIED_ADULT_MESSAGE }
    : getAgeEligibilityReason(age.dateOfBirth, true, limit.min_age, limit.max_age);
  if (answer.eligible) return null;

  void (async () => { // best effort: the refusal does not wait for its record
    const { error } = await sc.from("age_limit_audit_log").insert({
      actor_user_id: userId, target_type: "circle", target_id: ownerId, action: "circle_invite_accept_blocked", reason: answer.reason,
    });
    if (error) log.warn({ err: error }, "age limit audit insert failed (best-effort)");
  })();
  return { code: "age_not_eligible", reason: String(answer.reason), message: String(answer.publicMessage) };
}
