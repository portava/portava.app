/**
 * The alert this phone rings for an event reminder. The reminder itself is kept on the server; the server does not ring,
 * so the phone keeps the id of its own alert to be able to take it back later, also after the page was left.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { cancelScheduledNotification, scheduleLocalNotificationAt } from './safeNotifications.ts';

export const EVENT_ALERTS_KEY = '@travel_buddy/event_reminder_alerts_v1';
const KEY = EVENT_ALERTS_KEY;

async function readAlerts(): Promise<Record<string, string>> {
  try {
    const kept: unknown = JSON.parse((await AsyncStorage.getItem(KEY)) ?? '{}');
    return kept && typeof kept === 'object' ? (kept as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** Whether THIS phone rings for the reminder. */
export async function eventAlertHere(reminderId: string): Promise<boolean> {
  return Boolean((await readAlerts())[reminderId]);
}

/** Sets the alert. False: the phone does not allow it, so nothing will ring. */
export async function keepEventAlert(
  reminderId: string, at: Date, content: Parameters<typeof scheduleLocalNotificationAt>[1],
): Promise<boolean> {
  const id = await scheduleLocalNotificationAt(at, content);
  if (!id) return false;
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify({ ...(await readAlerts()), [reminderId]: id }));
    return true;
  } catch {
    await cancelScheduledNotification(id); // an alert that could never be taken back
    return false;
  }
}

/** Takes the alert back. */
export async function dropEventAlert(reminderId: string): Promise<void> {
  const { [reminderId]: id, ...others } = await readAlerts();
  if (!id) return;
  await cancelScheduledNotification(id);
  try { await AsyncStorage.setItem(KEY, JSON.stringify(others)); } catch { /* it no longer rings */ }
}
