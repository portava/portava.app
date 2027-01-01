import { tripWindowEnded } from '../../src/lib/tripCalendar.ts';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useInputAccountEpoch } from '../../src/platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { currentDiscoveryScope } from '../../src/services/discoveryViewerScope.ts';
import { ScreenErrorBoundary } from '@/components/ScreenErrorBoundary';
import {
  Animated, View, Text, Pressable, ScrollView, StyleSheet, Platform, TextInput, useWindowDimensions,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { DiscoverHero } from '../../src/components/discovery/DiscoverHero.tsx';
import { FeaturedTicket } from '../../src/components/discovery/FeaturedTicket.tsx';
import { CityBoard } from '../../src/components/discovery/city/CityBoard.tsx';
import { useReducedMotionSetting } from '../../src/features/wall/hooks/useReducedMotionSetting.ts';
import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, router } from 'expo-router'; import { closeThenNavigate } from '../../src/lib/deferredNavigate.ts';
import { usePrivateFocusEffect } from '../../src/hooks/usePrivateSurfaceKey'; import { useUnderShareSheet } from '../../src/hooks/useUnderShareSheet';
import { readCompassPlace } from '../../src/services/compass';
import {
  Compass, Sparkles, MapPin, Activity,
  Calendar, Navigation, PlaneTakeoff, Users, Hash, X,
} from 'lucide-react-native';
import { getTrendingHashtags, type TrendingHashtag } from '../../src/services/hashtag'; import { DiscoveryExploreLinks } from '../../src/features/discovery/DiscoveryExploreLinks.tsx';
import { getFeaturedHub } from '../../src/services/featured';
import type { DiscoveryAgeFilter } from '../../src/services/discovery';
import type { Place } from '../../src/lib/location/placeTypes';
import { useLayoverAwareBottomInset } from '../../src/hooks/useBottomInset';
import { useRecentPlaces } from '../../src/hooks/useRecentPlaces';
import { LayoverModeSheet } from '../../src/components/layover/LayoverModeSheet';
import type { DiscoveryCategory, DiscoveryPlace, DiscoveryContextMode, DiscoveryFilters, DiscoveryIntentMode } from '../../src/services/discovery';
import { getDiscoveryCategoryCounts } from '../../src/services/discovery';
import { DiscoveryCategoryTab, FilterStrip, SORT_LABELS } from '../../src/components/discovery/DiscoveryCategoryTab';
import { PlaceDetailSheet } from '../../src/components/discovery/PlaceDetailSheet'; import { fromPlace } from '../../src/services/hiddenChoices';
import { ForYouTab } from '../../src/components/discovery/ForYouTab';
import { DiscoveryIntentModeSelector, useDiscoveryIntentModeCapability } from '../../src/components/discovery/DiscoveryIntentModeSelector';
import { DestinationBar } from '../../src/components/discovery/DestinationBar';
import { usePlanPicker, type PlanPickerSource } from '../../src/components/PlanPickerController';
import { listMyTrips } from '../../src/services/trips';
import { avatar, maxTextScale } from '../../src/theme/tokens';
import { useSession } from '../../src/context/SessionContext';
import { useLocationContext } from '../../src/context/LocationContext';
import { ManualCityPicker } from '../../src/components/ManualCityPicker';
import { FollowingHighlightsStrip } from '../../src/components/FollowingHighlightsStrip';
import { useFollowingHighlights } from '../../src/hooks/useFollowingHighlights';
import { RouteBuilderSheet } from '../../src/components/RouteBuilderSheet';
import type { RouteStopDraft } from '../../src/components/RouteBuilderSheet';
import { SubmitPlaceSheet } from '../../src/components/discovery/SubmitPlaceSheet';
import { SectionErrorBoundary } from '../../src/components/discovery/SectionErrorBoundary';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  loadDiscoveryFilters,
  saveDiscoveryFilters,
  removeDiscoveryFilters,
  getCachedFilters,
  loadSortPerCategory,
  saveSortForCategory,
  getCachedSortForCategory,
  hasCachedSortForCategory,
} from '../../src/components/discovery/discoveryFilterStorage';
import { webState } from '../../src/lib/spokenOnWeb.ts'; import { wheelThrough } from '../../src/lib/wheelThrough.ts';

/** Returns the value only when it is a real, finite number — otherwise null. */
function finiteOrNull(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// ── Tab definitions ───────────────────────────────────────────────────────────

interface HubTab {
  key: DiscoveryCategory;
  label: string;
}

const TABS: HubTab[] = [
  { key: 'for_you',    label: 'For You' },
  { key: 'places',     label: 'Places' },
  { key: 'food',       label: 'Food' },
  { key: 'nightlife',  label: 'Nightlife' },
  { key: 'activities', label: 'Activities' },
  { key: 'events',     label: 'Events' },
  { key: 'beaches',    label: 'Beaches' },
  { key: 'transport',  label: 'Transport' },
];

const VALID_CATEGORY_KEYS = TABS.map((t) => t.key); /** From this age on the pages behind the numbers are read again for the sections of the city, in the background. */ const CITY_PAGES_MS = 4 * 60_000; type TabCounts = Partial<Record<DiscoveryCategory, number>>; /** A number that did not come this time stays as it was; another question starts without any. */ const withNewer = (last: TabCounts, newer: TabCounts): TabCounts => ({ ...last, ...Object.fromEntries(Object.entries(newer).filter(([, count]) => count !== undefined)) });

// ── Context modes ─────────────────────────────────────────────────────────────

interface ContextModeItem {
  key: DiscoveryContextMode;
  label: string;
  Icon: React.ComponentType<{ size: number; color: string; strokeWidth?: number }>;
}

const CONTEXT_MODES: ContextModeItem[] = [
  { key: 'near_me',      label: 'Near Me',      Icon: Navigation },
  { key: 'in_city',      label: 'In City',      Icon: MapPin     },
  { key: 'going_soon',   label: 'Going Soon',   Icon: Calendar   },
  { key: 'around_crew',  label: 'Around Crew',  Icon: Compass    },
  { key: 'safe_nearby',  label: 'Safe Nearby',  Icon: Activity   },
];

// ── Main screen ───────────────────────────────────────────────────────────────

/** How long a city change must settle before quota-limited API calls fire.
 * Absorbs rapid city-picker scrolling so only the final selection triggers
 * Foursquare-backed requests. */
const DEST_DEBOUNCE_MS = 400;

function DiscoveryHubScreen({ audienceEpoch }: { audienceEpoch: number }) {
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const narrow = width < 360 || fontScale > 1.15;
  const bottomInset = useLayoverAwareBottomInset();
  const [layoverEntryHeight, setLayoverEntryHeight] = useState(44);
  const { isAuthed } = useSession();
  const { open: openPlanPicker } = usePlanPicker();
  const { locationState, requestLocation, showCityPicker, openCityPicker, closeCityPicker, setManualCity } = useLocationContext();
  const {
    users: highlightUsers, sessionViewedIds, markSessionViewed,
    // §28.11: the server refuses this feed rather than reporting it empty, and
    // the tray says so rather than vanishing. See FollowingHighlightsStrip.
    unreadable: highlightsUnreadable, refresh: refreshHighlights,
  } = useFollowingHighlights();
  // Deep-link: ?category=food navigates to that tab on mount
  const params = useLocalSearchParams<{
    category?: string;
    city?: string;
    placeId?: string;
    compassPlaceId?: string;
    placeName?: string;
    placeCity?: string;
    placeBlurb?: string;
  }>();
  // Browsing a trip must not replace the user's saved location.
  const linkedCity = typeof params.city === 'string' && params.city.length <= 160 &&
    !/[\u0000-\u001f\u007f]/.test(params.city) ? params.city.trim() : '';
  const explicitDestination = useRef(!!linkedCity);
  const initialCategory = (
    VALID_CATEGORY_KEYS.includes(params.category as DiscoveryCategory)
      ? params.category as DiscoveryCategory
      : 'for_you'
  );

  const [activeTab, setActiveTab] = useState<DiscoveryCategory>(initialCategory);
  // Seed from the location context's city when one is known, and from NOTHING
  // when one is not.
  //
  // This used to fall back to 'Paris'. The fallback applied to the city NAME
  // only — destinationLat/Lng below resolve from locationState.coords and fall
  // back to null, never to Paris coordinates. So a GPS fix whose reverse
  // geocode returned no city name rendered locally-correct content under the
  // label "Paris": the owner saw that while sitting in Asia. A hardcoded
  // default is indistinguishable on screen from a real answer, which is what
  // made it a bug report rather than a shrug.
  //
  // Empty is a supported state on both sides of this value: DestinationBar
  // offers the city picker and
  // DiscoveryCategoryTab renders NoDestinationView (DiscoveryCategoryTab.tsx:585).
  const [destination, setDestination] = useState(
    () => linkedCity || locationState.place.city || ''
  );
  const [destinationLat, setDestinationLat] = useState<number | null>(
    () => linkedCity ? null : finiteOrNull(locationState.coords?.lat)
  );
  const [destinationLng, setDestinationLng] = useState<number | null>(
    () => linkedCity ? null : finiteOrNull(locationState.coords?.lng)
  );
  const [destinationZoom, setDestinationZoom] = useState<number>(11);
  // Debounced copies of destination — used by quota-limited API effects so that
  // rapid city changes (e.g. quickly scrolling the city picker) only trigger one
  // Foursquare-backed request once the selection settles, not one per tap.
  const [debouncedDestination, setDebouncedDestination] = useState(
    () => linkedCity || locationState.place.city || ''
  );
  const [debouncedDestLat, setDebouncedDestLat] = useState<number | null>(
    () => linkedCity ? null : finiteOrNull(locationState.coords?.lat)
  );
  const [debouncedDestLng, setDebouncedDestLng] = useState<number | null>(
    () => linkedCity ? null : finiteOrNull(locationState.coords?.lng)
  );
  // The phone's position as this page last took it for its centre. Once the phone's position is withdrawn, the page's own
  // copies go in the same render: an effect would let the lists, the counts and the map ask with them once more.
  const [centreOfPhone, setCentreOfPhone] = useState(() => ({ lat: destinationLat, lng: destinationLng }));
  if (!locationState.coords && centreOfPhone.lat != null) {
    const { lat, lng } = centreOfPhone;
    setCentreOfPhone({ lat: null, lng: null });
    if (destinationLat === lat && destinationLng === lng) { setDestinationLat(null); setDestinationLng(null); }
    if (debouncedDestLat === lat && debouncedDestLng === lng) { setDebouncedDestLat(null); setDebouncedDestLng(null); }
  }
  const currentCity = destination || null;

  const [trendingHashtags, setTrendingHashtags] = useState<TrendingHashtag[]>([]);
  useEffect(() => {
    let cancelled = false;
    setTrendingHashtags([]);
    getTrendingHashtags('city', currentCity).then((res) => {
      if (cancelled) return;
      // Normalize at the boundary: missing/invalid array → [].
      if (res.ok && res.data) setTrendingHashtags((res.data.trending ?? []).slice(0, 12));
    }).catch((err) => {
      if (!cancelled && __DEV__) console.error('[Discovery] trending hashtags failed:', err);
    });
    return () => { cancelled = true; };
  }, [currentCity]);

  const [contextMode, setContextMode] = useState<DiscoveryContextMode>('in_city');
  // Sensing §8 intent mode (census-discovery §71). Session state held HERE and
  // nowhere else: never written to discoveryFilterStorage, no default. It is
  // handed to the tabs only while the server reports the capability
  // (`discovery_live_rank_enabled`), so with the flag off or unreadable every
  // request is the one sent before the selector existed.
  const [intentMode, setIntentMode] = useState<DiscoveryIntentMode | null>(null);
  const intentModeCapable = useDiscoveryIntentModeCapability();
  const effectiveIntentMode = intentModeCapable ? intentMode : null;
  const [ageFilter, setAgeFilter] = useState<DiscoveryAgeFilter>('any');
  // Single object so any preset updating both min and max is one setState call →
  // one render → one debounce cycle (avoids the double-fetch when both change together).
  const [customAgeRange, setCustomAgeRange] = useState<{ min: number | null; max: number | null }>({ min: null, max: null });
  // Debounced copy — used only for the count-badge effect so that typing in
  // the custom age TextInputs does not fire 7 parallel API requests per keystroke.
  const [debouncedAgeRange, setDebouncedAgeRange] = useState<{ min: number | null; max: number | null }>({ min: null, max: null });
  const [ordinaryPlace, setSelectedPlace] = useState<DiscoveryPlace | null>(null);
  const [ordinaryVisible, setDetailVisible] = useState(false);
  const [compassPlace, setCompassPlace] = useState<(DiscoveryPlace & {city?: string}) | null>(null);
  const selectedPlace = compassPlace ?? ordinaryPlace;
  const detailVisible = !!compassPlace || ordinaryVisible;
  const [compassRequest, setCompassRequest] = useState<{id: string} | null>(null);
  const [compassStatus, setCompassStatus] = useState<'loading' | 'unavailable' | null>(null);
  const closePlace = useCallback(() => {
    setCompassRequest(null);
    setCompassPlace(null);
    setCompassStatus(null);
    setSelectedPlace(null);
    setDetailVisible(false);
  }, []);
  useEffect(() => { closePlace(); }, [audienceEpoch, closePlace]);
  useEffect(() => {
    if (params.compassPlaceId == null) return;
    router.setParams({ compassPlaceId: undefined });
    closePlace();
    if (typeof params.compassPlaceId === 'string' && !params.placeId) {
      setCompassRequest({ id: params.compassPlaceId });
    } else {
      setCompassStatus('unavailable');
    }
  }, [params.compassPlaceId, params.placeId, closePlace]);

  usePrivateFocusEffect(useCallback(() => {
    if (!compassRequest) return () => {};
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted;
    setCompassStatus('loading');
    void readCompassPlace(compassRequest.id, { isCurrent, signal: controller.signal }).then(place => {
      if (!isCurrent()) return;
      setCompassStatus(place ? null : 'unavailable');
      setCompassPlace(place);
    });
    return () => {
      controller.abort();
      setCompassPlace(null);
      setCompassStatus(null);
    };
  }, [compassRequest]));
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  // The height of everything that floats over the list. The first list starts under a guess, until it is measured.
  const [chromeHeight, setChromeHeight] = useState(insets.top + 400);
  // How far the list has moved. What floats moves with it, up to the search field and the tabs: those stay in reach.
  const [scrolled] = useState(() => new Animated.Value(0)); const [rise, setRise] = useState(0);
  const lastScroll = useRef(0), reduceMotion = useReducedMotionSetting();
  const followList = useCallback((y: number) => {
    const from = lastScroll.current;
    lastScroll.current = y;
    // A new list starts at its top, all at once: the headline comes back down to it.
    if (y <= 0 && from > 60 && !reduceMotion) Animated.timing(scrolled, { toValue: 0, duration: 240, useNativeDriver: false }).start();
    else scrolled.setValue(y);
  }, [reduceMotion, scrolled]);
  // Out of sight only from here on: a finger that touches a button up there moves nothing.
  const showTop = useCallback(() => {
    if (lastScroll.current > 120) Animated.timing(scrolled, { toValue: 0, duration: reduceMotion ? 0 : 240, useNativeDriver: false }).start();
  }, [reduceMotion, scrolled]);

  // Deep-link from Pulse place cards: ?placeId=... opens PlaceDetailSheet
  useEffect(() => {
    if (!params.placeId || params.compassPlaceId != null) return;
    closePlace();
    const synthetic: DiscoveryPlace = {
      id: params.placeId,
      name: params.placeName ?? 'Place',
      category: 'places',
      type: null,
      description: params.placeBlurb ?? null,
      distanceKm: null,
      lat: null,
      lng: null,
      tags: [],
      address: params.placeCity ?? null,
      website: null,
      phone: null,
      openingHours: null,
      rating: null,
      isOpenNow: null,
    };
    setSelectedPlace(synthetic);
    setDetailVisible(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.placeId, closePlace]);

  // Web back-nav guard for the place detail sheet.
  //
  // Without this, the sheet opens with no browser history entry, so pressing
  // Back navigates the whole tab away (to /passport or wherever the user came
  // from) instead of just closing the sheet.
  //
  // When the sheet becomes visible on web we push a synthetic history entry at
  // the same URL.  A Back press fires `popstate`, which we intercept to close
  // the sheet and absorb the navigation.  When the sheet is dismissed via the
  // close button instead, the cleanup callback pops the synthetic entry so the
  // history stack stays clean for future back presses.
  //
  // The listener is registered in CAPTURE phase (third arg = true) so it fires
  // before Expo Router's bubble-phase popstate listener.  Without capture, Expo
  // Router (whose listener was registered first at app init) fires first and
  // may stop propagation or navigate before our handler has a chance to close
  // the sheet — leaving it open on screen even though the URL stayed correct.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    if (!detailVisible) return;

    // Push a history entry with the same URL so the address bar doesn't change.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    w.history.pushState({ _discoverySheet: true }, '', w.location.href);

    // Track whether the sheet was already dismissed by the Back button so the
    // cleanup doesn't call history.back() a second time (which would navigate
    // past the absorbed synthetic entry and send the user away from Discovery).
    let dismissedByBack = false;

    const handlePop = () => {
      dismissedByBack = true;
      closePlace();
    };
    // Capture phase: our handler fires before any bubble-phase listener
    // (including Expo Router's), so the sheet closes reliably on Back.
    w.addEventListener('popstate', handlePop, true);

    return () => {
      w.removeEventListener('popstate', handlePop, true);
      // If the sheet was closed through the UI (not Back), we still have the
      // synthetic entry on the stack.  Pop it silently so subsequent Back
      // presses go to the correct previous screen.
      if (!dismissedByBack && w.history.state?._discoverySheet) {
        w.history.back();
      }
    };
  }, [detailVisible, closePlace]);
  const [viewMode, setViewMode] = useState<'list' | 'map'>('list');
  const [layoverOpen, setLayoverOpen] = useState(false);
  const [routeBuilderDraft, setRouteBuilderDraft] = useState<RouteStopDraft | null>(null);
  const [routeBuilderOpen, setRouteBuilderOpen] = useState(false);

  // Web back-nav guard for LayoverModeSheet — mirrors the detailVisible guard above.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    if (!layoverOpen) return;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    w.history.pushState({ _layoverSheet: true }, '', w.location.href);

    let dismissedByBack = false;

    const handlePop = () => {
      dismissedByBack = true;
      setLayoverOpen(false);
    };
    // Capture phase: fires before Expo Router's bubble-phase listener.
    w.addEventListener('popstate', handlePop, true);

    return () => {
      w.removeEventListener('popstate', handlePop, true);
      if (!dismissedByBack && w.history.state?._layoverSheet) {
        w.history.back();
      }
    };
  }, [layoverOpen]);

  // Web back-nav guard for RouteBuilderSheet — mirrors the detailVisible guard above.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    if (!routeBuilderOpen) return;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    w.history.pushState({ _routeBuilderSheet: true }, '', w.location.href);

    let dismissedByBack = false;

    const handlePop = () => {
      dismissedByBack = true;
      setRouteBuilderOpen(false);
    };
    // Capture phase: fires before Expo Router's bubble-phase listener.
    w.addEventListener('popstate', handlePop, true);

    return () => {
      w.removeEventListener('popstate', handlePop, true);
      if (!dismissedByBack && w.history.state?._routeBuilderSheet) {
        w.history.back();
      }
    };
  }, [routeBuilderOpen]);
  const [submitPlaceOpen, setSubmitPlaceOpen] = useState(false);

  // Web back-nav guard for SubmitPlaceSheet — mirrors the detailVisible guard above.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    if (!submitPlaceOpen) return;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    w.history.pushState({ _submitPlaceSheet: true }, '', w.location.href);

    let dismissedByBack = false;

    const handlePop = () => {
      dismissedByBack = true;
      setSubmitPlaceOpen(false);
    };
    // Capture phase: fires before Expo Router's bubble-phase listener.
    w.addEventListener('popstate', handlePop, true);

    return () => {
      w.removeEventListener('popstate', handlePop, true);
      if (!dismissedByBack && w.history.state?._submitPlaceSheet) {
        w.history.back();
      }
    };
  }, [submitPlaceOpen]);
  const [communityRefreshKey, setCommunityRefreshKey] = useState(0);
  const [categoryCounts, setCategoryCounts] = useState<Partial<Record<DiscoveryCategory, number>>>({});
  const [countsLoading, setCountsLoading] = useState(false);
  const countsMissing = useRef(false); const [cityRound, setCityRound] = useState<{ short: readonly string[]; counting: boolean }>({ short: [], counting: true }); // the last round left a tab without its count: the next change of tab asks again. What the city sections are told about that round: the categories that did not come whole, kept until the next one; a list that was refused adds its own
  const [recount, setRecount] = useState(0); const counted = useRef<{ question: readonly unknown[]; at: number }>({ question: [], at: 0 }); const wantsRound = useCallback((forCity: boolean) => countsMissing.current || (forCity && Date.now() - counted.current.at > CITY_PAGES_MS), []); const askRound = useCallback(() => { counted.current.at = Date.now(); countsMissing.current = false; setRecount((n) => n + 1); }, []); /* asked for counts as begun, so that two who ask at once get one round */ const noteShort = useCallback((category: DiscoveryCategory) => setCityRound((last) => ({ ...last, short: [...last.short, category] })), []); // of its own, so that the open list keeps its filters and its places
  // Count of featured posts fetched on mount — shown in the banner subtitle.
  // Null means loading/unavailable; falls back to the static subtitle.
  const [featuredCount, setFeaturedCount] = useState<number | null>(null);
  const [activeFilters, setActiveFilters] = useState<DiscoveryFilters>(
    () => getCachedFilters() ?? { radiusKm: 10, openNow: false, minRating: null },
  );

  // Load persisted filters and per-category sorts from AsyncStorage on first
  // mount (covers cold app launches). getCachedFilters() above handles
  // in-session remounts synchronously.
  useEffect(() => {
    Promise.all([
      loadDiscoveryFilters(AsyncStorage),
      loadSortPerCategory(AsyncStorage),
    ]).then(([filters]) => {
      // Always derive sortBy from per-category cache so the global filter blob's
      // sortBy (which may be from a different category's last session) never
      // bleeds into the initial tab. hasCachedSortForCategory distinguishes
      // "saved null (no sort)" from "never saved"; both resolve to null here.
      const restored = {
        ...filters,
        sortBy: hasCachedSortForCategory(initialCategory)
          ? getCachedSortForCategory(initialCategory)
          : null,
      };
      // Identical restored values must not launch another seven-category count
      // batch or restart the active tab's place request on every cold open.
      setActiveFilters((current) =>
        current.radiusKm === restored.radiusKm && current.openNow === restored.openNow
        && current.minRating === restored.minRating
        && (current.sortBy ?? null) === (restored.sortBy ?? null)
        && (current.intentMode ?? null) === (restored.intentMode ?? null)
          ? current : restored,
      );
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleFiltersChange = useCallback((f: DiscoveryFilters) => {
    setActiveFilters(f);
    saveDiscoveryFilters(AsyncStorage, f);
    saveSortForCategory(AsyncStorage, activeTab, f.sortBy ?? null);
  }, [activeTab]);

  /**
   * Set to true when the user taps the Nearest chip while location is
   * unavailable. When coords subsequently arrive, the sort is applied
   * automatically so the user doesn't need to tap again.
   */
  const nearestIntentPending = useRef(false);

  /**
   * Timeout handle for the GPS-wait guard. If coords don't arrive within
   * NEAREST_GPS_TIMEOUT_MS after the user taps the Nearest chip, the intent
   * is cleared and an inline message is shown so the user isn't left waiting
   * silently.
   */
  const nearestTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const NEAREST_GPS_TIMEOUT_MS = 10_000;

  /** Inline GPS-timeout message shown below the filter panel. Auto-clears. */
  const [nearestGpsMessage, setNearestGpsMessage] = useState<string | null>(null);
  const nearestMsgTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showNearestGpsMessage = useCallback((msg: string) => {
    if (nearestMsgTimerRef.current) clearTimeout(nearestMsgTimerRef.current);
    setNearestGpsMessage(msg);
    nearestMsgTimerRef.current = setTimeout(() => setNearestGpsMessage(null), 5_000);
  }, []);

  /**
   * Mirrors nearestIntentPending as React state so the FilterStrip chip can
   * render a "Locating…" pending visual while GPS is resolving.
   */
  const [nearestLocating, setNearestLocating] = useState(false);

  const handleResetFilters = useCallback(() => {
    // A location fix arriving after reset must not switch the sort back on.
    nearestIntentPending.current = false;
    if (nearestTimeoutRef.current) clearTimeout(nearestTimeoutRef.current);
    if (nearestMsgTimerRef.current) clearTimeout(nearestMsgTimerRef.current);
    setNearestLocating(false);
    setNearestGpsMessage(null);
    setContextMode('in_city');
    setIntentMode(null);
    setAgeFilter('any');
    setCustomAgeRange({ min: null, max: null });
    setDebouncedAgeRange({ min: null, max: null });
    setActiveFilters({ radiusKm: 10, openNow: false, minRating: null });
    removeDiscoveryFilters(AsyncStorage);
    saveSortForCategory(AsyncStorage, activeTab, null);
  }, [activeTab]);

  const handleNearestUnavailable = useCallback(() => {
    if (locationState.permissionStatus === 'denied') {
      return;
    }
    // Cancel any previous pending timeout before starting a new one.
    if (nearestTimeoutRef.current) clearTimeout(nearestTimeoutRef.current);

    nearestIntentPending.current = true;
    setNearestLocating(true);
    requestLocation();

    // Guard: if GPS hasn't resolved within the timeout, clear the intent and
    // surface a message so the user knows what happened.
    nearestTimeoutRef.current = setTimeout(() => {
      if (!nearestIntentPending.current) return; // already resolved
      nearestIntentPending.current = false;
      setNearestLocating(false);
      showNearestGpsMessage("Couldn't get your location. Try again, or move to an open area.");
    }, NEAREST_GPS_TIMEOUT_MS);
  }, [locationState.permissionStatus, requestLocation, showNearestGpsMessage]);

  // If the Nearest sort is active but user location disappears (permission
  // revoked, location cleared), remove the sort so results aren't misleadingly
  // ordered by destination-centre coordinates.
  const hasUserLocation = locationState.coords != null;
  useEffect(() => {
    if (!hasUserLocation && activeFilters.sortBy === 'nearest') {
      handleFiltersChange({ ...activeFilters, sortBy: null });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasUserLocation]);

  // Auto-apply Nearest sort once location permission is granted.
  // When the user tapped the Nearest chip without coords, nearestIntentPending
  // is set. As soon as real coords arrive, apply the sort immediately without
  // requiring a second tap. Also cancel the GPS timeout — coords arrived in time.
  useEffect(() => {
    if (!hasUserLocation) return;
    if (!nearestIntentPending.current) return;
    nearestIntentPending.current = false;
    if (nearestTimeoutRef.current) {
      clearTimeout(nearestTimeoutRef.current);
      nearestTimeoutRef.current = null;
    }
    setNearestLocating(false);
    handleFiltersChange({ ...activeFilters, sortBy: 'nearest' });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasUserLocation]);

  const handleAddToRoute = useCallback((draft: RouteStopDraft) => {
    setRouteBuilderDraft(draft);
    setRouteBuilderOpen(true);
  }, []);

  useEffect(() => {
    if (params.city == null) return;
    if (linkedCity) {
      explicitDestination.current = true;
      setDestination(linkedCity);
      setDestinationLat(null);
      setDestinationLng(null);
      setDestinationZoom(11);
      closePlace();
    }
    router.setParams({ city: undefined });
  }, [linkedCity, params.city, closePlace]);

  // Keep destination in sync when location city or coordinates change.
  // Deps use primitive values (not the coords object) to avoid object-reference
  // churn and unnecessary re-runs. Without coords in deps, destinationLat/Lng
  // would stay stale when GPS fires or improves after the city string was set.
  useEffect(() => {
    if (!explicitDestination.current && locationState.place.city) {
      setDestination(locationState.place.city);
      setDestinationLat(finiteOrNull(locationState.coords?.lat));
      setDestinationLng(finiteOrNull(locationState.coords?.lng));
      setCentreOfPhone({ lat: finiteOrNull(locationState.coords?.lat), lng: finiteOrNull(locationState.coords?.lng) });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationState.place.city, locationState.coords?.lat, locationState.coords?.lng]);

  // Last-known-city fallback — the replacement for the old hardcoded 'Paris'.
  //
  // The cascade above already keeps a known city sticky: it only writes when
  // `city` is non-null, so a later GPS fix that reverse-geocodes to nothing
  // cannot blank a city already on screen. What it cannot do is produce a city
  // that was never there — on a cold start where the location cascade lands on
  // a place with no city name (buildGpsState discards the previous place
  // wholesale, activeLocation.state.ts:48, which is the case its own
  // userMessage at :52 exists for), `destination` stays empty.
  //
  // The user's most recently chosen place is the last city we actually know
  // they were in, so it is the fallback the owner asked for. Its coordinates
  // come with it: the entire defect being fixed here was a city NAME sourced
  // from one place and coordinates from another, so name and coordinates move
  // together or not at all.
  //
  // Runs only while `destination` is empty and no city is known, so it can
  // never overwrite a real answer, and the effect above wins the moment the
  // cascade produces one. With no recent place either, `destination` stays
  // empty and the prompt state renders — never a default city.
  const { recents } = useRecentPlaces();
  useEffect(() => {
    // One rule: fill in only when nothing is known. The two clauses are not
    // independently reachable today — `destination` is only ever set from
    // `place.city ?? place.name`, which is never empty, so it cannot be blank
    // while a city is known — but the rule is the pair, and a mutation that
    // drops the second clause is invisible to any test for exactly that reason.
    // Recorded rather than trimmed: the day the effect order or a setter
    // changes, the second clause is what stops a stale recent outranking the
    // live cascade.
    if (explicitDestination.current || destination || locationState.place.city) return;
    const lastKnown = recents.find((p) => p.city);
    if (!lastKnown?.city) return;
    setDestination(lastKnown.city);
    setDestinationLat(finiteOrNull(lastKnown.lat));
    setDestinationLng(finiteOrNull(lastKnown.lng));
  }, [destination, locationState.place.city, recents]);

  // Debounce custom age inputs (500 ms) so that each keystroke while the user
  // is typing a number doesn't fire a batch of 7 parallel API requests.
  // contextMode, ageFilter, and activeFilters are immediate; destination is
  // debounced separately via DEST_DEBOUNCE_MS to protect Foursquare quota.
  // countsLoading is only set to true here when ageFilter === 'custom' — the
  // debounced value is only used in that mode, so there is no reason to show
  // a loading spinner (or cancel an in-flight count fetch) for other filters.
  const ageDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isFirstAgeRender = useRef(true);
  useEffect(() => {
    if (isFirstAgeRender.current) {
      isFirstAgeRender.current = false;
      return;
    }
    if (ageFilter !== 'custom') {
      ageDebounceRef.current = null;
      return;
    }
    setCountsLoading(true);
    if (ageDebounceRef.current) clearTimeout(ageDebounceRef.current);
    ageDebounceRef.current = setTimeout(() => {
      ageDebounceRef.current = null;
      setDebouncedAgeRange(customAgeRange);
    }, 500);
    return () => {
      if (ageDebounceRef.current) clearTimeout(ageDebounceRef.current);
    };
  }, [customAgeRange]);

  // Settle destination before quota-limited effects run.
  // On rapid city changes the timer resets so only the final settled value fires.
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedDestination(destination);
      setDebouncedDestLat(destinationLat);
      setDebouncedDestLng(destinationLng);
    }, DEST_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [destination, destinationLat, destinationLng]);

  // Fetch per-category result counts whenever the destination, filters, context
  // mode, or age filter changes. Both the city (debouncedDestination) and custom
  // age inputs use debounced values: city to guard Foursquare quota on rapid
  // picker scrolling, age to avoid a new round of badge reads per keystroke.
  // countsLoading keeps the row without numbers until the first count arrives. A
  // tab not counted yet has no number, so none flickers "dimmed" in the meantime.
  useEffect(() => {
    const question = [destination, destinationLat, destinationLng, debouncedDestination, debouncedDestLat, debouncedDestLng, activeFilters, contextMode, effectiveIntentMode, ageFilter, debouncedAgeRange, audienceEpoch]; const same = question.every((part, n) => Object.is(part, counted.current.question[n])); counted.current = { question, at: Date.now() }; // the same question once more: its last numbers stand until newer ones are there
    if (!same) setCategoryCounts({}); setCityRound({ short: [], counting: true }); countsMissing.current = false;
    if (!debouncedDestination.trim()) { setCountsLoading(false); return; } if (!same) setCountsLoading(true);
    // Another city was chosen and has not settled: nothing more is asked about the one before it.
    if (destination !== debouncedDestination || destinationLat !== debouncedDestLat || destinationLng !== debouncedDestLng) return;
    const asking = new AbortController(); const { signal } = asking;
    getDiscoveryCategoryCounts(debouncedDestination, effectiveIntentMode ? { ...activeFilters, intentMode: effectiveIntentMode } : activeFilters,
      contextMode, ageFilter, debouncedAgeRange.min, debouncedAgeRange.max, debouncedDestLat, debouncedDestLng, signal, (some) => {
        if (!signal.aborted && ageDebounceRef.current === null) { setCategoryCounts((last) => withNewer(last, some)); setCountsLoading(false); } // not while another age is being typed
      }, (category) => { if (!signal.aborted) noteShort(category); }).then((counts) => {
      if (!signal.aborted) { setCategoryCounts((last) => withNewer(last, counts)); setCityRound((last) => ({ ...last, counting: false })); setCountsLoading(false); countsMissing.current = TABS.some((tab) => tab.key !== 'for_you' && counts[tab.key] === undefined); }
    }).catch(() => {
      if (!signal.aborted) { setCityRound({ short: TABS.map((tab) => tab.key), counting: false }); setCountsLoading(false); countsMissing.current = true; }
    });
    return () => asking.abort();
  }, [destination, destinationLat, destinationLng, debouncedDestination, debouncedDestLat, debouncedDestLng, activeFilters, contextMode, effectiveIntentMode, ageFilter, debouncedAgeRange, audienceEpoch, recount, noteShort]);

  // Upgrade to the user's actual trip destination once trips load.
  // Only overrides if the user hasn't set a location yet.
  useEffect(() => {
    if (!isAuthed || explicitDestination.current || locationState.place.city) return;
    let cancelled = false;
    listMyTrips().then((rows) => {
      if (cancelled) return;
      const list = Array.isArray(rows) ? rows : [];
      const active = list.find((r) => !tripWindowEnded(r) && ['planning', 'active', 'upcoming'].includes(r.status));
      if (active?.destinationCity && !explicitDestination.current && !locationState.place.city) {
        setDestination(active.destinationCity);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [isAuthed, locationState.place.city]);

  // Fire-and-forget: fetch the total featured post count on mount.
  // Uses a short timeout so it never delays the Discover tab render.
  // Falls back silently — the banner subtitle stays static when this fails.
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      if (!cancelled) setFeaturedCount(null);
    }, 4000);
    getFeaturedHub().then((res) => {
      if (cancelled) return;
      clearTimeout(timer);
      if (res.ok && res.data && typeof res.data.total === 'number' && res.data.total > 0) {
        setFeaturedCount(res.data.total);
      }
    }).catch(() => {
      if (!cancelled) clearTimeout(timer);
    });
    return () => { cancelled = true; clearTimeout(timer); };
  }, []); // mount only

  // Re-apply deep-link category if params change (e.g. in-app navigation).
  // Restores the destination category's persisted sort (or null for a fresh tab).
  useEffect(() => {
    if (params.category && VALID_CATEGORY_KEYS.includes(params.category as DiscoveryCategory)) {
      const cat = params.category as DiscoveryCategory;
      setActiveTab(cat);
      const sortBy = hasCachedSortForCategory(cat) ? getCachedSortForCategory(cat) : null;
      // The count and place queries depend on filter identity.
      if (wantsRound(cat === 'for_you')) askRound();
      setActiveFilters(prev => (prev.sortBy ?? null) === (sortBy ?? null) ? prev : { ...prev, sortBy });
    }
  }, [params.category, wantsRound, askRound]);

  // Switching tabs resets view mode to list. The FROM tab's sort is saved to
  // per-category storage, then the TO tab's last-used sort is restored (null
  // for a tab that's never been sorted).
  const handleTabChange = (key: DiscoveryCategory) => {
    saveSortForCategory(AsyncStorage, activeTab, activeFilters.sortBy ?? null);
    setActiveTab(key);
    setViewMode('list');
    const savedSort = getCachedSortForCategory(key);
    // The same sort is the same question: a new object here would count every category again at each change of tab.
    // That is wanted only after a round that left a tab without its count.
    if (key !== activeTab && wantsRound(key === 'for_you')) askRound();
    setActiveFilters((prev) => (prev.sortBy ?? null) === (savedSort ?? null) ? prev : { ...prev, sortBy: savedSort });
  };


  // A tile of the board can open a tab at the far end of the row. The row goes there, so that the chosen tab is seen.
  const tabRow = useRef<ScrollView>(null);
  const tabPlaces = useRef<Partial<Record<DiscoveryCategory, number>>>({});
  useEffect(() => {
    const at = tabPlaces.current[activeTab];
    if (at !== undefined) tabRow.current?.scrollTo?.({ x: Math.max(0, at - 90), animated: !reduceMotion });
  }, [activeTab, reduceMotion]);

  // The board is a long picture that must not be drawn again at each change of the page, so what it calls stays the same.
  const latestTabChange = useRef(handleTabChange);
  useEffect(() => { latestTabChange.current = handleTabChange; });
  const openCategory = useCallback((key: DiscoveryCategory) => latestTabChange.current(key), []);
  const openHref = useCallback((href: string) => { router.push(href as never); }, []);
  const openLayover = useCallback(() => setLayoverOpen(true), []);
  const boardCounts = useMemo(() => (countsLoading ? {} : categoryCounts), [countsLoading, categoryCounts]);
  // The question of the counts above, word for word: their answers are the places that the city sections know.
  const cityPages = useMemo(() => ({
    radiusKm: activeFilters.radiusKm, ...cityRound, again: (onlyIfOld: boolean) => { if (!onlyIfOld || wantsRound(true)) askRound(); },
    options: { ...activeFilters, contextMode, ageFilter, customMinAge: debouncedAgeRange.min, customMaxAge: debouncedAgeRange.max, lat: debouncedDestLat, lng: debouncedDestLng },
  }), [activeFilters, contextMode, ageFilter, debouncedAgeRange, debouncedDestLat, debouncedDestLng, categoryCounts, cityRound]); // eslint-disable-line react-hooks/exhaustive-deps -- a count that arrived is a page that can be read

  // Map toggle is shown on all native tabs (category tabs + for_you).
  const showMapToggle = Platform.OS !== 'web';

  const handleAddToPlan = useCallback((place: { id: string; name: string; category: string; address?: string | null; recommendationId?: string | null; rankSurface?: PlanPickerSource['rankSurface'] }) => {
    closePlace();
    openPlanPicker({
      id:           place.id,
      type:         'place',
      title:        place.name,
      category:     place.category,
      locationName: place.address ?? undefined,
      // Keep Discovery's existing exposure ID. A Compass link has none here.
      rankSurface: place.rankSurface !== undefined ? place.rankSurface : compassPlace?.id === place.id ? null : 'discovery',
      rankRecommendationId: place.recommendationId ?? null,
    });
  }, [openPlanPicker, closePlace, compassPlace]);

  const handleAddToPlanFromPlace = useCallback((place: DiscoveryPlace) => {
    handleAddToPlan(place);
  }, [handleAddToPlan]);

  const handleSelectPlace = (place: DiscoveryPlace) => {
    closePlace();
    setSelectedPlace(place);
    setDetailVisible(true);
  };

  const handlePickDestination = useCallback((place: Place) => {
    explicitDestination.current = false;
    setDestination(place.city ?? place.name);
    setDestinationLat(place.lat ?? null);
    setDestinationLng(place.lng ?? null);
    // Also persist as manual city in the location system
    setManualCity(place).catch(() => {});
  }, [setManualCity]);

  // MapTiler geocode on load:
  //  - If a city is set but coords missing -> geocode the city (zoom 11).
  //  - If no city but a country is known -> geocode the country (country-level zoom 4).
  React.useEffect(() => {
    if (destinationLat != null || destinationLng != null) return;
    const key = process.env.EXPO_PUBLIC_MAPTILER_KEY;
    if (!key) return;
    const country = locationState.place.country ?? null;
    const query = destination || country;
    if (!query) return;
    const isCountryView = !destination && !!country;
    let cancelled = false;
    const types = isCountryView ? 'country' : '';
    const url = `https://api.maptiler.com/geocoding/${encodeURIComponent(query)}.json?key=${key}&limit=1${types ? `&types=${types}` : ''}`;
    fetch(url)
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        const c = data?.features?.[0]?.center;
        if (Array.isArray(c) && c.length === 2 && Number.isFinite(c[0]) && Number.isFinite(c[1])) {
          setDestinationLng(c[0]);
          setDestinationLat(c[1]);
          setDestinationZoom(isCountryView ? 4 : 11);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [destination, destinationLat, destinationLng, locationState.place.country]);

  const handleSelectPlaceFromBar = useCallback((place: Place) => {
    explicitDestination.current = false;
    setDestination(place.city ?? place.name);
    setDestinationLat(place.lat ?? null);
    setDestinationLng(place.lng ?? null);
    setManualCity(place).catch(() => {});
  }, [setManualCity]);

  // ── Filter badge count (all 7 dimensions) ─────────────────────────────────
  const totalActiveFilters = [
    contextMode !== 'in_city',
    effectiveIntentMode != null,
    ageFilter !== 'any',
    activeFilters.radiusKm !== 10,
    activeFilters.openNow,
    activeFilters.minRating !== null,
    activeFilters.sortBy != null,
  ].filter(Boolean).length;
  const hasNonDefaultFilters = totalActiveFilters > 0;

  // Up with the list until the search field reaches the status bar.
  const end = Math.max(1, rise);
  const chromeY = scrolled.interpolate({ inputRange: [0, end], outputRange: [0, -end], extrapolate: 'clamp' });

  // Map view is the map: these floated over it (nothing pads a map the way listTopInset pads the list), so on a
  // signed-in phone ~290pt of opaque cards covered the map and its controls. They stay in list view, while the filters are
  // closed: open filters and these together left the list a strip of 70pt. They stand in the list itself, so that a
  // finger on one of them scrolls the page.
  const showsCity = activeTab === 'for_you' && !!destination;
  const strips = viewMode !== 'map' && !filtersExpanded && (
    <View testID="discovery-list-strips">
      {/* The entire city first. The board ends with Trails, Trending and Layover, which stand alone on every other list. */}
      {showsCity && <View style={styles.cityBoard}><CityBoard city={destination} counts={boardCounts} onCategory={openCategory} onNavigate={openHref} onLayover={openLayover} /></View>}
      <FeaturedTicket count={featuredCount} onOpen={() => router.push('/featured' as any)} />
      {!showsCity && <DiscoveryExploreLinks city={currentCity} onNavigate={openHref} onLayover={openLayover} />}{/* Trails + Trending entry (owner decision 2026-10-04) */}

      {/* Following highlights */}
      {isAuthed && (
        <View pointerEvents="auto">
          <FollowingHighlightsStrip
            users={highlightUsers}
            sessionViewedIds={sessionViewedIds}
            onMarkViewed={markSessionViewed}
            unreadable={highlightsUnreadable}
            onRetry={refreshHighlights}
          />
        </View>
      )}

      {trendingHashtags.length > 0 && (
        <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={styles.trendingBar} contentContainerStyle={styles.trendingBarContent} pointerEvents="auto">
          {trendingHashtags.map((ht) => (
            <Pressable accessibilityRole="button" key={ht.id} style={({ pressed }) => [styles.chip, pressed && styles.pressed]} onPress={() => router.push(`/hashtag/${ht.slug}` as any)}>
              <Hash size={16} strokeWidth={2.4} color={brand.strong} />
              <Text style={styles.chipText}>{ht.slug}</Text>
              {ht.usageCount > 0 && (
                <Text style={styles.trendingChipCount}>
                  {ht.usageCount >= 1000 ? `${(ht.usageCount / 1000).toFixed(1)}k` : String(ht.usageCount)}
                </Text>
              )}
            </Pressable>
          ))}
        </ScrollView>
      )}
    </View>
  );

  return (
    <SectionErrorBoundary label="DiscoveryHub" fullScreen>
    <View style={styles.root}>
      <View style={styles.contentArea}>

        {/* Floating chrome: headline, search, tabs and filter panel. The height of the WHOLE stack is measured here, so listTopInset reserves its space and the list starts under it. It stands in the page and
            not in the lists, because every tab, reload and city makes a new list, and the headline must not blink.
            It comes before them: a keyboard and a screen reader would else reach the city, the search and the tabs after every card of the feed. */}
        <Animated.View testID="discovery-chrome"
          style={[styles.floatingChrome, { transform: [{ translateY: chromeY }] }]}
          pointerEvents="box-none" {...(Platform.OS === 'web' ? { onWheel: wheelThrough } : null)}
          onLayout={(e) => setChromeHeight(e.nativeEvent.layout.height)}
        >
          <DiscoverHero
            destination={destination}
            topInset={insets.top}
            small={viewMode === 'map' || filtersExpanded || (activeTab !== 'for_you' && !!destination)} /* one kind of place: its own list is the page, and starts at once */
            narrow={narrow}
            cityButton={<DestinationBar compact={narrow} destination={destination} onSelectPlace={handleSelectPlaceFromBar} />}
            onSubmitPlace={isAuthed ? () => setSubmitPlaceOpen(true) : undefined}
            onSearch={() => router.push({ pathname: '/search', params: { q: '', type: 'all' } } as any)}
            filtersOpen={filtersExpanded}
            activeFilters={totalActiveFilters}
            onToggleFilters={() => setFiltersExpanded((v) => !v)}
            onRise={setRise} onTopReached={showTop}
          />

          {compassStatus && <View style={styles.placeStatus}>
            <Text accessibilityLiveRegion="polite" style={styles.placeStatusText}>
              {compassStatus === 'loading' ? 'Checking place…' : 'Place unavailable'}
            </Text>
            {compassStatus === 'unavailable' && compassRequest &&
              <Pressable accessibilityRole="button" style={({ pressed }) => [styles.placeRetry, pressed && styles.pressed]} onPress={() => setCompassRequest({ ...compassRequest })}>
                <Text style={styles.placeRetryText}>Try again</Text>
              </Pressable>}
            <Pressable accessibilityRole="button" accessibilityLabel="Dismiss place" onPress={closePlace} style={styles.placeDismiss}>
              <X size={20} strokeWidth={2.4} color={brand.paper} />
            </Pressable>
          </View>}

          <View style={styles.tabRow} pointerEvents="auto">
            <ScrollView keyboardShouldPersistTaps="handled" ref={tabRow}
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.tabBar}
              contentContainerStyle={styles.tabBarContent}
            >
              {activeFilters.sortBy != null && (
                <Pressable accessibilityRole="button" accessibilityLabel={`Remove sort: ${SORT_LABELS[activeFilters.sortBy] ?? activeFilters.sortBy}`}
                  style={({ pressed }) => [styles.chip, styles.sortChip, pressed && styles.pressed]}
                  onPress={() => handleFiltersChange({ ...activeFilters, sortBy: null })}
                  hitSlop={6}
                >
                  <Text style={styles.chipText}>{SORT_LABELS[activeFilters.sortBy] ?? activeFilters.sortBy}</Text>
                  <X size={16} strokeWidth={2.4} color={brand.ink} />
                </Pressable>
              )}

              {TABS.map((tab) => {
                const active = tab.key === activeTab;
                const count = categoryCounts[tab.key];
                const isEmpty = !countsLoading && count !== undefined && count === 0;
                const countSuffix = isEmpty ? (active || tab.key === 'for_you' ? '' : ' · 0') : !countsLoading && count !== undefined && count > 0 ? ` · ${count}` : ''; // an empty tab says so in words
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: Boolean(active) }} {...webState({ selected: Boolean(active) })}
                    key={tab.key}
                    style={({ pressed }) => [styles.chip, active && styles.chipOn, pressed && styles.pressed]}
                    onPress={() => handleTabChange(tab.key)} onLayout={(e) => { tabPlaces.current[tab.key] = e.nativeEvent.layout.x; }}
                  >
                    {tab.key === 'for_you' && <Sparkles size={17} strokeWidth={2.2} color={active ? brand.accent : brand.ink} />}
                    <Text style={[styles.chipText, active && styles.chipTextOn]}>
                      {tab.label}{countSuffix}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
            <LinearGradient
              pointerEvents="none"
              colors={[`${brand.paper}00`, brand.paper]}
              start={{ x: 0, y: 0.5 }}
              end={{ x: 1, y: 0.5 }}
              style={styles.tabEdge}
            />

            {showMapToggle && (
              <View style={styles.viewToggle}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: Boolean(viewMode === 'list') }} {...webState({ selected: Boolean(viewMode === 'list') })}
                  style={[styles.toggleBtn, viewMode === 'list' && styles.toggleBtnOn]} onPress={() => setViewMode('list')}>
                  <Text style={[styles.toggleText, viewMode === 'list' && styles.toggleTextOn]} maxFontSizeMultiplier={maxTextScale.tight}>List</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: Boolean(viewMode === 'map') }} {...webState({ selected: Boolean(viewMode === 'map') })}
                  style={[styles.toggleBtn, viewMode === 'map' && styles.toggleBtnOn]} onPress={() => setViewMode('map')}>
                  <Text style={[styles.toggleText, viewMode === 'map' && styles.toggleTextOn]} maxFontSizeMultiplier={maxTextScale.tight}>Map</Text>
                </Pressable>
              </View>
            )}
          </View>

          {/* Expanded filter panel — always fully opaque */}
          {filtersExpanded && (<View style={styles.filtersPanel}>
            <FormScrollView
              automaticallyAdjustKeyboardInsets
              style={[styles.filtersScroll, { maxHeight: Math.max(120, (height - insets.top - bottomInset) * 0.52) }]}
              contentContainerStyle={styles.filtersContent}
            >
              {activeFilters.sortBy != null && (
                <View style={styles.sortedRow}>
                  <Text style={styles.filterTitle}>Sorted by</Text>
                  <View style={[styles.chip, styles.sortChip, styles.sortedChip]}>
                    <Text style={styles.chipText}>
                      {SORT_LABELS[activeFilters.sortBy] ?? activeFilters.sortBy}
                    </Text>
                    <Pressable accessibilityRole="button" accessibilityLabel="Clear sort order"
                      onPress={() => handleFiltersChange({ ...activeFilters, sortBy: null })}
                      style={styles.sortedClear}
                    >
                      <X size={17} strokeWidth={2.4} color={brand.ink} />
                    </Pressable>
                  </View>
                </View>
              )}
              <View style={styles.filterGroup}>
                <Text style={styles.filterTitle}>Where to look</Text>
                <View style={styles.filterRow}>
                {CONTEXT_MODES.map((m) => {
                  const active = m.key === contextMode;
                  return (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: Boolean(active) }} {...webState({ selected: Boolean(active) })}
                      key={m.key} style={[styles.chip, active && styles.chipOn]} onPress={() => setContextMode(m.key)}>
                      <m.Icon size={16} strokeWidth={2.2} color={active ? brand.accent : brand.ink} />
                      <Text style={[styles.chipText, active && styles.chipTextOn]}>{m.label}</Text>
                    </Pressable>
                  );
                })}
                </View>
              </View>

              {/* Sensing §8 intent modes — renders nothing unless the server reports discovery_live_rank_enabled. */}
              <DiscoveryIntentModeSelector selected={intentMode} onChange={setIntentMode} />

              <View style={styles.filterGroup}>
                <Text style={styles.filterTitle}>Age</Text>
                {activeTab === 'for_you' && (
                  <Text style={styles.filterNote}>Age, distance, hours and ratings apply to category tabs.</Text>
                )}
                <View style={styles.filterRow}>
                {([
                  { key: 'any',        label: 'Any age' },
                  { key: 'open_to_me', label: 'Open to me' },
                  { key: '18_plus',    label: '18+' },
                  { key: '21_plus',    label: '21+' },
                  { key: 'under_30',   label: 'Under 30' },
                  { key: '30_plus',    label: '30+' },
                  { key: 'custom',     label: 'Custom' },
                ] as { key: DiscoveryAgeFilter; label: string }[]).map((opt) => {
                  const active = ageFilter === opt.key;
                  return (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: Boolean(active) }} {...webState({ selected: Boolean(active) })}
                      key={opt.key}
                      style={[styles.chip, active && styles.chipOn]}
                      onPress={() => {
                        setAgeFilter(opt.key);
                        if (opt.key !== 'custom') { setCustomAgeRange({ min: null, max: null }); setDebouncedAgeRange({ min: null, max: null }); }
                      }}
                    >
                      {opt.key === 'open_to_me' && <Users size={16} strokeWidth={2.2} color={active ? brand.accent : brand.ink} />}
                      <Text style={[styles.chipText, active && styles.chipTextOn]}>{opt.label}</Text>
                    </Pressable>
                  );
                })}
                </View>

                {ageFilter === 'custom' && (
                  <View style={styles.customRangeRow}>
                    <View style={styles.customRangeCell}>
                      <Text style={styles.customRangeLabel}>Min age</Text>
                      <TextInput style={styles.customRangeInput} value={customAgeRange.min != null ? String(customAgeRange.min) : ''} onChangeText={(v) => setCustomAgeRange((p) => ({ ...p, min: v ? parseInt(v, 10) || null : null }))} keyboardType="number-pad" accessibilityLabel="Min age" placeholder="e.g. 18" placeholderTextColor={brand.secondary} maxLength={3} />
                    </View>
                    <View style={styles.customRangeCell}>
                      <Text style={styles.customRangeLabel}>Max age</Text>
                      <TextInput style={styles.customRangeInput} value={customAgeRange.max != null ? String(customAgeRange.max) : ''} onChangeText={(v) => setCustomAgeRange((p) => ({ ...p, max: v ? parseInt(v, 10) || null : null }))} keyboardType="number-pad" accessibilityLabel="Max age" placeholder="e.g. 35" placeholderTextColor={brand.secondary} maxLength={3} />
                    </View>
                  </View>
                )}
              </View>

              <FilterStrip
                filters={activeFilters}
                onChange={handleFiltersChange}
                hasUserLocation={hasUserLocation}
                onNearestUnavailable={handleNearestUnavailable}
                locationPermissionDenied={locationState.permissionStatus === 'denied'}
                nearestLocating={nearestLocating}
              />
              {(hasNonDefaultFilters || nearestLocating) && (
                <Pressable accessibilityRole="button" style={({ pressed }) => [styles.resetFiltersBtn, pressed && styles.pressed]} onPress={handleResetFilters}>
                  <Text style={styles.resetFiltersText}>Reset filters</Text>
                </Pressable>
              )}
            </FormScrollView>
          </View>)}

          {/* GPS-timeout inline message — shown when Nearest chip times out */}
          {nearestGpsMessage != null && (
            <View style={styles.nearestGpsMessage} pointerEvents="none">
              <Text style={styles.nearestGpsMessageText}>{nearestGpsMessage}</Text>
            </View>
          )}
        </Animated.View>

        {/* Tab content fills the full content area */}
        {activeTab === 'for_you' ? (
          <SectionErrorBoundary label="ForYouTab" top={chromeHeight}>
            <ForYouTab
              key={`${audienceEpoch}-${destination}-${contextMode}-${effectiveIntentMode ?? ''}-${communityRefreshKey}`}
              destination={destination} onPickDestination={handlePickDestination}
              onAddToPlan={handleAddToPlan}
              onAddToRoute={handleAddToRoute}
              contextMode={contextMode}
              intentMode={effectiveIntentMode}
              lat={destinationLat}
              lng={destinationLng}
              userLat={locationState.coords?.lat ?? null}
              userLng={locationState.coords?.lng ?? null}
              viewMode={viewMode}
              fallbackZoom={destinationZoom}
              sortBy={activeFilters.sortBy ?? null}
              listTopInset={chromeHeight} onListScroll={followList} strips={strips} cityPages={cityPages}
              bottomInset={bottomInset}
              mapBottomInset={bottomInset + (detailVisible ? 0 : layoverEntryHeight)}
            />
          </SectionErrorBoundary>
        ) : (
          <SectionErrorBoundary label={`DiscoveryCategoryTab-${activeTab}`} top={chromeHeight}>
            <DiscoveryCategoryTab
              key={`${audienceEpoch}-${activeTab}-${destination}-${contextMode}-${effectiveIntentMode ?? ''}-${activeFilters.sortBy ?? ''}`}
              category={activeTab} onShort={noteShort}
              destination={destination}
              onSelectPlace={handleSelectPlace} openPlaceId={detailVisible ? selectedPlace?.id : null}
              onAddToPlan={handleAddToPlanFromPlace}
              onAddToRoute={handleAddToRoute}
              onPickDestination={handlePickDestination}
              contextMode={contextMode}
              intentMode={effectiveIntentMode}
              viewMode={viewMode}
              ageFilter={ageFilter}
              customMinAge={debouncedAgeRange.min}
              customMaxAge={debouncedAgeRange.max}
              lat={destinationLat}
              lng={destinationLng}
              userLat={locationState.coords?.lat ?? null}
              userLng={locationState.coords?.lng ?? null}
              filters={activeFilters}
              fallbackZoom={destinationZoom}
              listTopInset={chromeHeight} onListScroll={followList} strips={strips}
              bottomInset={bottomInset}
              mapBottomInset={bottomInset + (detailVisible ? 0 : layoverEntryHeight)}
            />
          </SectionErrorBoundary>
        )}
      </View>

      {/* ── Place detail sheet ── */}
      <PlaceDetailSheet
        place={selectedPlace}
        city={compassPlace ? compassPlace.city ?? '' : destination}
        visible={detailVisible}
        onClose={closePlace}
        onAddToPlan={handleAddToPlanFromPlace}
        // Compass owns its own exposure. Do not attach a Discovery outcome.
        rankSurface={compassPlace ? null : 'discovery'} hideable={compassPlace || !ordinaryPlace ? undefined : fromPlace(ordinaryPlace)}
      />

      {/* City picker — triggered from DestinationBar or location context */}
      <ManualCityPicker
        visible={showCityPicker}
        onClose={closeCityPicker}
        onSelect={handlePickDestination}
      />

      {/* Layover Mode floats on the map only, and not while the place detail sheet is open. In the list it is one of the DiscoveryExploreLinks. */}
      {viewMode === 'map' && !detailVisible && (
        <Pressable testID="discovery-layover-entry" accessibilityRole="button" style={[styles.layoverFab, { bottom: bottomInset }]}
          onLayout={(event) => setLayoverEntryHeight(event.nativeEvent.layout.height)}
          onPress={() => setLayoverOpen(true)}>
          <PlaneTakeoff size={19} strokeWidth={2.2} color={brand.accent} />
          <Text style={styles.layoverFabText}>Layover Mode</Text>
        </Pressable>
      )}

      <LayoverModeSheet
        visible={layoverOpen}
        onClose={() => setLayoverOpen(false)}
        initialCity={destination}
      />

      {/* Route builder — opened from any "Add to Route" button in this tab */}
      <RouteBuilderSheet
        visible={routeBuilderOpen}
        initialStops={routeBuilderDraft ? [routeBuilderDraft] : []}
        onClose={() => { setRouteBuilderOpen(false); setRouteBuilderDraft(null); }}
        onRouteCreated={(route) => {
          // the sheet goes first, then the page of the new route
          closeThenNavigate(() => { setRouteBuilderOpen(false); setRouteBuilderDraft(null); },
            `/route/${route.plan.id}`);
        }}
      />

      {/* Submit a community place */}
      <SubmitPlaceSheet
        visible={submitPlaceOpen}
        city={destination}
        onClose={() => setSubmitPlaceOpen(false)}
        onSubmitted={() => setCommunityRefreshKey((k) => k + 1)} // the sheet says thank you and then closes itself
      />
    </View>
    </SectionErrorBoundary>
  );
}

const styles = StyleSheet.create({
  cityBoard: { marginBottom: 12 },
  root: { flex: 1, backgroundColor: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  contentArea: { flex: 1, overflow: 'hidden' },
  floatingChrome: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 20 },
  placeStatus: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12, marginHorizontal: 16, paddingLeft: 20, paddingRight: 6, paddingVertical: 6, minHeight: 56, borderRadius: corner.card, backgroundColor: brand.ink },
  placeStatusText: { flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  placeRetry: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 17, paddingVertical: 10, backgroundColor: brand.orange },
  placeRetryText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  placeDismiss: { width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center' },
  // One point under the headline: a gap of half a point showed the cards.
  tabRow: { zIndex: 1, flexDirection: 'row', alignItems: 'center', marginTop: -1, backgroundColor: brand.paper },
  tabBar: { flexGrow: 1, flexShrink: 1 },
  tabBarContent: { paddingLeft: 16, paddingRight: 24, paddingVertical: 12, gap: 8, alignItems: 'center' },
  tabEdge: { width: 24, marginLeft: -24, alignSelf: 'stretch' },
  // One chip for the tabs, the filters and the hashtags: round, and ink when it is chosen.
  chip: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44, borderRadius: 22, paddingHorizontal: 17, paddingVertical: 10, backgroundColor: brand.soft },
  chipOn: { backgroundColor: brand.ink },
  chipText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  chipTextOn: { color: brand.paper },
  sortChip: { backgroundColor: brand.orange },
  viewToggle: { flexDirection: 'row', alignItems: 'center', marginLeft: 6, marginRight: 16, padding: 3, borderRadius: 25, backgroundColor: brand.soft },
  toggleBtn: { justifyContent: 'center', alignItems: 'center', minWidth: 48, minHeight: 44, paddingHorizontal: 12, borderRadius: 22 },
  toggleBtnOn: { backgroundColor: brand.ink },
  toggleText: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.25, color: brand.secondary },
  toggleTextOn: { color: brand.paper },
  // It hangs from the tabs over the results, which stay in sight and change with it.
  filtersPanel: {
    borderBottomLeftRadius: corner.card, borderBottomRightRadius: corner.card, backgroundColor: brand.paper,
    shadowColor: brand.ink, shadowOffset: { width: 0, height: 14 }, shadowOpacity: 0.18, shadowRadius: 22, elevation: 10,
  },
  filtersScroll: { flexGrow: 0, borderBottomLeftRadius: corner.card, borderBottomRightRadius: corner.card },
  filtersContent: { paddingTop: 10, paddingBottom: 26 },
  filterGroup: { paddingHorizontal: 20, paddingTop: 12, gap: 10 },
  filterTitle: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  filterNote: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.secondary, marginTop: -6 },
  filterRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  sortedRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingTop: 6 },
  sortedChip: { paddingRight: 0, paddingVertical: 0 },
  sortedClear: { width: avatar.s44, height: avatar.s44, marginLeft: -7, alignItems: 'center', justifyContent: 'center' },
  customRangeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 4 },
  customRangeCell: { flexGrow: 1, flexBasis: 120, gap: 6 },
  customRangeLabel: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary },
  customRangeInput: { minHeight: 54, borderRadius: 18, borderWidth: 2, borderColor: brand.ink, paddingHorizontal: 17, paddingVertical: 12, fontSize: 18, fontWeight: '700', letterSpacing: -0.35, color: brand.ink, backgroundColor: brand.paper },
  resetFiltersBtn: { marginTop: 24, marginHorizontal: 20, minHeight: 52, borderRadius: 26, paddingHorizontal: 22, paddingVertical: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  resetFiltersText: { ...voice.button, color: brand.paper },
  nearestGpsMessage: { marginHorizontal: 16, marginBottom: 12, paddingHorizontal: 18, paddingVertical: 14, borderRadius: corner.ticket, backgroundColor: brand.tint },
  nearestGpsMessageText: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: '#5A3328' },
  trendingBar: { flexGrow: 0, flexShrink: 0 },
  trendingBarContent: { paddingHorizontal: 16, paddingTop: 12, gap: 8, flexDirection: 'row' },
  trendingChipCount: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary },
  layoverFab: { position: 'absolute', right: 16, flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 50, borderRadius: 25, paddingHorizontal: 20, paddingVertical: 13, backgroundColor: brand.ink },
  layoverFabText: { ...voice.button, color: brand.paper },
});

export default function DiscoveryHub() {
  'use no memo'; const audienceEpoch = useInputAccountEpoch(), viewer = useUnderShareSheet(currentDiscoveryScope().viewer);
  return (
    <ScreenErrorBoundary>
      <DiscoveryHubScreen key={viewer} audienceEpoch={audienceEpoch} />
    </ScreenErrorBoundary>
  );
}
