/**
 * What must be heard while the app is open: a call, a call for help, anything urgent.
 *
 * The app's own banner and its call screen make no sound, and a push does not help: the live stream is quicker, and a
 * phone may get no push at all. So the app posts an alert of its own. It makes the phone's usual sound, so the silent
 * switch and the phone's settings decide, as for every alert. A phone that allows the app no alerts shakes instead.
 */
import { AppState, Vibration } from 'react-native';
import { getNotificationPreferences } from '../services/notifications.ts';
import { isQuietNow, mustBeHeard, SOUND_ONLY } from './foregroundAlerts.ts';
import { alertNow } from './safeNotifications.ts';

const RINGS_EVERY_MS = 3_000;
/** A call does not wait longer than this for the person's quiet hours. */
const SETTINGS_WITHIN_MS = 1_500;

/** The sound alone, at once. An iPhone reads the text of an alert first, for up to three seconds, and the sound waits. */
const JUST_SOUND = { data: { [SOUND_ONLY]: true } };

/** Away from the app the phone itself shows a push and sounds it. An alert of the app would come on top of it. */
const inFront = () => AppState.currentState !== 'background';

/** Sounds a notice that the app shows. Something urgent also gets the phone's banner: that one stands above an open sheet. */
export function soundNotice(notice: { title: string; body: string; priority?: string; actionUrl?: string | null; metadata?: Record<string, unknown> }): void {
  if (!mustBeHeard(notice) || !inFront()) return;
  void alertNow(notice.priority === 'urgent'
    ? { title: notice.title, body: notice.body, data: notice.actionUrl ? { actionUrl: notice.actionUrl } : {} }
    : JUST_SOUND,
  ).then((posted) => { if (!posted) Vibration.vibrate(); });
}

/** Quiet hours promise "no notifications". Settings that cannot be read in time are no reason to miss a call. */
async function inQuietHours(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLate = new Promise<boolean>((done) => { timer = setTimeout(() => done(false), SETTINGS_WITHIN_MS); });
  const read = getNotificationPreferences().then(({ data }) => isQuietNow(data?.preferences)).catch(() => false);
  return Promise.race([read, tooLate]).finally(() => clearTimeout(timer));
}

/** Rings for a call until the answer is called. In quiet hours the call is only on the screen. */
export function startRinging(): () => void {
  let over = false;
  let again: ReturnType<typeof setInterval> | undefined;
  const ring = () => {
    if (!inFront()) return;
    Vibration.vibrate();
    void alertNow(JUST_SOUND);
  };
  void inQuietHours().then((quiet) => {
    if (over || quiet) return;
    ring();
    again = setInterval(ring, RINGS_EVERY_MS);
  });
  return () => { over = true; clearInterval(again); Vibration.cancel(); };
}
