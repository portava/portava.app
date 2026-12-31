/**
 * useCommunityDiscovery — fetches traveler-submitted hidden gems and picks
 * from /api/discovery/community for a given city.
 *
 * Returns items in the shapes expected by HiddenGemsSection (DiscoveryItem)
 * and TravelerPicksSection (TravelerPick) from DiscoveryWall. The submitted_by
 * profile id is a real Supabase UUID so HighlightRing activates correctly.
 */
import { useEffect, useState, useRef, useCallback } from 'react';
import type { DiscoveryItem, TravelerPick } from '../data/discovery.ts';
import { getCommunityPlaces } from '../services/discovery.ts'; import { useReadOnReturn } from './useRefreshOnReturn.ts';
import type { CommunityPlaceItem, DiscoveryPlace } from '../services/discovery.ts';
import { communityBylineText } from '../features/discovery/communityByline.ts';
import { fromPlace } from '../services/hiddenChoices.ts'; const hideableOf = (item: CommunityPlaceItem) => fromPlace({ category: item.category, tags: item.tag ? [item.tag] : [] }); import { currentDiscoveryScope, isCurrentDiscoveryScope, onDiscoveryScopeChange, type DiscoveryScope } from '../services/discoveryViewerScope.ts';
function timeAgo(isoString: string): string {
  const diff = Date.now() - new Date(isoString).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${Math.max(1, mins)}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return `${Math.floor(days / 7)}w ago`;
}

/**
 * The served submitter, mapped to the byline shape the wall cards take.
 * census-discovery C19 / §6 D2 — this is `useCommunityDiscovery.ts:37` and
 * `:59`, the two lines D2 names.
 *
 * `name` is now DERIVED, not copied: it is resolved from the canonical
 * (`displayName`, `handle`) pair, so the legacy wire field — which bakes
 * `@username` in when the server withheld the name — is never read and can be
 * retired server-side without blanking a byline. `displayName` is carried
 * through unchanged so the card can re-resolve the same decision rather than
 * trust a string it was handed.
 *
 * Returned as a standalone value rather than an inline literal because the
 * legacy fixture type (`src/__fixtures__/discovery.ts`, another lane's file)
 * has no `displayName` member yet; a fresh literal would trip the
 * excess-property check while the wire genuinely carries the field.
 */
function toByline(
  by: CommunityPlaceItem['submittedBy'],
): { id: string; name: string; displayName: string | null; avatarUrl: string; handle: string | null } | null {
  if (!by) return null;
  return {
    id:          by.id,
    name:        communityBylineText(by),
    displayName: by.displayName ?? null,
    avatarUrl:   by.avatarUrl ?? '', // none: the initials are drawn, never a picture of somebody else
    handle:      by.handle ?? null,
  };
}

function toDiscoveryItem(item: CommunityPlaceItem): DiscoveryItem {
  return {
    id:           item.id,
    ...(item.recommendationId ? {recommendationId:item.recommendationId} : {}),
    name:         item.name,
    category:     (item.category ?? 'hidden_gem') as DiscoveryItem['category'],
    neighborhood: item.neighborhood ?? '',
    city:         item.city,
    blurb:        item.blurb ?? '',
    imageUrl:     item.imageUrl ?? undefined,
    submittedBy:  toByline(item.submittedBy) ?? undefined,
    savedCount:   item.savedCount,
    rating:       item.rating ?? null,
    source:       (item.source ?? 'traveler') as DiscoveryItem['source'],
    status:       (item.status ?? 'provisional') as DiscoveryItem['status'],
    verified:     item.verified,
    worthItCount: item.worthItCount ?? null,
    avgRating:    item.avgRating ?? null,
    reviewCount:  item.reviewCount ?? null,
    hideable:     hideableOf(item), lat: item.lat ?? null, // the live open-now identity anchor (lead ruling D-67)
    lng:          item.lng ?? null,
  };
}

function toTravelerPick(item: CommunityPlaceItem): TravelerPick {
  return {
    id:     item.id,
    ...(item.recommendationId ? {recommendationId:item.recommendationId} : {}),
    user:   toByline(item.submittedBy)
      ?? { name: 'Traveler', avatarUrl: '' },
    place:  item.name,
    note:   item.note ?? '',
    city:   item.city,
    rating: item.rating ?? undefined,
    tag:    item.tag ?? item.category ?? 'Place',
    timeAgo: timeAgo(item.createdAt),
    source:  (item.source ?? 'traveler') as TravelerPick['source'],
    status:  (item.status ?? 'provisional') as TravelerPick['status'],
    verified: item.verified,
    hideable: hideableOf(item), lat: item.lat ?? null, // the live open-now identity anchor (lead ruling D-67)
    lng:      item.lng ?? null,
  };
}

/** All community items converted to DiscoveryPlace[] for use with DiscoveryMapView.
 *
 * IDs are prefixed with "comm/" so DiscoveryMapView can render them as gold star
 * pins (the same treatment as merged-API DB places prefixed "db/").
 * ForYouTab strips the prefix before passing a selected place to PlaceDetailSheet
 * so that save/bookmark calls use the correct bare UUID.
 */
function toDiscoveryPlace(item: CommunityPlaceItem): DiscoveryPlace {
  return {
    id:           `comm/${item.id}`,
    ...(item.recommendationId ? {recommendationId:item.recommendationId,recommendationItemId:item.id} : {}),
    name:         item.name,
    category:     item.placeType === 'traveler_pick' ? 'for_you' : (item.category ?? 'for_you'),
    type:         item.tag ?? null,
    description:  item.blurb ?? null,
    distanceKm:   null,
    lat:          item.lat ?? null,
    lng:          item.lng ?? null,
    tags:         item.tag ? [item.tag] : [],
    address:      item.neighborhood ?? item.city ?? null,
    website:      null,
    phone:        null,
    openingHours: null,
    rating:       item.rating ?? null,
    isOpenNow:    null,
  };
}

interface CommunityDiscoveryState {
  gems: DiscoveryItem[];
  picks: TravelerPick[];
  /** All community items as DiscoveryPlace[] for DiscoveryMapView. */
  places: DiscoveryPlace[];
  loading: boolean;
  /**
   * The server REFUSED the community read and served nothing.
   *
   * Owner ruling, 2026-09-14: "A distinguishable response body alone is
   * insufficient if consumers still treat it as successful empty data." A
   * refusal reaches this hook as `ok: true` with `items: []` — identical, to
   * every line below, to a city with no hidden gems in it. This flag is the
   * only thing that keeps the two apart, and the cache decision below is the
   * first consumer of it.
   */
  refused: boolean; /** census-discovery §80 (DV-83): a PARTIAL answer — the rows are real, the list may be short. Cached WITH the rows. */ incomplete: boolean;
}

const EMPTY: CommunityDiscoveryState = { gems: [], picks: [], places: [], loading: false, refused: false, incomplete: false };

// ── Module-level stale-while-revalidate cache ─────────────────────────────────
// Persists across navigation so returning to the Explore tab shows content instantly from the
// previous fetch while a background refresh runs. PER VIEWER — see VIEWER SCOPE at the foot of this file.
const COMM_CACHE_TTL = 5 * 60 * 1_000; // 5 minutes
interface CommCacheEntry { state: CommunityDiscoveryState; at: number; scope: DiscoveryScope }
const _communityCache = new Map<string, CommCacheEntry>();

function commCacheKey(city: string, sortBy?: string | null) {
  return `${city.toLowerCase().trim()}:${sortBy ?? ''}`;
}

export function useCommunityDiscovery(city: string | null, sortBy?: string | null, refreshKey = 0): CommunityDiscoveryState {
  const cKey = city ? commCacheKey(city, sortBy) : null;
  const cachedEntry = cKey ? liveCommEntry(cKey) : null;

  // Initialise directly from the module cache so the very first render can show
  // previously-seen content without waiting for any network call.
  const [state, setState] = useState<CommunityDiscoveryState>(() => {
    if (cachedEntry) return { ...cachedEntry.state, loading: false };
    if (city) return { gems: [], picks: [], places: [], loading: true, refused: false, incomplete: false };
    return EMPTY;
  });
  const abortRef = useRef<AbortController | null>(null);
  const refreshRef = useRef(refreshKey);

  const load = useCallback(async (c: string, quiet = false) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    if (!quiet) setState((prev) => ({ ...prev, loading: true }));

    try {
      const result = await getCommunityPlaces(c, 'all', 20, sortBy);
      if (ctrl.signal.aborted) return;

      if (!result.ok) {
        setState({ ...EMPTY, refused: true });
        return;
      }

      const scope = result.scope ?? currentDiscoveryScope();
      if (!isCurrentDiscoveryScope(scope)) {
        setState(EMPTY);
        return;
      }

      const gems: DiscoveryItem[] = [];
      const picks: TravelerPick[] = [];
      const places: DiscoveryPlace[] = [];

      for (const item of result.data.items) {
        places.push(toDiscoveryPlace(item));
        if (item.placeType === 'traveler_pick') {
          picks.push(toTravelerPick(item));
        } else {
          gems.push(toDiscoveryItem(item));
        }
      }

      // `coverage: "nothing"` means the server did not read the table. The empty
      // arrays above are padding, not a result.
      const refused = result.data.refusal?.coverage === 'nothing';
      const fresh: CommunityDiscoveryState = { gems, picks, places, loading: false, refused, incomplete: result.data.refusal?.coverage === 'partial' };
      setState(fresh);
      // Update the module cache for the next mount — BUT NEVER WITH A REFUSAL.
      //
      // Owner ruling, 2026-09-14: "Do not cache rate limits or outages as 'this
      // location does not exist.'" This cache is that sentence's shape on the
      // client: it is module-level, it survives navigation, the mount effect
      // below serves from it without a network call for five minutes, and a
      // refused read used to enter it as an ordinary empty result. One failed
      // request therefore emptied the city's hidden gems for five minutes from
      // the device's own memory — and because nothing re-fetched, nothing could
      // notice the server had recovered.
      //
      // A `partial` refusal is cacheable only if the response allows reuse.
      //
      // Nor with an answer whose scope moved while it was in flight: the
      // service already discarded one fetched for another viewer or before a
      // block or dismissal. Tagged with the
      // scope it was FETCHED in, which is the only scope that may read it.
      if (cKey && (refused || result.cacheable === false)) _communityCache.delete(cKey);
      if (cKey && !refused && result.cacheable !== false && isCurrentDiscoveryScope(scope)) {
        _communityCache.set(cKey, { state: fresh, at: Date.now(), scope });
      }
    } catch {
      if (!ctrl.signal.aborted) {
        setState({ ...EMPTY, refused: true });
      }
    }
  }, [sortBy, cKey]);

  useEffect(() => {
    const refreshing = refreshRef.current !== refreshKey;
    refreshRef.current = refreshKey;
    if (!city) {
      setState(EMPTY);
      return;
    }
    if (refreshing && cKey) _communityCache.delete(cKey);
    // Skip the network call if the cache is still fresh
    const hit = cKey ? liveCommEntry(cKey) : null;
    if (hit && Date.now() - hit.at < COMM_CACHE_TTL) {
      setState({ ...hit.state, loading: false });
    } else {
      setState({ ...EMPTY, loading: true });
      void load(city);
    }
    return () => { abortRef.current?.abort(); };
  }, [city, load, cKey, refreshKey]);

  // Coming back asks again. What is shown stays until the answer is here, and
  // goes when there is none: it may be from somebody who was blocked meanwhile.
  useReadOnReturn(() => {
    if (!city) return;
    if (cKey) _communityCache.delete(cKey);
    void load(city, true);
  }, true, false); // it names the city, never a position

  // An account switch, sign-out or invalidation while this hook is MOUNTED:
  // the bylines and blocks on screen predate that scope, so they
  // are dropped and re-fetched rather than left up until
  // the next remount. A viewer being learned for the first time (undefined →
  // somebody) is not a switch: nothing on screen belonged to anybody else.
  useEffect(() => {
    let scope = currentDiscoveryScope();
    return onDiscoveryScopeChange(() => {
      const next = currentDiscoveryScope();
      const learnedViewer = scope.viewer === undefined && next.viewer !== undefined;
      scope = next;
      if (learnedViewer || !city) return;
      setState({ gems: [], picks: [], places: [], loading: true, refused: false, incomplete: false });
      void load(city);
    });
  }, [city, load]); useEffect(() => { const drop = (ids: ReadonlySet<string>) => setState((prev) => withoutCards(prev, ids)); _mounted.add(drop); return () => { _mounted.delete(drop); }; }, []);

  return state;
}

// ── VIEWER SCOPE ───────────────────────────────────────────────────────────────
//
// The community read is sent with the viewer's token, and what it returns is
// the viewer's: bylines are withheld or shown per viewer, and submitters the
// viewer blocked (or who blocked them) or muted are removed. So every entry in
// the module cache above carries the viewer + epoch it was written in and is
// readable only in that scope, and every scope change — an account switch, a
// sign-out, a block, a mute, a dismissal — clears it
// (services/discoveryViewerScope.ts).
onDiscoveryScopeChange(() => _communityCache.clear());

/** Test seam: how many community states the module holds — a previous viewer's must not sit in memory. */
export function _communityCacheSizeForTests(): number {
  return _communityCache.size;
}

/** A cached community state, only if it was written in the CURRENT scope; anything else is dropped. */
function liveCommEntry(key: string): CommCacheEntry | null {
  const entry = _communityCache.get(key);
  if (!entry) return null;
  if (isCurrentDiscoveryScope(entry.scope)) return entry;
  _communityCache.delete(key);
  return null;
}

const _mounted = new Set<(ids: ReadonlySet<string>) => void>();

/** Places that were withdrawn while they were on the screen (useGivenPlaceRecheck): gone from every list that shows them and from memory. */
export function withdrawCommunityCards(ids: ReadonlySet<string>): void {
  for (const entry of _communityCache.values()) entry.state = withoutCards(entry.state, ids);
  for (const drop of [..._mounted]) drop(ids);
}

function withoutCards(state: CommunityDiscoveryState, ids: ReadonlySet<string>): CommunityDiscoveryState {
  if (![...state.gems, ...state.picks].some((one) => ids.has(one.id))) return state;
  return {
    ...state, gems: state.gems.filter((one) => !ids.has(one.id)), picks: state.picks.filter((one) => !ids.has(one.id)),
    places: state.places.filter((one) => !ids.has(one.id.replace(/^comm\//, ''))),
  };
}
