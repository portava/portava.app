/**
 * Shared formatting helpers for Layover Mode UI.
 */
import { color } from '../../theme/tokens.ts';
import type { LayoverTier } from '../../services/layover.ts';
import { showClock } from '../../lib/meetupTime.ts'; import { modeWord, returnStateWord } from './layoverWords.ts'; import { formatSpan, formatStoredClock, formatTime, tr } from '../../i18n/index.ts';

/** An instant on the airport's clock, written the phone's way: "5:20 PM" or "17:20" (falls back to UTC). */
export function fmtClock(iso: string | Date | null | undefined, tz?: string | null): string {
  if (!iso) return '—';
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) return '—';
  try {
    return formatTime(d, {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: tz ?? undefined,
    });
  } catch {
    return tr('layover.utc', { storedClock: formatStoredClock(d.toISOString().slice(11, 16)) });
  }
}

/** An hour at the airport as the server sends it ("17:20"), written like every other hour on this phone. */
export function airportHourWords(clock: string): string {
  return /^\d{1,2}:\d{2}$/.test(clock) ? showClock(clock, 'numeric') : clock;
}

const capital = (word: string): string => word.charAt(0).toLocaleUpperCase() + word.slice(1);
const RETURN_STATES = new Set([
  'NORMAL', 'RETURN_SOON', 'RETURN_NOW', 'CONNECTION_AT_RISK', // "On track", "Head back soon", "Head back now", "Connection at risk"
]);

/** The state of the way back, in words. One that this app does not know yet is shown without its underscores. */
export function returnStateWords(state: string): string {
  return RETURN_STATES.has(state) ? capital(returnStateWord(state)) : returnStateWord(state);
}

/** How one gets there, in words: the server says "transit" on one route and "TRANSIT" on another. */
export function travelModeWords(mode: string | null | undefined): string {
  const code = (mode ?? '').toLowerCase().trim();
  if (code === '' || code === 'unknown') return tr('layover.travel2');
  return capital(modeWord(code));
}

/** "135" → "2h 15m", "45" → "45m". Lives in the pure `layoverDuration.ts` (see there); re-exported so no caller changes. */
export { fmtDur } from './layoverDuration.ts';

/** Remaining time until an instant, clamped at zero. */
export function remainingMin(targetIso: string | null | undefined, nowMs: number): number {
  if (!targetIso) return 0;
  const target = new Date(targetIso).getTime();
  if (Number.isNaN(target)) return 0;
  return Math.max(0, Math.round((target - nowMs) / 60_000));
}

export function tierDotColor(tier: LayoverTier): string {
  switch (tier) {
    case 'too_short':    return color.signal;
    case 'airport_only': return color.warn;
    case 'quick_city':   return '#5AA9C4';
    case 'half_day':     return color.success;
    case 'overnight':    return '#9B7BD4';
    default:             return color.faint;
  }
}

export const REC_EMOJI: Record<string, string> = {
  food: '🍜', activity: '🎯', rest: '😴', meetup: '🤝',
  nightlife: '🌙', shopping: '🛍', culture: '🏛',
};

export function safetyColors(rating: string): { bg: string; fg: string } {
  switch (rating) {
    case 'safe':               return { bg: 'rgba(46,125,91,0.12)',  fg: color.success };
    case 'possible_but_risky': return { bg: 'rgba(200,133,26,0.14)', fg: color.warn };
    case 'not_recommended':    return { bg: 'rgba(255,77,46,0.12)',  fg: color.signalDim };
    case 'airport_only':       return { bg: 'rgba(10,61,74,0.10)',   fg: color.deep };
    default:                   return { bg: color.haze, fg: color.mute };
  }
}

/**
 * How long one leg of a route takes, in words. The server fills a drive's minutes
 * from Google's `staticDuration`, which leaves traffic out; only the total of the
 * route counts it. So never use this for that total.
 */
export function legMinutesWords(leg: { mode: string; minutes: number }): string {
  const span = formatSpan(leg.minutes, 'minute', 'short');
  return travelModeWords(leg.mode) === travelModeWords('drive') ? tr('layover.withoutTraffic', { span }) : span;
}
