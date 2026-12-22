/**
 * Search-result → Expo Router path mapping.
 *
 * Kept free of React / icon imports so it runs under node:test; searchNav.tsx
 * re-exports it next to TypeIcon, and every surface imports it from there.
 */
import type { UnifiedSearchResult } from '../../services/discovery.ts';
import { savedPlacePath } from '../../lib/savedPlaceDestination.ts';

type RoutableResult = Pick<UnifiedSearchResult, 'type' | 'id' | 'title'>
  & Partial<Pick<UnifiedSearchResult, 'destinationRoute' | 'subtitle' | 'metadata'>>;

/**
 * The word a language / interest / vibe row stands for, or null for any other
 * row.
 *
 * The server's static lists route these rows to /language/:x, /interest/:x and
 * /vibe/:x, and the app has none of those screens, so tapping one opened
 * "This screen doesn't exist". There is no entity behind them; the useful
 * thing to do with "Spanish" or "Hiking" is to search for it.
 */
export function taxonomySearchTerm(result: RoutableResult): string | null {
  const match = result.destinationRoute?.match(/^\/(?:language|interest|vibe)\/([^/?#]+)/);
  if (!match) return null;
  const title = result.title?.trim();
  if (title) return title;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/**
 * Normalises backend destinationRoute values to actual Expo Router paths.
 *
 * - Travelers: /passport/:handle is valid — app/passport/[username].tsx exists.
 * - Buddies: open the public profile, which loads the Buddy listing by user ID.
 * - Places + hidden gems: /place/:id and /hidden-gem/:id → /gems/:id.
 * - Cities + countries: /city/:slug and /country/:slug → /destination/:slug.
 * - Stamps: a catalogue slug → /stamps; an earned stamp's UUID → /stamp/:id.
 * - Plans: /trip/:tripId/plan → /plan/:tripId (app/plan/[id].tsx, which opens the
 *   trip with its plan focused). There is no app/trip/[id]/plan screen.
 * - Languages, interests, vibes: /search?q=<word> (see taxonomySearchTerm).
 * - Public Circle results open the owner's profile. The /circle screen is personal.
 * - All other routes (/event/:id, /trip/:id, /hashtag/:slug, /post/:id, …)
 *   pass through verbatim.
 */
export function resolveRoute(result: RoutableResult): string | null {
  const { destinationRoute, type } = result;
  if (!destinationRoute) return null;

  // searchTravelers returns a user ID. The booking screen needs a separate
  // rent_buddy_profiles.id, resolved by the public profile for eligible users.
  if (type === 'buddies') {
    const profile = destinationRoute.match(/^\/passport\/([^/?#]+)$/);
    if (profile) return `/u/${profile[1]}`;
  }

  // Both search surfaces receive saved rows. Check the wire identity before
  // opening a library preview, including older raw provider IDs with slashes.
  if (type === 'saved' || type === 'wishlist') {
    const { id, metadata } = result;
    if (!id || typeof id !== 'string') return null;
    if (destinationRoute.startsWith('/gems/')) {
      return destinationRoute === savedPlacePath(id, 'hidden_gem') ? destinationRoute : null;
    }
    if (destinationRoute.startsWith('/place/')) {
      const snapshot = metadata?.fromSnapshot === true || destinationRoute.includes('?savedPlaceId=');
      const path = savedPlacePath(id, 'place', snapshot ? { placeId: id } : undefined);
      return path && (destinationRoute === '/place/' + id || destinationRoute === path) ? path : null;
    }
  }

  // Places and hidden gems both land on /gems/:id, UNLESS the result carries a
  // livingPageId in its metadata — then it routes to the canonical Living
  // Destination Page at /place/:livingPageId instead.
  const hiddenGemMatch = destinationRoute.match(/^\/hidden-gem\/(.+)$/);
  if (hiddenGemMatch) return gemDetailRoute(hiddenGemMatch[1]);

  const placeMatch = destinationRoute.match(/^\/place\/(.+)$/);
  if (placeMatch) {
    // livingPageId is set when the discovery_place has been linked to a
    // canonical places row.  Route to the Living Destination Page in that
    // case; fall back to the existing /gems sheet for unlinked places.
    const livingPageId = result.metadata?.livingPageId as string | undefined;
    if (livingPageId) return `/place/${livingPageId}`;
    return `/gems/${placeMatch[1]}`;
  }

  // Cities and countries share /destination/:slug
  // For city results the subtitle carries the country name (or "Region, Country"
  // for typeahead suggestions). Extract the last comma-segment so both formats
  // ("Philippines" and "California, United States") resolve to a clean country
  // name that toFsqCityKey can look up.
  const cityMatch = destinationRoute.match(/^\/city\/(.+)$/);
  if (cityMatch) {
    const rawSub = result.subtitle?.trim() ?? '';
    const country = rawSub.includes(',')
      ? rawSub.split(',').pop()!.trim()
      : rawSub;
    const countrySuffix = country ? `?country=${encodeURIComponent(country)}` : '';
    return `/destination/${cityMatch[1]}${countrySuffix}`;
  }

  const countryMatch = destinationRoute.match(/^\/country\/(.+)$/);
  if (countryMatch) {
    // A country keeps its KIND and its authoritative ISO code (the server's
    // registry code, result.metadata.countryCode) in the URL, so the guide never
    // has to guess "country or city?" from a slug — a synthetic city and the
    // registry country of the same name no longer produce the same URL. The
    // display name is result.title, or the humanised slug as a fallback.
    const country = result.title?.trim()
      || countryMatch[1].replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    const code = normaliseCountryCode(result.metadata?.countryCode);
    const query = [
      'kind=country',
      code ? `cc=${code}` : '',
      country ? `country=${encodeURIComponent(country)}` : '',
    ].filter(Boolean).join('&');
    return `/destination/${countryMatch[1]}?${query}`;
  }

  // Stamps: search returns catalogue definitions by slug, and /stamp/:id reads only earned stamps by UUID.
  const stampsMatch = destinationRoute.match(/^\/stamps\/(.+)$/);
  if (stampsMatch) return UUID.test(stampsMatch[1]) ? `/stamp/${stampsMatch[1]}` : '/stamps';

  // Plans: the server sends /trip/:tripId/plan, a path no screen serves (the
  // trip screen is app/trip/[id].tsx with no nested plan route), so a plan
  // result opened "This screen doesn't exist". app/plan/[id].tsx takes the
  // trip id and opens the trip with its plan focused.
  const planMatch = destinationRoute.match(/^\/trip\/([^/?#]+)\/plan\/?$/);
  if (planMatch) return `/plan/${planMatch[1]}`;

  // Languages / interests / vibes: no screen exists — search for the word.
  const term = taxonomySearchTerm(result);
  if (term) return `/search?q=${encodeURIComponent(term)}`;

  // Older results named the circle ID in the URL. Only owner metadata
  // identifies a profile. Never mistake the circle ID for a user ID.
  if (type === 'circles' && /^\/circle(?:\/|$)/.test(destinationRoute)) {
    const owner = result.metadata?.ownerId;
    return typeof owner === 'string' && /^[a-zA-Z0-9_-]+$/.test(owner)
      ? `/u/${encodeURIComponent(owner)}` : null;
  }

  // All others: /passport/:handle, /event/:id, /trip/:id, /hashtag/:slug, /post/:id, …
  return destinationRoute;
}

/** Shared with the creation picker. Only the app route uses the plural name. */
export function gemDetailRoute(id: string): string {
  return `/gems/${id}`;
}

/** Exactly two ASCII letters → uppercase; anything else (arrays, labels, junk) → null. */
export function normaliseCountryCode(v: unknown): string | null {
  return typeof v === 'string' && /^[A-Za-z]{2}$/.test(v.trim()) ? v.trim().toUpperCase() : null;
}

export type DestinationTarget =
  | { kind: 'city'; slug: string; name: string; country: string | null }
  | { kind: 'country'; slug: string; name: string; countryCode: string | null };

const one = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

function humanise(slug: string): string {
  return slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * The destination screen's route params → what to show. Only the exact value
 * `kind=country` makes a country page; legacy links (no kind), unknown kinds,
 * repeated/array params and malformed values stay a CITY page exactly as before
 * — a matching label never promotes a city to a country. A country page with no
 * valid code is returned as such (countryCode: null) so the screen can refuse to
 * scope instead of widening to a city or the world.
 */
export function parseDestinationParams(p: { slug?: unknown; country?: unknown; kind?: unknown; cc?: unknown }): DestinationTarget {
  const slug = one(p.slug) ?? '';
  if (one(p.kind) === 'country' && !Array.isArray(p.kind)) {
    const name = (one(p.country) ?? (slug ? humanise(slug) : 'Country')).slice(0, 80);
    return { kind: 'country', slug, name, countryCode: normaliseCountryCode(p.cc) };
  }
  return {
    kind: 'city',
    slug,
    name: slug ? humanise(slug) : 'Destination',
    country: one(p.country),
  };
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
