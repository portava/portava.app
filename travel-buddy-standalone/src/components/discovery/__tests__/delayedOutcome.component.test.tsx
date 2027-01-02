/**
 * A reply that lands after the card or sheet moved on to another place credits
 * the place that was acted on, under the exposure it was issued with, and never
 * the one now showing. The same place ID served twice has two exposures.
 *
 * Real: PlaceCard, PlaceDetailSheet, TripWishlistPicker. Synthetic: the reporting
 * hook (its wire is useRankOutcome's own suite), services and places.
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';

const mockSave = jest.fn();
const mockDismiss = jest.fn();
// NOTE: exhaustive by design; every report a card or sheet can make.
jest.mock('../../../hooks/useRankOutcome', () => ({
  useRankOutcome: () => ({ reportTap: jest.fn(), reportSave: mockSave, reportDismiss: mockDismiss, reportJoin: jest.fn(), reportRsvp: jest.fn(), reportTripAdd: jest.fn() }),
}));
// NOTE: exhaustive by design; the real module loads the Supabase chain.
jest.mock('../../../services/discovery', () => ({
  getPlaceLiveStatusCached: async () => null, getPlaceLiveStatus: async () => null, getWikidataEnrichment: async () => null,
}));
jest.mock('../../../hooks/useFsqPhoto', () => ({ ...jest.requireActual('../../../hooks/useFsqPhoto'), useFsqPhoto: () => null }));
const mockPending: ((value: unknown) => void)[] = [];
const mockDeferred = () => new Promise((resolve) => { mockPending.push(resolve); });
// NOTE: exhaustive by design; the bookmark calls these two components make.
jest.mock('../../../services/collections', () => ({
  checkSaved: async () => ({ saved: false }), saveItem: () => mockDeferred(), unsaveItem: async () => true, toggleSave: () => mockDeferred(),
}));
// NOTE: exhaustive by design; the device bookmark calls of the card and picker.
jest.mock('../../../services/discoveryBookmarks', () => ({ getSavedListIds: async () => new Set(), toggleSave: () => mockDeferred() }));
// NOTE: exhaustive by design; the picker's one trip read.
jest.mock('../../../services/trips', () => ({ listMyTrips: async () => [{ id: 'trip-1', title: 'Da Nang week' }] }));
// NOTE: exhaustive by design; the shared trip list accepts the add.
jest.mock('../../../features/trips/savedPlaces/tripSavedPlacesSync', () => ({ applyTripSaveToggle: async () => ({ state: 'saved' }) }));
// NOTE: exhaustive by design; the real controller renders its whole picker tree.
jest.mock('../../PlanPickerController', () => ({ usePlanPicker: () => ({ open: jest.fn(), isAdded: () => false }) }));
// NOTE: exhaustive by design; safe-area native measurements.
jest.mock('../../../hooks/useBottomInset', () => ({ usePlainBottomInset: () => 0 }));

// NOTE: expo-image pulls in native modules that crash under jest-expo.
// DisplayMediaImage is mocked to render its `fallback` prop when uri is null,
// which mirrors the real component's behaviour.
jest.mock('../../ui/DisplayMediaImage.tsx', () => ({
  DisplayMediaImage: ({ uri, fallback, children, testID }: any) => {
    const { View } = require('react-native');
    if (!uri && fallback) return <View testID={testID ?? 'display-media-image'}>{fallback}</View>;
    return <View testID={testID ?? 'display-media-image'}>{children ?? null}</View>;
  },
  MediaFallback: ({ label, icon }: any) => {
    const { Text: T, View } = require('react-native');
    return (
      <View testID="media-fallback">
        {icon ?? null}
        {label ? <T testID="media-fallback-label">{label}</T> : null}
      </View>
    );
  },
}));

import { ResolvedLocationContext } from '../../../context/locationContextValue.ts';
import { PlaceCard } from '../PlaceCard.tsx';
import { PlaceDetailSheet } from '../PlaceDetailSheet.tsx';

const place = (id: string, exposure: string): any => ({
  id, name: `Place ${id}`, category: 'food', type: 'cafe', description: null, distanceKm: null, lat: 16, lng: 108, tags: [],
  address: null, website: null, phone: null, openingHours: null, rating: null, isOpenNow: null, recommendationId: exposure,
});
const A = place('a', 'exposure-a-000000000001');
const B = place('b', 'exposure-b-000000000001');
const A_AGAIN = place('a', 'exposure-a-000000000002');
const onDismissed = jest.fn();
const card = (p: any) => <PlaceCard place={p} onPress={jest.fn()} onAddToPlan={jest.fn()} rankSurface="discovery" onDismissed={onDismissed} />;
const sheet = (p: any) => (
  <ResolvedLocationContext.Provider value={{} as any}>
    <PlaceDetailSheet place={p} visible onClose={jest.fn()} onAddToPlan={jest.fn()} rankSurface="discovery" />
  </ResolvedLocationContext.Provider>
);
const settle = () => act(async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); });
const answer = async (value: unknown) => { await act(async () => { mockPending.splice(0).forEach((r) => r(value)); }); await settle(); };

beforeEach(() => { mockPending.length = 0; mockSave.mockReset(); onDismissed.mockReset(); mockDismiss.mockReset().mockImplementation(() => mockDeferred()); });

describe.each([['another place', B], ['the same place under a new exposure', A_AGAIN]])('moved on to %s before the reply', (_name, next) => {
  const onlyA = () => mockSave.mock.calls.every(([id, exposure]) => id === A.id && exposure === A.recommendationId);

  it('card: a late save is never credited to what is showing now', async () => {
    const view = await render(card(A)); await settle();
    await act(async () => { fireEvent.press(view.getByTestId('place-card-save-a')); });
    expect(mockPending).toHaveLength(1);
    await view.rerender(card(next)); await settle();
    await answer(true);
    expect(onlyA()).toBe(true);
  });

  it('sheet: a late save is credited to the place it was made on', async () => {
    const view = await render(sheet(A)); await settle();
    await act(async () => { fireEvent.press(view.getByTestId('place-sheet-save')); });
    await view.rerender(sheet(next)); await settle();
    await answer(true);
    expect(mockSave.mock.calls).toEqual([[A.id, A.recommendationId]]);
  });

  it('card: a late trip add is credited to the place it was made on', async () => {
    const view = await render(card(A)); await settle();
    await act(async () => { fireEvent.press(view.getByTestId('place-card-wishlist-a')); }); await settle();
    await act(async () => { fireEvent.press(view.getByText('Da Nang week')); });
    expect(mockPending).toHaveLength(1);
    await view.rerender(card(next)); await settle();
    await answer({ added: true });
    expect(mockSave.mock.calls).toEqual([[A.id, A.recommendationId]]);
  });

  it('card: a late hide removes and reports only the place that was hidden', async () => {
    const view = await render(card(A)); await settle();
    await act(async () => { fireEvent.press(view.getByTestId('place-card-dismiss-a')); });
    await view.rerender(card(next)); await settle();
    await answer(true);
    expect(mockDismiss.mock.calls).toEqual([[A.id, A.recommendationId]]);
    expect(onDismissed.mock.calls).toEqual([[A.id]]);
  });
});

it('a reply that lands on the same card is credited to it (positive control)', async () => {
  const view = await render(card(A)); await settle();
  await act(async () => { fireEvent.press(view.getByTestId('place-card-save-a')); });
  await answer(true);
  expect(mockSave.mock.calls).toEqual([[A.id, A.recommendationId]]);
});
