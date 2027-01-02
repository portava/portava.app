/**
 * "Is this meetup past?", for a list (CB147).
 *
 * A row of the list does not say in which zone the meetup is. Its trip and the
 * stages of that trip do, by the rule of the calendar entry (meetupZone). Until
 * they are known the meetup may be anywhere, and it is past only when its hour
 * has gone by everywhere: a dinner still to come under "Past" is missed, one that
 * is over and still under "Upcoming" is not.
 *
 * A meetup without a trip goes by this phone's zone: nothing names another.
 */
import { meetupMoment, meetupWallTime, meetupZone } from './meetupTime.ts';
import type { MeetupListItem } from '../services/meetups.ts';
import type { TripZones } from '../services/calendar.ts';

type Row = Pick<MeetupListItem, 'status' | 'tripId' | 'startsAt' | 'approximateDate'>;

const HOUR = 3_600_000;
/** A clock shows an hour first where days begin first (UTC+14) and last where they begin last (UTC-12). */
const FIRST = -14 * HOUR;
const LAST = 12 * HOUR;

const lastSecondOf = (day: string) => `${day}T23:59:59`;

/** What has to go by: the hour of the meetup or, when it has none, the end of its day. */
function deadline(m: Row): string | null {
  return meetupWallTime(m.startsAt) ?? (m.approximateDate ? meetupWallTime(lastSecondOf(m.approximateDate)) : null);
}

const asUtc = (wall: string) => Date.parse(`${wall}Z`);

function zoneOf(m: Row, trip: TripZones | null | undefined): string | null {
  if (!trip?.stages) return null; // a stage may be in another zone than the trip
  if (meetupWallTime(m.startsAt) || !m.approximateDate) return meetupZone(m.startsAt, trip.zone, trip.stages);
  // Which part of the day is meant is not known: only a zone that holds from its beginning to its end counts.
  const [from, to] = [m.approximateDate, lastSecondOf(m.approximateDate)].map((at) => meetupZone(at, trip.zone, trip.stages!));
  return from === to ? from : null;
}

/** `trip` is what is known of the meetup's trip, if anything. A meetup without a day is not past; a cancelled one always is. */
export function meetupIsPast(m: Row, trip: TripZones | null | undefined, now: number): boolean {
  if (m.status === 'cancelled') return true;
  const wall = deadline(m);
  if (!wall) return false;
  if (!m.tripId) return meetupMoment(wall)!.getTime() < now;
  const zone = zoneOf(m, trip);
  return (zone ? meetupMoment(wall, zone)!.getTime() : asUtc(wall) + LAST) < now;
}

/** The trips whose zones decide right now whether a meetup is past, each once. For all others the answer is the same everywhere. */
export function tripsThatDecide(rows: readonly Row[], now: number): string[] {
  const open = rows.filter((m) => {
    const wall = m.status === 'cancelled' ? null : deadline(m);
    return wall !== null && asUtc(wall) + FIRST < now && asUtc(wall) + LAST >= now;
  });
  return [...new Set(open.flatMap((m) => (m.tripId ? [m.tripId] : [])))];
}
