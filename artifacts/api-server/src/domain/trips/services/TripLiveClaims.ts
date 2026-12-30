/**
 * What people report live about the places of a trip, for the pulse and the opportunities.
 *
 * It comes through lib/liveClaimRead, never from intel_state_snapshots itself. The projection writes a snapshot for a
 * group that is too small as well, with its value and `privacy_eligible = false`, and a snapshot does not say whether its
 * scope is released: only that read asks the switches, the emergency stop, the released scopes and the privacy gate.
 */
import { SAFETY_CLAIM_LEVEL, SAFETY_CLAIM_TYPE } from "../../../lib/mapProducers/safetyNoticeProducer.js";
import { forgetReleasedScopes, liveClaimReadFailed, liveLabelsServable, readLiveClaims, type LiveClaim } from "../../../lib/liveClaimRead.js";

export interface TripLiveClaims {
  /** "off": live reports are not switched on, or stopped. "unread": they could not be read, which is not "nothing is reported". */
  status: "ok" | "off" | "unread";
  /** Per place, the best claim first. */
  claims: Array<LiveClaim & { subjectId: string }>;
}

const PLACES_AT_ONCE = 8;

export async function readTripLiveClaims(sc: any, subjectIds: readonly string[], claimTypes: readonly string[], now: Date): Promise<TripLiveClaims> {
  forgetReleasedScopes(); // the answer is stored: in the decision ledger, and by Compass in the conversation
  if (!(await liveLabelsServable(sc))) return { status: "off", claims: [] };
  const claims: TripLiveClaims["claims"] = [];
  for (let i = 0; i < subjectIds.length; i += PLACES_AT_ONCE) {
    const places = subjectIds.slice(i, i + PLACES_AT_ONCE);
    const reads = await Promise.all(places.map((id) => readLiveClaims(sc, id, { claimTypes, now })));
    if (reads.some(liveClaimReadFailed)) return { status: "unread", claims: [] };
    reads.forEach((read, n) => claims.push(...read.map((claim) => ({ ...claim, subjectId: places[n]! }))));
  }
  return { status: "ok", claims };
}

/**
 * The places with a reviewed warning of a dangerous crowd; null when that could not be read.
 *
 * As on the map (lib/mapProducers/safetyNoticeProducer), the warning does not wait for the release of its scope: the
 * list decides where a crowd label is shown, and a warning held back by it would send the crew there. Everything else
 * holds: the switches, the emergency stop, the privacy gate and the end of the claim. It only ever takes a place out.
 */
export async function placesWithDangerousCrowd(sc: any, subjectIds: readonly string[], now: Date): Promise<Set<string> | null> {
  if (subjectIds.length === 0 || !(await liveLabelsServable(sc))) return new Set();
  const { data, error } = await sc.from("intel_state_snapshots").select("subject_id, value, privacy_eligible, expires_at")
    .in("subject_id", subjectIds).eq("claim_type", SAFETY_CLAIM_TYPE).eq("privacy_eligible", true).gt("expires_at", now.toISOString());
  if (error || !Array.isArray(data)) return null;
  return new Set(data.filter((r) => r.value?.level === SAFETY_CLAIM_LEVEL && r.privacy_eligible === true && Date.parse(r.expires_at) > now.getTime()).map((r) => String(r.subject_id)));
}
