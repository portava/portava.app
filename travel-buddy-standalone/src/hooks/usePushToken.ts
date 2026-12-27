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
import { savePushToken, saveDeviceTimezone, finishPendingPushRemoval, onPushRegistrationRequested } from '../services/pushTokenService.ts';
import {
  getPermissionsAsync,
  requestPermissionsAsync,
  getExpoPushTokenAsync,
  iosTimeSensitiveAvailable,
} from '../lib/safeNotifications.ts';

export function usePushToken(): void {
  const { isAuthed, loading, sessionRevision } = useSession();

  // D38-1: a removal that failed at sign-out is finished once the session has been read at start, right after a
  // sign-out or a sign-in, and whenever the app comes back to the front. It needs no session (the kept removal key is
  // the authority), so it also runs while another account is signed in (review N52); the row a sign-in registers
  // again is never pending.
  useEffect(() => {
    if (loading || Platform.OS === 'web') return;
    const finish = () => { void finishPendingPushRemoval().catch(() => {}); };
    finish();
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') finish(); });
    return () => sub.remove();
  }, [isAuthed, loading]);

  useEffect(() => {
    if (!isAuthed || Platform.OS === 'web') return;

    let cancelled = false;
    let registered = false;
    let running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // D38-1: a registration that did not get through is tried again (after 15 s, 1 min, 5 min, then every 5 min, and
    // whenever the app comes back to the front) until the server confirms it. The server leaves out a phone whose
    // registering session has ended, so after signing in again the new registration has to arrive.
    const RETRY_MS = [15_000, 60_000, 300_000];
    let tries = 0;

    const register = async (askPermission: boolean): Promise<void> => {
      if (cancelled || registered || running) return;
      running = true;
      try {
        const perms = await getPermissionsAsync();

        if (!perms.granted) {
          if (!askPermission) return;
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
        registered = await savePushToken(pushToken, { iosTimeSensitive: iosTimeSensitiveAvailable(), layoverReturnReminders: true });
        // Best-effort: keep the server-side quiet-hours timezone in sync with
        // the device so quiet hours work in local time with no manual setup.
        if (registered) await saveDeviceTimezone();
      } catch {
        /* tried again below */
      } finally {
        running = false;
        if (!cancelled && !registered) {
          timer = setTimeout(() => { void register(false); }, RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]);
        }
      }
    };

    void register(true);
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || registered) return;
      if (timer) clearTimeout(timer);
      void register(false);
    });

    // Review N61: a sign-out that removed the registration and then failed leaves the person signed in without one.
    const stopListening = onPushRegistrationRequested(() => { registered = false; tries = 0; if (timer) clearTimeout(timer); void register(false); });

    return () => { cancelled = true; if (timer) clearTimeout(timer); sub.remove(); stopListening(); };
    // sessionRevision: a session replaced while isAuthed stays true (another account, a new sign-in) registers again (review N46).
  }, [isAuthed, sessionRevision]);
}
