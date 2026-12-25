/**
 * What an alert does while the app is open.
 *
 * The server tells an open app about a notice twice: through the live stream, which shows the app's own banner, and by
 * push, which the phone shows. Whichever comes first is shown, the other one is not. A message for the conversation on
 * the screen is not announced on top of it: it is already there. Local alerts (reminders) name no notice and always show.
 * The app's own banner is silent: what must be heard rings through `ring.ts`, whether a push comes or not.
 */
import { normalizeNotificationRoute } from './notificationRoute.ts';

let openPage: string | null = null;
/** The page on the screen, told by the root of the app. */
export function setOpenPage(path: string | null): void { openPage = path; }

const shown = new Set<string>();
/** For a test. */
export function forgetShownAlerts(): void { shown.clear(); }

function claim(id: unknown): boolean {
  if (typeof id !== 'string' || !id) return true;
  if (shown.has(id)) return false;
  shown.add(id);
  if (shown.size > 128) shown.delete(shown.values().next().value!);
  return true;
}

/** Under this name an alert that the app posts by itself asks for the sound alone: the words are on the screen. */
export const SOUND_ONLY = 'soundOnly';

interface StreamNotice { id: string; eventType?: string; priority?: string; actionUrl?: string | null; metadata?: Record<string, unknown> }

/** A message of somebody who has asked for help and has not taken it back. */
const asksForHelp = (notice: Pick<StreamNotice, 'metadata'>) => notice.metadata?.cause === 'SAFETY';

/** Must this notice be heard? A call for help and anything else that is urgent. A call rings through its own screen. */
export function mustBeHeard(notice: Pick<StreamNotice, 'priority' | 'metadata'>): boolean {
  return notice.priority === 'urgent' || asksForHelp(notice);
}

/** Is it one of this person's quiet hours now? They follow the saved time zone, or else the clock of the phone. The same time twice is the whole day, as for the server's pushes. */
export function isQuietNow(prefs: { quietHoursEnabled: boolean; quietStart: string; quietEnd: string; timezone?: string | null } | null | undefined, now = new Date()): boolean {
  if (!prefs?.quietHoursEnabled) return false;
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: prefs.timezone ?? undefined, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now); // locale-format-ok: only compared with the saved hours
  const [start, end] = [prefs.quietStart.slice(0, 5), prefs.quietEnd.slice(0, 5)];
  return start < end ? clock >= start && clock < end : clock >= start || clock < end;
}

/** Only an ordinary message: a call, a request or anything urgent is still announced. */
function isOnScreen(eventType: unknown, actionUrl: unknown): boolean {
  if (eventType !== 'telegraph.message' || typeof actionUrl !== 'string' || !openPage) return false;
  const path = normalizeNotificationRoute(actionUrl)?.split(/[?#]/, 1)[0];
  return !!path && path.startsWith('/messages/') && path === openPage;
}

/** May the app show its own banner for this notice from the live stream? */
export function mayShowInApp(notice: StreamNotice): boolean {
  return (asksForHelp(notice) || !isOnScreen(notice.eventType, notice.actionUrl)) && claim(notice.id);
}

/** How the phone shows a push or a local alert that arrives while the app is open. */
export function phoneAlertBehavior(data: Record<string, unknown> | null | undefined) {
  if (data?.[SOUND_ONLY] === true) return { shouldShowBanner: false, shouldPlaySound: true, shouldSetBadge: false, shouldShowList: false };
  // Somebody in the open conversation asks for help: the push says so, and it rings.
  const quiet = data?.cause !== 'SAFETY' && isOnScreen(data?.eventType, data?.actionUrl);
  const show = !quiet && claim(data?.notificationId);
  return { shouldShowBanner: show, shouldPlaySound: show, shouldSetBadge: false, shouldShowList: show };
}
