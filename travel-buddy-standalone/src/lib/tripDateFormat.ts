/**
 * formatTripDateRange — human-readable trip date range for cards/lists.
 *
 * Names the stored days (formatISODay), so they never shift by one day in
 * timezones behind UTC (e.g. UTC-5 reading "2024-12-22" as Dec 21 with plain
 * new Date()), nor where the clocks were moved since.
 *
 * Examples:
 *   Dec 22 – Dec 26      (start + end)
 *   Dec 22               (single date, no end date)
 *   Dates TBD            (no start date, or unparsable input)
 */
import { formatISODay, fromISODate } from './dateTime/formatters.ts';

const SHORT_DATE_OPTS: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };

export function formatTripDateRange(
  startDate?: string | null,
  endDate?: string | null,
): string {
  if (!startDate || !fromISODate(startDate)) return 'Dates TBD';

  const startLabel = formatISODay(startDate, undefined, SHORT_DATE_OPTS);
  if (!endDate || !fromISODate(endDate)) return startLabel;

  return `${startLabel} – ${formatISODay(endDate, undefined, SHORT_DATE_OPTS)}`;
}
