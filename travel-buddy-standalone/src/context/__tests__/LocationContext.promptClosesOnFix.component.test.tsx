/**
 * The "Turn on location" sheet closes when location arrives.
 *
 * On the owner's iPhone (2026-10-22, release 9d3dc5d0): tap "Enable Location" → "Detecting…" → back to "Enable
 * Location" with the sheet still open, so the only way on was "Choose City Manually". Only `dismissPermissionPrompt`
 * and `openCityPicker` ever hid the sheet; a fix that succeeded while it was up left it there over the city it had
 * just found. And a fix that FAILED went back to the button with no word of why.
 *
 * Through the REAL provider and the REAL sheet (location hook, preferences and session stubbed):
 *   1. the sheet is up while there is no location, and closes once `locationState.ok` turns true;
 *   2. a failed attempt shows the hook's userMessage in the sheet.
 */
import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, render, screen } from '@testing-library/react-native';

const mockState = {
  locationState: {
    ok: false, permissionStatus: 'granted', source: 'none', freshness: 'unavailable',
    coords: null as null | { lat: number; lng: number; accuracyMeters: number | null },
    place: { id: '', type: 'city', name: '', displayName: '', country: null, countryCode: null, region: null, city: null, district: null, lat: null, lng: null, timezone: null, source: 'manual' },
    lastUpdatedAt: null, userMessage: null as string | null,
  },
  isLoading: false,
};
// NOTE: intentionally exhaustive — the real hook reaches expo-location (native) and the network.
jest.mock('../../hooks/useActiveLocation.ts', () => ({
  useActiveLocation: () => ({
    locationState: mockState.locationState, isLoading: mockState.isLoading,
    requestLocation: jest.fn(), refreshLocation: jest.fn(), setManualCity: jest.fn(), clearManualCity: jest.fn(), getLocationForFeature: jest.fn(),
  }),
}));
// NOTE: intentionally exhaustive — the real hook fetches /api/me/location-preferences.
jest.mock('../../hooks/useLocationPreferences.ts', () => ({
  useLocationPreferences: () => ({ prefs: {}, isLoading: false, refresh: jest.fn() }),
}));
// NOTE: intentionally exhaustive — vary accounts without real sign-in.
const mockLogin = { isAuthed: false, userId: '', sessionRevision: 1 };
jest.mock('../SessionContext.tsx', () => ({
  useSession: () => mockLogin,
}));

import { LocationProvider, useLocationContext } from '../LocationContext.tsx';
import { LocationPermissionPrompt } from '../../components/LocationPermissionPrompt.tsx';

const ctx: { dismiss?: () => void; requireLocation?: (f?: string) => void; chooseCity?: () => void; closeCities?: () => void } = {};
function Probe() {
  const location = useLocationContext();
  ctx.requireLocation = location.requireLocation;
  ctx.dismiss = location.dismissPermissionPrompt;
  ctx.chooseCity = location.openCityPicker;
  ctx.closeCities = location.closeCityPicker;
  return null;
}
const tree = () => <LocationProvider><Probe /><LocationPermissionPrompt /></LocationProvider>;

beforeEach(() => {
  mockState.locationState = { ...mockState.locationState, ok: false, coords: null, userMessage: null };
  mockState.isLoading = false;
});

describe('LocationPermissionPrompt — closes on a fix, explains a failure', () => {
  it('1. the sheet closes once location arrives', async () => {
    const view = await render(tree());
    await act(async () => { ctx.requireLocation?.('home'); });
    expect(screen.getByRole('header', { name: 'Turn on location' })).toBeTruthy();

    // requestLocation succeeded: the hook now reports a fix.
    mockState.locationState = { ...mockState.locationState, ok: true, coords: { lat: 25.76, lng: -80.19, accuracyMeters: 20 } };
    await view.rerender(tree());
    await act(async () => {});
    expect(screen.queryByRole('header', { name: 'Turn on location' })).toBeNull();
  });

  it('2. a failed attempt says why instead of silently resetting to the button', async () => {
    const view = await render(tree());
    await act(async () => { ctx.requireLocation?.('home'); });
    expect(screen.getByText('Enable Location')).toBeTruthy();

    mockState.locationState = { ...mockState.locationState, userMessage: 'Location timed out. Try again outside or choose a city.' };
    await view.rerender(tree());
    await act(async () => {});
    expect(screen.getByRole('header', { name: 'Turn on location' })).toBeTruthy();
    expect(screen.getByText('Location timed out. Try again outside or choose a city.')).toBeTruthy();
  });
});

describe('Not Now is remembered for thirty days per account', () => {
  const day = 86_400_000;
  const advance = async (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
  const shown = () => screen.queryByText('Not Now');
  beforeEach(async () => {
    jest.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
    await AsyncStorage.clear();
    Object.assign(mockLogin, { isAuthed: true, userId: 'first', sessionRevision: 1 });
    mockState.locationState.permissionStatus = 'prompt';
  });
  afterEach(() => { jest.useRealTimers(); mockLogin.isAuthed = false; });

  it('survives process loss and opens at day 30, never on day 29', async () => {
    const view = await render(tree());
    await advance(2000);
    expect(shown()).toBeTruthy();
    await act(async () => ctx.dismiss?.());
    await view.unmount();
    await advance(29 * day);
    await render(tree());
    await advance(day - 1);
    expect(shown()).toBeNull();
    await advance(1);
    expect(shown()).toBeTruthy();
  });

  it('an explicit feature can reopen early, and a different account has its own clock', async () => {
    const v = await render(tree());
    await advance(2000);
    await act(async () => ctx.dismiss?.());
    await act(async () => ctx.requireLocation?.('map'));
    expect(shown()).toBeTruthy();
    await act(async () => ctx.dismiss?.());
    mockLogin.userId = 'second';
    await v.rerender(tree());
    await advance(2000);
    expect(shown()).toBeTruthy();
    mockLogin.userId = 'first';
    mockLogin.sessionRevision++;
    await v.rerender(tree());
    await advance(2000);
    expect(shown()).toBeNull();
  });

  it('leaving the list of cities without a choice does not bring the sheet back until the next start', async () => {
    const view = await render(tree());
    await advance(2000);
    expect(shown()).toBeTruthy();
    await act(async () => ctx.chooseCity?.());
    await act(async () => ctx.closeCities?.());
    await advance(day);
    expect(shown()).toBeNull();
    // It was not "Not Now", so nothing was stored and the next start may ask.
    await view.unmount();
    await render(tree());
    await advance(2000);
    expect(shown()).toBeTruthy();
  });

  it('never prompts after an OS denial, even on demand', async () => {
    mockState.locationState.permissionStatus = 'denied';
    await render(tree());
    await act(async () => ctx.requireLocation?.('map'));
    await advance(day);
    expect(shown()).toBeNull();
  });
});
