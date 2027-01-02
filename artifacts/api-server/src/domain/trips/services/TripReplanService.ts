/**
 * The replan and the meeting point over the trip — one computation each,
 * shared by the routes (server/trips/readRoutes/tripProjections.ts) and the Compass tools
 * (§12.1 replanDay, findMeetingPoint). Reads through loadImpactState and
 * the projections; writes nothing. Creating the proposals a replan calls
 * for is the route's decision, made only when asked.
 */
import { crewView, loadImpactState } from "./TripImpactState.js";
import { replanDay, type ReplanConstraints, type ReplanDiff } from "./TripReplan.js";
import { buildTripFreedomProjection } from "../projections/TripFreedomProjection.js";
import { buildTripPulseProjection } from "../projections/TripPulseProjection.js";
import { buildTripOpportunityProjection, straightLineEstimator } from "../projections/TripOpportunityProjection.js";
import { evaluateRiskTriggers } from "./TripRiskTriggers.js";
import { looksWeatherSensitive } from "./TripSignals.js";
import { findMeetingPoint, type MeetingPointResult, type MeetingCandidate } from "./TripMeetingPoint.js"; import { liveTimeFor, placesWithDangerousCrowd } from "./TripLiveClaims.js"; import { readTripPlaceCatalogIds } from "./TripPlaceCatalogIds.js";
import { getCrewMap, CrewMapUnavailableError } from "./TripCrewLocationService.js";
import { isFlagEnabled } from "../../../lib/featureFlags.js";
import { withholdDecidedPlanItems, PLAN_ITEM_PRIVACY_COLUMNS, ownerOnlyAccess } from "../policies/privateAnchorAccess.js";
import { planItemAccessFor } from "../../../server/trips/privateAnchorShares.js"; import { closedGemCopies, readCrewPlaces, withoutGems } from "../../../services/hiddenGems/gemPlanItems.js";

import { localDayString } from "../../../services/airport/AirportTime.js";

export type ReplanResult =
  | { ok: true; day: string; timezone: string; diff: ReplanDiff; sourceTripVersion: number | null; unread: string[] }
  | { ok: false; reason: string; message: string };

export async function computeReplan(sc: any, tripId: string, userId: string, opts: { day?: string | null; constraints?: ReplanConstraints; now?: Date; /** The answer is passed on to the crew. */ forCrew?: boolean } = {}): Promise<ReplanResult> {
  const now = opts.now ?? new Date();
  const loaded = await loadImpactState(sc, tripId, { now, viewerId: userId });
  if (!loaded.ok) return { ok: false, reason: loaded.reason, message: loaded.message };
  const freedom = await buildTripFreedomProjection(sc, tripId, { now, viewerId: userId });
  if (!freedom.ok) return { ok: false, reason: freedom.reason, message: freedom.message };
  const timezone = freedom.projection.tripBounds?.timezone ?? "UTC";
  const day = opts.day && /^\d{4}-\d{2}-\d{2}$/.test(opts.day) ? opts.day : localDayString(timezone, now);
  const pulse = await buildTripPulseProjection(sc, tripId, userId, { now });
  const signals = pulse.ok ? pulse.projection.signals : [];
  const opp = await buildTripOpportunityProjection(sc, tripId, userId, { now, freedom: freedom.projection, pulse: pulse.ok ? pulse.projection : undefined });
  const opportunities = await withoutGems(sc, opp.ok ? opp.projection.windows.flatMap((w) => w.executable) : []); // the plan item the kernel makes of an accepted "add" has no source, and could not close with its gem
  const st = opts.forCrew ? crewView(loaded.state) : loaded.state;
  const arrivals = new Map(freedom.projection.arrivalEstimates.map(hop => [hop.commitmentId, hop.estimatedArrivalAt]));
  const triggers = evaluateRiskTriggers({
    now: now.getTime(), crewSize: st.crewIds.length || 1, signals,
    commitments: st.commitments.map((c) => ({ id: c.id, type: c.type, startsAt: c.startsAt, requiredArrivalAt: c.requiredArrivalAt,
      estimatedArrivalAt: arrivals.get(c.id) ?? null, participantIds: c.participantIds })),
    // `participantIds` is 2771's attendance, already derived by
    // loadImpactState (census-trips TR150). Passed as well as counted: the
    // replan's weather trigger names the same people the Today projection's
    // does, and a crew reading one screen after the other is not told two
    // different things about who a rained-on plan concerns.
    plans: st.plans.map((p) => ({ id: p.id, title: p.title, startsAt: p.startsAt, endsAt: p.endsAt, weatherSensitive: looksWeatherSensitive(p.title), partySize: p.participantIds.length || null, participantIds: p.participantIds })),
    transport: st.transport.map((t) => ({ id: t.id, mode: t.mode, state: t.state, plannedDepartureAt: t.plannedDepartureAt, partySize: t.partySize, capacity: null })),
  });
  const diff = replanDay({ now: now.getTime(), day, timezone, plans: st.plans, state: st, conflicts: freedom.projection.conflicts, signals, triggers, windows: freedom.projection.windows, opportunities: opportunities ?? [], actorUserId: userId, constraints: opts.constraints });
  return { ok: true, day, timezone, diff, sourceTripVersion: loaded.sourceTripVersion, unread: opportunities ? loaded.unread : [...loaded.unread, "hidden_gems"] };
}

export type MeetingPointComputation =
  | { ok: true; result: MeetingPointResult; candidatesConsidered: number; candidates: MeetingCandidate[]; sourceTripVersion: number | null; unread: string[] }
  | { ok: false; reason: string; message: string };

export async function computeMeetingPoint(sc: any, tripId: string, userId: string, opts: { participantIds?: string[]; planId?: string | null; candidateIds?: string[]; now?: Date } = {}): Promise<MeetingPointComputation> {
  const now = opts.now ?? new Date();
  const loaded = await loadImpactState(sc, tripId, { now, viewerId: userId });
  if (!loaded.ok) return { ok: false, reason: loaded.reason, message: loaded.message };
  // §14.3's party, in the order of how much the caller actually knows
  // (census-trips TR150):
  //
  //   1. an explicit list        — the caller states the party.
  //   2. a PLAN                  — the party is that plan's 2771 attendance,
  //                                which `loadImpactState` already derives
  //                                (GOING / MAYBE; SOLO scope means nobody
  //                                but its owner). This is the case the row
  //                                names: "meet for the hike" is a meeting
  //                                point for the people going on the hike,
  //                                not for fourteen people who are not.
  //   3. neither                 — the whole crew, as before.
  //
  // A named plan that is NOT on this trip is REFUSED rather than silently
  // falling through to the crew: answering with a fourteen-person meeting
  // point to a request about one plan is a confident wrong answer, and the
  // caller cannot tell it happened.
  let wanted: string[];
  if (opts.participantIds && opts.participantIds.length > 0) {
    wanted = opts.participantIds;
  } else if (opts.planId) {
    const plan = loaded.state.plans.find((p) => p.id === opts.planId);
    if (!plan) return { ok: false, reason: "TRIP_PLAN_NOT_FOUND", message: "That plan is not on this trip" };
    wanted = plan.participantIds;
  } else {
    wanted = loaded.state.crewIds;
  }
  const positions = new Map<string, { lat: number; lng: number } | null>();
  let positionReason = "trip_crew_map_enabled is off; no position is read";
  if (await isFlagEnabled(sc, "trip_crew_map_enabled")) {
    try {
      const map = await getCrewMap(sc, tripId, userId);
      for (const m of map.members) positions.set(m.userId, m.exactCoords ?? null);
      positionReason = "no shared position visible to the viewer (§10)";
    } catch (err) { if (!(err instanceof CrewMapUnavailableError)) throw err; positionReason = `crew map unavailable: ${err.table}`; }
  }
  const nextFor = (id: string) => {
    const soon = loaded.state.commitments.filter((c) => c.participantIds.includes(id)).map((c) => ({ c, at: Date.parse(c.requiredArrivalAt ?? c.startsAt ?? "") })).filter((x) => Number.isFinite(x.at) && x.at > now.getTime()).sort((a, b) => a.at - b.at)[0];
    return soon ? { id: soon.c.id, arriveBy: new Date(soon.at).toISOString(), point: null } : null;
  };
  // §29.6 / §54.1: a candidate source that could not be READ is named, not
  // served as "there are no candidates there". Both reads are optional — the
  // meeting point is still computable from the other one — so the failure is a
  // named unread rather than a refusal, and it joins the list loadImpactState
  // already started.
  const unread = [...loaded.unread];
  const { data: savedRows, error: savedErr } = await readCrewPlaces(sc, null, sc.from("trip_saved_places").select("id, place_id, user_id, place_name, place_type, lat, lng").eq("trip_id", tripId));
  if (savedErr) unread.push("trip_saved_places");
  const { data: rawPlanRows, error: planErr } = await sc.from("trip_plan_items").select("id, title, category, lat, lng, source_type, source_id, creator_id, location_is_private, privacy_scope" satisfies `${string}, ${typeof PLAN_ITEM_PRIVACY_COLUMNS}`).eq("trip_id", tripId).is("removed_at", null);
  // census-trips §81: another member's private place is no candidate, and is never named in the result.
  const planRows = planErr ? null : withholdDecidedPlanItems((rawPlanRows ?? []) as any[], await planItemAccessFor(sc, tripId, userId));
  if (!planRows) unread.push("trip_plan_items"); const circleGems = (await closedGemCopies(sc, null, (rawPlanRows ?? []) as any[])).closed; // a meeting point is shown to the whole crew, so a gem that is not public is never one, not for its submitter either
  // A crew is not sent to a place with a reviewed warning of a dangerous crowd, nor to one whose warnings could not be
  // read: that is named like the other reads, and the point is worked out from the rest. Whatever else stands at the same spot is that place too.
  const catalog = await readTripPlaceCatalogIds(sc, ((savedRows ?? []) as any[]).map((s) => s.place_id)), placeOf = (s: any) => catalog.ids.get(s.place_id) ?? "";
  const dangerous = await placesWithDangerousCrowd(sc, [...new Set(catalog.ids.values())], liveTimeFor(now));
  if (!dangerous || catalog.unread.size > 0) unread.push("intel_state_snapshots");
  const crowdOf = (s: any) => ({ crowdLevel: dangerous?.has(placeOf(s)) ? "unsafe_density" : null, crowdUnread: catalog.unread.has(s.place_id) || (!dangerous && catalog.ids.has(s.place_id)) }), spot = (r: any) => `${r.lat},${r.lng}`; const doubted = new Map(((savedRows ?? []) as any[]).map((s) => [spot(s), crowdOf(s)] as const).filter(([, c]) => c.crowdLevel || c.crowdUnread)); const candidates: MeetingCandidate[] = [
    ...((savedRows ?? []) as any[]).filter((s) => typeof s.lat === "number" && typeof s.lng === "number").map((s) => ({ id: `saved:${s.id}`, name: String(s.place_name ?? ""), point: { lat: s.lat, lng: s.lng }, placeType: s.place_type ?? null, ...(doubted.get(spot(s)) ?? crowdOf(s)) })),
    ...((planRows ?? []) as any[]).filter((p) => typeof p.lat === "number" && typeof p.lng === "number").map((p) => ({ id: `plan:${p.id}`, name: String(p.title ?? ""), point: { lat: p.lat, lng: p.lng }, placeType: p.category === "meeting_point" ? "meeting_point" : p.category ?? null, privateAnchor: p.location_is_private === true || circleGems.has(String(p.id)), ...doubted.get(spot(p)) })),
  ];
  const chosen = opts.candidateIds && opts.candidateIds.length > 0 ? candidates.filter((c) => opts.candidateIds!.includes(c.id)) : candidates;
  const result = findMeetingPoint({
    now: now.getTime(),
    participants: wanted.map((id) => ({ userId: id, point: positions.get(id) ?? null, positionReason: positions.get(id) ? null : positionReason, nextCommitment: nextFor(id) })),
    candidates: chosen, partySize: wanted.length, travel: (a, b) => straightLineEstimator.minutes(a, b),
  });
  return { ok: true, result, candidatesConsidered: chosen.length, candidates: chosen, sourceTripVersion: loaded.sourceTripVersion, unread };
}
