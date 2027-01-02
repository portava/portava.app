/**
 * Who may still use a meetup that belongs to a trip.
 *
 * An invite, or having created the meetup, admits a person only while they are
 * on that trip: its organizer (trips.owner_id) or an accepted trip_members row.
 * Leaving, being removed and declining all end it. A meetup without a trip keeps
 * its own rules; one made in a circle is for whoever is in that circle now
 * (circleMeetupsClosedTo). Every reader of meetup_invites asks here, so
 * nobody is counted or notified by one reader and refused by another.
 *
 * A read that fails is `readable: false`. Nobody is admitted on it, and the
 * caller says "try again", never "not found" and never "nobody".
 */
import { isAcceptedMembership } from "./http.js"; import { retainedAccessOf } from "./tripRetainedRecordGuard.js";
import { membersOfCircles, withoutBlockedMembers } from "./circleMembers.js";
import { isExcluded, readPairDirections } from "./exclusionSet.js"; import { readEveryRow } from "./moderationCounts.js";

type Reader = { from: (table: string) => any };

export interface MeetupTripPeople {
  readable: boolean;
  /** True for a meetup without a trip, and for a person who is on the trip now. */
  admits(tripId: string | null | undefined, userId: string | null | undefined): boolean;
  organizes(tripId: string, userId: string): boolean;
  /** Who may be invited to a meetup of this trip: everybody on it, except someone who only keeps its record. */
  mayBeInvited(tripId: string, userId: string): boolean;
  /** Whether this person was read. */
  covers(userId: string | null | undefined): boolean;
  /** The creator while they take part in the trip; once they left it, or keep only its record, the trip's organizer. */
  manages(meetup: { creator_id?: string | null; trip_id?: string | null }, userId: string): boolean;
  /** Whoever manages it, and always its creator while on the trip: a creator who keeps only the record may still call their meetup off. */
  cancels(meetup: { creator_id?: string | null; trip_id?: string | null }, userId: string): boolean;
}

/** Trips per roster read, so an ordinary list costs two reads. */
const TRIPS_PER_READ = 25;
/** Above this many people the whole roster is read: the ids would make the address too long. */
const PEOPLE_FILTER_MAX = 50;

interface Found { organizer: Map<string, string>; on: Set<string>; recordOnly: Set<string> }
const seat = (tripId: string, userId: string) => `${tripId}|${userId}`;

/** One person on one trip: the plain shapes services/telegraph/coalescedReads.ts folds into one query for a page of cards. */
async function readOne(sc: Reader, tripId: string, userId: string, found: Found): Promise<boolean> {
  const [trip, member] = await Promise.all([
    sc.from("trips").select("owner_id").eq("id", tripId).maybeSingle(),
    sc.from("trip_members").select("role, status, permissions").eq("trip_id", tripId).eq("user_id", userId).maybeSingle(),
  ]);
  if (trip.error || member.error) return false;
  if (trip.data?.owner_id) found.organizer.set(tripId, trip.data.owner_id);
  if (member.data && isAcceptedMembership(member.data)) seatOn(found, tripId, userId, member.data);
  return true;
}

async function readMany(sc: Reader, tripIds: string[], people: readonly string[] | null, found: Found): Promise<boolean> {
  let roster = sc.from("trip_members").select("trip_id, user_id, role, status, permissions", { count: "exact" }).in("trip_id", tripIds);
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
  for (const m of members.data) if (isAcceptedMembership(m)) seatOn(found, m.trip_id, m.user_id, m);
  return true;
}

/**
 * Read who is on the trips these meetups belong to. Meetups without a trip cost
 * nothing. `people` limits the read to the persons who will be asked about; to
 * ask `manages`, it must name the creator too, or the answer is no.
 */
export async function readMeetupTripPeople(
  sc: Reader | null | undefined,
  tripIds: ReadonlyArray<string | null | undefined>,
  people?: ReadonlyArray<string | null | undefined>,
): Promise<MeetupTripPeople> {
  const trips = [...new Set(tripIds.filter((id): id is string => Boolean(id)))];
  const asked = people ? [...new Set(people.filter((id): id is string => Boolean(id)))] : null;
  const found: Found = { organizer: new Map(), on: new Set(), recordOnly: new Set() };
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
  const covers: MeetupTripPeople["covers"] = (userId) => !asked || !userId || asked.includes(userId);
  const manages: MeetupTripPeople["manages"] = ({ trip_id: tripId, creator_id: creatorId }, userId) => {
    if (!tripId) return creatorId === userId;
    if (!readable || !covers(creatorId)) return false; // a creator nobody read has not left
    const creatorTakesPart = admits(tripId, creatorId) && !found.recordOnly.has(seat(tripId, creatorId!));
    return (creatorTakesPart ? creatorId : found.organizer.get(tripId)) === userId;
  };
  return {
    readable,
    admits,
    covers,
    organizes: (tripId, userId) => found.organizer.get(tripId) === userId,
    mayBeInvited: (tripId, userId) => admits(tripId, userId) && !found.recordOnly.has(seat(tripId, userId)),
    manages,
    cancels: (meetup, userId) => manages(meetup, userId) || (meetup.creator_id === userId && admits(meetup.trip_id, userId)),
  };
}

/** Of one person's invites, those whose meetup still admits them. Null when that could not be read. */
export async function invitesStillAdmitting<T extends { meetup_id: string }>(
  sc: Reader,
  invites: readonly T[],
  userId: string,
): Promise<T[] | null> {
  if (invites.length === 0) return [];
  const { data, error } = await sc.from("meetups").select("id, trip_id, circle_owner_id, creator_id").in("id", invites.map((i) => i.meetup_id));
  if (error || !Array.isArray(data)) return null;
  const rows = data as Array<CircleMeetup & { id: string }>;
  const people = await readMeetupTripPeople(sc, rows.map((m) => m.trip_id), [userId]);
  const closed = await circleMeetupsClosedTo(sc, rows.map((m) => [m, userId] as const));
  if (!people.readable || !closed) return null;
  const admitting = new Set(rows.filter((m) => people.admits(m.trip_id, userId) && !closed(m, userId)).map((m) => m.id));
  return invites.filter((i) => admitting.has(i.meetup_id));
}

type CircleMeetup = { trip_id?: string | null; circle_owner_id?: string | null; creator_id?: string | null };
/** Whose circle a meetup was made in. One that also has a trip is the trip's. */
const circleOf = (m: CircleMeetup): string | null => (m.trip_id ? null : m.circle_owner_id ?? null);

/**
 * A meetup made in a circle is for the circle's owner and its members. Whoever
 * left, was removed or is across a block with the owner, in either direction, keeps
 * nothing of it, also not by an earlier invitation. Its creator is the one exception:
 * they may still see it and call it off. The answer is for the asked pairs of a meetup
 * and a person; null when the members or the blocks could not be read.
 */
export async function circleMeetupsClosedTo(
  sc: Reader,
  asked: ReadonlyArray<readonly [meetup: CircleMeetup, userId: string]>,
): Promise<((meetup: CircleMeetup, userId: string) => boolean) | null> {
  const guests = asked.flatMap(([m, personId]) => { const ownerId = circleOf(m); return ownerId && personId !== m.creator_id ? [{ ownerId, personId }] : []; });
  const members = await membersOfCircles(sc, guests);
  if (!members.ok) return null;
  return (m, personId) => { const ownerId = circleOf(m); return ownerId !== null && personId !== m.creator_id && !members.has(ownerId, personId); };
}

/** The same rule for everybody at once, for one meetup: `people`, who then admit nobody it is closed to. */
export async function peopleOfCircleMeetup(sc: Reader, meetup: CircleMeetup, people: MeetupTripPeople): Promise<MeetupTripPeople> {
  const ownerId = circleOf(meetup);
  if (!ownerId || !people.readable) return people;
  const { data, error } = await withoutBlockedMembers<{ data: any; error: unknown }>(sc, { ownerId }, readEveryRow((from, to, count) =>
    sc.from("circle_memberships").select("other_id", { count }).eq("user_id", ownerId).order("other_id", { ascending: true }).range(from, to)));
  const readable = !error && Array.isArray(data), inside = new Set<unknown>([ownerId, meetup.creator_id, ...(readable ? data.map((r: { other_id: string }) => r.other_id) : [])]);
  return { ...people, readable, admits: (tripId, userId) => readable && people.admits(tripId, userId) && inside.has(userId) };
}

/** An accepted seat, and whether it only keeps the record of the trip. */
function seatOn(found: Found, tripId: string, userId: string, row: { permissions?: unknown }): void {
  found.on.add(seat(tripId, userId));
  if (retainedAccessOf(row) === "retained_record_only") found.recordOnly.add(seat(tripId, userId));
}

export type MeetupEntry = "open" | "closed" | "unread";

/**
 * May this person open this meetup? The one answer of GET /meetups/:id, of an
 * RSVP and a vote, and of the card in a chat, so no card is open to more people
 * than the meetup itself.
 *
 * A trip's meetup is for people on that trip, whatever its visibility says;
 * among them it opens for its creator, for whoever manages it, by invite, and
 * by its visibility. A circle's meetup opens only for whoever is in the circle,
 * however else it would (circleMeetupsClosedTo); on a trip, not being in it or a
 * block with its owner ends only the way in through the circle. `people` must cover `userId`. Each read here is a shape
 * services/telegraph/coalescedReads.ts folds for a page of cards.
 */
export async function meetupEntry(
  sc: Reader,
  meetup: { id: string; creator_id?: string | null; trip_id?: string | null; visibility?: string | null; circle_owner_id?: string | null },
  userId: string,
  people: MeetupTripPeople,
): Promise<MeetupEntry> {
  const { trip_id: tripId, creator_id: creatorId, circle_owner_id: circleOwnerId, visibility } = meetup;
  if (!people.readable) return "unread";
  if (!people.admits(tripId, userId)) return "closed";
  if (creatorId === userId || (visibility === "trip" && tripId)) return "open";
  if (tripId && people.organizes(tripId, userId)) {
    // A card asks about its viewer only, so the creator is read here, for an organizer alone.
    const both = people.covers(creatorId) ? people : await readMeetupTripPeople(sc, [tripId], [creatorId]);
    if (!both.readable) return "unread";
    if (both.manages(meetup, userId)) return "open";
  }
  const found = async (read: PromiseLike<{ data: unknown; error: unknown }>): Promise<boolean> => {
    const { data, error } = await read;
    if (error) throw error;
    return Boolean(data);
  };
  const inTheCircle = async (): Promise<MeetupEntry> => {
    if (!circleOwnerId || userId === circleOwnerId) return "open";
    if (!(await found(sc.from("circle_memberships").select("other_id").eq("user_id", circleOwnerId).eq("other_id", userId).maybeSingle()))) return "closed";
    const pair = await readPairDirections(sc, userId, circleOwnerId);
    return !pair.ok ? "unread" : isExcluded(pair, circleOwnerId) ? "closed" : "open";
  };
  try {
    if (await found(sc.from("meetup_invites").select("user_id").eq("meetup_id", meetup.id).eq("user_id", userId).maybeSingle())) return tripId ? "open" : await inTheCircle();
    if (visibility === "circle" && circleOwnerId) return await inTheCircle();
    if (visibility === "friends" && creatorId) {
      const either = await Promise.all([[userId, creatorId], [creatorId, userId]].map(([a, b]) =>
        found(sc.from("user_friendships").select("user_a").eq("user_a", a).eq("user_b", b).maybeSingle())));
      if (either.includes(true)) return tripId ? "open" : await inTheCircle();
    }
    return "closed";
  } catch {
    return "unread";
  }
}

/**
 * Of these meetups, the ones this person may open, in the order given. Null when
 * that could not be read for any of them: say "try again", never "no meetups".
 * The rows need id, trip_id, creator_id, visibility and circle_owner_id: a reader
 * that did not select them opens nothing. `people`, when given, must cover the
 * person and the creators.
 */
export async function openMeetups<T extends Parameters<typeof meetupEntry>[1]>(
  sc: Reader,
  meetups: readonly T[],
  userId: string,
  people?: MeetupTripPeople,
): Promise<T[] | null> {
  if (meetups.length === 0) return [];
  const onTrip = people ?? await readMeetupTripPeople(sc, meetups.map((m) => m.trip_id), [userId, ...meetups.map((m) => m.creator_id)]);
  const entries = await Promise.all(meetups.map((m) => meetupEntry(sc, m, userId, onTrip)));
  return entries.includes("unread") ? null : meetups.filter((_, i) => entries[i] === "open");
}

/** Meetups per page below, and the pages one question may cost. */
const MEETUPS_PER_PAGE = 50;
const MEETUP_PAGES_MAX = 6;

/**
 * Of a list of meetups the ones this person may open, read a page at a time until
 * `enough` are found or the list ends, so that meetups they may not open cannot
 * crowd theirs out of a first page. `page` must order its rows completely and
 * select what `openMeetups` needs.
 *
 * `ended` false means there may be more: with fewer than `enough` found, the bound
 * was reached, and that is never "none". `unread` is a read that failed.
 */
export async function openMeetupsInPages<T extends Parameters<typeof meetupEntry>[1]>(
  sc: Reader,
  userId: string,
  enough: number,
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message?: string } | null }>,
): Promise<{ open: T[]; ended: boolean } | { unread: string }> {
  const found = new Map<string, T>(); // by id: a row can move to the next page between two reads
  for (let n = 0; n < MEETUP_PAGES_MAX; n++) {
    const { data, error } = await page(n * MEETUPS_PER_PAGE, (n + 1) * MEETUPS_PER_PAGE - 1);
    if (error || !Array.isArray(data)) return { unread: error?.message ?? "the meetups are unreadable" };
    const open = await openMeetups(sc, data as T[], userId);
    if (!open) return { unread: "who may open the meetups is unreadable" };
    for (const m of open) if (!found.has(m.id)) found.set(m.id, m);
    const ended = data.length < MEETUPS_PER_PAGE;
    if (ended || found.size >= enough) return { open: [...found.values()], ended };
  }
  return { open: [...found.values()], ended: false };
}
