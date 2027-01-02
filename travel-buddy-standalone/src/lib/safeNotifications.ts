/**
 * safeNotifications — guarded wrappers around expo-notifications.
 *
 * The native half of expo-notifications may be missing in a dev client that was
 * built before the package was installed. Requiring the package then throws while
 * Metro evaluates it, before the caller's try/catch is active, so nothing can
 * catch it. We ask first whether the native half is there.
 *
 * Expo keeps its native modules in a registry of its own. React Native's
 * `NativeModules` does not list them. An earlier check looked there, for names
 * that the package does not have, and so found nothing in every build: no push
 * registration, no reminders, no return alerts, and a tapped notification opened
 * nothing. `safeNotifications.nativeName.test.ts` holds the name to the package.
 *
 * Import from this file instead of 'expo-notifications' directly in files
 * evaluated at app startup (_layout.tsx, root hooks, etc.).
 * Type-only imports from expo-notifications are safe — they produce no runtime code.
 */
import { captureLocalAccount } from '../services/accountId.ts';
import { captureObservedOwnerSnapshot } from '../services/observedOwnerSnapshot.ts';
import { Platform } from 'react-native';
import type {
  NotificationHandler,
  NotificationResponse,
  Subscription,
} from 'expo-notifications';

/** One of the native modules that expo-notifications brings, by the name it has on iOS and on Android. */
export const NOTIFICATIONS_NATIVE_MODULE = 'ExpoNotificationPermissionsModule';

let _module: any = undefined;

function getModule(): any | null {
  if (Platform.OS === 'web') return null;
  if (_module !== undefined) return _module;

  try {
    // Answers null, and does not throw, for a module that is not in this build.
    const { requireOptionalNativeModule } = require('expo-modules-core') as typeof import('expo-modules-core');
    if (!requireOptionalNativeModule(NOTIFICATIONS_NATIVE_MODULE)) {
      _module = null;
      if (__DEV__) {
        console.warn(
          `[safeNotifications] ${NOTIFICATIONS_NATIVE_MODULE} not found — ` +
            'notifications disabled. Rebuild your dev client to enable push notifications.',
        );
      }
      return null;
    }
    _module = require('expo-notifications');
  } catch (e) {
    _module = null;
    if (__DEV__) {
      console.warn('[safeNotifications] expo-notifications require failed:', e);
    }
  }
  return _module;
}

const noop = { remove: () => {} };

export function setNotificationHandler(handler: NotificationHandler): void {
  try {
    getModule()?.setNotificationHandler(handler);
  } catch (e) {
    if (__DEV__) console.warn('[safeNotifications] setNotificationHandler failed', e);
  }
}

/** What the phone allows. `{}`: it cannot be read, because there is no native module or it failed. */
export async function getPermissionsAsync(): Promise<{ granted?: boolean; status?: string; canAskAgain?: boolean }> {
  try {
    return (await getModule()?.getPermissionsAsync()) ?? {};
  } catch {
    return {};
  }
}

/**
 * Would scheduling a notification RIGHT NOW put an OS permission dialog in
 * front of the traveller?
 *
 * §17.1 asks a caller to explain a permission before the system asks for it,
 * and a caller cannot explain what is not about to happen: showing a rationale
 * when permission is already granted, or when there is no native module to
 * prompt with (web, Expo Go without the module), is noise that teaches people
 * to dismiss the sheet that matters.
 *
 * FAILS TOWARDS NO SHEET, deliberately. `getPermissionsAsync` already swallows
 * its own error and answers `{}`, and `{}` is indistinguishable from "denied".
 * Treating unknown as "needs a prompt" would show the explanation on every tap
 * for anyone whose permission state cannot be read; treating it as "no prompt"
 * costs at most a missing explanation on a dialog the OS may not even raise.
 * A phone that was told no and does not ask again shows no dialog either.
 * The prompt itself is unaffected either way — `scheduleLocalNotificationAt`
 * owns it and is untouched.
 */
export async function notificationPromptWouldAppear(): Promise<boolean> {
  if (!getModule()) return false;
  try {
    const perms = await getModule()?.getPermissionsAsync();
    return perms?.granted === false && perms?.canAskAgain !== false;
  } catch {
    return false;
  }
}

export async function requestPermissionsAsync(): Promise<{ granted?: boolean }> {
  try {
    return (await getModule()?.requestPermissionsAsync()) ?? {};
  } catch {
    return {};
  }
}

export async function getExpoPushTokenAsync(
  options?: { projectId?: string },
): Promise<{ data?: string }> {
  try {
    return (await getModule()?.getExpoPushTokenAsync(options)) ?? {};
  } catch {
    return {};
  }
}

export async function getLastNotificationResponseAsync(): Promise<NotificationResponse | null> {
  try {
    return (await getModule()?.getLastNotificationResponseAsync()) ?? null;
  } catch {
    return null;
  }
}

export function addNotificationResponseReceivedListener(
  listener: (response: NotificationResponse) => void,
): Subscription {
  try {
    return getModule()?.addNotificationResponseReceivedListener(listener) ?? noop;
  } catch {
    return noop as Subscription;
  }
}

/** Under this name an alert set on this phone says whose it is. It outlives the login that set it. */
export const ALERT_ACCOUNT = 'forAccount';

/** Takes back every alert that this account has set on this phone. Answers with the ids that no longer ring. */
export async function cancelAlertsOf(userId: string): Promise<Set<string>> {
  const gone = new Set<string>();
  const mod = getModule();
  if (!mod?.getAllScheduledNotificationsAsync) return gone;
  try {
    for (const request of (await mod.getAllScheduledNotificationsAsync()) ?? []) {
      if (request?.content?.data?.[ALERT_ACCOUNT] !== userId || typeof request.identifier !== 'string') continue;
      await mod.cancelScheduledNotificationAsync(request.identifier);
      gone.add(request.identifier);
    }
  } catch { /* what could not be read or taken back still rings */ }
  return gone;
}

/** Takes this account's notices off the lock screen: a message there shows who wrote and what. One without an account came for it too, unless `unnamed` is false: somebody else has been signed in since. */
export async function clearShownAlertsOf(userId: string, unnamed = true): Promise<void> {
  const mod = getModule();
  if (!mod?.getPresentedNotificationsAsync) return;
  try {
    for (const { request } of (await mod.getPresentedNotificationsAsync()) ?? []) {
      if ((request?.content?.data?.[ALERT_ACCOUNT] ?? (unnamed ? userId : null)) === userId) await mod.dismissNotificationAsync(request.identifier);
    }
  } catch { /* the phone keeps showing them */ }
}

type AlertContent = { title: string; body?: string; data?: Record<string, unknown> };

/** Whose alert it is; also while a token refresh has failed, for the login goes on then and its end takes the alert back. */
const alertOwner = () => (captureLocalAccount() ?? captureObservedOwnerSnapshot({ loginOnly: true }))?.ownerId;

/** An alert of this phone asks for a sound and says whose it is. An iPhone shows an alert that names no sound in silence. */
const heard = (content: Partial<AlertContent>, owner: string | undefined) => ({
  sound: true, ...content, ...(owner ? { data: { ...content.data, [ALERT_ACCOUNT]: owner } } : {}),
});

/**
 * Shows an alert on this phone at once. False: the phone allows the app none, or there is no native half (web).
 * It never asks for the permission: what must be heard now is no moment for a question.
 */
export async function alertNow(content: Partial<AlertContent>): Promise<boolean> {
  const owner = alertOwner();
  const mod = getModule();
  if (!mod) return false;
  try {
    if (!(await mod.getPermissionsAsync())?.granted) return false;
    await mod.scheduleNotificationAsync({ content: heard(content, owner), trigger: null });
    return true;
  } catch {
    return false;
  }
}

/**
 * Schedule a local notification at a specific Date.
 * Returns the notification identifier, or null when notifications are
 * unavailable (web, Expo Go without the native module, permission denied).
 */
export async function scheduleLocalNotificationAt(
  date: Date,
  { identifier, ...content }: AlertContent & { /** The name the alert gets on the phone; one that waits under it is replaced. Without it the phone makes one up. */ identifier?: string },
  delivery: LocalNotificationDelivery = {},
  allowPrompt = true,
): Promise<string | null> {
  const owner = alertOwner();
  const mod = getModule();
  if (!mod) return null;
  try {
    const perms = await mod.getPermissionsAsync();
    if (!perms?.granted) {
      if (!allowPrompt) return null;
      const req = await mod.requestPermissionsAsync();
      if (!req?.granted) return null;
    }
    if (date.getTime() <= Date.now()) return null;
    // Beyond the sound and the account, only what the caller asked for is added:
    // without `delivery` it is the default channel and the default priority.
    return await mod.scheduleNotificationAsync({
      ...(identifier ? { identifier } : {}), content: {
        ...heard(content, owner),
        ...(delivery.priority ? { priority: delivery.priority } : {}),
        ...(delivery.interruptionLevel ? { interruptionLevel: delivery.interruptionLevel } : {}),
      },
      trigger: { type: 'date', date, ...(delivery.channelId ? { channelId: delivery.channelId } : {}) },
    });
  } catch (e) {
    if (__DEV__) console.warn('[safeNotifications] scheduleLocalNotificationAt failed');
    return null;
  }
}

export async function cancelScheduledNotification(identifier: string | null | undefined): Promise<void> {
  if (!identifier) return;
  try {
    await getModule()?.cancelScheduledNotificationAsync(identifier);
  } catch {
    /* already fired or unavailable */
  }
}

/**
 * Register an Android notification channel.
 * Safe no-op on iOS and web (those platforms ignore notification channels).
 * Must be called before a push with a matching channelId can surface as a
 * heads-up overlay on Android 8+.
 *
 * @param channelId  Unique channel identifier (e.g. "incoming_calls_v2")
 * @param options    Channel configuration forwarded to expo-notifications
 */
export async function setNotificationChannelAsync(
  channelId: string,
  options: {
    name: string;
    importance: number;
    sound?: string | null; // expo: a sound NAME; null = silent; omit for the default sound. Never a boolean (read natively as null).
    vibrationPattern?: number[];
    enableLights?: boolean;
    lightColor?: string;
    bypassDnd?: boolean;
    lockscreenVisibility?: number;
  },
): Promise<boolean> {
  // TRUE when a notification may name this channel: always on iOS (which has no
  // channels to create), and on Android only once the OS accepted it.
  if (Platform.OS !== 'android') return true;
  const mod = getModule();
  if (!mod) return false;
  try {
    await mod.setNotificationChannelAsync(channelId, options);
    return true;
  } catch (e) {
    if (__DEV__) console.warn('[safeNotifications] setNotificationChannelAsync failed', e);
    return false;
  }
}

/**
 * How a scheduled local notification is delivered, beyond its words.
 * Every field is optional and absent means the platform default.
 *  - `channelId`: Android 8+ takes importance (sound, heads-up) from the CHANNEL,
 *    not the notification, so a loud alert needs its own channel.
 *  - `priority`: Android 7 and below (expo's `AndroidNotificationPriority` string).
 *  - `interruptionLevel`: iOS 15+. `timeSensitive` needs the Apple entitlement;
 *    request it only where `iosTimeSensitiveAvailable()` says the build has it.
 */
export interface LocalNotificationDelivery {
  channelId?: string;
  priority?: 'min' | 'low' | 'default' | 'high' | 'max';
  interruptionLevel?: 'passive' | 'active' | 'timeSensitive';
}

/** The entitlement iOS requires before a notification may be time-sensitive. */
export const IOS_TIME_SENSITIVE_ENTITLEMENT = 'com.apple.developer.usernotifications.time-sensitive';

/**
 * Was THIS build signed with the time-sensitive notifications entitlement?
 *
 * Read from the app config the build was made from (`ios.entitlements`), never
 * assumed: adding the entitlement is an Apple-account change (a capability on
 * the App ID and a new provisioning profile), and until the owner makes it this
 * answers false and nothing asks iOS for a level the build cannot have.
 */
export function iosTimeSensitiveAvailable(): boolean {
  if (Platform.OS !== 'ios') return false;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Constants = require('expo-constants').default as { expoConfig?: { ios?: { entitlements?: Record<string, unknown> } } | null };
    return Constants?.expoConfig?.ios?.entitlements?.[IOS_TIME_SENSITIVE_ENTITLEMENT] === true;
  } catch {
    return false;
  }
}

/**
 * Delete an Android notification channel. Safe no-op on iOS and web, and when
 * the channel does not exist.
 */
export async function deleteNotificationChannelAsync(channelId: string): Promise<void> {
  if (Platform.OS !== 'android') return;
  try {
    await getModule()?.deleteNotificationChannelAsync(channelId);
  } catch (e) {
    if (__DEV__) console.warn('[safeNotifications] deleteNotificationChannelAsync failed', e);
  }
}

/**
 * The identifiers of the local notifications the OS still holds for later, or
 * NULL when this device cannot say (web, Expo Go without the module, a native
 * error). NULL is "unknown", never "none": a caller deciding whether an alert
 * it stored still exists must not read an unanswerable question as "yes"
 * (OD-1012-LAY-1, layoverReturnAlerts.ts).
 */
export async function getScheduledNotificationIds(): Promise<Set<string> | null> {
  const mod = getModule();
  if (!mod?.getAllScheduledNotificationsAsync) return null;
  try {
    const requests = (await mod.getAllScheduledNotificationsAsync()) as Array<{ identifier?: unknown }> | null;
    if (!Array.isArray(requests)) return null;
    return new Set(requests.map((r) => r?.identifier).filter((id): id is string => typeof id === 'string'));
  } catch (e) {
    if (__DEV__) console.warn('[safeNotifications] getAllScheduledNotificationsAsync failed', e);
    return null;
  }
}

/** What the notifications carry that this phone is showing now. Empty when that cannot be read. */
export async function shownAlertData(): Promise<Array<Record<string, unknown>>> {
  try {
    const shown = (await getModule()?.getPresentedNotificationsAsync?.()) as Array<{ request?: { content?: { data?: Record<string, unknown> | null } } }> | undefined;
    return (shown ?? []).flatMap((n) => (n?.request?.content?.data ? [n.request.content.data] : []));
  } catch { return []; }
}

/** Only personal reminders. Never cancel a Trip, event, call or return alert
 * by trusting a device storage identifier alone. Null means unknown. */
export async function pendingPersonalReminders(): Promise<Map<string, string> | null> {
  const mod = getModule();
  if (!mod?.getAllScheduledNotificationsAsync) return null;
  try {
    const requests = await mod.getAllScheduledNotificationsAsync();
    if (!Array.isArray(requests)) return null;
    const result = new Map<string, string>();
    for (const req of requests) {
      const fields = req?.content?.data;
      const id = fields?.reminderId;
      if (typeof id !== 'string' || !/^rem_[a-z0-9]+_[a-z0-9]+$/.test(id)) continue;
      // Original personal reminders had only reminderId. Current requests
      // add an actionUrl to the existing authenticated detail screen.
      if (Object.keys(fields).some(k => k !== 'reminderId' && k !== 'actionUrl' && k !== ALERT_ACCOUNT)
        || ('actionUrl' in fields && fields.actionUrl !== '/reminders/' + id)) continue;
      if (typeof req.identifier !== 'string' || !req.identifier) return null;
      result.set(req.identifier, id);
    }
    return result;
  } catch { return null; }
}

/** Whether an alert of this account still waits or shows here; also true when the phone does not say. */
export async function alertsRemainOf(userId: string): Promise<boolean> {
  const mod = getModule();
  try {
    const waiting = (await mod?.getAllScheduledNotificationsAsync?.()) ?? [];
    const showing = (await mod?.getPresentedNotificationsAsync?.()) ?? [];
    const named = (request: { content?: { data?: Record<string, unknown> | null } } | undefined) => request?.content?.data?.[ALERT_ACCOUNT] === userId;
    return waiting.some(named) || showing.some((notice: { request?: Parameters<typeof named>[0] }) => named(notice.request));
  } catch { return true; }
}
