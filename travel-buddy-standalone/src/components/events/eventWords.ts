/** The words and the sizes of one event's page. Pure: `now` is handed in, and nothing is guessed that the server did not name. */
import { displayWidth } from '../../theme/brand.ts';
import { eventClock, eventDay, eventOtherDay, splitIso } from '../../lib/eventDateTime.ts';
import { duration, MINUTE, phaseOf, spanOf } from '../pulse/cityBeat.ts';

/** A name as a headline: the words that hold still, and the last one, which hangs. */
export function nameParts(name: string): { lead?: string; accent: string } {
  const words = name.trim().replace(/\s+/g, ' ');
  const cut = words.lastIndexOf(' ');
  return cut > 0 ? { lead: words.slice(0, cut), accent: words.slice(cut + 1) } : { accent: words };
}

/** How many lines of `room` the words take at this size. A word is never broken. */
function linesOf(words: string, size: number, room: number): number {
  let lines = 0, left = 0;
  for (const word of words.split(' ')) {
    const wide = displayWidth(word) * size;
    if (lines === 0 || left + wide > room) { lines += 1; left = wide; } else left += wide;
    left += 0.27 * size;
  }
  return lines;
}

/**
 * The largest size at which a name, which nobody can see beforehand, stays within `lines` lines and no word is cut.
 * Null when one of its words does not fit even a little below `least`: then the name stands still and wraps like any text.
 */
export function nameSize(name: string, room: number, most: number, lines = 4, least = 27): number | null {
  const { lead, accent } = nameParts(name);
  const widest = Math.max(...(lead ?? '').split(' ').map(displayWidth), displayWidth(accent));
  for (let size = most; size >= least; size -= 1) {
    if (widest * size <= room && (lead ? linesOf(lead, size, room) : 0) + 1 <= lines) return size;
  }
  // A long name may take more lines, but a long word on a narrow phone only fits if it is printed smaller still.
  for (let size = least; size >= least - 5; size -= 1) if (widest * size <= room) return size;
  return null;
}

const DAY = 24 * 60 * MINUTE;

/** "Starts in 7 h 5 min", "Starts tomorrow", "Starts in 4 days", by the calendar of the event's place. */
export function startsWords(startsAt: string, zone: string | null | undefined, now: number): string {
  const wait = Date.parse(startsAt) - now;
  const [today, day] = [new Date(now).toISOString(), startsAt].map(iso => Date.parse(`${splitIso(iso, zone).dateStr}T00:00:00Z`));
  const days = Math.round((day - today) / DAY);
  if (wait < DAY / 2 || days < 1 || !Number.isFinite(days)) return `Starts in ${duration(wait)}`;
  return days === 1 ? 'Starts tomorrow' : `Starts in ${days} days`;
}

export interface LiveWords {
  /** The large line. Null when there is nothing to say about the hour. */
  line: string | null;
  /** How much of it is over, from 0 to 1. Null without a named end, or while it is not on. */
  progress: number | null;
}

/** What the clock says about an event at this minute. `open`: it has not ended, and nobody called it off. */
export function liveWords(event: { startsAt: string | null; endsAt: string | null; timezone?: string | null }, open: boolean, now: number): LiveWords {
  const span = event.startsAt ? spanOf({ startAt: event.startsAt, endAt: event.endsAt ?? undefined } as Parameters<typeof spanOf>[0]) : null;
  if (!span || !open) return { line: null, progress: null };
  if (span.start > now) return { line: startsWords(event.startsAt!, event.timezone, now), progress: null };
  if (phaseOf(span, now) === 'running' && span.end !== null) {
    return { line: `${duration(span.end - now)} left`, progress: Math.min(1, Math.max(0, (now - span.start) / (span.end - span.start))) };
  }
  return { line: `Started ${duration(Math.max(MINUTE, now - span.start))} ago`, progress: null };
}

/** "Until 11:05 PM", with the day in front when it ends on another one: "Until Sun, Jan 3, 2:00 AM". */
export function untilWords(startsAt: string | null, endsAt: string | null, zone: string | null | undefined): string | null {
  if (!endsAt || !eventClock(endsAt, zone, false)) return null;
  const otherDay = startsAt ? eventOtherDay(endsAt, zone, new Date(startsAt)) : eventDay(endsAt, zone);
  return `Until ${[otherDay, eventClock(endsAt, zone, false)].filter(Boolean).join(', ')}`;
}

/** "(Tokyo time)", where the clock of the phone shows another hour. */
export function zoneWords(iso: string | null, zone: string | null | undefined): string | null {
  const whole = eventClock(iso, zone, false);
  return eventClock(iso, zone).slice(whole.length).replace(/[()]/g, '').trim() || null;
}

/** "Food", "Live music". */
export const kindWords = (category: string) => category.charAt(0).toUpperCase() + category.slice(1).replace(/_/g, ' ');

/** "Ages 21 to 45", "Ages 21+", "Up to age 45". */
export function ageWords(min: number | null | undefined, max: number | null | undefined): string | null {
  if (min && max) return `Ages ${min} to ${max}`;
  return min ? `Ages ${min}+` : max ? `Up to age ${max}` : null;
}
