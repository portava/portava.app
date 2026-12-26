/** The settings say when the phone itself blocks notifications, and offer the way out that really exists on that phone. */
import React from 'react';
import { AppState, Linking } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

const mockGet = jest.fn(), mockAsk = jest.fn(), mockRegister = jest.fn();
// NOTE: intentional stub, the phone's permission needs a native runtime.
jest.mock('../../../lib/safeNotifications', () => ({ getPermissionsAsync: () => mockGet(), requestPermissionsAsync: () => mockAsk() }));
// NOTE: intentional stub, only the request to register again matters here.
jest.mock('../../../services/pushTokenService', () => ({ requestPushRegistration: () => mockRegister() }));

import { PhoneNotificationsNotice } from '../PhoneNotificationsNotice.tsx';

beforeEach(() => { mockGet.mockReset(); mockAsk.mockReset(); mockRegister.mockReset(); });
afterEach(() => jest.restoreAllMocks());

it.each([['allowed', { granted: true, status: 'granted' }], ['a phone that cannot say', {}]])('says nothing: %s', async (_name, answer) => {
  mockGet.mockResolvedValue(answer);
  await render(<PhoneNotificationsNotice />);
  await act(async () => {});
  expect(screen.toJSON()).toBeNull();
});

it('asks the phone while it can still ask, then registers and is gone', async () => {
  mockGet.mockResolvedValue({ granted: false, status: 'undetermined', canAskAgain: true });
  mockAsk.mockImplementation(async () => { mockGet.mockResolvedValue({ granted: true }); return { granted: true }; });
  await render(<PhoneNotificationsNotice />);
  await act(async () => { fireEvent.press(await screen.findByText('Allow notifications')); });
  await waitFor(() => expect(screen.toJSON()).toBeNull());
  expect(mockRegister).toHaveBeenCalledTimes(1);
});

it('a no is kept as a no: nothing is registered, and Settings are the way that is left', async () => {
  mockGet.mockResolvedValue({ granted: false, status: 'undetermined', canAskAgain: true });
  mockAsk.mockImplementation(async () => { mockGet.mockResolvedValue({ granted: false, status: 'denied', canAskAgain: false }); return { granted: false }; });
  await render(<PhoneNotificationsNotice />);
  await act(async () => { fireEvent.press(await screen.findByText('Allow notifications')); });
  await screen.findByText('Open Settings');
  expect(mockRegister).not.toHaveBeenCalled();
});

it('opens Settings, says when that fails, and reads again when the person comes back', async () => {
  let back: (state: string) => void = () => {};
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, f: (state: string) => void) => { back = f; return { remove() {} }; }) as never);
  const open = jest.spyOn(Linking, 'openSettings').mockRejectedValueOnce(new Error('no'));
  mockGet.mockResolvedValue({ granted: false, status: 'denied', canAskAgain: false });
  await render(<PhoneNotificationsNotice />);
  await act(async () => { fireEvent.press(await screen.findByText('Open Settings')); });
  expect(open).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('alert')).toBeTruthy();
  mockGet.mockResolvedValue({ granted: true });
  await act(async () => { back('active'); });
  await waitFor(() => expect(screen.toJSON()).toBeNull());
});
