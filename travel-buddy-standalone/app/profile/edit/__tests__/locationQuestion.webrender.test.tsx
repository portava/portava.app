/**
 * Location refused, in a browser: "Open Settings" is not offered, because a browser cannot open them
 * (react-native-web has no Linking.openSettings) and the press did nothing. Real screens and
 * the real dialog; on a phone the button stays (useMediaPicker.permissions and others).
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useNavigation: () => ({ addListener: () => () => {} }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: the real module imports the Supabase client; these are all that the three screens and the save flow use of it.
jest.mock('../../../../src/services/profile', () => ({
  getMyProfile: jest.fn(async () => ({ ok: true, data: { id: 'me', username: 'traveler', handle: 'traveler', displayName: '', bio: '', dateOfBirth: null, ageGateRequired: false, homeCity: null, homeCountry: null, currentCity: null, spokenLanguages: [], interests: [] } })),
  updateMyProfile: jest.fn(), checkUsername: jest.fn(async () => ({ available: true })),
}));
// NOTE: exhaustive; the person has refused the location.
jest.mock('../../../../src/services/location', () => ({
  getCurrentGps: jest.fn(async () => ({ granted: false, lat: null, lng: null, accuracyMeters: null, error: 'permission_denied' })),
  reverseGeocodeToPlace: jest.fn(),
}));
// NOTE: the real context imports the Supabase client; only useSession is read.
jest.mock('../../../../src/context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'me', loading: false }) }));
// NOTE: exhaustive; the heavy city picker is not under test.
jest.mock('../../../../src/components/ManualCityPicker', () => ({ ManualCityPicker: () => null }));
// NOTE: exhaustive; the icon font is not part of what is offered.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
// NOTE: exhaustive; the insets are not under test.
jest.mock('../../../../src/hooks/useBottomInset', () => ({ PlainBottomFiller: () => null, usePlainBottomInset: () => 0, useBottomInset: () => 0, useLayoverAwareBottomInset: () => 0 }));

import { installWebAlert } from '../../../../src/lib/webAlert.ts';
import { WebAlertHost } from '../../../../src/components/WebAlertHost.tsx';
import { getCurrentGps, reverseGeocodeToPlace } from '../../../../src/services/location';
import { GpsLocationCapture } from '../../../../src/components/location/GpsLocationCapture.tsx';
import Onboarding from '../../../(auth)/onboarding.tsx';
import HomeBase from '../home-base.tsx';
import Identity from '../identity.tsx';

let root: Root;
beforeEach(() => { installWebAlert(); root = createRoot(document.body.appendChild(document.createElement('div'))); });
afterEach(async () => { await act(async () => { root.unmount(); }); document.body.innerHTML = ''; });

const show = (screen: React.ReactNode) => act(async () => { root.render(<><WebAlertHost />{screen}</>); });
const click = (node: Element | null) => act(async () => { (node as HTMLElement).click(); });
const byText = (text: string) => Array.from(document.querySelectorAll('[dir="auto"]')).filter((node) => node.textContent === text);
const locate = () => document.querySelectorAll('[aria-label="Use my current location"]');
const question = () => document.querySelector('[data-testid="web-alert"]');
const choices = () => Array.from(question()?.querySelectorAll('[role="button"]') ?? []).map((node) => node.textContent);

it.each([
  ['home base', <HomeBase />, 2],
  ['identity', <Identity />, 2],
  ['onboarding', <Onboarding />, 1],
])('%s: every location question offers only what works', async (name, screen, places) => {
  await show(screen);
  await act(async () => {});
  if (name === 'onboarding') { // its question comes after the name
    await act(async () => {
      const field = document.querySelector('input')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Traveler');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(document.querySelector('[data-testid="onboarding-next-btn"]'));
  }
  expect(locate()).toHaveLength(places);
  for (let i = 0; i < places; i++) {
    await click(locate()[i]);
    expect(question()!.textContent).toContain('Location permission is off');
    expect(choices()).toEqual(['Choose from list', 'Cancel']);
    await click(question()!.querySelectorAll('[role="button"]')[1]);
    expect(question()).toBeNull();
  }
});

it('the location field of a new place offers another try, not the settings or a map that a browser does not have', async () => {
  const captured = jest.fn();
  /** The real MapLocationPicker.web.tsx is only a page that says so; nothing may lead there. */
  const noMap = () => { expect(byText('Pick on map')).toHaveLength(0); expect(document.body.textContent).not.toMatch(/only available on iOS and Android|on the map/); };
  await show(<GpsLocationCapture onCapture={captured} openMapRequest={1} />);
  noMap();
  await click(byText('Use my current location')[0]);
  expect(document.body.textContent).toContain("Location permission is off. Allow it for this page in your browser's settings, then try again.");
  expect(byText('Open Settings')).toHaveLength(0);
  noMap();

  jest.mocked(getCurrentGps).mockResolvedValueOnce({ granted: true, lat: null, lng: null, accuracyMeters: null, error: 'timeout' } as never);
  await click(byText('Try again')[0]);
  expect(document.body.textContent).toContain("Couldn't get your location.");
  noMap();

  const place = { id: 'p', displayName: 'Hoi An', lat: 15.88, lng: 108.33 };
  jest.mocked(getCurrentGps).mockResolvedValueOnce({ granted: true, lat: 15.88, lng: 108.33, accuracyMeters: 5 } as never);
  jest.mocked(reverseGeocodeToPlace).mockResolvedValueOnce(place as never);
  await click(byText('Try again')[0]);
  expect(captured.mock.calls).toEqual([[place]]);
  expect(document.body.textContent).toContain('Location pinned');
});
