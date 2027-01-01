/**
 * What stands on the moving top of Pulse, and what it says. Pure: no React, no clock of its own, `now` is handed in.
 *
 * Every activity here was loaded by the page: an event of the Live Pulse answer, an event of the city's list, or one that
 * is in both. Its start and its end are the ones the server named. An end that nobody named is never guessed.
 */
import type { CityEvent } from '../../types/models.ts';
import type { LivePulseItem } from '../../services/livePulse.ts';
import { eventClock, eventOtherDay } from '../../lib/eventDateTime.ts';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

/** It counts down from here on. The same hour in which the server says "Starting Soon". */
export const SOON = HOUR;
/** An activity without a named end stays this long after its start. "Happening Now" in Explore Today has the same window. */
export const OPEN_END = HOUR;
/** The coming hours. A quiet morning looks further ahead, until it has found ENOUGH, and never past a waking day. */
export const AHEAD = 6 * HOUR;
export const FURTHEST = 14 * HOUR;
const ENOUGH = 3;
/** More than anybody waits for on a drifting rail. The whole day stands in the list below. */
export const MOST = 12;

export interface Activity {
  /** The id of the event, whichever list it came from. */
  id: string;
  title: string;
  /** Where, or whatever the server wrote under the title. */
  place: string | null;
  startAt: string;
  start: number;
  end: number | null;
  /** The zone of its place. Null when the server named none: then the clock of the phone counts. */
  zone: string | null;
  going: number | null;
  full: boolean;
  /** Inside the hours the viewer said they are free. */
  fits: boolean;
  /** The viewer hosts it or has said yes. */
  mine: 'host' | 'joined' | null;
  /** The card of Live Pulse it stands for. It decides what a tap does and what is reported. */
  live?: LivePulseItem;
  /** The card of the city's list it stands for, when Live Pulse has none. */
  event?: CityEvent;
}

export type Phase = 'running' | 'soon' | 'later' | 'gone';

const time = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at) ? at : null;
};

/** When an event of the city's list begins and ends. An end that is not after the start is no end. Null without a start. */
export function spanOf(event: Pick<CityEvent, 'startAt' | 'endAt'>): Pick<Activity, 'start' | 'end'> | null {
  const start = time(event.startAt);
  return start === null ? null : { start, end: endAfter(start, time(event.endAt)) };
}
const endAfter = (start: number, end: number | null) => (end !== null && end > start ? end : null);

/** One activity per event, from both lists. Where both know it, Live Pulse says what a tap does, and each fills the other's gaps. */
export function collectActivities(
  items: readonly LivePulseItem[], events: readonly CityEvent[], fits: readonly CityEvent[] = [],
): Activity[] {
  const free = new Set(fits.map(event => event.id));
  // Live Pulse names no zone. An event of this city still happens on the clock of this city.
  const zones = new Map(events.filter(event => event.timezone).map(event => [event.city.toLowerCase(), event.timezone!]));
  const found = new Map<string, Activity>();
  for (const event of events) {
    const span = spanOf(event);
    if (!span || found.has(event.id)) continue;
    const going = event.attendeeCount ?? null;
    found.set(event.id, {
      id: event.id, title: event.title, place: event.city || null, startAt: event.startAt, ...span, zone: event.timezone ?? null,
      going, full: event.capacity != null && (going ?? 0) >= event.capacity, fits: free.has(event.id), mine: null, event,
    });
  }
  const live = new Set<string>();
  for (const item of items) {
    const start = time(item.starts_at);
    if (item.item_type !== 'event' || start === null || live.has(item.item_id)) continue;
    live.add(item.item_id);
    const known = found.get(item.item_id);
    found.set(item.item_id, {
      id: item.item_id, title: item.title, place: item.subtitle ?? known?.place ?? item.city, startAt: item.starts_at!, start,
      end: endAfter(start, time(item.ends_at)) ?? endAfter(start, known?.end ?? null), zone: known?.zone ?? zones.get(item.city?.toLowerCase() ?? '') ?? null, going: item.people_count ?? known?.going ?? null,
      full: known?.full ?? false, fits: free.has(item.item_id),
      mine: item.user_relationship === 'host' || item.user_relationship === 'joined' ? item.user_relationship : null, live: item,
    });
  }
  return [...found.values()];
}

export function phaseOf({ start, end }: Pick<Activity, 'start' | 'end'>, now: number): Phase {
  if (start > now) return start - now <= SOON ? 'soon' : 'later';
  return now < (end ?? start + OPEN_END) ? 'running' : 'gone';
}

const byStart = (a: Activity, b: Activity) => a.start - b.start || a.id.localeCompare(b.id);

/**
 * The activities around the viewer's time, in the order of the rail: from what runs already to the coming hours. With
 * free hours set, what fits them leads, and with it what the viewer has already said yes to.
 */
export function activitiesAround(all: readonly Activity[], now: number): Activity[] {
  const running = all.filter(one => phaseOf(one, now) === 'running');
  const coming = all.filter(one => one.start > now && one.start - now <= FURTHEST).sort(byStart);
  const until = Math.max(now + AHEAD, coming[Math.min(ENOUGH, coming.length) - 1]?.start ?? 0);
  const near = [...running, ...coming.filter(one => one.start <= until)].sort(byStart);
  const leads = near.some(one => one.fits) ? near.filter(one => one.fits || one.mine) : [];
  return [...leads, ...near.filter(one => !leads.includes(one))].slice(0, MOST);
}

// ── Words ─────────────────────────────────────────────────────────────────────

/** "15 min", "1 h", "1 h 35 min". */
export function duration(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / MINUTE));
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return [hours ? `${hours} h` : '', rest ? `${rest} min` : ''].filter(Boolean).join(' ');
}

export interface Wording {
  /** The small line on top: which of the three it is. */
  state: string;
  /** The large print. */
  big: string;
  /** Under the title, before the place. */
  note: string | null;
  /** How much of it is over, from 0 to 1. Null without a named end. */
  progress: number | null;
}

/** What the ticket says at this minute. */
export function wordsFor(one: Activity, now: number): Wording {
  const clock = eventClock(one.startAt, one.zone, false), phase = phaseOf(one, now);
  if (phase === 'running') {
    if (one.end === null) return { state: 'On now', big: now - one.start < MINUTE ? 'Just started' : `${duration(Math.floor((now - one.start) / MINUTE) * MINUTE)} in`, note: `Since ${clock}`, progress: null };
    return {
      state: 'On now', big: `${duration(one.end - now)} left`, note: `Until ${eventClock(new Date(one.end).toISOString(), one.zone, false)}`,
      progress: Math.min(1, Math.max(0, (now - one.start) / (one.end - one.start))),
    };
  }
  if (phase === 'soon') return { state: 'Starts soon', big: `In ${duration(one.start - now)}`, note: clock, progress: null };
  return { state: `In ${duration(one.start - now)}`, big: clock, note: eventOtherDay(one.startAt, one.zone, new Date(now)) || null, progress: null };
}

export interface Counts { now: number; today: number; afterMidnight: number }

/** Of everything that was loaded, also what the rail has no room for. "Today" is the day at the place of the event. */
export function countActivities(all: readonly Activity[], now: number): Counts {
  const counts: Counts = { now: 0, today: 0, afterMidnight: 0 };
  for (const one of all) {
    const phase = phaseOf(one, now);
    if (phase === 'running') counts.now++;
    else if (phase !== 'gone' && !eventOtherDay(one.startAt, one.zone, new Date(now))) counts.today++;
    else if (phase !== 'gone' && one.start - now <= AHEAD) counts.afterMidnight++;
  }
  return counts;
}

/** "3 on now, 4 later today", in pieces, so that the numbers can be printed larger. A number of zero says nothing. */
export function countWords({ now, today, afterMidnight }: Counts): Array<{ count: number; words: string }> {
  return [
    { count: now, words: 'on now' },
    { count: today, words: 'later today' },
    { count: afterMidnight, words: 'after midnight' },
  ].filter(part => part.count > 0);
}

// ── The rail between two answers ──────────────────────────────────────────────

/**
 * Where the rail has to stand so that the ticket in front stays where the eye has it, when others left, came or changed
 * places. If the one in front itself has gone, the next one that is still there takes its place.
 */
export function keepInFront(offset: number, before: readonly string[], after: readonly string[], pitch: number): number {
  if (!before.length || !after.length || before.join() === after.join()) return offset;
  const front = Math.floor(offset / pitch + 0.5), within = offset - front * pitch;
  for (let step = 0; step < before.length; step++) {
    const at = after.indexOf(before[(((front + step) % before.length) + before.length) % before.length]!);
    if (at >= 0) return at * pitch + within;
  }
  return 0;
}
