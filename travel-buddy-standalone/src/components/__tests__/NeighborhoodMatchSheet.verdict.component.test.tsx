/**
 * Verdict-card tests for the LocationCheckSheet sub-component.
 *
 * Kept in a separate file from NeighborhoodMatchSheet.component.test.tsx per
 * the two-file rule: a second async Modal mount in the same file poisons the
 * RNTL React 19 renderer act() scope for all preceding tests.
 *
 * LocationCheckSheet is exported from NeighborhoodMatchSheet.tsx so it can be
 * rendered in isolation here — avoiding the full two-step navigation chain.
 *
 * Covers:
 *   - Successful location check renders real API verdict fields
 *     (verdict label, distance, area fit with match score, nearest saved places,
 *      center-of-gravity shares, "Check another" CTA)
 */
import React from 'react';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';

// ── Mocks ─────────────────────────────────────────────────────────────────────

// NOTE: exhaustive — LocationCheckSheet itself doesn't use expo-router; useFocusEffect
// is included because useTripSavedPlaces (now called by LocationCheckSheet) calls it.
// Spreading jest.requireActual would pull in native modules that crash the test runner.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useFocusEffect: (cb: () => void) => { cb(); },
}));

// NOTE: exhaustive — LocationCheckSheet only uses useSafeAreaInsets
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

// NOTE: exhaustive — only the three service functions used by NeighborhoodMatchSheet
jest.mock('../../services/neighborhoods.ts', () => ({
  fetchNeighborhoodMatch: jest.fn(),
  setTripAreaPreferences: jest.fn(),
  runLocationCheck: jest.fn(),
}));

// NOTE: exhaustive — only useTripSavedPlaces is needed; the real module imports
// AsyncStorage and native Supabase packages that crash the test runner. Returning
// empty places keeps this test focused on verdict-card rendering, not the picker.
jest.mock('../../hooks/useTripSavedPlaces.ts', () => ({
  useTripSavedPlaces: () => ({ places: [], loading: false }),
}));

let mockPick: (place: unknown) => void = () => { throw new Error('the search is not open'); };
// NOTE: the search is another component's business; here it hands over one place.
jest.mock('../selectors/GlobalPlacePicker', () => ({
  GlobalPlacePicker: ({ visible, onSelect }: { visible: boolean; onSelect: (place: unknown) => void }) => { if (visible) mockPick = onSelect; return null; },
}));

// ── Fixtures ──────────────────────────────────────────────────────────────────

const TRIP_ID = 'trip-nb-verdict-1';

// Real backend response shape for POST /api/trips/:id/location-check
const LOCATION_VERDICT = {
  verdict: 'good_fit' as const,
  distanceToCenterOfGravityKm: 1.2,
  areaFit: { areaName: 'Old Town', matchScore: 0.87 },
  nearestSavedPlaces: [{ name: 'The Grand Hotel', distanceKm: 0.3 }],
  centerOfGravity: { lat: 48.8, lng: 2.35, shares: { nightlife: 0.45, food: 0.55 } },
  locatedPoints: 5,
  thresholdNote: 'good_fit ≤ 1 km',
};

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('LocationCheckSheet — verdict card rendering', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    const nb = require('../../services/neighborhoods.ts');
    nb.runLocationCheck.mockResolvedValue(LOCATION_VERDICT);
  });

  it('shows real API verdict fields after a successful location check', async () => {
    // Render LocationCheckSheet directly — avoids the two-step navigation
    // flow and its React 19 renderer budget limits.
    const { LocationCheckSheet } = require('../trip/NeighborhoodMatchSheet.tsx');
    const view = await render(
      React.createElement(LocationCheckSheet, {
        tripId: TRIP_ID,
        onClose: jest.fn(),
      }),
    );

    // Without a place nothing is asked.
    await act(async () => { fireEvent.press(view.getByText('Check location')); });
    expect(require('../../services/neighborhoods.ts').runLocationCheck).not.toHaveBeenCalled();

    // Nobody types coordinates: the place comes from the search.
    expect(view.queryByLabelText('Latitude')).toBeNull();
    await act(async () => { fireEvent.press(view.getByTestId('stay-search-place')); });
    await act(async () => { mockPick({ displayName: 'Hotel Lab, Paris', name: 'Hotel Lab', lat: 48.8, lng: 2.35 }); });
    expect(view.getByText('Hotel Lab, Paris')).toBeTruthy();

    // Submit — lat/lng now committed; waitFor drains the async runLocationCheck.
    fireEvent.press(view.getByText('Check location'));
    await waitFor(() => expect(view.getByTestId('verdict-label')).toBeTruthy());

    expect(require('../../services/neighborhoods.ts').runLocationCheck).toHaveBeenCalledWith(TRIP_ID, { lat: 48.8, lng: 2.35, name: 'Hotel Lab, Paris' });

    // Verdict string
    expect(view.getByText(/Good fit/)).toBeTruthy();

    // Distance to center of gravity
    expect(view.getByText(/1\.2 km/)).toBeTruthy();

    // Area fit name and match score
    expect(view.getByText(/Old Town/)).toBeTruthy();
    expect(view.getByText(/87% match/)).toBeTruthy();

    // Nearest saved place
    expect(view.getByText('The Grand Hotel')).toBeTruthy();

    // Center-of-gravity shares
    expect(view.getByText(/nightlife/)).toBeTruthy();
    expect(view.getByText(/45%/)).toBeTruthy();

    // "Check another" resets the form
    expect(view.getByText('Check another')).toBeTruthy();
  });
});
