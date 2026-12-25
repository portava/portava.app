import { Alert, Linking } from 'react-native';
import { getPermissionsAsync } from './safeNotifications.ts'; import { tr } from '../i18n/index.ts';

const TITLE = tr('events.reminderWithoutAlertTitle');

/** A reminder is kept, but this phone will not ring for it: says why, and what can be done. `current`: the page and its login are still there. */
export async function sayReminderHasNoAlert(current: () => boolean): Promise<void> {
  const { granted } = await getPermissionsAsync();
  if (!current()) return;
  if (granted !== false) {
    Alert.alert(TITLE, tr('events.reminderAlertCouldNotBeSet'));
    return;
  }
  Alert.alert(TITLE, tr('events.reminderNotificationsOff'), [
    { text: tr('common.notNow'), style: 'cancel' },
    { text: tr('common.openSettings'), onPress: () => {
      Linking.openSettings().catch(() => Alert.alert(tr('events.settingsCouldNotOpen'), tr('events.openSettingsYourself')));
    } },
  ]);
}
