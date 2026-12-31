/**
 * The person's own layovers on the trip page: which one, where in the journey, what to act on first, and the way in.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { TripRunningLayover } from '../TripRunningLayover.tsx';
import { brand } from '../../../../theme/brand.ts';
import type { TripLayovers } from '../useTripLayovers.ts';
import * as page from './pageFocus.ts';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { push: (...a: unknown[]) => mockPush(...a) },
  useFocusEffect: (effect: () => void) => jest.requireActual('./pageFocus.ts').useFocusEffect(effect),
}));
const NOW = Date.parse('2027-06-02T11:00:00Z'); // 12:00 in London
let clock: jest.SpyInstance;
beforeEach(() => { mockPush.mockClear(); clock = jest.spyOn(Date, 'now').mockReturnValue(NOW); });
afterEach(() => { clock.mockRestore(); });

const leg = (id: string, fromLabel: string, toLabel: string) => ({ id, legType: 'flight', fromStageId: null, toStageId: null, fromLabel, toLabel, startsAt: null, endsAt: null });
const none = { status: 'no_leg', arrivalLeg: null, departureLeg: null, stageId: null };
const LANDS = '2027-06-02T10:05:00Z', LEAVES = '2027-06-02T16:20:00Z';
const running = (over: Record<string, unknown> = {}) => ({
  sessionId: 's1', status: 'active', state: 'DETECTED', iata: 'LHR', city: 'London', arrivalTime: LANDS, departureTime: LEAVES,
  timezone: 'Europe/London', connectionKey: 'in:out', placement: none, handedOver: true, ...over,
});
const at = (iso: string) => ({ at: iso, basis: 'scheduled' });
const connection = ({ leaves = LEAVES, status = 'unknown', risk = 'on_track', slackMinutes = 100, reasons = [] as string[] } = {}) => ({
  key: 'in:out', missedConnection: { risk, slackMinutes, processMinutes: 165, reasons },
  arrivalSegment: { id: 'in', designator: 'BA286', status: 'unknown', bestKnownArrival: at(LANDS), bestKnownDeparture: at(LANDS) },
  departureSegment: { id: 'out', designator: 'BA560', status, bestKnownDeparture: at(leaves), bestKnownArrival: at(leaves) },
});
const layovers = (read: unknown, stale = false): TripLayovers => ({ read: read as TripLayovers['read'], stale, refresh: jest.fn(), retry: jest.fn() });
const ok = (list: unknown[] | undefined, c = connection(), stale = false) => layovers({ state: 'ok', data: { connections: [c], degraded: false, degradedReasons: [], running: list } }, stale);
/** Both places of the page: under its head, and under the Today card. */
const both = (state: TripLayovers) => <><TripRunningLayover layovers={state} part="now" /><TripRunningLayover layovers={state} part="ahead" /></>;
/** Each text of the page as it is read out, one after the other: a text inside a text belongs to it, and a line break is a space. */
const words = (n: any): string[] => { const all = (x: any): string => (typeof x === 'string' ? x : Array.isArray(x) ? x.map(all).join('') : x ? all(x.children ?? []) : ''); return !n || typeof n === 'string' ? [] : Array.isArray(n) ? n.flatMap(words) : n.type === 'Text' ? [all(n).replace(/\s+/g, ' ').trim()] : words(n.children ?? []); };
const shown = () => words(screen.toJSON());

it.each([
  ['nothing has been read yet', layovers(undefined)],
  ['the feature is off', layovers({ state: 'off' })],
  ['the read failed: the connections card says so, once', layovers({ state: 'unavailable', detail: 'HTTP 503' })],
  ['no layover is running', ok([])],
  ['an older server says nothing about it', ok(undefined)],
])('draws nothing when %s', async (_, state) => {
  await render(both(state));
  expect(screen.toJSON()).toBeNull();
});

it('the one the person is in: which, between which flights, when the next one leaves there, and the way in', async () => {
  await render(both(ok([running()])));
  expect(shown()).toEqual(['Layover in London (LHR) Between BA286 and BA560', 'Next flight leaves 5:20 PM (London time)', 'Open layover']);
  await fireEvent.press(screen.getByRole('button', { name: 'Open layover: Layover in London (LHR), between BA286 and BA560' }));
  expect(mockPush).toHaveBeenCalledWith('/layover/s1');
});

it('one that has not begun has its place further down, with its start and with the days', async () => {
  await render(both(ok([running({ handedOver: false, arrivalTime: '2027-06-04T10:05:00Z', departureTime: '2027-06-04T16:20:00Z', connectionKey: null })])));
  expect(screen.queryByTestId('trip-running-layover-now')).toBeNull();
  expect(within(screen.getByTestId('trip-running-layover-ahead')).getByText('Starts Fri 4 Jun 2027, 11:05 AM (London time)')).toBeTruthy();
  expect(screen.getByText('Next flight leaves Fri 4 Jun 2027, 5:20 PM (London time)')).toBeTruthy();
});

it('several: each in its place and none twice, the ones ahead in the order they begin', async () => {
  const on = (sessionId: string, iata: string, day: string, over = {}) => running({ sessionId, iata, city: null, connectionKey: null, handedOver: false, arrivalTime: `2027-06-${day}T10:00:00Z`, ...over });
  await render(both(ok([on('c', 'CDG', '20'), on('b', 'FRA', '10'), on('a', 'LHR', '02', { handedOver: true })])));
  const titles = (part: string) => within(screen.getByTestId(`trip-running-layover-${part}`)).getAllByText(/^Layover at/).map((x) => [x.props.children].flat()[0]);
  expect([titles('now'), titles('ahead')]).toEqual([['Layover at LHR'], ['Layover at FRA', 'Layover at CDG']]);
});

it('names the leg, or the two legs it lies between, and nothing when it has none', async () => {
  const [a, b] = [leg('1', 'San Francisco', 'London'), leg('2', 'London', 'Rome')];
  const view = await render(both(ok([running({ placement: { status: 'within_leg', arrivalLeg: a, departureLeg: a, stageId: null } })])));
  expect(screen.getByText('Part of this leg: San Francisco → London.')).toBeTruthy();
  await view.rerender(both(ok([running({ placement: { status: 'between_legs', arrivalLeg: a, departureLeg: b, stageId: 'x' } })])));
  expect(screen.getByText('Between two legs: San Francisco → London and London → Rome.')).toBeTruthy();
  for (const status of ['no_leg', 'unknown', 'not_linked']) {
    await view.rerender(both(ok([running({ placement: { ...none, status } })])));
    expect(screen.queryByTestId('trip-running-layover-leg-s1')).toBeNull();
  }
});

it('one typed by hand is there too, without flights and with UTC said when the airport\'s zone is not known', async () => {
  await render(both(ok([running({ connectionKey: null, city: null, timezone: null, placement: { ...none, status: 'not_linked' } })])));
  expect(shown().slice(0, 2)).toEqual(['Layover at LHR', 'Next flight leaves 4:20 PM UTC']);
});

describe('what to act on comes right after the name', () => {
  const NEXT = 'Next flight leaves 5:20 PM (London time)';
  /** What stands between the name and the button. */
  const said = async (over: Record<string, unknown>, c?: ReturnType<typeof connection>) => { const v = await render(both(ok([running(over)], c))); const all = shown().slice(1, -1); await v.unmount(); return all; };

  it.each([
    ['RETURN_SOON', 'Head back soon'], ['RETURN_NOW', 'Head back now'], ['RETURNING', 'Returning to the airport'], ['BOARDING', 'Boarding'], ['DISRUPTED', 'Flight changed Rechecking'],
  ])('the state %s', async (state, text) => {
    expect(await said({ state })).toEqual([text, NEXT]);
  });

  it('a cancelled next flight: with its name when it is known, once, and without a time it still leaves at', async () => {
    expect(await said({ state: 'CANCELLED' }, connection({ status: 'cancelled', risk: 'missed', reasons: ['onward_cancelled'] }))).toEqual(['BA560 is cancelled in your trip.']);
    expect(await said({ state: 'CANCELLED', connectionKey: null })).toEqual(['Flight cancelled']);
  });

  it('a flight that has another time than the layover counts with replaces the old time', async () => {
    expect(await said({}, connection({ leaves: '2027-06-02T14:50:00Z' }))).toEqual(['BA560 now leaves at 3:50 PM, not at 5:20 PM.']);
    expect(await said({}, connection({ leaves: '2027-06-02T17:05:00Z' }))).toEqual(['In your trip BA560 leaves at 6:05 PM. This layover counts with 5:20 PM.']);
  });

  it('a connection that is tight or missed, with its number', async () => {
    expect(await said({}, connection({ risk: 'at_risk', slackMinutes: -20 }))).toEqual(["Tight connection 20 min short of this airport's transfer buffer", NEXT]);
    expect(await said({}, connection({ risk: 'missed', reasons: ['inbound_lands_after_onward_cutoff'] }))).toEqual(['On the latest times, this connection is missed', NEXT]);
  });

  it('several things: what to do now, then the flight, then the connection', async () => {
    expect(await said({ state: 'RETURN_NOW' }, connection({ leaves: '2027-06-02T14:50:00Z', risk: 'at_risk', slackMinutes: -20 })))
      .toEqual(['Head back now', 'BA560 now leaves at 3:50 PM, not at 5:20 PM.', "Tight connection 20 min short of this airport's transfer buffer"]);
  });

  it('nothing for a layover that goes well, or whose connection cannot be judged', async () => {
    for (const state of ['DETECTED', 'LANDSIDE_AVAILABLE', 'EXECUTING', null]) expect(await said({ state }, connection({ risk: 'unknown' }))).toEqual([NEXT]);
  });
});

describe('the flights it is tied to come with it, also when there is only one', () => {
  const first = (lands = LANDS, status = 'unknown') => ({ ...connection().arrivalSegment, status, bestKnownArrival: at(lands) });
  const next = (leaves = LEAVES, status = 'unknown') => ({ ...connection().departureSegment, status, bestKnownDeparture: at(leaves) });
  /** Everything on the card but its button. Nothing in the trip's connections is about this layover. */
  const card = async (over: Record<string, unknown>, state = ok([running({ connectionKey: null, ...over })])) => { const v = await render(both(state)); const all = shown().slice(0, -1); await v.unmount(); return all; };

  it('only the next one: named, and what happened to it is said, in place of the time it no longer leaves at', async () => {
    const only = { arrivalFlight: null };
    expect(await card({ ...only, departureFlight: next() })).toEqual(['Layover in London (LHR) Before BA560', 'Next flight leaves 5:20 PM (London time)']);
    expect(await card({ ...only, departureFlight: next('2027-06-02T14:50:00Z') })).toEqual(['Layover in London (LHR) Before BA560', 'BA560 now leaves at 3:50 PM, not at 5:20 PM.']);
    expect(await card({ ...only, departureFlight: next(LEAVES, 'cancelled') })).toEqual(['Layover in London (LHR) Before BA560', 'BA560 is cancelled in your trip.']);
  });

  it('only the arriving one: its new time, that it is cancelled, and that it lands too late', async () => {
    const only = { departureFlight: null }, NEXT = 'Next flight leaves 5:20 PM (London time)', title = 'Layover in London (LHR) After BA286';
    expect(await card({ ...only, arrivalFlight: first('2027-06-02T11:45:00Z') })).toEqual([title, 'BA286 now lands at 12:45 PM, not at 11:05 AM.', NEXT]);
    expect(await card({ ...only, arrivalFlight: first(LANDS, 'cancelled') })).toEqual([title, 'BA286 is cancelled in your trip.', NEXT]);
    expect(await card({ ...only, arrivalFlight: first(LANDS, 'diverted') })).toEqual([title, 'BA286 was diverted.', NEXT]);
    expect(await card({ ...only, arrivalFlight: first('2027-06-02T16:47:00Z') })).toEqual([title, 'BA286 now lands at 5:47 PM, after your next flight leaves at 5:20 PM. This connection is missed.']);
  });

  it('a flight that was removed from the trip is said, and the layover keeps its time', async () => {
    const gone = { placement: { ...none, status: 'flight_removed' } };
    expect(await card({ ...gone, arrivalFlight: null, departureFlight: next() })).toEqual(['Layover in London (LHR) Before BA560', 'A flight of this layover was removed from the trip.', 'Next flight leaves 5:20 PM (London time)']);
    expect(await card(gone)).toEqual(['Layover in London (LHR)', 'A flight of this layover was removed from the trip.', 'Next flight leaves 5:20 PM (London time)']);
  });

  it('the first one lands when the next one has left: missed, said once, on the full orange', async () => {
    const state = ok([running({ arrivalFlight: first('2027-06-02T16:47:00Z'), departureFlight: next() })], connection({ risk: 'missed', reasons: ['inbound_lands_after_onward_cutoff'] }));
    expect(await card({}, state)).toEqual(['Layover in London (LHR) Between BA286 and BA560', 'BA286 now lands at 5:47 PM, after BA560 leaves at 5:20 PM. This connection is missed.']);
    await render(both(state));
    expect(StyleSheet.flatten(screen.getByTestId('trip-running-layover-s1').props.style).backgroundColor).toBe(brand.orange);
  });

  it('they count before what the trip\'s connection says, which an older server sends alone', async () => {
    const old = connection({ leaves: '2027-06-02T14:50:00Z' });
    expect(await card({}, ok([running({ arrivalFlight: first(), departureFlight: next() })], old))).toEqual(['Layover in London (LHR) Between BA286 and BA560', 'Next flight leaves 5:20 PM (London time)']);
    expect(await card({}, ok([running()], old))).toEqual(['Layover in London (LHR) Between BA286 and BA560', 'BA560 now leaves at 3:50 PM, not at 5:20 PM.']);
  });
});

it('two quick taps open it once, and it opens again after coming back', async () => {
  await render(both(ok([running()])));
  const button = screen.getByTestId('trip-running-layover-open-s1');
  await act(async () => { fireEvent.press(button); fireEvent.press(button); });
  expect(mockPush.mock.calls).toEqual([['/layover/s1']]);
  await act(async () => { page.leave(); });
  await act(async () => { page.comeBack(); });
  await fireEvent.press(button);
  expect(mockPush).toHaveBeenCalledTimes(2);
});

it('an answer from before a failed read still leads into the layover, which works offline', async () => {
  await render(both(ok([running()], connection(), true)));
  expect(screen.getByTestId('trip-running-layover-open-s1')).toBeTruthy();
});
