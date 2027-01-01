/**
 * The departure time of a flight that has changed, as its traveller enters it: a day and an hour on the airport's clocks.
 *
 * Nothing here counts in time zones, and no hour to be back by is worked out. The server does both
 * (`POST /:id/disruption` with `newDepartureLocal`), and the page shows only the hours that it answers with.
 */
import { formatISODay, toHHmm, toISODate } from '../../lib/dateTime/formatters.ts';
import { zoneWords } from '../../lib/meetupTime.ts'; import { instantInZone, usableZone } from '../../features/trips/shared/tripLocalTime.ts';
import { airportHourWords, fmtClock, fmtDur, inOnePiece } from './layoverFormat.ts';
import { ledgerRecordedAt, type OverviewDisruption } from './layoverDisruptionView.ts';
import type { DisruptionReport } from '../../services/layoverDisruption.ts';

/** `rebooking_confirmed`: another flight. `delay`: the same flight at another hour. */
export type FlightTimeKind = 'delay' | 'rebooking_confirmed';

/** What stands in the fields. Of `hour` and `boarding` only the hour and the minute count, never their day. */
export interface FlightTimeEntry { day: Date | null; hour: Date | null; boarding: Date | null }

/** Boarding starts minutes before the plane leaves. An hour further away than this is a slip, or the hours are swapped. */
const LONGEST_BOARDING_MIN = 6 * 60;

/**
 * The entry as the server takes it, or what is missing.
 *
 * A new flight without a boarding time sends `null` for it: the one that is stored belongs to the old flight, and the
 * time to be back would go on being counted from it. A delay leaves the stored one alone.
 */
export function flightTimeReport(kind: FlightTimeKind, e: FlightTimeEntry): { ok: true; report: DisruptionReport; departs: string } | { ok: false; problem: string } {
  const flight = kind === 'delay' ? 'your flight leaves now' : 'your new flight leaves';
  if (!e.day || !e.hour) return { ok: false, problem: `Choose ${!e.day && !e.hour ? 'the day and the time' : !e.day ? 'the day' : 'the time'} ${flight}.` };
  const departs = `${toISODate(e.day)} ${toHHmm(e.hour)}`;
  if (!e.boarding) return { ok: true, departs, report: kind === 'delay' ? { kind, newDepartureLocal: departs } : { kind, newDepartureLocal: departs, newBoardingLocal: null } };
  const ahead = (24 * 60 + minuteOfDay(e.hour) - minuteOfDay(e.boarding)) % (24 * 60);
  if (ahead > LONGEST_BOARDING_MIN) return { ok: false, problem: 'Boarding starts shortly before the flight leaves. Check the boarding time.' };
  // Shortly before a departure after midnight is the evening of the day before.
  const day = minuteOfDay(e.boarding) <= minuteOfDay(e.hour) ? e.day : new Date(e.day.getFullYear(), e.day.getMonth(), e.day.getDate() - 1);
  const times = { newDepartureLocal: departs, newBoardingLocal: `${toISODate(day)} ${toHHmm(e.boarding)}` };
  return { ok: true, departs, report: kind === 'delay' ? { kind, ...times } : { kind, ...times } };
}

const minuteOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes();

/** The clocks that an hour on this page is read from. */
export const airportClockWords = (timezone: string | null | undefined): string => (timezone ? zoneWords(timezone) : 'airport time');

/** "Fri, Jan 1 at 9:40 PM" out of the server's "2027-01-01 21:40". Null: there is none. */
export function wallTimeWords(local: string | null | undefined, locale?: string): string | null {
  const [day = '', hour = ''] = (local ?? '').split(/[ T]/);
  return day && hour ? `${formatISODay(day, locale, { weekday: 'short', month: 'short', day: 'numeric' })} at ${inOnePiece(airportHourWords(hour))}` : null;
}

/** One of the server's moments on the airport's clocks, written as the server writes them: "2027-01-01 21:40". Null: it cannot be told. */
export function wallTimeAt(iso: string | null | undefined, timezone: string | null | undefined): string | null {
  const zone = usableZone(timezone), there = iso && zone ? instantInZone(iso, zone) : null;
  return there ? `${there.date} ${there.time}` : null;
}

/** The hour of one of the server's moments at the airport, and its day when that is not today: a new flight often leaves tomorrow. */
export function hourAndDay(at: { iso: string | null | undefined; /** The server's own "HH:MM" for it. */ local?: string | null; timezone: string | null | undefined; today: string | null | undefined }, locale?: string): string {
  const zone = usableZone(at.timezone), there = at.iso && zone ? instantInZone(at.iso, zone) : null, hour = at.local ? airportHourWords(at.local) : fmtClock(at.iso, at.timezone);
  return there && at.today && there.date !== at.today ? `${formatISODay(there.date, locale, { weekday: 'short', month: 'short', day: 'numeric' })} at ${inOnePiece(hour)}` : inOnePiece(hour);
}

/**
 * The day of an hour that lies ahead, when that is not today at the airport: "tomorrow", or "on Sat, Jan 2". A layover can
 * last two days, and "be back by 7:25 PM" alone is read as tonight. Null: it is today, it has passed, or nobody can tell.
 *
 * An hour of the coming night is said without its day. At ten to midnight "be back tomorrow by 12:20 AM" sounds like a
 * whole evening, and "be back by 12:20 AM" can only mean the next one.
 */
export function dayAhead(iso: string | null | undefined, timezone: string | null | undefined, nowMs: number, locale?: string): string | null {
  const zone = usableZone(timezone), at = Date.parse(iso ?? '');
  if (!zone || !(at - nowMs >= 12 * 3_600_000)) return null;
  const there = instantInZone(iso!, zone), today = instantInZone(new Date(nowMs).toISOString(), zone);
  if (!there || !today || there.date === today.date) return null;
  const apart = Math.round((Date.parse(there.date) - Date.parse(today.date)) / 86_400_000);
  return apart === 1 ? 'tomorrow' : `on ${formatISODay(there.date, locale, { weekday: 'short', month: 'short', day: 'numeric' })}`;
}

/** That day behind the hour: "7:25 PM tomorrow". Today's hours stand alone. */
export const clockWithDay = (clock: string, day: string | null): string => (day ? `${clock} ${day}` : clock);

/**
 * Where the time of a confirmed new flight stands.
 *
 *   old      the page still has the departure time from before the first report
 *   unknown  nobody can tell whether it has
 *   counts   it has another one. Whether that is the new flight's only its traveller knows: a delay can have moved it first
 *   entered  entered here, and the server has answered with the new hours. The page may not show them yet
 *   saved    entered here, and the page shows it
 */
export type NewFlightStanding = 'old' | 'unknown' | 'counts' | 'entered' | 'saved';

export function newFlightStanding(at: { /** Entered here and taken by the server. */ entered: string | null; departureLocal: string | null | undefined; departureTime: string | null | undefined; /** The departure time before the first report. */ before: string | null | undefined }): NewFlightStanding {
  if (at.entered) return at.entered === at.departureLocal ? 'saved' : 'entered';
  const before = Date.parse(at.before ?? ''), now = Date.parse(at.departureTime ?? '');
  return !Number.isFinite(before) || !Number.isFinite(now) ? 'unknown' : before === now ? 'old' : 'counts';
}

/** What is said for each of them, and what the button says that opens the fields. Null: they stand open. */
export function newFlightWords(at: { standing: NewFlightStanding; departureLocal: string | null | undefined; timezone: string | null | undefined; /** The airport is one that Rumazi knows the clocks of. */ clockKnown: boolean }): { title: string; body: string | null; open: string | null } {
  const clock = airportClockWords(at.timezone), has = wallTimeWords(at.departureLocal);
  if (!at.clockKnown) return { title: 'Your new flight is recorded', body: 'We do not know the clocks of this airport, so you cannot enter its departure time here. If the times on this page are still from your old flight, go by what your airline tells you.', open: null };
  switch (at.standing) {
    case 'old': return { title: 'When does your new flight leave?', body: `The times on this page are still from your old flight. Enter the new departure in ${clock}. Rumazi then works out again when you must be back.`, open: null };
    case 'unknown': return { title: 'When does your new flight leave?', body: `The times on this page may still be from your old flight. If they are, enter the new departure in ${clock}.`, open: null };
    case 'counts': return { title: 'Your new flight is recorded', body: has ? `This page counts with a departure on ${has}, ${clock}. If that is not your new flight, enter its time.` : 'Check that the times on this page are the ones of your new flight.', open: 'Enter the departure time' };
    case 'saved': return { title: 'Your new departure time is saved', body: has ? `This page now counts with ${has}, ${clock}.` : null, open: 'Change it' };
    case 'entered': return { title: 'Your new departure time is saved', body: null, open: null };
  }
}

/** Under the field for the boarding time: what happens without it. */
export function noBoardingWords(kind: FlightTimeKind, stored: string | null | undefined): string {
  return kind === 'delay' && stored
    ? `Without it, the boarding time we have stays: ${inOnePiece(airportHourWords(stored))}. The time to be back is counted from it.`
    : 'Without it, the time to be back is counted from the departure.';
}

/** A departure that was sent from here and taken by the server. `from`: the one that the page had then. `shown`: the page has had it since. */
export interface EnteredTime { departs: string; from: string | null; shown: boolean }

/**
 * The report is stored, the page has been asked for again, and what it has is still from before: the reading failed. The
 * hours around the card are the old ones then. `against`: the report that the page had when this one was sent.
 *
 * A new time is stored before the report is, so it counts also when the report was not kept, and when the page cannot say
 * what was reported. The page is behind then for as long as it has the departure from before.
 */
export function pageIsBehind(at: { reading: boolean; stored: boolean; page: OverviewDisruption | null; against: string | null; entered?: EnteredTime | null; departureLocal?: string | null }): boolean {
  if (at.reading) return false; if (at.entered && !at.entered.shown && at.entered.departs !== at.departureLocal && at.entered.from === (at.departureLocal ?? null)) return true;
  return at.stored && at.page?.status === 'known' && ledgerRecordedAt(at.page) === at.against;
}

/** The hour to be back by and the state of the way back, as an answer has them or as the page does. */
export interface ReturnHour { hardReturnTime: string; returnState: string }

/**
 * Whether the hours of an answer still stand in the card. They do until the page has been read again. From then on the
 * page has hours of its own, and they go on changing: with another departure time, from another phone, or as the minutes
 * pass. An answer that says something else by then is an old one, and nobody can tell which of the two hours counts.
 */
export function answerStands(at: { answer: ReturnHour; page: { hardReturnTime: string; returnState?: string | null } | null | undefined; reading: boolean; behind: boolean }): boolean {
  if (at.reading || at.behind || !at.page) return true;
  const apart = Math.abs(Date.parse(at.answer.hardReturnTime) - Date.parse(at.page.hardReturnTime));
  return !(apart >= 60_000) && (!at.page.returnState || at.answer.returnState === at.page.returnState);
}

/**
 * "Back on time", while the page counts with another departure than the first one. A delay has moved it, and the report
 * alone does not move it back: the time to be back would go on being counted from the later hour, and the plane would
 * leave before that. So the first hour is asked about, and sent with the report. Null: there is nothing to ask. A first
 * hour that has passed is none that the flight can still leave at.
 */
export function firstDeparture(at: { before: string | null | undefined; departureTime: string | null | undefined; nowMs: number }): string | null {
  const before = Date.parse(at.before ?? ''), now = Date.parse(at.departureTime ?? '');
  return Number.isFinite(before) && Number.isFinite(now) && Math.abs(before - now) >= 60_000 && before > at.nowMs ? at.before! : null;
}

/** That report. A boarding time that lies after the first hour came with the delay, and is taken away: the server refuses it. An earlier one stays, because the time to be back is counted from it. */
export function firstTimeReport(first: string, boardingTime: string | null | undefined): DisruptionReport {
  return { kind: 'on_time', newDepartureTime: first, ...(Date.parse(boardingTime ?? '') > Date.parse(first) ? { newBoardingTime: null } : {}) };
}

/** What is asked then. `first` and `has`: the two hours in words, or null where the airport's clocks are not known. */
export function firstTimeWords(at: { first: string | null; has: string | null; clock: string }): { ask: string; yes: string } {
  return at.first && at.has
    ? { ask: `Does it leave at its first time again, ${at.first}, ${at.clock}? This page counts with ${at.has} now, and your time to be back comes from that.`, yes: `Yes, at ${at.first}` }
    : { ask: 'Does it leave at its first time again? This page counts with another departure time now, and your time to be back comes from that.', yes: 'Yes, at its first time' };
}

/** Recorded as on schedule, and the page counts with another departure than the first one: which hour that is, and what to do if it is wrong. Null: nothing to say. */
export function onTimeWords(at: { state: string | null | undefined; before: string | null | undefined; departureTime: string | null | undefined; has: string | null; clock: string }): string | null {
  const before = Date.parse(at.before ?? ''), now = Date.parse(at.departureTime ?? '');
  if (at.state !== 'CONNECTION' || !Number.isFinite(before) || !Number.isFinite(now) || Math.abs(before - now) < 60_000) return null;
  return `${at.has ? `This page counts with a departure on ${at.has}, ${at.clock}.` : 'This page counts with another departure time than the first one.'} If your flight leaves at another time, report that time under Delayed.`;
}

/** The server's answer to a time it does not take, for the person who has just entered it. Null: it is about something else. */
export function refusedTimeWords(message: string | null | undefined): string | null {
  const said = message ?? '';
  if (/cannot exceed 48 hours/i.test(said)) return 'This flight leaves more than 48 hours after you arrived, and a layover here can be no longer. The times on this page stay as they are, so do not go by them. Ask your airline when you must be back.';
  if (/already departed|in the future/i.test(said)) return 'This time has already passed at the airport. Check the day and the time.';
  if (/must be after arrival/i.test(said)) return 'This is before you arrived here. Check the day and the time.';
  if (/^boarding time must/i.test(said)) return 'Boarding must be after you arrived here and before the flight leaves. Check the boarding time.';
  if (/not a valid (?:local time|instant)/i.test(said)) return 'The clocks at the airport do not show this time on that day. Check the day and the time.';
  if (/no resolved airport/i.test(said)) return 'We do not know the clocks of this airport, so a departure time cannot be entered here.';
  if (/^this layover is already/i.test(said)) return 'This layover is closed, so nothing can be reported any more.';
  return null;
}

/** What the server's new hours are to the ones before. Its own numbers: nothing is counted here. */
export function movedWords(at: { scheduleDeltaMinutes: number; usableMinutesDelta: number; recomputedNotAppended: boolean }): string {
  const { scheduleDeltaMinutes: flight, usableMinutesDelta: time } = at;
  const leaves = flight === 0 ? 'Your flight leaves at the same time as before' : `Your flight leaves ${fmtDur(Math.abs(flight))} ${flight > 0 ? 'later' : 'earlier'}`;
  if (!at.recomputedNotAppended) return flight === 0 ? `${leaves}. Nothing else changes.` : `${leaves}, and your time outside the airport changes with it.`;
  return `${leaves}. Your time outside the airport ${time === 0 ? 'stays the same' : `is ${fmtDur(Math.abs(time))} ${time > 0 ? 'longer' : 'shorter'}`}: we worked it out again, and did not just add the difference.`;
}

type OldFlight = { status: string; bestKnownDeparture: { at: string | null } } | null | undefined;

/**
 * A new flight is confirmed, and the trip still has the old one as the next: its departure time is the one from before the
 * first report. The trip has nothing newer to say then, and a new time for this layover is no news about that flight.
 */
export function tripHasOldFlight(member: OverviewDisruption | null, flight: OldFlight): boolean {
  if (member?.status !== 'known' || member.state !== 'RECOVERY') return false;
  const before = Date.parse(member.baselineDepartureTime ?? '');
  return Number.isFinite(before) && before === Date.parse(flight?.bestKnownDeparture.at ?? '');
}
