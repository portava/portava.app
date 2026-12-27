/**
 * Whose trip, event or meetup is running now: the one answer for the location mode "Live during activity", which shows
 * the approximate place only while one is, and the city outside of it.
 *
 * Running means that it began and is not over, by the rules its own pages use, and that the person takes part:
 *   - a trip with a first and a last day (tripStatusAtRead), of which they are the organizer or a member (takesPartInTrip);
 *   - an event they host, or said "going" to and have a seat in, begun and not over (eventIsOver);
 *   - a confirmed meetup they made or said "going" to, by the same clock.
 * What somebody else runs does not count across a block with them, nor when it belongs to a circle or a trip that the
 * person is no longer in.
 *
 * Asked for a whole page of people at once: one read for each source, none for each person. It never fails: a source or
 * a check that cannot be read counts as no activity, so the person is shown by city, never closer.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { takesPartInTrip } from "../domain/trips/invariants/tripMembership.js";
import { tripStatusAtRead } from "../domain/trips/invariants/tripStatus.js";
import { membersOfCircles } from "./circleMembers.js";
import { eventIsOver, HOURS_WITHOUT_AN_END } from "./eventListWindow.js";
import { isExcluded, readPairDirections } from "./exclusionSet.js";
import { logger as rootLogger } from "./logger.js";
import { readMeetupTripPeople } from "./meetupTripAccess.js";
import { coalescingClient } from "../services/telegraph/coalescedReads.js";

const logger = rootLogger.child({ service: "locationActivity" });
type Row = Record<string, any>;
/** Somebody takes part in something that runs now, as far as its own rows say. */
interface Part { personId: string; ownerId: string | null; circleId?: string | null; tripId?: string | null }

const LIVE_EVENT_STATES: readonly unknown[] = ["open", "full", "waitlist", "started"];
const PEOPLE_PER_READ = 100, DAY_MS = 86_400_000;

async function rowsOf(what: string, read: PromiseLike<{ data: unknown; error: unknown }>): Promise<Row[]> {
  try {
    const { data, error } = await read;
    if (!error && Array.isArray(data)) return data as Row[];
    logger.warn({ err: error, what }, "a source of running activities could not be read; it counts as none");
  } catch (err) {
    logger.warn({ err, what }, "a source of running activities could not be read; it counts as none");
  }
  return [];
}

async function tripsOf(db: SupabaseClient, ids: string[], now: Date): Promise<Part[]> {
  // The days are the trip's own. Its zone may be a day ahead of or behind UTC, so the reads ask a day wider than the rule.
  const first = new Date(now.getTime() + DAY_MS).toISOString().slice(0, 10), last = new Date(now.getTime() - DAY_MS).toISOString().slice(0, 10);
  const [seats, own] = await Promise.all([
    rowsOf("trip members", db.from("trip_members").select("user_id, role, status, permissions, trips!inner(owner_id, status, start_date, end_date, timezone)")
      .in("user_id", ids).filter("trips.start_date", "lte", first).filter("trips.end_date", "gte", last)),
    rowsOf("trips", db.from("trips").select("owner_id, status, start_date, end_date, timezone").in("owner_id", ids).lte("start_date", first).gte("end_date", last)),
  ]);
  const running = (trip: Row | null | undefined) => Boolean(trip?.start_date && trip.end_date) && tripStatusAtRead(trip!, now) === "active";
  return [
    ...seats.filter((s) => takesPartInTrip(s) && running(s.trips)).map((s) => ({ personId: s.user_id, ownerId: s.trips.owner_id })),
    ...own.filter(running).map((t) => ({ personId: t.owner_id, ownerId: t.owner_id })),
  ];
}

/** Events and meetups share the clock: begun, and the end ahead or, without one, begun not long ago. */
const going = (one: Row | null | undefined, now: Date) => Boolean(one?.starts_at) && Date.parse(one!.starts_at) <= now.getTime() && !eventIsOver(one!, now.getTime());
const notOver = (now: Date) => `ends_at.gt.${now.toISOString()},and(ends_at.is.null,starts_at.gt.${new Date(now.getTime() - HOURS_WITHOUT_AN_END * 3_600_000).toISOString()})`;

async function eventsOf(db: SupabaseClient, ids: string[], now: Date): Promise<Part[]> {
  const at = now.toISOString();
  const [answers, hosted] = await Promise.all([
    rowsOf("event answers", db.from("event_rsvps").select("event_id, user_id, status, events!inner(id, host_id, starts_at, ends_at, state, visibility, circle_id, trip_id)")
      .in("user_id", ids).eq("status", "going").filter("events.starts_at", "lte", at).or(notOver(now), { referencedTable: "events" })),
    rowsOf("hosted events", db.from("events").select("host_id, starts_at, ends_at, state").in("host_id", ids).lte("starts_at", at).or(notOver(now))),
  ]);
  const live = (event: Row | null | undefined) => going(event, now) && LIVE_EVENT_STATES.includes(event!.state);
  const said = answers.filter((a) => live(a.events));
  // "Going" is also what somebody on the waiting list may have said. The seat is the row in event_attendees.
  const seats = said.length === 0 ? [] : await rowsOf("event seats", db.from("event_attendees").select("event_id, user_id")
    .in("event_id", [...new Set(said.map((a) => a.event_id))]).in("user_id", [...new Set(said.map((a) => a.user_id))]));
  const seated = new Set(seats.map((s) => `${s.event_id} ${s.user_id}`));
  return [
    ...said.filter((a) => seated.has(`${a.event_id} ${a.user_id}`)).map(({ user_id, events: e }) => ({
      personId: user_id, ownerId: e.host_id,
      ...(e.visibility === "circle" ? { circleId: e.circle_id } : e.visibility === "trip" ? { tripId: e.trip_id } : {}),
    })),
    ...hosted.filter(live).map((e) => ({ personId: e.host_id, ownerId: e.host_id })),
  ];
}

async function meetupsOf(db: SupabaseClient, ids: string[], now: Date): Promise<Part[]> {
  const at = now.toISOString();
  const [invites, made] = await Promise.all([
    rowsOf("meetup invites", db.from("meetup_invites").select("user_id, status, meetups!inner(creator_id, trip_id, circle_owner_id, starts_at, ends_at, status)")
      .in("user_id", ids).eq("status", "going").filter("meetups.starts_at", "lte", at).or(notOver(now), { referencedTable: "meetups" })),
    rowsOf("meetups", db.from("meetups").select("creator_id, trip_id, circle_owner_id, starts_at, ends_at, status").in("creator_id", ids).lte("starts_at", at).or(notOver(now))),
  ]);
  const live = (meetup: Row | null | undefined) => going(meetup, now) && meetup!.status === "confirmed";
  // As for every reader of meetup_invites (meetupTripAccess): one with a trip is the trip's, also for its creator.
  const part = (personId: string, m: Row): Part => ({
    personId, ownerId: m.creator_id,
    ...(m.trip_id ? { tripId: m.trip_id } : m.circle_owner_id && personId !== m.creator_id ? { circleId: m.circle_owner_id } : {}),
  });
  return [...invites.filter((i) => live(i.meetups)).map((i) => part(i.user_id, i.meetups)), ...made.filter(live).map((m) => part(m.creator_id, m))];
}

/** Pairs whose blocks go into one read: coalescedReads folds no more than 900 combinations, 30 people by 30. */
const PAIRS_PER_READ = 15;

/** Of these parts, those with no block between the person and whoever runs it, in either direction. Unread blocks: only what is their own. */
async function withoutBlocks(db: SupabaseClient, parts: Part[]): Promise<Part[]> {
  const clear = new Set<string>(), keyOf = (p: Part) => `${p.personId} ${p.ownerId}`, own = (p: Part) => p.ownerId === null || p.ownerId === p.personId;
  const pairs = [...new Map(parts.filter((p) => !own(p)).map((p) => [keyOf(p), p])).values()], reader = coalescingClient(db);
  for (let i = 0; i < pairs.length; i += PAIRS_PER_READ) {
    await Promise.all(pairs.slice(i, i + PAIRS_PER_READ).map(async (p) => {
      if (!isExcluded(await readPairDirections(reader, p.personId, p.ownerId!), p.ownerId)) clear.add(keyOf(p));
    }));
  }
  return parts.filter((p) => own(p) || clear.has(keyOf(p)));
}

/** Of these people, those with a trip, an event or a meetup running now. */
export async function peopleInActivity(db: SupabaseClient, userIds: readonly string[], now = new Date()): Promise<Set<string>> {
  const ids = [...new Set(userIds)], all: Part[] = [];
  try {
    for (let i = 0; i < ids.length; i += PEOPLE_PER_READ) {
      const some = ids.slice(i, i + PEOPLE_PER_READ);
      all.push(...(await Promise.all([tripsOf(db, some, now), eventsOf(db, some, now), meetupsOf(db, some, now)])).flat());
    }
    const found = await withoutBlocks(db, all);
    const inTrips = found.filter((p) => p.tripId !== undefined), inCircles = found.flatMap((p) => (p.circleId ? [{ ownerId: p.circleId, personId: p.personId }] : []));
    const [trips, circles] = await Promise.all([
      readMeetupTripPeople(db, inTrips.map((p) => p.tripId), inTrips.map((p) => p.personId)),
      membersOfCircles(db, inCircles),
    ]);
    const counts = (p: Part) =>
      (p.tripId === undefined || (p.tripId !== null && trips.mayBeInvited(p.tripId, p.personId)))
      && (p.circleId === undefined || (p.circleId !== null && circles.ok && circles.has(p.circleId, p.personId)));
    return new Set(found.filter(counts).map((p) => p.personId));
  } catch (err) {
    logger.warn({ err, asked: ids.length }, "whether an activity is running could not be read; it counts as none");
    return new Set();
  }
}

/** The same for settings that were read: asks only about whoever chose "Live during activity", so a page without them costs nothing. */
export async function activityOf(db: SupabaseClient, prefs: Iterable<{ user_id?: string | null; location_mode?: string | null } | null | undefined>): Promise<Set<string>> {
  const live = [...prefs].flatMap((p) => (p?.user_id && p.location_mode === "live_during_activity" ? [p.user_id] : []));
  return live.length === 0 ? new Set() : peopleInActivity(db, live);
}
