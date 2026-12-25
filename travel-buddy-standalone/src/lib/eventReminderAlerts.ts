/**
 * The alert this phone rings for an event reminder. The reminder itself is kept on the server; the server does not ring,
 * so the phone keeps the id of its own alert to be able to take it back later, also after the page was left. Beside it
 * stands the start that the alert names, so that a moved event is noticed.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { cancelScheduledNotification, scheduleLocalNotificationAt } from './safeNotifications.ts';

export const EVENT_ALERTS_KEY = '@travel_buddy/event_reminder_alerts_v1';
const KEY = EVENT_ALERTS_KEY;

export interface KeptAlert { id: string; startsAt: string } type Content = Parameters<typeof scheduleLocalNotificationAt>[1];

async function readAlerts(): Promise<Record<string, KeptAlert>> {
  try {
    const kept: unknown = JSON.parse((await AsyncStorage.getItem(KEY)) ?? '{}');
    return kept && typeof kept === 'object' ? (kept as Record<string, KeptAlert>) : {};
  } catch {
    return {};
  }
}

/** Whether THIS phone rings for the reminder. */
export async function eventAlertHere(reminderId: string): Promise<boolean> {
  return Boolean((await readAlerts())[reminderId]);
}

/** The start of the event as the alert of this phone names it; null when it has none. */
export async function startInAlert(reminderId: string): Promise<string | null> {
  return (await readAlerts())[reminderId]?.startsAt ?? null;
}

/** Sets the alert. False: the phone does not allow it, so nothing will ring. */
export async function keepEventAlert(
  reminderId: string, at: Date, content: Content | ((reminderId: string, at: Date) => Content), startsAt: string,
): Promise<boolean> {
  const id = await scheduleLocalNotificationAt(at, typeof content === 'function' ? content(reminderId, at) : content);
  if (!id) return false;
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify({ ...(await readAlerts()), [reminderId]: { id, startsAt } }));
    return true;
  } catch {
    await cancelScheduledNotification(id); // an alert that could never be taken back
    return false;
  }
}

/** Takes the alert back. */
export async function dropEventAlert(reminderId: string): Promise<void> {
  const { [reminderId]: kept, ...others } = await readAlerts();
  if (!kept) return;
  await cancelScheduledNotification(kept.id);
  try { await AsyncStorage.setItem(KEY, JSON.stringify(others)); } catch { /* it no longer rings */ }
}
