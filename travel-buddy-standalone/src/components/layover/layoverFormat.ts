/**
 * Shared formatting helpers for Layover Mode UI.
 */
import { brand } from '../../theme/brand.ts';
import { color } from '../../theme/tokens.ts';
import { showClock } from '../../lib/meetupTime.ts';

/** An instant on the airport's clock, written the phone's way: "5:20 PM" or "17:20" (falls back to UTC). */
export function fmtClock(iso: string | Date | null | undefined, tz?: string | null): string {
  if (!iso) return '—';
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: tz ?? undefined,
    }).format(d);
  } catch {
    return `${d.toISOString().slice(11, 16)} UTC`;
  }
}

/** The same hour, kept in one piece at the end of a line: never "5:20" above "PM". */
export function inOnePiece(clock: string): string {
  return clock.replace(/\s/g, '\u00A0');
}

/** An hour at the airport as the server sends it ("17:20"), written like every other hour on this phone. */
export function airportHourWords(clock: string): string {
  return /^\d{1,2}:\d{2}$/.test(clock) ? showClock(clock, 'numeric') : clock;
}

const RETURN_STATE_WORDS: Record<string, string> = {
  NORMAL: 'On track', RETURN_SOON: 'Head back soon', RETURN_NOW: 'Head back now', CONNECTION_AT_RISK: 'Connection at risk',
};

/** The state of the way back, in words. One that this app does not know yet is shown without its underscores. */
export function returnStateWords(state: string): string {
  return Object.hasOwn(RETURN_STATE_WORDS, state) ? RETURN_STATE_WORDS[state] : state.replaceAll('_', ' ').toLowerCase();
}

/** How one gets there, in words: the server says "transit" on one route and "TRANSIT" on another. */
export function travelModeWords(mode: string | null | undefined): string {
  const code = (mode ?? '').toLowerCase().replaceAll('_', ' ').trim();
  if (code === '' || code === 'unknown') return 'Travel';
  if (code === 'transit') return 'Public transport';
  return code.charAt(0).toUpperCase() + code.slice(1);
}

/** "135" → "2h 15m", "45" → "45m". Lives in the pure `layoverDuration.ts` (see there); re-exported so no caller changes. */
export { fmtDur } from './layoverDuration.ts';

/**
 * The server's and the tables' words as a person reads them: they begin with a capital, and what stands behind a long
 * dash is a sentence of its own, both with their full stop. A thought between a PAIR of dashes stays inside its sentence,
 * in brackets: cut in three it would say things nobody said. No word is added, left out or changed; a bare code stays as it is.
 */
export function inSentences(words: string): string {
  const said = words.replace(/ — ([^—.!?]+) — /g, ' ($1) ').replace(/ — (\S)/g, (_, first: string) => `. ${first.toUpperCase()}`);
  if (!said.includes(' ')) return words;
  return said.charAt(0).toUpperCase() + said.slice(1) + (said === words || /[.!?…]$/.test(said) ? '' : '.');
}

/** Remaining time until an instant, clamped at zero. */
export function remainingMin(targetIso: string | null | undefined, nowMs: number): number {
  if (!targetIso) return 0;
  const target = new Date(targetIso).getTime();
  if (Number.isNaN(target)) return 0;
  return Math.max(0, Math.round((target - nowMs) / 60_000));
}

/** The words of an idea's safety and the pill they stand on. Green only for what the server calls safe, the full orange for what it advises against. */
export function safetyColors(rating: string): { bg: string; fg: string } {
  switch (rating) {
    case 'safe':               return { bg: brand.paper,  fg: color.success };
    case 'possible_but_risky': return { bg: brand.tint,   fg: brand.strong };
    case 'not_recommended':    return { bg: brand.orange, fg: brand.ink };
    case 'airport_only':       return { bg: brand.paper,  fg: brand.ink };
    default:                   return { bg: brand.paper,  fg: brand.secondary };
  }
}

/**
 * How long one leg of a route takes, in words. The server fills a drive's minutes
 * from Google's `staticDuration`, which leaves traffic out; only the total of the
 * route counts it. So never use this for that total.
 */
export function legMinutesWords(leg: { mode: string; minutes: number }): string {
  return `${leg.minutes} min${travelModeWords(leg.mode) === 'Drive' ? ' without traffic' : ''}`;
}
