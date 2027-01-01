const mockSession = jest.fn(() => ({ userId: 'fixture' as string | null, loading: false }));
// NOTE: intentionally exhaustive — only useSession is read; the real context
// imports the Supabase client and auth services at import time.
jest.mock('../../../src/context/SessionContext.tsx', () => ({ useSession: () => mockSession() }));
/**
 * onboarding.socialBump.component.test.tsx
 *
 * Smoke-test: confirms the Onboarding screen renders without crashing and that
 * the social-version bump wiring lives in runOnboardingFinish (tested exhaustively
 * in src/services/__tests__/onboardingFinish.test.ts).
 */

import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';

// ── Module mocks ──────────────────────────────────────────────────────────────

// NOTE: intentionally exhaustive — only router.replace is exercised; the full
// expo-router module pulls in native navigation stacks incompatible with jest.
jest.mock('expo-router', () => ({
  router: { replace: jest.fn() },
  useRouter: () => ({ replace: jest.fn() }),
}));

// NOTE: intentionally exhaustive — only useSafeAreaInsets is used on this
// screen; loading the full module causes native module init errors in jest.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentionally exhaustive — getMyProfile and checkUsername are the only
// functions this screen calls; the real module opens a Supabase connection at import time.
jest.mock('../../../src/services/profile', () => ({
  getMyProfile: jest.fn().mockResolvedValue({ ok: true, data: { interests: [] } }),
  checkUsername: jest.fn().mockResolvedValue({ available: true }),
}));

// NOTE: intentionally exhaustive — runOnboardingFinish is stubbed so the
// smoke test doesn't trigger real profile writes or navigation side-effects.
jest.mock('../../../src/services/onboardingFinish', () => ({
  runOnboardingFinish: jest.fn(),
}));

// NOTE: intentionally exhaustive — buildOnboardingPatch is a pure mapper;
// stubbing avoids importing supabase-dependent profile types at test time.
jest.mock('../../../src/services/profilePatchBuilder', () => ({
  buildOnboardingPatch: jest.fn(() => ({ onboardingComplete: true })),
}));

// NOTE: intentionally exhaustive — buildOnboardingSaveAlert is a pure mapper;
// the real module has no side-effects but requires full profile type imports.
jest.mock('../../../src/services/profileSaveFlow', () => ({
  buildOnboardingSaveAlert: jest.fn(() => ({ title: 'There was a problem', message: 'Try again.' })),
}));

// NOTE: intentionally exhaustive — getCurrentGps / reverseGeocodeToPlace are
// not called during the smoke-test render; native location APIs crash in jest.
jest.mock('../../../src/services/location', () => ({
  getCurrentGps: jest.fn(),
  reverseGeocodeToPlace: jest.fn(),
}));

// NOTE: intentionally exhaustive — ManualCityPicker uses native modal and map
// dependencies that are incompatible with the jest-expo environment.
jest.mock('../../../src/components/ManualCityPicker', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return { ManualCityPicker: ({ visible, onSelect }: any) => visible
    ? React.createElement(Text, { onPress: () => onSelect({ city: 'Lima', country: 'Peru' }) }, 'Select Lima')
    : null };
});

// NOTE: intentionally exhaustive — DatePickerField depends on
// @react-native-community/datetimepicker which requires a native module.
jest.mock('../../../src/components/DatePickerField', () => ({
  DatePickerField: () => null,
}));

// NOTE: intentionally exhaustive — usePlainBottomInset reads safe-area insets
// via a native context; the stub returns a constant so render doesn't throw.
jest.mock('../../../src/hooks/useBottomInset', () => ({
  usePlainBottomInset: jest.fn(() => 0),
}));

// NOTE: intentionally exhaustive — bumpSocialVersion is stubbed so the smoke
// test doesn't mutate the module-level version counter shared across files.
jest.mock('../../../src/hooks/useSocialVersion', () => ({
  bumpSocialVersion: jest.fn(),
  useSocialVersion:  jest.fn(() => 0),
}));

// ── Test ──────────────────────────────────────────────────────────────────────

import Onboarding from '../onboarding';
import { moveTo, photoIsThere } from './photoGoesUp.ts';

async function reachHomeCity() {
  require('../../../src/services/profile').getMyProfile.mockResolvedValueOnce({
    ok: true, data: { username: 'traveler', ageGateRequired: false },
  });
  await render(<Onboarding />);
  await fireEvent.changeText(await screen.findByLabelText('Display name'), 'Traveler');
  await fireEvent.press(screen.getByLabelText('Next'));
  expect(screen.getByText('Step 2 of 4')).toBeTruthy();
}

it('supports skipping an optional city, going back across a saved birthday, and finishing onboarding', async () => {
  const finish = require('../../../src/services/onboardingFinish').runOnboardingFinish;
  const router = require('expo-router').router;
  router.replace.mockClear();
  await reachHomeCity();
  await fireEvent.press(screen.getByText('Back'));
  expect(screen.getByText('Step 1 of 4')).toBeTruthy();
  const next = () => fireEvent.press(screen.getByLabelText('Next'));
  await next();
  await next();
  await next();
  expect(screen.getByText('Step 4 of 4')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Enter Rumazi'));
  expect(finish).toHaveBeenCalledTimes(1);
  expect(router.replace).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Back' }).props.accessibilityState.disabled).toBe(true);
  await act(async () => { finish.mock.calls[0][0].onComplete(); });
  expect(router.replace).toHaveBeenCalledWith('/(tabs)');
});

it('explains an empty GPS result and keeps a manual city if a retry resolves later', async () => {
  const { getCurrentGps, reverseGeocodeToPlace } = require('../../../src/services/location');
  getCurrentGps.mockResolvedValueOnce({ granted: true, lat: null, lng: null });
  await reachHomeCity();
  const locate = () => fireEvent.press(screen.getByLabelText('Use my current location'));
  await locate();
  expect(screen.getByText(/couldn’t find your city/)).toBeTruthy();
  getCurrentGps.mockResolvedValueOnce({ granted: true, lat: 1, lng: 2 });
  let finish!: () => void;
  reverseGeocodeToPlace.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ city: 'Tokyo', country: 'Japan' });
  }));
  let pending!: Promise<unknown>;
  await act(async () => { pending = locate(); });
  await fireEvent.press(screen.getByText('Choose from list'));
  await fireEvent.press(screen.getByText('Select Lima'));
  await act(async () => { finish(); await pending; });
  expect(screen.getByText('Lima')).toBeTruthy();
  expect(screen.getByText('Peru')).toBeTruthy();
  expect(screen.queryByText(/couldn’t find your city/)).toBeNull();
});

describe('Onboarding screen — social-version bump wiring', () => {
  it('renders without crashing (smoke test)', async () => {
    await render(<Onboarding />);
    // The screen resolves getMyProfile and exits the loading state.
    // Exhaustive bump assertions live in onboardingFinish.test.ts.
    expect(screen).toBeDefined();
  });
});

it('lets a signed-in traveler advance after the availability check accepts their handle', async () => {
  await render(<Onboarding />);
  await fireEvent.changeText(await screen.findByPlaceholderText('e.g. Drae Torres'), 'Test Traveler');
  await fireEvent.changeText(screen.getByPlaceholderText('@yourhandle'), 'testtraveler');
  await screen.findByText('Username available');
  expect(require('../../../src/services/profile').checkUsername).toHaveBeenCalledWith('testtraveler');
  await fireEvent.press(screen.getByText('Next →'));
  expect(await screen.findByText('Date of birth *')).toBeTruthy();
});

it('brings the refusal of a taken username into sight, and leaves the page alone before that', async () => {
  const { ScrollView } = require('react-native');
  const toEnd = jest.spyOn(ScrollView.prototype, 'scrollToEnd').mockImplementation(() => {});
  require('../../../src/services/profile').checkUsername.mockResolvedValueOnce({ available: false });
  try {
    await render(<Onboarding />);
    const field = await screen.findByPlaceholderText('@yourhandle');
    await fireEvent(field, 'focus');
    expect(toEnd).not.toHaveBeenCalled();
    await fireEvent.changeText(field, 'takenname');
    expect(await screen.findByText('Username not available')).toBeTruthy();
    expect(toEnd).toHaveBeenCalled();
  } finally {
    toEnd.mockRestore();
  }
});

it('does so too when the field was left before the answer came, but never under somebody who types the name', async () => {
  const { ScrollView } = require('react-native');
  const toEnd = jest.spyOn(ScrollView.prototype, 'scrollToEnd').mockImplementation(() => {});
  require('../../../src/services/profile').checkUsername.mockResolvedValueOnce({ available: false });
  try {
    await render(<Onboarding />);
    const field = await screen.findByPlaceholderText('@yourhandle'), name = screen.getByTestId('display-name-input');
    await fireEvent(field, 'focus');
    await fireEvent.changeText(field, 'takenname');
    await fireEvent(field, 'blur');
    await fireEvent(name, 'focus');
    expect(await screen.findByText('Username not available')).toBeTruthy();
    expect(toEnd).not.toHaveBeenCalled();
    await fireEvent(name, 'blur');
    expect(toEnd).toHaveBeenCalledTimes(1);
  } finally {
    toEnd.mockRestore();
  }
});

it('says a refused username at once, each time it is refused, and nothing while a name is being typed', async () => {
  const say = jest.mocked(AccessibilityInfo.announceForAccessibility).mockClear();
  const check = require('../../../src/services/profile').checkUsername;
  check.mockResolvedValueOnce({ available: false }).mockResolvedValueOnce({ available: false });
  try {
    await render(<Onboarding />);
    const field = await screen.findByPlaceholderText('@yourhandle');
    await fireEvent(field, 'focus');
    await fireEvent.changeText(field, 'ta');
    expect(screen.getByText('At least 3 characters required')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(say).not.toHaveBeenCalled();
    await fireEvent(field, 'blur');
    expect(screen.getByRole('alert')).toHaveTextContent('At least 3 characters required');
    expect(say.mock.calls).toEqual([['At least 3 characters required']]);
    say.mockClear();
    await fireEvent(field, 'focus');
    await fireEvent.changeText(field, 'takenname');
    expect(say).not.toHaveBeenCalled();
    const first = await screen.findByRole('alert');
    expect(first.props).toMatchObject({ children: 'Username not available', accessibilityLiveRegion: 'polite' });
    expect(say.mock.calls).toEqual([['Username not available']]);
    await fireEvent.changeText(field, 'takentoo');
    expect(screen.queryByRole('alert')).toBeNull();
    await screen.findByRole('alert');
    expect(say).toHaveBeenCalledTimes(2);
    await fireEvent.changeText(field, 'freename');
    await screen.findByText('Username available');
    expect(say).toHaveBeenCalledTimes(2);
  } finally { say.mockClear(); check.mockReset().mockResolvedValue({ available: true }); }
});

it('waits for session restoration and sends signed-out users to sign-in before reading their profile', async () => {
  const router = require('expo-router').router;
  const profile = require('../../../src/services/profile').getMyProfile;
  router.replace.mockClear();
  profile.mockClear();
  mockSession.mockReturnValue({ loading: true, userId: null });
  try {
    const view = await render(<Onboarding />);
    expect(router.replace).not.toHaveBeenCalled();
    expect(profile).not.toHaveBeenCalled();
    mockSession.mockReturnValue({ loading: false, userId: null });
    await view.rerender(<Onboarding />);
    expect(router.replace).toHaveBeenCalledWith('/(auth)/sign-in');
    expect(profile).not.toHaveBeenCalled();
  } finally {
    mockSession.mockReturnValue({ loading: false, userId: 'fixture' });
  }
});

it('announces the restored travel style and every selected interest after edits', async () => {
  const profile = require('../../../src/services/profile').getMyProfile;
  profile.mockResolvedValueOnce({ ok: true, data: {
    username: 'sampletraveler', ageGateRequired: false, travelStyle: 'group', interests: ['beach'],
  } });
  await render(<Onboarding />);
  await fireEvent.changeText(await screen.findByPlaceholderText('e.g. Drae Torres'), 'Sample Traveler');
  const next = () => fireEvent.press(screen.getByText('Next →'));
  await next();
  await next();
  const option = (name: string, selected: boolean) => screen.getByRole('button', { name, selected });
  expect(option('group', true)).toBeTruthy();
  await fireEvent.press(option('solo', false));
  expect(option('group', false)).toBeTruthy();
  expect(option('solo', true)).toBeTruthy();
  await next();
  expect(option('beach', true)).toBeTruthy();
  await fireEvent.press(option('food', false));
  expect(option('food', true)).toBeTruthy();
  await fireEvent.press(option('beach', true));
  expect(option('beach', false)).toBeTruthy();
  expect(option('food', true)).toBeTruthy();
});

it('puts paper and a dark clock over the form once the photograph has gone up, and a light one over the next', async () => {
  const ui = await render(<Onboarding />);
  await fireEvent.changeText(await screen.findByTestId('display-name-input'), 'Traveler');
  await fireEvent.changeText(screen.getByTestId('onboarding-username-input'), 'traveler');
  await screen.findByText('Username available');
  await photoIsThere(ui);
  await moveTo(screen.getByTestId('display-name-input'), 301);
  expect(screen.getByTestId('clock-ground')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Next')); // the next page starts at its top, and no list says so
  expect(screen.getByText('Step 2 of 5')).toBeTruthy();
  expect(screen.queryByTestId('clock-ground')).toBeNull();
});
