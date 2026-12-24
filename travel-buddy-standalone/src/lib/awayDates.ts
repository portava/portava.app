/**
 * Away-date helpers for buddy profiles.
 *
 * Blocked ranges arrive as ISO YYYY-MM-DD strings. Parsing uses the
 * `T00:00:00` suffix so the Date reflects the local calendar date
 * regardless of runtime timezone (bare `YYYY-MM-DD` parses as UTC
 * midnight and shifts a day back in negative-UTC zones).
 */
import { formatDateRange } from '../i18n/index.ts'; import { localTodayKey } from '../utils/localDate.ts';
export type AwayRange = {
  startDate: string; // ISO YYYY-MM-DD
  endDate: string;   // ISO YYYY-MM-DD (same as startDate for single-day blocks)
};

/** Format a blocked range like "Aug 1–5" or "Jul 30 – Aug 2". */
export function formatAwayRange(range: AwayRange): string {
  const start = new Date(`${range.startDate}T00:00:00`);
  const end = new Date(`${range.endDate}T00:00:00`);
  // The language decides where the month stands ("1–5 thg 8"), so the text is made in one
  // piece and never put together from days and months here.
  return formatDateRange(start, end, {
    month: 'short',
    day: 'numeric',
  });
}

/**
 * Keep only ranges that haven't fully passed (endDate >= today),
 * sorted by start date ascending. Ranges ending today are included.
 */
export function upcomingAwayRanges<T extends AwayRange>(
  ranges: T[],
  todayIso: string = localTodayKey(),
): T[] {
  return ranges
    .filter(r => r.endDate >= todayIso)
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
}
