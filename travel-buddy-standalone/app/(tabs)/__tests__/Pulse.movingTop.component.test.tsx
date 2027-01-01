/** The Pulse page: the city's life first, in the order of time, and a designed top for every state. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn(), back: jest.fn() }, useFocusEffect: () => {} }));
let mockConfigured = true;
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'), useSession: () => ({ configured: mockConfigured, isAuthed: true, userId: 'me' }),
}));
jest.mock('../../../src/hooks/useScreenTiming', () => ({
  ...jest.requireActual('../../../src/hooks/useScreenTiming'), useScreenTiming: () => ({ markFirstContent: () => {}, epoch: 0 }),
}));
let mockCity: string | null = 'Tokyo';
jest.mock('../../../src/context/LocationContext', () => ({
  ...jest.requireActual('../../../src/context/LocationContext'),
  useLocationContext: () => ({ locationState: { place: { city: mockCity }, coords: null }, openCityPicker: jest.fn() }),
}));
const mockRefreshCity = jest.fn(), mockRefreshLive = jest.fn();
let mockPulse: Record<string, unknown> = {}, mockLive: Record<string, unknown> = {};
jest.mock('../../../src/hooks/useCityPulse', () => ({
  ...jest.requireActual('../../../src/hooks/useCityPulse'),
  useCityPulse: () => ({ buckets: { fitsAvailability: [], openNearby: [], flexible: [] }, events: [], status: 'not_set', refresh: mockRefreshCity, loading: false, error: null, sessionId: 'c', ...mockPulse }),
}));
jest.mock('../../../src/hooks/useLivePulse', () => ({
  ...jest.requireActual('../../../src/hooks/useLivePulse'),
  useLivePulse: () => ({ items: [], loading: false, error: null, sessionId: null, refresh: mockRefreshLive, dismiss: jest.fn(), changeContext: jest.fn(), ...mockLive }),
}));
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({ ...jest.requireActual('../../../src/hooks/useRentABuddyFlag'), useRentABuddyFlag: () => ({ enabled: false }) }));
jest.mock('../../../src/hooks/useCircleFlag', () => ({ ...jest.requireActual('../../../src/hooks/useCircleFlag'), useCircleFlag: () => ({ enabled: false }) }));
jest.mock('../../../src/services/intelligence', () => ({
  ...jest.requireActual('../../../src/services/intelligence'), fetchPreferences: jest.fn().mockResolvedValue({ ok: false }),
}));
// NOTE: intentional stubs — not under test here.
jest.mock('../../../src/components/ManualCityPicker', () => ({ ManualCityPicker: () => null }));
// NOTE: intentional stubs — not under test here.
jest.mock('../../../src/components/layover/LayoverModeSheet', () => ({ LayoverModeSheet: () => null }));
// NOTE: intentional stubs — not under test here.
jest.mock('../../../src/components/layover/ActiveLayoverPill', () => ({ ActiveLayoverPill: () => null }));
// NOTE: intentional stubs — not under test here.
jest.mock('../../../src/components/PeopleYouMayKnow', () => ({ PeopleYouMayKnow: () => { const { Text } = require('react-native'); return <Text>People</Text>; } }));
// NOTE: intentional stubs — not under test here.
jest.mock('../../../src/components/CircleCompassSuggestions', () => ({ CircleCompassSuggestions: () => null }));

import Pulse from '../index.tsx';

const NOW = Date.parse('2026-12-30T09:00:00Z');
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const event = (id: string, minutes: number) => ({ id, title: `Event ${id}`, startAt: at(minutes), city: 'Tokyo', timezone: 'Asia/Tokyo', attendeeCount: 3 });
const live = (id: string, minutes: number, more = {}) => ({ id, item_id: id, item_type: 'event', status_label: 'Upcoming', title: `Live ${id}`, subtitle: 'Ebisu', city: 'Tokyo',
  starts_at: at(minutes), ends_at: null, reason_labels: [], primary_action: { label: 'View', type: 'navigate_event' }, ...more });

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, advanceTimers: true });
  jest.clearAllMocks();
  mockConfigured = true; mockCity = 'Tokyo'; mockPulse = {}; mockLive = {};
});
afterEach(() => jest.useRealTimers());

/** The words of the page from top to bottom. */
const words = () => {
  const found: string[] = [];
  const walk = (node: any) => {
    if (typeof node === 'string') found.push(node);
    else if (Array.isArray(node)) node.forEach(walk);
    else node?.children?.forEach(walk);
  };
  walk(screen.toJSON());
  return found.join('\n');
};
const inOrder = (...names: string[]) => { const all = words(); names.reduce((from, name) => { const place = all.indexOf(name, from); expect([name, place >= 0]).toEqual([name, true]); return place; }, 0); };

it('shows the city first: the tickets, the count, Live Pulse, the day, the people, and only then the ways to plan', async () => {
  mockPulse = { events: [event('a', -10), event('b', 30), event('c', 200)] };
  mockLive = { items: [live('a', -10), live('t', 0, { item_type: 'trip', title: 'A trip' })] };
  await render(<Pulse />);
  inOrder('Tokyo', 'Now', 'Live a', 'Event b', 'Event c', 'on now', 'later today', 'Live Pulse', 'A trip', 'Full Day', 'People', 'My trips');
  expect(screen.getByRole('header', { name: '1 on now, 2 later today' })).toBeTruthy();
});

it('says what fits the free hours first, and that nothing fits last', async () => {
  const [a, b] = [event('a', 30), event('b', 40)];
  mockPulse = { status: 'open_tonight', events: [a, b], buckets: { fitsAvailability: [b], openNearby: [a], flexible: [] } };
  const view = await render(<Pulse />);
  inOrder('Event b', 'Fits your time', 'Fits your time', 'Event b', 'Also nearby');
  expect(screen.queryByText('No plans fit your availability yet.')).toBeNull();
  mockPulse = { status: 'open_tonight', events: [a, b], buckets: { fitsAvailability: [], openNearby: [a, b], flexible: [] } };
  await view.rerender(<Pulse />);
  inOrder('Also nearby', 'No plans fit your availability yet.');
});

it('with no connection says so once, and one button asks for everything again', async () => {
  mockPulse = { error: 'City events unavailable' };
  mockLive = { error: 'offline' };
  await render(<Pulse />);
  expect(screen.getAllByText('City events are not loading')).toHaveLength(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(mockRefreshCity).toHaveBeenCalledTimes(1);
  expect(mockRefreshLive).toHaveBeenCalledTimes(1);
});

it('keeps the tickets of Live Pulse when only the list of the city does not come, and says so below', async () => {
  mockPulse = { error: 'City events unavailable' };
  mockLive = { items: [live('a', 10)] };
  await render(<Pulse />);
  inOrder('Live a', 'City events are not loading', 'Try again');
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(mockRefreshCity).toHaveBeenCalledTimes(1);
});

it('says that it is loading, and that the calendar is empty, each once', async () => {
  mockPulse = { loading: true };
  mockLive = { loading: true };
  const view = await render(<Pulse />);
  expect(screen.getByText('Taking the pulse of Tokyo…')).toBeTruthy();
  expect(screen.queryByText('Loading city events…')).toBeNull();
  mockPulse = {}; mockLive = {};
  await view.rerender(<Pulse />);
  expect(screen.getAllByText(/^Nothing on the calendar in Tokyo today$/)).toHaveLength(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Create a plan' }));
  expect(router.push).toHaveBeenCalledWith('/trip/new');
});

it('calls the calendar empty only once the city has answered, also when Live Pulse was faster', async () => {
  mockPulse = { loading: true };
  mockLive = { items: [live('t', 0, { item_type: 'trip', title: 'A trip' })] };
  const view = await render(<Pulse />);
  expect(screen.getByText('Taking the pulse of Tokyo…')).toBeTruthy();
  expect(screen.queryByText(/^Nothing on the calendar/)).toBeNull();
  mockPulse = {};
  await view.rerender(<Pulse />);
  expect(screen.getByText('Nothing on the calendar in Tokyo today')).toBeTruthy();
});

it('without a city asks for one, and offers the ways to plan right below', async () => {
  mockCity = null;
  await render(<Pulse />);
  inOrder('next?', 'Choose a city', 'My trips', 'Live Pulse');
});

it('as a preview claims nothing about the city', async () => {
  mockConfigured = false;
  await render(<Pulse />);
  expect(screen.getByText('Live events are not part of this preview.')).toBeTruthy();
  expect(words()).not.toContain('on now');
  expect(words()).not.toContain('Nothing on the calendar');
});
