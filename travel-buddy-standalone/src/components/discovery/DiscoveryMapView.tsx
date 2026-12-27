/**
 * DiscoveryMapView — renders Discovery venue pins on a MapLibre Map.
 * Metro automatically selects DiscoveryMapView.web.tsx on web, so this file
 * is only compiled for native (iOS / Android).
 *
 * DB places (id prefixed "db/" or "comm/") are rendered as gold star pins so
 * travelers can distinguish them from OSM-sourced venues at a glance.
 *
 * A three-way segmented filter (All / Traveler Picks / Venues) floats at the
 * top of the map and re-renders visible pins without any network request.
 * The chosen filter is persisted to AsyncStorage (key: "discovery_map_filter")
 * and restored on the next mount, so power users don't have to re-tap every
 * session. Unrecognised stored values fall back to 'all' gracefully.
 */
import { EventViewport } from '../../features/eventMenu/EventMenuScrollView.tsx';
import { VisibleProjectedRecommendation } from './VisibleRecommendation.tsx';
import React, { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { View, Text, Pressable, StyleSheet } from 'react-native';
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const _ml: any = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return {}; } })();
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const { Map, Camera } = _ml as typeof import('@maplibre/maplibre-react-native');
import { Layers, MapPin, Navigation, Star, Users } from 'lucide-react-native';
import type { DiscoveryPlace } from '../../services/discovery.ts';
import {
  MAP_STYLE_URL,
  FALLBACK_MAP_STYLE_URL,
  DARK_MAP_STYLE_URL,
  PORTAVA_DARK_MAP_STYLE, portavaBaseMapStyle,
} from '../../constants/mapStyle.ts';
import type { StyleSpecification } from '@maplibre/maplibre-gl-style-spec'; import type { CameraRef } from '@maplibre/maplibre-react-native';
import { EntityMapLayers } from '../map/EntityMarkers.tsx';
import { ActivityZoneLayer } from '../map/ActivityZone.tsx';
import { CrowdFlowLayer } from '../map/CrowdFlowLine.tsx';
import { TravelerFlowLayer } from '../map/TravelerFlowLine.tsx';
import { UserPositionMarker, hasViewerPosition } from '../map/UserPositionMarker.tsx'; import { MapCredit } from '../map/MapCredit.tsx'; import { SpokenMarker } from '../map/SpokenMarker.tsx';
import type { MapObject } from '../../types/mapObjects.ts'; import { useOptionalMapStore } from '../../stores/mapStore.tsx'; import { cameraThatEndsFollowing, useMapLive, type MapLive } from '../../features/map/live/mapLivePosition.ts';
import type { MapEntity, ToggleableEntityType } from '../../types/mapTypes.ts';
import { color, space, radius, type as t, avatar, icon, dot, maxTextScale } from '../../theme/tokens.ts';
import {
  loadMapFilter,
  saveMapFilter,
  removeMapFilter,
  getCachedFilter,
  type MapFilter,
} from './discoverMapFilterStorage.ts';
import { useMapTravelers } from '../../hooks/useMapTravelers.ts'; import { useTravelersCenter } from '../../hooks/useTravelersCenter.ts';
import { TravelerClusterMarkers } from './TravelerMapLayer.tsx';
import { TravelerPreviewCard } from './TravelerPreviewCard.tsx';
import type { MapTraveler } from '../../services/mapTravelers.ts'; import { spokenValue } from '../../lib/spokenValue.ts';
export type { MapFilter } from './discoverMapFilterStorage.ts';

/** AsyncStorage key for the travelers-layer toggle ('1' on / '0' off). */
const TRAVELERS_TOGGLE_KEY = 'discovery_map_travelers';

// ── Map tile style ─────────────────────────────────────────────────────────────

// Use the SHARED style, not a local copy. constants/mapStyle.ts documents why:
// EXPO_PUBLIC_MAPTILER_KEY returns HTTP 403 on MapTiler's /styles endpoint even
// when valid for its other APIs, so the shared module returns OpenFreeMap
// Liberty unconditionally.
//
// The copy that used to live here diverged twice over: it bypassed that
// decision AND pinned `maps/streets` — the v1 style id — where the shared
// module's own re-enable instructions specify `streets-v2`. Its `else` branch
// pointed at demotiles.maplibre.org, a grey country-outline debug basemap with
// no streets, which is what a 403 actually produced on this surface.
//
// This is the flagship map (app/map/index.tsx renders this component), so it
// was the one surface not using the shared style and the one most likely to be
// judged as "the map looks broken".

// ── Types ─────────────────────────────────────────────────────────────────────

export interface DiscoveryMapViewProps { children?: React.ReactNode;
  userLat?: number | null;
  userLng?: number | null;
  fallbackLat?: number | null;
  fallbackLng?: number | null;
  fallbackZoom?: number;
  /** Full-screen browsing can begin without a destination, GPS or pins. */
  allowWorldView?: boolean;
  places: DiscoveryPlace[]; /** Places that arrive as `entities` instead; the count at the bottom includes them. */ projectedPlaces?: number;
  /** The basemap mounts independently of the place request. */
  placesLoading?: boolean;
  placesError?: string | null;
  placesPartial?: boolean;
  onRetryPlaces?: () => void;
  onSelectPlace: (place: DiscoveryPlace) => void;
  /** Pixels to shift map-overlay UI down so it clears a floating header/tab bar. */
  topInset?: number;
  /** Space occupied by tab navigation and floating actions below the map controls. */
  bottomInset?: number;
  /**
   * Optional camera ref forwarded from a parent screen (e.g. the full-screen
   * /map route) so an external Recenter button can call easeTo directly.
   * When omitted, DiscoveryMapView manages its own internal camera ref.
   * Typed by the library: as `any` it hid calls to a method that v11 dropped.
   */
  externalCameraRef?: React.RefObject<CameraRef | null>;

  // ── Entity layers ───────────────────────────────────────────────────────────
  //
  // app/map/index.tsx has passed these four since entity layers were added, but
  // this interface declared none of them, so React dropped all four on the
  // floor. Buddies, events, gems, trips, friends and passport stamps got
  // carousel cards and no pins. Declared here, they are checked.
  //
  // All optional: ForYouTab, DiscoveryCategoryTab and LayoverMapCard render
  // this component as a plain place map and pass none of them.

  /** Non-place pins — buddies, events, gems, trips, friends, passport stamps. */
  entities?: MapEntity[];
  /**
   * Which entity layers the user has switched on. 'stamps' is deliberately not
   * a ToggleableEntityType — EntityMapLayers always passes it through, because
   * passport mode is a mode rather than a layer the user toggles.
   */
  enabledEntityLayers?: ToggleableEntityType[];
  /** Tapping an entity pin. Without it the layer renders nothing — see below. */
  onSelectEntity?: (entity: MapEntity) => void;
  /**
   * §6 zone-shaped objects — activity zones, social/buddy zones, crowd flow and
   * predictions. Kept SEPARATE from `entities` because they are Level 2/3 of
   * §5's hierarchy: they render beneath every marker, do not participate in
   * §31 collision, and carry polygon/line geometry the MapEntity envelope
   * cannot express.
   */
  zoneObjects?: readonly MapObject[];
  /** Ids the projection flagged as §10 "Unusual movement". */
  anomalousFlowIds?: readonly string[];
  /**
   * The entity whose card the carousel is showing, so its pin can be drawn as
   * selected. mapStore has held this value all along and nothing on the map
   * read it, so selection was state that never became pixels.
   */
  selectedEntityId?: string | null; /** §16 Transport (census-map M122, lead ruling D-36a): restyles the dark base map to show its own transit lines and stations. Off or absent = the base map exactly as before. */ transportLayerOn?: boolean;
  /**
   * Overrides `topInset` for the filter row only.
   *
   * The /map route stacks MapTopControls above this component and passes
   * insets.top + 68 so the filter row clears it. It does NOT pass topInset —
   * that goes to MapTopControls — so without this the row renders at top: 14
   * and lands underneath the floating controls.
   */
  filterRowOffset?: number;
  /**
   * The REAL camera, reported once on mount and then whenever the map settles
   * (throttled to the same 250 ms as the internal zoom/centre tracking).
   *
   * This component has tracked its own camera zoom since the travelers layer
   * landed, but the value never left the file: no prop exposed it, so the /map
   * screen fell back to the `zoom` query param — a constant, 11 by default —
   * for §17 band culling and for the §31 collision viewport. Pinching the map
   * therefore changed which pins MapLibre drew and never changed which pins
   * Portava DECIDED to draw: at the stuck value, "individual places only from
   * district in" was evaluated at city zoom forever.
   *
   * `center` is in {lat, lng}, not MapLibre's [lng, lat], because every
   * consumer of this callback is Portava code that speaks the former.
   */
  /** Exactly where the map came to rest, every time; onCameraChange is rounded to about a kilometre and throttled. */
  onRest?: (at: { lat: number; lng: number; zoom: number }) => void;
  onCameraChange?: (camera: { zoom: number; center: { lat: number; lng: number } }, /** Only where the map is expected to open; nothing has come to rest yet. */ opening?: boolean) => void;
  /** An explicit center picker must invalidate an old target as soon as motion starts. */
  onCameraUnsettled?: () => void;
  /**
   * §30 USER_PANNED. Fired when the region change was a USER gesture, so the
   * shell can hand manual control of the camera to the state machine
   * (FREE_EXPLORE).
   *
   * GATED ON THE SDK'S `userInteraction` FLAG, and that gate is the whole point:
   * a programmatic camera move — Recenter's easeTo, a carousel swipe's easeTo, a
   * FOCUS_OBJECT snap — also fires onRegionDidChange, and reporting THOSE as
   * pans would drop the camera to FREE_EXPLORE the instant the shell tried to
   * frame something, yanking the viewport straight back out from under it (the
   * machine's D4 warns of exactly this: "an SDK-driven animation never mistakes
   * itself for a user gesture"). MapLibre reports `userInteraction: false` for
   * animated/programmatic changes, so only a real drag/pinch reaches here.
   *
   * Omitted ⇒ no pan dispatch, which every non-shell surface (ForYouTab,
   * DiscoveryCategoryTab, LayoverMapCard) wants — they have no state machine.
   */
  onUserPan?: () => void; /** "Centre on me" was tapped here; called before the map moves. */ onRecenter?: () => void;
  /**
   * §25 long-press. Fired for a press-and-hold anywhere on the base map.
   *
   * The map SDK is the only thing that can answer "where is this on the
   * ground": it owns the projection that drew the frame, so `lngLat` comes back
   * unprojected by the engine rather than recomputed from a camera value this
   * component rounds. `screenX`/`screenY` are the pixel point within this view,
   * which is what anchors the menu under the finger.
   *
   * WHAT IS UNDER THE PRESS IS NOT DECIDED HERE. This component reports the
   * point; `features/map/interaction/pressTarget.ts` decides whether an object
   * is there. That split is why the press works over zones and flows too — they
   * are style layers, not `<Marker>` views, and no per-marker `onLongPress`
   * could ever have reported one.
   *
   * Omitted ⇒ no long-press behaviour, which is what every other surface that
   * renders this map (ForYouTab, DiscoveryCategoryTab, LayoverMapCard) wants.
   *
   * TRAVELER PINS ARE DELIBERATELY NOT WIRED. They are the one marker family
   * that stands for a PERSON rather than a place, and §25's menu on one would
   * offer "Meet here" against a stranger's position — resolving somebody's
   * presence into a rendezvous point, which is the sharpening §23 exists to
   * forbid. `longPress.ts` refuses those actions for a person-bearing OBJECT;
   * a traveler pin has no MapObject, so the refusal has to be here, by not
   * reporting the press at all.
   */
  onLongPressMap?: (press: {
    lat: number;
    lng: number;
    screenX?: number; // both absent when no finger touched the map: the menu is then centred
    screenY?: number;
  }) => void;
}

// ── Category pin colours ──────────────────────────────────────────────────────

const CAT_COLOR: Record<string, string> = {
  food:        '#E76F51',
  nightlife:   '#7A4DBF',
  places:      '#3A7CA5',
  activities:  '#2A9D5C',
  events:      '#D4A017',
  beaches:     '#0096C7',
  transport:   '#888888',
  for_you:     '#4A90D9',
};

/** DB-sourced places (id starts with "db/") and community-submitted places
 * (id starts with "comm/") get a gold pin with a Star icon. */
const DB_PIN_COLOR = '#F59E0B';

function isDbPlace(id: string): boolean {
  return id.startsWith('db/') || id.startsWith('comm/');
}

// ── Legend entries — order determines display order in the panel ───────────────

const LEGEND_ENTRIES: { key: string; color: string; label: string }[] = [
  { key: 'food',       color: CAT_COLOR.food,       label: 'Food & Drink' },
  { key: 'nightlife',  color: CAT_COLOR.nightlife,  label: 'Nightlife' },
  { key: 'places',     color: CAT_COLOR.places,     label: 'Places' },
  { key: 'activities', color: CAT_COLOR.activities, label: 'Activities' },
  { key: 'events',     color: CAT_COLOR.events,     label: 'Events' },
  { key: 'beaches',    color: CAT_COLOR.beaches,    label: 'Beaches' },
  { key: 'transport',  color: CAT_COLOR.transport,  label: 'Transport' },
  { key: 'for_you',    color: CAT_COLOR.for_you,    label: 'For You' },
];

// ── Filter options + persistence ───────────────────────────────────────────────

const FILTER_OPTIONS: { key: MapFilter; label: string }[] = [
  { key: 'all',      label: 'All' },
  { key: 'traveler', label: '⭐ Picks' },
  { key: 'osm',      label: '📍 Venues' },
];

// ── Viewport helper ───────────────────────────────────────────────────────────

function computeViewport(places: DiscoveryPlace[]) {
  if (places.length === 0) return null;
  const lats = places.map((p) => p.lat!);
  const lngs = places.map((p) => p.lng!);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  const latDelta = Math.max((maxLat - minLat) * 1.5, 0.05);
  const lngDelta = Math.max((maxLng - minLng) * 1.5, 0.05);
  return {
    center: [(minLng + maxLng) / 2, (minLat + maxLat) / 2] as [number, number],
    zoom: Math.min(
      Math.log2(360 / lngDelta),
      Math.log2(180 / latDelta),
    ) - 0.5,
  };
}

// ── Component ─────────────────────────────────────────────────────────────────

export function DiscoveryMapView({
  places, projectedPlaces = 0, children, placesLoading = false, placesError, placesPartial = false, onRetryPlaces,
  onSelectPlace,
  fallbackLat,
  fallbackLng,
  fallbackZoom,
  allowWorldView = false,
  userLat,
  userLng,
  topInset = 0,
  bottomInset = 0,
  externalCameraRef,
  entities,
  zoneObjects,
  anomalousFlowIds,
  enabledEntityLayers,
  onSelectEntity,
  selectedEntityId, transportLayerOn,
  filterRowOffset,
  onCameraChange, onRest,
  onCameraUnsettled,
  onUserPan, onRecenter,
  onLongPressMap,
}: DiscoveryMapViewProps) {
  // Lazy initialiser reads the module-level memory cache synchronously so
  // remounts (e.g. Expo Router tab navigation) start with the correct filter
  // value and never flash to 'all' while waiting for AsyncStorage to resolve.
  // Style is state, not a constant, so onDidFailLoadingMap can swap to the
  // fallback exactly as MapTab, RouteMinimapView, RouteFullMapModal and
  // itinerary/MapView already do. This component had no failure handler at all,
  // so a style-load failure had nothing to recover to.
  // §4 dark-mode-first. The primary is our own style OBJECT, not a third
  // party's URL, because §4's real requirement is a relationship — the base must
  // recede BEHIND the Portava overlays — and that can only be tuned against the
  // chrome palette if we own the paint.
  //
  // The failure ladder stays DARK for as long as possible: dropping straight to
  // demotiles would put a light grey basemap under dark chrome, which reads as a
  // broken screen rather than a degraded one. Each step is taken at most once,
  // so a failing style cannot re-trigger itself forever.
  const [mapStyle, setMapStyle] = useState<string | StyleSpecification>(PORTAVA_DARK_MAP_STYLE);
  const [filter, setFilterRaw] = useState<MapFilter>(() => getCachedFilter() ?? 'all');
  const [legendOpen, setLegendOpen] = useState(false);
  const [resetToast, setResetToast] = useState(false);
  const resetToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Tracks whether onLongPress just fired so onPress can be suppressed for that gesture.
  const didLongPress = useRef(false);
  /**
   * The same guard for place pins — a §25 long press must not also select.
   *
   * Holds the pin's ID rather than a boolean: one flag shared by every pin
   * would let a long press on one pin swallow the next tap on a DIFFERENT one.
   * (Entity pins need no such care — `MarkerTouch` gives each marker its own.)
   */
  const didLongPressPin = useRef<string | null>(null);

  // Restore the last-used filter from AsyncStorage on mount.
  // Unrecognised or missing values fall back to 'all' silently.
  useEffect(() => {
    loadMapFilter(AsyncStorage).then(setFilterRaw);
  }, []);

  // Clean up the toast timer when the component unmounts.
  useEffect(() => {
    return () => {
      if (resetToastTimer.current) clearTimeout(resetToastTimer.current);
    };
  }, []);

  // Persist filter selection and update local state.
  const setFilter = (f: MapFilter) => {
    setFilterRaw(f);
    saveMapFilter(AsyncStorage, f);
  };

  // Long-pressing the active filter button resets to 'all' and clears the
  // persisted preference, giving travelers an escape hatch if they end up
  // with a filter that shows no pins in the current city.
  const handleFilterReset = () => {
    setFilterRaw('all');
    removeMapFilter(AsyncStorage); // clears cache + storage atomically
    setResetToast(true);
    if (resetToastTimer.current) clearTimeout(resetToastTimer.current);
    resetToastTimer.current = setTimeout(() => setResetToast(false), 1500);
  };

  // All places that have coordinates — used for viewport + empty-state check.
  const mappable = useMemo(
    () => places.filter((p) => p.lat != null && p.lng != null),
    [places],
  );

  // Subset of mappable based on the active filter — what actually gets pinned.
  const visiblePlaces = useMemo(() => {
    if (filter === 'traveler') return mappable.filter((p) => isDbPlace(p.id));
    if (filter === 'osm')      return mappable.filter((p) => !isDbPlace(p.id));
    return mappable;
  }, [mappable, filter]);

  const viewport = useMemo(() => computeViewport(mappable), [mappable]);

  const fallback = (fallbackLat != null && fallbackLng != null)
    ? { center: [fallbackLng, fallbackLat] as [number, number], zoom: fallbackZoom ?? 11 }
    : null;
  // The viewer's own position is the LAST viewport source, and it has to be
  // one. Without it, a viewport derived only from `places` is null whenever the
  // map has no pins on it, the component returns the "No location set" empty
  // state, and the whole canvas — including the §6 blue dot — never renders.
  // A traveller standing somewhere with nothing indexed nearby could not see
  // where they were. (census-map M43.)
  const selfViewport = hasViewerPosition(userLat, userLng)
    ? { center: [userLng as number, userLat as number] as [number, number], zoom: 14 }
    : null;
  const vp = viewport ?? fallback ?? selfViewport;
  // Give only the native camera a world overview. No artificial search origin,
  // traveler query, protected point or camera report until a real move.
  const initialView = vp ?? (allowWorldView ? { center: [0, 0] as [number, number], zoom: 1 } : null);

  const travelerCount = useMemo(() => mappable.filter((p) => isDbPlace(p.id)).length, [mappable]);
  const mapFrame = useRef<View>(null); const mapStore = useOptionalMapStore(), live = mapStore?.live ?? null; // null wherever this is not the full-screen map
  const internalCameraRef = useRef<CameraRef | null>(null);
  // Prefer the external ref forwarded from the parent screen (e.g. FullScreenMapScreen)
  // so MapTopControls can call easeTo on it. Fall back to the internal ref when
  // DiscoveryMapView is embedded without an external ref (e.g. in the Discover tab).
  const cameraRef = externalCameraRef ?? internalCameraRef;
  const hasUser = userLat != null && userLng != null;

  // ── Travelers layer (users sharing their location in discovery) ──────────
  const [travelersOn, setTravelersOnRaw] = useState(true);
  const [zoom, setZoom] = useState<number | null>(null);
  // Camera centre as the user pans, rounded to ~1km so small drags don't
  // re-render or re-trigger the fetch hook. [lng, lat] (MapLibre order).
  const [mapCenter, setMapCenter] = useState<[number, number] | null>(null);
  const zoomAt = useRef(0);
  const [selectedTraveler, setSelectedTraveler] = useState<MapTraveler | null>(null);
  const [emptyHint, setEmptyHint] = useState(false);
  const emptyHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    AsyncStorage.getItem(TRAVELERS_TOGGLE_KEY)
      .then((v) => { if (v === '0') setTravelersOnRaw(false); })
      .catch(() => {});
    return () => { if (emptyHintTimer.current) clearTimeout(emptyHintTimer.current); };
  }, []);

  const searchCenter = useTravelersCenter(mapCenter, vp?.center ?? null, userLat, userLng); // never where the phone was, once that is withdrawn
  const { travelers, loading: travelersLoading } = useMapTravelers({
    lat: searchCenter?.[1] ?? null, lng: searchCenter?.[0] ?? null,
    radiusKm: 50,
    enabled: travelersOn && !!searchCenter,
  });

  const setTravelersOn = (on: boolean) => {
    setTravelersOnRaw(on);
    if (!on) setSelectedTraveler(null);
    AsyncStorage.setItem(TRAVELERS_TOGGLE_KEY, on ? '1' : '0').catch(() => {});
    if (on) {
      // Brief "no travelers here yet" hint so an empty layer doesn't look broken.
      setEmptyHint(true);
      if (emptyHintTimer.current) clearTimeout(emptyHintTimer.current);
      emptyHintTimer.current = setTimeout(() => setEmptyHint(false), 4000);
    }
  };

  // Report the camera the map actually OPENS at, exactly once.
  //
  // Without this the parent has to guess until the user first pans, and the
  // guess drives §17 band culling — so the map would open having decided which
  // kinds are legible at a zoom it is not at. `initialViewState` below is
  // computed from the same `vp`, so this reports the truth rather than a
  // prediction. The ref guard is what keeps it to one report: `vp` is a fresh
  // object every render and `onCameraChange` may be an inline arrow, so the
  // dependency list alone would re-fire it and clobber a live zoom with the
  // mount-time one.
  const reportedInitialCamera = useRef(false);
  useEffect(() => { if (!vp && allowWorldView) reportedInitialCamera.current = true; // it opened on the world: a place known only later is not where the camera is
    if (reportedInitialCamera.current || !vp || !onCameraChange) return;
    reportedInitialCamera.current = true;
    onCameraChange({ zoom: vp.zoom, center: { lat: vp.center[1], lng: vp.center[0] } }, true);
  }, [vp, onCameraChange, allowWorldView]);

  // Throttled camera tracking (250ms): zoom feeds cluster bucketing, centre
  // feeds the travelers fetch so panning to a new city loads its travelers, and
  // onCameraChange hands both to the parent's render pipeline.
  const handleRegionChange = (e: any) => { if (typeof e?.nativeEvent?.bearing === 'number') live?.setBearing(e.nativeEvent.bearing);
    // §30 USER_PANNED — reported before (and independently of) the throttled
    // camera report: a gesture must hand the camera to the machine promptly,
    // and the machine's USER_PANNED is idempotent (a second one is a no-op), so
    // it is not worth throttling. Only a real user gesture qualifies; a
    // programmatic move carries userInteraction: false and is ignored.
    if (e?.nativeEvent?.userInteraction === true) onUserPan?.(); else if (Math.abs(e?.nativeEvent?.center?.[0]) < 0.005 && Math.abs(e.nativeEvent.center[1]) < 0.005) return; // the native map, before it stands where it was told to open
    if (!vp && !mapCenter && allowWorldView) {
      const center = e?.nativeEvent?.center;
      if (!Array.isArray(center) || !Number.isFinite(center[0]) || !Number.isFinite(center[1])
          || Math.abs(center[0]) > 180 || Math.abs(center[1]) > 90
          || !Number.isFinite(e.nativeEvent.zoom)
          || (Math.abs(center[0]) < 0.005 && Math.abs(center[1]) < 0.005)) return;
    }

    const rest = e?.nativeEvent?.center;
    if (Number.isFinite(rest?.[0]) && Number.isFinite(rest?.[1]) && Number.isFinite(e?.nativeEvent?.zoom)) onRest?.({ lat: rest[1], lng: rest[0], zoom: e.nativeEvent.zoom });

    const now = Date.now();
    // A throttled final event could leave a picker pointing at the prior area.
    // Preserve the ordinary browse throttle when no picker is open.
    if (onCameraUnsettled) {
      const center = e?.nativeEvent?.center;
      if (!Number.isFinite(e?.nativeEvent?.zoom) || !Array.isArray(center) ||
          !Number.isFinite(center[0]) || !Number.isFinite(center[1]) ||
          Math.abs(center[0]) > 180 || Math.abs(center[1]) > 90) {
        onCameraUnsettled();
        return;
      }
    } else if (now - zoomAt.current <= 250) return;
    zoomAt.current = now;
    const z = e?.nativeEvent?.zoom;
    if (typeof z === 'number') setZoom(z);
    const c = e?.nativeEvent?.center;
    let next: [number, number] | null = null;
    if (Array.isArray(c) && typeof c[0] === 'number' && typeof c[1] === 'number') {
      next = [Math.round(c[0] * 100) / 100, Math.round(c[1] * 100) / 100];
      setMapCenter((prev) =>
        prev && prev[0] === next![0] && prev[1] === next![1] ? prev : next!,
      );
    }
    // Read off the EVENT, not off the `zoom` / `mapCenter` state this handler
    // just set: those are a render behind, and the parent's §31 collision
    // viewport should not lag the camera by a frame.
    if (typeof z === 'number' && onCameraChange) {
      const centre = next ?? mapCenter ?? (vp ? vp.center : null);
      if (centre) onCameraChange({ zoom: z, center: { lat: centre[1], lng: centre[0] } });
    }
  };

  /**
   * One way out for every long press, wherever it started.
   *
   * The map's own gesture and a pin's gesture are two different touch systems
   * (see `MarkerTouch` in EntityMarkers.tsx for why a pin needs its own), and
   * they must not become two different answers. Both land here, both report a
   * point on the ground, and the screen hit-tests that point once.
   *
   * A pin therefore reports ITS OWN coordinate rather than where the finger
   * landed on it: a 32 pt pin pressed at its edge is still a press on that pin,
   * and reporting the finger's exact position would put it outside its own
   * touch radius at high zoom.
   */
  const reportLongPress = (lat: number, lng: number, x?: unknown, y?: unknown) => {
    if (!onLongPressMap) return;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    // Half a point, or none, is left out: the menu centres itself, and a 0 would put it in the corner.
    const point = typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y);
    onLongPressMap({
      lat, lng,
      ...(point ? { screenX: x, screenY: y } : {}),
    });
  };

  /**
   * §25 long-press → the screen, as a point on the ground and a point on the
   * glass.
   *
   * Read defensively and reported only when BOTH are real numbers. The event
   * shape is the SDK's (`PressEvent`: `lngLat` [lng, lat], `point` [x, y]), and
   * a half-read press would put the menu somewhere the user did not touch, or
   * open it on a coordinate off the map — worse than not opening at all,
   * because the menu names the place it is acting on.
   *
   * Note the [lng, lat] order: MapLibre's, not this codebase's. The swap
   * happens here, once, at the boundary.
   */
  const handleLongPress = (e: any) => {
    if (!onLongPressMap) return;
    const lngLat = e?.nativeEvent?.lngLat;
    const pt = e?.nativeEvent?.point;
    if (!Array.isArray(lngLat) || !Array.isArray(pt)) return;
    const [lng, lat] = lngLat;
    const [screenX, screenY] = pt;
    if (typeof lat !== 'number' || typeof lng !== 'number') return;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    reportLongPress(lat, lng, screenX, screenY);
  };

  const recenterOnMe = () => { onRecenter?.(); mapStore?.dispatchMapEvent({ type: 'RECENTER' }); // §30, as in MapTopControls: the pan is over, the camera is the machine's again
    if (hasUser && cameraRef.current) { const now = live?.get().fix;
      cameraRef.current.easeTo({
        center: now ? [now.lng, now.lat] : [userLng as number, userLat as number],
        zoom: 14,
        duration: 600,
      }); live?.follow(600); // after the move, which ends any following
    }
  };

  if (!initialView) {
    return (
      <View style={s.empty}>
        <View style={s.emptyIcon}><MapPin size={28} color={color.mute} /></View>
        <Text style={s.emptyTitle}>No location set</Text>
        <Text style={s.emptyBody}>Pick a city to see it on the map.</Text>
      </View>
    );
  }

  return (
    <View style={s.root} ref={mapFrame} collapsable={false}>
      <EventViewport viewportRef={mapFrame}>
      <Map
        style={StyleSheet.absoluteFill}
        mapStyle={mapStyle === PORTAVA_DARK_MAP_STYLE ? portavaBaseMapStyle({ transport: transportLayerOn === true }) : mapStyle} // M122: the Transport layer is base-map styling; the failure ladder below still keys on the state, so a failing transport style steps down exactly as the plain one does
        onDidFailLoadingMap={() => {
          // dark object -> verified keyless dark URL -> demotiles (last resort).
          if (mapStyle === PORTAVA_DARK_MAP_STYLE) setMapStyle(DARK_MAP_STYLE_URL);
          else if (mapStyle !== FALLBACK_MAP_STYLE_URL) setMapStyle(FALLBACK_MAP_STYLE_URL);
        }}
        logo={false}
        attribution={false} compass={!externalCameraRef} compassPosition={{ top: 14 + topInset, left: 14 }} // MapCredit names the maker; who steers the map has a button for north
        onRegionWillChange={(e) => { if (e?.nativeEvent?.userInteraction) live?.place(); onCameraUnsettled?.(); }}
        onRegionDidChange={handleRegionChange}
        onLongPress={onLongPressMap ? handleLongPress : undefined}
      >
        <MapCamera live={live} keepsToPerson={!onCameraUnsettled}
          ref={cameraRef}
          initialViewState={initialView}
        />
        {/* §6 zones and §10 flows — drawn BEFORE the markers so geography and
            aggregate state recede behind the individual objects (§5's level
            ordering, and §4's "base should visually recede"). Both components
            fail closed on their own: a zone with no qualifying confidence and a
            flow below the cohort floor render nothing. */}
        {zoneObjects && zoneObjects.length > 0 ? (
          <>
            <ActivityZoneLayer objects={zoneObjects} />
            <CrowdFlowLayer objects={zoneObjects} anomalousIds={anomalousFlowIds} />
            {/* §36 Phase 7 city→city edges. A separate layer from CrowdFlow
                because the two carry OPPOSITE structural guarantees — §10
                requires a cohort count, Phase 7 forbids one — and both fail
                closed on their own. */}
            <TravelerFlowLayer objects={zoneObjects} />
          </>
        ) : null}{children}
        {visiblePlaces.map((place) => {
          const db = isDbPlace(place.id);
          const pinBg = db ? DB_PIN_COLOR : (CAT_COLOR[place.category] ?? color.signal); const name = place.name?.trim() || 'Open place', kind = db ? 'Traveler pick' : LEGEND_ENTRIES.find((e) => e.key === place.category)?.label;
          return (
            <SpokenMarker name={name} value={kind}
              key={place.id}
              lngLat={[place.lng!, place.lat!]}
            >
              <VisibleProjectedRecommendation recommendation={place.recommendationId
                ? {item:place.recommendationItemId ?? place.id,token:place.recommendationId} : undefined}>
              <Pressable
                accessibilityRole="button" accessibilityLabel={name} accessibilityValue={spokenValue(kind)} testID={`place-pin-${place.id}`} accessibilityActions={onLongPressMap ? [{ name: 'longpress', label: 'More actions here' }] : undefined} onAccessibilityAction={({ nativeEvent }) => { if (nativeEvent.actionName === 'longpress') reportLongPress(place.lat!, place.lng!); }}
                onPress={() => {
                  // Suppress the onPress React Native fires after onLongPress —
                  // the same guard the filter row below already carries.
                  if (didLongPressPin.current === place.id) {
                    didLongPressPin.current = null;
                    return;
                  }
                  onSelectPlace(place);
                }}
                onLongPress={
                  onLongPressMap
                    ? (e) => {
                        didLongPressPin.current = place.id;
                        reportLongPress(
                          place.lat!,
                          place.lng!,
                          e.nativeEvent.pageX,
                          e.nativeEvent.pageY,
                        );
                      }
                    : undefined
                }
              >
                <View style={[s.pin, db && s.dbPin, { backgroundColor: pinBg }]}>
                  {db
                    ? <Star size={10} color="#fff" fill="#fff" />
                    : <MapPin size={10} color="#fff" />
                  }
                </View>
              </Pressable>
              </VisibleProjectedRecommendation>
            </SpokenMarker>
          );
        })}
        {/* Entity layers — buddies, events, gems, trips, friends, passport
            stamps. Rendered INSIDE <Map> because EntityMapLayers returns
            <Marker> elements, which MapLibre only positions as map children.

            onSelectEntity is required for the layer to be interactive, so it
            gates the render: pins the user cannot tap would be worse than no
            pins, because the carousel card is the only way to act on an entity.

            onPressCluster is handled here rather than plumbed up to
            app/map/index.tsx. That screen has no cluster behaviour of its own
            to contribute — the useful response is a camera zoom, and the camera
            lives in this component. Threading a prop upward just to satisfy the
            type is how the ComponentType<any> hole opened in the first place.
            The zoom step matches TravelerClusterMarkers directly below. */}
        {entities && entities.length > 0 && onSelectEntity && (
          <EntityMapLayers
            entities={entities}
            enabledLayers={enabledEntityLayers ?? []}
            zoom={zoom ?? initialView.zoom}
            onSelectEntity={onSelectEntity}
            selectedEntityId={selectedEntityId}
            onLongPressEntity={
              onLongPressMap
                ? (entity, page) => reportLongPress(entity.lat, entity.lng, page?.x, page?.y)
                : undefined
            }
            onPressCluster={(lat, lng, currentZoom) => {
              cameraRef.current?.easeTo({
                center: [lng, lat],
                zoom: Math.min(currentZoom + 1.8, 17),
                duration: 450,
              });
            }}
          />
        )}
        {travelersOn && travelers.length > 0 && (
          <TravelerClusterMarkers
            travelers={travelers}
            zoom={zoom ?? initialView.zoom}
            onPressTraveler={setSelectedTraveler}
            onPressCluster={(c) => {
              cameraRef.current?.easeTo({
                center: [c.lng, c.lat],
                zoom: Math.min((zoom ?? initialView.zoom) + 1.8, 17),
                duration: 450,
              });
            }}
          />
        )}
        {/* §6 "blue dot = current user". Mounted UNCONDITIONALLY: where the
            viewer is does not depend on how many other objects the projection
            returned, and the component fails closed on its own for a missing
            or degenerate position. (census-map M43.) */}
        <UserPositionMarker lat={userLat} lng={userLng} />
      </Map>
      </EventViewport>

      {/* ── Filter toggle ──────────────────────────────────────────────────── */}
      <View style={[s.filterRow, { top: 14 + (filterRowOffset ?? topInset) }]}>
        {FILTER_OPTIONS.map((opt) => {
          const active = filter === opt.key;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(active) }}
              key={opt.key}
              style={[s.filterBtn, active && s.filterBtnActive]}
              onPress={() => {
                // Suppress the onPress that React Native fires after onLongPress.
                if (didLongPress.current) { didLongPress.current = false; return; }
                setFilter(opt.key);
              }}
              onLongPress={active ? () => { didLongPress.current = true; handleFilterReset(); } : undefined}
              hitSlop={4}
            >
              <Text style={[s.filterBtnText, active && s.filterBtnTextActive]} maxFontSizeMultiplier={maxTextScale.tight}>
                {opt.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* ── Reset toast ────────────────────────────────────────────────────── */}
      {resetToast && (
        <View style={[s.resetToast, { top: 62 + topInset }]} pointerEvents="none">
          <Text style={s.resetToastText}>Filter reset</Text>
        </View>
      )}

      {/* ── Badge row ──────────────────────────────────────────────────────── */}
      <View testID="discovery-map-status" style={[s.badgeRow, { bottom: bottomInset + 20 }]}>
        {onCameraUnsettled ? null : <>{/* while a point is chosen, the panel for it lies over these numbers, and they showed through */}
        <View style={s.badge}>
          <MapPin size={10} color="#fff" />
          <Text style={s.badgeText}>
            {placesError ? 'Places did not load' : placesLoading ? 'Loading places…'
              : `${visiblePlaces.length + projectedPlaces} ${visiblePlaces.length + projectedPlaces === 1 ? 'place' : 'places'}${placesPartial ? ' · Some unavailable' : ''}`}
          </Text>
        </View>
        {placesError && onRetryPlaces && (
          <Pressable style={s.badge} onPress={onRetryPlaces} accessibilityRole="button" accessibilityLabel="Retry loading places">
            <Text style={s.badgeText}>Try again</Text>
          </Pressable>
        )}
        {travelerCount > 0 && filter !== 'osm' && (
          <View style={[s.badge, s.dbBadge]}>
            <Star size={10} color="#fff" fill="#fff" />
            <Text style={s.badgeText}>
              {filter === 'traveler' ? visiblePlaces.length : travelerCount}{' '}
              traveler {(filter === 'traveler' ? visiblePlaces.length : travelerCount) === 1 ? 'pick' : 'picks'}
            </Text>
          </View>
        )}
        {travelersOn && travelersLoading && (
          <View style={s.badge}>
            <Users size={10} color="#fff" />
            <Text style={s.badgeText}>Finding travelers…</Text>
          </View>
        )}
        {travelersOn && !travelersLoading && travelers.length > 0 && (
          <View style={s.badge}>
            <Users size={10} color="#fff" />
            <Text style={s.badgeText}>
              {travelers.length} {travelers.length === 1 ? 'traveler' : 'travelers'}
            </Text>
          </View>
        )}
        {travelersOn && !travelersLoading && travelers.length === 0 && emptyHint && (
          <View style={s.badge}>
            <Users size={10} color="#fff" />
            <Text style={s.badgeText}>No travelers sharing here yet</Text>
          </View>
        )}
        </>}
        <MapCredit />
      </View>

      {hasUser && (
        <Pressable accessibilityRole="button" accessibilityLabel="Center map on my location" testID="discovery-map-recenter" style={[s.recenterBtn, { bottom: bottomInset + 14 }]} onPress={recenterOnMe} hitSlop={8}>
          <Navigation size={18} color={color.signal} />
        </Pressable>
      )}

      {/* ── Legend button ───────────────────────────────────────────────────── */}
      {onCameraUnsettled ? null : <Pressable accessibilityRole="button" accessibilityLabel="Map legend" accessibilityState={{ expanded: legendOpen }}
        style={[s.legendBtn, { top: 14 + topInset }]}
        onPress={() => setLegendOpen((o) => !o)}
        hitSlop={8}
      >
        <Layers size={18} color={legendOpen ? color.signal : color.mute} />
      </Pressable>}

      {/* ── Travelers layer toggle ──────────────────────────────────────────── */}
      <Pressable accessibilityRole="button" accessibilityState={{ selected: travelersOn }}
        style={[s.travelersBtn, { top: 58 + topInset }]}
        onPress={() => setTravelersOn(!travelersOn)}
        hitSlop={8}
        accessibilityLabel={travelersOn ? 'Hide travelers on map' : 'Show travelers on map'}
      >
        <Users size={18} color={travelersOn ? color.signal : color.mute} />
      </Pressable>

      {/* ── Legend dismiss overlay + panel ──────────────────────────────────── */}
      {legendOpen && !onCameraUnsettled /* it would lie over that point */ && (
        <>
          {/* Transparent overlay — tap anywhere outside the panel to close */}
          <Pressable accessibilityRole="button" accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={() => setLegendOpen(false)} />

          <View style={[s.legendPanel, { top: 102 + topInset }]}>
            {/* Traveler picks entry listed first per spec */}
            <View style={s.legendRow}>
              <View style={[s.legendDot, { backgroundColor: DB_PIN_COLOR }]}>
                <Star size={8} color="#fff" fill="#fff" />
              </View>
              <Text style={s.legendLabel}>⭐ Traveler picks</Text>
            </View>
            <View style={s.legendRow}>
              <View style={[s.legendDot, { backgroundColor: color.deep }]}>
                <Users size={8} color="#fff" />
              </View>
              <Text style={s.legendLabel}>Travelers sharing location</Text>
            </View>
            {LEGEND_ENTRIES.map((entry) => (
              <View key={entry.key} style={s.legendRow}>
                <View style={[s.legendDot, { backgroundColor: entry.color }]} />
                <Text style={s.legendLabel}>{entry.label}</Text>
              </View>
            ))}
          </View>
        </>
      )}

      {/* ── Traveler preview card ───────────────────────────────────────────── */}
      {travelersOn && selectedTraveler && !onCameraUnsettled /* that point has to be seen */ && (
        <TravelerPreviewCard
          traveler={selectedTraveler}
          onClose={() => setSelectedTraveler(null)}
        />
      )}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

/**
 * The camera. On the full-screen map the screen gets it in a form that ends the following when the screen
 * sends the map elsewhere, and after "centre on me" it goes along with the person. `keepsToPerson` is
 * false while an area is picked by the centre of the map.
 */
function MapCamera({ live, keepsToPerson, ref, initialViewState }: {
  live: MapLive | null; keepsToPerson: boolean;
  ref: React.Ref<CameraRef | null>; initialViewState: React.ComponentProps<typeof Camera>['initialViewState'];
}) {
  const own = useRef<CameraRef | null>(null);
  useImperativeHandle<CameraRef | null, CameraRef | null>(ref, () => (own.current && live ? cameraThatEndsFollowing(own.current, live) : own.current), [live]);
  const { fix, following } = useMapLive(live);
  const lat = fix?.lat, lng = fix?.lng;
  useEffect(() => {
    if (!live || !keepsToPerson || !following || lat === undefined || lng === undefined) return;
    let later: ReturnType<typeof setTimeout> | undefined;
    const go = () => {
      const wait = live.heldFor();
      if (live.isReached(lat, lng)) return;
      if (wait > 0) later = setTimeout(go, wait);
      else { const zoom = live.takeFirstZoom(); if (zoom !== undefined) live.hold(500); own.current?.easeTo({ center: [lng, lat], ...(zoom !== undefined && { zoom }), duration: 500 }); }
    };
    go();
    return () => clearTimeout(later);
  }, [live, keepsToPerson, following, lat, lng]);
  return <Camera ref={own} initialViewState={initialViewState} />;
}

const s = StyleSheet.create({
  meDotOuter: {
    width: icon.s22, height: icon.s22,
    borderRadius: icon.s22 / 2,
    backgroundColor: 'rgba(45,127,249,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  meDot: {
    width: dot.s12,
    height: dot.s12,
    borderRadius: dot.s12 / 2,
    backgroundColor: '#2D7FF9',
    borderWidth: 2,
    borderColor: '#fff',
  },
  recenterBtn: {
    position: 'absolute',
    right: 14,
    bottom: 14,
    width: avatar.s44, height: avatar.s44,
    borderRadius: avatar.s44 / 2,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  root: {
    flex: 1,
    position: 'relative',
  },
  pin: {
    width: avatar.s30, height: avatar.s30,
    borderRadius: avatar.s30 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#fff',
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 3,
  },
  dbPin: {
    width: avatar.s34, height: avatar.s34,
    borderRadius: avatar.s34 / 2,
    borderWidth: 2.5,
    borderColor: '#fffbeb',
    shadowOpacity: 0.3,
    shadowRadius: 5,
    elevation: 5,
  },
  empty: {
    flex: 1, backgroundColor: color.paper,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    paddingHorizontal: space.xxl,
    paddingVertical: space.xxxl,
  },
  emptyIcon: {
    width: avatar.s56, height: avatar.s56,
    borderRadius: avatar.s56 / 2,
    backgroundColor: color.haze,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyTitle: {
    ...t.title,
    fontSize: 16,
    color: color.mute,
  },
  emptyBody: {
    ...t.body,
    color: color.mute,
    textAlign: 'center',
    maxWidth: 260,
  },
  filterRow: {
    position: 'absolute',
    top: 14,
    alignSelf: 'center',
    flexDirection: 'row',
    backgroundColor: 'rgba(255,255,255,0.95)',
    borderRadius: radius.pill,
    padding: 3,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 5,
    gap: 2,
  },
  filterBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: radius.pill,
  },
  filterBtnActive: {
    backgroundColor: color.signal,
  },
  filterBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: color.mute,
  },
  filterBtnTextActive: {
    color: '#fff',
  },
  badgeRow: {
    position: 'absolute',
    left: 14,
    right: 70,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    alignItems: 'center',
  },
  badge: {
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(0,0,0,0.65)',
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  dbBadge: {
    backgroundColor: 'rgba(180,120,0,0.85)',
  },
  badgeText: {
    flexShrink: 1,
    color: '#fff',
    fontSize: 12,
    fontWeight: '600',
  },
  legendBtn: {
    position: 'absolute',
    top: 14,
    right: 14,
    width: avatar.s36, height: avatar.s36,
    borderRadius: avatar.s36 / 2,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  travelersBtn: {
    position: 'absolute',
    top: 58,
    right: 14,
    width: avatar.s36, height: avatar.s36,
    borderRadius: avatar.s36 / 2,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  legendPanel: {
    position: 'absolute',
    top: 58,
    right: 14,
    backgroundColor: 'rgba(255,255,255,0.97)',
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    gap: 8,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 6,
    minWidth: 164,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  legendDot: {
    width: icon.s18, height: icon.s18,
    borderRadius: icon.s18 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.7)',
  },
  legendLabel: {
    fontSize: 12,
    fontWeight: '500',
    color: '#111827',
  },
  resetToast: {
    position: 'absolute',
    top: 62,
    alignSelf: 'center',
    backgroundColor: 'rgba(0,0,0,0.72)',
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 7,
  },
  resetToastText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '600',
  },
});
