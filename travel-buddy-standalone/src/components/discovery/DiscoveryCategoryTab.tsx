import { FollowedFlatList, FollowedPage, type OnListScroll } from './FollowedList.tsx';
import {VisibleRecommendation} from './VisibleRecommendation.tsx'; import { CardsInViewContext, useCardsInView } from '../../hooks/useCardRecheck.ts'; import { isWithdrawn, useGivenPlaceRecheck } from '../../hooks/useGivenPlaceRecheck.ts';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, RefreshControl, Switch, Animated,
} from 'react-native'; import { WebSwitchStyle, webSwitch } from '../ui/webSwitch.tsx';
import { CloudOff, EyeOff, Flame, Lock, MapPin, SearchX, Star, type LucideIcon } from 'lucide-react-native';
import { DestinationMosaic } from './DestinationMosaic.tsx';
import { DiscoveryNotice } from './DiscoveryNotice.tsx';
import { brand, corner, voice } from '../../theme/brand.ts';
import { currentDiscoveryScope, onDiscoveryScopeChange } from '../../services/discoveryViewerScope.ts';
import type { DiscoveryCategory, DiscoveryContextMode, DiscoveryFilters, DiscoveryPlace } from '../../services/discovery.ts';
import { getDiscoveryPlaces, getCachedDiscoveryPlaces } from '../../services/discovery.ts'; import { listPartialNotice, listPartialEmptyTitle, LIST_PARTIAL_EMPTY_BODY } from '../../services/discoveryCoverageNotice.ts'; import { liveClaimsUnchecked, LIVE_UNCHECKED_NOTICE } from './liveUnchecked.ts';  // census-discovery §91 (A07)
import { space } from '../../theme/tokens.ts';
import PlaceCard from './PlaceCard.tsx'; import { fromPlace, isHiddenCard, useHiddenChoices } from '../../services/hiddenChoices.ts';
import { PlaceSkeletonList } from './PlaceSkeleton.tsx';
import { DiscoveryMapView } from './DiscoveryMapView'; import { useContentTiming } from '../../lib/perf/deviceTiming.ts';

// ── Nearest chip press handler ────────────────────────────────────────────────
//
// Pure logic lives in filterStripNearest.ts (zero RN imports) so it can be
// covered by node:test without pulling in the full React Native module graph.
import { handleNearestChipPress } from './filterStripNearest.ts';
import { handleSortChipPress } from './filterStripSort.ts';
export { handleNearestChipPress };
import {
  resolveNearestFetchCoords,
  shouldBootstrapNearestLoad,
  shouldRefreshNearestOnMovement,
} from './discoveryCategoryTabNearest.ts';
import { usePopularCities } from '../../hooks/usePopularCities.ts';
import { POPULAR } from '../selectors/GlobalPlacePicker.tsx'; import { errorCopy } from '../../lib/errorCopy.ts';
import type { Place } from '../../lib/location/placeTypes.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

// ── Sort labels ───────────────────────────────────────────────────────────────

export const SORT_LABELS: Record<string, string> = {
  rating: 'Top rated',
  nearest: 'Nearest',
  popular: 'Most popular',
};

const SORT_ICONS: Record<string, LucideIcon> = { rating: Star, nearest: MapPin, popular: Flame };

// ── Radius chips ──────────────────────────────────────────────────────────────

const RADIUS_OPTIONS: { label: string; km: number }[] = [
  { label: '5 km',  km: 5  },
  { label: '10 km', km: 10 },
  { label: '25 km', km: 25 },
  { label: '50 km', km: 50 },
];

const MIN_RATING_OPTIONS: { label: string; value: number | null }[] = [
  { label: 'Any',  value: null },
  { label: '3+',   value: 3   },
  { label: '4+',   value: 4   },
  { label: '4.5+', value: 4.5 },
];

interface FilterStripProps {
  filters: DiscoveryFilters;
  onChange: (f: DiscoveryFilters) => void;
  /**
   * True when real user GPS coordinates are available.
   * When false, tapping Nearest calls onNearestUnavailable instead of applying
   * the sort, and the chip is visually marked as requiring location.
   */
  hasUserLocation?: boolean;
  /**
   * Called when the user taps Nearest but no user location is available.
   * Callers should either trigger a permission request (if not denied) or
   * explain why (if permanently denied).
   */
  onNearestUnavailable?: () => void;
  /**
   * True when the OS location permission is permanently denied.
   * When set, an inline hint is shown below the Sort row explaining that the
   * user must re-enable location in device Settings.
   */
  locationPermissionDenied?: boolean;
  /**
   * True while GPS is resolving after the user tapped Nearest without coords.
   * Renders the chip in a "Locating…" pending state so users know the app is
   * working, instead of showing the chip as locked/greyed.
   */
  nearestLocating?: boolean;
}

export function FilterStrip({
  filters,
  onChange,
  hasUserLocation = true,
  onNearestUnavailable,
  locationPermissionDenied = false,
  nearestLocating = false,
}: FilterStripProps) {
  let nearestLabel = SORT_LABELS.nearest!;
  if (!hasUserLocation) {
    if (nearestLocating) nearestLabel = 'Nearest, locating';
    else if (locationPermissionDenied) nearestLabel = 'Nearest, location permission denied';
    else nearestLabel = 'Nearest, location required';
  }

  return (
    <View style={fs.wrap}>
      <View style={fs.group}>
        <Text style={fs.title}>Distance</Text>
        <View style={fs.row}>
          {RADIUS_OPTIONS.map((opt) => {
            const active = filters.radiusKm === opt.km;
            return (
              <Pressable
                key={opt.km}
                accessibilityRole="button"
                accessibilityLabel={`Within ${opt.km} kilometers`}
                accessibilityState={{ selected: active }} {...webState({ selected: active })}
                style={[fs.chip, active && fs.chipActive]}
                onPress={() => onChange({ ...filters, radiusKm: opt.km })}
              >
                <Text style={[fs.chipText, active && fs.chipTextActive]}>{opt.label}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={fs.toggleRow}>
        <Text style={fs.toggleLabel}>Open now <Text style={fs.note}>(est.)</Text></Text>
        <WebSwitchStyle /><Switch {...webSwitch}
          accessibilityLabel="Open now (estimated)"
          value={filters.openNow}
          onValueChange={(v) => onChange({ ...filters, openNow: v })}
          trackColor={{ false: '#C9CACF', true: brand.orange }}
          thumbColor={brand.paper}
          ios_backgroundColor="#C9CACF"
        />
      </View>

      <View style={fs.group}>
        <Text style={fs.title}>Rating <Text style={fs.note}>(limited data)</Text></Text>
        <View style={fs.row}>
          {MIN_RATING_OPTIONS.map((opt) => {
            const active = filters.minRating === opt.value;
            return (
              <Pressable
                key={String(opt.value)}
                accessibilityRole="button"
                accessibilityLabel={opt.value === null ? 'Any rating' : `${opt.value} stars or higher`}
                accessibilityState={{ selected: active }} {...webState({ selected: active })}
                style={[fs.chip, active && fs.chipActive]}
                onPress={() => onChange({ ...filters, minRating: opt.value })}
              >
                <Text style={[fs.chipText, active && fs.chipTextActive]}>{opt.label}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={fs.group}>
        <Text style={fs.title}>Sort by</Text>
        <View style={fs.row}>
          {Object.entries(SORT_LABELS).map(([key, label]) => {
            const isActive = filters.sortBy === key;
            const isNearest = key === 'nearest';
            const nearestPending = isNearest && nearestLocating && !hasUserLocation;
            const nearestLocked = isNearest && !hasUserLocation && !nearestLocating;
            const Icon = SORT_ICONS[key]!;
            return (
              <Pressable
                key={key}
                accessibilityRole="button"
                accessibilityLabel={isNearest ? nearestLabel : label}
                accessibilityState={{ selected: isActive, busy: nearestPending }} {...webState({ selected: isActive, busy: nearestPending })}
                style={[fs.chip, isActive && fs.chipActive, nearestPending && fs.chipPending]}
                onPress={() => {
                  if (isNearest) {
                    handleNearestChipPress(hasUserLocation, isActive, filters, onChange, onNearestUnavailable);
                    return;
                  }
                  handleSortChipPress(key, isActive, filters, onChange);
                }}
              >
                <Icon size={16} strokeWidth={2.2} color={isActive ? brand.accent : brand.ink} />
                <Text style={[fs.chipText, isActive && fs.chipTextActive]}>
                  {nearestPending ? 'Locating…' : label}
                </Text>
                {nearestLocked && <Lock size={14} strokeWidth={2.2} color={brand.secondary} />}
              </Pressable>
            );
          })}
        </View>
        {/* Inline hint shown when location permission is permanently denied */}
        {locationPermissionDenied && (
          <Text style={fs.locationDeniedHint}>
            Location is off. Turn it on in your phone’s Settings to sort by nearest.
          </Text>
        )}
      </View>
    </View>
  );
}

const fs = StyleSheet.create({
  wrap: { paddingHorizontal: 20, paddingTop: 22, gap: 22 },
  group: { gap: 10 },
  title: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  note: { fontSize: 14, fontWeight: '500', letterSpacing: -0.2, color: brand.secondary },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 44 },
  toggleLabel: { flexShrink: 1, fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44, borderRadius: 22, paddingHorizontal: 17, paddingVertical: 10, backgroundColor: brand.soft },
  chipActive: { backgroundColor: brand.ink },
  chipPending: { backgroundColor: brand.tint },
  chipText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  chipTextActive: { color: brand.paper },
  locationDeniedHint: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.secondary },
});

// ── Popular destinations fallback ─────────────────────────────────────────────

// A second, Paris-first POPULAR_CITIES list lived here with zero references
// anywhere in the tree. NoDestinationView below has always used POPULAR from
// GlobalPlacePicker, which is Bangkok-first. Removed as dead code, not as a
// fix: it rendered nothing, so it caused nothing.

/**
 * What stands in for the list stands where the list would: below the rows that float above it, above the tab bar. Without
 * that the "Featured" card and "Trails" lay on the cities to choose from. With little room left it scrolls.
 */
interface ListRoom {
  top: number;
  bottom: number;
  onListScroll?: OnListScroll;
  /** Rows of the page that scroll with the list. */ strips?: React.ReactNode;
}

/** `first`: in a city, what was asked for (or why it is not here) stands above the rows of the page. */
function InPlaceOfList({ top, bottom, testID, children, onListScroll, strips, first = false }: ListRoom & { testID?: string; children: React.ReactNode; first?: boolean }) {
  return (
    <FollowedPage onListScroll={onListScroll} testID={testID} showsVerticalScrollIndicator={false}
      contentContainerStyle={[styles.fill, { paddingTop: top + space.sm, paddingBottom: bottom + space.xl }]}>
      {first ? null : strips}
      <View style={styles.below}>{children}</View>
      {first && strips ? <View style={styles.below}>{strips}</View> : null}
    </FollowedPage>
  );
}

interface NoDestinationProps extends ListRoom {
  onPickPlace: (place: Place) => void;
  userLat?: number;
  userLng?: number;
}

export function NoDestinationView({ top, bottom, onListScroll, strips, onPickPlace, userLat, userLng }: NoDestinationProps) {
  // Real activity ranking ("Popular on Portava"), proximity-biased when the
  // user's coords are known; falls back to the seed list offline.
  const { places } = usePopularCities({ lat: userLat, lng: userLng, limit: 10 });
  const cities = places.length > 0 ? places : POPULAR.slice(0, 10);
  return (
    <InPlaceOfList top={top} bottom={bottom} onListScroll={onListScroll} strips={strips} testID="discovery-no-destination">
      <View style={styles.mosaic}><DestinationMosaic places={cities} onPick={onPickPlace} /></View>
    </InPlaceOfList>
  );
}

/** A list of one kind starts at once: the rows of the page (Featured, Trails, highlights) stand after this many of its cards. */
const ROWS_AFTER = 3;

/** A read the server refused: it did not look, so it cannot say that there is nothing. */
const REFUSED_COPY = "We couldn't load places just now. This is on our side, not your filters.";

// Sensible default when the `filters` prop is omitted — unfiltered state,
// mirroring the shape a controlled caller (discovery.tsx) would otherwise pass.
const DEFAULT_FILTERS: DiscoveryFilters = { radiusKm: 10, openNow: false, minRating: null };

// ── Main tab component ────────────────────────────────────────────────────────

interface DiscoveryCategoryTabProps {
  category: DiscoveryCategory;
  destination: string;
  onSelectPlace: (place: DiscoveryPlace) => void; /** The place whose detail sheet the screen shows. Its card asks for the saved state again when that closes. */ openPlaceId?: string | null;
  onAddToPlan: (place: DiscoveryPlace) => void;
  onAddToRoute?: (draft: import('../RouteBuilderSheet.tsx').RouteStopDraft) => void;
  onPickDestination?: (place: Place) => void;
  contextMode?: DiscoveryContextMode | null;
  /**
   * Sensing §8 intent mode the user chose (census-discovery §71), sent as
   * `?intentMode=` on GET /discovery. Null / absent ⇒ not sent. The screen
   * remounts this tab when it changes (its `key`), so it is fixed per instance.
   */
  intentMode?: import('../../../src/services/discovery.ts').DiscoveryIntentMode | null;
  viewMode?: 'list' | 'map';
  ageFilter?: import('../../../src/services/discovery.ts').DiscoveryAgeFilter | null;
  customMinAge?: number | null;
  customMaxAge?: number | null;
  lat?: number | null;
  lng?: number | null;
  userLat?: number | null;
  userLng?: number | null;
  fallbackZoom?: number;
  /**
   * Controlled filters — passed from the parent (discovery.tsx owns the state).
   * Optional for backward compat with callers written before this prop existed;
   * an omitted prop falls back to DEFAULT_FILTERS (unfiltered state) below.
   */
  filters?: DiscoveryFilters;
  /** Kept for back-compat; no longer called by this component. */
  onFiltersChange?: (filters: DiscoveryFilters) => void;
  /** Called when the user pulls to refresh, after the re-fetch is initiated. */
  onRefresh?: () => void; /** Told the category when its first page was refused: what was known of it is gone for For You too. Must not change. */ onShort?: (category: DiscoveryCategory) => void;
  /** Padding applied to the list top so first items clear the floating chrome overlay. 0 for map mode. */
  listTopInset?: number; /** Told how far the list has moved, so that what Discover floats over it leaves with it. */ onListScroll?: OnListScroll;
  /** Rows of the page that stand at the top of the list and scroll with it. */ strips?: React.ReactNode;
  bottomInset?: number;
  /** Bottom chrome clearance for map controls, including the Layover entry. */
  mapBottomInset?: number;
}

export function DiscoveryCategoryTab({
  category,
  destination,
  onSelectPlace, openPlaceId,
  onAddToPlan,
  onAddToRoute,
  onPickDestination,
  contextMode,
  intentMode,
  viewMode = 'list',
  ageFilter,
  customMinAge,
  customMaxAge,
  lat,
  lng,
  userLat,
  userLng,
  fallbackZoom,
  filters = DEFAULT_FILTERS,
  listTopInset = 0, onListScroll, strips,
  bottomInset,
  mapBottomInset,
  onRefresh, onShort,
}: DiscoveryCategoryTabProps) {
  const nearest = resolveNearestFetchCoords(filters.sortBy, userLat, userLng);
  const pageOptions = { ...filters, contextMode, ageFilter, customMinAge, customMaxAge, lat, lng,
    userLat: nearest.nearestUserLat, userLng: nearest.nearestUserLng };
  // SWR: seed from in-memory client cache so second opens paint instantly.
  const [places, setPlaces]         = useState<DiscoveryPlace[]>(() => {
    if (!destination) return [];
    return getCachedDiscoveryPlaces(destination, category, filters.radiusKm, 1, intentMode, pageOptions)?.places ?? [];
  });
  const [loading, setLoading]       = useState<boolean>(() => {
    if (!destination) return false;
    return getCachedDiscoveryPlaces(destination, category, filters.radiusKm, 1, intentMode, pageOptions) === null;
  });
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError]           = useState<string | null>(null);
  const [page, setPage]             = useState(1);
  const [total, setTotal]           = useState(0);  const [moreRefused, setMoreRefused] = useState(false); const [partial, setPartial] = useState(false);  // DV-83: page ≥ 2 was REFUSED — see load(); §80: a page came back PARTIAL
  const [locationNudge, setLocationNudge] = useState(false); const [liveUnchecked, setLiveUnchecked] = useState(false);  // census-discovery §91 (A07): the served page's "now" claims were withheld (meta.liveSafety)
  const loadingMore                 = useRef(false); const [remembered, setRemembered] = useState(false); const endMet = useRef(false); // the list on the screen is from before: where it ends is not known until page 1 was read
  const loadIdRef = useRef(0); const pageRequest = useRef<AbortController | null>(null);  // the one read this list waits for
  const walk = useRef<string | null | undefined>(undefined);
  const [scopeRevision, setScopeRevision] = useState(0);
  useEffect(() => {
    let previous = currentDiscoveryScope();
    return onDiscoveryScopeChange(() => {
      const wasUnknown = previous.viewer === undefined;
      previous = currentDiscoveryScope();
      // The first token resolves an as-yet unknown viewer for the first load.
      if (wasUnknown && previous.viewer !== undefined && !walk.current) return;
      loadIdRef.current++;
      walk.current = undefined;
      setPlaces([]);
      setPage(1);
      setTotal(0);
      setPartial(false);
      setLiveUnchecked(false);
      setScopeRevision(previous.epoch);
    });
  }, []);
  const nudgeOpacity                = useRef(new Animated.Value(0)).current;
  const nudgeTimer                  = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Stores the coords that were active when the last fetch fired. */
  const lastFetchedCoords           = useRef<{ lat: number; lng: number } | null>(null);
  /**
   * Set to true synchronously at the start of load() when it will call the
   * API with real user coords (sortBy=nearest + coords available).
   * Cleared after the fetch settles.  Prevents the location-change bootstrap
   * from firing a duplicate request on the same mount cycle — e.g. when the
   * user switches category tabs and the component re-mounts while Nearest is
   * active and GPS coords are already available.
   */
  const nearestFetchPendingWithCoords = useRef(false);
  /**
   * Refs for the current user coords — kept in sync every render so `load`
   * can read the latest value without closing over the prop, which would make
   * it recreate on every GPS update and re-trigger the main fetch effect.
   */
  const userLatRef = useRef(userLat);
  const userLngRef = useRef(userLng);
  userLatRef.current = userLat;
  userLngRef.current = userLng;

  const applyClientFilters = (raw: DiscoveryPlace[]): DiscoveryPlace[] => {
    let result = raw;
    // The API evaluates hours in the venue's timezone. Unknown is not open.
    if (filters.openNow) result = result.filter((p) => p.isOpenNow === true);
    if (filters.minRating !== null) result = result.filter((p) => p.rating !== null && Number.isFinite(p.rating) && p.rating >= filters.minRating!);
    return result;
  };

  const showNudge = useCallback(() => {
    setLocationNudge(true);
    Animated.timing(nudgeOpacity, { toValue: 1, duration: 200, useNativeDriver: true }).start();
  }, [nudgeOpacity]);

  const hideNudge = useCallback(() => {
    Animated.timing(nudgeOpacity, { toValue: 0, duration: 300, useNativeDriver: true }).start(() => {
      setLocationNudge(false);
    });
  }, [nudgeOpacity]);

  const load = useCallback(async function loadPage(nextPage: number, currentFilters: DiscoveryFilters, reset: boolean): Promise<void> {
    if (!destination) return;
    const loadId = ++loadIdRef.current; pageRequest.current?.abort();
    const { signal } = pageRequest.current = new AbortController(); loadingMore.current = true;
    if (nextPage === 1) walk.current = undefined;
    if (reset) setLoading(true);
    setError(null); setMoreRefused(false);

    // Read user coords from refs so this callback stays stable across GPS updates.
    // The location-change effect is the sole handler that re-fires when the user
    // moves; `load` itself must not recreate on every coord update or the main
    // filter/destination effect would bypass the distance gate.
    const snapUserLat = userLatRef.current;
    const snapUserLng = userLngRef.current;

    // Pass the user's actual coordinates as separate userLat/userLng params when
    // sortBy=nearest so the backend can recompute distances from the user's position.
    // The lat/lng params always remain the destination coordinates — the Overpass query
    // centre and cache key must never use user coords.
    const { nearestUserLat, nearestUserLng } = resolveNearestFetchCoords(
      currentFilters.sortBy, snapUserLat, snapUserLng,
    );

    // Set the pending flag synchronously before the await so the location-change
    // bootstrap effect (which fires in the same React batch) sees it and skips
    // the duplicate request when the user switches category tabs with coords ready.
    if (nearestUserLat != null && nearestUserLng != null) {
      nearestFetchPendingWithCoords.current = true;
    }

    const requestFilters = intentMode ? { ...currentFilters, intentMode } : currentFilters;  // no mode ⇒ the filters object passed before §71
    // The nearest sort uses the page-one origin until a movement refresh.
    const origin = nextPage > 1 && currentFilters.sortBy === 'nearest' ? lastFetchedCoords.current : null;
    const res = await getDiscoveryPlaces(destination, category, requestFilters, nextPage, contextMode, ageFilter,
      customMinAge, customMaxAge, lat, lng, origin?.lat ?? nearestUserLat, origin?.lng ?? nearestUserLng,
      false, nextPage === 1 ? 'start' : walk.current ?? undefined, { signal, onScreen: true });
    if (loadId !== loadIdRef.current) return;

    // Always clear — bootstrap guard is only needed during the async window.
    nearestFetchPendingWithCoords.current = false;

    setLoading(false);
    setRefreshing(false);
    loadingMore.current = false;

    if (!res.ok) {
      if (res.restart && nextPage > 1) {
        setPlaces([]);
        setTotal(0);
        setPage(1);
        return loadPage(1, currentFilters, true);
      }
      if (nextPage > 1) { setMoreRefused(true); return; }
      setError(errorCopy(res.error, 'These places could not be loaded. Please try again.')); setRemembered(true); onShort?.(category);
      return;
    }

    // OWNER RULING, 2026-09-14: "A distinguishable response body alone is
    // insufficient if consumers still treat it as successful empty data."
    //
    // A refusal arrives as `ok: true` with an empty `places` — byte-identical,
    // to this function, to a category that genuinely has nothing in it. Left
    // alone it fell through to the "No places found / Try increasing the search
    // radius or adjust the filters" state, which blames the user's filters for a
    // look the server never took. Routing it to the failure state below is what
    // makes the two answers two answers again — and that state already carries
    // the Try again button, which is the only action that can actually help.
    //
    // `partial` is deliberately NOT routed here: some of what came back is real
    // and is rendered. And this is page-1 only — a refused "load more" must not
    // replace a page of genuine results already on screen with a failure card.
    if (nextPage === 1 && res.data.refusal?.coverage === 'nothing') {
      setError(REFUSED_COPY); onShort?.(category);
      setPlaces([]);
      setTotal(0); setPartial(false); setLiveUnchecked(false);
      return;
    }

    // …and a refused LOAD-MORE is not the end of the list. It used to fall through
    // to the success path below, which set `total` to the refusal's padding `0` and
    // advanced `page` — so the footer printed "N places found", the list's own
    // claim that the set had ended, about a page nobody read, and every further
    // load-more was refused locally (`places.length >= total`). The page already on
    // screen stays, `total` and `page` stay what the last REAL answer said, and the
    // footer says what happened in the page-1 refusal's own words, with its retry.
    if (res.data.refusal?.coverage === 'nothing') {
      setMoreRefused(true);
      return;
    }

    // Record the coords at the time of this fetch so the location-change
    // effect can compare against them (not just against the previous render).
    if (nextPage === 1) {
      lastFetchedCoords.current = nearestUserLat != null && nearestUserLng != null
        ? { lat: nearestUserLat, lng: nearestUserLng } : null;
    }
    walk.current = res.data.pageWalk;

    const filtered = applyClientFilters(res.data.places); const pagePartial = res.data.refusal?.coverage === 'partial'; setPartial((prev) => (nextPage === 1 ? pagePartial : prev || pagePartial)); // §80: page 1 decides; a later partial page keeps the line up
    setTotal(res.data.total); setRemembered(false); setLiveUnchecked((prev) => (nextPage === 1 ? false : prev) || liveClaimsUnchecked(res.data));  // §91 (A07): a new page-1 query restates it; a later page can only add it
    // Replace on page-1 (new query), append on subsequent pages (pagination).
    setPlaces((prev) => { const shown = new Set(nextPage === 1 ? [] : prev.map((p) => p.id)); const fresh = filtered.filter((p) => !shown.has(p.id) && shown.add(p.id)); return nextPage === 1 ? fresh : [...prev, ...fresh]; });  // one card, one exposure per place: the set can shift between pages
    setPage(nextPage);
  }, [destination, category, filters, ageFilter, customMinAge, customMaxAge, contextMode, intentMode, lat, lng]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // SWR: immediately hydrate with the cache for the active destination/category
    // so city or tab switches never show stale content from the previous query.
    const cachedResult = destination
      ? getCachedDiscoveryPlaces(destination, category, filters.radiusKm, 1, intentMode, pageOptions)
      : null;
    if (cachedResult) {
      setPlaces(cachedResult.places); setPartial(cachedResult.refusal?.coverage === 'partial');
      setLoading(false);
    } else {
      setPlaces([]);
    }
    setPage(1); setRemembered(cachedResult !== null); endMet.current = false;
    load(1, filters, cachedResult === null); // reset=true (skeleton) only on miss
    return () => { loadIdRef.current += 1; pageRequest.current?.abort(); };
  }, [destination, category, filters, ageFilter, customMinAge, customMaxAge, load, scopeRevision]); // eslint-disable-line react-hooks/exhaustive-deps

  // Detect meaningful location changes while 'nearest' sort is active and
  // auto-refresh so the order stays accurate as the user moves around.
  useEffect(() => {
    // Bootstrap case: Nearest sort is active, real coords just arrived, but
    // the last fetch ran without user coords (e.g. permission was granted after
    // the user tapped the chip). Re-fetch now with the real position.
    // No nudge is needed — this is the initial nearest load completing.
    if (shouldBootstrapNearestLoad({ sortBy: filters.sortBy, userLat, userLng, lastFetchedCoords: lastFetchedCoords.current, fetchPendingWithCoords: nearestFetchPendingWithCoords.current })) {
      setPlaces([]);
      setPage(1);
      load(1, filters, true);
      return;
    }

    // Movement case: all of the following must hold — nearest is active, we
    // have coords, and lastFetchedCoords is non-null (bootstrap already ran).
    if (filters.sortBy !== 'nearest') return;
    if (userLat == null || userLng == null) return;
    const prev = lastFetchedCoords.current;
    if (!prev) return; // guarded above by shouldBootstrapNearestLoad

    if (!shouldRefreshNearestOnMovement(prev, userLat, userLng)) return;

    // Movement exceeds 0.1 km — auto-refresh and show a brief nudge.
    if (nudgeTimer.current) clearTimeout(nudgeTimer.current);
    showNudge();

    setPlaces([]);
    setPage(1);
    load(1, filters, true);

    nudgeTimer.current = setTimeout(() => {
      hideNudge();
      nudgeTimer.current = null;
    }, 3000);

    return () => {
      // Always clear the timer and hide the nudge on cleanup so it never gets
      // stuck visible if the next effect run exits early (e.g. distance < threshold).
      if (nudgeTimer.current) {
        clearTimeout(nudgeTimer.current);
        nudgeTimer.current = null;
      }
      hideNudge();
    };
  }, [userLat, userLng]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleRefresh = () => {
    setRefreshing(true);
    load(1, filters, false);
    onRefresh?.();
  }; const removeWithdrawn = (ids: ReadonlySet<string>) => setPlaces((prev) => { const next = prev.filter((p) => !isWithdrawn(p, ids)); if (next.length !== prev.length) setTotal((n) => Math.max(0, n - (prev.length - next.length))); return next; });
  const cards = useCardsInView(); useGivenPlaceRecheck(cards, destination || null, places, removeWithdrawn);
  const hidden = useHiddenChoices(); const shown = places.filter((place) => !isHiddenCard(hidden, fromPlace(place))); const reachedEnd = walk.current === undefined ? places.length >= total : walk.current === null; useContentTiming('Discovery', shown.length > 0);
  const hidHere = places.length > 0 || hidden.category.has(category); const handleLoadMore = () => {
    if (remembered) endMet.current = true; if (loadingMore.current || remembered || reachedEnd) return;
    loadingMore.current = true;
    load(page + 1, filters, false);
  }; useEffect(() => { if (remembered || !endMet.current) return; endMet.current = false; handleLoadMore(); }, [remembered]); // eslint-disable-line react-hooks/exhaustive-deps -- the list tells only once that its end is met

  const place = { top: listTopInset, bottom: mapBottomInset ?? bottomInset ?? 0, onListScroll, strips };
  if (!destination) {
    return (
      <NoDestinationView {...place} onPickPlace={(place) => onPickDestination?.(place)} />
    );
  }

  const uncheckedNotice = liveUnchecked && places.length > 0 ? <Text style={styles.note} testID="discovery-live-unchecked">{LIVE_UNCHECKED_NOTICE}</Text> : null;
  return (
    <View style={{ flex: 1 }}>
      {locationNudge && (
        <Animated.View style={[nudge.bar, { top: listTopInset + space.sm, opacity: nudgeOpacity }]} pointerEvents="none">
          <MapPin size={16} strokeWidth={2.3} color={brand.accent} />
          <Text style={nudge.text}>You moved. Sorting the nearest places again.</Text>
        </Animated.View>
      )}

      {viewMode === 'map' ? (
        <CardsInViewContext.Provider value={cards}><DiscoveryMapView key={destination} places={shown} placesLoading={loading || refreshing} placesError={error} placesPartial={partial} onRetryPlaces={handleRefresh} onSelectPlace={onSelectPlace} fallbackLat={lat} fallbackLng={lng} userLat={userLat} userLng={userLng} fallbackZoom={fallbackZoom} topInset={listTopInset} bottomInset={mapBottomInset ?? bottomInset ?? 0} />{uncheckedNotice ? <View pointerEvents="none" style={[styles.onMap, { top: listTopInset + 146 }]}>{uncheckedNotice}</View> : null}</CardsInViewContext.Provider>
      ) : loading && places.length === 0 ? (
        <PlaceSkeletonList count={6} top={listTopInset} />
      ) : error && places.length === 0 ? (
        <InPlaceOfList first {...place}>
          <DiscoveryNotice Icon={CloudOff} title="Couldn't load places" body={error} action={{ label: 'Try again', onPress: () => load(1, filters, true) }} />
        </InPlaceOfList>
      ) : places.length === 0 && partial ? (<InPlaceOfList first {...place} testID="discovery-category-partial-empty"><DiscoveryNotice Icon={CloudOff} title={listPartialEmptyTitle('places')} body={LIST_PARTIAL_EMPTY_BODY} action={{ label: 'Try again', onPress: () => load(1, filters, true) }} /></InPlaceOfList>) : shown.length === 0 ? (
        <InPlaceOfList first {...place}>
          <DiscoveryNotice Icon={hidHere ? EyeOff : SearchX} title={hidHere ? 'You hid these places' : 'No places found'}
            body={hidHere ? 'You can show them again in Compass Preferences, under Hidden Content.' : 'Try increasing the search radius or adjust the filters.'} />
        </InPlaceOfList>
      ) : (
        <CardsInViewContext.Provider value={cards}><FollowedFlatList
          testID="main-scroll"
          data={shown} ListHeaderComponent={<View style={styles.head}>
            <Text accessibilityRole="header" style={styles.title}>{`${category.charAt(0).toUpperCase()}${category.slice(1)} in ${destination}`}</Text>
            {partial ? <Text style={styles.note} testID="discovery-category-partial">{listPartialNotice('places')}</Text> : null}
            {uncheckedNotice}
          {error ? <View style={styles.notUpdated}><DiscoveryNotice Icon={CloudOff} title="These places couldn't be updated" body={error} action={{ label: 'Try again', onPress: () => load(1, filters, true) }} /></View> : null}</View>}
          keyExtractor={(item) => item.id}
          renderItem={({ item, index }) => (
            <><VisibleRecommendation item={item.id} token={item.recommendationId}><PlaceCard
              place={item} sheetOpen={item.id === openPlaceId}
              onPress={() => onSelectPlace(item)}
              onAddToPlan={() => onAddToPlan(item)}
              onAddToRoute={onAddToRoute}
              showDistance={filters.sortBy === 'nearest'}
              // Served by GET /discovery, whose impression rows are written
              // under surface 'discovery' (lib/rankLog.ts, lib/discoveryServeLog.ts).
              rankSurface="discovery" hideable={fromPlace(item)}
              // "Not interested". Reached only after the server ACCEPTED the
              // dismissal, so this removes a card that the next GET /discovery
              // will also leave out — `dismissGatedPlaces` applies the same
              // suppression on all four of that route's serve paths, including
              // the cached ones. Removing it here is the list catching up with
              // a decision already recorded, not a local hide.
              //
              // `total` is decremented with it. It is the count this screen
              // prints ("N places found") and the one the cursor arithmetic
              // walks; leaving it alone would make the footer disagree with the
              // list by one for every dismissal.
              onDismissed={(placeId) => {
                setPlaces((prev) => {
                  const next = prev.filter((p) => p.id !== placeId);
                  if (next.length !== prev.length) setTotal((n) => Math.max(0, n - 1));
                  return next;
                });
              }}
            /></VisibleRecommendation>{index === Math.min(ROWS_AFTER, shown.length) - 1 ? <View style={styles.between}>{strips}</View> : null}</>
          )}
          contentContainerStyle={listTopInset > 0 ? [styles.list, { paddingTop: listTopInset + space.sm }] : styles.list} onListScroll={onListScroll}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              tintColor={brand.ink}
            />
          }
          // While page ≥ 2 is refused, scrolling does not re-ask: during an outage that
          // would re-send the same request on every scroll. The footer's retry does.
          onEndReached={moreRefused ? undefined : handleLoadMore}
          onEndReachedThreshold={0.4}
          ListFooterComponent={
            moreRefused ? (
              <View style={styles.moreRefused} testID="discovery-category-more-refused">
                <DiscoveryNotice Icon={CloudOff} title="The rest did not load" body={REFUSED_COPY} action={{ label: 'Try again', onPress: handleLoadMore }} />
              </View>
            ) : reachedEnd && !remembered && places.length > 0 ? (
              <Text style={styles.endText}>{shown.length === 1 ? '1 place found' : `${shown.length} places found`}</Text>
            ) : null
          }
        /></CardsInViewContext.Provider>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flexGrow: 1 },
  mosaic: { paddingHorizontal: 16 },
  below: { paddingTop: 26 },
  between: { paddingTop: 6, paddingBottom: 34 },
  head: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 14, gap: 6 },
  title: { ...voice.section, color: brand.ink },
  // Under the tabs and the buttons of the map, which both float.
  onMap: { position: 'absolute', left: 16, right: 16, paddingHorizontal: 16, paddingVertical: 12, borderRadius: corner.ticket, backgroundColor: brand.paper },
  note: { fontSize: 14, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary },
  list: { paddingTop: space.sm, paddingBottom: 130 },
  endText: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary, textAlign: 'center', marginVertical: space.xl },
  moreRefused: { marginVertical: space.xl }, notUpdated: { marginTop: space.sm, marginHorizontal: -20 },
});

const nudge = StyleSheet.create({
  bar: { position: 'absolute', alignSelf: 'center', maxWidth: '92%', zIndex: 30, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, borderRadius: 22, paddingVertical: 10, paddingHorizontal: 18, backgroundColor: brand.ink },
  text: { flexShrink: 1, fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: brand.paper },
});

export default DiscoveryCategoryTab;
