/**
 * What else is on in the city, between the posts of Roam. Pure: no React, no clock of its own, `now` is handed in.
 *
 * Everything here was loaded: events of the list that the Events tab reads, and gems of the feed that the Gems page
 * reads. When something is "on now" or "soon" is the rule of Pulse (cityBeat.ts), so the two pages never disagree.
 */
import type { EventListItem } from '../../services/events.ts';
import type { GemsFeedItem } from '../../hooks/useGemsFeed.ts';
import { countActivities, phaseOf, type Activity } from '../pulse/cityBeat.ts';

export type RoamExtra =
  /** `again`: an event of the same kind without a cover stands before it, with the bundled picture of that kind. */
  | { kind: 'event'; key: string; event: EventListItem; activity: Activity; again: boolean }
  | { kind: 'gem'; key: string; gem: GemsFeedItem };

/** One tile in four: the first stands beside the first post, and three posts stand between it and the next. */
const FIRST = 1;
const APART = 3;
/** Every third of them is a gem, as long as there are both. */
const GEM_EVERY = 3;
/** A quiet city has few posts. Below the last one the rest of the city goes on, until the page has this many tiles. */
const SHORT_PAGE = 12;

const time = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at) ? at : null;
};

/** An event as Pulse counts it. Null for one without a date: nobody can say whether it is on. */
export function activityOf(event: EventListItem): Activity | null {
  const start = time(event.startsAt), end = time(event.endsAt);
  if (start === null) return null;
  return {
    id: event.id, title: event.title, place: event.locationName ?? event.city, startAt: event.startsAt!, start,
    end: end !== null && end > start ? end : null, zone: event.timezone ?? null, going: event.goingCount ?? null,
    full: event.state === 'full' || event.state === 'waitlist', fits: false,
    mine: event.isHost ? 'host' : event.myRsvp === 'going' ? 'joined' : null,
  };
}

const RANK = { running: 0, soon: 1, later: 2, gone: 3 } as const;

/** What is on now, then what starts soon, then the rest by its start; a gem after every second event. */
export function orderExtras(events: readonly EventListItem[], gems: readonly GemsFeedItem[], now: number): RoamExtra[] {
  const seen = new Set<string>();
  const dated = events.flatMap((event) => {
    const activity = activityOf(event);
    if (!activity || seen.has(event.id) || event.state === 'completed' || event.state === 'cancelled') return [];
    seen.add(event.id);
    const phase = phaseOf(activity, now);
    return phase === 'gone' ? [] : [{ event, activity, rank: RANK[phase] }];
  }).sort((a, b) => a.rank - b.rank || a.activity.start - b.activity.start || a.event.id.localeCompare(b.event.id));
  const hidden = gems.filter((gem, at) => gems.findIndex((one) => one.id === gem.id) === at);
  const out: RoamExtra[] = [], pictured = new Map<string, number>();
  while (dated.length || hidden.length) {
    const gem = hidden.length > 0 && (dated.length === 0 || out.length % GEM_EVERY === GEM_EVERY - 1);
    if (gem) { const next = hidden.shift()!; out.push({ kind: 'gem', key: `gem:${next.id}`, gem: next }); }
    else {
      const { event, activity } = dated.shift()!, kind = (event.category ?? '').toLowerCase(), earlier = pictured.get(kind) ?? 0;
      if (!event.coverUrl) pictured.set(kind, earlier + 1);
      out.push({ kind: 'event', key: `event:${event.id}`, event, activity, again: !event.coverUrl && earlier % 2 === 1 });
    }
  }
  return out;
}

/**
 * Where each of them goes: `before` is the index of the post it stands in front of. The places only depend on what
 * comes before them, so the next page of posts moves nothing that is already on the screen.
 * `complete`: there are no more posts to load.
 */
export function placeExtras<T>(extras: readonly T[], posts: number, complete: boolean): Array<{ before: number; extra: T }> {
  const between = extras.filter((_, at) => FIRST + at * APART <= posts);
  const placed = between.map((extra, at) => ({ before: FIRST + at * APART, extra }));
  if (!complete) return placed;
  const rest = extras.slice(between.length, between.length + Math.max(0, SHORT_PAGE - posts - between.length));
  return [...placed, ...rest.map((extra) => ({ before: posts, extra }))];
}

export interface NowWords { count: number; words: string; live: boolean }

/** "3 on now in Tokyo", or else what is still to come. Counts what was loaded; with nothing to count it says nothing. */
export function nowWords(activities: readonly Activity[], now: number, city: string | null): NowWords | null {
  if (!city) return null;
  const { now: running, today } = countActivities(activities, now);
  if (running) return { count: running, words: `on now in ${city}`, live: true };
  if (today) return { count: today, words: `later today in ${city}`, live: false };
  const coming = activities.filter((one) => one.start > now).length;
  return coming ? { count: coming, words: `coming up in ${city}`, live: false } : null;
}
