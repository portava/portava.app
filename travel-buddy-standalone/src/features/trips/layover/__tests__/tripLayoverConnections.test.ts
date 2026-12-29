/**
 * census-layover L267 / L11 — the client half's words and checks. The server
 * owns every judgement; these only say its answers in words, and refuse an
 * entry that cannot be a flight before it is sent.
 *
 * Run: node --import tsx/esm --test src/features/trips/layover/__tests__/tripLayoverConnections.test.ts
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LAYOVER_STATE_WORDS, airportClock, airportClockToday, airportHour, airportWallTime, airportsUnread, bookingWords, candidateLink, changeTripFlightTimes, departureReportWords, fetchLayoverConnections,
  fetchLayoverJourney, flightEntryProblem, flightNews, flightRemovedWords, flightTimesChange, gapWords, isChosen, layoverTitle, legChoices, legName, legSaveWords,
  letGoBy, linkedAgain, oneFlight, otherFlights, placementWords, recordTripFlightGate, removeTripFlight, reportFlightDeparture, riskWords, saveLeg, stateWords, takeLayoverOutOfTrip, tieLayoverToFlights, timesApart,
  timesSavedWords, unknownWords, type LayoverJourney, type Placement, type TripFlight, type TripLeg,
} from '../tripLayoverConnections.ts';
import { _setTestToken } from '../../shared/auth.ts';

const SPEC_STATES = ['DETECTED', 'NEEDS_INFO', 'EVALUATING', 'AIRPORT_ONLY', 'LANDSIDE_AVAILABLE', 'PLAN_SELECTED', 'EXECUTING',
  'RETURN_SOON', 'RETURN_NOW', 'RETURNING', 'AIRPORT_REENTERED', 'BOARDING', 'COMPLETED', 'DISRUPTED', 'CANCELLED', 'ABANDONED', 'EXPIRED'];

describe('the Trips layover card words', () => {
  it('every one of §4.1\'s seventeen LayoverState members has words; an unrecorded state says so', () => {
    assert.deepEqual(Object.keys(LAYOVER_STATE_WORDS).sort(), [...SPEC_STATES].sort());
    assert.equal(stateWords(null), 'Status not recorded');
    assert.equal(stateWords('DISRUPTED'), 'Flight changed — rechecking');
  });
  it('risk, with its number; missed says why when a flight is cancelled; unknown is never "on track"', () => {
    assert.equal(riskWords({ risk: 'at_risk', slackMinutes: -20, processMinutes: 165, reasons: [] }), "Tight connection — 20 min short of this airport's transfer buffer");
    assert.equal(riskWords({ risk: 'missed', slackMinutes: null, processMinutes: null, reasons: ['onward_cancelled'] }), 'Your onward flight is cancelled');
    assert.equal(riskWords({ risk: 'unknown', slackMinutes: null, processMinutes: null, reasons: [] }), 'Connection risk unknown — a time is missing');
  });
  it('gaps, bookings and unknowns in words', () => {
    assert.equal(gapWords(360), '6h 00m');
    assert.equal(gapWords(-30), '−0h 30m');
    assert.equal(gapWords(null), 'gap unknown');
    assert.match(bookingWords('separate_bookings'), /re-check bags/);
    assert.equal(unknownWords(['inbound_arrival_unknown', 'onward_departure_unknown']), 'when the arriving flight lands; when the next flight leaves');
  });
  it('a flight entry is checked for shape only; the times are each airport\'s own and are sent as typed', () => {
    const ok = { flight: 'BA 286', departureAirport: 'sfo', arrivalAirport: 'LHR', departureLocal: '2030-06-01 17:00', arrivalLocal: '2030-06-02T11:05' };
    assert.equal(flightEntryProblem(ok), null);
    assert.match(String(flightEntryProblem({ ...ok, flight: '286' })), /airline code/);
    assert.match(String(flightEntryProblem({ ...ok, arrivalAirport: 'SFO' })), /different airport/);
    assert.match(String(flightEntryProblem({ ...ok, departureLocal: '5pm' })), /local time/);
  });
  it('a typed time that is no time, or not one single time, at its airport is said and not sent', () => {
    const entry = { flight: 'BA286', departureAirport: 'lhr', arrivalAirport: 'JFK', departureLocal: '2027-06-01 17:00', arrivalLocal: '2027-06-01 20:05' };
    const zones = { departureZone: 'Europe/London', arrivalZone: 'America/New_York' };
    const said = (over: Partial<typeof entry>, z: Parameters<typeof flightEntryProblem>[1] = zones) => flightEntryProblem({ ...entry, ...over }, z);
    assert.equal(said({}), null);
    assert.equal(said({ departureLocal: '2027-06-31 17:00' }), '2027-06-31 is not a real date. Check the day and the month.');
    assert.equal(said({ arrivalLocal: '2027-06-01T24:30' }), '24:30 is not a time. Enter hours and minutes, for example 19:00.');
    assert.equal(said({ departureLocal: '2027-03-28 01:30' }), '2027-03-28 01:30 does not exist at LHR, because the clocks go forward then. Enter another time.');
    assert.equal(said({ departureLocal: '2027-10-31 01:30' }), '2027-10-31 01:30 comes twice at LHR, because the clocks go back then. We cannot tell which one you mean. Enter a time outside that hour.');
    assert.equal(said({ arrivalLocal: '2027-10-31 01:30' }), null, 'in New York that hour comes once that day');
    // Without the zone the server decides, but a date that is none is none anywhere.
    assert.equal(said({ departureLocal: '2027-10-31 01:30' }, {}), null);
    assert.match(String(said({ departureLocal: '2027-02-30 01:30' }, {})), /not a real date/);
  });
});

// ── the layover as part of the trip ──────────────────────────────────────────

const leg = (id: string, from: string | null, to: string | null, over: Partial<TripLeg> = {}): TripLeg => ({
  id, legType: 'flight', fromStageId: from && `st-${from}`, toStageId: to && `st-${to}`, fromLabel: from, toLabel: to, startsAt: null, endsAt: null, ...over,
});
const placed = (status: Placement['status'], arrivalLeg: TripLeg | null = null, departureLeg: TripLeg | null = null): Placement => ({ status, arrivalLeg, departureLeg, stageId: null });
const flight = (id: string, designator: string | null, over: Partial<TripFlight> = {}): TripFlight => ({
  id, designator, tripId: 't1', legId: null, createdBy: 'u1', departureAirport: 'SFO', arrivalAirport: 'LHR', scheduledDepartureAt: null, scheduledArrivalAt: null,
  departureTerminal: null, arrivalTerminal: null, departureGate: null, arrivalGate: null, status: 'unknown',
  bestKnownDeparture: { at: null, basis: 'unknown' }, bestKnownArrival: { at: null, basis: 'unknown' }, ...over,
});
const PAIR = { arrivalSegment: flight('in', 'BA286'), departureSegment: flight('out', 'BA1442') };

describe('where a layover sits, in words', () => {
  const [home, on] = [leg('l1', 'San Francisco', 'London'), leg('l2', 'London', 'Rome')];
  it('says each placement, and a leg only by what the server knows of it', () => {
    assert.equal(placementWords(placed('within_leg', home, home)), 'Part of this leg: San Francisco → London.');
    assert.equal(placementWords(placed('between_legs', home, on)), 'Between two legs: San Francisco → London and London → Rome.');
    assert.equal(placementWords(placed('one_leg', home)), 'Only the arriving flight is in a leg: San Francisco → London.');
    assert.equal(placementWords(placed('one_leg', null, on)), 'Only the next flight is in a leg: London → Rome.');
    assert.match(placementWords(placed('legs_disagree', on, home)), /do not meet: London → Rome and San Francisco → London/);
    assert.equal(placementWords(placed('no_leg')), 'Not part of a leg yet.');
    assert.match(placementWords(placed('flight_removed')), /was removed/);
    assert.equal(placementWords(placed('not_linked')), 'Not tied to a flight yet.');
    assert.match(placementWords(placed('unknown')), /could not check/);
    assert.equal(legName(leg('x', 'city', 'lodging')), 'City → Lodging', 'only the kind of stage is known');
    assert.equal(legName(leg('x', null, 'Rome', { legType: 'train' })), 'Train leg to Rome');
    assert.equal(legName(leg('x', null, null, { legType: 'something new' })), 'Leg');
  });

  it('offers no leg, each leg, and two legs that meet; never two that run backwards in time', () => {
    const labels = (legs: TripLeg[]) => legChoices(legs).map((c) => c.label);
    assert.deepEqual(labels([home, on]), ['Not part of a leg', 'San Francisco → London', 'London → Rome', 'Between San Francisco → London and London → Rome']);
    const there = leg('l1', 'Oslo', 'Rome', { startsAt: '2027-06-01T08:00:00Z' }), back = leg('l2', 'Rome', 'Oslo', { startsAt: '2027-06-08T08:00:00Z' });
    assert.deepEqual(labels([there, back]).slice(3), ['Between Oslo → Rome and Rome → Oslo']);
    assert.deepEqual(labels([leg('a', 'city', 'city', { toStageId: 'x', fromStageId: 'y' }), leg('b', 'city', 'city', { toStageId: 'z', fromStageId: 'w' })]).slice(1), ['City → City (1)', 'City → City (2)']);
    assert.deepEqual(labels([leg('a', 'Oslo', null), leg('b', null, 'Rome')]).length, 3, 'an end that is not known meets nothing');
  });

  it('one flight has the leg the server says, by the same words, and two legs are never offered for it', () => {
    const [none, first] = [oneFlight(flight('solo', 'U2123'), [home, on]), oneFlight({ ...flight('solo', 'U2123'), legId: 'l1' }, [home, on])];
    assert.deepEqual([none, first].map((of) => placementWords(of.placement!)), ['Not part of a leg yet.', 'Part of this leg: San Francisco → London.']);
    const choices = legChoices([home, on], false);
    assert.deepEqual(choices.map((c) => c.label), ['Not part of a leg', 'San Francisco → London', 'London → Rome']);
    assert.deepEqual([none, first].map((of) => choices.filter((c) => isChosen(c, of.placement!)).map((c) => c.label)), [['Not part of a leg'], ['San Francisco → London']]);
    // A leg that was added after the page read them: not "no leg", and nothing is marked.
    const later = oneFlight({ ...flight('solo', 'U2123'), legId: 'l9' }, [home, on]).placement!;
    assert.equal(placementWords(later), 'We could not check which leg this belongs to.');
    assert.ok(!choices.some((c) => isChosen(c, later)));
  });

  it('knows which choice holds now', () => {
    const [none, first, , both] = legChoices([home, on]);
    assert.ok(isChosen(first, placed('within_leg', home, home)) && !isChosen(none, placed('within_leg', home, home)));
    assert.ok(isChosen(both, placed('between_legs', home, on)));
    assert.ok(isChosen(none, placed('no_leg')));
    assert.ok(!legChoices([home, on]).some((c) => isChosen(c, placed('one_leg', home))), 'half in a leg is none of them');
    assert.ok(!isChosen(none, placed('unknown')), 'what could not be read is not "no leg"');
  });

  it('a title with only what is known', () => {
    assert.equal(layoverTitle({ city: 'London', iata: 'LHR' }, PAIR), 'Layover in London (LHR), between BA286 and BA1442');
    assert.equal(layoverTitle({ city: null, iata: 'LHR' }, null), 'Layover at LHR');
    assert.equal(layoverTitle({ city: 'London', iata: null }), 'Layover in London');
    assert.equal(layoverTitle({ city: null, iata: null }, { ...PAIR, departureSegment: flight('out', null) }), 'Your layover, after BA286');
  });

  it('a time is the airport\'s, or UTC that says so', () => {
    assert.equal(airportClock('2027-06-02T16:20:00Z', 'Europe/London', 'London'), 'Wed 2 Jun 2027, 5:20 PM (London time)');
    assert.equal(airportClock('2027-06-02T23:30:00Z', 'Asia/Tokyo', null), 'Thu 3 Jun 2027, 8:30 AM (local time)');
    assert.equal(airportClock('2027-06-02T16:20:00Z', null, 'London'), 'Wed 2 Jun 2027, 4:20 PM UTC');
    assert.equal(airportClock('2027-06-02T16:20:00Z', 'Nowhere/AtAll', 'London'), 'Wed 2 Jun 2027, 4:20 PM UTC');
    assert.equal(airportClock('not a time', 'Europe/London', 'London'), null);
    assert.equal(airportWallTime('2027-06-02T16:20:00Z', 'Europe/London'), '2027-06-02 17:20');
    assert.equal(airportWallTime('2027-06-02T16:20:00Z', null), '', 'never typed in for somebody in another zone');
  });

  it('leaves the day out when it is today at that airport, whatever day it is here', () => {
    const leaves = '2027-06-02T23:30:00Z'; // Thursday 08:30 in Tokyo
    assert.equal(airportClockToday(leaves, 'Asia/Tokyo', 'Tokyo', Date.parse('2027-06-02T16:00:00Z')), '8:30 AM (Tokyo time)');
    assert.equal(airportClockToday(leaves, 'Asia/Tokyo', 'Tokyo', Date.parse('2027-06-02T14:59:00Z')), 'Thu 3 Jun 2027, 8:30 AM (Tokyo time)');
    assert.equal(airportClockToday(leaves, null, null, Date.parse('2027-06-02T01:00:00Z')), '11:30 PM UTC');
    assert.equal(airportClockToday('not a time', 'Asia/Tokyo', 'Tokyo'), null);
    assert.deepEqual([airportHour(leaves, 'Asia/Tokyo'), airportHour(leaves, 'Nowhere/AtAll')], ['8:30 AM', '11:30 PM UTC']);
  });

  it('a change of times sends only what was changed; an empty field stays as it is', () => {
    const was = { departureLocal: '2027-06-01 17:00', arrivalLocal: '2027-06-02 11:05' };
    assert.deepEqual(flightTimesChange({ ...was, arrivalLocal: ' 2027-06-02T11:45 ' }, was), { ok: true, times: { arrivalLocal: '2027-06-02T11:45' } });
    assert.deepEqual(flightTimesChange({ departureLocal: '2027-06-01 18:00', arrivalLocal: '' }, was), { ok: true, times: { departureLocal: '2027-06-01T18:00' } });
    assert.match((flightTimesChange(was, was) as { problem: string }).problem, /Nothing is changed/);
    assert.match((flightTimesChange({ ...was, departureLocal: '6pm' }, was) as { problem: string }).problem, /YYYY-MM-DD HH:MM/);
  });

  it('a changed time is read on the clocks of its own airport; one that was not touched is not looked at', () => {
    const was = { departureLocal: '2027-10-31 01:30', arrivalLocal: '2027-10-31 11:05' };
    const at = { departureAirport: 'LHR', arrivalAirport: 'JFK', departureZone: 'Europe/London', arrivalZone: 'America/New_York' };
    assert.deepEqual(flightTimesChange({ ...was, arrivalLocal: '2027-10-31 01:30' }, was, at), { ok: true, times: { arrivalLocal: '2027-10-31T01:30' } });
    const problem = (typed: Partial<typeof was>) => (flightTimesChange({ ...was, ...typed }, was, at) as { problem?: string }).problem;
    assert.match(String(problem({ departureLocal: '2027-10-31 01:45' })), /^2027-10-31 01:45 comes twice at LHR/);
    assert.match(String(problem({ arrivalLocal: '2027-03-14 02:30' })), /^2027-03-14 02:30 does not exist at JFK/);
    assert.match(String(problem({ arrivalLocal: '2027-06-31 02:30' })), /^2027-06-31 is not a real date/);
  });

  it('speaks of the person\'s own layover only, and what could not be checked is not said as "none"', () => {
    assert.equal(timesSavedWords({ layovers: { updated: 0, notUpdated: 0 } }), 'Times saved.');
    assert.equal(timesSavedWords({ layovers: { updated: 1, notUpdated: 0 } }), 'Times saved. Your layover now has the new times.');
    assert.equal(timesSavedWords({ layovers: { updated: 0, notUpdated: 1 } }), 'Times saved. Your layover kept its old times. The new ones may leave no time between the flights. Open your layover to check.');
    assert.equal(timesSavedWords({ layovers: { updated: 0, notUpdated: 0 }, degradedReasons: ['layovers_unreadable'] }), 'Times saved. We could not check whether you have a layover on this flight.');
    assert.match(timesSavedWords({ layovers: { updated: 1 }, degradedReasons: ['older_estimate_kept'] }), /new times\. An earlier estimate/);
    assert.equal(timesSavedWords(null), 'Times saved.');
    assert.equal(flightRemovedWords('BA286', { layoversUnlinked: 0 }), 'BA286 was removed.');
    assert.equal(flightRemovedWords('BA286', { layoversUnlinked: 1 }), 'BA286 was removed. Your layover keeps its times but is no longer tied to the flight.');
    assert.equal(flightRemovedWords('BA286', { layoversUnlinked: 0, degradedReasons: ['layovers_unreadable'] }), 'BA286 was removed. We could not check whether you have a layover on it.');
  });

  it('one flight can end one layover of the person and begin the next: then it speaks of both, and never says two things about one', () => {
    assert.equal(timesSavedWords({ layovers: { updated: 1, notUpdated: 1 } }), 'Times saved. Not all your layovers on this flight have the new times. The new ones may leave no time between the flights. Open your layovers to check.');
    assert.equal(timesSavedWords({ layovers: { updated: 2, notUpdated: 0 } }), 'Times saved. Your layovers now have the new times.');
    assert.match(timesSavedWords({ layovers: { updated: 0, notUpdated: 2 } }), /^Times saved\. Your layovers on this flight kept their old times\./);
    assert.equal(flightRemovedWords('This flight', { layoversUnlinked: 2 }), 'This flight was removed. Your layovers keep their times but are no longer tied to the flight.');
    // Whatever the counts are, no sentence carries a number.
    for (const updated of [0, 1, 2, 3]) for (const notUpdated of [0, 1, 2, 3]) assert.doesNotMatch(timesSavedWords({ layovers: { updated, notUpdated } }), /\d/);
  });
});

describe('the trip around one layover', () => {
  const [ba286, ba1442, az123] = [flight('in', 'BA286'), flight('out', 'BA1442'), flight('az', 'AZ123')];
  const journey = (over: Partial<LayoverJourney> = {}): LayoverJourney => ({
    trip: { id: 't1', title: 'Rome' }, placement: placed('no_leg'), arrivalFlight: ba286, departureFlight: ba1442, candidates: [],
    agreement: {
      inSync: false, arrival: { flight: '2027-06-02T10:45:00Z', layover: '2027-06-02T10:05:00Z' }, departure: { flight: '2027-06-02T16:20:00Z', layover: '2027-06-02T16:20:00Z' },
    }, ...over,
  });

  it('names the ends that differ, and takes the times over from the same flights', () => {
    assert.deepEqual(timesApart(journey()), { arrival: { flight: '2027-06-02T10:45:00Z', layover: '2027-06-02T10:05:00Z' }, departure: null });
    assert.deepEqual(linkedAgain(journey()), { tripId: 't1', arrivalSegmentId: 'in', departureSegmentId: 'out' });
    assert.deepEqual(linkedAgain(journey({ departureFlight: null, agreement: { ...journey().agreement, departure: null } })), { tripId: 't1', arrivalSegmentId: 'in' });
  });

  it('offers that only where the server would take it', () => {
    assert.equal(linkedAgain(journey({ agreement: { ...journey().agreement, inSync: true } })), null);
    assert.equal(linkedAgain(journey({ trip: null })), null);
    assert.equal(linkedAgain(journey({ departureFlight: flight('out', 'BA1442', { status: 'cancelled' }) })), null);
    const missing = journey({ agreement: { inSync: false, arrival: { flight: null, layover: '2027-06-02T10:05:00Z' }, departure: null } });
    assert.equal(timesApart(missing).arrival?.flight, null);
    assert.equal(linkedAgain(missing), null, 'a flight without a time has none to give');
    const ends = { flight: '2027-06-02T16:20:00Z', layover: '2027-06-02T16:20:00Z' }, landing = (flight: string) => journey({ agreement: { inSync: false, arrival: { flight, layover: '2027-06-02T10:05:00Z' }, departure: ends } });
    assert.notEqual(linkedAgain(landing('2027-06-02T16:19:00Z')), null);
    for (const late of ['2027-06-02T16:20:00Z', '2027-06-02T20:40:00Z']) assert.equal(linkedAgain(landing(late)), null, 'no layover is left between them');
  });

  it('an offer names exactly its own flights, says which one it lets go, and is never the pair it has', () => {
    const same = { tripId: 't1', tripTitle: 'Rome', arrivalSegment: ba286, departureSegment: ba1442 }, other = { ...same, departureSegment: az123 }, single = { ...same, arrivalSegment: null, departureSegment: az123 };
    const j = journey({ candidates: [same, other, single] });
    assert.deepEqual(otherFlights(j), [other, single]);
    assert.deepEqual(candidateLink(single), { tripId: 't1', departureSegmentId: 'az' });
    assert.deepEqual(letGoBy(other, j).map((f) => f.id), ['out']);
    assert.deepEqual(letGoBy(single, j).map((f) => f.id), ['in', 'out']);
    assert.deepEqual(otherFlights(journey({ arrivalFlight: null, departureFlight: null, candidates: [same] })), [same]);
  });

  it('what only drops a flight it has already is no offer', () => {
    const only = { tripId: 't1', tripTitle: 'Rome', arrivalSegment: ba286, departureSegment: null }, last = { ...only, arrivalSegment: null, departureSegment: ba1442 };
    assert.deepEqual(otherFlights(journey({ candidates: [only, last] })), []);
    assert.deepEqual(otherFlights(journey({ departureFlight: null, candidates: [only, last] })), [last], 'the next flight is new to it');
  });
});

describe('what a layover must not miss about its flights', () => {
  const ZONE = 'Europe/London', NOW = Date.parse('2027-06-02T11:00:00Z'); // 12:00 there
  // A page that could not be loaded knows when the layover ends, and not when it began.
  const COUNTS: Parameters<typeof flightNews>[1] = { arrivalTime: '2027-06-02T10:05:00Z', departureTime: '2027-06-02T16:20:00Z' };
  const lands = (at: string | null, over: Partial<TripFlight> = {}): TripFlight => ({ ...flight('in', 'BA286'), bestKnownArrival: { at, basis: 'scheduled' }, ...over });
  const leaves = (at: string | null, over: Partial<TripFlight> = {}): TripFlight => ({ ...flight('out', 'BA560'), bestKnownDeparture: { at, basis: 'scheduled' }, ...over });
  const news = (arrival: TripFlight | null, departure: TripFlight | null, zone: string | null = ZONE, counts = COUNTS) => flightNews({ arrival, departure }, counts, zone, NOW);
  const ON_TIME = lands(COUNTS.arrivalTime);

  it('says nothing when they agree to the minute, or when nobody knows better', () => {
    assert.equal(news(ON_TIME, leaves('2027-06-02T16:20:20Z')), null);
    assert.equal(news(lands(null), leaves(null)), null);
    assert.equal(news(null, null), null);
    assert.equal(news(ON_TIME, leaves('2027-06-02T14:50:00Z'), ZONE, { arrivalTime: null, departureTime: null }), null);
    assert.equal(news(lands('2027-06-02T10:45:00Z', { status: 'diverted' }), leaves(COUNTS.departureTime)), null, 'a diverted flight does not land here at all');
  });

  it('the next flight: earlier is urgent, later is not, and the days are said only when they differ', () => {
    const said = (at: string, zone: string | null = ZONE) => { const n = news(ON_TIME, leaves(at), zone); return [n?.said, n?.urgent, n?.gone]; };
    assert.deepEqual(said('2027-06-02T14:50:00Z'), ['BA560 now leaves at 3:50 PM, not at 5:20 PM.', true, false]);
    // A later time is only what the trip says. It is never called the new one.
    assert.deepEqual(said('2027-06-02T17:05:00Z'), ['In your trip BA560 leaves at 6:05 PM. This layover counts with 5:20 PM.', false, false]);
    assert.deepEqual(said('2027-06-03T06:10:00Z'), ['In your trip BA560 leaves on Thu 3 Jun at 7:10 AM. This layover counts with Wed 2 Jun at 5:20 PM.', false, false]);
    assert.deepEqual(said('2027-06-02T10:50:00Z'), ['BA560 was due to leave at 11:50 AM, not at 5:20 PM.', true, true]);
    assert.deepEqual(said('2027-06-02T14:50:00Z', null), ['BA560 now leaves at 2:50 PM UTC, not at 4:20 PM UTC.', true, false], 'never on the phone\'s clock');
  });

  it('what the button says: the time itself when the trip has a later one, and "new" only for what is', () => {
    const use = (landing: string, leaving: string, zone: string | null = ZONE) => { const n = news(lands(landing), leaves(leaving), zone); return [n?.use, n?.later]; };
    const onTime = COUNTS.arrivalTime!, asCounted = COUNTS.departureTime!;
    assert.deepEqual(use(onTime, '2027-06-02T17:05:00Z'), ['Use 6:05 PM', true]);
    assert.deepEqual(use(onTime, '2027-06-03T06:10:00Z'), ['Use Thu 3 Jun at 7:10 AM', true]);
    assert.deepEqual(use(onTime, '2027-06-02T17:05:00Z', null), ['Use 5:05 PM UTC', true]);
    assert.deepEqual(use('2027-06-02T11:30:00Z', '2027-06-02T17:05:00Z'), ['Use the trip’s times', true]);
    assert.deepEqual(use(onTime, '2027-06-02T14:50:00Z'), ['Use the new time', false]);
    assert.deepEqual(use('2027-06-02T11:30:00Z', asCounted), ['Use the new time', false]);
  });

  it('a first flight that lands when the next one has left: the connection is missed, whichever of the two moved', () => {
    const said = (arrival: TripFlight | null, departure: TripFlight | null, counts = COUNTS, now = NOW) => { const n = flightNews({ arrival, departure }, counts, ZONE, now); return [n?.said, n?.missed, n?.urgent]; };
    assert.deepEqual(said(lands('2027-06-02T20:40:00Z'), leaves('2027-06-02T20:13:00Z'), { arrivalTime: COUNTS.arrivalTime, departureTime: '2027-06-02T20:13:00Z' }),
      ['BA286 now lands at 9:40 PM, after BA560 leaves at 9:13 PM. This connection is missed.', true, true]);
    assert.deepEqual(said(lands(COUNTS.departureTime), leaves(COUNTS.departureTime)), ['BA286 now lands at 5:20 PM, as BA560 leaves at 5:20 PM. This connection is missed.', true, true]);
    const early = Date.parse('2027-06-02T08:00:00Z');
    assert.deepEqual(said(ON_TIME, leaves('2027-06-02T09:50:00Z'), COUNTS, early), ['BA560 now leaves at 10:50 AM, before BA286 lands at 11:05 AM. This connection is missed.', true, true]);
    assert.deepEqual(said(null, leaves('2027-06-02T09:50:00Z'), COUNTS, early), ['BA560 now leaves at 10:50 AM, before your arriving flight lands at 11:05 AM. This connection is missed.', true, true]);
    assert.deepEqual(said(lands('2027-06-03T06:10:00Z'), null), ['BA286 now lands on Thu 3 Jun at 7:10 AM, after your next flight leaves on Wed 2 Jun at 5:20 PM. This connection is missed.', true, true]);
    assert.deepEqual(said(lands('2027-06-02T16:19:00Z'), leaves(COUNTS.departureTime)), ['BA286 now lands at 5:19 PM, not at 11:05 AM.', false, false]);
  });

  it('a cancelled next flight is all that counts; the arriving one is said after the next one', () => {
    const off = news(lands('2027-06-02T10:45:00Z'), leaves('2027-06-02T14:50:00Z', { status: 'cancelled' }));
    assert.deepEqual([off?.said, off?.urgent, off?.cancelled, off?.leaves], ['BA560 is cancelled in your trip.', true, true, false]);
    assert.equal(news(lands('2027-06-02T10:45:00Z'), leaves('2027-06-02T14:50:00Z'))?.said, 'BA560 now leaves at 3:50 PM, not at 5:20 PM. BA286 was due to land at 11:45 AM, not at 11:05 AM.');
    assert.equal(news(lands('2027-06-02T11:30:00Z', { designator: null }), leaves(COUNTS.departureTime))?.said, 'Your arriving flight now lands at 12:30 PM, not at 11:05 AM.');
    assert.equal(news(null, leaves(null, { status: 'cancelled', designator: null }))?.said, 'Your next flight is cancelled in your trip.');
  });

  it('the same news has the same key, however its times are written, and other news another', () => {
    const key = (at: string, counts = COUNTS) => news(ON_TIME, leaves(at), ZONE, counts)?.key;
    assert.equal(key('2027-06-02T14:50:00Z'), key('2027-06-02T14:50:00.000+00:00', { arrivalTime: null, departureTime: '2027-06-02T17:20:00+01:00' }));
    assert.notEqual(key('2027-06-02T14:50:00Z'), key('2027-06-02T14:55:00Z'));
  });
});

describe('on the wire', () => {
  let calls: { url: string; init?: RequestInit }[] = [];
  let respond: (url: string, init?: RequestInit) => Response = () => new Response('{}', { status: 200 });
  const realFetch = globalThis.fetch;
  const saved = { ...process.env };
  before(() => {
    process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://test.supabase.co';
    process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'test-anon-key';
    process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
    _setTestToken(async () => 'tok');
    globalThis.fetch = ((url: string, init?: RequestInit) => { calls.push({ url: String(url), init }); return Promise.resolve(respond(String(url), init)); }) as typeof fetch;
  });
  after(() => { globalThis.fetch = realFetch; _setTestToken(null); process.env = saved; });
  beforeEach(() => { calls = []; });
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  const said = () => calls.map((c) => [c.init?.method, c.url.replace('http://api.test/api', ''), c.init?.body === undefined ? undefined : JSON.parse(String(c.init.body)), (c.init?.headers as Record<string, string>)['Idempotency-Key']]);
  const wire = { key: 'in:out', airport: 'LHR', arrivalSegment: PAIR.arrivalSegment, departureSegment: PAIR.departureSegment };

  it('an older server leaves the new fields absent, and nothing is made up for them', async () => {
    respond = () => json({ ok: true, connections: [wire], degraded: false, degradedReasons: [] });
    const r = await fetchLayoverConnections('t1');
    assert.ok(r.state === 'ok');
    assert.deepEqual([r.data.legs, r.data.running, r.data.connections[0]!.placement], [undefined, undefined, undefined]);
    assert.equal(r.data.connections[0]!.airport, 'LHR');
  });

  it('reads the placement, the legs and the running layovers, and drops what has no shape', async () => {
    respond = () => json({
      connections: [{ ...wire, placement: { status: 'within_leg', arrivalLeg: leg('l1', 'Oslo', 'Rome'), departureLeg: { id: 7 }, stageId: null } }, { ...wire, key: 'b', placement: { status: 'a word from later' } }],
      legs: [leg('l1', 'Oslo', 'Rome'), null, { legType: 'flight' }], degraded: false, degradedReasons: [],
      running: [
        { sessionId: 's1', status: 'active', iata: 'LHR', city: 'London', arrivalTime: 'a', departureTime: 'd', timezone: null, connectionKey: 'in:out', handedOver: true }, { status: 'active' }, 'x',
        { sessionId: 's2', arrivalFlight: null, departureFlight: { id: 'out', designator: 'BA1442', bestKnownDeparture: { at: 'x', basis: 'estimated' } } },
      ],
    });
    const r = await fetchLayoverConnections('t1');
    assert.ok(r.state === 'ok');
    assert.equal(r.data.connections[0]!.placement?.arrivalLeg?.toLabel, 'Rome');
    assert.equal(r.data.connections[0]!.placement?.departureLeg, null);
    assert.equal(r.data.connections[1]!.placement?.status, 'unknown');
    assert.deepEqual(r.data.legs?.map((l) => l.id), ['l1']);
    assert.deepEqual(r.data.running?.map((x) => [x.sessionId, x.handedOver, x.placement.status]), [['s1', true, 'unknown'], ['s2', false, 'unknown']]);
    const [older, newer] = r.data.running!;
    assert.deepEqual([older!.arrivalFlight, older!.departureFlight], [undefined, undefined], 'an older server does not say, which is not "no flight"');
    assert.deepEqual([newer!.arrivalFlight, newer!.departureFlight?.designator, newer!.departureFlight?.bestKnownDeparture.at], [null, 'BA1442', 'x']);
  });

  it('a flight that is stored while the Safe Return timer could not be checked is in the trip, and the server says what is left to do', async () => {
    const message = 'This flight is saved. Your Safe Return timer could not be checked against it. If one is running, it may end too late. Go by the return time of your layover, and send this again in a moment.';
    const report = async () => { const w = await reportFlightDeparture('t1', 'out', '2027-06-02T14:50:00Z', 'Europe/London'); return [w.state, departureReportWords('BA1442', w)]; };
    const refused = { ok: false, error: 'degraded_unavailable', retryable: true, message };
    respond = () => json({ ...refused, outcome: { recorded: true, sessions: [{ safeReturnTimer: 'not_tightened' }] } }, 503);
    assert.deepEqual(await report(), ['done', message]);
    assert.equal((await recordTripFlightGate('t1', 'out', { departureGate: 'B4' })).state, 'done');
    respond = () => json({ ...refused, message: 'flight_unavailable', outcome: { recorded: true } }, 503);
    assert.deepEqual(await report(), ['done', 'Your trip has the new time. Your Safe Return timer could not be checked against it, so go by the return time of your layover.'], 'a code is not shown');
    // Only the server's word that it is stored makes it stored.
    for (const outcome of [undefined, { recorded: false }]) {
      respond = () => json({ ...refused, outcome }, 503);
      assert.deepEqual(await report(), ['unavailable', 'This layover has the new time. We could not confirm it for your trip, where BA1442 may still have the old one.']);
    }
    respond = () => json({ ok: true, outcome: { recorded: true } });
    assert.deepEqual(await report(), ['done', null]);
  });

  it('legs that could not be read are not a trip without legs, and not an airport that could not be read', async () => {
    respond = () => json({ connections: [], legs: [], running: [], degraded: true, degradedReasons: ['trip_legs_unreadable'] });
    const r = await fetchLayoverConnections('t1');
    assert.ok(r.state === 'ok');
    assert.equal(r.data.legs, null);
    assert.equal(airportsUnread(r.data), false);
    assert.equal(airportsUnread({ degraded: true, degradedReasons: ['trip_legs_unreadable', 'airport_profiles_unreadable'] }), true);
    assert.equal(airportsUnread({ degraded: true, degradedReasons: [] }), true, 'an older server gives no reason');
    respond = () => json({ connections: [], legs: [], running: [], degraded: true, degradedReasons: ['leg_labels_unreadable'] });
    const named = await fetchLayoverConnections('t1');
    assert.deepEqual(named.state === 'ok' && [named.data.legs, airportsUnread(named.data)], [[], false]);
  });

  it('one flight on its own is one request', async () => {
    respond = () => json({ ok: true, segment: {} });
    const solo = oneFlight(flight('solo', 'U2123'), []);
    const saved = await saveLeg('t1', solo, { arrivalLegId: 'l2', departureLegId: 'l2' }, 'k');
    assert.deepEqual(said(), [['PUT', '/trips/t1/flight-segments/solo/leg', { legId: 'l2' }, 'k:in']]);
    assert.equal(legSaveWords(saved, solo), 'Saved.');
  });

  it('a leg is written to both flights, each with its own part of one key', async () => {
    respond = () => json({ ok: true, segment: {} });
    assert.deepEqual(await saveLeg('t 1', PAIR, { arrivalLegId: 'l1', departureLegId: 'l2' }, 'k'), { state: 'saved' });
    assert.deepEqual(said(), [['PUT', '/trips/t%201/flight-segments/in/leg', { legId: 'l1' }, 'k:in'], ['PUT', '/trips/t%201/flight-segments/out/leg', { legId: 'l2' }, 'k:out']]);
    calls = [];
    await saveLeg('t1', PAIR, { arrivalLegId: null, departureLegId: null }, 'k2');
    assert.deepEqual(said().map((c) => c[2]), [{ legId: null }, { legId: null }]);
  });

  it('a first flight that is not saved stops there; a second one that is not says which one is saved', async () => {
    respond = () => json({ ok: false, error: 'not_found', message: 'No such leg on this trip' }, 404);
    const none = await saveLeg('t1', PAIR, { arrivalLegId: 'l1', departureLegId: 'l1' }, 'k');
    assert.equal(calls.length, 1);
    assert.deepEqual([none.state, legSaveWords(none, PAIR)], ['failed', 'No such leg on this trip']);
    respond = (url) => (url.includes('/out/') ? json({ ok: false, error: 'not_found', message: 'No such flight on this trip' }, 404) : json({ ok: true, segment: {} }));
    const half = await saveLeg('t1', PAIR, { arrivalLegId: 'l1', departureLegId: 'l1' }, 'k');
    assert.deepEqual([half.state, legSaveWords(half, PAIR)], ['partly', 'Only BA286 was saved. For BA1442 it was refused: No such flight on this trip']);
    assert.equal(legSaveWords({ state: 'partly', failed: { state: 'refused', status: 409, reason: 'TRIP_FLIGHT_STALE', detail: 'TRIP_FLIGHT_STALE' } }, PAIR), 'Only BA286 was saved. For BA1442 it was refused.', 'a code is not shown to anybody');
    respond = (url) => { if (url.includes('/out/')) throw new Error('offline'); return json({ ok: true, segment: {} }); };
    assert.match(legSaveWords(await saveLeg('t1', PAIR, { arrivalLegId: 'l1', departureLegId: 'l1' }, 'k'), PAIR), /^Only BA286 was saved\. We could not confirm BA1442/);
  });

  it('PATCH sends the changed time, DELETE sends no body, both with the key of the tap', async () => {
    respond = () => json({ ok: true, layovers: { updated: 1, notUpdated: 0 }, layoversUnlinked: 2 });
    const patched = await changeTripFlightTimes('t1', 'seg/1', { arrivalLocal: '2027-06-02T11:45' }, 'k-times');
    const removed = await removeTripFlight('t1', 'seg/1', 'k-gone');
    assert.deepEqual(said(), [['PATCH', '/trips/t1/flight-segments/seg%2F1', { arrivalLocal: '2027-06-02T11:45' }, 'k-times'], ['DELETE', '/trips/t1/flight-segments/seg%2F1', undefined, 'k-gone']]);
    assert.ok(patched.state === 'done' && patched.data.layovers?.updated === 1 && removed.state === 'done' && removed.data.layoversUnlinked === 2);
  });

  it('a journey is read field by field; an answer without a placement is not one', async () => {
    respond = () => json({ ok: true, placement: { status: 'flight_removed' }, candidates: [{ tripId: 't2', tripTitle: 'Rome', arrivalSegment: { id: 'in' }, departureSegment: null }, { tripId: 't2' }, 3] });
    const r = await fetchLayoverJourney('s 1');
    assert.equal(calls[0]!.url, 'http://api.test/api/airport/sessions/s%201/journey');
    assert.ok(r.state === 'ok');
    assert.deepEqual([r.data.trip, r.data.arrivalFlight, r.data.agreement, r.data.candidates.length], [null, null, { inSync: true, arrival: null, departure: null }, 1]);
    assert.deepEqual(r.data.candidates[0]!.arrivalSegment?.bestKnownArrival, { at: null, basis: 'unknown' });
    respond = () => json({ ok: true });
    assert.equal((await fetchLayoverJourney('s1')).state, 'unavailable');
    respond = () => json({ error: 'feature_disabled' }, 404);
    assert.equal((await fetchLayoverJourney('s1')).state, 'off');
    respond = () => new Response('<html>no such route</html>', { status: 404 });
    assert.deepEqual(await fetchLayoverJourney('s1'), { state: 'unavailable', detail: 'HTTP 404', status: 404 });
  });

  it('tying a layover sends the ids and nothing else; an answer that cannot be read is not a success', async () => {
    respond = () => json({ ok: true, trip: { id: 't1', title: 'Rome' }, placement: { status: 'no_leg' }, agreement: { inSync: true }, candidates: [] });
    const w = await tieLayoverToFlights('s1', { tripId: 't1', arrivalSegmentId: 'in', departureSegmentId: 'out' });
    assert.deepEqual(said().map((c) => c.slice(0, 3)), [['POST', '/airport/sessions/s1/journey', { tripId: 't1', arrivalSegmentId: 'in', departureSegmentId: 'out' }]]);
    assert.ok(w.state === 'done' && w.data.trip?.title === 'Rome');
    respond = () => json({ ok: true });
    assert.equal((await tieLayoverToFlights('s1', { tripId: 't1', arrivalSegmentId: 'in' })).state, 'unavailable');
    respond = () => json({ ok: false, error: 'conflict', reason: 'pair_in_use', message: 'You already have a layover for these two flights.' }, 409);
    assert.deepEqual(await tieLayoverToFlights('s1', { tripId: 't1', arrivalSegmentId: 'in' }), { state: 'refused', status: 409, reason: 'pair_in_use', detail: 'You already have a layover for these two flights.' });
  });

  it('taking a layover out of its trip sends no body, and answers with what it can be tied to again', async () => {
    respond = () => json({ ok: true, trip: null, placement: { status: 'not_linked' }, agreement: { inSync: true }, candidates: [{ tripId: 't1', tripTitle: 'Rome', arrivalSegment: { id: 'in' }, departureSegment: { id: 'out' } }] });
    const w = await takeLayoverOutOfTrip('s 1');
    assert.deepEqual(said().map((c) => c.slice(0, 3)), [['DELETE', '/airport/sessions/s%201/journey', undefined]]);
    assert.ok(w.state === 'done' && w.data.trip === null && w.data.candidates.length === 1);
  });
});
