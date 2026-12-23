/**
 * Who may still use a meetup that belongs to a trip.
 *
 * An invite, or having created the meetup, admits a person only while they are
 * on that trip: its organizer (trips.owner_id) or an accepted trip_members row.
 * Leaving, being removed and declining all end it. A meetup without a trip keeps
 * its own rules. Every reader of meetup_invites asks here, so nobody is counted
 * or notified by one reader and refused by another.
 *
 * A read that fails is `readable: false`. Nobody is admitted on it, and the
 * caller says "try again", never "not found" and never "nobody".
 */
import { isAcceptedMembership } from "./http.js";

type Reader = { from: (table: string) => any };

export interface MeetupTripPeople {
  readable: boolean;
  /** True for a meetup without a trip, and for a person who is on the trip now. */
  admits(tripId: string | null | undefined, userId: string | null | undefined): boolean;
  /** The creator while they are on the trip; once they are not, the trip's organizer. */
  manages(meetup: { creator_id?: string | null; trip_id?: string | null }, userId: string): boolean;
}

/** Trips per roster read, so an ordinary list costs two reads. */
const TRIPS_PER_READ = 25;
/** Above this many people the whole roster is read: the ids would make the address too long. */
const PEOPLE_FILTER_MAX = 50;

interface Found { organizer: Map<string, string>; on: Set<string> }
const seat = (tripId: string, userId: string) => `${tripId}|${userId}`;

/** One person on one trip: the plain shapes services/telegraph/coalescedReads.ts folds into one query for a page of cards. */
async function readOne(sc: Reader, tripId: string, userId: string, found: Found): Promise<boolean> {
  const [trip, member] = await Promise.all([
    sc.from("trips").select("owner_id").eq("id", tripId).maybeSingle(),
    sc.from("trip_members").select("role, status").eq("trip_id", tripId).eq("user_id", userId).maybeSingle(),
  ]);
  if (trip.error || member.error) return false;
  if (trip.data?.owner_id) found.organizer.set(tripId, trip.data.owner_id);
  if (member.data && isAcceptedMembership(member.data)) found.on.add(seat(tripId, userId));
  return true;
}

async function readMany(sc: Reader, tripIds: string[], people: readonly string[] | null, found: Found): Promise<boolean> {
  let roster = sc.from("trip_members").select("trip_id, user_id, role, status", { count: "exact" }).in("trip_id", tripIds);
  if (people && people.length <= PEOPLE_FILTER_MAX) roster = roster.in("user_id", people);
  const [trips, members] = await Promise.all([sc.from("trips").select("id, owner_id").in("id", tripIds), roster]);
  if (trips.error || members.error || !Array.isArray(trips.data) || !Array.isArray(members.data)) return false;
  // A roster the server cut short would read as people who left.
  if (typeof members.count === "number" && members.count > members.data.length) {
    if (tripIds.length === 1) return false;
    const half = Math.ceil(tripIds.length / 2);
    const halves = await Promise.all([readMany(sc, tripIds.slice(0, half), people, found), readMany(sc, tripIds.slice(half), people, found)]);
    return halves.every(Boolean);
  }
  for (const t of trips.data) if (t.owner_id) found.organizer.set(t.id, t.owner_id);
  for (const m of members.data) if (isAcceptedMembership(m)) found.on.add(seat(m.trip_id, m.user_id));
  return true;
}

/**
 * Read who is on the trips these meetups belong to. Meetups without a trip cost
 * nothing. `people` limits the read to the persons who will be asked about; to
 * ask `manages`, it must name the creator too.
 */
export async function readMeetupTripPeople(
  sc: Reader | null | undefined,
  tripIds: ReadonlyArray<string | null | undefined>,
  people?: ReadonlyArray<string | null | undefined>,
): Promise<MeetupTripPeople> {
  const trips = [...new Set(tripIds.filter((id): id is string => Boolean(id)))];
  const asked = people ? [...new Set(people.filter((id): id is string => Boolean(id)))] : null;
  const found: Found = { organizer: new Map(), on: new Set() };
  let readable = true;
  if (trips.length > 0) {
    try {
      if (!sc) readable = false;
      else if (trips.length === 1 && asked?.length === 1) readable = await readOne(sc, trips[0]!, asked[0]!, found);
      else {
        const parts: string[][] = [];
        for (let i = 0; i < trips.length; i += TRIPS_PER_READ) parts.push(trips.slice(i, i + TRIPS_PER_READ));
        readable = (await Promise.all(parts.map((part) => readMany(sc, part, asked, found)))).every(Boolean);
      }
    } catch {
      readable = false;
    }
  }
  const admits: MeetupTripPeople["admits"] = (tripId, userId) =>
    !tripId || (readable && Boolean(userId) && (found.organizer.get(tripId) === userId || found.on.has(seat(tripId, userId!))));
  return {
    readable,
    admits,
    manages: (meetup, userId) =>
      !meetup.trip_id || admits(meetup.trip_id, meetup.creator_id)
        ? meetup.creator_id === userId
        : readable && found.organizer.get(meetup.trip_id) === userId,
  };
}

/** Of one person's invites, those whose meetup still admits them. Null when that could not be read. */
export async function invitesStillAdmitting<T extends { meetup_id: string }>(
  sc: Reader,
  invites: readonly T[],
  userId: string,
): Promise<T[] | null> {
  if (invites.length === 0) return [];
  const { data, error } = await sc.from("meetups").select("id, trip_id").in("id", invites.map((i) => i.meetup_id));
  if (error || !Array.isArray(data)) return null;
  const tripOf = new Map<string, string | null>(data.map((m: { id: string; trip_id?: string | null }) => [m.id, m.trip_id ?? null]));
  const people = await readMeetupTripPeople(sc, [...tripOf.values()], [userId]);
  if (!people.readable) return null;
  return invites.filter((i) => tripOf.has(i.meetup_id) && people.admits(tripOf.get(i.meetup_id), userId));
}
