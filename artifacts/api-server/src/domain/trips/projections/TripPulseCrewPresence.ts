/**
 * §16 crew presence for the Trip Pulse — the one Pulse source that comes
 * through the crew map (TripCrewLocationService.getCrewMap, which applies
 * every §10 rule; nothing here reads a position row itself).
 *
 * WHY THIS IS ITS OWN FILE. check:flag-schema-prerequisites attributes every
 * table a file names to every flag it names, and refuses a flag that is ON
 * in production whose code names tables production lacks. This source sits
 * behind `trip_crew_map_enabled` (ON in production) and reads production
 * tables only; the Pulse's other sources are kernel-era tables behind
 * `trip_operational_projections_enabled` (seeded FALSE). Naming both flags
 * in TripPulseProjection.ts read — correctly, by that rule — as "an ON flag
 * whose code reaches trip_commitments / trip_stages / trip_transport_segments
 * / trip_goals". The split is the same one §43 made for the opportunity
 * projection: the crew flag lives with the crew read, and only there.
 */
import { isFlagEnabled } from "../../../lib/featureFlags.js";
import { getCrewMap, getViewerOwnPresence, CrewMapUnavailableError } from "../services/TripCrewLocationService.js";
import { metresBetween, type FriendNearbyValue, type GeoPoint, type SignalObservation } from "../services/TripSignals.js";
import type { PulseSourceReport } from "./TripPulseProjection.js";

export const FRIEND_NEARBY_BANDS: readonly { withinM: number; band: FriendNearbyValue["distanceBand"] }[] = [
  { withinM: 150, band: "same_venue" },
  { withinM: 1_500, band: "walking" },
  { withinM: 5_000, band: "nearby" },
];

export interface CrewPresenceForPulse {
  /** The viewer's own exact position through the crew map — the best location band there is — or null. */
  viewerPoint: GeoPoint | null;
  /** One observation per crew member within a band, keyed by member id. */
  observations: Map<string, SignalObservation<FriendNearbyValue>[]>;
  /** The source report the Pulse carries for `crew_presence`. */
  source: PulseSourceReport;
}

export async function readCrewPresenceForPulse(sc: any, tripId: string, viewerId: string, nowMs: number): Promise<CrewPresenceForPulse> {
  const observations = new Map<string, SignalObservation<FriendNearbyValue>[]>();
  if (!(await isFlagEnabled(sc, "trip_crew_map_enabled"))) {
    return { viewerPoint: null, observations, source: { name: "crew_presence", status: "no_source", observations: 0, detail: "trip_crew_map_enabled is off; presence not read" } };
  }
  const nowIso = new Date(nowMs).toISOString();
  try {
    // `nowMs` is this projection's clock; the crew map is read at it, not at
    // the wall clock, or the grant window and the freshness below disagree.
    const map = await getCrewMap(sc, tripId, viewerId, nowMs);
    // THE VIEWER IS NOT IN `map.members`, BY DESIGN. getCrewMap filters them out
    // of `allUserIds` and every read after that is scoped to that list, so this
    // used to be `map.members.find((m) => m.userId === viewerId)` and was
    // structurally always null — which made `viewerPoint` always null, which
    // made the loop below `continue` on every member, which meant this source
    // reported `status: "ok", observations: 0` on every trip, forever. The
    // viewer's own position comes from their own rows instead, at the same
    // `nowMs`; see getViewerOwnPresence.
    const me = await getViewerOwnPresence(sc, tripId, viewerId, nowMs);
    const viewerPoint: GeoPoint | null = me.point;
    const viewerSharing = me.liveShareActive;
    let n = 0;
    for (const m of map.members) {
      // The viewerId check is belt-and-braces: getCrewMap already excludes the
      // viewer. It stays so this loop is correct on its own terms rather than on
      // a contract enforced in another file.
      if (m.userId === viewerId || !m.exactCoords || !viewerPoint) continue;
      const d = metresBetween(viewerPoint, m.exactCoords);
      const band = FRIEND_NEARBY_BANDS.find((b) => d <= b.withinM)?.band;
      if (!band) continue;
      n++;
      const observedAt = m.observedAt ?? m.updatedAt ?? nowIso;
      const fresh = nowMs - Date.parse(observedAt) <= 5 * 60 * 1000;
      observations.set(m.userId, [{
        value: { userId: m.userId, distanceBand: band, bothSharing: viewerSharing && m.liveShareActive },
        confidence: fresh ? 0.9 : 0.6, sourceClass: "verified_firsthand", observedAt,
        expiresAt: m.liveShareExpiresAt ?? new Date(nowMs + 15 * 60 * 1000).toISOString(),
      }]);
    }
    return { viewerPoint, observations, source: { name: "crew_presence", status: "ok", observations: n, detail: map.onlyTheRecord ? "this viewer has only the record of the trip; its crew is not shown" : !viewerPoint ? "the viewer has no position; distance to crew cannot be judged" : n === 0 && map.members.some((m) => m.liveShareActive && !m.exactCoords) ? "crew shares carry an area only; distance to crew cannot be judged" : null } };
  } catch (err) {
    if (!(err instanceof CrewMapUnavailableError)) throw err;
    return { viewerPoint: null, observations, source: { name: "crew_presence", status: "unread", observations: 0, detail: `crew map unavailable: ${err.table}` } };
  }
}
