/**
 * Component tests for PlaceCard — FSQ attribution label visibility.
 *
 * Covers:
 *   1. Attribution text renders when place.attribution is set (FSQ CC BY 4.0)
 *   2. No attribution text appears when place.attribution is null
 *   3. No attribution text appears when place.attribution is undefined
 *   4. Lead ruling D-67: the live open-now lookup carries the place's own
 *      coordinates (the server's identity anchor), and a card without them
 *      makes no lookup at all.
 *   5. Lead ruling D-67: stored hours are labelled "Listed hours", including
 *      beside a verified-live pill, and never appear bare.
 *
 * Run with:  pnpm test:component
 *
 * RNTL v14: render() is async — always await the mount helper.
 */

import React from 'react';
import { render, waitFor } from '@testing-library/react-native';
import { PlaceCard } from '../PlaceCard.tsx';
import type { DiscoveryPlace } from '../../../services/discovery.ts';
import { getPlaceLiveStatusCached } from '../../../services/discovery.ts';
import { getSavedListIds } from '../../../services/discoveryBookmarks.ts';

// ── Module mocks ──────────────────────────────────────────────────────────────

// NOTE: intentionally exhaustive — the real discovery module imports Supabase
// native internals that crash under jest-expo; only the live-status function is
// needed and we control its return value entirely in these attribution tests.
jest.mock('../../../services/discovery', () => ({
  getPlaceLiveStatusCached: jest.fn().mockResolvedValue(null),
}));

// NOTE: intentionally exhaustive — collections imports Supabase native modules
// that are not safe under jest-expo; only the stubs are needed here.
jest.mock('../../../services/collections', () => ({
  checkSaved: jest.fn().mockResolvedValue({ saved: false }),
  saveItem:   jest.fn().mockResolvedValue(true),
  unsaveItem: jest.fn().mockResolvedValue(true),
}));

// NOTE: intentionally exhaustive — discoveryBookmarks imports AsyncStorage
// (already globally mocked) and Supabase; the Set return is all that matters.
jest.mock('../../../services/discoveryBookmarks', () => ({
  getSavedListIds: jest.fn().mockResolvedValue(new Set()),
}));

// NOTE: intentionally exhaustive — the real PlanPickerController renders the
// full picker UI tree with Reanimated/portal internals; only isAdded is needed.
jest.mock('../../PlanPickerController', () => ({
  usePlanPicker: () => ({ open: jest.fn(), isAdded: () => false }),
}));

// NOTE: intentionally exhaustive — TripWishlistPicker pulls in its own service
// chain and Modal; stubbing to null prevents a secondary dependency cascade that
// is orthogonal to attribution rendering.
jest.mock('../TripWishlistPicker', () => ({
  TripWishlistPicker: () => null,
}));

// NOTE: expo-image pulls in native modules that crash under jest-expo.
// DisplayMediaImage is mocked to render its `fallback` prop when uri is null,
// which mirrors the real component's behaviour and keeps attribution tests stable.
jest.mock('../../ui/DisplayMediaImage.tsx', () => ({
  DisplayMediaImage: ({ uri, fallback, children, testID }: any) => {
    const { View } = require('react-native');
    if (!uri && fallback) {
      return <View testID={testID ?? 'display-media-image'}>{fallback}</View>;
    }
    return <View testID={testID ?? 'display-media-image'}>{children ?? null}</View>;
  },
  MediaFallback: ({ label, icon }: any) => {
    const { Text, View } = require('react-native');
    return (
      <View testID="media-fallback">
        {icon ?? null}
        {label ? <Text testID="media-fallback-label">{label}</Text> : null}
      </View>
    );
  },
}));

// NOTE: intentionally exhaustive — spreading requireActual pulls in native font
// loader internals that crash under jest-expo; plain value stubs suffice.

// ── Fixtures ──────────────────────────────────────────────────────────────────

// The attribution and opening-hours fixtures do not need a remote photo lookup.
jest.mock('../../../hooks/useFsqPhoto', () => ({
  ...jest.requireActual('../../../hooks/useFsqPhoto'),
  useFsqPhoto: () => null,
}));

const BASE_PLACE: DiscoveryPlace = {
  id:           'place-fsq-1',
  name:         'Café du Marché',
  category:     'food',
  type:         'café',
  description:  null,
  distanceKm:   null,
  lat:          48.8566,
  lng:          2.3522,
  tags:         [],
  address:      '12 Rue de Rivoli, Paris',
  website:      null,
  phone:        null,
  openingHours: null,
  rating:       null,
  isOpenNow:    null,
};

// ── Mount helper ──────────────────────────────────────────────────────────────

async function mountCard(place: DiscoveryPlace) {
  return render(
    <PlaceCard
      place={place}
      onPress={jest.fn()}
      onAddToPlan={jest.fn()}
    />,
  );
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('PlaceCard — FSQ attribution label', () => {
  afterEach(() => jest.clearAllMocks());

  it('renders the attribution text when place.attribution is set', async () => {
    const place: DiscoveryPlace = {
      ...BASE_PLACE,
      attribution: 'Foursquare CC BY 4.0',
    };

    const { getByText } = await mountCard(place);

    await waitFor(() => {
      expect(getByText('Foursquare CC BY 4.0')).toBeTruthy();
    });
  });

  it('does not render any attribution text when place.attribution is null', async () => {
    const place: DiscoveryPlace = {
      ...BASE_PLACE,
      attribution: null,
    };

    const { queryByText } = await mountCard(place);

    // Allow async effects (live-status, saved-count) to settle before asserting.
    await waitFor(() => expect(queryByText('Foursquare CC BY 4.0')).toBeNull());
  });

  it('does not render any attribution text when place.attribution is undefined', async () => {
    const place: DiscoveryPlace = {
      ...BASE_PLACE,
      // attribution omitted — field is optional in DiscoveryPlace
    };

    const { queryByText } = await mountCard(place);

    await waitFor(() => expect(queryByText('Foursquare CC BY 4.0')).toBeNull());
  });
});

describe('PlaceCard — live open-now lookup is anchored on the place (lead ruling D-67)', () => {
  afterEach(() => jest.clearAllMocks());

  it('passes the place\'s own coordinates with its name', async () => {
    await mountCard(BASE_PLACE);
    await waitFor(
      () => expect(getPlaceLiveStatusCached).toHaveBeenCalledWith('Café du Marché', { lat: 48.8566, lng: 2.3522 }),
      { timeout: 3000 },
    );
  });

  it('makes no lookup for a place without coordinates', async () => {
    await mountCard({ ...BASE_PLACE, id: 'place-nocoords', lat: null, lng: null });
    await new Promise((r) => setTimeout(r, 800)); // past the 600 ms viewport delay
    expect(getPlaceLiveStatusCached).not.toHaveBeenCalled();
  });
});

describe('PlaceCard — stored hours are labelled as listed hours (lead ruling D-67)', () => {
  afterEach(() => jest.clearAllMocks());

  it('labels the stored hours "Listed hours" and never shows them bare', async () => {
    const { getByTestId, queryByText } = await mountCard({ ...BASE_PLACE, id: 'place-hours-1', openingHours: 'Mo-Su 08:00-18:00' });
    expect(getByTestId('place-card-listed-hours')).toHaveTextContent('Listed hours: Mo-Su 08:00-18:00', { exact: true });
    expect(queryByText('Mo-Su 08:00-18:00')).toBeNull();
  });

  it('keeps the label beside a verified-live pill', async () => {
    (getPlaceLiveStatusCached as jest.Mock).mockResolvedValueOnce({
      available: true, openNow: true, source: 'foursquare', checkedAt: '2026-10-06T00:00:00Z',
      confidence: { sourceClass: 'verified_live', label: 'Verified live', checkedAt: '2026-10-06T00:00:00Z' },
    });
    const { findByText, getByTestId } = await mountCard({ ...BASE_PLACE, id: 'place-hours-2', openingHours: 'Mo-Su 08:00-18:00' });
    expect(await findByText('Open now', {}, { timeout: 3000 })).toBeTruthy();
    expect(getByTestId('place-card-listed-hours')).toHaveTextContent('Listed hours: Mo-Su 08:00-18:00', { exact: true });
  });
});

describe('PlaceCard — how many trips hold the place', () => {
  const UUID = 'aaaaaaaa-0000-4000-8000-000000000001';
  afterEach(() => { jest.mocked(getSavedListIds).mockResolvedValue(new Set()); });

  it.each([`place:${UUID}`, `db/${UUID}`])('counts a trip once for %s, under whichever of its ids it was saved', async (id) => {
    const lists: Record<string, string[]> = { [`db/${UUID}`]: ['trip-a', 'trip-b'], [`place:${UUID}`]: ['trip-b', 'trip-c'] };
    jest.mocked(getSavedListIds).mockImplementation(async (asked) => new Set(lists[asked]));
    const { getByText } = await mountCard({ ...BASE_PLACE, id });
    await waitFor(() => expect(getByText('Saved to 3 trips')).toBeTruthy(), { timeout: 3000 });
  });
});
