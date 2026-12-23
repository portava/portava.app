/**
 * usePushToken — registers the device for Expo push notifications and saves
 * the token to the API server so the backend can send nudges.
 *
 * Call this hook once after the user is authenticated. It is idempotent:
 * re-registering with the same token is a no-op on the server.
 *
 * Token registration logic lives in src/services/pushTokenService.ts so it
 * can be tested in Node.js without native Expo bindings.
 *
 * Important: getExpoPushTokenAsync() requires the EAS projectId in SDK 54+.
 * Without it the call throws on standalone builds (works only in Expo Go).
 */
import { useEffect } from 'react';
import Constants from 'expo-constants';
import { AppState, Platform } from 'react-native';
import { useSession } from '../context/SessionContext.tsx';
import { savePushToken, saveDeviceTimezone, finishPendingPushRemoval } from '../services/pushTokenService.ts';
import {
  getPermissionsAsync,
  requestPermissionsAsync,
  getExpoPushTokenAsync,
  iosTimeSensitiveAvailable,
} from '../lib/safeNotifications.ts';

export function usePushToken(): void {
  const { isAuthed, loading } = useSession();

  // D38-1: a removal that failed at sign-out is finished while nobody is signed in: once the session has been read at
  // start, right after a sign-out, and whenever the app comes back to the front. It needs no session (the kept removal
  // key is the authority), and a sign-in that registers this phone again drops it.
  useEffect(() => {
    if (loading || isAuthed || Platform.OS === 'web') return;
    const finish = () => { void finishPendingPushRemoval().catch(() => {}); };
    finish();
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') finish(); });
    return () => sub.remove();
  }, [isAuthed, loading]);

  useEffect(() => {
    if (!isAuthed || Platform.OS === 'web') return;

    let cancelled = false;

    (async () => {
      const perms = await getPermissionsAsync();

      if (!perms.granted) {
        const newPerms = await requestPermissionsAsync();
        if (!newPerms.granted || cancelled) return;
      }

      if (cancelled) return;

      const projectId =
        Constants.expoConfig?.extra?.eas?.projectId as string | undefined;

      const { data: pushToken } = await getExpoPushTokenAsync(
        projectId ? { projectId } : undefined,
      );
      if (!pushToken || cancelled) return;

      // OD-1012-LAY-4a: report what THIS build can do; the server asks for
      // iOS time-sensitive delivery only for a device that reported true.
      await savePushToken(pushToken, { iosTimeSensitive: iosTimeSensitiveAvailable() });
      // Best-effort: keep the server-side quiet-hours timezone in sync with
      // the device so quiet hours work in local time with no manual setup.
      await saveDeviceTimezone();
    })().catch(() => {});

    return () => { cancelled = true; };
  }, [isAuthed]);
}
