/**
 * HM-F11 / HM-F13 browse routes: /memory/timeline, /memory/place-history,
 * /memory/people-history, /memory/saved.
 *
 * Each reads its own route and shows three honest states. The one that
 * matters most: a projection the server could NOT build is an error with a
 * retry, never "No memories yet" (DV-83).
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react-native';

const mockPush = jest.fn();
const grant = 'a'.repeat(64);
jest.mock('../../../src/services/tagDisplayWatch.ts', () => ({
  ...jest.requireActual('../../../src/services/tagDisplayWatch.ts'), retainTagDisplayWatch: () => () => {},
}));
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { setTagDisplayGrant } from '../../../src/services/tagDisplayPrivacy.ts';
let mockParams: Record<string, string> = {};

// NOTE: intentionally exhaustive — expo-router's real module needs a navigator.
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: (...a: unknown[]) => mockPush(...a) },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => void | (() => void)) => require('react').useEffect(cb, [cb]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const mockTimeline = jest.fn();
const mockPlace = jest.fn();
const mockPeople = jest.fn();
const mockSaved = jest.fn();
jest.mock('../../../src/services/memorySocial.ts', () => ({
  ...jest.requireActual('../../../src/services/memorySocial.ts'),
  getMemoryTimeline: (...a: unknown[]) => mockTimeline(...a),
  getMemoryPlaceHistory: (...a: unknown[]) => mockPlace(...a),
  getMemoryPeopleHistory: (...a: unknown[]) => mockPeople(...a),
  getSavedMemories: (...a: unknown[]) => mockSaved(...a),
}));

import TimelineRoute from '../timeline.tsx';
import PlaceHistoryRoute from '../place-history.tsx';
import PeopleHistoryRoute from '../people-history.tsx';
import SavedRoute from '../saved.tsx';

const M1 = '33333333-3333-4333-8333-000000000001';
const PLACE = '66666666-6666-4666-8666-666666666666';
const PERSON = '44444444-4444-4444-8444-444444444444';

beforeEach(() => {
  mockPush.mockReset(); mockTimeline.mockReset(); mockPlace.mockReset(); mockPeople.mockReset(); mockSaved.mockReset();
  mockParams = {};
});

describe('/memory/timeline', () => {
  it('lists the owner timeline and opens a memory', async () => {
    mockTimeline.mockResolvedValue({ ok: true, truncated: false, rows: [{ memory_id: M1, occurred_at: '2026-09-01T00:00:00Z', title: 'Hoi An', location_city: 'Hoi An', location_country: 'Vietnam', media_count: 3, people: ['x'] }] });
    await render(<TimelineRoute />);
    expect(await screen.findByText('Hoi An')).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByTestId(`memory-row-${M1}`)); });
    expect(mockPush).toHaveBeenCalledWith(`/memory/${M1}`);
  });

  it('an unbuildable timeline is an error with a retry — never "No memories yet"', async () => {
    mockTimeline.mockResolvedValueOnce({ ok: false, kind: 'degraded_unavailable', message: 'We could not build your timeline. Please try again.' });
    await render(<TimelineRoute />);
    expect(await screen.findByText('We could not build your timeline. Please try again.')).toBeTruthy();
    expect(screen.queryByTestId('memory-rows-empty')).toBeNull();
    mockTimeline.mockResolvedValueOnce({ ok: true, truncated: false, rows: [] });
    await act(async () => { fireEvent.press(screen.getByTestId('memory-rows-retry')); });
    expect(await screen.findByTestId('memory-rows-empty')).toBeTruthy();
    expect(mockTimeline).toHaveBeenCalledTimes(2);
  });

  it('a truncated timeline says so', async () => {
    mockTimeline.mockResolvedValue({ ok: true, truncated: true, rows: [{ memory_id: M1, occurred_at: '2026-09-01T00:00:00Z', title: 'Hoi An', location_city: null, location_country: null }] });
    await render(<TimelineRoute />);
    expect(await screen.findByText('Showing the most recent part of this list.')).toBeTruthy();
  });
});

describe('/memory/place-history', () => {
  it('asks for the place it was given', async () => {
    mockParams = { placeId: PLACE, label: 'Hoi An' };
    mockPlace.mockResolvedValue({ ok: true, truncated: false, rows: [{ memory_id: M1, occurred_at: '2026-09-01T00:00:00Z', title: 'First time', location_city: 'Hoi An', location_country: null, visit_index: 1 }] });
    await render(<PlaceHistoryRoute />);
    expect(await screen.findByText('First time')).toBeTruthy();
    expect(mockPlace).toHaveBeenCalledWith(PLACE);
    expect(screen.getByText('Your history at Hoi An')).toBeTruthy();
  });
});

describe('/memory/people-history', () => {
  it('a blocked or unshared person reads as "no shared history", not as an empty success', async () => {
    mockParams = { personId: PERSON, name: 'Bea' };
    mockPeople.mockResolvedValue({ ok: false, kind: 'not_found', message: 'No shared history' });
    await render(<PeopleHistoryRoute />);
    expect(await screen.findByText('There is no shared history with this person.')).toBeTruthy();
    expect(mockPeople).toHaveBeenCalledWith(PERSON);
  });
});

describe('/memory/saved', () => {
  it('lists the saved shelf', async () => {
    mockSaved.mockResolvedValue({ ok: true, truncated: false, memories: [{ id: M1, title: 'Lisbon light', locationCity: 'Lisbon', locationCountry: 'Portugal', createdAt: '2026-09-01T00:00:00Z', startsAt: null, owner: { id: 'o', name: 'Olive', handle: 'olive', avatarUrl: null } }] });
    await render(<SavedRoute />);
    expect(await screen.findByText('Lisbon light')).toBeTruthy();
  });

  it('an empty shelf is empty; an unreadable one is an error', async () => {
    mockSaved.mockResolvedValueOnce({ ok: true, truncated: false, memories: [] });
    await render(<SavedRoute />);
    expect(await screen.findByText('Nothing saved yet')).toBeTruthy();
  });

  it('an unreadable shelf is an error', async () => {
    mockSaved.mockResolvedValueOnce({ ok: false, kind: 'degraded_unavailable', message: 'We could not load your saved memories. Please try again.' });
    await render(<SavedRoute />);
    expect(await screen.findByTestId('memory-rows-error')).toBeTruthy();
    expect(screen.queryByText('Nothing saved yet')).toBeNull();
  });
});

it('hides by-person rows and navigation after revocation, ignores a name in the URL, and requires a fresh read on reconnect', async () => {
  setDiscoveryViewerFromSession('viewer'); setTagDisplayGrant('viewer', grant);
  mockParams = { personId: PERSON, name: '@withdrawn-route-param' };
  const rows = [{ memory_id: M1, title: 'Shared Sunday', location_city: 'Lisbon' }];
  let finish!: (value: unknown) => void;
  mockPeople.mockResolvedValueOnce({ ok: true, tagDisplayGrant: grant, rows, truncated: false })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await render(<PeopleHistoryRoute />);
  expect(await screen.findByText('Shared Sunday')).toBeTruthy();
  expect(screen.queryByText(/withdrawn-route-param/)).toBeNull();
  await act(() => { setTagDisplayGrant('viewer', null); });
  expect(screen.queryByText('Shared Sunday')).toBeNull();
  await act(() => { setTagDisplayGrant('viewer', grant); });
  expect(screen.queryByText('Shared Sunday')).toBeNull();
  await act(() => finish({ ok: true, tagDisplayGrant: grant, rows: [], truncated: false }));
  expect(await screen.findByText('No shared memories yet')).toBeTruthy();
});

it('removes stale companion counts from an open timeline while keeping title, media and place', async () => {
  setDiscoveryViewerFromSession('viewer'); setTagDisplayGrant('viewer', grant);
  mockTimeline.mockResolvedValue({ ok: true, tagDisplayGrant: grant, truncated: false, rows: [{
    memory_id: M1, title: 'City walk', media_count: 3, people: [PERSON], location_city: 'Lisbon',
  }] });
  await render(<TimelineRoute />);
  expect(await screen.findByText(/with 1 person/)).toBeTruthy();
  await act(() => { setTagDisplayGrant('viewer', 'b'.repeat(64)); });
  expect(screen.queryByText(/with 1 person/)).toBeNull();
  expect(screen.getByText('City walk')).toBeTruthy();
  expect(screen.getByText('3 photos')).toBeTruthy();
  expect(screen.getByText('Lisbon')).toBeTruthy();
});
