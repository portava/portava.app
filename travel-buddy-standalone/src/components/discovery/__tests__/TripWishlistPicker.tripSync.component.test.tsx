/**
 * WP-10 / TRIP-F25: "Save to trip" reaches the TRIP's shared list, and an
 * unsave the trip list refused is not shown as done (census-trips §77, WP10-D1).
 */
import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { render, fireEvent, waitFor } from '@testing-library/react-native';
import { TripWishlistPicker } from '../TripWishlistPicker.tsx';

jest.mock('../../../services/trips', () => ({
  ...jest.requireActual('../../../services/trips'),
  listMyTrips: jest.fn(),
}));
jest.mock('../../../services/discoveryBookmarks', () => ({
  ...jest.requireActual('../../../services/discoveryBookmarks'),
  toggleSave: jest.fn(),
  getSavedListIds: jest.fn(),
}));
jest.mock('../../../features/trips/savedPlaces/tripSavedPlacesSync.ts', () => ({
  ...jest.requireActual('../../../features/trips/savedPlaces/tripSavedPlacesSync.ts'),
  applyTripSaveToggle: jest.fn(),
}));

import { listMyTrips } from '../../../services/trips.ts';
import { toggleSave, getSavedListIds } from '../../../services/discoveryBookmarks.ts';
import { applyTripSaveToggle } from '../../../features/trips/savedPlaces/tripSavedPlacesSync.ts';

const mockList = listMyTrips as jest.MockedFunction<typeof listMyTrips>;
const mockToggle = toggleSave as jest.MockedFunction<typeof toggleSave>;
const mockSavedIds = getSavedListIds as jest.MockedFunction<typeof getSavedListIds>;
const mockApply = applyTripSaveToggle as jest.MockedFunction<typeof applyTripSaveToggle>;

const PLACE = { id: 'place-1', name: 'Café Nata', category: 'food', type: null, address: null, lat: null, lng: null };
const TRIP = {
  id: 'trip-a', ownerId: 'u1', title: 'Lisbon', destinationCity: 'Lisbon', destinationCountry: 'Portugal', neighborhoods: [],
  startDate: '2026-10-01', endDate: '2026-10-05', status: 'planning' as const, visibility: 'public' as const,
  travelStyle: null, openToMeet: true, coverUrl: null, progress: 0,
};

beforeEach(() => {
  jest.clearAllMocks();
  mockList.mockResolvedValue([TRIP] as any);
});

it('saving to a trip carries the save to the trip\'s shared list', async () => {
  mockSavedIds.mockResolvedValue(new Set());
  mockToggle.mockResolvedValue({ added: true, synced: true });
  mockApply.mockResolvedValue({ state: 'synced' });
  const onSaved = jest.fn();
  const { getByText } = await render(<TripWishlistPicker place={PLACE} visible onClose={jest.fn()} onSaved={onSaved} />);
  await waitFor(() => getByText('Lisbon'));
  await fireEvent.press(getByText('Lisbon'));
  await waitFor(() => expect(mockApply).toHaveBeenCalledWith('trip-a', expect.objectContaining({ id: 'place-1' }), true));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
});

it('an unsave the trip list refused is reported as a failure and the row stays saved', async () => {
  mockSavedIds.mockResolvedValue(new Set(['trip-a']));
  mockToggle.mockResolvedValue({ added: false, synced: true });
  mockApply.mockResolvedValue({ state: 'failed', detail: 'HTTP 500' });
  const onSaveFailed = jest.fn();
  const { getByText } = await render(<TripWishlistPicker place={PLACE} visible onClose={jest.fn()} onSaveFailed={onSaveFailed} />);
  await waitFor(() => getByText('Already saved'));
  await fireEvent.press(getByText('Lisbon'));
  await waitFor(() => expect(onSaveFailed).toHaveBeenCalled());
  expect(getByText('Already saved')).toBeTruthy();
});

describe('one place under its two served ids', () => {
  // Discovery and the map serve a community place as db/<uuid>, Compass as place:<uuid>.
  const UUID = 'aaaaaaaa-0000-4000-8000-000000000001';
  const DISCOVERY = `db/${UUID}`, COMPASS = `place:${UUID}`;
  const store = jest.requireActual('../../../services/discoveryBookmarks');
  const at = (id: string) => ({ ...PLACE, id });
  const saved = async () => (await store.listLocalSaved('trip-a')).map((entry: { id: string }) => entry.id).sort();
  const open = async (id: string) => {
    const view = await render(<TripWishlistPicker place={at(id)} visible onClose={jest.fn()} />);
    await waitFor(() => view.getByText('Lisbon'));
    return view;
  };

  beforeEach(async () => {
    await AsyncStorage.clear();
    store._setTestStorage(AsyncStorage);
    store._setTestToken(null);
    mockToggle.mockImplementation(store.toggleSave);
    mockSavedIds.mockImplementation(store.getSavedListIds);
    mockApply.mockResolvedValue({ state: 'synced' });
  });
  afterEach(() => { store._setTestToken(undefined); });

  it('stores a Compass place under the id that Discovery and the map use', async () => {
    const view = await open(COMPASS);
    await fireEvent.press(view.getByText('Lisbon'));
    await waitFor(() => view.getByText('Already saved'));
    expect(await saved()).toEqual([DISCOVERY]);
    expect(mockApply.mock.calls).toEqual([['trip-a', expect.objectContaining({ id: DISCOVERY }), true]]);
  });

  it.each([
    ['a Compass place saved from Discovery', COMPASS, [DISCOVERY]],
    ['a Compass place saved under the old id', COMPASS, [COMPASS]],
    ['a Discovery place saved under the old id', DISCOVERY, [COMPASS]],
    ['a Compass place saved from a pick on the map', COMPASS, [UUID]],
    ['a place saved twice before', COMPASS, [DISCOVERY, COMPASS]],
  ])('shows %s as saved, and one tap removes it from the trip', async (_name, id, stored) => {
    for (const entry of stored) await store.ensureSavedInList(at(entry), 'trip-a');
    await store.ensureSavedInList(at(COMPASS), 'trip-b');
    const view = await open(id);
    view.getByText('Already saved');
    await fireEvent.press(view.getByText('Lisbon'));
    await waitFor(() => expect(view.queryByText('Already saved')).toBeNull());
    expect(await saved()).toEqual([]);
    expect(mockApply.mock.calls.map(([, place, added]) => [place.id, added]).sort()).toEqual(stored.map(entry => [entry, false]).sort());
    expect(await store.listLocalSaved('trip-b')).toHaveLength(1);
  });

  it('keeps showing the place as saved while one of its two entries could not be removed', async () => {
    for (const entry of [DISCOVERY, COMPASS]) await store.ensureSavedInList(at(entry), 'trip-a');
    mockApply.mockImplementation(async (_trip, entry) => entry.id === COMPASS ? { state: 'failed', detail: 'HTTP 500' } : { state: 'synced' });
    const view = await open(COMPASS);
    await fireEvent.press(view.getByText('Lisbon'));
    await waitFor(() => view.getByText("Couldn't save. Tap to try again."));
    expect(view.getByText('Already saved')).toBeTruthy();
  });

  it.each(['place:editorial-1', 'gem:' + UUID, 'node/123', UUID])('leaves the id %s as it is', async (id) => {
    const view = await open(id);
    await fireEvent.press(view.getByText('Lisbon'));
    await waitFor(() => view.getByText('Already saved'));
    expect(await saved()).toEqual([id]);
  });
});
