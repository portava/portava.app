/**
 * How the mixed answer of a search is laid out: the first row large, the rest under the name of its kind.
 *
 * The server sends the kinds woven into each other, page by page. Each page is sorted by kind for itself, so that rows
 * already on the screen stay where they are when the next page arrives.
 */
import type { UnifiedSearchResult } from '../../services/discovery.ts';

/** With which page a row came; none on the rows of the first. A page can be short, so counting rows does not tell where it ends. */
export interface Paged { page?: number }

const HEADINGS: Record<string, string> = {
  travelers: 'Travelers', buddies: 'Buddies', events: 'Events', trips: 'Trips', plans: 'Plans', places: 'Places', hidden_gems: 'Hidden Gems',
  activities: 'Activities', hashtags: 'Hashtags', posts: 'Posts', circles: 'Circles', cities: 'Cities', countries: 'Countries', stamps: 'Stamps',
  languages: 'Languages', interests: 'Interests', vibes: 'Vibes', saved: 'Saved', wishlist: 'Saved',
};

/**
 * The quiet line under the name of a row. "Paris" and "Paris, France" are one fact, and a city that has said its
 * country does not say its own name again.
 */
export function factLine(title: string, subtitle: string | null | undefined, place: string | null | undefined): string {
  const same = !!subtitle && !!place && (place.startsWith(subtitle) || subtitle.startsWith(place));
  if (same) return place.length > subtitle.length ? place : subtitle;
  if (subtitle && place && title && (place === title || place.startsWith(`${title}, `))) return subtitle;
  return [subtitle, place].filter(Boolean).join(' · ');
}

export interface PlacedResult<T> {
  result: T;
  /** The name of the kind, over the first row of each group. */
  heading: string | null;
  /** The first answer to a search of everything. */
  large: boolean;
}

/** `mixed`: a search of everything. A search of one kind keeps the order of the server and needs no headings. */
export function placeResults<T extends Pick<UnifiedSearchResult, 'type'> & Paged>(results: readonly T[], mixed: boolean): PlacedResult<T>[] {
  if (!mixed) return results.map(result => ({ result, heading: null, large: false }));
  const placed: PlacedResult<T>[] = [];
  let last: string | null = null;
  for (let start = 0, end = 0; start < results.length; start = end) {
    while (end < results.length && results[end]!.page === results[start]!.page) end++;
    const page = results.slice(start, end);
    if (start === 0) placed.push({ result: page.shift() as T, heading: null, large: true });
    const kinds = new Map<string, T[]>();
    for (const result of page) {
      const heading = HEADINGS[result.type] ?? 'More';
      kinds.set(heading, [...(kinds.get(heading) ?? []), result]);
    }
    for (const [heading, rows] of kinds) {
      rows.forEach((result, at) => placed.push({ result, heading: at === 0 && heading !== last ? heading : null, large: false }));
      last = heading;
    }
  }
  return placed;
}
