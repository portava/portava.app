/**
 * Where a trip stands on the calendar, for the large print of its boarding pass: "19 days to go", "Day 3 of 8".
 * Days are counted as dates, so neither the zone of the phone nor the change to summer time moves one.
 */
import { localDateKey } from '../utils/localDate.ts';

/** The day it is where the trip takes place, "2026-12-30"; the day on this phone while no zone is known. */
export function todayIn(timezone: string | null | undefined, now: number): string {
  if (timezone) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
      return ['year', 'month', 'day'].map((name) => parts.find((part) => part.type === name)?.value).join('-');
    } catch { /* a zone that this phone does not know */ }
  }
  return localDateKey(now);
}

/** The same for a page: the compiler keeps the answer of a plain call, and a hook is asked on every render. */
export function useTodayIn(timezone: string | null | undefined): string {
  'use no memo';
  return todayIn(timezone, Date.now());
}

const DAY = 86_400_000;
const at = (date: string | null | undefined): number | null => {
  if (!date) return null;
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d);
  return Number.isFinite(ms) ? ms : null;
};

export interface TripDayCount {
  /** Null while nothing can be counted: no dates, or no day to count from. */
  words: string | null;
  /** How much of the trip is behind the traveller, 0 to 1. */
  gone: number;
}

export function tripDayCount(startDate?: string | null, endDate?: string | null, today?: string | null): TripDayCount {
  const start = at(startDate), end = at(endDate) ?? start, now = at(today);
  if (start === null || end === null || now === null) return { words: null, gone: 0 };
  if (now > end) return { words: null, gone: 1 };
  if (now < start) {
    const left = Math.round((start - now) / DAY);
    return { words: left === 1 ? 'Tomorrow' : `${left} days to go`, gone: 0 };
  }
  const days = Math.round((end - start) / DAY) + 1, day = Math.round((now - start) / DAY) + 1;
  return { words: days === 1 ? 'Today' : `Day ${day} of ${days}`, gone: days === 1 ? 0.5 : (day - 1) / (days - 1) };
}
