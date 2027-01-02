import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import NotificationsScreen from '../notifications.tsx';

// NOTE: synthetic preferences provide the active owner, stored time, and pending result.
// The existing notifications.session suite covers the HTTP and login boundary.
const mockSave = jest.fn();
let mockPrefs: ReturnType<typeof settings>;
function settings() {
  return {
    userId:'one', pushEnabled:true, emailEnabled:false, inAppEnabled:true, digestsEnabled:false,
    safetyOverride:true, quietHoursEnabled:true, quietStart:'22:15', quietEnd:'07:00', timezone:'UTC',
    messagePreviews:false, locationPreviews:false,
  };
}
let mockSaving = false;
// NOTE: use a synthetic owner and responses, no notification delivery.
jest.mock('../../../../src/hooks/useNotifications.ts', () => ({useNotificationPreferences: () => ({
  preferences:mockPrefs, categoryPreferences:[{category:'trips', inAppEnabled:true, pushEnabled:false, emailEnabled:true, digestEnabled:false}],
  saving: mockSaving, loading:false, save:mockSave, error:null, reload:jest.fn(),
})}));
// NOTE: no native push registration.
jest.mock('../../../../src/services/pushTokenService.ts', () => ({ getDeviceTimezone: () => 'UTC' }));
// NOTE: native insets are outside the scope of this renderer.
jest.mock('../../../../src/hooks/useBottomInset.ts', () => ({ PlainBottomFiller: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({top:0, bottom:0, left:0, right:0}),
}));
// NOTE: only replace native keyboard sizing. Keep the real rows and their controls.
jest.mock('../../../../src/components/ui/KeyboardSafeView.tsx', () => {
  const { View } = require('react-native');
  return { KeyboardSafeView: View, KeyboardSafeScrollView: View };
});

const toggle = (name:string) => screen.getByRole('switch', {name});
const press = (name:string) => fireEvent.press(screen.getByRole('button', {name}));
beforeEach(() => {
  mockSave.mockReset().mockResolvedValue(true);
  mockSaving = false;
  mockPrefs = settings();
});

it('distinguishes global and named channel switches and sends only the one that was moved', async () => {
  await render(<NotificationsScreen />);
  expect(toggle('Push notifications').props.value).toBe(true);
  await press('Trips');
  expect(toggle('Trips, in-app').props.value).toBe(true);
  expect(toggle('Trips, digest')).toBeDisabled();
  expect(toggle('Trips, push').props.value).toBe(false);
  await fireEvent(toggle('Trips, push'),'valueChange',true);
  // The other switches are not sent back: they may have been changed on another device since this page was read.
  expect(mockSave).toHaveBeenCalledWith({ categoryPreferences: [{ category:'trips', pushEnabled:true }]});
  await press('Plans');
  expect(screen.queryByRole('switch',{name:'Trips, push'})).toBeNull();
  expect(toggle('Plans, push').props.value).toBe(true);
});

it('shows the digest of a category as on while the person has not chosen, because it is sent', async () => {
  mockPrefs = { ...mockPrefs, digestsEnabled:true };
  await render(<NotificationsScreen />);
  await press('City Pulse');
  expect(toggle('City Pulse, digest').props.value).toBe(true);
  expect(toggle('City Pulse, digest')).toBeEnabled();
  await fireEvent(toggle('City Pulse, digest'),'valueChange',false);
  expect(mockSave).toHaveBeenCalledWith({ categoryPreferences: [{ category:'pulse', digestEnabled:false }]});
  await press('Telegraph'); // there is no digest of these
  expect(toggle('Telegraph, digest').props.value).toBe(false);
  await press('Trips'); // a choice that is stored
  expect(toggle('Trips, digest').props.value).toBe(false);
});

it('does not offer changes to global or expanded channel switches while saving', async () => {
  const ui = await render(<NotificationsScreen />);
  await press('Trips');
  mockSaving = true;
  await ui.rerender(<NotificationsScreen />);
  expect(toggle('Push notifications')).toBeDisabled();
  expect(toggle('Trips, push')).toBeDisabled();
  expect(screen.getByRole('button', {name:'Start'})).toBeDisabled();
  expect(screen.getByLabelText('Saving notification settings')).toBeTruthy();
});

it('discards a cancelled draft, reopens at the confirmed time and saves only the requested endpoint', async () => {
  const ui = await render(<NotificationsScreen />);
  await press('Start');
  await fireEvent.changeText(screen.getByPlaceholderText('22'), '21');
  const asked = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await fireEvent.press(screen.getByText('Cancel'));
  await act(async () => { asked.mock.calls.at(-1)![2]!.find((b) => b.text === 'Stop')!.onPress!(); });
  mockPrefs = { ...mockPrefs, quietStart:'19:45' };
  await ui.rerender(<NotificationsScreen />);
  await press('Start');
  expect(screen.getByPlaceholderText('22').props.value).toBe('19');
  expect(screen.getByLabelText('Quiet hours start, minutes').props.value).toBe('45');
  expect(mockSave).not.toHaveBeenCalled();
  await press('Cancel');
  await press('End');
  await fireEvent.changeText(screen.getByLabelText('Quiet hours end, hours'), '18');
  expect(screen.getByTestId('quiet-time-reads')).toHaveTextContent(/^6:00.PM$/); // the boxes take 24 hours, and say so
  await fireEvent.changeText(screen.getByLabelText('Quiet hours end, hours'), '6');
  expect(screen.getByTestId('quiet-time-reads')).toHaveTextContent(/^6:00.AM$/);
  await press('Save');
  expect(mockSave).toHaveBeenCalledWith({quietEnd:'06:00'});
});

it('never takes an open time draft into another account', async () => {
  const ui = await render(<NotificationsScreen />);
  await press('Start');
  await fireEvent.changeText(screen.getByPlaceholderText('22'), '18');
  mockPrefs = { ...mockPrefs, userId:'two', quietStart:'23:30' };
  await ui.rerender(<NotificationsScreen />);
  expect(screen.queryByPlaceholderText('22')).toBeNull();
  await press('Start');
  expect(screen.getByLabelText('Quiet hours start, hours').props.value).toBe('23');
  expect(mockSave).not.toHaveBeenCalled();
});

it('says the time of the quiet hours with their row, not only "Start", and what a category is about', async () => {
  await render(<NotificationsScreen />);
  const spoken = (name: string) => screen.getByRole('button', {name}).props.accessibilityValue?.text;
  expect(spoken('Start')).toMatch(/^10:15.PM$/);
  expect(spoken('End')).toMatch(/^7:00.AM$/);
  expect(screen.getByText(spoken('Trips'))).toBeTruthy();
});
