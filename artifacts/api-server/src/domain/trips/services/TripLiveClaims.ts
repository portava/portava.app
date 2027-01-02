/**
 * What people report live about the places of a trip, for the pulse and the opportunities.
 *
 * It comes through lib/liveClaimRead, never from intel_state_snapshots itself. The projection writes a snapshot for a
 * group that is too small as well, with its value and `privacy_eligible = false`, and a snapshot does not say whether its
 * scope is released: only that read asks the switches, the emergency stop, the released scopes and the privacy gate.
 */
import { SAFETY_CLAIM_LEVEL, SAFETY_CLAIM_TYPE } from "../../../lib/mapProducers/safetyNoticeProducer.js";
import { ROWS_IN_ONE_ANSWER, forgetReleasedScopes, liveClaimReadFailed, liveLabelsServable, liveLabelsState, readLiveClaims, type LiveClaim } from "../../../lib/liveClaimRead.js";

export interface TripLiveClaims {
  /** "off": live reports are not switched on, or stopped. "unread": they could not be read, which is not "nothing is reported". */
  status: "ok" | "off" | "unread";
  /** Per place, the best claim first. */
  claims: Array<LiveClaim & { subjectId: string }>;
}

const PLACES_AT_ONCE = 8;
/** For the warnings: so few that one answer holds every zone of every place. */
const WARNINGS_AT_ONCE = 25;

/**
 * The time by which live things are judged when somebody asks about the moment `asked`. What has ended by now is not live
 * for a moment in the past either, and a later moment sees only what lasts until then.
 */
export const liveTimeFor = (asked: Date): Date => new Date(Math.max(asked.getTime(), Date.now()));

export async function readTripLiveClaims(sc: any, subjectIds: readonly string[], claimTypes: readonly string[], now: Date): Promise<TripLiveClaims> {
  forgetReleasedScopes(); // the answer is stored: in the decision ledger, and by Compass in the conversation
  if (!(await liveLabelsServable(sc))) return { status: "off", claims: [] };
  const claims: TripLiveClaims["claims"] = [];
  for (let i = 0; i < subjectIds.length; i += PLACES_AT_ONCE) {
    const places = subjectIds.slice(i, i + PLACES_AT_ONCE);
    const reads = await Promise.all(places.map((id) => readLiveClaims(sc, id, { claimTypes, now })));
    if (reads.some(liveClaimReadFailed)) return { status: "unread", claims: [] };
    reads.forEach((read, n) => claims.push(...read.filter((claim) => Date.parse(claim.expiresAt) > now.getTime()).map((claim) => ({ ...claim, subjectId: places[n]! }))));
  }
  return { status: "ok", claims };
}

/**
 * The places with a reviewed warning of a dangerous crowd; null when that could not be read, and then the caller
 * recommends none of them. A switch that could not be read is such a case too: it may be on.
 *
 * As on the map (lib/mapProducers/safetyNoticeProducer), the warning does not wait for the release of its scope: the
 * list decides where a crowd label is shown, and a warning held back by it would send the crew there. Everything else
 * holds: the switches, the emergency stop, the privacy gate and the end of the claim. It only ever takes a place out.
 */
export async function placesWithDangerousCrowd(sc: any, subjectIds: readonly string[], now: Date): Promise<Set<string> | null> {
  const dangerous = new Set<string>();
  if (subjectIds.length === 0) return dangerous;
  const live = await liveLabelsState(sc);
  if (live !== "on") return live === "off" ? dangerous : null;
  const batches = Array.from({ length: Math.ceil(subjectIds.length / WARNINGS_AT_ONCE) }, (_, i) => subjectIds.slice(i * WARNINGS_AT_ONCE, (i + 1) * WARNINGS_AT_ONCE));
  const answers = await Promise.all(batches.map((places) => sc.from("intel_state_snapshots").select("subject_id, value, privacy_eligible, expires_at")
    .in("subject_id", places).eq("claim_type", SAFETY_CLAIM_TYPE).eq("privacy_eligible", true).gt("expires_at", now.toISOString())));
  for (const { data, error } of answers) {
    if (error || !Array.isArray(data) || data.length >= ROWS_IN_ONE_ANSWER) return null;
    for (const r of data) if (r.value?.level === SAFETY_CLAIM_LEVEL && r.privacy_eligible === true && Date.parse(r.expires_at) > now.getTime()) dangerous.add(String(r.subject_id));
  }
  return dangerous;
}
