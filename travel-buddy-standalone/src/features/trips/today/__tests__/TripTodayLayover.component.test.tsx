/**
 * TripTodayCard while the person is in a layover (census-trips TR425): one line that says so and the way in, instead of
 * directions, which would also tell the crew that this person is on the way.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';

import { TripTodayCard } from '../TripTodayCard.tsx';
import type { TodayCurrentPlan, TodayRead, TripToday } from '../tripToday.ts';
import { comeBack, leave } from '../../layover/__tests__/pageFocus.ts';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { push: (...a: unknown[]) => mockPush(...a) },
  useFocusEffect: require('../../layover/__tests__/pageFocus.ts').useFocusEffect,
}));

const LAYOVER: TodayCurrentPlan = {
  id: 'p1', title: 'Layover in London (LHR)', category: 'layover', status: 'confirmed', startsAt: '2026-09-13T10:00:00.000Z', endsAt: '2026-09-13T16:00:00.000Z',
  locationName: 'Heathrow Airport', layoverSessionId: 's1',
};
const MUSEUM: TodayCurrentPlan = { id: 'p2', title: 'Louvre', category: 'activity', status: 'in_progress', startsAt: '2026-09-13T17:00:00.000Z', endsAt: null, locationName: 'Musée du Louvre', layoverSessionId: null };
const NOON = Date.parse('2026-09-13T12:00:00Z');

function today(currentPlan: TodayCurrentPlan | null, over: Partial<TripToday> = {}): TripToday {
  return {
    projectionSchemaVersion: 1, generatedAt: '2026-09-13T12:00:00.000Z', sourceTripVersion: 9, freshness: 'live', tripId: 't1', decisionId: 'd1', stageReading: 'stage 1',
    nowState: { phase: 'ACTIVE_PLAN', reason: 'a plan is running', primaryFocus: null }, health: 'HEALTHY', healthReasons: [], currentPlan, nextCommitment: null, freeWindows: [],
    crewSummary: { total: 2, accepted: 2, invited: 0, featureEnabled: true, liveSharing: 0, safeReturnActive: 0, withLocation: 0, detail: null },
    opportunities: { status: 'ok', items: [] }, unresolvedActions: [],
    attention: { mode: 'NORMAL', priority: ['plans'], suppression: { commercial: false, discovery: false, reason: null, detail: null } },
    sensing: { level: 'idle', intervalSeconds: 900, reasons: [], reading: 'idle' },
    answers: { now: 'nowState', next: 'nextCommitment', who: 'crewSummary', canDo: 'freeWindows', changed: 'health' }, ...over,
  };
}
const ok = (currentPlan: TodayCurrentPlan | null, over: Partial<TripToday> = {}): TodayRead => ({ state: 'ok', today: today(currentPlan, over), lagSeconds: 1 });
const noAnswer: TodayRead = { state: 'unavailable', detail: 'Network request failed' };

const startNav = jest.fn(), resolveNav = jest.fn(async () => ({ state: 'nothing_pending' as const }));
let now = NOON;
beforeEach(() => { now = NOON; mockPush.mockClear(); startNav.mockClear(); jest.spyOn(Date, 'now').mockImplementation(() => now); });
afterEach(() => { jest.restoreAllMocks(); });

/** The card, with one answer for each time it asks. The last one stands for every later time. */
async function card(...reads: Array<TodayRead | Promise<TodayRead>>) {
  const load = jest.fn();
  reads.forEach((r, i) => (i < reads.length - 1 ? load.mockReturnValueOnce(Promise.resolve(r)) : load.mockReturnValue(Promise.resolve(r))));
  const view = await render(<TripTodayCard tripId="t1" load={load} startNav={startNav} resolveNav={resolveNav} />);
  await act(async () => {});
  return { load, view };
}
const back = async () => { await act(async () => { leave(); }); await act(async () => { comeBack(); }); };
const row = () => screen.queryByTestId('trip-today-layover');
const directions = () => screen.queryByTestId('trip-today-navigate');
const words = (node: any): string[] => (typeof node === 'string' ? [node] : (node?.children ?? []).flatMap(words));

it('says in one line that the person is in the layover, leads into it, and offers no directions', async () => {
  await card(ok(LAYOVER));
  expect(words(row())).toEqual(['You are in this layover now', 'Open layover']);
  expect(words(screen.getByTestId('trip-today-answer-0-now'))).toEqual(['Where am I now?', 'Layover in London (LHR) at Heathrow Airport']); // which one
  expect(directions()).toBeNull();
  await fireEvent.press(within(row()!).getByRole('button', { name: 'Open layover: Layover in London (LHR)' }));
  expect(mockPush.mock.calls).toEqual([['/layover/s1']]);
  expect(startNav).not.toHaveBeenCalled(); // that is what tells the crew
});

it.each([
  ['the first day', { phase: 'ARRIVAL_DAY', reason: 'the first day', primaryFocus: null }],
  ['the last day', { phase: 'DEPARTURE_DAY', reason: 'the last day', primaryFocus: null }],
  ['a day outside the trip', { phase: null, reason: 'outside the dates', primaryFocus: null }],
  ['a disrupted day', { phase: 'DISRUPTED', reason: 'a realised risk', primaryFocus: null }],
])('on %s too, and nobody in it is told that nothing is in progress where they are', async (_, nowState) => {
  await card(ok(LAYOVER, { nowState }));
  expect(words(row())).toEqual(['You are in this layover now', 'Open layover']);
  expect(directions()).toBeNull();
  expect(words(screen.getByTestId('trip-today-answer-0-now'))).toEqual(['Where am I now?', 'Layover in London (LHR) at Heathrow Airport']);
});

it('leads in without a title or a place as well', async () => {
  await card(ok({ ...LAYOVER, title: null, locationName: null, endsAt: null }));
  await fireEvent.press(screen.getByRole('button', { name: 'Open layover' }));
  expect(mockPush.mock.calls).toEqual([['/layover/s1']]);
});

it('a double tap opens it once; back on the page it opens again', async () => {
  await card(ok(LAYOVER));
  const tap = screen.getByTestId('trip-today-open-layover').props.onClick as (e: unknown) => void;
  await act(async () => { tap({}); tap({}); }); // both before the card is drawn again
  expect(mockPush.mock.calls).toEqual([['/layover/s1']]);
  await fireEvent.press(screen.getByTestId('trip-today-open-layover')); // and a slow second one
  expect(mockPush).toHaveBeenCalledTimes(1);
  await back();
  await fireEvent.press(screen.getByTestId('trip-today-open-layover'));
  expect(mockPush.mock.calls).toEqual([['/layover/s1'], ['/layover/s1']]);
});

it.each([
  ['an older server, which does not say it', (({ layoverSessionId: _, ...older }) => older)(LAYOVER)],
  ['a plan that is no layover of this person', { ...LAYOVER, layoverSessionId: null }],
])('%s: the card is what it was', async (_, plan) => {
  const { load } = await card(ok(plan));
  expect(row()).toBeNull();
  expect(words(screen.getByTestId('trip-today-headline'))).toEqual(['On a plan']);
  expect(words(screen.getByTestId('trip-today-answer-0-now'))).toEqual(['Where am I now?', 'Layover in London (LHR) at Heathrow Airport']);
  startNav.mockResolvedValue({ state: 'started' });
  await fireEvent.press(screen.getByRole('button', { name: 'Navigate to Heathrow Airport' }));
  expect(startNav.mock.calls[0]![1]).toMatchObject({ planItemId: 'p1', locationName: 'Heathrow Airport' });
  expect(mockPush).not.toHaveBeenCalled();
  await back();
  expect(load).toHaveBeenCalledTimes(1); // and it asks once, as before
});

it.each([
  ['nothing runs', ok(null)], ['the feature is off', { state: 'off' } as TodayRead], ['the read failed', noAnswer],
])('says nothing of a layover when %s', async (_, read) => {
  await card(read);
  expect(row()).toBeNull();
  expect(words(screen.toJSON()).join(' ')).not.toMatch(/layover/i);
});

it('says nothing of a layover while Today is being read', async () => {
  await card(new Promise<TodayRead>(() => {}));
  expect(screen.getByTestId('trip-today-loading')).toBeTruthy();
  expect(row()).toBeNull();
});

it('back on the page it asks again, with the card in place meanwhile; a layover that was ended is gone and the trip goes on', async () => {
  let answer!: (r: TodayRead) => void;
  const { load } = await card(ok(LAYOVER), new Promise<TodayRead>((r) => { answer = r; }));
  await back();
  expect(load).toHaveBeenCalledTimes(2);
  expect(row()).toBeTruthy();
  expect(screen.queryByTestId('trip-today-loading')).toBeNull();
  await act(async () => { answer(ok(MUSEUM)); });
  expect(words(screen.toJSON()).join(' ')).not.toMatch(/layover/i);
  expect(screen.getByRole('button', { name: 'Navigate to Musée du Louvre' })).toBeTruthy();
  await back();
  expect(load).toHaveBeenCalledTimes(2); // without a layover it is asked no more often than before
});

it('coming back from another app asks again too, and a glance at the notifications does not', async () => {
  let heard: Array<(s: AppStateStatus) => void> = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, listener: (s: AppStateStatus) => void) => {
    heard.push(listener);
    return { remove: () => { heard = heard.filter((h) => h !== listener); } };
  }) as any);
  const phone = (state: AppStateStatus) => act(async () => { for (const h of [...heard]) h(state); });
  const { load } = await card(ok(LAYOVER), ok(null));
  await phone('inactive');
  await phone('active');
  expect(load).toHaveBeenCalledTimes(1);
  await phone('background');
  await phone('active');
  expect(load).toHaveBeenCalledTimes(2);
  expect(row()).toBeNull();
});

it.each([
  ['the server is not reached', noAnswer],
  ['the login ran out and could not be renewed', { state: 'off' } as TodayRead], // so nothing was asked
])('without a connection the card stays while the layover lasts, and is not told as the day after its end: %s', async (_, read) => {
  await card(ok(LAYOVER), read);
  await back();
  expect(words(row())).toEqual(['You are in this layover now', 'Open layover']);
  now = Date.parse(LAYOVER.endsAt!);
  await back();
  expect(screen.queryByTestId('trip-today-card')).toBeNull();
  expect(words(screen.toJSON()).join(' ')).not.toMatch(/layover/i); // not as the answer to "Where am I now?" either
});

it('says that Today could not be read when the layover ended without a connection', async () => {
  await card(ok(LAYOVER), noAnswer);
  now = Date.parse(LAYOVER.endsAt!);
  await back();
  expect(words(screen.getByTestId('trip-today-unavailable')).join('')).toContain('This is not a quiet day; it could not be read. Check your connection.');
});

describe('while the page stays in front', () => {
  beforeEach(() => { jest.useFakeTimers({ doNotFake: ['Date'] }); });
  afterEach(() => { jest.useRealTimers(); });
  /** The clock of the phone, and what waits for it. */
  const pass = async (ms: number) => { now += ms; await act(async () => { jest.advanceTimersByTime(ms); }); };
  const HOUR = 3_600_000, MOMENT = 5_000;

  it('it asks again at the end of the layover, once, and the trip goes on', async () => {
    const { load } = await card(ok(LAYOVER), ok(MUSEUM));
    await pass(4 * HOUR);
    expect(load).toHaveBeenCalledTimes(1);
    expect(row()).toBeTruthy();
    await pass(MOMENT);
    expect(load).toHaveBeenCalledTimes(2);
    expect(words(screen.toJSON()).join(' ')).not.toMatch(/layover/i);
    expect(screen.getByRole('button', { name: 'Navigate to Musée du Louvre' })).toBeTruthy();
    await pass(4 * HOUR);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a flight that leaves later moves the end, and the server is believed over the clock of the phone', async () => {
    const later = ok({ ...LAYOVER, endsAt: '2026-09-13T18:00:00.000Z' });
    const { load } = await card(ok(LAYOVER), later, later, ok(null));
    await pass(4 * HOUR + MOMENT);
    expect(load).toHaveBeenCalledTimes(2);
    expect(row()).toBeTruthy(); // two hours more
    await pass(2 * HOUR);
    expect(load).toHaveBeenCalledTimes(3);
    expect(row()).toBeTruthy(); // by the phone it is over, by the server it is not
    await pass(4 * HOUR);
    expect(load).toHaveBeenCalledTimes(3); // and it does not ask on and on
    await back();
    expect(row()).toBeNull();
  });

  it('an end that is weeks away, or that nobody knows, makes it ask no more often', async () => {
    for (const endsAt of ['2026-10-31T16:00:00.000Z', null]) {
      const { load, view } = await card(ok({ ...LAYOVER, endsAt }));
      await pass(HOUR);
      expect(load).toHaveBeenCalledTimes(1); // a timer of more than 24 days goes off at once
      expect(row()).toBeTruthy();
      await view.unmount();
    }
  });

  it('while the person is on another page nothing is asked at the end, only when they come back', async () => {
    const { load } = await card(ok(LAYOVER), ok(null));
    await act(async () => { leave(); });
    await pass(5 * HOUR);
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => { comeBack(); });
    expect(load).toHaveBeenCalledTimes(2);
    expect(row()).toBeNull();
  });
});

it('a server that was reached and refuses is believed', async () => {
  const onAttention = jest.fn();
  const load = jest.fn().mockResolvedValueOnce(ok(LAYOVER)).mockResolvedValue({ state: 'unavailable', detail: 'You must be an accepted trip member', reason: 'TRIP_AUTH_NOT_CREW' });
  await render(<TripTodayCard tripId="t1" load={load} startNav={startNav} resolveNav={resolveNav} onAttention={onAttention} />);
  await act(async () => {});
  await back();
  expect(screen.getByTestId('trip-today-unavailable')).toBeTruthy();
  expect(row()).toBeNull();
  expect(onAttention.mock.calls).toEqual([['NORMAL'], [null]]);
});

it('a second layover that takes over opens as itself, also right after the first was opened', async () => {
  await card(ok(LAYOVER), ok({ ...LAYOVER, id: 'p9', title: 'Layover in Zurich (ZRH)', layoverSessionId: 's2' }));
  await fireEvent.press(screen.getByTestId('trip-today-open-layover'));
  await back();
  await fireEvent.press(screen.getByRole('button', { name: 'Open layover: Layover in Zurich (ZRH)' }));
  expect(mockPush.mock.calls).toEqual([['/layover/s1'], ['/layover/s2']]);
});
