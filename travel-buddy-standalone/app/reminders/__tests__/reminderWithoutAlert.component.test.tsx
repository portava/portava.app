/** A reminder that will not ring says why, and offers the device's Settings when they are the reason. */
import { Alert, Linking } from 'react-native';
import { sayReminderHasNoAlert } from '../../../src/lib/reminderWithoutAlert.ts';

const mockPermissions = jest.fn(async (): Promise<{ granted?: boolean }> => ({}));
// NOTE: only what the phone answers about its notifications.
jest.mock('../../../src/lib/safeNotifications.ts', () => ({ getPermissionsAsync: () => mockPermissions() }));

let alert: jest.SpyInstance;
beforeEach(() => { alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
afterEach(() => { jest.restoreAllMocks(); });

test('with notifications refused it names them and opens Settings', async () => {
  mockPermissions.mockResolvedValue({ granted: false });
  const open = jest.spyOn(Linking, 'openSettings').mockRejectedValue(new Error('no'));
  await sayReminderHasNoAlert(() => true);
  const [title, text, buttons] = alert.mock.calls[0]!;
  expect(title).toBe('Reminder saved without an alert');
  expect(text).toMatch(/^Notifications are off for this app on this device/);
  expect(buttons.map((b: { text: string }) => b.text)).toEqual(['Not now', 'Open Settings']);
  buttons[1].onPress();
  await Promise.resolve();
  expect(open).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenLastCalledWith('Settings could not be opened', 'Open them on this device and look for this app.');
});

test.each([[{ granted: true }], [{}]])('otherwise (%p) it blames no setting', async (answer) => {
  mockPermissions.mockResolvedValue(answer);
  await sayReminderHasNoAlert(() => true);
  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert.mock.calls[0]![1]).toMatch(/^This device could not set the alert/);
  expect(alert.mock.calls[0]![2]).toBeUndefined();
});

// The same words are read in a browser on a computer and on a tablet.
test.each([[{ granted: false }], [{ granted: true }], [{}]])('it never calls the device a phone (%p)', async (answer) => {
  mockPermissions.mockResolvedValue(answer);
  await sayReminderHasNoAlert(() => true);
  expect(JSON.stringify(alert.mock.calls)).not.toMatch(/phone/i);
});

test('it says nothing once the page or its login is gone', async () => {
  mockPermissions.mockResolvedValue({ granted: false });
  await sayReminderHasNoAlert(() => false);
  expect(alert).not.toHaveBeenCalled();
});
