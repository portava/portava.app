/**
 * What an alert does while the app is open.
 *
 * The server tells an open app about a notice twice: through the live stream, which shows the app's own banner, and by
 * push, which the phone shows. Whichever comes first is shown, the other one is not. A message for the conversation on
 * the screen is not announced on top of it: it is already there. Local alerts (reminders) name no notice and always show.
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

/** Only an ordinary message: a call, a request or anything urgent is still announced. */
function isOnScreen(eventType: unknown, actionUrl: unknown): boolean {
  if (eventType !== 'telegraph.message' || typeof actionUrl !== 'string' || !openPage) return false;
  const path = normalizeNotificationRoute(actionUrl)?.split(/[?#]/, 1)[0];
  return !!path && path.startsWith('/messages/') && path === openPage;
}

/** May the app show its own banner for this notice from the live stream? */
export function mayShowInApp(notice: { id: string; eventType?: string; actionUrl?: string | null }): boolean {
  return !isOnScreen(notice.eventType, notice.actionUrl) && claim(notice.id);
}

/** How the phone shows a push or a local alert that arrives while the app is open. */
export function phoneAlertBehavior(data: Record<string, unknown> | null | undefined) {
  // Somebody in the open conversation asks for help: the push says so (the stream does not), and it rings.
  const quiet = data?.cause !== 'SAFETY' && isOnScreen(data?.eventType, data?.actionUrl);
  const show = !quiet && claim(data?.notificationId);
  return { shouldShowBanner: show, shouldPlaySound: show, shouldSetBadge: false, shouldShowList: show };
}
