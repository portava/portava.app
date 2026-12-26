/**
 * A community place that is saved on its detail sheet shows as saved on its card once the sheet is closed: the screen
 * says whose sheet is open, and that card, no other, then asks for its saved state again.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, render, screen } from '@testing-library/react-native';

const mockCheckSaved = jest.fn();
// NOTE: exhaustive by design; the saved state is the controlled boundary.
jest.mock('../../../services/collections', () => ({ checkSaved: (...args: unknown[]) => mockCheckSaved(...args), saveItem: jest.fn(), unsaveItem: jest.fn() }));
const mockPlaces = jest.fn();
// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../services/discovery', () => ({ getDiscoveryPlaces: async () => ({ ok: true, data: { places: mockPlaces(), total: 2 } }), getCachedDiscoveryPlaces: () => null, getPlaceLiveStatusCached: async () => null }));
// NOTE: exhaustive by design; no device bookmarks in this suite.
jest.mock('../../../services/discoveryBookmarks', () => ({ getSavedListIds: async () => new Set() }));
// NOTE: intentionally exhaustive — the real hook fetches from a remote API.
jest.mock('../../../hooks/usePopularCities', () => ({ usePopularCities: () => ({ places: [], loading: false }) }));
// NOTE: exhaustive by design; the reporting wire is useRankOutcome's own suite.
jest.mock('../../../hooks/useRankOutcome', () => ({ useRankOutcome: () => ({ reportTap: jest.fn(), reportSave: jest.fn() }) }));
jest.mock('../../../hooks/useFsqPhoto', () => ({ ...jest.requireActual('../../../hooks/useFsqPhoto'), useFsqPhoto: () => null }));
// NOTE: exhaustive by design; the real controller renders its whole picker tree.
jest.mock('../../PlanPickerController', () => ({ usePlanPicker: () => ({ open: jest.fn(), isAdded: () => false }) }));
const Null = () => null;
// NOTE: expo-image pulls in native modules that crash under jest-expo.
jest.mock('../../ui/DisplayMediaImage.tsx', () => ({ DisplayMediaImage: Null, MediaFallback: Null }));
// NOTE: not under test.
jest.mock('../TripWishlistPicker', () => ({ TripWishlistPicker: Null }));
// NOTE: not under test.
jest.mock('../PlaceSkeleton', () => ({ PlaceSkeletonList: Null }));
// NOTE: not under test.
jest.mock('../../selectors/GlobalPlacePicker', () => ({ POPULAR: [], GlobalPlacePicker: Null }));

import { DiscoveryCategoryTab } from '../DiscoveryCategoryTab.tsx';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const place = (id: string, name: string) => ({ id, name, category: 'food', type: null, description: null, distanceKm: null, lat: null, lng: null, tags: [], address: null, openingHours: null, rating: null, isOpenNow: null });
const filters = { radiusKm: 10, openNow: false, minRating: null };
const noop = () => {};
const tab = (openPlaceId: string | null) => <DiscoveryCategoryTab category="food" destination="Cebu" filters={filters}
  onSelectPlace={noop} openPlaceId={openPlaceId} onAddToPlan={noop} onFiltersChange={noop} />;
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise(resolve => setTimeout(resolve, 0)); });

it('asks again for the card whose sheet was closed, and only for that one', async () => {
  mockPlaces.mockReturnValue([place(`db/${A}`, 'Noodles'), place(`db/${B}`, 'Bakery')]);
  mockCheckSaved.mockResolvedValue({ ok: true, saved: false, collectionIds: [] });
  await render(tab(null)); await settle();
  expect(mockCheckSaved.mock.calls).toEqual([['place', A], ['place', B]]);
  mockCheckSaved.mockClear();
  await screen.rerender(tab(`db/${A}`)); await settle();
  expect(mockCheckSaved).not.toHaveBeenCalled();
  mockCheckSaved.mockResolvedValue({ ok: true, saved: true, collectionIds: ['mine'] });
  await screen.rerender(tab(null)); await settle();
  expect(mockCheckSaved.mock.calls).toEqual([['place', A]]);
  expect(screen.getByRole('button', { name: 'Remove Noodles from saved' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Save Bakery' })).toBeTruthy();
});
