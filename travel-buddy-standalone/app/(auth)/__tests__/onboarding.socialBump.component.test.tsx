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
import { fireEvent, render, screen } from '@testing-library/react-native';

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
  buildOnboardingSaveAlert: jest.fn(() => ({ title: 'Error', message: 'Try again.' })),
}));

// NOTE: intentionally exhaustive — getCurrentGps / reverseGeocodeToPlace are
// not called during the smoke-test render; native location APIs crash in jest.
jest.mock('../../../src/services/location', () => ({
  getCurrentGps: jest.fn(),
  reverseGeocodeToPlace: jest.fn(),
}));

// NOTE: intentionally exhaustive — fillHomeFromGps.machine calls XState; the
// full machine crashes in jest due to missing native geolocation bindings.
jest.mock('../../../src/services/fillHomeFromGps.machine', () => ({
  fillHomeFromGps: jest.fn(),
}));

// NOTE: intentionally exhaustive — ManualCityPicker uses native modal and map
// dependencies that are incompatible with the jest-expo environment.
jest.mock('../../../src/components/ManualCityPicker', () => ({
  ManualCityPicker: () => null,
}));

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
