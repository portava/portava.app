import { formatDateTime, formatTime } from '../../i18n/index.ts';
/** A moment as people read it, on this phone's clock, without the seconds: "Thu, Dec 24, 2026, 5:43 PM". '' for no moment. */
export function dayTime(at: string | number | Date): string {
  return formatDateTime(at, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** Only the clock: "5:43 PM". */
export function clockTime(at: string | number | Date): string {
  return formatTime(at, { hour: 'numeric', minute: '2-digit' });
}
