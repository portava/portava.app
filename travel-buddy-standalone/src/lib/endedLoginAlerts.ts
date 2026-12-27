/**
 * A login has ended on this phone: what it had set to ring for its trips, events and layovers must not ring for whoever
 * uses the phone next, and what already rang must not stay on the lock screen. The pages keep the ids of their own alerts, so that they can say what rings here: those go too.
 * Personal reminders are taken back and set again by services/reminders.ts.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { EVENT_ALERTS_KEY, type KeptAlert } from './eventReminderAlerts.ts';
import { alertsRemainOf, cancelAlertsOf, clearShownAlertsOf } from './safeNotifications.ts';
import { TRIP_ALERTS_KEY } from '../features/trips/sharedContent/tripSharedContent.ts';

/** `unnamed`: also the shown notices that name no account. Answers whether nothing of this account rings or shows any more. */
export async function dropAlertsOfEndedLogin(userId: string, unnamed = true): Promise<boolean> {
  const [gone] = await Promise.all([cancelAlertsOf(userId), unnamed ? clearShownAlertsOf(userId) : clearShownAlertsOf(userId, false)]);
  if (gone.size) await forgetIds(gone);
  return !(await alertsRemainOf(userId));
}

async function forgetIds(gone: Set<string>): Promise<void> {
  for (const key of [EVENT_ALERTS_KEY, TRIP_ALERTS_KEY]) {
    try {
      const kept = Object.entries(JSON.parse((await AsyncStorage.getItem(key)) ?? '{}') as Record<string, string | KeptAlert>);
      await AsyncStorage.setItem(key, JSON.stringify(Object.fromEntries(kept.filter(([, alert]) => !gone.has(typeof alert === 'string' ? alert : alert.id)))));
    } catch { /* the page then says that it rings here, which is no longer so */ }
  }
}
