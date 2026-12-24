/**
 * Android shows some of the app's words by itself: the names of its notification channels, in the phone's settings, and
 * the notice while media uploads. It keeps them until it is given new ones, so after a change of language they would
 * stay in the old one. The app starts again when its language changes, and every start gives them in the new one.
 */
import { requireOptionalNativeModule } from 'expo-modules-core';
import { AndroidImportance } from 'expo-notifications/build/NotificationChannelManager.types';
import { Platform } from 'react-native';
import { LAYOVER_RETURN_CHANNEL, LAYOVER_RETURN_CHANNEL_ID } from '../components/layover/layoverReturnAlerts.ts';
import { appLocale, tr } from '../i18n/index.ts';
import type { AndroidUploadModule } from '../services/media/androidBackgroundUpload.ts';
import { hasNotificationChannel, setNotificationChannelAsync } from './safeNotifications.ts';

/**
 * Channels that exist only once a notification has needed them. The call channel is not here: every start creates it
 * (callNotificationChannel.ts). The second one is made by expo-notifications, with an English name of its own, for
 * every notification that names no channel.
 */
const CHANNELS = [
  { id: LAYOVER_RETURN_CHANNEL_ID, options: { ...LAYOVER_RETURN_CHANNEL, vibrationPattern: [...LAYOVER_RETURN_CHANNEL.vibrationPattern] } },
  { id: 'expo_notifications_fallback_notification_channel', options: { name: tr('system.channelOther'), importance: AndroidImportance.HIGH } },
];

/** Called once by the root layout. */
export async function giveAndroidOurTexts(): Promise<void> {
  if (Platform.OS !== 'android') return;
  // Builds from before the app had languages lack the function; their notice stays in English.
  requireOptionalNativeModule<AndroidUploadModule>('PortavaBackgroundUpload')?.setLanguageAsync?.(appLocale()).catch(() => {});
  // A channel that is created again takes the new name. Its sound and importance stay as the person has set them. Never
  // lower an importance above: until the person has changed a channel, Android takes a lower one over, and for good.
  for (const { id, options } of CHANNELS) if (await hasNotificationChannel(id)) await setNotificationChannelAsync(id, options);
}
