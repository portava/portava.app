/**
 * The place sheet and the trip wishlist picker are reused for one place after
 * another. A save or a read that started for an earlier place, or an earlier
 * account, must not change what the current one shows.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { AccessibilityInfo } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

// NOTE: both components are Modals; the stand-in renders synchronously.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const R = require('react');
  const MockModal = ({ children, visible }: { children?: React.ReactNode; visible?: boolean }) =>
    visible ? R.createElement(actual.View, null, children) : null;
  return new Proxy(actual, { get: (target, prop, receiver) => prop === 'Modal' ? MockModal : Reflect.get(target, prop, receiver) });
});
const mockReportSave = jest.fn();
// NOTE: intentionally exhaustive — the wire is covered by useRankOutcome's own suites.
jest.mock('../../../hooks/useRankOutcome', () => ({ useRankOutcome: () => ({ reportTap: jest.fn(), reportSave: mockReportSave }) }));
// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../services/discovery', () => ({
  getPlaceLiveStatus: async () => null, getWikidataEnrichment: async () => null,
}));
const mockToggle = jest.fn();
const mockCheck = jest.fn();
// NOTE: intentionally exhaustive — the save request is the controlled boundary.
jest.mock('../../../services/collections', () => ({
  toggleSave: (...args: unknown[]) => mockToggle(...args), checkSaved: (...args: unknown[]) => mockCheck(...args),
}));
const mockListTrips = jest.fn();
jest.mock('../../../services/trips', () => ({
  ...jest.requireActual('../../../services/trips'), listMyTrips: () => mockListTrips(),
}));
const mockSavedLists = jest.fn();
const mockToggleTrip = jest.fn();
jest.mock('../../../services/discoveryBookmarks', () => ({
  ...jest.requireActual('../../../services/discoveryBookmarks'),
  getSavedListIds: (...args: unknown[]) => mockSavedLists(...args), toggleSave: (...args: unknown[]) => mockToggleTrip(...args),
}));
const mockTripWrites: string[] = [];
// NOTE: intentional stub — the shared trip list is covered by its own suite.
jest.mock('../../../features/trips/savedPlaces/tripSavedPlacesSync', () => ({ applyTripSaveToggle: async (tripId: string) => { mockTripWrites.push(tripId); return { state: 'synced' }; } }));
// NOTE: intentional stub — safe-area native module.
jest.mock('../../../hooks/useBottomInset', () => ({ usePlainBottomInset: () => 0 }));
// NOTE: intentional stub — native image module.
jest.mock('../../ui/DisplayMediaImage.tsx', () => ({ DisplayMediaImage: () => null, MediaFallback: () => null }));
// NOTE: intentional stub — location is not under test.
jest.mock('../../../context/locationContextValue.ts', () => ({
  useResolvedLocation: () => ({ coords: null, source: 'none', freshness: 'unavailable', place: null }),
}));

import { PlaceDetailSheet } from '../PlaceDetailSheet.tsx';
import { TripWishlistPicker } from '../TripWishlistPicker.tsx';
import type { DiscoveryPlace } from '../../../services/discovery.ts';

const place = (id: string): DiscoveryPlace => ({
  id, name: `Place ${id}`, category: 'food', type: null, description: null, distanceKm: null, lat: null, lng: null, tags: [],
  address: null, website: null, phone: null, openingHours: null, rating: null, isOpenNow: null, recommendationId: `exposure-of-${id}`,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}
beforeEach(() => {
  jest.resetAllMocks();
  // The skeleton asks the phone; its answer was reset with the rest.
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  jest.spyOn(AccessibilityInfo, 'addEventListener').mockReturnValue({ remove: () => {} } as never);
  mockCheck.mockResolvedValue({ ok: true, saved: false });
  mockSavedLists.mockResolvedValue(new Set());
  _resetDiscoveryViewerScopeForTests();
  setDiscoveryViewerFromSession('traveler-a');
});

describe('place sheet bookmark', () => {
  const sheet = (id: string) => <PlaceDetailSheet place={place(id)} visible onClose={jest.fn()} onAddToPlan={jest.fn()} rankSurface="discovery" />;
  const tapSave = () => act(async () => { void fireEvent.press(screen.getByTestId('place-sheet-save')); });
  // The next tap sends the opposite of what the bookmark currently shows.
  const shownAsSaved = async () => {
    mockToggle.mockClear(); mockToggle.mockResolvedValue(true);
    await tapSave();
    return mockToggle.mock.calls[0]![2] as boolean;
  };

  it('a save that lands after another place opened marks only the place it was made on', async () => {
    const saving = deferred<boolean>();
    mockToggle.mockImplementationOnce(() => saving.promise);
    const view = await render(sheet('first'));
    await tapSave();
    await view.rerender(sheet('second'));
    await act(async () => saving.resolve(true));
    expect(mockReportSave.mock.calls).toEqual([['first', 'exposure-of-first']]);
    expect(await shownAsSaved()).toBe(false);
    expect(mockToggle.mock.calls[0]![1]).toBe('second');
    await view.unmount();
  });

  it('an older saved-state read does not undo a newer save', async () => {
    const reading = deferred<{ ok: boolean; saved: boolean }>();
    mockCheck.mockImplementationOnce(() => reading.promise);
    mockToggle.mockResolvedValueOnce(true);
    const view = await render(sheet('first'));
    await tapSave();
    await act(async () => reading.resolve({ ok: true, saved: false }));
    expect(await shownAsSaved()).toBe(true);
    await view.unmount();
  });

  it('control: an accepted save stays saved', async () => {
    mockToggle.mockResolvedValueOnce(true);
    const view = await render(sheet('first'));
    await tapSave();
    expect(await shownAsSaved()).toBe(true);
    await view.unmount();
  });
});

describe('trip wishlist picker', () => {
  const trip = (id: string) => ({ id, title: `Trip ${id}`, destinationCity: 'Cebu', destinationCountry: null });
  const onSaved = jest.fn();
  const picker = (value: DiscoveryPlace) => <TripWishlistPicker place={value} visible onClose={jest.fn()} onSaved={onSaved} />;
  const first = place('first'), second = place('second');

  it('a slow read for the first place does not mark trips for the second', async () => {
    const slow = deferred<Set<string>>();
    mockListTrips.mockResolvedValue([trip('one')]);
    mockSavedLists.mockImplementation((id: string) => id === 'first' ? slow.promise : Promise.resolve(new Set()));
    const view = await render(picker(first));
    await view.rerender(picker(second));
    await screen.findByText('Trip one');
    await act(async () => slow.resolve(new Set(['one'])));
    expect(screen.queryByText('Already saved')).toBeNull();
    await view.unmount();
  });

  it('the first place\'s saved trips are not shown while the second place loads', async () => {
    mockListTrips.mockResolvedValue([trip('one')]);
    mockSavedLists.mockResolvedValueOnce(new Set(['one'])).mockImplementation(() => new Promise(() => {}));
    const view = await render(picker(first));
    await screen.findByText('Already saved');
    await view.rerender(picker(second));
    expect(screen.queryByText('Already saved')).toBeNull();
    await view.unmount();
  });

  it('a save that lands after the place changed does not mark the new place', async () => {
    const saving = deferred<{ added: boolean }>();
    mockListTrips.mockResolvedValue([trip('one')]);
    mockToggleTrip.mockImplementationOnce(() => saving.promise);
    const view = await render(picker(first));
    await screen.findByText('Trip one');
    await act(async () => { void fireEvent.press(screen.getByText('Trip one')); });
    await view.rerender(picker(second));
    await screen.findByText('Trip one');
    await act(async () => saving.resolve({ added: true }));
    expect(mockToggleTrip.mock.calls[0]![0].id).toBe('first');
    expect(screen.queryByText('Already saved')).toBeNull();
    await view.unmount();
  });

  it('a re-render with a new object for the same place keeps the save in flight, its lock and its result', async () => {
    const saving = deferred<{ added: boolean }>();
    mockListTrips.mockResolvedValue([trip('one')]);
    mockToggleTrip.mockImplementationOnce(() => saving.promise);
    const view = await render(picker(first));
    await screen.findByText('Trip one');
    await act(async () => { void fireEvent.press(screen.getByText('Trip one')); });
    await view.rerender(picker({ ...first }));
    await act(async () => {});
    await act(async () => { void fireEvent.press(screen.getByText('Trip one')); });
    expect(mockToggleTrip).toHaveBeenCalledTimes(1);
    await act(async () => saving.resolve({ added: true }));
    expect(screen.getByText('Already saved')).toBeTruthy();
    await view.unmount();
  });

  it('an account switch removes the first account\'s trips and ignores its late list', async () => {
    const listA = deferred<unknown[]>();
    mockListTrips.mockResolvedValueOnce([trip('of-a')]).mockImplementationOnce(() => listA.promise).mockResolvedValue([trip('of-b')]);
    const view = await render(picker(first));
    await screen.findByText('Trip of-a');
    await view.rerender(picker(second));
    await act(async () => setDiscoveryViewerFromSession('traveler-b'));
    expect(screen.queryByText('Trip of-a')).toBeNull();
    await act(async () => listA.resolve([trip('of-a')]));
    expect(screen.queryByText('Trip of-a')).toBeNull();
    expect(screen.getByText('Trip of-b')).toBeTruthy();
    await view.unmount();
  });

  it('an account switch between the two writes of a save stops the second', async () => {
    const saving = deferred<{ added: boolean }>();
    mockTripWrites.length = 0;
    mockListTrips.mockResolvedValue([trip('one')]);
    mockToggleTrip.mockImplementationOnce(() => saving.promise);
    const view = await render(picker(first));
    await screen.findByText('Trip one');
    await act(async () => { void fireEvent.press(screen.getByText('Trip one')); });
    await act(async () => setDiscoveryViewerFromSession('traveler-b'));
    await act(async () => saving.resolve({ added: true }));
    expect(mockTripWrites).toEqual([]);
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.queryByText('Already saved')).toBeNull();
    await view.unmount();
  });

  it('control: a save on the open place marks it', async () => {
    mockListTrips.mockResolvedValue([trip('one')]);
    mockToggleTrip.mockResolvedValueOnce({ added: true });
    const view = await render(picker(first));
    await screen.findByText('Trip one');
    await act(async () => { void fireEvent.press(screen.getByText('Trip one')); });
    expect(screen.getByText('Already saved')).toBeTruthy();
    await view.unmount();
  });
});
