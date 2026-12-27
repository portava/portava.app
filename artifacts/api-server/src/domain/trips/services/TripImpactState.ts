/**
 * The trip as the impact preview, the replan and the meeting point see it —
 * one loader, under the operational-projections gate that owns 2782's
 * transport segments and 2761's commitments. Everything the pure engines
 * (TripImpactPreview, TripReplan, TripMeetingPoint) take is read here, once,
 * and nothing is written.
 */
import { tripOperationalProjectionsGate, refusalForGate } from "../policies/tripOperationalProjections.js";
import { projectTripSafety, type SafetySessionRow } from "../projections/TripSafetyProjection.js"; import { isOnlyTheRecord } from "./TripCrewSharingStanding.js"; import { whoLetsOthersSee } from "../../../services/location/locationSharingAllowed.js";
import type { ImpactState, StatePlan, StateReservation, StateTransport, StateCommitment } from "./TripImpactPreview.js";
import { withholdDecidedPlanItems, planScopeAdmitsCrew, PLAN_ITEM_PRIVACY_COLUMNS, ownerOnlyAccess } from "../policies/privateAnchorAccess.js"; import { layoversAmong } from "../policies/layoverInPlan.js";
import { withBookingTimes, withPlanTimes } from "../../../server/trips/planItemTimes.js"; import { isUnsettledBooking, openBookings } from "../../../server/trips/bookingAnswer.js"; import { daysInTheWay, knownMoments, onlyOnFirstDay } from "./PlanItemTime.js"; import { planItemAccessFor } from "../../../server/trips/privateAnchorShares.js";

export type ImpactStateResult =
  | { ok: true; state: ImpactState; sourceTripVersion: number | null; unread: string[] }
  | { ok: false; reason: "TRIP_NOT_FOUND" | "TRIP_PROJECTION_UNAVAILABLE" | "FEATURE_DISABLED"; message: string };

/** `viewerId`: the person the preview is FOR (census-trips §81). Absent = nobody's private places. */
export async function loadImpactState(sc: any, tripId: string, opts: { now?: Date; viewerId?: string | null } = {}): Promise<ImpactStateResult> {
  const now = opts.now ?? new Date();
  const gate = await tripOperationalProjectionsGate(sc);
  if (!gate.enabled) return refusalForGate(gate) as ImpactStateResult;
  const { data: trip, error: tErr } = await sc.from("trips").select("id, version, owner_id, timezone").eq("id", tripId).maybeSingle();
  if (tErr) return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", message: "The trip could not be read" };
  if (!trip) return { ok: false, reason: "TRIP_NOT_FOUND", message: "Trip not found" };
  const unread: string[] = [];
  const read = async (table: string, q: any): Promise<any[]> => {
    const { data, error } = await q;
    if (error) { unread.push(table); return []; }
    return (data ?? []) as any[];
  };
  const members = await read("trip_members", sc.from("trip_members").select("user_id, status, permissions").eq("trip_id", tripId));
  const ownerId = String(trip.owner_id ?? "");
  const accepted = members.filter(m => (m.status == null || m.status === "accepted") && m.permissions?.access !== "retained_record_only");
  const implicitOwner = ownerId && !members.some(m => m.user_id === ownerId) ? [ownerId] : [];
  const crewIds = [...new Set([...implicitOwner, ...accepted.map(m => String(m.user_id))])];
  const storedPlans = await withPlanTimes(sc, tripId, await read("trip_plan_items", sc.from("trip_plan_items").select("id, title, category, source_type, source_id, status, starts_at, ends_at, day_date, plan_scope, subgroup_id, lat, lng, location_is_private, place_id, location_name, creator_id, privacy_scope").eq("trip_id", tripId).is("removed_at", null))); const layovers = layoversAmong(storedPlans, opts.viewerId ?? ""); /* asked before the source is withheld */ const shownPlans = withholdDecidedPlanItems(storedPlans, opts.viewerId ? await planItemAccessFor(sc, tripId, opts.viewerId) : ownerOnlyAccess("")); if (!shownPlans) unread.push("trip_plan_items"); const planRows = shownPlans ?? []; // census-trips §81
  const attendance = await read("trip_plan_participants", sc.from("trip_plan_participants").select("plan_id, user_id, attendance_state").in("plan_id", planRows.map((p) => String(p.id))));
  const going = new Map<string, string[]>();
  for (const a of attendance) {
    if (!going.has(String(a.plan_id))) going.set(String(a.plan_id), []);
    if (crewIds.includes(String(a.user_id)) && ["going", "GOING", "maybe", "MAYBE", "interested", "INTERESTED"].includes(String(a.attendance_state))) {
      const l = going.get(String(a.plan_id)) ?? []; l.push(String(a.user_id)); going.set(String(a.plan_id), l);
    }
  }
  const groups = [...new Set(planRows.filter(p => p.plan_scope?.toLowerCase() === "subgroup" && p.subgroup_id).map(p => p.subgroup_id))];
  const activeGroups = groups.length ? await read("trip_subgroups", sc.from("trip_subgroups").select("id").eq("trip_id",tripId).eq("state","active").in("id",groups)) : [];
  const groupMembers = activeGroups.length ? await read("trip_subgroup_members", sc.from("trip_subgroup_members").select("subgroup_id,user_id")
    .in("subgroup_id",activeGroups.map(g=>g.id)).is("left_at",null)) : [];
  function planTravelers(p: typeof planRows[number]): string[] {
    const scope = (scopeTold(p, layovers) ?? "all_crew").toLowerCase();
    const named = going.get(String(p.id));
    if (scope === "subgroup") {
      const members = groupMembers.filter(m => m.subgroup_id === p.subgroup_id && crewIds.includes(m.user_id)).map(m => String(m.user_id));
      return named ? named.filter(id => members.includes(id)) : members;
    }
    if (scope === "solo") return p.creator_id && crewIds.includes(p.creator_id) && (!named || named.includes(p.creator_id)) ? [p.creator_id] : [];
    return named ?? (scope === "all_crew" ? crewIds : []);
  }
  const plans: StatePlan[] = planRows.map((p) => ({
    id: String(p.id), title: p.title ?? null, status: p.status ?? null, ...knownMoments(p.plan_time), dayDate: p.plan_time.day ?? p.day_date ?? null,
    overlapThrough: p.plan_time.day ? daysInTheWay(p, p.plan_time.day).at(-1) : undefined,
    firstDayOnly: onlyOnFirstDay(p),
    participantIds: planTravelers(p),
    crewVisible: planScopeAdmitsCrew(p) && p.location_is_private === false,
    planScope: scopeTold(p, layovers), confirmed: p.status === "confirmed" || p.status === "in_progress", ...(layovers.has(String(p.id)) ? { layover: layovers.get(String(p.id)), takesTimeOf: crewIds.filter((id) => id === p.creator_id) } : {}),
  }));
  const bookings = await openBookings(sc, opts.viewerId ?? "", await read("trip_reservations", sc.from("trip_reservations").select("id, title, type, status, starts_at, ends_at, extraction, created_from, cancellation_deadline_at, user_id").eq("trip_id", tripId))); if (bookings.notShown === "unchecked") unread.push("trip_reservations"); const reservationRows = await withBookingTimes(sc, tripId, bookings.open);
  const reservations: StateReservation[] = reservationRows.map((r) => ({
    id: String(r.id), title: r.title ?? null, type: r.type ?? null, status: r.status ?? null, ...knownMoments(r.plan_time),
    cancellationDeadlineAt: r.cancellation_deadline_at ?? null,
    // trip_reservations carries no price: the cost is unknown, not zero (§15.3)
    costMinor: null, currency: null, planId: null, participantIds: r.user_id ? [String(r.user_id)] : crewIds,
  }));
  const transportRows = await read("trip_transport_segments", sc.from("trip_transport_segments").select("id, mode, state, planned_departure_at, planned_arrival_at, party_size, cost_minor, currency").eq("trip_id", tripId));
  const transport: StateTransport[] = transportRows.map((t) => ({
    id: String(t.id), mode: String(t.mode ?? ""), state: String(t.state ?? ""), plannedDepartureAt: t.planned_departure_at ?? null, plannedArrivalAt: t.planned_arrival_at ?? null,
    servesId: null, partySize: typeof t.party_size === "number" ? t.party_size : null, costMinor: typeof t.cost_minor === "number" ? t.cost_minor : null, currency: t.currency ?? null,
  }));
  const commitmentRows = await read("trip_commitments", sc.from("trip_commitments").select("id, type, starts_at, required_arrival_at, flexibility").eq("trip_id", tripId));
  const commitments: StateCommitment[] = commitmentRows.map((c) => ({ id: String(c.id), type: String(c.type ?? ""), startsAt: c.starts_at ?? null, requiredArrivalAt: c.required_arrival_at ?? null, flexibility: c.flexibility ?? null, participantIds: crewIds }));
  const sessions = await read("safe_return_sessions", sc.from("safe_return_sessions").select("id, user_id, trip_id, status, escalation_level, timer_start_at, timer_end_at, notify_trip_crew_enabled, closed_at, updated_at").eq("trip_id", tripId).in("status", ["active", "missed"]));
  const letOthersSee = await whoLetsOthersSee(sc, crewIds); if (!letOthersSee) unread.push("location_preferences"); const { safeReturnActiveFor, safeReturnKnownOnlyTo } = safeReturnFor(tripId, opts.viewerId ?? "", crewIds, sessions as SafetySessionRow[], await read("trip_crew_location_preferences", sc.from("trip_crew_location_preferences").select("user_id, share_safe_return_status").eq("trip_id", tripId)), letOthersSee ?? new Set(), new Set(members.filter(isOnlyTheRecord).map((m) => String(m.user_id))), now);
  return {
    ok: true, unread, sourceTripVersion: typeof (trip as any).version === "number" ? (trip as any).version : null,
    state: { plans, reservations, reservationsIncomplete: bookings.notShown !== null || unread.includes("trip_reservations"), transport, commitments, safeReturnActiveFor, safeReturnKnownOnlyTo, crewIds, timezone: typeof trip.timezone === "string" ? trip.timezone : null },
  };
}

/**
 * Whose Safe Return on this trip the viewer may know of, by the rule of the
 * trip's safety page (projectTripSafety). Unreadable preferences or settings count as not
 * shared, and nothing says that a session was left out: with few participants
 * that would name the person.
 */
function safeReturnFor(tripId: string, viewerId: string, crewIds: readonly string[], sessions: readonly SafetySessionRow[], prefs: readonly any[], letOthersSee: ReadonlySet<string>, recordOnly: ReadonlySet<string>, now: Date) {
  const sharePrefs = new Map<string, boolean>(prefs.map((p) => [String(p.user_id), p.share_safe_return_status === true]));
  const knownTo = (reader: string) => [...new Set(projectTripSafety({ tripId, viewerId: reader, crewIds: new Set(crewIds), sessions, sharePrefs, letOthersSee, recordOnly, now: now.getTime() }, liveEnvelope(null))
    .members.filter((m) => m.state !== "ARRIVED").map((m) => m.userId))];
  const crew = knownTo("");
  const safeReturnActiveFor = knownTo(viewerId);
  return { safeReturnActiveFor, safeReturnKnownOnlyTo: safeReturnActiveFor.filter((id) => !crew.includes(id)) };
}
import { liveEnvelope } from "../contracts/TripProjectionEnvelope.js";

/** The state as every crew member may know it, for an answer that can end up in front of the crew. That a waiting booking is left out is said; a dismissed one counts for nobody. */
export function crewView(state: ImpactState): ImpactState {
  const onlyReader = state.safeReturnKnownOnlyTo ?? [];
  const reservations = state.reservations.filter((r) => !isUnsettledBooking(r));
  return { ...state, reservations, reservationsIncomplete: state.reservationsIncomplete || state.reservations.some((r) => r.status === "pending_confirm"), safeReturnActiveFor: state.safeReturnActiveFor.filter((id) => !onlyReader.includes(id)), safeReturnKnownOnlyTo: [] };
}

/**
 * For whom a plan is, as the reader is told. A layover is one person's, also in a row written before rows said so. But no
 * other row says "solo", so to somebody from whom the layover is withheld that would say what it is: they are told what
 * is said of every private plan, that it is the whole crew's.
 */
function scopeTold(p: Record<string, any>, layovers: ReadonlyMap<string, boolean>): string | null {
  if (!layovers.has(String(p.id))) return p.plan_scope ?? null;
  return p.location_withheld === true ? "all_crew" : "solo";
}
