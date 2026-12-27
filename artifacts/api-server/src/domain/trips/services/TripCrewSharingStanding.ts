/**
 * Who may still share in a trip's crew, and the one way to end what runs when they may not.
 *
 * A share and the crew area belong to a trip that nobody has ended, to a person who is on it, and to an account in good
 * standing. Whatever ends one of the three ends the shares too (endLiveShares), and the readers ask again, because an
 * ending can fail. Every read binds its error: what cannot be read allows nothing.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchBlockedSet } from "../../../lib/blocks.js";
import { logger as rootLogger } from "../../../lib/logger.js"; import { retainedAccessOf } from "../../../lib/tripRetainedRecordGuard.js"; import { todayInTimezone } from "../invariants/tripStatus.js";
import { presenceFusion } from "../../../presence/fusion/store.js"; import { ENDED_SHARE, tellSharersOfEnd } from "./TripCrewShareEndedNotice.js";
import { withAccountStanding } from "../../../services/airport/LayoverPrivacyGuard.js"; import { whoLetsOthersSee } from "../../../services/location/locationSharingAllowed.js";

const logger = rootLogger.child({ service: "TripCrewSharingStanding" });

/** The rows that may show somebody now, or may still be switched on: see startLiveShare. */
export const RUNNING_OR_STARTING = "status.eq.active,stopped_at.is.null";

/**
 * Stored as cancelled, archived or completed, or gone. The last DAY of the trip says nothing here: somebody walks home
 * after midnight or flies home a day late, and a share runs to the end that they were told.
 */
export function crewSharingIsOver(trip: { status?: string | null } | null): boolean {
  return !trip || ["cancelled", "archived", "completed"].includes(trip.status ?? "");
}

const DAY_MS = 86_400_000;
/**
 * The area that a member lets the crew see without a share, and an arrival, are for the days of the trip: true once two
 * full days have passed after its last day, in the trip's zone, or in UTC when none is stored. Without an end date it never
 * is. It says nothing about a live share or a shared Safe Return (crewSharingIsOver).
 */
export function passiveAreaIsOver(trip: { end_date?: string | null; timezone?: string | null } | null, nowMs: number): boolean {
  if (!trip?.end_date) return false;
  const lastDay = Date.parse(`${trip.end_date.slice(0, 10)}T00:00:00Z`);
  // A date that cannot be read shows nothing. The days are compared as days of the calendar, so that no change of the clock counts.
  return !Number.isFinite(lastDay) || todayInTimezone(trip.timezone, new Date(nowMs)) > new Date(lastDay + 2 * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The other end of those days: true from the day before the first day of the trip on, in the trip's zone, or in UTC when
 * none is stored. That one day is for a zone that is missing and for whoever travels ahead. Without a first day, or with
 * one that cannot be read, nobody knows which days they are, so it never is.
 */
export function tripDaysHaveBegun(trip: { start_date?: string | null; timezone?: string | null } | null, nowMs: number): boolean {
  const firstDay = Date.parse(`${trip?.start_date?.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(firstDay) && todayInTimezone(trip?.timezone, new Date(nowMs)) >= new Date(firstDay - DAY_MS).toISOString().slice(0, 10);
}

const ACCEPTED_ROLES = ["owner", "co_host", "member"];
/** On the trip now, and not only invited: the rule of getMemberRole in routes/tripCrewLocation.ts. */
export const isAcceptedSeat = (row: any): boolean => ACCEPTED_ROLES.includes(row?.role) && (row.status ?? "accepted") === "accepted" && !isOnlyTheRecord(row);

/** Whether this person is an accepted member of the trip; null when that could not be read. */
export async function isOnTrip(db: SupabaseClient, tripId: string, userId: string): Promise<boolean | null> {
  const [trip, seat] = await Promise.all([
    db.from("trips").select("owner_id").eq("id", tripId).maybeSingle(),
    db.from("trip_members").select("role, status, permissions").eq("trip_id", tripId).eq("user_id", userId).maybeSingle(),
  ]);
  if (trip.error || seat.error) return null;
  return ((trip.data as any)?.owner_id === userId && !isOnlyTheRecord(seat.data)) || isAcceptedSeat(seat.data);
}

export type SharingRefusal = { code: "conflict" | "not_member" | "forbidden" | "degraded_unavailable"; error: string; /** For an app that knows this case. */ reason?: "sharing_paused" | "not_started" };

/** Those of `recipients` whom this person may share with in this crew now, or why they may not share at all. */
export async function whoMayReceive(db: SupabaseClient, tripId: string, userId: string, recipients: string[]): Promise<string[] | SharingRefusal> {
  const [trip, seats, standing, shown] = await Promise.all([
    db.from("trips").select("owner_id, status").eq("id", tripId).maybeSingle(),
    db.from("trip_members").select("user_id, role, status, permissions").eq("trip_id", tripId).in("user_id", [userId, ...recipients]),
    withAccountStanding(db, [userId], []), whoLetsOthersSee(db, [userId]),
  ]);
  if (trip.error || seats.error || standing.kind === "degraded" || shown === null) {
    logger.warn({ err: trip.error ?? seats.error, tripId }, "live share: whether this person may share could not be read");
    return { code: "degraded_unavailable", error: "We could not check whether you can share here, so nothing was started. Please try again." };
  }
  if (crewSharingIsOver(trip.data as any)) return { code: "conflict", error: "This trip is over, so your location was not shared." };
  const seated = seatedOn(trip.data, seats.data);
  if (!seated.has(userId)) return { code: "not_member", error: "You are no longer on this trip, so your location was not shared." };
  if (!standing.value.allowed.includes(userId)) return { code: "forbidden", error: "Your account cannot share a location now." }; if (!shown.has(userId)) return { code: "conflict", error: "Your location sharing is paused in Settings, so nothing can be shared.", reason: "sharing_paused" }; // as routes/layoverCrewLocation.ts says it
  const left = recipients.filter((id) => seated.has(id));
  return left.length > 0 ? left : { code: "conflict", error: "Nobody you chose is on this trip any more, so your location was not shared." };
}

/** The owner and everybody with an accepted seat, without those whose own row is only a record. `seats` holds the rows of whoever is asked about. */
const seatedOn = (trip: any, seats: any): Set<string> => withoutRecords(new Set([trip.owner_id, ...((seats as any[]) ?? []).filter(isAcceptedSeat).map((row) => row.user_id)]), seats);

/** Of `sharers`, those who may share on this trip now; null when that could not be read. A pause in Settings does not count here: it hides a share and does not end it (endStrandedShares). */
export async function inStanding(db: SupabaseClient, tripId: string, sharers: string[], alsoAfterTheTrip = false): Promise<Set<string> | null> {
  const [trip, seats, standing] = await Promise.all([
    db.from("trips").select("owner_id, status").eq("id", tripId).maybeSingle(),
    db.from("trip_members").select("user_id, role, status, permissions").eq("trip_id", tripId).in("user_id", sharers),
    withAccountStanding(db, sharers, []),
  ]);
  if (trip.error || seats.error || standing.kind === "degraded") {
    logger.warn({ err: trip.error ?? seats.error, tripId }, "live shares: who may still share could not be read");
    return null;
  }
  if (!trip.data || (!alsoAfterTheTrip && crewSharingIsOver(trip.data as any))) return new Set();
  const seated = seatedOn(trip.data, seats.data);
  return new Set(standing.value.allowed.filter((id) => seated.has(id)));
}

/** Of `sharers`, those whose share this viewer may know of: in standing, not hidden by a pause in Settings, and without a block either way; null when that could not be read. A state that somebody reported (GET /trips/:id/presence) is still read `alsoAfterTheTrip`. */
export async function sharersInView(db: SupabaseClient, tripId: string, viewerId: string, sharers: string[], alsoAfterTheTrip = false): Promise<Set<string> | null> {
  if (sharers.length === 0) return new Set();
  const [standing, blocked, shown] = await Promise.all([inStanding(db, tripId, sharers, alsoAfterTheTrip), fetchBlockedSet(db, viewerId), whoLetsOthersSee(db, sharers)]);
  return standing === null || blocked === null || shown === null ? null : new Set([...standing].filter((id) => shown.has(id) && !blocked.has(id)));
}

/**
 * End every crew share of one account or of one trip, with the starts that are on their way.
 * It never throws and never undoes what ended them: a failure is logged, the readers withhold the share anyway, and the
 * sweep (endStrandedShares) tries again. When a trip ends, or somebody is taken off it (`tripId` and `userId`), whoever was
 * sharing is told; the end of an account needs no notice. The answer to a write does not say what a row was before. So the
 * starts are closed first and on their own: they answer for themselves, and only a share that ran is spoken of.
 */
export async function endLiveShares(db: SupabaseClient, of: { userId: string; tripId?: string } | { tripId: string }, reason: string): Promise<boolean> {
  try {
    const { userId, tripId } = of as { userId?: string; tripId?: string }, ended = { status: "stopped", stopped_at: new Date().toISOString() };
    if (userId && tripId) presenceFusion.revokeSubjectInScope(userId, { kind: "trip_crew", id: tripId });
    else if (userId) presenceFusion.revokeSubject(userId, "trip_crew"); else presenceFusion.revokeScope({ kind: "trip_crew", id: tripId! });
    const theirs = () => { const rows = db.from("trip_crew_location_sessions").update(ended); return userId && tripId ? rows.eq("trip_id", tripId).eq("user_id", userId) : userId ? rows.eq("user_id", userId) : rows.eq("trip_id", tripId!); };
    const starts = await theirs().eq("status", "stopped").is("stopped_at", null).select(ENDED_SHARE), ran = await theirs().eq("status", "active").select(ENDED_SHARE);
    const error = starts.error ?? ran.error, running = (ran.data as any[]) ?? [];
    if (error) logger.error({ err: error, ...of, reason }, "live shares could not be ended");
    await noteEnded(db, [...((starts.data as any[]) ?? []), ...running], reason); if (tripId) await tellSharersOfEnd(db, running, userId ? "not_in_standing" : "trip_over");
    return !error;
  } catch (err) {
    logger.error({ err, ...of, reason }, "ending live shares threw");
    return false;
  }
}

/** For the routes that edit a trip: `status` is what the edit stored, if it stored one. */
export async function endSharesIfOver(db: SupabaseClient, tripId: string, status: unknown): Promise<void> {
  if (status === "completed" || status === "cancelled" || status === "archived") await endLiveShares(db, { tripId }, `trip_${status}`);
}

/**
 * The second try for every ending that failed: ends the active shares of people who may not share there any more, and
 * those that name nobody. Whoever has no place on the trip any more is taken off the others (takeOffTheGone).
 * What cannot be read is left for the next sweep. Returns how many it ended; it never throws.
 */
export async function endStrandedShares(db: SupabaseClient, nowMs: number = Date.now()): Promise<number> {
  let ended = 0;
  try {
    const { data, error } = await db.from("trip_crew_location_sessions").select("id, trip_id, user_id, allowed_member_ids").eq("status", "active");
    if (error) { logger.error({ err: error }, "stranded live shares could not be looked for"); return 0; }
    const byTrip = new Map<string, any[]>();
    for (const row of (data as any[]) ?? []) byTrip.set(row.trip_id, [...(byTrip.get(row.trip_id) ?? []), row]);
    for (const [tripId, rows] of byTrip) {
      const may = await inStanding(db, tripId, [...new Set(rows.map((row) => row.user_id))]);
      if (may) ended += await takeOffTheGone(db, tripId, rows.filter((row) => may.has(row.user_id)));
      const stranded = may === null ? [] : rows.filter((row) => !may.has(row.user_id) || row.allowed_member_ids?.length === 0);
      if (stranded.length === 0) continue;
      const stop = await db.from("trip_crew_location_sessions").update({ status: "stopped", stopped_at: new Date(nowMs).toISOString() })
        .in("id", stranded.map((row) => row.id)).eq("status", "active").select(ENDED_SHARE);
      if (stop.error) { logger.error({ err: stop.error, tripId }, "stranded live shares could not be ended"); continue; }
      for (const row of stranded) presenceFusion.revokeSubjectInScope(row.user_id, { kind: "trip_crew", id: tripId });
      const stopped = (stop.data as any[]) ?? [], alone = (row: any) => may!.has(row.user_id); // still on the trip, so it named nobody
      await noteEnded(db, stopped.filter((row) => !alone(row)), "not_in_standing"); await noteEnded(db, stopped.filter(alone), "nobody_left");
      await tellSharersOfEnd(db, stopped.filter((row) => !alone(row)), "not_in_standing", nowMs); await tellSharersOfEnd(db, stopped.filter(alone), "nobody_left", nowMs);
      ended += stop.data?.length ?? 0;
    }
  } catch (err) {
    logger.error({ err }, "ending stranded live shares threw");
  }
  return ended;
}

async function noteEnded(db: SupabaseClient, rows: any[], reason: string): Promise<void> {
  if (rows.length === 0) return;
  const { error } = await db.from("trip_crew_location_events").insert(rows.map((row) => (
    { trip_id: row.trip_id, user_id: row.user_id, event_type: "live_share_stopped", metadata: { sessionId: row.id, reason } })));
  if (error) logger.warn({ err: error, reason }, "live share events could not be written (non-fatal)");
}

/**
 * A removal and a departure take the person off the shares that name them, and that can fail. While they are off the trip
 * nobody shows them anything, but with a new seat the old name would count again, and the sharer did not choose that. So
 * the sweep takes off whoever has no accepted seat. Returns how many shares ended because nobody was left on them.
 */
async function takeOffTheGone(db: SupabaseClient, tripId: string, rows: any[]): Promise<number> {
  const named: string[] = [...new Set(rows.flatMap((row) => row.allowed_member_ids ?? []))];
  if (named.length === 0) return 0;
  const [trip, seats] = await Promise.all([
    db.from("trips").select("owner_id").eq("id", tripId).maybeSingle(),
    db.from("trip_members").select("user_id, role, status, permissions").eq("trip_id", tripId).in("user_id", named),
  ]);
  if (trip.error || seats.error || !trip.data || !Array.isArray(seats.data)) {
    logger.warn({ err: trip.error ?? seats.error, tripId }, "live shares: whether everybody they name is still on the trip could not be read");
    return 0;
  }
  const seated = seatedOn(trip.data, seats.data), gone = named.filter((id) => !seated.has(id));
  if (gone.length === 0) return 0;
  const { revokeAccessForMember } = await import("./TripCrewLiveShareService.js"); // it loads this file
  let ended = 0;
  for (const id of gone) {
    await revokeAccessForMember(db, tripId, id).then((done) => { ended += done.endedSessionIds.length; },
      (err: unknown) => logger.error({ err, tripId, userId: id }, "somebody who is no longer on the trip could not be taken off a live share"));
  }
  return ended;
}

/**
 * Only the record of an ended trip, given back after an appeal. That is no place in what is live: not for the organizer
 * either, and not when the trip is opened again. The row must carry `permissions`.
 */
export function isOnlyTheRecord(row: any): boolean {
  return retainedAccessOf(row ?? null) === "retained_record_only";
}

function withoutRecords(people: Set<string>, seats: any): Set<string> {
  for (const row of (seats as any[]) ?? []) if (isOnlyTheRecord(row)) people.delete(row.user_id);
  return people;
}

/** Everybody who has only the record of this trip. Null when that could not be read: then nobody may be told of anybody. */
export async function readRecordHolders(db: SupabaseClient, tripId: string): Promise<Set<string> | null> {
  const { data, error } = await db.from("trip_members").select("user_id, permissions").eq("trip_id", tripId);
  if (error || !Array.isArray(data)) { logger.warn({ err: error, tripId }, "who has only the record of a trip could not be read"); return null; }
  return new Set((data as any[]).filter(isOnlyTheRecord).map((row) => String(row.user_id)));
}
