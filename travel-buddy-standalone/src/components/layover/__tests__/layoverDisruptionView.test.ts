/**
 * census-layover L148 (round 2) — which disruption state the layover screen
 * shows, and from whose memory. The pure rule under LayoverDisruptionCard.
 *
 *   1. the overview member is read defensively: absent ≠ unknown ≠ default;
 *   2. the SERVER's memory wins over this phone's copy whenever it is known;
 *   3. the phone's copy is a fallback for an unknown (or unsent) server memory only;
 *   4. a press in this mount keeps its richer answer until a LATER ledger row in
 *      a DIFFERENT state arrives — never because of a stale or catching-up read.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { chooseDisruptionView, flightCalledOff, flightNews, flightRecord, flightRunsLate, laterReport, ledgerRecordedAt, overviewDisruptionOf, serverUnknownSentence } from '../layoverDisruptionView.ts';
import type { DisruptionAnswer } from '../../../services/layoverDisruption.ts';

const NO_HELP = {
  rebooking: { available: false, reason: 'no_airline_integration' },
  airlineContact: { available: false, reason: 'no_airline_directory' },
  airportHelp: { available: false, reason: 'no_airport_help_directory' },
};

function member(state: string, recordedAt: string | null, source: 'ledger' | 'default' = 'ledger') {
  return { status: 'known', state, source, reportedBy: source === 'ledger' ? 'traveller' : null, recordedAt, baselineDepartureTime: null, recovery: { recoveryNeeded: state === 'CANCELLED', ...NO_HELP } };
}

function answer(state: string, previousState = 'CONNECTION'): DisruptionAnswer {
  return {
    source: 'traveller', previousState, previousStateSource: 'ledger', state,
    event: { kind: 'cancellation', delayMinutes: null }, baselineDepartureTime: null, stateRecorded: true,
    recompute: null, recovery: null, safeReturn: null, certification: null,
  };
}

const T1 = '2026-10-18T10:00:00.000Z';
const T2 = '2026-10-18T10:05:00.000Z';
const T3 = '2026-10-18T10:09:00.000Z';

test('1a. the member: absent is null (an older server), anything unreadable is UNKNOWN, never "nothing reported"', () => {
  assert.equal(overviewDisruptionOf(undefined), null);
  assert.equal(overviewDisruptionOf(null), null);
  for (const bad of ['CANCELLED', 42, [], { status: 'known' }, { status: 'known', state: 'CANCELLED', source: 'feed' }, { status: 'maybe' }]) {
    assert.deepEqual(overviewDisruptionOf(bad), { status: 'unknown', reason: 'malformed', message: null }, JSON.stringify(bad));
  }
  assert.deepEqual(overviewDisruptionOf({ status: 'unknown', reason: 'ledger_unreadable', message: 'Could not read.' }), { status: 'unknown', reason: 'ledger_unreadable', message: 'Could not read.' });
});

test('1b. a known member keeps the server\'s state verbatim (an unknown code too) and only a literal `true` is help', () => {
  const m = overviewDisruptionOf({ ...member('HOLDING_PATTERN', T1), recovery: { recoveryNeeded: true, rebooking: { available: 'yes' } } });
  assert.equal(m?.status, 'known');
  if (m?.status !== 'known') return;
  assert.equal(m.state, 'HOLDING_PATTERN');
  assert.equal(m.recordedAt, T1);
  assert.equal(m.recovery?.rebooking.available, false);
  assert.equal(ledgerRecordedAt(m), T1);
  assert.equal(ledgerRecordedAt(overviewDisruptionOf(member('CONNECTION', null, 'default'))), null);
});

test('2. the SERVER\'s memory wins over this phone\'s copy, even when they disagree', () => {
  const v = chooseDisruptionView(overviewDisruptionOf(member('REBOOKING', T2)), answer('CANCELLED'), 'phone', null);
  assert.equal(v.from, 'server');
  assert.equal(v.from === 'server' && v.member.state, 'REBOOKING');
});

test('2b. the server says NOTHING was reported: nothing is shown — not this phone\'s copy', () => {
  const v = chooseDisruptionView(overviewDisruptionOf(member('CONNECTION', null, 'default')), answer('CANCELLED'), 'phone', null);
  assert.deepEqual(v, { from: 'none', serverUnknown: false });
});

test('3. the phone\'s copy is shown ONLY when the server\'s memory is unknown (said so) or was not sent', () => {
  const unknown = chooseDisruptionView(overviewDisruptionOf({ status: 'unknown', reason: 'ledger_unreadable' }), answer('CANCELLED'), 'phone', null);
  assert.equal(unknown.from, 'phone');
  assert.equal(unknown.serverUnknown, true);
  const unsent = chooseDisruptionView(null, answer('CANCELLED'), 'phone', null);
  assert.equal(unsent.from, 'phone');
  assert.equal(unsent.serverUnknown, false);
  const nothing = chooseDisruptionView(overviewDisruptionOf({ status: 'unknown', reason: 'ledger_unreadable' }), null, null, null);
  assert.deepEqual(nothing, { from: 'none', serverUnknown: true });
});

test('4a. a press keeps its answer while the overview still shows the row it showed at the press, or catches up to the same state', () => {
  const stale = chooseDisruptionView(overviewDisruptionOf(member('DELAYED', T1)), answer('CANCELLED', 'DELAYED'), 'press', T1);
  assert.equal(stale.from, 'press');
  const caughtUp = chooseDisruptionView(overviewDisruptionOf(member('CANCELLED', T2)), answer('CANCELLED', 'DELAYED'), 'press', T1);
  assert.equal(caughtUp.from, 'press');
  const defaultRead = chooseDisruptionView(overviewDisruptionOf(member('CONNECTION', null, 'default')), answer('CANCELLED'), 'press', null);
  assert.equal(defaultRead.from, 'press');
});

test('4b. a LATER row in a DIFFERENT state (another device reported after this press) takes over', () => {
  const v = chooseDisruptionView(overviewDisruptionOf(member('REBOOKING', T3)), answer('CANCELLED', 'DELAYED'), 'press', T1);
  assert.equal(v.from, 'server');
  // …and the first row after a press made with nothing recorded counts as later.
  const fromNothing = chooseDisruptionView(overviewDisruptionOf(member('REBOOKING', T3)), answer('CANCELLED'), 'press', null);
  assert.equal(fromNothing.from, 'server');
});

test('4c. an OLDER row in a different state (a read already in flight at the press) never overwrites the press', () => {
  const v = chooseDisruptionView(overviewDisruptionOf(member('DELAYED', T1)), answer('CANCELLED', 'DELAYED'), 'press', T2);
  assert.equal(v.from, 'press');
  const unreadable = chooseDisruptionView(overviewDisruptionOf(member('DELAYED', 'not-a-time')), answer('CANCELLED', 'DELAYED'), 'press', T2);
  assert.equal(unreadable.from, 'press');
});

test('5. the unknown sentence is the server\'s when it sent one, and never says nothing was reported', () => {
  assert.equal(serverUnknownSentence(overviewDisruptionOf({ status: 'unknown', reason: 'ledger_unreadable', message: 'Server words.' })), 'Server words.');
  const own = serverUnknownSentence(overviewDisruptionOf({ status: 'unknown', reason: 'malformed' }));
  assert.match(own, /could not read this flight.s disruption history/);
  assert.doesNotMatch(own, /no (delay|disruption)|nothing (was|has been) reported|on time/i);
});

// ── The short way to "Your flight", near the flight times ────────────────────

const clock = (iso: string) => `[${iso.slice(11, 16)}]`;

test('the short way asks only while nothing is recorded, and names what is', () => {
  const none = flightNews(overviewDisruptionOf(member('CONNECTION', null, 'default')), clock);
  assert.deepEqual(none, { title: 'Has your flight changed?', detail: 'Delayed, moved or cancelled', recorded: false });
  assert.deepEqual(flightNews(null, clock), none); // an older server says nothing about it
  const titles = new Set<string>();
  for (const state of ['CONNECTION', 'DELAYED', 'SEVERE_DELAY', 'OVERNIGHT', 'CANCELLED', 'REBOOKING', 'RECOVERY', 'SOMETHING_NEW']) {
    const said = flightNews(overviewDisruptionOf(member(state, T1)), clock);
    assert.equal(said.recorded, true, state);
    assert.match(said.title, /recorded.* at \[10:00\]$/, state);
    assert.doesNotMatch(said.title, /\?|_|[A-Z]{3}/, state);
    titles.add(said.title);
  }
  assert.equal(titles.size, 8);
  assert.equal(flightNews(overviewDisruptionOf(member('DELAYED', null)), clock).title, 'Delay recorded'); // no time, and none made up
});

test('reports that could not be read are not passed over', () => {
  for (const broken of [{ status: 'unknown', reason: 'ledger_unreadable' }, 'x']) {
    const said = flightNews(overviewDisruptionOf(broken), clock);
    assert.equal(said.detail, 'We could not read earlier reports');
    assert.equal(said.recorded, false);
  }
});

test('called off: recorded as cancelled, and no new flight since', () => {
  const off = (state: string) => flightCalledOff(overviewDisruptionOf(member(state, T1)));
  assert.deepEqual(['CANCELLED', 'REBOOKING'].map(off), [true, true]);
  assert.deepEqual(['CONNECTION', 'DELAYED', 'SEVERE_DELAY', 'OVERNIGHT', 'RECOVERY'].map(off), [false, false, false, false, false]);
  assert.equal(flightCalledOff(null), false);
  assert.equal(flightCalledOff(overviewDisruptionOf({ status: 'unknown', reason: 'x' })), false);
  // What Trips recorded for the flight of somebody who is back counts too, unless a new flight has been confirmed here.
  const trips = (status: string) => ({ state: 'reentered', flight: { state: 'observed', flight: { status } } });
  assert.equal(flightCalledOff(null, trips('cancelled')), true);
  assert.equal(flightCalledOff(null, trips('delayed')), false);
  assert.equal(flightCalledOff(overviewDisruptionOf(member('RECOVERY', T1)), trips('cancelled')), false);
  assert.equal(flightCalledOff(null, { state: 'reentered', flight: { state: 'not_linked' } }), false);
});

test('running late: a recorded delay, or a later hour that Trips expects', () => {
  const NOW = Date.parse(T1), late = (state: string) => flightRunsLate(overviewDisruptionOf(member(state, T1)), null, NOW, T1);
  assert.deepEqual(['DELAYED', 'SEVERE_DELAY', 'OVERNIGHT'].map(late), [true, true, true]);
  assert.deepEqual(['CONNECTION', 'CANCELLED', 'REBOOKING', 'RECOVERY'].map(late), [false, false, false, false]);
  assert.equal(flightRunsLate(overviewDisruptionOf(member('CONNECTION', null, 'default')), undefined, NOW, T1), false);
  assert.equal(flightRunsLate(overviewDisruptionOf({ status: 'unknown', reason: 'x' }), null, NOW, T1), null); // nobody can tell, and that is not "no delay"
  const trips = (estimatedDepartureAt: string | null) => flightRunsLate(null, { state: 'reentered', flight: { state: 'observed', flight: { estimatedDepartureAt } } }, NOW, T1);
  assert.equal(trips(new Date(NOW + 60_000).toISOString()), true);
  assert.equal(trips(new Date(NOW - 60_000).toISOString()), false);
  assert.equal(trips(null), false);
});

test('a delay warns for as long as it can last, and not of a flight from days ago', () => {
  const HOUR = 3_600_000, since = (state: string, hours: number, baselineDepartureTime: string | null = null, departureTime = T1) =>
    flightRunsLate(overviewDisruptionOf(state === 'unknown' ? { status: 'unknown', reason: 'x' } : { ...member(state, T1), baselineDepartureTime }), null, Date.parse(T1) + hours * HOUR, departureTime);
  for (const [state, hours] of [['DELAYED', 3], ['SEVERE_DELAY', 8], ['OVERNIGHT', 72]] as const) {
    assert.equal(since(state, hours - 0.1), true, state);
    assert.equal(since(state, hours), false, state);
  }
  assert.equal(since('unknown', 71), null);
  assert.equal(since('unknown', 72), false);
  // The delay was given as a new time: the hour has moved, and the longest delay still counts from the first one.
  const moved = new Date(Date.parse(T1) + 2 * HOUR).toISOString();
  assert.equal(since('DELAYED', 2.5, T1, moved), true);
  assert.equal(since('DELAYED', 3.5, T1, moved), false);
  assert.equal(since('DELAYED', 1, 'gibberish'), true);
});

test('what is recorded about the flight: which hour still stands, and which is the old one', () => {
  const NOW = Date.parse(T1), LATER = new Date(NOW + 3_600_000).toISOString();
  const at = (state: string | null, baselineDepartureTime: string | null, reentry: any = null) => flightRecord({
    disruption: state === null ? null : overviewDisruptionOf(state === 'unknown' ? { status: 'unknown', reason: 'x' } : { ...member(state, T1), baselineDepartureTime }), reentry, departureTime: LATER, nowMs: NOW,
  });
  assert.deepEqual(at(null, null), { off: false, late: false, renewed: false, gone: false, sure: true });
  assert.deepEqual(at('DELAYED', LATER), { off: false, late: true, renewed: false, gone: false, sure: false }); // given in minutes: the hour stayed
  assert.equal(at('DELAYED', T1).sure, true); // given as a new time
  assert.equal(at('CONNECTION', T1).sure, false); // on schedule, and the hour is still the one of the delay
  assert.equal(at('CONNECTION', LATER).sure, true);
  assert.equal(at('CONNECTION', null).sure, true);
  assert.equal(at('DELAYED', null).sure, true); // an older server does not say
  assert.deepEqual(at('RECOVERY', LATER), { off: false, late: false, renewed: true, gone: false, sure: false });
  assert.deepEqual(at('RECOVERY', T1), { off: false, late: false, renewed: false, gone: false, sure: false }); // moved once, and nobody knows whether for the new flight
  assert.equal(at('CANCELLED', LATER).off, true);
  assert.equal(at('unknown', null).late, null);
  const trips = (status: string, estimatedDepartureAt: string | null) => ({ state: 'reentered', flight: { state: 'observed', flight: { status, estimatedDepartureAt } } });
  assert.equal(at(null, null, trips('delayed', new Date(NOW + 2 * 3_600_000).toISOString())).sure, false); // two hours for one flight
  assert.equal(at(null, null, trips('scheduled', LATER)).sure, true);
  assert.equal(at(null, null, trips('departed', null)).gone, true);
});

test('the short way says which hours do not know the report, and what the trip has recorded', () => {
  const said = (m: any, reentry: any = null, departureTime = T1) => flightNews(overviewDisruptionOf(m), clock, { reentry, departureTime });
  const from = (state: string, baselineDepartureTime: string | null) => ({ ...member(state, T1), baselineDepartureTime });
  assert.equal(said(from('DELAYED', T1)).detail, 'Not in the times above yet');
  assert.equal(said(from('DELAYED', T2)).detail, 'See it or change it');
  assert.equal(said(from('CANCELLED', T1)).detail, 'Talk to your airline, and report a new flight here');
  assert.equal(said(from('REBOOKING', T1)).detail, 'Report here when your new flight is confirmed');
  assert.equal(said(from('RECOVERY', T1)).detail, 'The times above are from your old flight. Enter the new time');
  assert.equal(said(from('RECOVERY', T2)).detail, 'Check that the times above are the new ones');
  const trips = (status: string) => ({ state: 'reentered', flight: { state: 'observed', flight: { status } } });
  const none = member('CONNECTION', null, 'default');
  assert.deepEqual(said(none, trips('cancelled')), { title: 'Your trip has this flight as cancelled', detail: 'Report it here too', recorded: true });
  assert.equal(said(none, trips('delayed')).title, 'Your trip has this flight as delayed');
  assert.equal(said({ status: 'unknown', reason: 'x' }, trips('cancelled')).detail, 'We could not read earlier reports');
  assert.match(said(from('DELAYED', T1), trips('cancelled')).title, /cancelled/); // the card above says so too
  assert.match(said(from('RECOVERY', T1), trips('cancelled')).title, /^New flight recorded/);
  assert.match(said(from('DELAYED', T1), trips('delayed')).title, /^Delay recorded/);
  assert.equal(said(none, trips('scheduled')).title, 'Has your flight changed?');
});

test('on schedule with another hour than the first one asks for a look, and no new time is asked for where none can be entered', () => {
  const clock = () => '9:00', FIRST = '2027-01-01T15:00:00.000Z', MOVED = '2027-01-01T18:00:00.000Z';
  const said = (state: string, departureTime: string, clockKnown?: boolean) => flightNews(overviewDisruptionOf({ status: 'known', state, source: 'ledger', reportedBy: 'traveller', recordedAt: FIRST, baselineDepartureTime: FIRST, recovery: null }), clock, { reentry: null, departureTime, clockKnown }).detail;
  assert.equal(said('CONNECTION', MOVED), 'Check that the times above are right');
  assert.equal(said('CONNECTION', FIRST), 'See it or change it');
  assert.equal(said('RECOVERY', FIRST), 'The times above are from your old flight. Enter the new time');
  assert.equal(said('RECOVERY', FIRST, false), 'The times above are from your old flight.');
});

test('a report that the page did not have at the press is a later one', () => {
  const T1 = '2027-01-01T05:00:00.000Z', T2 = '2027-01-01T05:10:00.000Z';
  const page = (recordedAt: string | null, source = 'ledger') => overviewDisruptionOf({ status: 'known', state: 'DELAYED', source, reportedBy: 'traveller', recordedAt, recovery: null });
  assert.equal(laterReport(page(T2), T1), true);
  assert.equal(laterReport(page(T1), null), true);
  for (const none of [page(T1), page(null), page(T2, 'default'), null, overviewDisruptionOf({ status: 'unknown' })]) assert.equal(laterReport(none, T1), false);
});
