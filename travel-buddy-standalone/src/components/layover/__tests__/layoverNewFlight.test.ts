/**
 * layoverNewFlight: a departure time as its traveller enters it, and what is said about it.
 *
 * The rules are small and each has a way to do harm: a new flight that is sent without `newBoardingTime: null` leaves the
 * old boarding time in place, and the server goes on counting the hour to be back by from it; a title that calls an old
 * hour the new one sends somebody to the wrong plane. So each case has its neighbour beside it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { airportClockWords, answerStands, clockWithDay, dayAhead, firstDeparture, firstTimeReport, firstTimeWords, flightTimeReport, hourAndDay, movedWords, newFlightStanding, newFlightWords, noBoardingWords, onTimeWords, pageIsBehind, refusedTimeWords, tripHasOldFlight, wallTimeAt, wallTimeWords } from '../layoverNewFlight.ts';
import { overviewDisruptionOf } from '../layoverDisruptionView.ts';

const day = (y: number, m: number, d: number) => new Date(y, m - 1, d);
const hour = (h: number, min = 0) => new Date(2020, 0, 1, h, min); // only its hour counts
const none = { day: null, hour: null, boarding: null };

test('a day and an hour go out as the airport writes them', () => {
  const sent = flightTimeReport('delay', { ...none, day: day(2027, 1, 2), hour: hour(9, 5) });
  assert.deepEqual(sent, { ok: true, departs: '2027-01-02 09:05', report: { kind: 'delay', newDepartureLocal: '2027-01-02 09:05' } });
});

test('a new flight without a boarding time takes the old one away, and a delay leaves it alone', () => {
  const at = { ...none, day: day(2027, 1, 2), hour: hour(9, 5) };
  const body = (kind: 'delay' | 'rebooking_confirmed', boarding: Date | null = null) => { const r = flightTimeReport(kind, { ...at, boarding }); assert.ok(r.ok); return r.report; };
  // `null` goes out as `newBoardingTime: null` (LayoverDisruptionCard.component.test.tsx, 16).
  assert.deepEqual(body('rebooking_confirmed'), { kind: 'rebooking_confirmed', newDepartureLocal: '2027-01-02 09:05', newBoardingLocal: null });
  assert.deepEqual(body('delay'), { kind: 'delay', newDepartureLocal: '2027-01-02 09:05' });
  assert.deepEqual(body('rebooking_confirmed', hour(8, 25)), { kind: 'rebooking_confirmed', newDepartureLocal: '2027-01-02 09:05', newBoardingLocal: '2027-01-02 08:25' });
  assert.deepEqual(body('delay', hour(8, 25)), { kind: 'delay', newDepartureLocal: '2027-01-02 09:05', newBoardingLocal: '2027-01-02 08:25' });
});

test('boarding for a flight shortly after midnight is on the evening before', () => {
  const at = (h: Date, boarding: Date, on = day(2027, 1, 1)) => { const r = flightTimeReport('rebooking_confirmed', { day: on, hour: h, boarding }); return r.ok ? (r.report as { newBoardingLocal?: string | null }).newBoardingLocal : r.problem; };
  assert.equal(at(hour(0, 20), hour(23, 40)), '2026-12-31 23:40');
  assert.equal(at(hour(0, 40), hour(0, 5)), '2027-01-01 00:05');
  assert.equal(at(hour(12), hour(6)), '2027-01-01 06:00'); // six hours is the most
  // Later than the departure, or half a day before it: the hours are swapped or mistyped. Nothing is sent.
  for (const boarding of [hour(12, 30), hour(5, 59), hour(20)]) assert.match(at(hour(12), boarding)!, /^Boarding starts shortly before the flight leaves\./);
});

test('what is missing is said, and nothing is sent', () => {
  const said = (kind: 'delay' | 'rebooking_confirmed', e: Partial<typeof none> | object) => { const r = flightTimeReport(kind, { ...none, ...e }); assert.equal(r.ok, false); return r.ok ? '' : r.problem; };
  assert.equal(said('delay', {}), 'Choose the day and the time your flight leaves now.');
  assert.equal(said('delay', { day: day(2027, 1, 1) }), 'Choose the time your flight leaves now.');
  assert.equal(said('rebooking_confirmed', { hour: hour(9) }), 'Choose the day your new flight leaves.');
});

test('the page has the old hour, another one, the entered one, or nobody can tell', () => {
  const T1 = '2027-01-01T08:00:00.000Z', T2 = '2027-01-01T14:40:00.000Z';
  const at = (more: object) => newFlightStanding({ entered: null, departureLocal: '2027-01-01 15:00', departureTime: T1, before: T1, ...more });
  assert.equal(at({}), 'old');
  assert.equal(at({ before: '2027-01-01T08:00:00+00:00' }), 'old'); // the same moment, written otherwise
  assert.equal(at({ departureTime: T2 }), 'counts');
  for (const gap of [{ before: null }, { before: 'x' }, { departureTime: null }]) assert.equal(at(gap), 'unknown');
  // Entered here: saved once the page shows it, and not before.
  assert.equal(at({ entered: '2027-01-01 21:40' }), 'entered');
  assert.equal(at({ entered: '2027-01-01 21:40', departureLocal: '2027-01-01 21:40', departureTime: T2 }), 'saved');
});

test('the time is asked for while the page has the old one, and an hour is never called the new flight\'s without knowing', () => {
  const said = (standing: Parameters<typeof newFlightWords>[0]['standing'], more: object = {}) => newFlightWords({ standing, departureLocal: '2027-01-01 21:40', timezone: 'Asia/Bangkok', clockKnown: true, ...more });
  assert.match(said('old').body!, /still from your old flight\. Enter the new departure in Bangkok time/);
  assert.match(said('unknown').body!, /may still be from your old flight/);
  // A delay can have moved the hour before the flight was cancelled: whose it is, is asked.
  assert.match(said('counts').body!, /counts with a departure on .+9:40\sPM, Bangkok time\. If that is not your new flight, enter its time\./);
  assert.equal(said('counts').open, 'Enter the departure time');
  assert.match(said('saved').body!, /now counts with .+9:40\sPM, Bangkok time/);
  assert.equal(said('entered').body, null); // the page has not been read again: it is not said to count with it
  // No clocks known for the airport: the server takes no hour then, so none is asked for.
  for (const standing of ['old', 'unknown', 'counts', 'saved', 'entered'] as const) {
    const unknown = said(standing, { clockKnown: false });
    assert.equal(unknown.open, null); assert.match(unknown.body!, /cannot enter its departure time here.*go by what your airline tells you/);
  }
});

test('the server\'s refusals are said in words for the person who entered the time', () => {
  // As `routes/airport.ts` writes them.
  const said: Array<[string, RegExp]> = [
    ['A layover window cannot exceed 48 hours', /more than 48 hours.*do not go by them\. Ask your airline/],
    ['This layover has already departed — set a departure time in the future', /already passed at the airport/],
    ['Departure must be after arrival', /before you arrived here/],
    ['Boarding time must fall between arrival and departure', /Check the boarding time/],
    ['newDepartureLocal is not a valid local time (expected YYYY-MM-DD HH:MM)', /do not show this time on that day/],
    ['This session has no resolved airport — send UTC instants instead', /do not know the clocks of this airport/],
    ['This layover is already completed.', /closed/],
  ];
  for (const [message, words] of said) { assert.match(refusedTimeWords(message)!, words, message); assert.doesNotMatch(refusedTimeWords(message)!, /—|local time|session|instant|window/, message); }
  // Anything else keeps the server's own sentence.
  for (const other of ["We could not read this layover's disruption history, so we will not guess at it. Please try again.", '', null, undefined]) assert.equal(refusedTimeWords(other), null);
});

test('the server\'s numbers are read out, longer and shorter, later and earlier', () => {
  const said = (scheduleDeltaMinutes: number, usableMinutesDelta: number, recomputedNotAppended = true) => movedWords({ scheduleDeltaMinutes, usableMinutesDelta, recomputedNotAppended });
  assert.equal(said(120, 70), 'Your flight leaves 2h later. Your time outside the airport is 1h 10m longer: we worked it out again, and did not just add the difference.');
  assert.match(said(120, -44), /2h later\. Your time outside the airport is 44m shorter/);
  assert.match(said(-30, 0), /30m earlier\. Your time outside the airport stays the same/);
  assert.equal(said(120, 120, false), 'Your flight leaves 2h later, and your time outside the airport changes with it.');
  assert.equal(said(0, 0, false), 'Your flight leaves at the same time as before. Nothing else changes.');
});

test('the page is behind only when a report is stored and the page still has the state from before', () => {
  const page = (recordedAt: string | null) => overviewDisruptionOf({ status: 'known', state: 'DELAYED', baselineDepartureTime: null, recordedAt, source: 'ledger', reportedBy: 'traveller', recovery: null });
  const before = '2027-01-01T05:00:00.000Z', later = '2027-01-01T05:10:00.000Z';
  assert.equal(page(before)?.status, 'known');
  assert.equal(pageIsBehind({ reading: false, stored: true, page: page(before), against: before }), true);
  assert.equal(pageIsBehind({ reading: true, stored: true, page: page(before), against: before }), false);
  assert.equal(pageIsBehind({ reading: false, stored: false, page: page(before), against: before }), false);
  assert.equal(pageIsBehind({ reading: false, stored: true, page: page(later), against: before }), false);
  assert.equal(pageIsBehind({ reading: false, stored: true, page: null, against: null }), false); // an older server says nothing about it
});

test('the trip has the old flight only while its hour is the one from before the first report', () => {
  const T1 = '2027-01-01T08:00:00.000Z', T2 = '2027-01-01T14:40:00.000Z';
  const member = (state: string, baselineDepartureTime: string | null = T1) => overviewDisruptionOf({ status: 'known', state, baselineDepartureTime, recordedAt: T1, source: 'ledger', reportedBy: 'traveller', recovery: null });
  const flight = (at: string | null) => ({ status: 'cancelled', bestKnownDeparture: { at } });
  assert.equal(tripHasOldFlight(member('RECOVERY'), flight(T1)), true);
  assert.equal(tripHasOldFlight(member('RECOVERY'), flight(T2)), false); // the trip has the new one
  assert.equal(tripHasOldFlight(member('CANCELLED'), flight(T1)), false);
  assert.equal(tripHasOldFlight(member('RECOVERY', null), flight(null)), false);
  assert.equal(tripHasOldFlight(null, flight(T1)), false);
});

test('without a boarding time it is said what the hour to be back by is counted from', () => {
  assert.match(noBoardingWords('delay', '19:20'), /stays: 7:20\sPM\. The time to be back is counted from it\./);
  assert.match(noBoardingWords('delay', null), /counted from the departure/);
  assert.match(noBoardingWords('rebooking_confirmed', '19:20'), /counted from the departure/);
});

test('hours without a day, or a day without an hour, are no moment', () => {
  assert.match(wallTimeWords('2027-01-01 21:40', 'en-US')!, /^Fri, Jan 1 at 9:40\sPM$/);
  for (const gap of [null, undefined, '', '2027-01-01', '2027-01-01 ']) assert.equal(wallTimeWords(gap), null);
  assert.equal(airportClockWords(null), 'airport time');
});

test('the hour to be back by names its day when that is not today at the airport', () => {
  const at = (iso: string | null, more: object = {}) => hourAndDay({ iso, timezone: 'Asia/Bangkok', today: '2027-01-01', ...more }, 'en-US');
  assert.match(at('2027-01-01T13:40:00.000Z'), /^8:40\sPM$/);
  assert.match(at('2027-01-01T20:20:00.000Z'), /^Sat, Jan 2 at 3:20\sAM$/); // past midnight there, and still the first in London
  assert.match(at('2027-01-01T20:20:00.000Z', { local: '03:20' }), /^Sat, Jan 2 at 3:20\sAM$/); // the server's own hour, as it sent it
  for (const gap of [{ today: null }, { timezone: null, local: '03:20' }]) assert.doesNotMatch(at('2027-01-01T20:20:00.000Z', gap), /Jan/);
});

test('a new time that the page does not have yet is said, also when the report was not kept or nobody can read the reports', () => {
  const entered = { departs: '2027-01-02 05:40', from: '2027-01-01 23:00', shown: false };
  const at = (more: object) => pageIsBehind({ reading: false, stored: false, page: null, against: null, entered, departureLocal: '2027-01-01 23:00', ...more });
  assert.equal(at({}), true); // times are stored before the report is
  assert.equal(at({ page: overviewDisruptionOf({ status: 'unknown', reason: 'ledger_unreadable' }), stored: true }), true);
  assert.equal(at({ reading: true }), false);
  assert.equal(at({ departureLocal: '2027-01-02 05:40' }), false); // the page has it
  assert.equal(at({ departureLocal: '2027-01-02 08:00' }), false); // or a later one, from another phone
  assert.equal(at({ entered: { ...entered, shown: true } }), false); // it had it, and somebody has moved it back since
  assert.equal(at({ entered: null }), false);
});

test('the hours of an answer give way to the page once that says something else', () => {
  const T = '2027-01-01T15:00:00.000Z', answer = { hardReturnTime: T, returnState: 'NORMAL' };
  const at = (more: object) => answerStands({ answer, page: { hardReturnTime: T, returnState: 'NORMAL' }, reading: false, behind: false, ...more });
  assert.equal(at({}), true);
  assert.equal(at({ page: { hardReturnTime: '2027-01-01T15:00:40.000Z', returnState: 'NORMAL' } }), true); // the same minute, worked out twice
  assert.equal(at({ page: { hardReturnTime: '2027-01-01T13:30:00.000Z', returnState: 'NORMAL' } }), false); // moved again, here or on another phone
  assert.equal(at({ page: { hardReturnTime: T, returnState: 'RETURN_NOW' } }), false); // "on track" beside an alarm
  // Until the page has been read, its hours are the ones from before.
  const old = { hardReturnTime: '2027-01-01T13:30:00.000Z', returnState: 'NORMAL' };
  assert.equal(at({ page: old, reading: true }), true);
  assert.equal(at({ page: old, behind: true }), true);
  for (const page of [null, undefined, { hardReturnTime: T }, { hardReturnTime: 'x' }]) assert.equal(at({ page }), true); // nothing to hold against it
});

test('"back on time" asks about the first hour only when a delay has moved the departure and that hour is still ahead', () => {
  const FIRST = '2027-01-01T15:00:00.000Z', MOVED = '2027-01-01T18:00:00.000Z', nowMs = Date.parse('2027-01-01T10:00:00.000Z');
  const at = (more: object) => firstDeparture({ before: FIRST, departureTime: MOVED, nowMs, ...more });
  assert.equal(at({}), FIRST);
  assert.equal(at({ departureTime: FIRST }), null); // a delay in minutes left it where it was
  assert.equal(at({ departureTime: '2027-01-01T15:00:00+00:00' }), null);
  assert.equal(at({ nowMs: Date.parse(FIRST) }), null); // it cannot leave then any more
  for (const gap of [{ before: null }, { before: 'x' }, { departureTime: null }]) assert.equal(at(gap), null);
  // An earlier departure than the first one is moved back, too.
  assert.equal(at({ departureTime: '2027-01-01T14:00:00.000Z' }), FIRST);
});

test('the first hour goes out with the report, and a boarding time only stays when it lies before that', () => {
  const FIRST = '2027-01-01T15:00:00.000Z';
  assert.deepEqual(firstTimeReport(FIRST, '2027-01-01T17:20:00.000Z'), { kind: 'on_time', newDepartureTime: FIRST, newBoardingTime: null });
  assert.deepEqual(firstTimeReport(FIRST, '2027-01-01T14:20:00.000Z'), { kind: 'on_time', newDepartureTime: FIRST });
  assert.deepEqual(firstTimeReport(FIRST, null), { kind: 'on_time', newDepartureTime: FIRST });
});

test('the question names both hours, or none where the clocks are not known', () => {
  const clock = 'Istanbul time', first = '6:00 PM', has = '1:00 AM tomorrow';
  assert.deepEqual(firstTimeWords({ first, has, clock }), { ask: 'Does it leave at its first time again, 6:00 PM, Istanbul time? This page counts with 1:00 AM tomorrow now, and your time to be back comes from that.', yes: 'Yes, at 6:00 PM' });
  assert.deepEqual(firstTimeWords({ first: null, has: null, clock }), { ask: 'Does it leave at its first time again? This page counts with another departure time now, and your time to be back comes from that.', yes: 'Yes, at its first time' });
});

test('on schedule, with another hour than the first one, the page says which it counts with', () => {
  const FIRST = '2027-01-01T15:00:00.000Z', MOVED = '2027-01-01T18:00:00.000Z';
  const at = (more: object) => onTimeWords({ state: 'CONNECTION', before: FIRST, departureTime: MOVED, has: 'Fri, Jan 1 at 9:00 PM', clock: 'Istanbul time', ...more });
  assert.equal(at({}), 'This page counts with a departure on Fri, Jan 1 at 9:00 PM, Istanbul time. If your flight leaves at another time, report that time under Delayed.');
  assert.match(at({ has: null })!, /^This page counts with another departure time than the first one\./);
  for (const quiet of [{ departureTime: FIRST }, { state: 'DELAYED' }, { state: null }, { before: null }, { departureTime: 'x' }]) assert.equal(at(quiet), null);
});

test('an hour that is not today is said with its day, by the clocks of the airport', () => {
  const now = Date.parse('2027-01-01T20:30:00.000Z'), day = (iso: string | null, zone: string | null = 'Europe/Istanbul') => dayAhead(iso, zone, now, 'en-US'); // 11:30 PM in Istanbul
  assert.equal(day('2027-01-01T20:50:00.000Z'), null); // still today
  assert.equal(day('2027-01-01T21:10:00.000Z'), null); // ten past midnight, in forty minutes: "tomorrow" would sound like time in hand
  assert.equal(day('2027-01-02T08:29:00.000Z'), null);
  assert.equal(day('2027-01-02T08:30:00.000Z'), 'tomorrow'); // twelve hours ahead
  assert.equal(day('2027-01-02T16:25:00.000Z'), 'tomorrow');
  assert.equal(day('2027-01-03T16:25:00.000Z'), 'on Sun, Jan 3');
  assert.equal(day('2027-01-02T09:00:00.000Z', 'Pacific/Honolulu'), null); // half past ten in the morning there, and still today at eleven in the evening
  assert.equal(day('2027-01-01T03:00:00.000Z'), null); // it has passed
  for (const [iso, zone] of [[null, 'Europe/Istanbul'], ['x', 'Europe/Istanbul'], ['2027-01-02T16:25:00.000Z', null], ['2027-01-02T16:25:00.000Z', 'Nowhere/None']] as const) assert.equal(day(iso, zone), null);
  // Once midnight has come it is today.
  assert.equal(dayAhead('2027-01-02T16:25:00.000Z', 'Europe/Istanbul', Date.parse('2027-01-01T20:59:00.000Z')), 'tomorrow');
  assert.equal(dayAhead('2027-01-02T16:25:00.000Z', 'Europe/Istanbul', Date.parse('2027-01-01T21:00:00.000Z')), null);
  assert.equal(clockWithDay('7:25 PM', 'tomorrow'), '7:25 PM tomorrow');
  assert.equal(clockWithDay('7:25 PM', null), '7:25 PM');
});

test('a moment on the clocks of the airport is written as the server writes it', () => {
  assert.equal(wallTimeAt('2027-01-01T21:10:00.000Z', 'Europe/Istanbul'), '2027-01-02 00:10');
  for (const [iso, zone] of [[null, 'Europe/Istanbul'], ['2027-01-01T21:10:00.000Z', null], ['x', 'Europe/Istanbul']] as const) assert.equal(wallTimeAt(iso, zone), null);
});
