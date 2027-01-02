import { AccessibilityInfo } from 'react-native';
import { ANDROID_RETURN_MS } from '../../hooks/androidWindowReturn.ts';
import { currentDiscoveryScope } from '../../services/discoveryViewerScope.ts';

/** With VoiceOver on iOS 26.5 a focus move lands about 0.8 s after it is requested, and
 * cuts off anything already being spoken. */
export const SPEAK_AFTER_FOCUS_MS = 1200;

let waiting: { message: string; viewer: string | undefined }[] = [];
let holdUntil = 0;
let hold: ReturnType<typeof setTimeout> | null = null;

/** Shared by every menu: the next one opened is as able to interrupt a result as the last. */
function flush() {
  hold = null;
  holdUntil = 0;
  const { viewer } = currentDiscoveryScope();
  const ready = waiting.filter(item => item.viewer === viewer);
  waiting = [];
  for (const { message } of ready) {
    // Queued, so iOS finishes speaking the newly focused element first.
    try { AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true }); } catch { /* not available */ }
  }
}

/** Focus is about to move. Hold every result until it has landed. */
export function holdAnnouncements(ms = SPEAK_AFTER_FOCUS_MS) {
  // A row handoff can outlast the dismissal that follows it.
  const until = Date.now() + ms;
  if (hold !== null && until <= holdUntil) return;
  if (hold !== null) clearTimeout(hold);
  holdUntil = until;
  hold = setTimeout(flush, ms);
}

/** Android is waiting for its window before moving focus. Hold results through both. */
export const holdForWindowReturn = () => holdAnnouncements(ANDROID_RETURN_MS + SPEAK_AFTER_FOCUS_MS);

/** Say `message` now, or as soon as focus has settled. Another account never hears it. */
export function announceResult(message: string, viewer: string | undefined) {
  waiting.push({ message, viewer });
  if (hold === null) flush();
}

export function _resetMenuAnnouncementsForTests() {
  if (hold !== null) clearTimeout(hold);
  hold = null;
  holdUntil = 0;
  waiting = [];
}
