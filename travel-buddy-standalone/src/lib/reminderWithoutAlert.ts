import { Alert, Linking } from 'react-native';
import { getPermissionsAsync } from './safeNotifications.ts';

const TITLE = 'Reminder saved without an alert';

/** A reminder is kept, but this device will not ring for it: says why, and what can be done. `current`: the page and its login are still there. */
export async function sayReminderHasNoAlert(current: () => boolean): Promise<void> {
  const { granted } = await getPermissionsAsync();
  if (!current()) return;
  if (granted !== false) {
    Alert.alert(TITLE, 'This device could not set the alert, so it will not ring. You find the reminder in your list.');
    return;
  }
  Alert.alert(TITLE, 'Notifications are off for this app on this device, so it will not ring. You find the reminder in your list.', [
    { text: 'Not now', style: 'cancel' },
    { text: 'Open Settings', onPress: () => {
      Linking.openSettings().catch(() => Alert.alert('Settings could not be opened', 'Open them on this device and look for this app.'));
    } },
  ]);
}
