import { tripWindowEnded } from '../../src/lib/tripCalendar.ts';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useInputAccountEpoch } from '../../src/platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { currentDiscoveryScope } from '../../src/services/discoveryViewerScope.ts';
import { ScreenErrorBoundary } from '@/components/ScreenErrorBoundary';
import {
  View, Text, Pressable, ScrollView, StyleSheet, Platform, TextInput, useWindowDimensions,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { brand } from '../../src/theme/brand.ts';
import { TiltWord } from '../../src/components/ui/TiltWord.tsx';
import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, router } from 'expo-router'; import { closeThenNavigate } from '../../src/lib/deferredNavigate.ts';
import { usePrivateFocusEffect } from '../../src/hooks/usePrivateSurfaceKey'; import { useUnderShareSheet } from '../../src/hooks/useUnderShareSheet';
import { readCompassPlace } from '../../src/services/compass';
import {
  Compass, Sparkles, MapPin, Coffee, Moon, Activity,
  Calendar, Waves, Navigation, Plane, Users, Hash, Plus,
  SlidersHorizontal, ArrowUpRight, X, Search,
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
import { color, space, radius, type as t, maxTextScale, icon } from '../../src/theme/tokens';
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
import { SmallButton } from '../../src/components/ui/SmallButton.tsx'; import { spokenValue } from '../../src/lib/spokenValue.ts';

/** Returns the value only when it is a real, finite number — otherwise null. */
function finiteOrNull(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// ── Tab definitions ───────────────────────────────────────────────────────────

interface HubTab {
  key: DiscoveryCategory;
  label: string;
  Icon: React.ComponentType<{ size: number; color: string }>;
}

const TABS: HubTab[] = [
  { key: 'for_you',    label: 'For You',    Icon: Sparkles    },
  { key: 'places',     label: 'Places',     Icon: MapPin      },
  { key: 'food',       label: 'Food',       Icon: Coffee      },
  { key: 'nightlife',  label: 'Nightlife',  Icon: Moon        },
  { key: 'activities', label: 'Activities', Icon: Activity    },
  { key: 'events',     label: 'Events',     Icon: Calendar    },
  { key: 'beaches',    label: 'Beaches',    Icon: Waves       },
  { key: 'transport',  label: 'Transport',  Icon: Navigation  },
];

const VALID_CATEGORY_KEYS = TABS.map((t) => t.key);

// ── Context modes ─────────────────────────────────────────────────────────────

interface ContextModeItem {
  key: DiscoveryContextMode;
  label: string;
  Icon: React.ComponentType<{ size: number; color: string }>;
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
  const compact = width < 360 || fontScale > 1.15;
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
  const [tabRowHeight, setTabRowHeight] = useState(46); const [stripsAway, setStripsAway] = useState(false);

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
  const countsMissing = useRef(false); // the last round left a tab without its count: the next change of tab asks again
  const [recount, setRecount] = useState(0); // of its own, so that the open list keeps its filters and its places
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
      showNearestGpsMessage("Couldn't get your location — try again or move to an open area.");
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
    setCategoryCounts({}); countsMissing.current = false;
    if (!debouncedDestination.trim()) { setCountsLoading(false); return; }
    setCountsLoading(true);
    // Another city was chosen and has not settled: nothing more is asked about the one before it.
    if (destination !== debouncedDestination || destinationLat !== debouncedDestLat || destinationLng !== debouncedDestLng) return;
    const asking = new AbortController(); const { signal } = asking;
    getDiscoveryCategoryCounts(debouncedDestination, effectiveIntentMode ? { ...activeFilters, intentMode: effectiveIntentMode } : activeFilters,
      contextMode, ageFilter, debouncedAgeRange.min, debouncedAgeRange.max, debouncedDestLat, debouncedDestLng, signal, (some) => {
        if (!signal.aborted && ageDebounceRef.current === null) { setCategoryCounts(some); setCountsLoading(false); } // not while another age is being typed
      }).then((counts) => {
      if (!signal.aborted) { setCategoryCounts(counts); setCountsLoading(false); countsMissing.current = TABS.some((tab) => tab.key !== 'for_you' && counts[tab.key] === undefined); }
    }).catch(() => {
      if (!signal.aborted) { setCountsLoading(false); countsMissing.current = true; }
    });
    return () => asking.abort();
  }, [destination, destinationLat, destinationLng, debouncedDestination, debouncedDestLat, debouncedDestLng, activeFilters, contextMode, effectiveIntentMode, ageFilter, debouncedAgeRange, audienceEpoch, recount]);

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
      if (countsMissing.current) setRecount((n) => n + 1);
      setActiveFilters(prev => (prev.sortBy ?? null) === (sortBy ?? null) ? prev : { ...prev, sortBy });
    }
  }, [params.category]);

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
    if (key !== activeTab && countsMissing.current) setRecount((n) => n + 1);
    setActiveFilters((prev) => (prev.sortBy ?? null) === (savedSort ?? null) ? prev : { ...prev, sortBy: savedSort });
  };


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

  return (
    <SectionErrorBoundary label="DiscoveryHub" fullScreen>
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={[styles.headerTitle, compact && styles.compactTitle]} numberOfLines={1} maxFontSizeMultiplier={maxTextScale.tight}
          adjustsFontSizeToFit minimumFontScale={0.7}>Discover</Text>
        <DestinationBar compact={compact} destination={destination} onSelectPlace={handleSelectPlaceFromBar} />
        {isAuthed && (
          <Pressable accessibilityRole="button" accessibilityLabel="Submit a place"
            testID="submit-place-btn"
            style={({ pressed }) => [styles.sharePlaceBtn, pressed && styles.pressed]}
            onPress={() => setSubmitPlaceOpen(true)}
          >
            <Plus size={22} color={brand.paper} />
          </Pressable>
        )}
      </View>

      <View style={styles.searchEntryBar}>
        <Pressable
          style={({ pressed }) => [styles.searchLink, pressed && styles.pressed]}
          onPress={() => router.push({ pathname: '/search', params: { q: '', type: 'all' } } as any)}
          accessible
          accessibilityRole="search"
          accessibilityLabel="Open search"
          accessibilityHint="Search travelers, trips, events, places, or hashtags"
        >
          <Search size={19} color={brand.ink} />
          <Text style={styles.searchEntryText} numberOfLines={1}>{compact ? 'Search Rumazi' : 'Search places, trips and people'}</Text>
        </Pressable>
        <View style={styles.tabDivider} />
        <Pressable accessibilityRole="button" accessibilityLabel="Discovery filters" accessibilityState={{ expanded: filtersExpanded }} accessibilityValue={{ text: `${totalActiveFilters} active` }}
          testID="discovery-filters-toggle"
          style={({ pressed }) => [styles.filtersTabBtn, pressed && styles.pressed]}
          onPress={() => setFiltersExpanded((v) => !v)}
        >
          {filtersExpanded
            ? <X size={20} color={brand.ink} />
            : <SlidersHorizontal size={19} color={hasNonDefaultFilters ? brand.strong : brand.ink} />}
          {totalActiveFilters > 0 && (
            <View testID="discovery-filters-badge" style={styles.filtersTabBtnBadge}>
              <Text style={styles.filtersTabBtnBadgeText}>{totalActiveFilters}</Text>
            </View>
          )}
        </Pressable>
      </View>

      {/* ── Content area: map fills edge-to-edge, chrome floats on top ── */}
      {compassStatus && <View style={styles.header}>
        <Text accessibilityLiveRegion="polite" style={styles.placeStatus}>
          {compassStatus === 'loading' ? 'Checking place…' : 'Place unavailable'}
        </Text>
        {compassStatus === 'unavailable' && compassRequest &&
          <SmallButton label="Try again" onPress={() => setCompassRequest({ ...compassRequest })} />}
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss place" onPress={closePlace} hitSlop={{ top: 12, right: 16, bottom: 12, left: 8 }}>
          <X size={20} color={brand.ink} />
        </Pressable>
      </View>}
      <View style={styles.contentArea}>

        {/* Tab content fills the full content area */}
        {activeTab === 'for_you' ? (
          <SectionErrorBoundary label="ForYouTab">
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
              listTopInset={tabRowHeight} onAwayFromTop={setStripsAway}
              bottomInset={bottomInset}
              mapBottomInset={bottomInset + (detailVisible ? 0 : layoverEntryHeight)}
            />
          </SectionErrorBoundary>
        ) : (
          <SectionErrorBoundary label={`DiscoveryCategoryTab-${activeTab}`}>
            <DiscoveryCategoryTab
              key={`${audienceEpoch}-${activeTab}-${destination}-${contextMode}-${effectiveIntentMode ?? ''}-${activeFilters.sortBy ?? ''}`}
              category={activeTab}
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
              listTopInset={tabRowHeight} onAwayFromTop={setStripsAway}
              bottomInset={bottomInset}
              mapBottomInset={bottomInset + (detailVisible ? 0 : layoverEntryHeight)}
            />
          </SectionErrorBoundary>
        )}

        {/* Floating chrome: tab bar + filter panel + highlights/trending overlay.
            The height of the WHOLE stack is measured here (not just the tab row)
            so listTopInset reserves space for the expanded filter panel and the
            Featured banner too — otherwise they float over and block the list. */}
        <View
          style={styles.floatingChrome}
          pointerEvents="box-none"
          onLayout={(e) => setTabRowHeight(e.nativeEvent.layout.height)}
        >

          <View style={styles.tabRow} pointerEvents="auto">
            <ScrollView keyboardShouldPersistTaps="handled"
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.tabBar}
              contentContainerStyle={styles.tabBarContent}
            >
              {activeFilters.sortBy != null && (
                <Pressable accessibilityRole="button" accessibilityLabel={`Remove sort: ${activeFilters.sortBy != null ? (SORT_LABELS[activeFilters.sortBy] ?? activeFilters.sortBy) : ''}`}
                  style={styles.activeSortChip}
                  onPress={() => handleFiltersChange({ ...activeFilters, sortBy: null })}
                  hitSlop={6}
                >
                  <Text style={styles.activeSortChipText}>
                    {activeFilters.sortBy != null ? (SORT_LABELS[activeFilters.sortBy] ?? activeFilters.sortBy) : null}
                  </Text>
                  <Text style={styles.activeSortChipX}>✕</Text>
                </Pressable>
              )}

              {TABS.map((tab) => {
                const active = tab.key === activeTab;
                const count = categoryCounts[tab.key];
                const isEmpty = !countsLoading && count !== undefined && count === 0;
                const iconColor = active ? brand.orange : brand.secondary;
                const countSuffix = isEmpty ? (active || tab.key === 'for_you' ? '' : ' · 0') : !countsLoading && count !== undefined && count > 0 ? ` · ${count}` : ''; // an empty tab says so in words
                const showSortedIndicator = active && activeFilters.sortBy != null;
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: Boolean(active) }}
                    key={tab.key}
                    style={[styles.tab, active && styles.tabActive]}
                    onPress={() => handleTabChange(tab.key)}
                  >
                    <tab.Icon size={16} color={iconColor} />
                    <View style={styles.tabLabelColumn}>
                      <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>
                        {tab.label}{countSuffix}
                      </Text>
                      {showSortedIndicator && (
                        <Text style={styles.tabSortedLabel}>★ sorted</Text>
                      )}
                    </View>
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
                  accessibilityState={{ selected: Boolean(viewMode === 'list') }}
                  style={[styles.toggleBtn, viewMode === 'list' && styles.toggleBtnActive]} onPress={() => setViewMode('list')}>
                  <Text style={[styles.toggleBtnText, viewMode === 'list' && styles.toggleBtnTextActive]} maxFontSizeMultiplier={maxTextScale.tight}>List</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: Boolean(viewMode === 'map') }}
                  style={[styles.toggleBtn, viewMode === 'map' && styles.toggleBtnActive]} onPress={() => setViewMode('map')}>
                  <Text style={[styles.toggleBtnText, viewMode === 'map' && styles.toggleBtnTextActive]} maxFontSizeMultiplier={maxTextScale.tight}>Map</Text>
                </Pressable>
              </View>
            )}
          </View>

          {/* Expanded filter panel — always fully opaque */}
          {filtersExpanded && (
            <FormScrollView
              automaticallyAdjustKeyboardInsets
              style={[styles.filtersPanel, { maxHeight: Math.max(120, (height - insets.top - bottomInset) * 0.52) }]}
            >
              {activeFilters.sortBy != null && (
                <View style={styles.activeSortRow}>
                  <Text style={styles.activeSortLabel}>Sorted by</Text>
                  <View style={styles.activeSortChip}>
                    <Text style={styles.activeSortChipText}>
                      {SORT_LABELS[activeFilters.sortBy] ?? activeFilters.sortBy}
                    </Text>
                    <Pressable accessibilityRole="button" accessibilityLabel="Clear sort order"
                      onPress={() => handleFiltersChange({ ...activeFilters, sortBy: null })}
                      hitSlop={{ top: 17, right: 10, bottom: 17, left: 24 }}
                    >
                      <X size={10} color={brand.strong} />
                    </Pressable>
                  </View>
                </View>
              )}
              <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={styles.modeBar} contentContainerStyle={styles.modeBarContent}>
                {CONTEXT_MODES.map((m) => {
                  const active = m.key === contextMode;
                  return (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: Boolean(active) }}
                      key={m.key} style={[styles.modeChip, active && styles.modeChipActive]} onPress={() => setContextMode(m.key)}>
                      <m.Icon size={12} color={active ? brand.strong : brand.secondary} />
                      <Text style={[styles.modeChipLabel, active && styles.modeChipLabelActive]}>{m.label}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>

              {/* Sensing §8 intent modes — renders nothing unless the server reports discovery_live_rank_enabled. */}
              <DiscoveryIntentModeSelector selected={intentMode} onChange={setIntentMode} />

              {activeTab === 'for_you' && (
                <Text style={styles.categoryFilterNote}>Age, distance, hours and ratings apply to category tabs.</Text>
              )}

              <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={styles.ageFilterBar} contentContainerStyle={styles.ageFilterBarContent}>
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
                      accessibilityState={{ selected: Boolean(active) }}
                      key={opt.key}
                      style={[styles.ageChip, active && styles.ageChipActive]}
                      onPress={() => {
                        setAgeFilter(opt.key);
                        if (opt.key !== 'custom') { setCustomAgeRange({ min: null, max: null }); setDebouncedAgeRange({ min: null, max: null }); }
                      }}
                    >
                      {opt.key === 'open_to_me' && <Users size={10} color={active ? brand.strong : brand.secondary} />}
                      <Text style={[styles.ageChipLabel, active && styles.ageChipLabelActive]}>{opt.label}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>

              {ageFilter === 'custom' && (
                <View style={styles.customRangeRow}>
                  <Text style={styles.customRangeLabel}>Min age</Text>
                  <TextInput style={styles.customRangeInput} value={customAgeRange.min != null ? String(customAgeRange.min) : ''} onChangeText={(v) => setCustomAgeRange((p) => ({ ...p, min: v ? parseInt(v, 10) || null : null }))} keyboardType="number-pad" accessibilityLabel="Min age" placeholder="e.g. 18" placeholderTextColor={brand.secondary} maxLength={3} />
                  <Text style={styles.customRangeLabel}>Max age</Text>
                  <TextInput style={styles.customRangeInput} value={customAgeRange.max != null ? String(customAgeRange.max) : ''} onChangeText={(v) => setCustomAgeRange((p) => ({ ...p, max: v ? parseInt(v, 10) || null : null }))} keyboardType="number-pad" accessibilityLabel="Max age" placeholder="e.g. 35" placeholderTextColor={brand.secondary} maxLength={3} />
                </View>
              )}

              <FilterStrip
                filters={activeFilters}
                onChange={handleFiltersChange}
                hasUserLocation={hasUserLocation}
                onNearestUnavailable={handleNearestUnavailable}
                locationPermissionDenied={locationState.permissionStatus === 'denied'}
                nearestLocating={nearestLocating}
              />
              {(hasNonDefaultFilters || nearestLocating) && (
                <Pressable accessibilityRole="button" style={styles.resetFiltersBtn} onPress={handleResetFilters}>
                  <Text style={styles.resetFiltersText}>Reset filters</Text>
                </Pressable>
              )}
            </FormScrollView>
          )}

          {/* GPS-timeout inline message — shown when Nearest chip times out */}
          {nearestGpsMessage != null && (
            <View style={styles.nearestGpsMessage} pointerEvents="none">
              <Text style={styles.nearestGpsMessageText}>{nearestGpsMessage}</Text>
            </View>
          )}

          {/* Map view is the map: the banner and the strips below float over it (nothing pads a map the way
              listTopInset pads the list), so on a signed-in phone ~290pt of opaque cards covered the map and
              its controls. They stay in list view, while the filters are closed: open filters and these together left
              the list a strip of 70pt. */}
          {viewMode !== 'map' && !filtersExpanded && (<View testID="discovery-list-strips" style={stripsAway ? styles.stripsAway : null} pointerEvents={stripsAway ? 'none' : 'box-none'} accessibilityElementsHidden={stripsAway} importantForAccessibility={stripsAway ? 'no-hide-descendants' : 'auto'}>{/* once the list moves they would lie on its cards; the room above the list stays, so nothing jumps */}
          <Pressable
            style={({ pressed }) => [styles.featuredBanner, pressed && styles.pressed]}
            onPress={() => router.push('/featured' as any)}
            accessibilityRole="button"
            accessibilityLabel="Featured by Rumazi — see this week's top picks" accessibilityValue={spokenValue(featuredCount != null && `${featuredCount} pick${featuredCount === 1 ? '' : 's'} this week`)}
          >
            <View style={styles.featuredBannerLeft}>
              <Text style={styles.featuredBannerTitle} maxFontSizeMultiplier={maxTextScale.tight}>Featured by Rumazi</Text>
              <View style={styles.featuredHeading}>
                <Text style={styles.featuredBannerSub}>
                  {featuredCount != null ? `${featuredCount} pick${featuredCount === 1 ? '' : 's'} this` : 'Top picks this'}
                </Text>
                <TiltWord style={styles.featuredAccent}>week.</TiltWord>
              </View>
            </View>
            <View style={styles.perforation}>
              <View style={[styles.ticketCut, { top: -9 }]} />
              <View style={[styles.ticketCut, { bottom: -9 }]} />
            </View>
            <View style={styles.featuredBannerArrow}>
              <ArrowUpRight color={brand.ink} size={24} />
            </View>
          </Pressable>

          {/* Following highlights — float below filter panel */}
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

          <DiscoveryExploreLinks city={currentCity} onNavigate={(href) => router.push(href as never)} onLayover={() => setLayoverOpen(true)} />{/* Trending hashtags; Trails + Trending entry above (owner decision 2026-10-04) */}
          {trendingHashtags.length > 0 && (
            <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={styles.trendingBar} contentContainerStyle={styles.trendingBarContent} pointerEvents="auto">
              {trendingHashtags.map((ht) => (
                <Pressable accessibilityRole="button" key={ht.id} style={styles.trendingChip} onPress={() => router.push(`/hashtag/${ht.slug}` as any)}>
                  <Hash size={10} color={brand.strong} />
                  <Text style={styles.trendingChipText}>{ht.slug}</Text>
                  {ht.usageCount > 0 && (
                    <Text style={styles.trendingChipCount}>
                      {ht.usageCount >= 1000 ? `${(ht.usageCount / 1000).toFixed(1)}k` : String(ht.usageCount)}
                    </Text>
                  )}
                </Pressable>
              ))}
            </ScrollView>
          )}
          </View>)}

        </View>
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
          <Plane size={16} color="#fff" />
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
        onSubmitted={() => {
          setSubmitPlaceOpen(false);
          setCommunityRefreshKey((k) => k + 1);
        }}
      />
    </View>
    </SectionErrorBoundary>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: brand.paper,
  },
  pressed: { opacity: 0.8 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 22,
    paddingVertical: 12,
    gap: space.sm,
  },
  sharePlaceBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    backgroundColor: brand.dark,
  },
  headerTitle: {
    flexGrow: 1,
    color: brand.ink,
    fontSize: 29,
    lineHeight: 36,
    letterSpacing: -0.98,
    fontWeight: '800',
  },
  compactTitle: { fontSize: 26, lineHeight: 32, letterSpacing: -1 },
  placeStatus: { ...t.bodyStrong, flex: 1, color: brand.ink },
  filtersTabBtn: {
    width: 52,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filtersTabBtnBadge: {
    position: 'absolute',
    top: 3,
    right: 4,
    minWidth: 16,
    borderRadius: radius.pill,
    backgroundColor: brand.orange,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  filtersTabBtnBadgeText: {
    fontSize: 11,
    lineHeight: 16,
    fontWeight: '800',
    color: brand.ink,
  },
  tabDivider: {
    width: 1,
    height: 20,
    backgroundColor: brand.line,
  },
  filtersPanel: {
    flexGrow: 0,
    borderBottomWidth: 1,
    borderBottomColor: brand.line,
    backgroundColor: color.paperRaised,
  },
  contentArea: {
    flex: 1,
    overflow: 'hidden',
  },
  stripsAway: { opacity: 0 }, floatingChrome: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 20,
  },
  tabRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: brand.paper,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: brand.line,
  },
  tabBar: {
    flexGrow: 1,
    flexShrink: 1,
  },
  tabEdge: { width: 22, marginLeft: -22, alignSelf: 'stretch' },
  tabBarContent: {
    paddingLeft: 22,
    paddingRight: space.xl,
    gap: 20,
    alignItems: 'center',
  },
  viewToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: space.sm,
    borderRadius: radius.pill,
    backgroundColor: brand.line,
  },
  toggleBtn: {
    justifyContent: 'center',
    alignItems: 'center',
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: space.sm,
    borderRadius: radius.pill,
  },
  toggleBtnActive: { backgroundColor: brand.dark },
  toggleBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: brand.ink,
  },
  toggleBtnTextActive: { color: brand.paper },
  tab: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 54,
    gap: 5,
    paddingTop: 3,
    borderBottomWidth: 3,
    borderBottomColor: 'transparent',
  },
  tabActive: { borderBottomColor: brand.orange },
  tabLabel: {
    ...t.small,
    color: brand.secondary,
    fontWeight: '600',
  },
  tabLabelActive: {
    color: brand.dark,
    fontWeight: '800',
  },
  activeSortRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.md,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: brand.line,
  },
  activeSortLabel: {
    fontSize: 11,
    fontWeight: '500' as const,
    color: brand.secondary,
  },
  tabLabelColumn: {
    flexDirection: 'column',
    alignItems: 'flex-start',
  },
  tabSortedLabel: {
    fontSize: 9,
    fontWeight: '600',
    color: brand.strong,
    letterSpacing: 0.3,
    marginTop: -1,
  },
  modeBar: {
    flexGrow: 0,
    borderBottomWidth: 1,
    borderBottomColor: brand.line,
    backgroundColor: brand.paper,
  },
  modeBarContent: {
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    gap: space.xs,
  },
  modeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: space.sm,
    paddingVertical: 4, minHeight: 44,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: 'transparent',
    backgroundColor: brand.paper,
  },
  modeChipActive: {
    backgroundColor: color.signal + '14',
    borderColor: brand.strong + '50',
  },
  modeChipLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: brand.secondary,
  },
  modeChipLabelActive: {
    color: brand.strong,
  },
  categoryFilterNote: {
    ...t.small,
    color: brand.secondary,
    paddingHorizontal: space.md,
    paddingTop: space.sm,
  },
  ageFilterBar: {
    flexGrow: 0,
    borderBottomWidth: 1,
    borderBottomColor: brand.line,
    backgroundColor: brand.paper,
  },
  ageFilterBarContent: {
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    gap: space.xs,
  },
  ageChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: space.sm,
    paddingVertical: 4, minHeight: 44,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: 'transparent',
    backgroundColor: brand.paper,
  },
  ageChipActive: {
    backgroundColor: color.signal + '14',
    borderColor: brand.strong + '50',
  },
  ageChipLabel: {
    fontSize: 12,
    fontWeight: '600' as const,
    color: brand.secondary,
  },
  ageChipLabelActive: {
    color: brand.strong,
  },
  customRangeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    gap: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: brand.line,
    backgroundColor: brand.paper,
  },
  customRangeLabel: {
    fontSize: 12,
    color: brand.secondary,
    fontWeight: '600' as const,
  },
  customRangeInput: {
    flex: 1,
    minHeight: 44,
    borderWidth: 1,
    borderColor: brand.line,
    borderRadius: radius.sm,
    paddingHorizontal: space.sm,
    paddingVertical: 5,
    fontSize: 13,
    color: brand.ink,
    backgroundColor: brand.paper,
    textAlign: 'center',
  },
  layoverFab: {
    position: 'absolute',
    right: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: brand.dark,
    borderRadius: 24,
    paddingHorizontal: 16,
    paddingVertical: 10,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
    elevation: 6,
  },
  layoverFabText: { color: '#fff', fontWeight: '700', fontSize: 13 },

  featuredBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 104,
    marginHorizontal: 22,
    marginTop: 20,
    marginBottom: 6,
    paddingLeft: 19,
    backgroundColor: brand.orange,
    borderRadius: 18,
    overflow: 'hidden',
  },
  featuredBannerLeft: {
    flex: 1,
    gap: 6,
    paddingVertical: 20,
    marginRight: 12,
  },
  featuredBannerTitle: {
    color: brand.ink,
    textTransform: 'uppercase',
    fontSize: 10,
    lineHeight: 15,
    fontWeight: '700',
    letterSpacing: 1.4,
  },
  featuredHeading: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: 6,
  },
  featuredBannerSub: {
    fontSize: 24,
    lineHeight: 30,
    fontWeight: '700',
    letterSpacing: -0.85,
    color: brand.ink,
  },
  featuredAccent: {
    fontSize: 24,
    lineHeight: 30,
    fontWeight: '700',
    letterSpacing: -0.85,
    color: brand.ink,
  },
  perforation: {
    alignSelf: 'stretch',
    borderLeftWidth: 1,
    borderStyle: 'dashed',
    borderColor: 'rgba(0,0,0,0.36)',
  },
  ticketCut: {
    position: 'absolute', left: -icon.s18 / 2 - 0.5, width: icon.s18, height: icon.s18, borderRadius: icon.s18 / 2, backgroundColor: brand.paper,
  },
  featuredBannerArrow: {
    width: 64,
    alignItems: 'center',
    justifyContent: 'center',
  },
  trendingBar: {
    flexGrow: 0,
    flexShrink: 0,
    paddingTop: 4,
  },
  trendingBarContent: {
    paddingHorizontal: space.lg,
    paddingVertical: space.xs,
    gap: space.xs,
    flexDirection: 'row',
  },
  trendingChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: space.sm,
    paddingVertical: 5, minHeight: 44,
    borderRadius: radius.pill,
    backgroundColor: brand.strong + '12',
    borderWidth: 1,
    borderColor: brand.strong + '22',
  },
  trendingChipText: {
    ...t.small,
    color: brand.strong,
    fontWeight: '600' as const,
  },
  trendingChipCount: {
    fontSize: 10,
    color: brand.secondary,
  },
  resetFiltersBtn: {
    alignSelf: 'flex-end',
    paddingHorizontal: space.md,
    paddingVertical: space.xs, minHeight: 44, justifyContent: 'center',
  },
  resetFiltersText: {
    ...t.small,
    color: brand.secondary,
    fontSize: 11,
    textDecorationLine: 'underline' as const,
  },
  nearestGpsMessage: {
    marginHorizontal: space.lg,
    marginTop: space.xs,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.sm,
    backgroundColor: brand.secondary + '14',
    borderWidth: 1,
    borderColor: brand.secondary + '30',
  },
  nearestGpsMessageText: {
    ...t.small,
    color: brand.secondary,
    textAlign: 'center' as const,
  },
  activeSortChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: space.sm,
    paddingVertical: 5, minHeight: 44,
    borderRadius: radius.pill,
    backgroundColor: brand.strong + '14',
    borderWidth: 1,
    borderColor: brand.strong + '40',
    marginLeft: space.xs,
    flexShrink: 0,
  },
  activeSortChipText: {
    fontSize: 11,
    fontWeight: '700' as const,
    color: brand.strong,
  },
  activeSortChipX: {
    fontSize: 11,
    fontWeight: '700' as const,
    color: brand.strong,
    opacity: 0.7,
  },
  searchEntryBar: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 22,
    marginTop: 6,
    backgroundColor: color.paperRaised,
    shadowColor: '#443524', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.06, shadowRadius: 10, elevation: 2,
    borderWidth: 1,
    borderColor: brand.line,
    borderRadius: radius.pill,
  },
  searchLink: {
    flex: 1,
    minHeight: 54,
    paddingLeft: 18,
    paddingRight: space.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  searchEntryText: {
    ...t.body,
    fontSize: 14,
    color: brand.secondary,
    flex: 1,
  },
});

export default function DiscoveryHub() {
  'use no memo'; const audienceEpoch = useInputAccountEpoch(), viewer = useUnderShareSheet(currentDiscoveryScope().viewer);
  return (
    <ScreenErrorBoundary>
      <DiscoveryHubScreen key={viewer} audienceEpoch={audienceEpoch} />
    </ScreenErrorBoundary>
  );
}
