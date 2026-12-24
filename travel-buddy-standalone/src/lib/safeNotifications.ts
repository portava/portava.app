/**
 * safeNotifications — guarded wrappers around expo-notifications.
 *
 * ExpoTopicSubscriptionModule (and other expo-notifications native modules)
 * may not be registered when running in Expo Go or a dev client built before
 * expo-notifications was installed.
 *
 * IMPORTANT: In Hermes on Android, "Cannot find native module" errors thrown
 * by TurboModuleRegistry.getEnforcing() inside a module's JS shim fire during
 * the Metro module-factory evaluation phase, which happens BEFORE the try{}
 * frame on the caller side is active. That means try/catch around require()
 * cannot intercept them. We guard with a NativeModules pre-check instead.
 *
 * Import from this file instead of 'expo-notifications' directly in files
 * evaluated at app startup (_layout.tsx, root hooks, etc.).
 * Type-only imports from expo-notifications are safe — they produce no runtime code.
 */
import { NativeModules, Platform } from 'react-native';
import type {
  NotificationHandler,
  NotificationResponse,
  Subscription,
} from 'expo-notifications';

let _module: any = undefined;

function getModule(): any | null {
  if (Platform.OS === 'web') return null;
  if (_module !== undefined) return _module;

  // Pre-guard: NativeModules is populated synchronously at startup.
  // If ExpoTopicSubscriptionModule is absent the require() would throw an
  // uncatchable error in Hermes. Skip the require entirely in that case.
  const nm = NativeModules as Record<string, unknown>;
  if (!nm['ExpoTopicSubscriptionModule'] && !nm['ExpoNotifications']) {
    _module = null;
    if (__DEV__) {
      console.warn(
        '[safeNotifications] ExpoTopicSubscriptionModule not found — ' +
          'notifications disabled. Rebuild your dev client to enable push notifications.',
      );
    }
    return null;
  }

  try {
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

export async function getPermissionsAsync(): Promise<{ granted?: boolean }> {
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
 * The prompt itself is unaffected either way — `scheduleLocalNotificationAt`
 * owns it and is untouched.
 */
export async function notificationPromptWouldAppear(): Promise<boolean> {
  if (!getModule()) return false;
  try {
    const perms = await getModule()?.getPermissionsAsync();
    return perms?.granted === false;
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

/**
 * Schedule a local notification at a specific Date.
 * Returns the notification identifier, or null when notifications are
 * unavailable (web, Expo Go without the native module, permission denied).
 */
export async function scheduleLocalNotificationAt(
  date: Date,
  content: { title: string; body?: string; data?: Record<string, unknown>; /** Its name. The phone replaces the notification that has the same one. */ identifier?: string },
  delivery: LocalNotificationDelivery = {},
  allowPrompt = true,
): Promise<string | null> {
  const mod = getModule();
  if (!mod) return null;
  try {
    const perms = await mod.getPermissionsAsync();
    if (!perms?.granted) {
      if (!allowPrompt) return null;
      const req = await mod.requestPermissionsAsync();
      if (!req?.granted) return null;
    }
    if (date.getTime() <= Date.now()) return null; const { identifier, ...shown } = content;
    // Only what the caller asked for is added: a call without `delivery` sends
    // exactly the request it always sent (default channel, default priority).
    return await mod.scheduleNotificationAsync({ ...(identifier ? { identifier } : {}),
      content: {
        ...shown,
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
      if (Object.keys(fields).some(k => k !== 'reminderId' && k !== 'actionUrl')
        || ('actionUrl' in fields && fields.actionUrl !== '/reminders/' + id)) continue;
      if (typeof req.identifier !== 'string' || !req.identifier) return null;
      result.set(req.identifier, id);
    }
    return result;
  } catch { return null; }
}

/** Whether this Android phone has the channel. False on iOS and web, and when the phone cannot say. */
export async function hasNotificationChannel(channelId: string): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  try {
    return Boolean(await getModule()?.getNotificationChannelAsync(channelId));
  } catch {
    return false;
  }
}

export interface ScheduledNotification { identifier: string; title: string; body: string; data: Record<string, unknown>; /** Only Android tells when. */ at: number | null }

/** The local notifications the phone still holds for later, with their words. Empty when it cannot say. */
export async function getScheduledNotifications(): Promise<ScheduledNotification[]> {
  try {
    const requests = await getModule()?.getAllScheduledNotificationsAsync();
    return (Array.isArray(requests) ? requests : []).filter((r) => typeof r?.identifier === 'string').map(({ identifier, content, trigger }) => ({
      identifier, title: String(content?.title ?? ''), body: String(content?.body ?? ''), data: content?.data ?? {},
      at: trigger?.type === 'date' && typeof trigger.value === 'number' ? trigger.value : null,
    }));
  } catch { return []; }
}
