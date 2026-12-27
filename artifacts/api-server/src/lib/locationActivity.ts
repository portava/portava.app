/**
 * Whose trip, event or meetup is running now: the one answer for the location mode "Live during activity", which shows
 * the approximate place only while one is, and the city outside of it.
 *
 * Running means that it began and is not over, by the rules its own pages use, and that the person takes part:
 *   - a trip with a first and a last day (tripStatusAtRead), of which they are the organizer or a member (takesPartInTrip);
 *   - an event they host, or said "going" to and have a seat in, begun and not over (eventIsOver);
 *   - a meetup of a trip that has its hour, and that they made or said "going" to, begun and not over on the trip's clock.
 * What somebody else runs does not count across a block with them, nor when it belongs to a circle or a trip that the
 * person is no longer in.
 *
 * Asked for a whole page of people at once: one read for each source, none for each person. It never fails: a source or
 * a check that cannot be read counts as no activity, so the person is shown by city, never closer.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { takesPartInTrip } from "../domain/trips/invariants/tripMembership.js";
import { tripStatusAtRead } from "../domain/trips/invariants/tripStatus.js";
import { EARLIEST_SHIFT_MS, endClocks, hourClocks, instantOn, LATEST_SHIFT_MS, storedMs, type TripZones } from "../domain/trips/services/PlanItemTime.js";
import { baseZonesOf, readZonesOfTrips } from "../server/trips/planItemTimes.js";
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
/** A meetup is made as `active`; `confirmed` is one whose hour was chosen among proposed ones. The others are draft and cancelled. */
const LIVE_MEETUP_STATES: readonly unknown[] = ["active", "confirmed"];
const PEOPLE_PER_READ = 100, DAY_MS = 86_400_000;
/** UTC+14 and UTC-12. A trip in an unknown zone runs only while it is one of its days on both. */
const FIRST_AND_LAST_CLOCK = ["Pacific/Kiritimati", "Etc/GMT+12"];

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
  const trip = "id, owner_id, status, start_date, end_date, timezone, destination_lat, destination_lng, destination_city";
  const [seats, own] = await Promise.all([
    rowsOf("trip members", db.from("trip_members").select(`user_id, role, status, permissions, trips!inner(${trip})`)
      .in("user_id", ids).filter("trips.start_date", "lte", first).filter("trips.end_date", "gte", last)),
    rowsOf("trips", db.from("trips").select(trip).in("owner_id", ids).lte("start_date", first).gte("end_date", last)),
  ]);
  const zones = await baseZonesOf(db, [...seats.map((s) => s.trips).filter(Boolean), ...own]);
  const running = (t: Row | null | undefined) => {
    if (!t?.start_date || !t.end_date) return false;
    const zone = zones.get(String(t.id));
    return (zone ? [zone] : FIRST_AND_LAST_CLOCK).every((timezone) => tripStatusAtRead({ ...t, timezone }, now) === "active");
  };
  return [
    ...seats.filter((s) => takesPartInTrip(s) && running(s.trips)).map((s) => ({ personId: s.user_id, ownerId: s.trips.owner_id })),
    ...own.filter(running).map((t) => ({ personId: t.owner_id, ownerId: t.owner_id })),
  ];
}

/** Begun, and the end ahead or, without one, begun not long ago. An event holds moments; for a meetup see momentsOf. */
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

/**
 * When a meetup begins and ends. Its columns hold the hour that somebody wrote, marked as UTC (PlanItemTime: `written`),
 * so that hour is read on the clock of its trip, or of the stage the trip is in. Null when that is no single moment.
 */
function momentsOf(meetup: Row, zones: TripZones | undefined): { starts_at: string; ends_at: string | null } | null {
  const [start, end] = [storedMs(meetup.starts_at), storedMs(meetup.ends_at)];
  if (!zones || start === null) return null;
  const from = instantOn(start, hourClocks(start, zones)), to = end === null ? null : instantOn(end, endClocks("written", start, end, zones));
  if (from === null || (end !== null && to === null)) return null;
  return { starts_at: new Date(from).toISOString(), ends_at: to === null ? null : new Date(to).toISOString() };
}

/** Only meetups of a trip: one without a trip names its place in free words, so nobody knows its zone and it never counts. */
async function meetupsOf(db: SupabaseClient, ids: string[], now: Date): Promise<Part[]> {
  // A written hour can be 14 hours ahead of its moment and 12 behind it. The reads ask that much wider, and the zone decides here.
  const until = new Date(now.getTime() + EARLIEST_SHIFT_MS).toISOString(), over = notOver(new Date(now.getTime() - LATEST_SHIFT_MS));
  const [invites, made] = await Promise.all([
    rowsOf("meetup invites", db.from("meetup_invites").select("user_id, status, meetups!inner(creator_id, trip_id, starts_at, ends_at, status)")
      .in("user_id", ids).eq("status", "going").not("meetups.trip_id", "is", null).filter("meetups.starts_at", "lte", until).or(over, { referencedTable: "meetups" })),
    rowsOf("meetups", db.from("meetups").select("creator_id, trip_id, starts_at, ends_at, status").in("creator_id", ids).not("trip_id", "is", null).lte("starts_at", until).or(over)),
  ]);
  const all = [...invites.map((i) => ({ personId: i.user_id as string, meetup: i.meetups as Row | null })), ...made.map((m) => ({ personId: m.creator_id as string, meetup: m as Row | null }))];
  const agreed = all.flatMap(({ personId, meetup }) => (meetup?.trip_id && LIVE_MEETUP_STATES.includes(meetup.status) ?[{ personId, meetup }] : []));
  const zones = agreed.length === 0 ? new Map<string, TripZones>() : await readZonesOfTrips(db, agreed.map((one) => String(one.meetup.trip_id)));
  // As for every reader of meetup_invites (meetupTripAccess): it is the trip's, also for its creator.
  return agreed.filter(({ meetup }) => going(momentsOf(meetup, zones.get(String(meetup.trip_id))), now))
    .map(({ personId, meetup }) => ({ personId, ownerId: meetup.creator_id, tripId: meetup.trip_id }));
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
