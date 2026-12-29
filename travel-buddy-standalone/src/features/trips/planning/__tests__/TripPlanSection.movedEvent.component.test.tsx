/**
 * TripPlanSection: an open plan follows what becomes of the event behind an item. The server works that out while it
 * reads, so the item comes with another status, or another hour of the event, and with the same updatedAt.
 *
 * @jest-environment ./src/jest.timeZoneEnv.js
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const R = require('react');
  const MockModal = ({ children, visible }: any) => (visible === false ? null : R.createElement(actual.View, null, children));
  return new Proxy(actual, { get(target, prop, receiver) { return prop === 'Modal' ? MockModal : prop === 'ActivityIndicator' ? () => null : Reflect.get(target, prop, receiver); } });
});
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: jest.fn() }),
  useFocusEffect: (cb: () => (() => void) | void) => { const R = require('react'); R.useEffect(() => cb(), [cb]); },
}));
jest.mock('../../../../lib/supabase.ts', () => ({ ...jest.requireActual('../../../../lib/supabase.ts'), isSupabaseConfigured: true }));
jest.mock('../../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../../services/apiToken.ts'), freshToken: jest.fn(async () => 'token') }));
let mockPoll: (r: object) => void;
// NOTE: intentional stub — the poll is in the test's hands.
jest.mock('../../../../hooks/usePlanSync.ts', () => ({ usePlanSync: (_id: string, o: { onResult: typeof mockPoll }) => { mockPoll = o.onResult; return { syncNow: async () => {} }; } }));
jest.mock('../../../../services/safeReturn.ts', () => ({
  ...jest.requireActual('../../../../services/safeReturn.ts'),
  getSuggestion: jest.fn(async () => ({ suggest: false })),
  getActiveSession: jest.fn(async () => ({ session: null })),
}));
// NOTE: intentional stub — the native map is replaced by its stops, which open as they do there.
jest.mock('../../../../components/itinerary/MapView', () => {
  const R = require('react'), { Text } = jest.requireActual('react-native');
  return { ItineraryMapView: ({ items, onItemPress }: any) => items.map((i: any) => R.createElement(Text, { key: i.id, onPress: () => onItemPress(i) }, `Stop ${i.title}`)) };
});
// NOTE: intentional stubs — not under test.
jest.mock('../../../../components/safeReturn/SafeReturnSetupSheet.tsx', () => ({ SafeReturnSetupSheet: () => null }));
jest.mock('../../../../components/RouteBuilderSheet.tsx', () => ({ RouteBuilderSheet: () => null }));
jest.mock('../../../../components/AddToPlanSheet.tsx', () => ({ AddToPlanSheet: () => null }));
jest.mock('../../../../components/DateTimePickerField', () => ({ DatePickerField: () => null }));
// NOTE: intentional stub — the place picker is not under test.
jest.mock('../../../../components/selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));
// NOTE: intentional stub — not under test.
jest.mock('../TripPlanSettingsSheet.tsx', () => ({ TripPlanSettingsSheet: () => null }));

import { TripPlanSection } from '../TripPlanSection.tsx';

const zone = process.env.TZ ?? 'America/Los_Angeles'; // the phone's own, so that no clock is named
const walk = {
  id: 'i1', tripId: 't1', creatorId: 'me', title: 'Walk', category: 'activity', status: 'confirmed', sourceType: 'event', sourceId: 'e1',
  dayDate: null, startsAt: '2031-05-10T18:30:00Z', endsAt: null, timeKind: 'moment', timeZone: zone, effectiveDay: '2031-05-10', endInstant: null,
  locationName: null, notes: null, sortOrder: 1, visibility: 'members', lat: 1, lng: 1,
  locationIsPrivate: false, lockType: 'flexible', warnings: [] as string[], createdAt: '2031-01-01T00:00:00Z', updatedAt: '2031-01-01T00:00:00Z',
};
const movedTo = (startsAt: string) => ({ ...walk, status: 'moved', movedTo: { startsAt, endsAt: null } });
const text = (at: string) => new RegExp(new Date(at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZone: zone }));
const safeReturn = { session: null, asking: false, failed: false, reading: false, answers: 0, layoverFailed: false, update: jest.fn(), dismiss: jest.fn(), refresh: jest.fn(), recheck: jest.fn() };
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const buffer = { current: null }; // as the page of the trip passes it
let plan: object[], map: object[];
const show = async () => {
  plan = [walk]; map = [walk];
  globalThis.fetch = jest.fn(async (url: unknown) => new Response(JSON.stringify(/\/map/.test(String(url)) ? { items: map } : { items: plan, canEdit: true, tripZones: { base: zone, stages: [] } }))) as never;
  await section();
};
const section = async () => {
  await render(<TripPlanSection tripId="t1" currentUserId="me" isOwner safeReturn={safeReturn} editBuffer={buffer} />);
  await act(async () => {});
};
const seen = (...words: Array<string | RegExp>) => words.map((word) => screen.queryAllByText(word).length);
const sync = (item: object) => act(async () => mockPoll({ items: [item], canEdit: true }));

it('shows in an open plan that the event was moved, that it was moved once more, and that it is back', async () => {
  await show();
  expect(seen('Confirmed', 'Moved', /The event/)).toEqual([1, 0, 0]);
  await sync(movedTo('2031-05-12T16:15:00Z'));
  expect(seen('Confirmed', 'Moved')).toEqual([0, 1]);
  expect(screen.getByText(/The event is now on /)).toHaveTextContent(text('2031-05-12T16:15:00Z'));
  await sync(movedTo('2031-05-13T17:45:00Z'));
  expect(screen.getByText(/The event is now on /)).toHaveTextContent(text('2031-05-13T17:45:00Z'));
  await sync({ ...walk, status: 'moved', movedTo: null });
  expect(seen('Moved', /We cannot show its new time/)).toEqual([1, 1]);
  await sync(walk);
  expect(seen('Confirmed', 'Moved', /The event/)).toEqual([1, 0, 0]);
});

it('shows it also when the plan is read again, and in the stop that is open', async () => {
  await show();
  await fireEvent.press(screen.getByText('Walk'));
  expect(seen('Mark Tentative')).toEqual([1]);
  plan = [movedTo('2031-05-12T16:15:00Z')];
  await act(async () => { fireEvent.press(screen.getByLabelText('Refresh trip plan')); });
  expect(seen('Moved')).toEqual([2]); // the row and the open stop
});

it('a stop that is opened from the map says what the plan says about it', async () => {
  await show();
  await sync(movedTo('2031-05-12T16:15:00Z'));
  await act(async () => { fireEvent.press(screen.getByText('Map')); });
  await act(async () => { fireEvent.press(screen.getByText('Stop Walk')); });
  expect(seen('Moved', /The event is now on /)).toEqual([1, 1]);
});

it('a new time that was filled in is saved with the end of the event, also when the section was built anew before', async () => {
  const saved: object[] = [];
  for (const anew of [false, true]) {
    await show();
    await act(async () => { fireEvent.press(screen.getByText('Timeline')); }); // the view that was chosen last is kept
    plan = [{ ...walk, status: 'moved', movedTo: { startsAt: '2031-05-12T16:15:00Z', endsAt: '2031-05-13T01:15:00Z' } }];
    await act(async () => { fireEvent.press(screen.getByLabelText('Refresh trip plan')); });
    await fireEvent.press(screen.getByText('Walk'));
    await act(async () => { fireEvent.press(screen.getByText('Set the new time')); });
    if (anew) { await screen.unmount(); await section(); }
    await act(async () => { fireEvent.press(screen.getByLabelText('Save changes')); });
    const change = (globalThis.fetch as jest.Mock).mock.calls.find(([, init]) => init?.method === 'PATCH');
    saved.push(JSON.parse(change![1].body));
    await screen.unmount();
  }
  expect(saved[0]).toMatchObject({ readIn: zone, endsAt: '2031-05-13T01:15:00Z' });
  expect(saved[1]).toEqual(saved[0]);
});

it('the row and the opened stop say the same new hour when the trip is in another city by then', async () => {
  const tripZones = { base: zone, stages: [{ zone: 'Asia/Tokyo', from: Date.parse('2031-05-11T00:00:00Z'), to: null }] };
  await show();
  plan = [movedTo('2031-05-12T16:15:00Z')];
  globalThis.fetch = jest.fn(async () => new Response(JSON.stringify({ items: plan, canEdit: true, tripZones }))) as never;
  await act(async () => { fireEvent.press(screen.getByText('Timeline')); });
  await act(async () => { fireEvent.press(screen.getByLabelText('Refresh trip plan')); });
  expect(seen(/The event is now on .*01:15 AM · Tokyo time/)).toEqual([1]);
  await fireEvent.press(screen.getByText('Walk'));
  expect(seen(/The event is now on .*01:15 AM · Tokyo time/, /The event is now on /)).toEqual([2, 2]);
});
