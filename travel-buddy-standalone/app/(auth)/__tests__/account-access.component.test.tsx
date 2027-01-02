import React from 'react';
import { Linking } from 'react-native';
import { render, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import AccountAccessScreen from '../account-access.tsx';
import { moveTo, photoIsThere } from './photoGoesUp.ts';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';

let mockAuthed = false;
// As the provider does: nobody is looking any more. What it does besides is covered by account-access.sdk.
const mockSignOut = jest.fn(async () => { setDiscoveryViewerFromSession(null); });
// NOTE: the session boundary is controlled without opening a native Supabase subscription.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ isAuthed: mockAuthed, signOut: mockSignOut }) }));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() } }));
// NOTE: layout/native inset behavior is outside the public account-access flow being exercised.
// NOTE: intentionally exhaustive: the page reads only the insets, and they are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
const oldUrl = process.env.EXPO_PUBLIC_ACCOUNT_APPEAL_URL;
beforeEach(() => { mockAuthed = false; setDiscoveryViewerFromSession('first'); jest.clearAllMocks(); delete process.env.EXPO_PUBLIC_ACCOUNT_APPEAL_URL; });
afterEach(() => { jest.restoreAllMocks(); if (oldUrl === undefined) delete process.env.EXPO_PUBLIC_ACCOUNT_APPEAL_URL; else process.env.EXPO_PUBLIC_ACCOUNT_APPEAL_URL = oldUrl; });

it('is usable without login and honestly states that an unconfigured channel is unavailable', async () => {
  await render(<AccountAccessScreen />);
  expect(screen.getByText(/external account-review contact is not available/)).toBeTruthy();
  expect(screen.queryByText('Request an account review')).toBeNull();
  expect(screen.queryByText('In-app restrictions & appeals')).toBeNull();
  expect(mockSignOut).not.toHaveBeenCalled();
});
it('opens the configured HTTPS review channel without attaching account data', async () => {
  process.env.EXPO_PUBLIC_ACCOUNT_APPEAL_URL = 'https://support.example.com/review';
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  await render(<AccountAccessScreen />);
  fireEvent.press(screen.getByText('Request an account review'));
  await waitFor(() => expect(open).toHaveBeenCalledWith('https://support.example.com/review'));
});
it('reports contact-launch failures and permits retry', async () => {
  process.env.EXPO_PUBLIC_ACCOUNT_APPEAL_URL = 'https://support.example.com/review';
  jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('offline'));
  await render(<AccountAccessScreen />);
  fireEvent.press(screen.getByText('Request an account review'));
  await waitFor(() => expect(screen.getByText(/Could not open the appeal service/)).toBeTruthy());
  expect(screen.getByText('Request an account review')).toBeTruthy();
});
it('keeps local sign-out failures visible and navigates only after success', async () => {
  mockAuthed = true;
  mockSignOut.mockRejectedValueOnce(new Error('unavailable'));
  await render(<AccountAccessScreen />);
  fireEvent.press(screen.getByText('Sign out of this device'));
  await waitFor(() => expect(screen.getByText(/Could not sign out/)).toBeTruthy());
  expect(router.replace).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText('Sign out of this device'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/(auth)/sign-in'));
});
it('stays when somebody else is signed in on this phone by then', async () => {
  mockAuthed = true;
  mockSignOut.mockImplementationOnce(async () => { setDiscoveryViewerFromSession('second'); });
  await render(<AccountAccessScreen />);
  fireEvent.press(screen.getByText('Sign out of this device'));
  await waitFor(() => expect(mockSignOut).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByText('Sign out of this device')).toBeTruthy());
  expect(router.replace).not.toHaveBeenCalled();
});
// D38-1, review N61: the sign-out removes the push registration first. When the sign-out itself then fails, the person
// is still signed in, so the screen asks for the registration to be made again; after a sign-out that worked it does not.
it('asks for the push registration again after a sign-out that failed, and not after one that worked', async () => {
  const { onPushRegistrationRequested } = require('../../../src/services/pushTokenService') as typeof import('../../../src/services/pushTokenService');
  let asked = 0;
  const stop = onPushRegistrationRequested(() => { asked += 1; });
  try {
    mockAuthed = true;
    mockSignOut.mockRejectedValueOnce(new Error('unavailable'));
    await render(<AccountAccessScreen />);
    fireEvent.press(screen.getByText('Sign out of this device'));
    await waitFor(() => expect(asked).toBe(1));
    await waitFor(() => expect(screen.getByText('Sign out of this device')).toBeTruthy());
    fireEvent.press(screen.getByText('Sign out of this device'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/(auth)/sign-in'));
    expect(asked).toBe(1);
  } finally { stop(); }
});

const mockMayLogOut = jest.fn(async () => true);
// NOTE: intentionally exhaustive. The question itself is covered by app/settings/__tests__/logOut.crewShares.
jest.mock('../../../src/features/trips/crew/ownShares.ts', () => ({ mayLogOut: () => mockMayLogOut() }));
it('asks about a running location share first, and signs out only on a yes', async () => {
  mockAuthed = true;
  mockMayLogOut.mockResolvedValueOnce(false);
  await render(<AccountAccessScreen />);
  fireEvent.press(screen.getByText('Sign out of this device'));
  await waitFor(() => expect(mockMayLogOut).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByText('Sign out of this device')).toBeTruthy()); // not busy any more
  expect(mockSignOut).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText('Sign out of this device'));
  await waitFor(() => expect(mockSignOut).toHaveBeenCalledTimes(1));
});

it('puts paper and a dark clock over the words once the photograph has gone up', async () => {
  const ui = await render(<AccountAccessScreen />);
  await photoIsThere(ui);
  const words = screen.getByText('If your account is restricted');
  await moveTo(words, 300);
  expect(screen.queryByTestId('clock-ground')).toBeNull();
  await moveTo(words, 301);
  expect(screen.getByTestId('clock-ground')).toBeTruthy();
});
