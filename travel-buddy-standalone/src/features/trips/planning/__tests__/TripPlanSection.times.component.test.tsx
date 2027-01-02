/**
 * TripPlanSection: the days, hours and the Safe Return choice of plan items of every kind.
 *
 * @jest-environment ./src/jest.timeZoneEnv.js
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { TripPlanItem } from '../../../../types/models.ts';

jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const R = require('react');
  const MockModal = ({ children, visible }: any) => (visible ? R.createElement(actual.View, null, children) : null);
  const immediate = () => ({ start: (cb?: (r: { finished: boolean }) => void) => cb?.({ finished: true }), stop() {}, reset() {} });
  const MockAnimated = Object.assign({}, actual.Animated, { timing: immediate, spring: immediate });
  return new Proxy(actual, { get(target, prop, receiver) {
    if (prop === 'Modal') return MockModal;
    if (prop === 'ActivityIndicator') return () => null;
    if (prop === 'Animated') return MockAnimated;
    return Reflect.get(target, prop, receiver);
  } });
});
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: jest.fn() }),
  useFocusEffect: (cb: () => (() => void) | void) => { const R = require('react'); R.useEffect(() => cb(), [cb]); },
}));

let mockItems: TripPlanItem[] = [];
const mockZones = { base: 'Asia/Ho_Chi_Minh', stages: [] };
jest.mock('../tripPlan.ts', () => ({
  ...jest.requireActual('../tripPlan.ts'),
  fetchTripPlan: jest.fn(async () => ({ items: mockItems, canEdit: true, tripZones: mockZones })),
  fetchTripPlanMap: jest.fn(async () => mockItems),
  reorderTimelineStops: jest.fn(async () => [1, 2]),
}));
let mockPoll: (r: { items: TripPlanItem[]; canEdit: boolean; tripZones?: object | null }) => void;
// NOTE: intentional stub — the poll is in the test's hands.
jest.mock('../../../../hooks/usePlanSync.ts', () => ({ usePlanSync: (_id: string, o: { onResult: typeof mockPoll }) => { mockPoll = o.onResult; return { syncNow: async () => {} }; } }));
jest.mock('../../../../services/safeReturn.ts', () => ({
  ...jest.requireActual('../../../../services/safeReturn.ts'),
  getSuggestion: jest.fn(async () => ({ suggest: true })),
  getActiveSession: jest.fn(async () => ({ session: null })),
}));
const mockSetup = jest.fn();
// NOTE: intentional stub — its own suites cover the sheet; planEndsAt null hides the choice "Until plan ends".
jest.mock('../../../../components/safeReturn/SafeReturnSetupSheet.tsx', () => ({ SafeReturnSetupSheet: (p: { visible: boolean; planEndsAt: string | null }) => { mockSetup(p); return null; } }));
// NOTE: intentional stub — not under test, and pulls in the native map.
jest.mock('../../../../components/itinerary/MapView', () => ({ ItineraryMapView: () => null }));
// NOTE: intentional stub — not under test.
jest.mock('../../../../components/RouteBuilderSheet.tsx', () => ({ RouteBuilderSheet: () => null }));
// NOTE: intentional stub — not under test.
jest.mock('../../../../components/AddToPlanSheet.tsx', () => ({ AddToPlanSheet: () => null }));
// NOTE: intentional stub — not under test.
jest.mock('../TripPlanSettingsSheet.tsx', () => ({ TripPlanSettingsSheet: () => null }));
let mockDetail: { item: TripPlanItem | null; tripZones?: object | null; onSetupSafeReturn: (i: TripPlanItem) => void; onClose: (removing?: boolean) => void; onRemoved: (id: string) => void };
// NOTE: intentional stub — PlanItemSheet.times covers it; here only its Safe Return button counts.
jest.mock('../../../../components/itinerary/PlanItemSheet.tsx', () => ({ PlanItemSheet: (p: typeof mockDetail) => { mockDetail = p; return null; } }));

import { TripPlanSection } from '../TripPlanSection.tsx';
import { phoneDate } from '../../../../lib/__tests__/phoneClock.ts';

const safeReturn = { session: null, asking: false, failed: false, reading: false, answers: 0, layoverFailed: false, update: jest.fn(), dismiss: jest.fn(), refresh: jest.fn(), recheck: jest.fn() };
/** The setup is asked for only once the sheet of the stop has closed. */
const stopHasClosed = () => act(async () => { await new Promise((done) => setTimeout(done, 350)); });
const phone = process.env.TZ ?? 'America/Los_Angeles';
const HANOI = 'Asia/Ho_Chi_Minh';
const item = (id: string, over: Partial<TripPlanItem>): TripPlanItem => ({
  id, tripId: 't1', creatorId: 'me', title: id, category: 'dining', status: 'tentative', sourceType: 'manual', sourceId: 'b1',
  dayDate: '2031-05-10', startsAt: '2031-05-10T19:00:00+00:00', endsAt: '2031-05-10T21:00:00+00:00', timeKind: 'written', timeZone: HANOI, effectiveDay: '2031-05-10', endInstant: '2031-05-10T14:00:00.000Z',
  locationName: null, notes: null, sortOrder: 1, visibility: 'members', lat: null, lng: null, locationIsPrivate: false, lockType: 'flexible', warnings: [],
  createdAt: '2031-01-01T00:00:00Z', updatedAt: '2031-01-01T00:00:00Z', ...over,
});
const show = async (items: TripPlanItem[], dates: { start?: string; end?: string; zone?: string } = {}) => {
  mockItems = items;
  await render(<TripPlanSection tripId="t1" currentUserId="me" isOwner safeReturn={safeReturn} tripStartDate={dates.start} tripEndDate={dates.end} timezone={dates.zone} />);
  await act(async () => {});
};
const planEnds = async (i: TripPlanItem) => {
  await act(async () => mockDetail.onSetupSafeReturn(i));
  await stopHasClosed();
  return mockSetup.mock.calls.at(-1)![0];
};
beforeEach(() => jest.clearAllMocks());

it('shows each kind of hour as it is meant, on the day it stands on', async () => {
  await show([
    item('Dinner', {}),
    item('Copied meetup', { sourceType: 'meetup', dayDate: null, startsAt: '2031-05-10T20:00:00+00:00' }),
    item('Stay', { startsAt: '2031-05-10T00:00:00+00:00', timeKind: 'day', timeZone: null }),
    item('Lost booking', { startsAt: '2031-05-10T08:05:00+00:00', timeKind: 'unsettled', timeZone: null }),
    item('Concert', { sourceType: 'event' as never, startsAt: '2031-05-10T18:30:00+00:00', timeKind: 'moment', effectiveDay: '2031-05-11' }),
  ]);
  expect(screen.getByText('7:00 PM')).toBeTruthy();
  expect(screen.getByText('8:00 PM')).toBeTruthy();
  expect(screen.getByText('8:05 AM')).toBeTruthy();
  expect(screen.getByText(`1:30 AM${phone === HANOI ? '' : ' · Ho Chi Minh time'}`)).toBeTruthy();
  expect(screen.queryByText(/12:00 AM/)).toBeNull();
  expect(screen.queryByText('Unscheduled')).toBeNull();
  await act(async () => { fireEvent.press(screen.getByText('May 11')); });
  expect(screen.getByText('Concert')).toBeTruthy();
  expect(screen.queryByText('Dinner')).toBeNull();
});

it('gives the edit form the zones of the trip, and new ones when they change', async () => {
  await show([item('Dinner', {})]);
  expect(mockDetail.tripZones).toEqual(mockZones);
  const moved = { base: 'Asia/Tokyo', stages: [] };
  await act(async () => mockPoll({ items: mockItems, canEdit: true, tripZones: moved }));
  expect(mockDetail.tripZones).toEqual(moved);
});

it.each<[string, Partial<TripPlanItem>, boolean]>([
  ['a copied meetup at the same hour, stored without a day', { sourceType: 'meetup', dayDate: null }, true],
  ['an event at the same moment, stored with other digits', { sourceType: 'event' as never, timeKind: 'moment', startsAt: '2031-05-10T12:00:00+00:00' }, true],
  ['an event stored with the same digits, which is another moment', { sourceType: 'event' as never, timeKind: 'moment' }, false],
  ['an item at the same hour of another day', { effectiveDay: '2031-05-11' }, false],
])('offers a place before or after %s only where that changes the order', async (_name, over, offered) => {
  const { reorderTimelineStops } = require('../tripPlan.ts');
  await show([item('Dinner', { sortOrder: 1 }), item('Other', { ...over, sortOrder: 2 })]);
  await act(async () => { fireEvent.press(screen.getByLabelText('Options for Dinner')); });
  expect(screen.queryByText('Move earlier')).toBeNull();
  if (!offered) { expect(screen.queryByText('Move later')).toBeNull(); return; }
  await act(async () => { fireEvent.press(screen.getByText('Move later')); });
  expect(reorderTimelineStops).toHaveBeenCalledWith('t1', ['Other', 'Dinner']);
  expect(screen.getAllByLabelText(/^Options for /).map((n) => n.props.accessibilityLabel)).toEqual(['Options for Other', 'Options for Dinner']);
});

it('puts a copied meetup of an older server on its day', async () => {
  await show([item('Copied meetup', { sourceType: 'meetup', dayDate: null, timeKind: undefined, timeZone: undefined, effectiveDay: undefined })]);
  expect(screen.queryByText('Unscheduled')).toBeNull();
  expect(screen.getByText('7:00 PM')).toBeTruthy();
});

it('shows an empty day of the trip under its own date', async () => {
  await show([item('Dinner', {})], { start: '2031-05-10', end: '2031-05-11' });
  expect(screen.getAllByText(/^Day \d/).map((n) => String(n.props.children))).toEqual(expect.arrayContaining(['Day 1', 'Day 2']));
  expect(screen.queryByText('May 9')).toBeNull();
});

it('calls an empty day over by the calendar of the trip', async () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2031-05-11T10:30:00Z')); // 00:30 on the 11th in Honolulu, still 23:30 on the 10th in Pago Pago
  const over = async (zone: string) => {
    await show([item('Dinner', { dayDate: '2031-05-13', effectiveDay: '2031-05-13', startsAt: '2031-05-13T19:00:00+00:00', timeZone: null })], { start: '2031-05-10', end: '2031-05-13', zone });
    const n = screen.queryAllByText('No plans on this day.').length;
    await screen.unmount();
    return n;
  };
  try {
    expect(await over('Pacific/Honolulu')).toBe(1);
    expect(await over('Pacific/Pago_Pago')).toBe(0);
    now.mockReturnValue(Date.parse('2031-05-11T11:30:00Z')); // 00:30 on the 11th there as well
    expect(await over('Pacific/Pago_Pago')).toBe(1);
  } finally { now.mockRestore(); }
});

it.each<[string, Partial<TripPlanItem>, string | null]>([
  ['a written end in a known zone', {}, '2031-05-10T14:00:00.000Z'],
  ['an event', { sourceType: 'event' as never, timeKind: 'moment', endInstant: '2031-05-10T21:00:00.000Z' }, '2031-05-10T21:00:00.000Z'],
  ['a trip without a zone', { timeZone: null, endInstant: null }, null],
  ['an end that names only a date', { endsAt: '2031-05-11T00:00:00+00:00', endInstant: null }, null],
  ['an unsettled time', { timeKind: 'unsettled', timeZone: null, endInstant: null }, null],
  ['an older server', { sourceType: 'place', timeKind: undefined, timeZone: undefined, effectiveDay: undefined, endInstant: undefined }, null],
])('offers "until the plan ends" for %s only when the moment is known', async (_name, over, ends) => {
  const i = item('Dinner', over);
  await show([i]);
  expect(await planEnds(i)).toMatchObject({ visible: true, planEndsAt: ends });
});

it('takes the choice away when the booking behind the item is deleted meanwhile', async () => {
  const i = item('Dinner', {});
  await show([i]);
  expect((await planEnds(i)).planEndsAt).toBe('2031-05-10T14:00:00.000Z');
  await act(async () => mockPoll({ items: [{ ...i, timeKind: 'unsettled', timeZone: null, endInstant: null }], canEdit: true }));
  expect(mockSetup.mock.calls.at(-1)![0].planEndsAt).toBeNull();
  await act(async () => mockPoll({ items: [], canEdit: true }));
  expect(mockSetup.mock.calls.at(-1)![0].planEndsAt).toBeNull();
});

it('jumps to the day a copied meetup with a warning stands on, and lets it be unscheduled', async () => {
  await show([
    item('Dinner', {}),
    item('Copied meetup', { sourceType: 'meetup', dayDate: null, startsAt: '2031-05-11T20:00:00+00:00', effectiveDay: '2031-05-11', warnings: ['duplicate'] as never }),
  ]);
  expect(screen.getByRole('button', { name: 'Add' })).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: /Jump to first/ })); });
  expect(screen.getByText('Copied meetup')).toBeTruthy();
  expect(screen.queryByText('Dinner')).toBeNull();
  await act(async () => { fireEvent.press(screen.getByLabelText('Options for Copied meetup')); });
  expect(screen.getByText('Move to unscheduled')).toBeTruthy();
});

it('says when the server could not check everything that was shared, until it could', async () => {
  const { fetchTripPlan } = require('../tripPlan.ts');
  const slot = item('Private plan', { creatorId: 'ana', locationWithheld: true });
  fetchTripPlan.mockResolvedValueOnce({ items: [slot], canEdit: true, incomplete: true });
  await show([slot]);
  expect(screen.getByTestId('trip-plan-incomplete')).toBeTruthy();
  await act(async () => mockPoll({ items: [slot], canEdit: true }));
  expect(screen.queryByTestId('trip-plan-incomplete')).toBeNull();
  await act(async () => mockPoll({ items: [slot], canEdit: true, incomplete: true } as never));
  expect(screen.getByTestId('trip-plan-incomplete')).toBeTruthy();
});
it('takes the sign over from the answer of the server', async () => {
  let fetchTripPlan: typeof import('../tripPlan.ts').fetchTripPlan;
  jest.isolateModules(() => {
    // NOTE: intentional stub — only that a server is configured counts here.
    jest.doMock('../../../../lib/supabase.ts', () => ({ supabase: {}, isSupabaseConfigured: true }));
    // NOTE: intentional stub — nobody signs in here.
    jest.doMock('../../../../services/apiToken.ts', () => ({ freshToken: async () => 'token' }));
    ({ fetchTripPlan } = jest.requireActual('../tripPlan.ts'));
  });
  const fetched = jest.spyOn(globalThis, 'fetch');
  const answer = (body: object) => fetched.mockResolvedValueOnce({ ok: true, status: 200, json: async () => body } as never);
  answer({ items: [], canEdit: false, incomplete: true });
  expect((await fetchTripPlan!('t1')).incomplete).toBe(true);
  answer({ items: [], canEdit: false });
  expect((await fetchTripPlan!('t1')).incomplete).toBeUndefined();
  fetched.mockRestore();
});

describe('the Safe Return setup that is offered when the detail of an item closes', () => {
  const offered = () => mockSetup.mock.calls.at(-1)![0].visible;
  const openItem = async (title: string) => {
    await act(async () => { fireEvent.press(screen.getByText(title)); });
    expect(mockDetail.item?.id).toBe(title);
  };

  it('CONTROL: opens for an item that is still on the plan', async () => {
    await show([item('Dinner', {})]);
    await openItem('Dinner');
    await act(async () => mockDetail.onClose(false));
    await stopHasClosed();
    expect(offered()).toBe(true);
    expect(mockSetup.mock.calls.at(-1)![0].planItemId).toBe('Dinner');
  });

  it('does not open for an item that was removed, whoever closes the sheet after it', async () => {
    await show([item('Dinner', {}), item('Museum', {})]);
    await openItem('Dinner');
    const before = mockDetail; // the callbacks of the moment "Remove" was pressed
    await act(async () => before.onRemoved('Dinner'));
    expect(mockDetail.item).toBeNull();
    await act(async () => mockDetail.onClose(false));
    await stopHasClosed();
    expect(offered()).toBe(false);
  });

  it('does not open while the item is being removed, and leaves another one open that was opened meanwhile', async () => {
    await show([item('Dinner', {}), item('Museum', {})]);
    await openItem('Dinner');
    const before = mockDetail;
    await act(async () => mockDetail.onClose(true));
    await stopHasClosed();
    expect(offered()).toBe(false);
    await openItem('Museum');
    await act(async () => before.onRemoved('Dinner'));
    expect(mockDetail.item?.id).toBe('Museum');
    expect(offered()).toBe(false);
  });

  it('does not open for an item that somebody else removed while it was shown', async () => {
    await show([item('Dinner', {})]);
    await openItem('Dinner');
    await act(async () => mockPoll({ items: [], canEdit: true }));
    await act(async () => mockDetail.onClose(false));
    await stopHasClosed();
    expect(offered()).toBe(false);
  });

  it('does not open for another item than the one that was closed: its suggestion came too late', async () => {
    const { getSuggestion } = require('../../../../services/safeReturn.ts');
    await show([item('Dinner', {}), item('Museum', {})]);
    let late!: (r: { suggest: boolean }) => void;
    getSuggestion.mockReturnValueOnce(new Promise((done) => { late = done; })).mockResolvedValueOnce({ suggest: false });
    await openItem('Dinner');
    await act(async () => mockDetail.onClose(false));
    await openItem('Museum');
    await act(async () => late({ suggest: true }));
    await act(async () => mockDetail.onClose(false));
    await stopHasClosed();
    expect(offered()).toBe(false);
  });
});

it('sends nothing but the place in the order when an item is moved, so a withheld slot can be moved too', async () => {
  let reorderPlanItem: typeof import('../tripPlan.ts').reorderPlanItem;
  jest.isolateModules(() => {
    // NOTE: intentional stub — only that a server is configured counts here.
    jest.doMock('../../../../lib/supabase.ts', () => ({ supabase: {}, isSupabaseConfigured: true }));
    // NOTE: intentional stub — nobody signs in here.
    jest.doMock('../../../../services/apiToken.ts', () => ({ freshToken: async () => 'token' }));
    ({ reorderPlanItem } = jest.requireActual('../tripPlan.ts'));
  });
  const fetched = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) } as never);
  await reorderPlanItem!('t1', 'slot', 2000);
  expect(JSON.parse(String(fetched.mock.calls[0][1]!.body))).toEqual({ sortOrder: 2000 });
  fetched.mockRestore();
});

it('names the days of an old trip as they are stored, also where the clocks were moved since', async () => {
  const RealDate = Date;
  globalThis.Date = phoneDate('America/Asuncion'); // Paraguay did in October 2024
  try {
    const on = (day: string) => ({ dayDate: day, effectiveDay: day, startsAt: `${day}T19:00:00+00:00`, endsAt: null, endInstant: null });
    await show([item('Dinner', on('2024-06-10')), item('Museum', on('2024-06-11'))]);
    await act(async () => { fireEvent.press(screen.getByText('Jun 11')); });
    expect(screen.getByText('Jun 10')).toBeTruthy();
    expect(screen.getByText('Museum')).toBeTruthy();
    expect(screen.queryByText('Dinner')).toBeNull();
  } finally { globalThis.Date = RealDate; }
});
