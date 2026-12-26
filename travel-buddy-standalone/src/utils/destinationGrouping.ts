/**
 * Destination grouping utility — aggregates passport content by city.
 *
 * Grouping key: NFC-normalised lowercase `city|country`.
 * NFC normalisation ensures that visually identical city names stored in
 * different Unicode forms (e.g. precomposed 'Bogot\u00E1' vs decomposed
 * 'Bogota\u0301') map to the same key and are merged into one group.
 * Sources: Memories (city/country), Postcards (locationCity/locationCountry),
 *          Trips (destinationCity/destinationCountry).
 * Stamps are surfaced in the detail view by matching stamp.label (city stamps only).
 */

import type { PassportMemory } from '../services/passportStamps.ts'; import { countryName } from '../i18n/index.ts';
import type { PassportStamp, PassportPostcard } from '../types/models.ts'; import { postcardStill } from '../lib/media/videoPosterRef.ts';
import type { TripRow } from '../services/trips.ts';

export interface DestinationGroup {
  /** Lowercase grouping key: `city|country`. */
  key: string;
  /** Display-ready city name (preserves original casing). */
  city: string;
  country: string | null;
  memories: PassportMemory[];
  /** City-kind stamps whose label matches this destination. */
  stamps: PassportStamp[];
  postcards: PassportPostcard[];
  trips: TripRow[];
  /** ISO date of the most recent item across all content types. */
  mostRecentAt: string;
  /** Best available hero image URL (prefers a photo postcard, then trip cover, then the poster of a video postcard). */
  heroImageUrl: string | null;
  /** Total number of content items across all types. */
  totalCount: number;
}

function makeKey(city: string, country: string | null | undefined): string {
  const normalise = (s: string) => s.normalize('NFC').toLowerCase();
  return `${normalise(city)}|${normalise(country ?? '')}`;
}

function mostRecentDate(dates: (string | null | undefined)[]): string {
  const valid = dates.filter(Boolean) as string[];
  if (!valid.length) return new Date(0).toISOString();
  return valid.slice().sort().reverse()[0];
}

/**
 * Aggregate passport content into per-destination groups, sorted by most
 * recent activity descending.
 *
 * Only destinations that have at least one piece of content are returned.
 * City stamps are matched to a destination by comparing the stamp label
 * (case-insensitive) against the destination city name.
 */
export function groupByDestination(
  memories: PassportMemory[],
  stamps: PassportStamp[],
  postcards: PassportPostcard[],
  trips: TripRow[],
): DestinationGroup[] {
  const map = new Map<string, DestinationGroup>();

  function getOrCreate(city: string, country: string | null | undefined): DestinationGroup {
    const key = makeKey(city, country ?? null);
    if (!map.has(key)) {
      map.set(key, {
        key,
        city,
        country: country ?? null,
        memories: [],
        stamps: [],
        postcards: [],
        trips: [],
        mostRecentAt: new Date(0).toISOString(),
        heroImageUrl: null,
        totalCount: 0,
      });
    }
    return map.get(key)!;
  }

  // --- Memories ---
  for (const m of memories) {
    if (!m.city) continue;
    getOrCreate(m.city, m.country).memories.push(m);
  }

  // --- Postcards ---
  for (const p of postcards) {
    if (!p.locationCity) continue;
    getOrCreate(p.locationCity, p.locationCountry).postcards.push(p);
  }

  // --- Trips ---
  for (const t of trips) {
    if (!t.destinationCity) continue;
    getOrCreate(t.destinationCity, t.destinationCountry).trips.push(t);
  }

  // --- Stamps (city-kind only, matched by label) ---
  const cityStamps = stamps.filter((s) => s.kind === 'city' && !s.locked);
  const normCity = (v: string) => v.normalize('NFC').toLowerCase();
  for (const s of cityStamps) {
    // Prefer matching the stamp's source city (v2 pipeline), falling back to
    // the display label for legacy stamps that only carry a label.
    // Labels can diverge from the city name (definition names, title overrides),
    // so `city` is the authoritative match key when present.
    const candidates = [s.city, s.country && s.label === countryName(s.country) ? s.country : s.label].filter(Boolean) as string[]; // a country's label is in the reader's language
    outer: for (const candidate of candidates) {
      for (const group of map.values()) {
        if (normCity(group.city) === normCity(candidate)) {
          group.stamps.push(s);
          break outer;
        }
      }
    }
  }

  // --- Post-process: compute hero image, mostRecentAt, totalCount ---
  for (const g of map.values()) {
    // Hero image: a photo postcard, then trip cover, then a video postcard's poster (never the video file; an old video may have none)
    const stills = g.postcards.map(postcardStill).filter((still) => still.uri);
    const heroTrip = g.trips.find((t) => t.coverUrl);
    g.heroImageUrl = stills.find((still) => !still.isVideo)?.uri ?? heroTrip?.coverUrl ?? stills[0]?.uri ?? null;

    // Most recent activity date
    g.mostRecentAt = mostRecentDate([
      ...g.memories.map((m) => m.earnedAt),
      ...g.stamps.map((s) => s.earnedAt),
      ...g.postcards.map((p) => p.createdAt),
      ...g.trips.map((t) => t.startDate),
    ]);

    g.totalCount = g.memories.length + g.stamps.length + g.postcards.length + g.trips.length;
  }

  // Sort by most recent activity, newest first
  return Array.from(map.values()).sort(
    (a, b) => b.mostRecentAt.localeCompare(a.mostRecentAt),
  );
}

/**
 * Encode a destination key for use in a URL path segment.
 * Inverse: decodeDestinationKey.
 */
export function encodeDestinationKey(key: string): string {
  return encodeURIComponent(key);
}

export function decodeDestinationKey(encoded: string): string {
  return decodeURIComponent(encoded);
}
