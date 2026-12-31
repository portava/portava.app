import { formatISODay } from './formatters.ts';

/** A moment as people read it, on this phone's clock, without the seconds: "Thu, Dec 24, 2026, 5:43 PM". */
export function dayTime(at: string | number | Date): string {
  return new Date(at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** Only the clock: "5:43 PM". */
export function clockTime(at: string | number | Date): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

const DAY = { month: 'short', day: 'numeric', year: 'numeric' } as const;
/** Only the day: "Dec 24, 2026". A calendar day without a clock ("2026-12-24") is the same day in every time zone. */
export function dayOnly(at: string | number | Date): string {
  return typeof at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(at) ? formatISODay(at, undefined, DAY) : new Date(at).toLocaleDateString(undefined, DAY);
}
