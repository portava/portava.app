/**
 * For You tab — Compass-powered recommendations with OSM fallback.
 *
 * Primary source: Compass feed (when enabled). Falls back to OSM when
 * compassEnabled is false. Uses PlaceCard for full interaction parity.
 */
import { currentDiscoveryScope, isCurrentDiscoveryScope, onDiscoveryScopeChange } from '../../services/discoveryViewerScope.ts'; import { currentAccountKey } from '../../services/observedOwnerSnapshot.ts';
import { VisibleRecommendation } from './VisibleRecommendation.tsx'; import { useContentTiming } from '../../lib/perf/deviceTiming.ts';
import { FollowedScrollView, type OnListScroll } from './FollowedList.tsx'; import { DiscoveryNotice } from './DiscoveryNotice.tsx';
import React, { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  View, Text, ScrollView, StyleSheet, RefreshControl, Pressable,
  TextInput, Platform,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx';
import { router, useFocusEffect } from 'expo-router';
import { CloudOff, Navigation, Sparkles, X } from 'lucide-react-native';
import { TelegraphSendIcon } from '../icons/TelegraphSendIcon.tsx';
import { DiscoveryShareSheet } from '../DiscoveryShareSheet.tsx';
import type { DiscoverySharePayload } from '../DiscoveryShareSheet.tsx';
import type { DiscoveryPlace } from '../../services/discovery.ts';
import { askUntilRead } from '../../lib/askUntilRead.ts'; import { getDiscoveryPlaces, getSavedPlaceIds, getCachedDiscoveryPlaces } from '../../services/discovery.ts'; import { isPartial, listPartialNotice, listPartialEmptyTitle, LIST_PARTIAL_EMPTY_BODY } from '../../services/discoveryCoverageNotice.ts'; import { liveClaimsUnchecked, LIVE_UNCHECKED_NOTICE } from './liveUnchecked.ts';  // census-discovery §91 (A07)
import { PlaceSkeletonList } from './PlaceSkeleton.tsx';
import PlaceCard from './PlaceCard.tsx'; import { NoDestinationView } from './DiscoveryCategoryTab.tsx'; import type { Place } from '../../lib/location/placeTypes.ts';
import { PlaceDetailSheet } from './PlaceDetailSheet.tsx';
import type { RankSurface } from '../../hooks/useRankOutcome.ts';
import { DiscoveryMapView } from './DiscoveryMapView';
import { brand, corner, voice } from '../../theme/brand.ts';
import { space, type as t } from '../../theme/tokens.ts';
import { useSession } from '../../context/SessionContext.tsx';
import { useCommunityDiscovery, withdrawCommunityCards } from '../../hooks/useCommunityDiscovery.ts'; import { CardsInViewContext, useCardsInView } from '../../hooks/useCardRecheck.ts'; import { isWithdrawn, useGivenPlaceRecheck } from '../../hooks/useGivenPlaceRecheck.ts'; import { useUnderShareSheet } from '../../hooks/useUnderShareSheet.ts'; import { useReadOnReturn } from '../../hooks/useRefreshOnReturn.ts';
import { TravelerPicksSection, prefillSavedPlaceIds } from '../DiscoveryWall.tsx';
import type { RouteStopDraft } from '../RouteBuilderSheet.tsx';
import { useCompassCards, compassCardKey, compassDestinationId, compassPlaceId } from '../../hooks/compass/useCompassCards.ts';
import { useCompassFeed } from '../../hooks/compass/useCompassFeed.ts'; import { compassMapRoute } from '../../lib/compassDestination.ts'; import { normalizeLegacySourceId } from '../../features/telegraph/sharing/shareApi.ts';
import { MenuFocusScope } from '../interaction/MenuFocusScope.tsx'; import { CompassFeedbackMenu } from '../compass/CompassFeedbackMenu.tsx'; import { fromCompass, fromPlace, isHiddenCard, useHiddenChoices, type HiddenSets, type HideableCard } from '../../services/hiddenChoices.ts';
import { resolveCompassTitle } from '../../utils/compassFormat.ts';
import { CompassWhySheet } from '../compass/CompassWhySheet.tsx';
import { postCompassFrontloadEvent, postCompassContext } from '../../services/compass.ts';
import { CompassPicksSection } from '../compass/CompassPicksSection.tsx';
import { CompassTravelerRow } from '../compass/CompassTravelerRow.tsx';
import { CompassOnboardingCard } from '../compass/CompassOnboardingCard.tsx'; import { DiscoveryOutputKindsRail } from './DiscoveryOutputKindsRail.tsx';  // census-discovery §94 (DC-01): the three output kinds, behind the server's own FALSE flag
import { SectionErrorBoundary } from './SectionErrorBoundary.tsx';
import { bareId, eachPlaceOnce } from './city/cityPlaces.ts';
import { createScrollTrack, NearScreen } from './city/NearScreen.tsx';
import { CityNeighborhoods } from './city/CityNeighborhoods.tsx';
import { CityOpenNow } from './city/CityOpenNow.tsx';
import { CityToday } from './city/CityToday.tsx';
import { CityGems } from './city/CityGems.tsx';
import { CityPeople } from './city/CityBuddies.tsx';
import { CityMapPanel } from './city/CityMapPanel.tsx';
import { DiscoveryEventPostsRail } from './DiscoveryEventPostsRail.tsx'; import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx';  // census-discovery §79 — the 3455 capability read, declared on this line so the cited lines below do not move

// ── Main component ────────────────────────────────────────────────────────────

/** The question under which the numbers of the tabs were counted. Its answers hold places of every category. */
export interface CityPages {
  radiusKm: number; /** The categories whose page the last round could not read whole. It counts while the cache holds no page of it, or an old one without the places that somebody gave. */ short?: readonly string[]; /** That round still goes on. */ counting?: boolean;
  options: NonNullable<Parameters<typeof getCachedDiscoveryPlaces>[5]>; /** Asks for every page once more, or only when the last round is old. */ again?: (onlyIfOld: boolean) => void;
}

/** An event names its hall as the part of the city, so events do not tell what the parts are. */
const CITY_PAGES = ['places', 'food', 'nightlife', 'activities', 'beaches', 'transport'] as const;

interface ForYouTabProps {
  destination: string;
  onAddToPlan: (item: { id: string; name: string; category: string; address?: string | null; recommendationId?: string | null; rankSurface: RankSurface | null }) => void;
  onAddToRoute?: (draft: RouteStopDraft) => void;
  contextMode?: import('../../services/discovery.ts').DiscoveryContextMode | null;
  /**
   * Sensing §8 intent mode the user chose (census-discovery §71), sent as
   * `?intentMode=` on GET /discovery. Null / absent ⇒ not sent. The screen
   * remounts this tab when it changes (its `key`), so it is fixed per instance.
   */
  intentMode?: import('../../services/discovery.ts').DiscoveryIntentMode | null;
  lat?: number | null;
  lng?: number | null;
  userLat?: number | null;
  userLng?: number | null;
  fallbackZoom?: number;
  viewMode?: 'list' | 'map';
  sortBy?: string | null;
  /** Height of the Discover screen's floating chrome (tab bar + filters + banner) so the list starts below it. */
  listTopInset?: number; /** Told how far the list has moved, so that what Discover floats over it leaves with it. */ onListScroll?: OnListScroll;
  /** Rows of the page that stand at the top of the list and scroll with it. */ strips?: React.ReactNode;
  /** What the page has counted, so that the city sections know the places behind the numbers. A new object with every count. */
  cityPages?: CityPages;
  bottomInset?: number;
  /** Bottom chrome clearance for map controls, including the Layover entry. */
  mapBottomInset?: number;
  /** Called when the user pulls to refresh, after the re-fetch is initiated. */
  onRefresh?: () => void; /** A city chosen from the page that stands here while there is no destination. */ onPickDestination?: (place: Place) => void;
}

type ForYouItem =
  | { kind: 'osm'; place: DiscoveryPlace }
  | { kind: 'compass'; item: import('../../services/compass.ts').CompassFeedItem; place: DiscoveryPlace };

function compassItemToPlace(item: import('../../services/compass.ts').CompassFeedItem): DiscoveryPlace {
  return {
    id:           item.id,
    name:         resolveCompassTitle(item),
    category:     'for_you',
    type:         item.category ?? null,
    description:  (item.data?.description as string) ?? null,
    distanceKm:   null,
    lat:          null,
    lng:          null,
    tags:         [],
    address:      (item.data?.city as string) ?? null,
    website:      null,
    phone:        null,
    openingHours: null,
    rating:       null,
    isOpenNow:    null,
  };
}

export function ForYouTab({ destination, onAddToPlan, onAddToRoute, contextMode, intentMode, lat, lng, userLat, userLng, fallbackZoom, viewMode = 'list', sortBy, listTopInset, onListScroll, strips, cityPages, bottomInset, mapBottomInset, onRefresh, onPickDestination }: ForYouTabProps) {
  const pageOptions = { sortBy, contextMode, lat, lng, userLat: sortBy === 'nearest' ? userLat : null,
    userLng: sortBy === 'nearest' ? userLng : null };
  const { isAuthed, userId } = useSession(); const forYouPde = useFeatureFlags().isEnabled('discovery_for_you_pde_enabled') && isAuthed;  // census-discovery §79 (C32/A05), migration 3455 seeded FALSE: ON ⇒ GET /discovery's for_you page IS the one-pipeline page (Compass's gates, PDE's order, the chosen intent mode), so the Compass feed must not replace it with a second ordering that carries no mode. Unknown ⇒ off (fail-soft) = today's tab.
  // SWR: seed from in-memory client cache so second opens paint instantly.
  const [baseline, setItems]       = useState<ForYouItem[]>(() => {
    if (!destination) return [];
    const cached = getCachedDiscoveryPlaces(destination, 'for_you', 25, 1, intentMode, pageOptions);
    return cached?.places.slice(0, 15).map((p) => ({ kind: 'osm' as const, place: p })) ?? [];
  });
  const [loading, setLoading]   = useState<boolean>(() => {
    if (!destination) return false;
    return getCachedDiscoveryPlaces(destination, 'for_you', 25, 1, intentMode, pageOptions) === null;
  });
  const [refreshing, setRefreshing] = useState(false);
  const [placesError, setPlacesError] = useState<string | null>(null);
  // 'refused' is a FOURTH state and not a flavour of 'none'.
  //
  // Owner ruling, 2026-09-14: "A distinguishable response body alone is
  // insufficient if consumers still treat it as successful empty data." The
  // server marks a failed GET /discovery with `refusal`; folding that into
  // 'none' here is exactly the consumer-side collapse the sentence forbids —
  // the user is told "there is nothing in Lisbon" when the truth is "we never
  // managed to look".
  const [baselineSource, setSource] = useState<'osm' | 'none' | 'refused'>(() => ((destination ? getCachedDiscoveryPlaces(destination, 'for_you', 25, 1, intentMode, pageOptions)?.places.length ?? 0 : 0) > 0 ? 'osm' : 'none')); const [osmPartial, setOsmPartial] = useState(() => (destination ? getCachedDiscoveryPlaces(destination, 'for_you', 25, 1, intentMode, pageOptions)?.refusal?.coverage === 'partial' : false)); const [railRefreshKey, setRailRefreshKey] = useState(0); // §80 (DV-83): the OSM lane answered PARTIAL; §126: the first frame, seeded from the cache like `items` above, carries the cached page's source and coverage
  // The saved-places read is a separate surface with a separate failure: your
  // bookmarks are not the place list, and one can fail while the other works.
  const [savedIdsUnavailable, setSavedIdsUnavailable] = useState(false); const [savedIds, setSavedIds] = useState<ReadonlySet<string>>(new Set()); const [liveUnchecked, setLiveUnchecked] = useState(false);  // census-discovery §91 (A07): the GET /discovery page's "now" claims were withheld (meta.liveSafety)
  // Derive the current cards and any open sheets from the same response.
  // Keeping the place baseline separate lets a withdrawal remove Compass
  // immediately, even when an earlier places request finished second.
  const cards = useCardsInView(); const compass = useCompassFeed({ section: 'for_you', city: destination, enabled: isAuthed && !forYouPde, cards });
  const page = useCompassCards(compass, isAuthed && !forYouPde);
  const answered = useMemo(() => page.items.map(item => ({
    kind: 'compass' as const, item, place: compassItemToPlace(item),
  })), [page.items]); const personalized = useMemo(() => compass.withdrawn?.size ? answered.filter(row => !compass.withdrawn.has(row.item.id)) : answered, [answered, compass.withdrawn]); // the rows stay the same objects: a dismissal sticks to them
  const rows = personalized.length ? personalized : baseline;
  const [dismissed, setDismissed] = useState<Set<ForYouItem | string>>(new Set());
  const [more, setMore] = useState<Set<ForYouItem | string>>(new Set());
  const hidden = useHiddenChoices(); const items = useMemo(() => rows.filter(row => !dismissed.has(markKey(row)) && !isHiddenCard(hidden, row.kind === 'compass' ? fromCompass(row.item) : fromPlace(row.place))), [rows, dismissed, hidden]); useContentTiming('Discovery For You', items.length > 0);
  const sourceLabel = useRef<Text>(null); const cardKey = (row: ForYouItem) => row.kind === 'compass' ? compassCardKey(row.item, page.session) : row.place.id; const focusOrder = items.map(cardKey); const source = personalized.length ? 'compass' : baselineSource;
  const [selected, setDetail] = useState<ForYouItem | null>(null);
  const [sharing, setShareItem] = useState<ForYouItem | null>(null);
  const [explaining, setExplaining] = useState<ForYouItem | null>(null); const [failure, setFailure] = useState<{ key: ForYouItem | string; message: string; viewer: unknown } | null>(null); const clearFailure = (item: ForYouItem) => setFailure(last => last?.key === markKey(item) ? null : last); const whyOpener = useRef<RefObject<View | null> | null>(null);
  const current = (row: ForYouItem | null) => row?.kind === 'compass' && !items.includes(row) ? null : row;
  const detail = current(selected)?.place ?? null; const sheetCard = selected && detail ? cardKey(selected) : null;
  const shareItem = current(sharing);
  const whyItem = current(explaining);
  const whyId = whyItem?.kind === 'compass' ? whyItem.item.recommendationToken ?? whyItem.item.id : null;

  // Outcome attribution surface. OSM (GET /discovery) and community items have
  // impression rows under surface 'discovery'. Compass picks are served by
  // /api/compass/feed and logged under 'compass' — a surface the outcome route
  // does not accept, and Compass has its own feedback channel — so they must
  // stay silent rather than post an outcome nothing can be matched to.
  const rankSurfaceFor = (item: ForYouItem): RankSurface | null =>
    item.kind === 'compass' ? null : 'discovery';
  const detailRankSurface: RankSurface | null = selected ? rankSurfaceFor(selected) : 'discovery';

  // Compass city switcher — Compass-local context (does not update profile city)
  const [compassCity, setCompassCity]               = useState<string | null>(null);
  const [citySwitcherOpen, setCitySwitcherOpen]     = useState(false);
  const [citySwitcherInput, setCitySwitcherInput]   = useState('');

  // A corrected recommendation can share its predecessor's entity ID.
  const mark = (item: ForYouItem, action: 'dismiss' | 'restore' | 'more') => {
    if (item.kind === 'compass' && action === 'restore') sendAway(item.place.id, false); if (item.kind === 'compass' && !page.current()) return; if (item.kind === 'compass' && action === 'dismiss') sendAway(item.place.id, true);
    const write = action === 'more' ? setMore : setDismissed;
    write(previous => {
      const next = new Set([...previous].filter(key => typeof key === 'string' || rows.includes(key)));
      if (action === 'restore') next.delete(markKey(item));
      else next.add(markKey(item));
      return next;
    });
  };

  const handleCompassCityConfirm = useCallback(() => {
    const city = citySwitcherInput.trim();
    if (!city) { setCitySwitcherOpen(false); return; }
    setCompassCity(city);
    setCitySwitcherOpen(false);
    // Persist the override as a Compass context update (fire-and-forget)
    postCompassContext({ city }).catch(() => {});
  }, [citySwitcherInput]);

  // Pre-populate the module-level savedPlaceIds set so returning users see
  // filled bookmarks for places they saved in previous sessions.
  //
  // OWNER RULING, 2026-09-14: "preserve existing bookmarks on read failures".
  //
  // This line used to be `getSavedPlaceIds().then(prefillSavedPlaceIds)`, and
  // `getSavedPlaceIds` used to answer `[]` for a refused read as well as for a
  // genuinely empty one. So a server that had just said "I could not read your
  // save set" was translated, here, into a confident seeding of the bookmark
  // state with nothing — and every bookmark the user owns rendered hollow. No
  // spinner, no banner, nothing that looked wrong: the surface presented a
  // failure as a fact about the user's own library.
  //
  // The rule now is that ONLY an `ok` read may write. A refusal writes nothing,
  // so whatever the set already holds — including a good read from earlier in
  // the session — stands untouched, which is what "preserve" means.
  useEffect(() => {
    setSavedIdsUnavailable(false);
    if (!isAuthed) return;
    let cancelled = false;
    const viewer = currentDiscoveryScope().viewer;
    const stop = askUntilRead(() => getSavedPlaceIds() // until it was read: nothing else on the page asks again
      .then((res) => {
        if (cancelled || (viewer !== undefined && currentDiscoveryScope().viewer !== viewer)) return true;
        if (res.ok) {
          setSavedIdsUnavailable(false);
          prefillSavedPlaceIds(res.ids);
          setSavedIds(last => new Set([...last, ...res.ids]));
          return true;
        }
        // Signed-out is not a failure — there is no save set to have lost — so
        // it stays silent. Everything else is a read we could not make, and the
        // user is told so rather than shown an empty library.
        setSavedIdsUnavailable(res.reason !== 'signed_out'); return res.reason === 'signed_out';
      })
      .catch(() => { if (!cancelled) setSavedIdsUnavailable(true); return false; }));
    return () => { cancelled = true; stop(); };
  }, [isAuthed, userId, railRefreshKey]);

  // Post a navigation learning event when this tab comes into focus, and
  // silently background-refresh the Compass feed so data stays fresh.
  useFocusEffect(
    useCallback(() => {
      postCompassFrontloadEvent({
        eventType: 'navigation',
        screen: 'discovery_for_you',
        city: destination ?? undefined,
      }).catch(() => {});
      compass.refreshIfStale?.();
    }, [destination, compass.refreshIfStale]),
  );

  const communityRead = useCommunityDiscovery(destination ?? null, sortBy, railRefreshKey); const community = useUnderShareSheet(useMemo(() => withoutHidden(communityRead, hidden), [communityRead, hidden]));

  // The city sections: every place that this page and its numbers have loaded, once each. No read of their own.
  const [withdrawn, setWithdrawn] = useState<ReadonlySet<string>>(new Set());
  const { cityPlaces, pagesShort, leftOut } = useMemo(() => {
    const pages = cityPages && destination
      ? CITY_PAGES.map(category => pageOfAnyAge(anyAge => getCachedDiscoveryPlaces(destination, category, cityPages.radiusKm, 1, intentMode, cityPages.options, anyAge))) : [];
    const areas = new Map(community.gems.map(gem => [`comm/${gem.id}`, gem.neighborhood]));
    const given = community.places.map(place => ({ ...place, neighborhood: areas.get(place.id) || null }));
    return { cityPlaces: eachPlaceOnce(baseline.map(row => row.place), pages.flatMap(page => page?.places ?? []), given).filter(place => !isWithdrawn(place, withdrawn)), pagesShort: pages.some(page => isPartial(page?.refusal)) || CITY_PAGES.some((category, n) => (!pages[n] || pages[n].leftOut) && !!cityPages?.short?.includes(category)), leftOut: pages.some(page => page?.leftOut) };
  }, [baseline, cityPages, community, destination, intentMode, withdrawn]); const cityPartial = pagesShort || osmPartial || baselineSource === 'refused' || placesError !== null || community.incomplete || community.refused; useEffect(() => { if (leftOut) cityPages?.again?.(true); }, [leftOut]); // eslint-disable-line react-hooks/exhaustive-deps -- asked once, not after each answer: the round of a guest reads no page. DV-83 (cityPartial): one of the lists behind the city sections did not come whole
  useGivenPlaceRecheck(cards, destination ?? null, [...baseline.map(row => row.place), ...communityRead.gems, ...communityRead.picks, ...cityPlaces], (ids) => {
    setItems(prev => prev.filter(row => !isWithdrawn(row.place, ids))); withdrawCommunityCards(ids);
    setWithdrawn(last => new Set([...last, ...ids]));
  });
  /** Drawn, and reported as seen, by the list or the gems of this page. */
  const listed = useMemo(() => new Set([...baseline.map(row => row.place.id), ...community.places.map(place => place.id)]), [baseline, community.places]);
  const openCityPlace = useCallback((place: DiscoveryPlace) => setDetail({ kind: 'osm', place: place.id.startsWith('comm/') ? { ...place, id: place.id.slice(5) } : place }), []);
  const openGem = useCallback((id: string) => {
    const place = community.places.find(one => one.id === `comm/${id}`);
    if (place) openCityPlace(place);
  }, [community.places, openCityPlace]);
  const keepSaved = useCallback((id: string) => { prefillSavedPlaceIds([id]); setSavedIds(last => new Set([...last, id])); }, []);
  const [track] = useState(createScrollTrack);
  const follow = useCallback((y: number) => { track.moved(); onListScroll?.(y); }, [track, onListScroll]);

  // All OSM/Compass items + community places unified for DiscoveryMapView. A Compass pick has no position, so the places of the list stand beside the picks, each once; what was sent away or hidden stays away.
  const mapPlaces = useMemo<DiscoveryPlace[]>(() => {
    const offered = new Set(items.flatMap(row => row.kind === 'compass' ? [bareId(row.place.id)] : [])), away = new Set([...[...sentAway()].filter(id => !offered.has(id)), ...[...dismissed].flatMap(key => typeof key === 'string' ? [bareId(key)] : []), ...rows.filter(row => !items.includes(row)).map(row => bareId(row.place.id))]); const listedPlaces = baseline.filter(row => !isHiddenCard(hidden, fromPlace(row.place))).map(row => row.place);
    // Community places already in DiscoveryPlace shape; DiscoveryMapView
    // filters out those without lat/lng so nulls are safe.
    return [...items.filter(row => row.kind === 'compass').map(row => row.place), ...eachPlaceOnce(listedPlaces, community.places).filter(place => !away.has(bareId(place.id)) && !away.has(place.canonicalPlaceId ?? ''))];
  }, [rows, items, baseline, dismissed, hidden, community.places]);

  // Monotonically-increasing counter so stale async callbacks from an old
  // load() call can detect they've been superseded and bail out safely.
  const loadIdRef = React.useRef(0); const pageRequest = React.useRef<AbortController | null>(null);  // the one read this list waits for
  const [scopeRevision, setScopeRevision] = useState(0);
  const renderedScope = currentDiscoveryScope(); const account = currentAccountKey();
  useEffect(() => {
    let previous = currentDiscoveryScope();
    return onDiscoveryScopeChange(() => {
      const wasUnknown = previous.viewer === undefined; if (!wasUnknown && previous.viewer !== currentDiscoveryScope().viewer) { setDismissed(new Set()); setMore(new Set()); setFailure(null); setSavedIds(new Set()); }
      previous = currentDiscoveryScope();
      // Concurrent requests on a cold screen establish the initial viewer once.
      if (wasUnknown && previous.viewer !== undefined) return;
      loadIdRef.current++;
      setItems([]);
      setDetail(null);
      setShareItem(null);
      setExplaining(null);
      setLiveUnchecked(false);
      setScopeRevision(previous.epoch);
    });
  }, []);
  // GPS updates are relevant to the request only for Nearest sorting.
  const nearestUserLat = sortBy === 'nearest' ? userLat : null;
  const nearestUserLng = sortBy === 'nearest' ? userLng : null;

  // Always keep the ordinary place page current, including its coverage. `keep`: the rows that may stay when a return gets no answer.
  const load = useCallback(async (isRefresh = false, keep: ForYouItem[] | null = null) => {
    if (!destination) return;
    const myId = ++loadIdRef.current; pageRequest.current?.abort(); const { signal } = pageRequest.current = new AbortController();
    const stale = () => loadIdRef.current !== myId;

    if (!isRefresh) setLoading(true);
    setPlacesError(null);

    // Keep the baseline available while a separate Compass response is visible.
    const osmPromise = getDiscoveryPlaces(
      destination, 'for_you',
      { radiusKm: 25, openNow: false, minRating: null, sortBy: sortBy ?? null, ...(intentMode ? { intentMode } : {}) },
      1, contextMode, null, null, null, lat, lng, nearestUserLat, nearestUserLng, false, undefined, { signal, onScreen: true },
    );

    // Show OSM content the instant it resolves — clears skeleton immediately.
    osmPromise.then((osm) => {
      if (stale()) return;
      setPlacesError(osm.ok ? null : osm.error);
      setLoading(false);
      setRefreshing(false); if (keep?.length && (!osm.ok || osm.data.refusal?.coverage === 'nothing')) { setItems(keep); setOsmPartial(true); return; } setLiveUnchecked(osm.ok && liveClaimsUnchecked(osm.data));  // §91 (A07)
      setOsmPartial(osm.ok && osm.data.refusal?.coverage === 'partial');
      if (osm.ok && osm.data.places.length > 0) {
        setSource('osm');
        setItems(osm.data.places.slice(0, 15).map(place => ({ kind: 'osm' as const, place })));
      } else {
        // Distinguish an unreadable list from a confirmed empty destination.
        setSource(osm.ok && osm.data.refusal?.coverage === 'nothing' ? 'refused' : 'none');
        setItems([]);
      }
    }).catch(() => {
      if (!stale()) { setLoading(false); setRefreshing(false); setPlacesError('Could not load places'); if (keep) { setItems(keep); setOsmPartial(true); } }
    });

  }, [destination, isAuthed, sortBy, lat, lng, nearestUserLat, nearestUserLng, contextMode, intentMode]);

  // Reset state and start loading when destination, auth, or sort/coord changes.
  // load() identity changes when any dependency changes, so this effect fires
  // when the user switches city, logs in/out, or changes the sort filter.
  // SWR: immediately hydrate with the cache for the active destination so that
  // city switches never show content from the previous city while loading.
  useEffect(() => {
    const cachedResult = destination
      ? getCachedDiscoveryPlaces(destination, 'for_you', 25, 1, intentMode, pageOptions)
      : null;
    setItems(cachedResult?.places.slice(0, 15).map(place => ({ kind: 'osm' as const, place })) ?? []);
    if (cachedResult) setLoading(false);
    setSource(cachedResult?.places.length ? 'osm' : 'none');
    setOsmPartial(cachedResult?.refusal?.coverage === 'partial');
    void load(cachedResult !== null);
    return () => { loadIdRef.current += 1; pageRequest.current?.abort(); };
  }, [load, forYouPde, scopeRevision]); // eslint-disable-line react-hooks/exhaustive-deps
  useReadOnReturn(() => { void load(true, baseline.filter(row => nobodyGave(row.place))); }, personalized.length === 0 || viewMode === 'map', [lat, lng, nearestUserLat, nearestUserLng].some((at) => at != null)); useReadOnReturn(() => cityPages?.again?.(true), true, [lat, lng].some((at) => at != null)); // while Compass's list is the one on the screen, it asks for itself (useCompassFeed); the map draws the places of the list too
  const handleRefresh = () => {
    setRefreshing(true); setRailRefreshKey((k) => k + 1);  // census-discovery §94.10: a pull asks the Live-from-events rail again, as its refused copy promises
    load(true);
    compass.refresh?.(); cityPages?.again?.(!pagesShort); // whole pages are counted again for a pull only when they are old
    onRefresh?.();
  };

  if (!destination) return <NoDestinationView onListScroll={onListScroll} strips={strips} top={listTopInset ?? 0} bottom={mapBottomInset ?? bottomInset ?? 0} onPickPlace={(place) => onPickDestination?.(place)} userLat={userLat ?? undefined} userLng={userLng ?? undefined} />;

  if (viewMode === 'map') {
    return (
      <>
        <CardsInViewContext.Provider value={cards}><DiscoveryMapView
          key={destination}
          places={mapPlaces}
          placesLoading={loading || community.loading}
          placesError={placesError ?? (baselineSource === 'refused' || community.refused ? 'Places did not load' : null)}
          placesPartial={osmPartial || community.incomplete || community.refused}
          onRetryPlaces={handleRefresh}
          onSelectPlace={(p) => {
            // Strip "comm/" prefix so PlaceDetailSheet uses the bare UUID
            // for save/bookmark calls — the prefix only exists for map rendering.
            const id = p.id.startsWith('comm/') ? p.id.slice(5) : p.id;
            const match = id === p.id ? items.find(item => item.place.id === id) : undefined;
            if (match?.kind === 'compass' && !page.current()) return;
            if (!match || !openOwnPage(match)) setDetail(match ?? { kind: 'osm', place: id === p.id ? p : { ...p, id } });
          }}
          fallbackLat={lat}
          fallbackLng={lng}
          userLat={userLat}
          userLng={userLng}
          bottomInset={mapBottomInset ?? bottomInset ?? 0}
          fallbackZoom={fallbackZoom} topInset={listTopInset ?? 0} /* the map's filter row, legend and travelers buttons start below Discover's floating tab row instead of under it */
        /></CardsInViewContext.Provider>
        <PlaceDetailSheet
          place={detail}
          city={destination}
          visible={detail !== null}
          onClose={() => setDetail(null)}
          onAddToPlan={(p) => {
            setDetail(null);
            onAddToPlan({ id: p.id, name: p.name, category: p.category, address: p.address, recommendationId: p.recommendationId, rankSurface: detailRankSurface });
          }}
          rankSurface={detailRankSurface} saveId={saveIdOf(current(selected))} hideable={hideableOf(current(selected), communityRead)}
        />
      </>
    );
  }

  // The first load stands in the same scroll view as what it loads, so that the rows above it stay as they are.
  const firstLoad = loading && items.length === 0;
  return (
    <>
      <CardsInViewContext.Provider value={cards}><FollowedScrollView
        testID="main-scroll" onListScroll={follow}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.list, listTopInset ? { paddingTop: listTopInset + space.sm } : null]}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={brand.ink} />
        }
      >
        {strips}

        {/* ── The city: each section asks when it comes near the screen, and its failure is only its own ── */}
        <SectionErrorBoundary label="CityNeighborhoods"><CityNeighborhoods city={destination} places={cityPlaces} listed={listed} onOpen={openCityPlace} partial={cityPartial} waiting={loading || community.loading || !!cityPages?.counting} onRetry={cityPartial ? handleRefresh : undefined} /></SectionErrorBoundary>
        <NearScreen track={track} room={420}><SectionErrorBoundary label="CityOpenNow">
          <CityOpenNow city={destination} lat={lat} lng={lng} contextMode={contextMode} intentMode={intentMode} refreshKey={railRefreshKey} listed={listed} onOpen={openCityPlace} />
        </SectionErrorBoundary></NearScreen>
        {isAuthed && <NearScreen track={track} room={460}><SectionErrorBoundary label="CityToday"><CityToday city={destination} refreshKey={railRefreshKey} /></SectionErrorBoundary></NearScreen>}

        {/* The community read was refused. `useCommunityDiscovery` has always
            computed this flag (`refusal.coverage === 'nothing'`) and nothing
            read it, so the gems and picks sections simply did not render — the
            same screen a city with no traveler submissions gets. Same shape as
            the OSM lane's refused state below, deliberately: one lane going
            quiet for a reason nobody can see is the defect, whichever lane it
            is. `partial` never reaches here — the hook sets `refused` only for
            "nothing" — so real rows are never traded for this notice. */}
        {community.refused && (
          <View style={styles.communitySection}>
            <DiscoveryNotice testID="for-you-community-refused" Icon={CloudOff} title="Traveler places aren't loading right now"
              body={`We couldn't load traveler places for ${destination} just now. This is on our side, not yours. Pull to refresh.`} />
          </View>
        )}
        {community.gems.length > 0 && (
          <View style={styles.communitySection}>
            <CityGems gems={community.gems} savedIds={savedIds} onSaved={keepSaved} onOpen={openGem} onAddToRoute={onAddToRoute} />
          </View>
        )}
        {community.incomplete && !community.refused && (<View style={[styles.notice, styles.noticeBelow]} testID="for-you-community-partial"><Text style={styles.noticeText}>{listPartialNotice('traveler places')}</Text></View>)}

        {/* Compass traveler matches — people section */}
        <CompassTravelerRow city={destination} limit={6} />
        <NearScreen track={track} room={430}><SectionErrorBoundary label="CityPeople"><CityPeople city={destination} signedIn={isAuthed} refreshKey={railRefreshKey} /></SectionErrorBoundary></NearScreen>
        <SectionErrorBoundary label="CityMapPanel"><CityMapPanel city={destination} lat={lat} lng={lng} zoom={fallbackZoom} places={cityPlaces} partial={cityPartial} /></SectionErrorBoundary>

        {firstLoad ? <PlaceSkeletonList count={5} top={space.lg} /> : <>
        {/* Source label */}
        <View style={styles.sourceRow}>
          <Text ref={sourceLabel} testID="for-you-source" accessibilityRole="header" style={styles.sourceLabel}>
            {source === 'compass' ? 'Compass picks' : source === 'osm' ? (forYouPde ? 'Picked for you' : 'Popular spots') : 'For you'}
          </Text>
          {source === 'compass' ? <Text style={styles.sourceNote}>Personalised for you</Text>
            : source === 'osm' && !forYouPde && !isAuthed ? <Text style={styles.sourceNote}>Sign in for personalised picks</Text> : null}
        </View>

        {/* The saved-places read failed. Sits above the cards, because the
            bookmark icons it explains are ON those cards. Small and quiet on
            purpose: nothing was lost, one read did not come back, and whatever
            the last good read wrote is still what the cards show. */}
        {source === 'osm' && osmPartial && (<View style={styles.notice} testID="for-you-partial"><Text style={styles.noticeText}>{listPartialNotice('places')}</Text></View>)}{source === 'compass' && !!compass.data?.unreadSources?.length && (<View style={styles.notice} testID="for-you-compass-partial"><Text style={styles.noticeText}>{listPartialNotice('picks')}</Text></View>)}{savedIdsUnavailable && (
          <View style={styles.notice} testID="for-you-saved-unavailable">
            <Text style={styles.noticeText}>
              Couldn't check your saved places just now. Your saves are safe. Pull to refresh.
            </Text>
          </View>
        )}
        {liveUnchecked && items.length > 0 && !items.some((i) => i.kind === 'compass') ? <View style={styles.notice} testID="for-you-live-unchecked"><Text style={styles.noticeText}>{LIVE_UNCHECKED_NOTICE}</Text></View> : null}{/* §91 (A07): only over the GET /discovery page it describes, never over the Compass feed */}
        <MenuFocusScope order={focusOrder} fallback={sourceLabel}>{items.map((item) => {
          const isShowMore = more.has(markKey(item));
          const canAct = () => item.kind === 'compass' ? page.current() : isCurrentDiscoveryScope(renderedScope);
          return (
            <VisibleRecommendation key={item.kind+':'+cardKey(item)}
              page={item.kind === 'compass' ? page : undefined} item={item.place.id}
              token={item.kind==='osm'?item.place.recommendationId:item.item.recommendationToken??undefined}
              surface={item.kind==='osm'?'discovery':'compass'} style={isShowMore ? styles.showMoreHighlight : undefined}>
              {/* Reason banner — Compass items only */}
              {item.kind === 'compass' ? (
                <View style={styles.reasonBanner}>
                  <Sparkles size={17} strokeWidth={2.2} color={brand.strong} />
                  <Text style={styles.reasonText} numberOfLines={2}>
                    {item.item.explanationKey
                      ? 'Recommended based on your preferences'
                      : 'Personalised pick for you'}
                  </Text>
                  <CompassFeedbackMenu
                    recommendationId={item.item.recommendationToken ?? item.item.id} focusKey={cardKey(item)}
                    session={page.session}
                    servedItemId={item.item.id}
                    itemId={compassDestinationId(item.item)}
                    itemType={item.item.type}
                    category={item.item.category} hideable={fromCompass(item.item)}
                    onWhyPress={(opener) => { whyOpener.current = opener; setExplaining(item); }}
                    sectionName="for_you" onAccepted={() => clearFailure(item)} onDismiss={() => { clearFailure(item); mark(item, 'dismiss'); }}
                    onRestore={message => { setFailure({ key: markKey(item), message, viewer: account }); mark(item, 'restore'); }}
                    onTagShowMore={() => mark(item, 'more')}
                  />
                </View>
              ) : null}

              <PlaceCard
                place={item.place} saveId={saveIdOf(item)} answer={rows} sheetOpen={sheetCard === cardKey(item)}
                rankSurface={rankSurfaceFor(item)}
                onPress={() => { if (canAct() && !openOwnPage(item)) setDetail(item); }}
                onAddToPlan={() => canAct() && onAddToPlan({
                  id:       item.place.id,
                  name:     item.place.name,
                  category: item.place.category,
                  address:  item.place.address, recommendationId: item.place.recommendationId, rankSurface: rankSurfaceFor(item),
                })}
                onAddToRoute={onAddToRoute ? () => canAct() && onAddToRoute({
                  id:         `place-${item.place.id}`,
                  title:      item.place.name,
                  lat:        item.place.lat ?? null,
                  lng:        item.place.lng ?? null,
                  sourceType: 'discovery',
                  sourceId:   item.place.id,
                  category:   item.place.category ?? null,
                }) : undefined}
                share={buildSharePayload(item) === null ? undefined : <Pressable accessibilityRole="button"
                  style={({ pressed }) => [styles.shareBtn, pressed && styles.sharePressed]}
                  onPress={() => { if (canAct()) setShareItem(item); }}
                >
                  <TelegraphSendIcon size={18} color={brand.ink} />
                  <Text style={styles.shareLabel}>Send to Telegraph</Text>
                </Pressable>}
                menu={item.kind !== 'compass' && isAuthed ? (
                  <CompassFeedbackMenu
                    recommendationId={item.place.id}
                    itemType="place"
                    category={item.place.category ?? undefined} hideable={fromPlace(item.place)}
                    sectionName="for_you" onAccepted={() => clearFailure(item)} onDismiss={() => { clearFailure(item); mark(item, 'dismiss'); }}
                    onRestore={message => { setFailure({ key: markKey(item), message, viewer: account }); mark(item, 'restore'); }}
                    onTagShowMore={() => mark(item, 'more')}
                  />
                ) : undefined}
              />

              {failure?.key === markKey(item) && failure.viewer === account ? <Text style={styles.failure}>{failure.message}</Text> : null}
            </VisibleRecommendation>
          );
        })}</MenuFocusScope>

        {source === 'none' && osmPartial && (<DiscoveryNotice testID="for-you-partial-empty" Icon={CloudOff} title={listPartialEmptyTitle('places')} body={LIST_PARTIAL_EMPTY_BODY} />)}{source === 'none' && !osmPartial && (
          <DiscoveryNotice Icon={placesError ? CloudOff : Sparkles}
            title={placesError ? "Recommendations aren't loading right now" : 'No recommendations yet'}
            body={placesError ? `Couldn't load recommendations for ${destination}. Pull to refresh.`
              : isAuthed ? `Nothing is listed for ${destination} yet. You can try another city.`
              : `Sign in to get personalised picks for ${destination}.`} />
        )}

        {/* The server refused: it did not look, so it cannot say there is
            nothing. Deliberately NOT the empty state above — a person who is
            told "no recommendations yet" stops looking, and would be stopping
            on the strength of an answer nobody gave. Wording stays plain: no
            "error", no blame, and a concrete next step. */}
        {source === 'refused' && (
          <DiscoveryNotice testID="for-you-refused" Icon={CloudOff} title="Places aren't loading right now"
            body={`We couldn't load places for ${destination} just now. This is on our side, not yours. Pull to refresh.`} />
        )}

        {/* ── Compass Onboarding Card — shown once for new users ──
            Card is self-managing: it checks onboarding_completed on mount
            and hides itself when already done. Gate is auth-only. */}
        {isAuthed && <CompassOnboardingCard key={userId} />}

        {/* ── Live from events — serve point 7 (GET /discovery/feed) ── */}
        <DiscoveryEventPostsRail destination={destination} lat={lat} lng={lng} refreshKey={railRefreshKey} />{(['trails', 'shared_moments', 'emerging_discoveries'] as const).map((k) => <DiscoveryOutputKindsRail key={k} kind={k} destination={destination} enabled={isAuthed} refreshKey={railRefreshKey} />)}

        {/* ── Compass Picks section — horizontal card strip ── */}
        <CompassPicksSection
          city={destination}
          compassCity={compassCity}
          enabled={isAuthed}
          onSwitchCity={() => {
            setCitySwitcherInput(compassCity ?? destination ?? '');
            setCitySwitcherOpen(true);
          }}
        />

        {/* ── Community sections: traveler-submitted from Supabase ── */}
        {community.loading && community.gems.length === 0 && community.picks.length === 0 && (
          <View style={styles.communitySection}>
            <PlaceSkeletonList count={2} />
          </View>
        )}

        {community.picks.length > 0 && (
          <View style={styles.communitySection}>
            <TravelerPicksSection picks={community.picks} onAddToRoute={onAddToRoute} />
          </View>
        )}
        </>}
      </FollowedScrollView></CardsInViewContext.Provider>

      {/* Full-parity detail sheet (same as OSM tabs) */}
      <PlaceDetailSheet
        place={detail}
        city={destination}
        visible={detail !== null}
        onClose={() => setDetail(null)}
        onAddToPlan={(p) => {
          setDetail(null);
          onAddToPlan({ id: p.id, name: p.name, category: p.category, address: p.address, recommendationId: p.recommendationId, rankSurface: detailRankSurface });
        }}
        rankSurface={detailRankSurface} saveId={saveIdOf(current(selected))} hideable={hideableOf(current(selected), communityRead)}
      />

      {/* Discovery share sheet */}
      <DiscoveryShareSheet
        visible={shareItem !== null}
        item={shareItem ? buildSharePayload(shareItem) : null}
        onClose={() => setShareItem(null)}
      />

      {/* "Why am I seeing this?" sheet — Compass explanations */}
      <CompassWhySheet
        returnFocusRef={whyOpener.current}
        session={page.session}
        visible={whyId !== null}
        recommendationId={whyId}
        onClose={() => setExplaining(null)}
      />

      {/* ── Compass city switcher modal ── */}
      <Modal
        visible={citySwitcherOpen}
        transparent
        animationType={Platform.OS === 'android' ? 'fade' : 'slide'}
        onRequestClose={() => setCitySwitcherOpen(false)}
      >
        <KeyboardSafeScrollView style={styles.citySwitcherBackdrop}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" style={{ flex: 1 }} onPress={() => setCitySwitcherOpen(false)} />
          <View style={styles.citySwitcherSheet}>
            <View style={styles.citySwitcherHandle} />
            <Text style={styles.citySwitcherTitle}>Change Compass City</Text>
            <Text style={styles.citySwitcherSub}>
              Compass Picks will reload for this city. Your profile city stays the same.
            </Text>
            <View style={styles.citySwitcherInputRow}>
              <Navigation size={19} strokeWidth={2.2} color={brand.ink} />
              <TextInput
                style={styles.citySwitcherInput}
                value={citySwitcherInput}
                onChangeText={setCitySwitcherInput}
                placeholder="Enter a city name…" accessibilityLabel="City"
                placeholderTextColor={brand.secondary}
                autoFocus
                autoCapitalize="words"
                autoCorrect={false}
                returnKeyType="done"
                onSubmitEditing={handleCompassCityConfirm}
              />
              {citySwitcherInput.length > 0 && (
                <Pressable accessibilityRole="button" accessibilityLabel="Clear city search" onPress={() => setCitySwitcherInput('')} hitSlop={{ top: 15, right: 22, bottom: 15, left: 8 }}>
                  <X size={18} strokeWidth={2.3} color={brand.secondary} />
                </Pressable>
              )}
            </View>
            <Pressable accessibilityRole="button"
              style={[styles.citySwitcherConfirm, !citySwitcherInput.trim() && { opacity: 0.4 }]}
              onPress={handleCompassCityConfirm}
              disabled={!citySwitcherInput.trim()}
            >
              <Text style={styles.citySwitcherConfirmText}>Show Compass Picks</Text>
            </Pressable>
          </View>
        </KeyboardSafeScrollView>
      </Modal>
    </>
  );
}

/** Null when the chat could not open the item: then sharing is not offered (D35-2). */
function buildSharePayload(item: ForYouItem): DiscoverySharePayload | null {
  if (item.kind === 'compass') {
    const object = sharedObject(item.item);
    return object && {
      ...object,
      title: item.item.title ?? item.item.type,
      category: item.item.category ?? 'for_you',
      city: (item.item.data?.city as string) ?? '',
      blurb: undefined,
    };
  }
  // `db/<uuid>` may also be a community place, which the chat does not read; only
  // a row of `places` carries its own id as canonicalPlaceId.
  if (!item.place.canonicalPlaceId || normalizeLegacySourceId(item.place.id) !== item.place.canonicalPlaceId) return null;
  return {
    sourceId: item.place.id,
    sourceType: 'place',
    title: item.place.name,
    category: item.place.category ?? 'place',
    city: item.place.address ?? '',
    blurb: item.place.description ?? undefined,
  };
}

const styles = StyleSheet.create({
  list: {
    paddingTop: space.md,
    paddingBottom: 130,
  },
  communitySection: { marginTop: 44 },
  sourceRow: { gap: 3, paddingHorizontal: 20, paddingTop: 46, paddingBottom: 14 },
  sourceLabel: { ...voice.section, color: brand.ink },
  sourceNote: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  // Says why, in one line above the photograph it is about.
  reasonBanner: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, paddingBottom: 6 },
  reasonText: { flex: 1, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  shareBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, flexShrink: 1 },
  sharePressed: { opacity: 0.6 },
  failure: { marginTop: -24, marginBottom: 30, marginHorizontal: 20, fontSize: 14, lineHeight: 20, letterSpacing: -0.15, color: '#A23429' },
  shareLabel: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  showMoreHighlight: { paddingTop: 14, marginBottom: 18, backgroundColor: brand.tint },
  noticeBelow: { marginTop: 14, marginBottom: 0 },
  notice: { marginHorizontal: 16, marginBottom: 14, paddingVertical: 13, paddingHorizontal: 18, borderRadius: corner.ticket, backgroundColor: brand.tint },
  noticeText: { fontSize: 14, lineHeight: 20, letterSpacing: -0.15, color: '#5A3328' },
  // ── City switcher modal ──────────────────────────────────────────────────
  citySwitcherBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(20,20,22,0.55)',
    justifyContent: 'flex-end',
  },
  citySwitcherSheet: {
    backgroundColor: brand.paper,
    borderTopLeftRadius: corner.card,
    borderTopRightRadius: corner.card,
    paddingHorizontal: 20,
    paddingBottom: 36,
    gap: space.md,
  },
  citySwitcherHandle: { width: 40, height: 5, borderRadius: 3, backgroundColor: '#D2D3D8', alignSelf: 'center', marginTop: space.md },
  citySwitcherTitle: { ...voice.section, color: brand.ink, marginTop: 6 },
  citySwitcherSub: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.secondary },
  citySwitcherInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    minHeight: 58,
    borderRadius: 29,
    borderWidth: 2,
    borderColor: brand.ink,
    paddingHorizontal: 18,
    marginTop: 4,
  },
  citySwitcherInput: {
    flex: 1,
    ...t.body, lineHeight: undefined, minHeight: 22, fontSize: 17, fontWeight: '600', letterSpacing: -0.35,
    color: brand.ink,
    padding: 0,
  },
  citySwitcherConfirm: { minHeight: 56, borderRadius: 28, paddingVertical: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange },
  citySwitcherConfirmText: { ...voice.button, fontSize: 17, color: brand.ink },
});

export default ForYouTab;

/** What a hide sticks to. A place row is rebuilt by every page, so it is hidden by
 *  place; a corrected Compass item may reuse an ID, so it is hidden by response. */
function markKey(row: ForYouItem): ForYouItem | string {
  return row.kind === 'osm' ? row.place.id : row;
}

/** A place of the catalogue or of the map data. Any other row carries somebody's words and
 *  photo, and only an answer can tell whether that person was blocked meanwhile. */
function nobodyGave(place: DiscoveryPlace): boolean {
  return Boolean(place.canonicalPlaceId) || /^(node|way|relation)\//.test(place.id);
}

/** An event or a gem has its own page; the place sheet cannot show or save one. */
function openOwnPage(item: ForYouItem): boolean {
  if (item.kind !== 'compass' || !['event', 'hidden_gem'].includes(item.item.type)) return false;
  const route = compassMapRoute(item.item);
  if (route) router.push(route as Parameters<typeof router.push>[0]);
  return !!route;
}

/** The saves service knows a Compass place by its own id, not the served one, and
 * a pick that is not a place is not a place bookmark. Other cards: their own id. */
function saveIdOf(item: ForYouItem | null): string | null | undefined {
  return item?.kind === 'compass' ? compassPlaceId(item.item) : undefined;
}

const SHARED_AS_THEMSELVES = ['event', 'hidden_gem', 'trip', 'post'] as const;

/**
 * The chat resolves a card by its type and database id, so a pick that has both
 * is sent as that object, and any other is not offered. Not a place: its id is a
 * discovery_places id, and the chat reads places from another table.
 */
function sharedObject({ id, type }: { id: string; type: string }): Pick<DiscoverySharePayload, 'sourceId' | 'sourceType'> | null {
  const sourceId = compassDestinationId({ id, type });
  const sourceType = SHARED_AS_THEMSELVES.find((kind) => kind === type);
  return sourceType && normalizeLegacySourceId(sourceId) ? { sourceId, sourceType } : null;
}

type Community = ReturnType<typeof useCommunityDiscovery>;

/** The gems and picks of travellers that were not hidden, in the lists and on the map. */
function withoutHidden(community: Community, hidden: HiddenSets): Community {
  const gone = (one: { hideable?: HideableCard }) => isHiddenCard(hidden, one.hideable ?? {});
  const ids = new Set([...community.gems, ...community.picks].filter(gone).map((one) => `comm/${one.id}`));
  if (ids.size === 0) return community;
  return { ...community, gems: community.gems.filter((one) => !gone(one)), picks: community.picks.filter((one) => !gone(one)), places: community.places.filter((one) => !ids.has(one.id)) };
}

/** What the open sheet offers to hide. A pick of a traveller is drawn as "for you" on the map, so its own row is asked. */
function hideableOf(card: ForYouItem | null, community: Community): HideableCard | undefined {
  if (card?.kind !== 'osm') return card ? fromCompass(card.item) : undefined;
  return [...community.gems, ...community.picks].find((one) => one.id === card.place.id)?.hideable ?? fromPlace(card.place);
}

/** The picks of Compass that this account sent away since the app started. The server leaves them out of its next lists, but
 *  not out of a page that is kept here, so the map does that itself, also after the tab was left, until Compass offers one again. */
let gone: { viewer: unknown; ids: ReadonlySet<string> } = { viewer: undefined, ids: new Set() };
function sentAway(): ReadonlySet<string> {
  return gone.viewer === currentDiscoveryScope().viewer ? gone.ids : new Set();
}
function sendAway(id: string, away: boolean): void {
  const ids = new Set(sentAway());
  if (away) ids.add(bareId(id)); else ids.delete(bareId(id));
  gone = { viewer: currentDiscoveryScope().viewer, ids };
}

/** A counted page for the sections of the city. Past its four minutes it still tells of places that nobody gave. Whoever
 *  gave one may have been blocked since, so those wait for the next round, and `leftOut` says that there are some. */
function pageOfAnyAge(read: (anyAge: boolean) => ReturnType<typeof getCachedDiscoveryPlaces>) {
  const fresh = read(false), page = fresh ?? read(true);
  if (!page) return null;
  const places = fresh ? page.places : page.places.filter(nobodyGave);
  return { ...page, places, leftOut: places.length < page.places.length };
}
