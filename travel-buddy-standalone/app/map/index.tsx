/**
 * Full-screen map — shared route for Discovery, Trips, and Passport entry points.
 *
 * Query params:
 *   entityTypes — comma-separated list of layers to show (e.g. "places,travelers")
 *   lat         — initial camera latitude (city/destination)
 *   lng         — initial camera longitude
 *   zoom        — initial zoom level (default 11)
 *   title       — label shown in the top control bar
 *
 * On web, renders a static "not available" placeholder with a Back button.
 * When location permission is denied, shows an inline prompt card.
 *
 * Metro selects this file for native. The web platform fallback is handled
 * inline via Platform.OS checks so we avoid a separate .web.tsx route file.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { contributeNavigationIntent, type ProtectedCategory } from '../../src/services/mapPrivacy.ts';
import { useProtectArea } from '../../src/hooks/useProtectArea.ts'; import { ProtectAreaPanel } from '../../src/components/map/ProtectAreaPanel.tsx';
import { useIsFocused } from '@react-navigation/native';
import { useInputAccountEpoch } from '../../src/platform/input-assistance/hooks/useInputAccountEpoch.ts';
import type { CameraRef } from '@maplibre/maplibre-react-native';
import {
  View, Text, Pressable, StyleSheet, Platform, ActivityIndicator, AppState, BackHandler, AccessibilityInfo,
  useWindowDimensions, Share, Alert, Linking,
  type LayoutChangeEvent,
} from 'react-native';
import { useLocalSearchParams, useFocusEffect } from 'expo-router';
import { router } from 'expo-router'; import { RouteBackButton, returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { AlertTriangle } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stamp, Users, X as XIcon } from 'lucide-react-native'; import { MapGate, gate } from '../../src/components/map/MapGate.tsx'; import { MAP_BUTTON, MAP_COLUMN, MAP_EDGE, MAP_GAP, mapInk, mapLook } from '../../src/components/map/mapLook.ts'; import { brand } from '../../src/theme/brand.ts'; import { mapChrome } from '../../src/theme/mapChrome.ts';
import { space, radius, avatar, maxTextScale } from '../../src/theme/tokens.ts';
import { MapTopControls } from '../../src/components/map/MapTopControls.tsx';
import { MapFloatingControls } from '../../src/components/map/MapFloatingControls.tsx';
import { pruneBaseMapRegions } from '../../src/features/map/cache/offlineBaseMap.ts';
import { AskCompassBar } from '../../src/components/map/AskCompassBar.tsx';
import { useLocationContext } from '../../src/context/LocationContext.tsx';
import { getDiscoveryPlaces } from '../../src/services/discovery.ts'; import { isPartialEmpty, listPartialNotice } from '../../src/services/discoveryCoverageNotice.ts';
import type { DiscoveryPlace, DiscoveryCategory } from '../../src/services/discovery.ts';
import { getPassportMap } from '../../src/services/passportStamps.ts';
import type { PassportMapMarker } from '../../src/services/passportStamps.ts';
import { COUNTRY_CENTROIDS } from '../../src/lib/countryCentroids.ts';
import { useMapEntities } from '../../src/hooks/useMapEntities.ts';
import {
  MapFilterSheet,
  loadEnabledLayers,
} from '../../src/components/map/MapFilterSheet.tsx';
import type { MapEntity, ToggleableEntityType, PassportCountryPayload } from '../../src/types/mapTypes.ts';
import { objectOf, placeCardPayload } from '../../src/types/mapCardPayloads.ts'; import { pinObjects } from '../../src/components/map/pinName.ts';
import { MAP_LAYER_CONFIG, TOGGLEABLE_LAYERS, KIND_TO_ENTITY_TYPE, mapObjectsToEntities, compassQuestionAbout } from '../../src/types/mapTypes.ts';
import { MapCarousel } from '../../src/components/map/MapCarousel.tsx'; import { placesOnMap } from '../../src/components/discovery/mapPlacesLine.ts'; import { buddyBubbles, isProjectedPlaceEntity } from '../../src/components/map/EntityMarkers.tsx'; import { LIVE_PULSE_HEIGHT, PIN_ACTIONS_HEIGHT, MAP_STATUS_ROOM, mapBottomLayout, shelfParts, TIME_MACHINE_HEIGHT } from '../../src/components/map/mapBottomLayout.ts'; import { fromMapObject, fromPlace, hiddenNow, leaveHidden, NOTHING_HIDDEN, savedChoices, useHiddenChoices, type HiddenSets } from '../../src/services/hiddenChoices.ts';
import type { MapCarouselRef } from '../../src/components/map/MapCarousel.tsx';
import { MapStoreProvider, useMapStore, deriveMapCapabilities } from '../../src/stores/mapStore.tsx';
import {
  crowdFlowObjectCount as countServedCrowdFlow,
  temporalProducerReachable,
} from '../../src/features/map/state/mapMachine.ts';
import { useTemporalProducerProbe } from '../../src/hooks/useTemporalProducerProbe.ts';
import { resolveBack } from '../../src/features/map/state/mapMachine.ts';
import { activeIntent } from '../../src/features/map/intent/intentModel.ts';
import {
  pulseQueryForMap,
  reconcileOrDrop,
  type MapMode,
  type PulseIntelItem,
} from '../../src/features/map/pulse/pulseMapBridge.ts';
import { detectArrivalPick } from '../../src/features/map/arrival/arrivalPromptModel.ts';
import { NOW_OFFSET, offsetLabel } from '../../src/features/map/time/timeMachine.ts';
import { IntentSheet } from '../../src/components/map/IntentSheet.tsx';
import { LayersSheet, loadLayerPreferences } from '../../src/components/map/LayersSheet.tsx';
import { LivePlaceSheet } from '../../src/components/map/LivePlaceSheet.tsx';
import { WhyShownSheet } from '../../src/components/map/WhyShownSheet.tsx';
import { MapContributionSheet } from '../../src/components/map/MapContributionSheet.tsx'; import { usePhotoEvidenceCoverage } from '../../src/hooks/usePhotoEvidenceCoverage.ts';
import { MapBottomActions } from '../../src/components/map/MapBottomActions.tsx';
import { LivePulseCard } from '../../src/components/map/LivePulseCard.tsx';
import { MapHeader, mapHeaderStackOffset } from '../../src/components/map/MapHeader.tsx';
import { MapFilterChips, MAP_FILTER_CHIPS_HEIGHT } from '../../src/components/map/MapFilterChips.tsx';
import { homeVisibleObjects, homeChipCounts, matchesHomeFilter } from '../../src/features/map/home/homeFilters.ts';
import { useLivePulse } from '../../src/hooks/useLivePulse.ts';
import { OptimizeTodaySheet } from '../../src/components/map/OptimizeTodaySheet.tsx';
import {
  tripToMapObjects,
  optimizeToday,
  dismissProposal,
  type TripStop,
  type OptimizeProposal,
} from '../../src/features/trips/map/tripMapModel.ts';
import {
  composeTripMap,
  composeCrewPositions,
  persistOptimizeAcceptance,
  type ComposedTripMap,
} from '../../src/features/trips/map/tripMapSources.ts'; import { useTripLayoverPins } from '../../src/features/trips/map/useTripLayoverPins.ts'; import { layoverMarker } from '../../src/features/trips/map/tripLayoverPoints.ts'; // TR425: the viewer's own layover, at its airport
import { fetchTripPlanMap, reorderPlanItems, createPlanItem } from '../../src/features/trips/planning/tripPlan.ts';
import { listSaved } from '../../src/services/discoveryBookmarks.ts';
import { useTripCrewMap } from '../../src/hooks/useTripCrewMap.ts';
import { fetchTripRoutePlan } from '../../src/services/routePlan.ts';
import { getActiveSession } from '../../src/services/safeReturn.ts';
import { fetchCompassRecommendations } from '../../src/services/compass.ts';
import { useMediaPicker } from '../../src/hooks/useMediaPicker.ts';
import type { MapMediaAsset } from '../../src/features/map/truth/contributionFlow.ts';
import type { MediaKind } from '../../src/features/map/truth/liveTruth.ts';
import { openInMaps } from '../../src/lib/openInMaps.ts';
import { centroidOf } from '../../src/types/mapObjects.ts';
import { centreForPin, pinIsCovered, type PinRoom } from '../../src/features/map/render/pinRoom.ts'; import { MapSearchSheet } from '../../src/components/map/MapSearchSheet.tsx'; import { flyToCompassQuery } from '../../src/services/mapCompassCommands.ts'; import { useMapToLatePlace } from '../../src/hooks/useMapToLatePlace.ts'; import { useMapCity, wideFound, type FoundPlace } from '../../src/hooks/useMapCity.ts'; import { MapCityPicker } from '../../src/components/map/MapCityPicker.tsx';
import { MeetHereSheet } from '../../src/components/map/MeetHereSheet.tsx';
import { LocateFriendsPanel } from '../../src/components/map/LocateFriendsPanel.tsx';
import {
  startLocateFriendsSession,
  publishManualCheckpoint,
  sharePermittedLocation,
  LOCATE_FRIENDS_PUBLISH_INTERVAL_MS,
} from '../../src/services/locateFriends.ts';
import {
  DEFAULT_LOCATE_FRIENDS_TTL_MINUTES,
  LOCATE_FRIENDS_TTL_OPTIONS,
  isTtlWithinBound,
} from '../../src/features/map/presence/locateFriendsTtl.ts';
import { useSession } from '../../src/context/SessionContext.tsx';
import { proposeMeetHere, type MeetTarget } from '../../src/features/map/meet/meetHereModel.ts';
import { countBucket, durationBucketMs } from '../../src/features/map/telemetry/mapTelemetry.ts';
import { deriveMapEntryPoint } from '../../src/features/map/telemetry/mapTelemetry.ts';
import { whyShownOpenedPayload } from '../../src/features/map/telemetry/whyShownOpened.ts';
import { firstParam } from '../../src/lib/routeParams.ts';
import type { MapEntryPoint } from '../../src/features/map/telemetry/mapTelemetry.ts';
import { MapLongPressMenu } from '../../src/components/map/MapLongPressMenu.tsx';
import {
  coordinateTarget,
  objectTarget,
  coordinateOf,
  describeTarget,
  resolveShareBound,
  type LongPressTarget,
} from '../../src/features/map/interaction/longPress.ts';
import { longPressTargetAt } from '../../src/features/map/interaction/pressTarget.ts';
import { TimeMachineControl } from '../../src/components/map/TimeMachineControl.tsx';
import {
  EMPTY_LAYER_PREFERENCES,
  DEFAULT_LAYER_CONTEXT,
  isAlwaysOnLayer, resolveLayers,
  layerForKind,
  type LayerPreferences,
  type MapLayerId,
  type ToggleableLayerId,
} from '../../src/features/map/layers/layerModel.ts';
import {
  bindMapTelemetryOwner,
  captureMapTelemetryOwner,
  createFetchTelemetryTransport,
  describeMapObject,
  emitMapEvent,
  endMapSession,
  notifyMapAppStateChange,
  setMapTelemetryTransport,
  subscribeMapTelemetryOwner,
} from '../../src/features/map/telemetry/mapTelemetry.ts';
import { freshToken } from '../../src/services/apiToken.ts';
import { onAuthChange } from '../../src/services/auth.ts';
import {
  MAP_OBJECT_KINDS,
  precisionRank,
  type MapObject,
  type MapObjectKind,
  type MapAction,
} from '../../src/types/mapObjects.ts';
import { mapPinShare } from '../../src/services/shareAdapters.ts'; import { withLink } from '../../src/lib/shareLink.ts';
import { rsvpEvent } from '../../src/services/events.ts';
import { openDirectThread } from '../../src/services/messaging.ts'; import { chatNotOpened } from '../../src/features/telegraph/sharing/chatNotOpened.ts'; import { forThisAccount } from '../../src/services/forThisAccount.ts';
import { followUser } from '../../src/services/follows.ts';
import { blockUser } from '../../src/services/blocks.ts';
import type { ModerationSubjectType } from '../../src/services/moderation.ts';
import { ReportSheet } from '../../src/components/ReportSheet.tsx';
import { TripWishlistPicker } from '../../src/components/discovery/TripWishlistPicker.tsx';
import type { AddToTripPayload } from '../../src/components/discovery/TripWishlistPicker.tsx'; import { tripPlaceIds } from '../../src/lib/tripPlaceId.ts';
import {
  prepareForRender,
  zoomRenderBand,
  isKindVisibleAtBand,
  compassRecommendationIdsOf, type ScreenViewport,
} from '../../src/features/map/render/collision.ts';
import { filterByLayers } from '../../src/features/map/layers/layerModel.ts';
import { isZoneKind } from '../../src/features/map/render/zoneStyle.ts';
import {
  selectCompassPicks, offeredLikeAPick,
  toMapObjects as compassPicksToMapObjects,
  type CompassMapCandidate, COMPASS_MAP_MAX_PICKS,
} from '../../src/features/map/compass/compassMapModel.ts'; import { answerLabel, isArea, isTown, nothingFound, picksOfRound, placeToLookUp, type CompassAnswer } from '../../src/features/map/compass/compassAnswer.ts'; import { legacyToPlace } from '../../src/lib/location/placeTypes.ts';
import { toTemporalObjects, offsetsEqual } from '../../src/features/map/time/timeMachine.ts';
import { buildTemporalView } from '../../src/features/map/time/temporalView.ts';
import { useTemporalEntities } from '../../src/hooks/useTemporalEntities.ts';
import type { DiscoveryMapViewProps } from '../../src/components/discovery/DiscoveryMapView.tsx';
import { useFeatureFlags } from '../../src/context/FeatureFlagsContext.tsx'; import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx'; import { errorCopy } from '../../src/lib/errorCopy.ts'; import { spokenValue } from '../../src/lib/spokenValue.ts';
import { webState } from '../../src/lib/spokenOnWeb.ts';

// ── Lazy-load native map component only on native ─────────────────────────────
// This avoids importing MapLibre on web where it would crash.

// `import type` is erased at compile time — it emits no require, so naming the
// props type here does NOT pull MapLibre into the web bundle. That is what lets
// this be typed properly instead of `any`.
//
// It was `React.ComponentType<any>`, and `any` silently ate four real props:
// entities, enabledEntityLayers, onSelectEntity and filterRowOffset were passed
// below and dropped, because DiscoveryMapViewProps declared none of them and
// `any` accepts anything. With the real props type, TypeScript checks this JSX.
let DiscoveryMapView: React.ComponentType<DiscoveryMapViewProps> | null = null;
if (Platform.OS !== 'web') {
  // Safe: this branch is never executed on web (tree-shaken by Metro).
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  DiscoveryMapView = (
    require('../../src/components/discovery/DiscoveryMapView') as {
      DiscoveryMapView: React.ComponentType<DiscoveryMapViewProps>;
    }
  ).DiscoveryMapView;
}

// ── Passport helpers ──────────────────────────────────────────────────────────

/**
 * Collapse city-level passport markers into one country-centroid entity per
 * visited country.  Markers without a known centroid are silently skipped.
 */
function buildPassportEntities(
  markers: PassportMapMarker[],
): MapEntity<PassportCountryPayload>[] {
  // Group by country: accumulate stamp count + unique city list.
  const byCountry = new Map<string, { stampCount: number; cities: Set<string> }>();
  for (const m of markers) {
    if (!m.country) continue;
    if (!byCountry.has(m.country)) {
      byCountry.set(m.country, { stampCount: 0, cities: new Set() });
    }
    const entry = byCountry.get(m.country)!;
    entry.stampCount += m.stampCount;
    if (m.city) entry.cities.add(m.city);
  }

  const entities: MapEntity<PassportCountryPayload>[] = [];
  for (const [country, data] of byCountry.entries()) {
    const centroid = COUNTRY_CENTROIDS[country];
    if (!centroid) continue; // skip unknown countries
    entities.push({
      id: `stamp:${country}`,
      type: 'stamps',
      lat: centroid[0],
      lng: centroid[1],
      payload: {
        country,
        stampCount: data.stampCount,
        cities: Array.from(data.cities),
      },
    });
  }
  return entities;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Haversine distance in km between two lat/lng pairs. */
function haversineKm(
  lat1: number, lng1: number,
  lat2: number, lng2: number,
): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Camera zoom per entity type. */
/**
 * The legacy Discovery place list while the PROJECTED path is live. Module-level
 * so it is referentially stable: `placeEntities` and DiscoveryMapView's viewport
 * fit both key on it.
 */
const EMPTY_PLACES: DiscoveryPlace[] = []; const NO_ENTITIES: MapEntity[] = [];

function zoomForEntity(type: MapEntity['type']): number {
  if (type === 'trips') return 10;
  if (type === 'gems' || type === 'places') return 15;
  return 14; // buddies, events, friends, travelers
}

/** Parse a query param string to a finite number, or return null. */
function parseCoord(v: string | string[] | undefined): number | null {
  const raw = Array.isArray(v) ? v[0] : v;
  if (!raw || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.trim())) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function mapPoint(lat?: number | null, lng?: number | null) {
  return lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng)
    && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

function parseZoom(v: string | string[] | undefined): number {
  const n = parseCoord(v);
  return n != null ? Math.max(1, Math.min(22, n)) : 11;
}

// ── §16 layers ↔ the legacy layer toggle ──────────────────────────────────────

/**
 * Which §16 layers a legacy `MapFilterSheet` toggle speaks for.
 *
 * DERIVED from the two canonical tables (`KIND_TO_ENTITY_TYPE` maps a contract
 * kind to its legacy layer; `layerForKind` maps the same kind to its §16 layer)
 * rather than written out, because a third hand-maintained vocabulary of the
 * same twelve ids is exactly how one of them silently loses a layer. A kind
 * added to the contract flows through here automatically.
 *
 * `safety` is skipped: §5/§24 make it always-on, and it is not expressible as a
 * user choice.
 */
const LAYERS_FOR_LEGACY_TOGGLE: Record<ToggleableEntityType, ToggleableLayerId[]> = (() => {
  const out = {} as Record<ToggleableEntityType, ToggleableLayerId[]>;
  for (const legacy of TOGGLEABLE_LAYERS) out[legacy] = [];
  for (const kind of MAP_OBJECT_KINDS) {
    const legacy = KIND_TO_ENTITY_TYPE[kind];
    if (!(TOGGLEABLE_LAYERS as readonly string[]).includes(legacy)) continue;
    const layer: MapLayerId = layerForKind(kind);
    if (isAlwaysOnLayer(layer)) continue;
    const bucket = out[legacy as ToggleableEntityType];
    if (!bucket.includes(layer)) bucket.push(layer);
  }
  return out;
})();

/**
 * The bare id behind a projected object id (`event:abc` -> `abc`).
 *
 * Every projector — client and server — prefixes with its own slug, and the
 * services that act on an object (RSVP, save) want the canonical row id. Same
 * rule the Compass candidate mapping below already used; stated once.
 */
function rawObjectId(id: string): string {
  const at = id.indexOf(':');
  return at >= 0 ? id.slice(at + 1) : id;
}

/**
 * §25 `save` — the same `AddToTripPayload` shape `MapEntityActionRow` builds,
 * from a `MapObject` instead of the legacy envelope, so both surfaces hand
 * `TripWishlistPicker` the same thing.
 *
 * The privacy rule that file's header states is honoured here rather than
 * re-derived: coordinates are carried ONLY at `place_level` or better. An
 * approximate zone contributes its name and nothing else, so saving a "roughly
 * around here" object cannot quietly persist a precise point nobody published.
 */
function savePayloadForObject(obj: MapObject): AddToTripPayload {
  const c = centroidOf(obj.geometry);
  const precise = precisionRank(obj.privacyClass) >= precisionRank('place_level');
  // A place is saved under its Discovery-SERVED id (`db/<id>`), never the bare id: that files it
  // twice. A Compass pick has no card payload. The trip map (`role`) draws every saved idea as a
  // place, an event or gem too, so there the id stays as it is.
  const [servedId, ...formerIds] = (obj.payload as { role?: unknown } | undefined)?.role ? [null] : tripPlaceIds(obj.id);
  const placeSaveId = placeCardPayload(obj)?.discoveryId ?? (formerIds.length ? servedId : null);
  return {
    id: placeSaveId ?? rawObjectId(obj.id),
    name: obj.title,
    category: obj.kind === 'hidden_gem' ? 'hidden_gem' : KIND_TO_ENTITY_TYPE[obj.kind], ...(obj.kind === 'hidden_gem' ? { type: 'hidden_gem' } : {}),
    lat: precise ? (c?.lat ?? null) : null,
    lng: precise ? (c?.lng ?? null) : null,
  };
}

/**
 * §8/§25 `share`. Same text and same address helper `MapEntityActionRow`
 * uses, so a link shared from the map sheet and one shared from a carousel card
 * are byte-identical rather than two builders drifting apart.
 */
async function shareMapObject(obj: MapObject): Promise<void> {
  const pin = mapPinShare(obj.title, obj.interaction?.detailRoute, obj.payload);
  if (!pin) return;
  try {
    await Share.share(
      withLink(pin.text, pin.url),
    );
  } catch {
    // Cancelled, or sharing unavailable — silent, exactly as the action row.
  }
}

/**
 * §25 `join`.
 *
 * There IS a real implementation: joining is an event RSVP, and `event` is the
 * only kind `clientProjection` offers the action on. So it is wired to
 * `rsvpEvent` rather than dropped — but ONLY for events, because for anything
 * else "join" has no meaning and a button that reports success against nothing
 * would be worse than one that is not offered.
 *
 * §35 `plan_joined` fires on the CONFIRMED branch alone — a waitlist placement
 * is not a join. This screen is the SECOND producer of that event
 * (`MapEntityActionRow` is the first), which `mapTelemetryCardinality`'s
 * allow-list permits with a stated reason: one join, two surfaces — the
 * carousel action row, and the map rail / Live Place sheet. A user joins once,
 * from whichever is in front of them, so the count is not inflated; the same
 * pair `route_started` is already exempted for.
 */
async function joinMapObject(
  obj: MapObject,
  discovery: 'map' | 'compass',
): Promise<void> {
  if (obj.kind !== 'event') return;
  const telemetryOwner = captureMapTelemetryOwner();
  if (!telemetryOwner) {
    Alert.alert('Sign in required', 'Sign in to join this event.');
    return;
  }
  const res = await rsvpEvent(rawObjectId(obj.id), 'going');
  if (!telemetryOwner.isCurrent()) return;
  if (!res.ok) {
    Alert.alert('Could not RSVP', errorCopy((res as { message?: string }).message, 'Please try again.'));
    return;
  }
  const data = res.data as { status?: string; position?: number } | null;
  if (data?.status === 'waitlisted') {
    // A waitlist placement is not a join, and must not be reported as one —
    // hence the early return BEFORE the emit below.
    const posText = data.position != null ? ` You are #${data.position} on the waitlist.` : '';
    Alert.alert(
      "You're on the waitlist",
      `The event is full.${posText} We'll notify you if a spot opens up.`,
    );
    return;
  }
  emitMapEvent('plan_joined', {
    ref: describeMapObject(obj),
    planKind: 'event',
    // The joiner is definitionally a participant. A floor of one, not an
    // invented total — the projection carries no attendee count.
    participants: countBucket(1),
    discovery,
  });
  Alert.alert("You're going!", 'Your RSVP has been confirmed.');
}

// ── §25 person-subject actions ────────────────────────────────────────
//
// `message`, `follow` and `block` act on a PERSON, not on a location. Only two
// kinds carry one, and an object with no user id is not a person with a missing
// field — it is a place. So each of these resolves the subject FIRST and does
// nothing without it, rather than falling back to the object's own id and
// mutating the wrong row.

/** Kinds standing for a real person. `MapEntityActionRow`'s PERSON_TYPES, in MapObject vocabulary. */
const PERSON_KINDS: readonly MapObject['kind'][] = ['crew_member', 'buddy_zone'];

/** The user behind a person-bearing object; null for everything else. */
function personUserId(obj: MapObject): string | null {
  if (!PERSON_KINDS.includes(obj.kind)) return null;
  const raw = (obj.payload as { userId?: unknown } | undefined)?.userId;
  return typeof raw === 'string' && raw !== '' ? raw : null;
}

/**
 * What a report about this object is filed against. The same mapping
 * `MapEntityActionRow` uses: a buddy pin is a LISTING and a circle member is a
 * USER, and moderation treats those differently — filing one as the other sends
 * a harassment report to a marketplace queue.
 */
function moderationSubjectOf(obj: MapObject): ModerationSubjectType {
  switch (obj.kind) {
    case 'event':
      return 'event';
    case 'buddy_zone':
      return 'buddy_listing';
    case 'crew_member':
      return 'user';
    default:
      return 'post';
  }
}

/** Display name for a confirmation prompt. Never an id — the user did not pick an id. */
function displayNameOf(obj: MapObject): string {
  return obj.title && obj.title !== '' ? obj.title : 'this person';
}

/**
 * §25 `message`. Opens (or reuses) the direct thread, then navigates — the same
 * two steps, with the same query params, that `MapEntityActionRow` performs, so
 * both surfaces land on one thread screen rather than two drifting routes.
 */
async function messageMapObject(obj: MapObject): Promise<void> {
  const userId = personUserId(obj);
  if (!userId) return;
  const res = await openDirectThread(userId);
  if (!res.ok || !res.data?.threadId) {
    Alert.alert('Could not open conversation', chatNotOpened(res));
    return;
  }
  router.push(
    `/messages/${res.data.threadId}?threadType=direct&otherUserId=${encodeURIComponent(userId)}` as never,
  );
}

/**
 * §25 `follow`.
 *
 * The §8 sheet's button is a STATIC "Follow" — unlike the carousel row it
 * carries no follow state — so this follows rather than toggles. Following
 * someone already followed is idempotent; a toggle against a state this surface
 * has never read is the version that could silently UNfollow.
 */
async function followMapObject(obj: MapObject): Promise<void> {
  const userId = personUserId(obj);
  if (!userId) return;
  const res = await followUser(userId);
  if (!res.ok) {
    Alert.alert('Could not follow', errorCopy(res.message, 'Please try again.'));
    return;
  }
  // A private account answers a follow with a REQUEST, not a follow. Saying
  // "Following" there would claim access the user does not have yet.
  Alert.alert(
    res.data?.following ? 'Following' : 'Request sent',
    res.data?.following
      ? `You now follow ${displayNameOf(obj)}.`
      : 'They will see your request and can approve it.',
  );
}

/**
 * §25 `block`. Destructive and not self-evidently reversible from here, so it
 * confirms first — the same prompt shape `MapEntityActionRow` and
 * `CircleMemberRow` both use.
 */
function blockMapObject(obj: MapObject): void {
  const userId = personUserId(obj);
  if (!userId) return;
  Alert.alert(`Block ${displayNameOf(obj)}?`, 'They will no longer be able to contact you.', [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Block',
      style: 'destructive',
      onPress: forThisAccount(() => {
        void (async () => {
          const res = await blockUser(userId);
          if (!res.ok) Alert.alert('Could not block', errorCopy(res.error, 'Please try again.'));
        })();
      }),
    },
  ]);
}


// ── Web placeholder ───────────────────────────────────────────────────────────

function WebPlaceholder() {
  return (
    <MapGate lead="The full map is in the" accent="app" text="Open the Rumazi app on your phone to explore the interactive map.">
      <Pressable accessibilityRole="button" style={({ pressed }) => [gate.main, pressed && gate.pressed]} onPress={() => returnToPreviousScreen('/(tabs)/discovery')}>
        <Text style={gate.mainText}>Go back</Text>
      </Pressable>
    </MapGate>
  );
}

// ── Permission prompt ─────────────────────────────────────────────────────────

function PermissionPrompt({ onBrowse }: { onBrowse: () => void }) {
  const { refreshLocation, isLoading } = useLocationContext();
  const focused = useIsFocused(), insets = useSafeAreaInsets();
  const pending = useRef<{ left: boolean; timer: ReturnType<typeof setTimeout> } | null>(null);
  const generation = useRef(0);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  React.useLayoutEffect(() => {
    if (!focused) return;
    setOpening(false);
    const subscription = AppState.addEventListener('change', state => {
      const attempt = pending.current;
      if (!attempt) return;
      if (state === 'background') {
        attempt.left = true;
        clearTimeout(attempt.timer);
      }
      if (state !== 'active' || !attempt.left) return;
      pending.current = null;
      setOpening(false);
      const current = generation.current;
      void refreshLocation().catch(() => {
        if (current !== generation.current) return;
        setError('Could not refresh your location. Try again or browse without location.');
      });
    });
    return () => {
      generation.current++;
      if (pending.current) clearTimeout(pending.current.timer);
      pending.current = null;
      subscription.remove();
    };
  }, [focused, refreshLocation]);

  async function openSettings() {
    if (pending.current || !focused || isLoading) return;
    const current = ++generation.current;
    // If Settings never opens, an unrelated later resume must not acquire GPS.
    function failed() {
      if (current !== generation.current || !pending.current || pending.current.left) return;
      clearTimeout(pending.current.timer);
      pending.current = null;
      setOpening(false);
      setError('Could not open Settings. Try again or browse without location.');
    }
    pending.current = { left: false, timer: setTimeout(failed, 5000) };
    setOpening(true);
    setError(null);
    try { await Linking.openSettings(); } catch { failed(); }
  }

  return (
    <MapGate lead="Explore the" accent="map" text="To see your position, allow location access in Settings. You can also browse and search without it."
      top={insets.top} bottom={insets.bottom} back={<RouteBackButton fallback="/(tabs)/discovery" />}>
      {!!error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={gate.alert}>{error}</Text>}
      <Pressable style={({ pressed }) => [gate.main, pressed && gate.pressed]} onPress={openSettings} accessibilityRole="button"
        accessibilityLabel="Open location settings" accessibilityState={{ busy: opening || !!isLoading }} disabled={opening || isLoading}>
        <Text style={gate.mainText}>Open location settings</Text>
      </Pressable>
      <Pressable style={({ pressed }) => [gate.second, pressed && gate.pressed]} onPress={onBrowse} accessibilityRole="button">
        <Text style={gate.secondText}>Browse without location</Text>
      </Pressable>
    </MapGate>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

/** Valid discovery category keys — mirrors the union in services/discovery.ts */
const VALID_CATEGORIES: DiscoveryCategory[] = [
  'for_you', 'places', 'food', 'nightlife', 'activities', 'events', 'beaches', 'transport',
];

function parseCategory(v: string | string[] | undefined): DiscoveryCategory {
  const raw = Array.isArray(v) ? v[0] : v;
  return (raw && (VALID_CATEGORIES as string[]).includes(raw))
    ? (raw as DiscoveryCategory)
    : 'for_you';
}

/**
 * FullScreenMapScreen — public default export.
 *
 * Wraps the inner implementation with MapStoreProvider so all child components
 * can access shared map state without prop-drilling. Existing tests that render
 * this default export automatically get the store provider.
 */
export default function FullScreenMapScreen() {
  const ownerEpoch = useInputAccountEpoch();
  const { sessionRevision } = useSession();
  // A retained camera and its projections may be derived from a revoked fix.
  const { locationState: { permissionStatus } } = useLocationContext();
  const params = useLocalSearchParams<{ mode?: string }>();
  const mode = firstParam(params.mode);

  // Pre-select enabled layers based on mode so MapStoreProvider gets the right
  // initial value — circle mode pre-selects friends only.
  const initialLayers = mode === 'circle' ? (['friends'] as const) : undefined;

  return (
    <MapStoreProvider key={`${ownerEpoch}:${sessionRevision}:${permissionStatus === 'granted'}`} initialEnabledLayers={initialLayers as any}>
      <FullScreenMapScreenInner />
    </MapStoreProvider>
  );
}

/** Inner implementation — reads map state from the store via useMapStore(). */
function FullScreenMapScreenInner() {
  const screenFocused = useIsFocused();
  const insets = useSafeAreaInsets();
  // §22's eighth prompt needs a camera, and this screen is where one lives.
  // The shared picker is used rather than a map-specific one so the capture
  // rules (Take Photo / Library, permissions, quality) stay one implementation.
  const { pickMedia } = useMediaPicker();

  /**
   * §22 media capture for the contribution sheet.
   *
   * Picking ONLY. The upload goes through the app's existing
   * `services/media.uploadMedia` (POST /api/media/upload, which strips
   * EXIF/GPS) inside the sheet, and the observation the photo attaches to is
   * submitted before it — §21's order. Nothing here reads a location: a §22
   * artifact is evidence for an observation, not a position, and
   * `intel_evidence` must not become a second location store.
   */
  const pickContributionMedia = useCallback( // offered to the sheet only when photo evidence is covered — see `requestContributionMedia` below
    async (kind: MediaKind): Promise<MapMediaAsset | null> => {
      const assets = await pickMedia({
        title: kind === 'video' ? 'Add video' : 'Add photo',
        mediaTypes: kind === 'video' ? ['videos'] : ['images'],
      });
      const asset = assets?.[0];
      if (!asset?.uri) return null;
      return {
        uri: asset.uri,
        mimeType: asset.mimeType ?? null,
        fileSize: asset.fileSize ?? null,
        duration: asset.duration != null ? asset.duration / 1000 : null,
        type: kind === 'video' ? 'video' : 'image',
      };
    },
    [pickMedia],
  );
  const { width: windowWidth, height: windowHeight, fontScale } = useWindowDimensions(), noticeRung = mapNoticeRung(fontScale);
  const { userId } = useSession();
  const params = useLocalSearchParams<{
    entityTypes?: string;
    lat?: string;
    lng?: string;
    zoom?: string;
    title?: string; city?: string; // `city`: of the thing that the link is about
    category?: string;
    focusId?: string;
    mode?: string;
    /**
     * §35 entry point, for `map_opened.entry`. Declared so a caller CAN state
     * where the user came from; validated against MAP_ENTRY_POINTS before it
     * is published, because a query param is user-controllable and `entry` is
     * an enumerated telemetry dimension.
     */
    entry?: string;
    /** §11: render ONE trip's itinerary rather than every trip's destination. */
    tripId?: string;
    protectArea?: string;
  }>();
  const areaParam = firstParam(params.protectArea);
  const protectArea: ProtectedCategory | null =
    areaParam === 'home' || areaParam === 'work' || areaParam === 'school' ? areaParam : null; const choosing = !!protectArea && !!userId; // then the map belongs to the dot and its panel
  // While an area is chosen no card, shelf, sheet or notice may lie over the dot, no pin
  // can be chosen, and the map goes nowhere by itself: only `choosing` decides that, here
  // in the page. Which point is under the dot, whether it can be saved, and the save with
  // its answer belong to the hook; the dot, the zoom buttons and the panel to
  // ProtectAreaPanel.
  const protect = useProtectArea({
    category: protectArea,
    userId,
    inFront: screenFocused,
  });
  const settleArea = protect.settle;

  const { isEnabled: isFlagEnabled } = useFeatureFlags();

  /**
   * §22 map contributions — is the capture door actually open for this session?
   *
   * WHY THIS EXISTS. Every §22 entry point on this screen used to open the
   * contribution sheet unconditionally, and the refusal only arrived AFTER the
   * user had answered: `map_contributions_enabled` is seeded OFF
   * (2216_map_observations.sql), the route answers HTTP 200
   * `{ ok: true, accepted: 0, enabled: false }` (routes/mapObservations.ts), and
   * contributionFlow turns that into "Reporting is not switched on here yet, so
   * Your report was not recorded." Asking a question you have already decided to
   * throw away is worse than not asking it.
   *
   * WHY BOTH FLAGS. `map_contributions_enabled` opens the MAP door only; the
   * capture itself still runs behind `intel_capture_quick_signal` inside
   * IntelCaptureService (2216's own note says so). With the second flag off the
   * route produces the byte-identical dead end — REASON_CODE `disabled` maps to
   * `feature_disabled` and the same 200/accepted:0 is returned — so gating on
   * the map flag alone would leave the exact defect alive in that configuration.
   * `useIntelPrompts` states the house rule for the sibling surfaces: with the
   * flag off, every entry point hides.
   *
   * FAIL-CLOSED BY CONSTRUCTION, no extra handling needed: `isEnabled` returns
   * `flags[key] === true`, `flags` starts `{}` so this is false for the whole
   * first fetch, an unknown key is false, and the no-provider context default is
   * `() => false`. An environment where 2216 was never applied simply has no
   * such key and the entry points stay hidden — which is the correct direction.
   */
  const contributionsEnabled =
    isFlagEnabled('map_contributions_enabled') && isFlagEnabled('intel_capture_quick_signal'); const photoEvidenceCovered = usePhotoEvidenceCoverage(contributionsEnabled); const requestContributionMedia = photoEvidenceCovered ? pickContributionMedia : undefined; // census-map §45.12: no photo step, so no upload, unless the server says this account's consent covers photos (fail-closed)

  const {
    enabledLayers,
    setEnabledLayers,
    carouselIndex: activeIndex,
    setCarouselIndex: setActiveIndex,
    selectedEntityId,
    setSelectedEntityId,
    cameraCenter,
    cameraZoom,
    setCameraCenter,
    setCameraZoom,
    machine,
    dispatchMapEvent, live,
    setMapCapabilities,
    intent,
    setIntent,
    clearIntent,
    timeOffset,
    setTimeOffset,
    homeFilter,
    setHomeFilter, previewDetent, setPreviewDetent,
  } = useMapStore();

  // Shared camera ref — forwarded into DiscoveryMapView so the Camera element
  // inside is the same ref that MapTopControls calls easeTo on.
  // Typed as CameraRef (maplibre-react-native v11 imperative handle); null until Camera mounts.
  const cameraRef = useRef<CameraRef | null>(null); /* the part of the map that stays free around a chosen pin */ const pinRoom = useRef<PinRoom | null>(null), settledAt = useRef<{ lat: number; lng: number; zoom: number } | null>(null);
  const { locationState, resolvedLocation, requestLocation, isLoading: findingMe } = useLocationContext();
  const [browseWithoutLocation, setBrowseWithoutLocation] = useState(false); const [cityOpen, setCityOpen] = useState(false);
  // A single axis from a link must never be combined with a private coordinate.
  const destinationPoint = mapPoint(parseCoord(params.lat), parseCoord(params.lng));
  const paramLat = destinationPoint?.lat ?? null;
  const paramLng = destinationPoint?.lng ?? null;
  const paramZoom = parseZoom(params.zoom);
  const title = firstParam(params.title);
  const entityTypes = firstParam(params.entityTypes) ?? '';
  const category = parseCategory(params.category);
  /** focusId: if set, carousel + camera will snap to the matching entity on first load. */
  const focusId = firstParam(params.focusId);
  /** mode: 'passport' | 'circle' | undefined — controls layer presets and UI. */
  const mode = firstParam(params.mode);

  /**
   * §35 `map_opened.entry` — WHERE the user came from. A different vocabulary
   * from `mode` above, which is a MAP MODE.
   *
   * This was `mode ?? 'direct'`, and every production path emitted a value
   * outside MapEntryPoint: 'circle' and 'passport' are modes, and 'direct' is
   * not in the union at all — so a plain tab open, the commonest case of all,
   * published an invalid entry point. Nothing caught it because `mode` was
   * `any` (see firstParam above), so an arbitrary deep-link string could also
   * be published into an enumerated dimension.
   *
   * Derived only from what is knowable here: an explicit, VALIDATED `entry`
   * param when a caller supplies one, else `tab` for a bare open and
   * `deeplink` for a URL carrying anything. No information is lost — the same
   * payload already reports `mode` from the state machine.
   */
  const entryPoint: MapEntryPoint = deriveMapEntryPoint(params);

  // Resolved camera position: prefer explicit params, then fall back through the
  // full 3-tier cascade (GPS → last-known session → profile home) via resolvedLocation.
  const granted = locationState.permissionStatus === 'granted';
  const canUsePlace = granted || ['home', 'manual_city', 'trip_context', 'post_tag'].includes(resolvedLocation.source);
  const homeAt = canUsePlace ? mapPoint(resolvedLocation.coords?.lat, resolvedLocation.coords?.lng) : null;
  const origin = destinationPoint ?? homeAt;
  const fallbackLat = origin?.lat ?? null;
  const fallbackLng = origin?.lng ?? null;
  // A destination, home, approximate grid or previous session is not a device fix.
  const position = granted && ['gps', 'gps_fresh', 'gps_cached'].includes(locationState.source)
    && locationState.coordsPrecision !== 'approximate'
    ? mapPoint(locationState.coords?.lat, locationState.coords?.lng) : null;
  const userLat = position?.lat ?? null;
  const userLng = position?.lng ?? null;


  // ── Passport stamp entities ────────────────────────────────────────────────
  // In passport mode, fetch country-level stamp data and synthesise MapEntities.
  // The regular entity hooks are bypassed — stamp data replaces them entirely.
  const [passportEntities, setPassportEntities] = useState<MapEntity<PassportCountryPayload>[]>([]);
  const [passportLoading, setPassportLoading] = useState(false);
  const [passportError, setPassportError] = useState<string | null>(null);
  // Increment to re-trigger the passport fetch (retry mechanism).
  const [passportRetryCount, setPassportRetryCount] = useState(0);

  const handlePassportRetry = useCallback(() => {
    setPassportRetryCount((n) => n + 1);
  }, []);

  useEffect(() => {
    if (mode !== 'passport') return;
    let cancelled = false;
    setPassportError(null);

    // Only show the loading card if the fetch takes longer than 150 ms.
    // This prevents a one-frame flicker when stamps resolve quickly.
    const loadingTimer = setTimeout(() => {
      if (!cancelled) setPassportLoading(true);
    }, 150);

    getPassportMap().then((res) => {
      clearTimeout(loadingTimer);
      if (cancelled) return;
      setPassportLoading(false);
      if (res.ok) {
        setPassportEntities(buildPassportEntities(res.data.markers));
        setPassportError(null);
      } else {
        setPassportError(errorCopy(res.message, 'Could not load your stamps'));
      }
    }).catch((e: unknown) => {
      clearTimeout(loadingTimer);
      if (cancelled) return;
      setPassportLoading(false);
      setPassportError(errorCopy(e, 'Could not load your stamps'));
    });
    return () => {
      cancelled = true;
      clearTimeout(loadingTimer);
    };
  // passportRetryCount is intentionally included to allow retry on demand.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, passportRetryCount]);

  // ── Entity layer filter state ───────────────────────────────────────────────
  // enabledLayers now lives in the store (initialised by FullScreenMapScreen
  // wrapper which passes the mode-aware initial value to MapStoreProvider).

  // Restore persisted layer preferences on mount — skipped in circle/passport mode
  // so the preset is not overwritten by stored prefs.
  useEffect(() => {
    if (mode === 'circle' || mode === 'passport') return;
    loadEnabledLayers().then(setEnabledLayers).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Entity data fetch ───────────────────────────────────────────────────────
  // `title` is used as the city name — passed in from Discovery / Trips entry points.
  // In passport mode the hook still runs but its output is discarded in favour of
  // ── §16 layer preferences (tri-state; separate from the legacy boolean set) ──
  //
  // Declared HERE, above useMapEntities, and that position is load-bearing.
  // §16 gives crowd_flow a `contextual` default whose two automatic triggers
  // are both circular — `density` is measured by the projection layer (a
  // property of the response) and CROWD_FLOW mode is gated on a capability
  // derived from flows having already arrived. §16's EXPLICIT user choice is
  // the only non-circular trigger, and it lives in this state, so the hook
  // cannot ask for the kind unless this is resolved before it runs.
  const [layerPrefs, setLayerPrefs] = useState<LayerPreferences>(EMPTY_LAYER_PREFERENCES);
  useEffect(() => {
    loadLayerPreferences().then(setLayerPrefs).catch(() => {});
  }, []);

  /**
   * §16 Relevant Places through the gateway (spec §19; server
   * lib/mapProjectPlace.ts). `relevant_places` defaults to `on`, so the kind is
   * requested unless the viewer has switched the layer off in the Layers sheet.
   * Passport mode asks for nothing at all. The §16 pipeline below still applies
   * mode forcing/suppression to whatever arrives; this is only the REQUEST.
   */
  const placesWanted = mode !== 'passport' && layerPrefs.relevant_places !== 'off';


  // ── §34 live camera ──────────────────────────────────────────────────────────
  // Where the camera actually SETTLED, reported by DiscoveryMapView through its
  // onCameraChange prop. Declared above useMapEntities because the hook now
  // takes it as the §34 re-query source: it used to be kept out of the fetch
  // key because "a float that changes on every pinch would refetch the
  // projection continuously" — the hook now QUANTISES it to a zoom band + a
  // coarse centre grid and only re-queries after the §34 settle debounce, so a
  // pan inside the viewport never re-queries and crossing into a new area does
  // exactly once. It still also drives §17 bands and the §31 collision viewport
  // (activeZoom / zoomBand, below).
  const [liveCamera, setLiveCamera] =
    useState<{ zoom: number; lat: number; lng: number } | null>(null);
  const area = useMapCity({
    live: liveCamera,
    title, titleCity: focusId ? firstParam(params.city) ?? null : undefined, // "Ramen Lab" is no city to ask about
    destination: destinationPoint,
    opened: origin && !destinationPoint
      ? { name: resolvedLocation.place?.city, at: origin }
      : null,
    camera: cameraRef, homeAt,
    // For "Show my location" an approximate position will do, too.
    me: position ?? (granted && String(resolvedLocation.source).startsWith('gps') ? origin : null),
    zoom: paramZoom,
  });

  const handleCameraChange = useCallback(
    (
      cam: { zoom: number; center: { lat: number; lng: number } },
      opening = false, // only where the map is expected to open
    ) => {
      // While an area is chosen, the dot has to know where the map stands.
      if (protectArea && !settleArea(cam, opening)) return; // no point on earth
      setLiveCamera((prev) =>
        prev &&
        prev.zoom === cam.zoom &&
        prev.lat === cam.center.lat &&
        prev.lng === cam.center.lng
          ? prev
          : {
              zoom: cam.zoom,
              lat: cam.center.lat,
              lng: cam.center.lng,
            },
      );
    },
    [protectArea, settleArea],
  );

  /**
   * §36 Phase 7 World Intelligence through the gateway.
   *
   * `world_intelligence` is `contextual` in §16, and — UNLIKE crowd_flow — its
   * trigger is not circular. crowd_flow's two automatic inputs (`density` and
   * CROWD_FLOW mode) are both properties of the RESPONSE, so the request cannot
   * condition on them; this layer's input is the §17 ZOOM BAND, which the shell
   * knows before it fetches. So the request can honour the contextual rule
   * honestly instead of falling back to explicit choice only.
   *
   * The precedence below mirrors `resolveLayers` exactly: an explicit `off`
   * wins over everything, an explicit `on` outranks the band, and otherwise the
   * band decides. Requesting out of band would cost a round trip for kinds the
   * server refuses with `band_not_eligible` anyway.
   */
  const requestZoomBand = zoomRenderBand(liveCamera?.zoom ?? cameraZoom ?? paramZoom);
  const worldIntelligenceWanted =
    mode !== 'passport' &&
    layerPrefs.world_intelligence !== 'off' &&
    (layerPrefs.world_intelligence === 'on' ||
      requestZoomBand === 'world' ||
      requestZoomBand === 'city');

  /**
   * §36 Phase 7 My Cities — the viewer's OWN city history. Default OFF, like
   * Memories: private history is requested only on an explicit opt-in, so it
   * never rides a default-on load and turning the world view on can never turn
   * it on.
   */
  const myCitiesWanted = mode !== 'passport' && layerPrefs.my_cities === 'on';
  /* Hidden from suggestions, but asked for here: a tab's category, the Gems chip or "View on map" of the gems, a link, a search result. */
  const hiddenCards = useHiddenChoices();
  const [searchedIds, setSearchedIds] = useState<string[]>([]);
  const askedIds = focusId ? [focusId, ...searchedIds] : searchedIds;
  const askedCategories = [...(category === 'for_you' ? [] : [category]), ...(homeFilter === 'gems' || entityTypes === 'gems' ? ['hidden_gem'] : [])];

  // passportEntities — React hooks cannot be called conditionally.
  const {
    entities: defaultEntities,
    objects: defaultObjects,
    liveEnrichment,
    staleness, loading: entitiesLoading,
    source: entitiesSource,
    stage: entitiesStage, error: entitiesError, unreadLayers, placesUnread, refresh: refreshEntities,
  } = useMapEntities({
    enabledLayers: mode === 'passport' ? [] : enabledLayers,
    city: mode === 'passport' ? null : area.city,
    lat: fallbackLat,
    lng: fallbackLng,
    zoom: cameraZoom ?? paramZoom,
    // §34: once the camera settles, the viewport intelligence is fetched for
    // where the user is actually looking, not where the shell last aimed. Null
    // in passport mode, which fetches nothing regardless.
    camera: mode === 'passport' ? null : liveCamera,
    // §16 explicit choice only. Passport mode asks for nothing at all, so it
    // must not smuggle a flow request past that intent.
    crowdFlow: mode !== 'passport' && layerPrefs.crowd_flow === 'on',
    places: placesWanted,
    // §16 Saved (default on): requested unless the viewer switched it off — the
    // on-by-default twin of `places`.
    saved: mode !== 'passport' && layerPrefs.saved !== 'off',
    // §16 Memories (default off): explicit opt-in only.
    memories: mode !== 'passport' && layerPrefs.memories === 'on',
    // §5/§24 Safety (always on): a hazard notice cannot be switched off, so it
    // is requested on every non-passport load. The §16 pipeline still force-
    // resolves the layer visible; this is only the REQUEST.
    safety: mode !== 'passport',
    // §11/§16 Trip meeting points (trip layer, contextual): requested when a
    // trip is on the map — trip mode, or the legacy Trips pin that seeds the
    // §16 trip layer on. Downstream §16 filtering owns final visibility.
    meetingPoints: mode !== 'passport' && (machine.mode === 'TRIP' || enabledLayers.includes('trips')),
    // §36 Phase 7. Two options, because the three public aggregates and the
    // viewer's own history answer to two different consent regimes.
    worldIntelligence: worldIntelligenceWanted,
    myCities: myCitiesWanted, askedCategories, askedIds,
  });

  // ── Places: projected through the gateway, or the legacy Discovery fetch ───
  //
  // Map spec §19: canonical places enter the map through the projection, where
  // §24 protection, §31 aggregation and §7 enrichment act on them. They arrive
  // in `defaultObjects` above as `kind: 'place'` and take the same road as
  // every other kind — the §16 pipeline, the §31 collision pass, the §8 sheet
  // and the §25 rail. `useMapEntities` reports `source === 'gateway'` when the
  // projection answered, and ONLY then is this the live path.
  //
  // The legacy path — GET /api/discovery/places, MapEntity<DiscoveryPlace>
  // envelopes, DiscoveryMapView's own pin loop — is kept byte-for-byte as the
  // rollback for `map_projection_enabled` off (or the gateway failing), exactly
  // as every other layer's rollback works. It is NOT run while the gateway's
  // first verdict is still pending: firing it and then discarding the result
  // would flash unprotected pins for the duration of the projection call, and
  // the §33 stage ladder only leaves `cached_geography` once a network verdict
  // — gateway or rollback — has actually arrived.
  const projectedPlacesActive = placesWanted && entitiesSource === 'gateway';
  const gatewayVerdictPending =
    placesWanted && entitiesSource !== 'gateway' && entitiesStage === 'cached_geography' && !entitiesError; // a load nothing answered has no verdict to wait for

  // Fetch discovery places when the caller requests the "places" entity layer
  // and a destination city name is available (passed as the `title` param from
  // the discovery tab).  Tracks loading / error / empty states so the map can
  // surface meaningful feedback instead of a silent blank pin layer.
  const [places, setPlaces] = useState<DiscoveryPlace[]>([]); const [placesAnswered, setPlacesAnswered] = useState<HiddenSets>(NOTHING_HIDDEN);
  const [placesLoading, setPlacesLoading] = useState(false);
  const [placesError, setPlacesError] = useState<string | null>(null); const [placesPartial, setPlacesPartial] = useState(false); // census-discovery §80 (DV-83): the layer's answer was PARTIAL
  // Increment to re-trigger the places fetch (retry mechanism).
  const [placesRetryCount, setPlacesRetryCount] = useState(0);
  // Tracks whether at least one places fetch has settled (success or error).
  // Uses a ref so flipping it never causes an extra render; the accompanying
  // setPlacesLoading(false) call provides the re-render trigger.
  const placesFetchedRef = useRef(false);

  const handlePlacesRetry = useCallback(() => {
    setPlacesRetryCount((n) => n + 1);
  }, []);

  const destination = title; // city name string, e.g. "Cebu City"

  // Whether the places layer has been requested and a destination is available.
  const placesLayerActive =
    entityTypes.split(',').map((s: string) => s.trim()).includes('places') && !!destination;
  /** The legacy Discovery fetch is live: requested, and the projection is not serving places. */
  const legacyPlacesActive = placesLayerActive && !projectedPlacesActive && !gatewayVerdictPending;
  /**
   * What the legacy renderer and envelopes see. Empty while the projected path
   * is live, so a list fetched before the gateway's verdict (or on a previous
   * verdict) can never be drawn beside the projected objects.
   */
  const legacyPlaces = useMemo(() => (projectedPlacesActive ? EMPTY_PLACES : leaveHidden(places, fromPlace, hiddenCards, placesAnswered)), [projectedPlacesActive, places, hiddenCards, placesAnswered]);

  // Zero-results state: fetch completed, no error, but the list is empty.
  // placesFetchedRef guards against the initial false-positive before the
  // first fetch settles (setPlacesLoading(false) triggers the re-render that
  // reads this ref, so it is always current when evaluated).
  const placesEmpty =
    legacyPlacesActive && placesFetchedRef.current && !placesLoading && !placesError && legacyPlaces.length === 0;

  useEffect(() => {
    if (!legacyPlacesActive) return;

    let cancelled = false;
    setPlacesError(null); const known = savedChoices();
    setPlacesLoading(true);

    getDiscoveryPlaces(
      destination!,
      category,
      { radiusKm: 10, openNow: false, minRating: null },
      1,
      null,
      null,
      null,
      null,
      paramLat,
      paramLng,
    ).then((res) => {
      if (cancelled) return;
      placesFetchedRef.current = true;
      setPlacesLoading(false);
      // A REFUSAL SATISFIES BOTH HALVES OF THE TEST BELOW and is not a result.
      // `coverage: "nothing"` arrives as `ok: true` with a `places` that really
      // is an array — an EMPTY one, because the server never read the table — so
      // it took the success path, emptied the pins and CLEARED `placesError`.
      //
      // Clearing the error is what did the damage: `placesEmpty` is
      // `… && !placesError && legacyPlaces.length === 0`, so wiping the error is
      // exactly what switches the zero-results state ON. The outage rendered as a
      // confident claim that this area has nothing in it.
      //
      // `placesError` is the honest destination and it already exists — it draws
      // the error card with a retry, which is the right offer for a transient
      // read failure. `partial` is NOT routed here: the places it carries are
      // real, and drawing them beats refusing them.
      if (res.ok && (res.data?.refusal?.coverage === 'nothing' || isPartialEmpty(res.data?.refusal, res.data?.places))) { setPlacesPartial(false); // §80: a partial with no places is not a zero-results map either
        setPlaces([]);
        setPlacesError('Could not read nearby places. This does not mean that there are none.');
      } else if (res.ok && Array.isArray(res.data?.places)) {
        setPlaces(res.data.places); setPlacesAnswered(known); setPlacesPartial(res.data.refusal?.coverage === 'partial');
        setPlacesError(null);
      } else {
        setPlaces([]); setPlacesPartial(false);
        setPlacesError((!res.ok && res.error) ? res.error : 'Could not load nearby places');
      }
    }).catch((e: unknown) => {
      if (cancelled) return;
      placesFetchedRef.current = true;
      setPlaces([]); setPlacesPartial(false); // clear any stale pins so the error card is visible
      setPlacesLoading(false);
      setPlacesError(errorCopy(e, 'Could not load nearby places'));
    });

    return () => { cancelled = true; };
  // placesRetryCount is intentionally included to allow retry on demand.
  // legacyPlacesActive folds in entityTypes, the destination and the gateway
  // verdict, so a verdict arriving after mount starts (or never starts) it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  // This layer uses destination ordering, never Nearest. Live GPS still moves
  // the viewer dot, but must not restart the destination's place request.
  }, [destination, category, legacyPlacesActive, paramLat, paramLng, placesRetryCount]);

  // ── §11 Trip Map ────────────────────────────────────────────────────────────
  // "Trip Map renders the current Trip geographically without duplicating or
  // replacing Trip ownership." Every §11 element is read from its OWNING system
  // (§20) and composed by `composeTripMap`; the plan stays canonical in Trips.
  //
  //   lodging / stops / meeting points  ← the trip's plan-map items
  //   saved ideas                       ← the trip's wishlist (listSaved)
  //   crew                              ← useTripCrewMap, refreshed independently
  //                                       (§23) — no coordinates are ever invented
  //   routes                            ← the viewer's route plan for the trip
  //   Safe Return                       ← the active Safe Return session
  //   Compass alternatives              ← recommendations for the next stop. Beside these, on its own (useTripLayoverPins): the viewer's own layover ← the trip's map projection
  //
  // Each source is fetched independently and a failure is swallowed to [] / null,
  // so one unreachable system never blanks the map (§33). Optimize Today is a
  // PROPOSAL the user must accept; acceptance persists through the Trips write
  // path (`persistOptimizeAcceptance`), never a silent rewrite.
  const tripId = firstParam(params.tripId); const layoverPins = useTripLayoverPins(mode === 'passport' ? null : tripId ?? null); // TR425: read on their own, like the crew, and again when the map comes back to the front
  const tripCity = title;
  const { members: currentCrew } = useTripCrewMap(tripId ?? null);
  const [composedTrip, setComposedTrip] = useState<ComposedTripMap | null>(null);
  const [proposal, setProposal] = useState<OptimizeProposal | null>(null);

  const buildComposedTrip = useCallback(async (): Promise<ComposedTripMap | null> => {
    if (!tripId) return null;
    const nowIso = new Date().toISOString();
    const [planItems, savedPlaces, routePlan, safeRes, compassRes] = await Promise.all([
      fetchTripPlanMap(tripId).catch(() => []),
      listSaved(tripId).catch(() => []),
      fetchTripRoutePlan(tripId).catch(() => null),
      getActiveSession().catch(() => ({ session: null })),
      fetchCompassRecommendations({ surface: 'trip', tripId, city: tripCity ?? undefined }).catch(
        () => ({ ok: false as const, error: 'unavailable' }),
      ),
    ]);
    // Safe Return is only this trip's context when the active session is bound
    // to this trip (§24 purpose-bound); an unrelated session is not projected.
    const safeReturnSession =
      safeRes.session && safeRes.session.tripId === tripId ? safeRes.session : null;
    return composeTripMap({
      tripId,
      planItems,
      savedPlaces,
      crew: [], // Never cache a short-lived grant with the plan or restore one after optimization.
      routePlan,
      safeReturnSession,
      compassRecommendations: compassRes.ok ? (compassRes.data?.recommendations ?? []) : [],
      now: nowIso,
    });
  }, [tripId, tripCity]);

  useEffect(() => {
    let cancelled = false;
    void buildComposedTrip().then((c) => { if (!cancelled) setComposedTrip(c); });
    return () => { cancelled = true; };
  }, [buildComposedTrip]);

  // The day's stops, in canonical order, for Optimize Today. Never renumbered —
  // a proposal reorders the array, not the orderIndex values.
  const tripStops = useMemo<readonly TripStop[]>(
    () => composedTrip?.source.stops ?? [],
    [composedTrip],
  );

  const tripObjects = useMemo(() => {
    if (!tripId || composedTrip?.source.tripId !== tripId) return null;
    const now = Date.now();
    const source = { ...composedTrip.source, crew: composeCrewPositions(currentCrew, now) };
    const objs = tripToMapObjects(source, { now: new Date(now).toISOString() }) as MapObject[];
    return objs.length > 0 ? objs : null;
  }, [tripId, composedTrip, currentCrew]);

  // ── §30 capabilities ────────────────────────────────────────────────────────
  // `canEnterMode` fails closed, and nothing in the app ever called
  // `setMapCapabilities`, so the record the machine was created with was also
  // the record it died with: three surfaces were gated by a switch that had no
  // hand on it. The record is now DERIVED from what this session can actually
  // see — see `deriveMapCapabilities` for what each answer rests on.
  //
  // The derivation runs against the objects the gateway returned, NOT against
  // the post-layer/post-zoom projection: whether the world contains aggregate
  // movement is a fact about the data, not about what the user has switched on.
  // The derivation lives in mapMachine.ts beside the gate it feeds, so
  // census-map M221's criterion ("with a projection response carrying >= 1
  // crowd_flow object, CROWD_FLOW is enterable; with zero it is not") has
  // addressable code to test. The inline reduce that used to be here could not
  // be reached from any test.
  const crowdFlowObjectCount = useMemo(
    () => countServedCrowdFlow({ objects: defaultObjects }),
    [defaultObjects],
  );
  // §15 — one request per map session asking the temporal producer whether it
  // is reachable. Fails closed while in flight, so the scrubber appears only
  // once the producer has said yes. See the hook's header for why it is a
  // separate request rather than a read of useTemporalEntities.
  const temporalProbe = useTemporalProducerProbe({
    lat: fallbackLat,
    lng: fallbackLng,
    enabled: mode !== 'passport',
  });

  const capabilities = useMemo(
    () =>
      deriveMapCapabilities({
        crowdFlowObjectCount,
        locateFriendsFlagEnabled: isFlagEnabled('locate_friends_enabled'),
        // §12 is group-scoped: the only scope this screen can name is the trip
        // it was opened for. No trip, no session to start, no mode to enter.
        locateFriendsScopeId: tripId,
        viewerId: userId ?? null,
        // §15 — THE PRODUCER'S OWN ANSWER, not a proxy for it.
        //
        // This read `entitiesSource !== 'legacy'` — "the NOW gateway answered
        // for this session" — on the reasoning that the temporal route rides
        // the same map_projection_enabled flag, so one implies the other. That
        // is defensible and it is not what census-map M223 asks for, which is
        // the temporal route's own `enabled`. The proxy is also strictly
        // weaker: the two share a flag but not a code path, and a temporal
        // route that is deployed-but-broken answers the proxy's question yes.
        //
        // useTemporalEntities cannot supply this. It fetches only while the
        // mode is ALREADY active and the offset is not NOW, both downstream of
        // this very capability, so at NOW it never answers and wiring it here
        // would close Time Machine at NOW — a regression with a passing test
        // behind it. Hence the one-shot probe.
        timeMachineProducerEnabled: temporalProducerReachable(temporalProbe),
      }),
    [crowdFlowObjectCount, isFlagEnabled, tripId, userId, temporalProbe],
  );
  useEffect(() => {
    // The store bails out when the record says the same thing, so this settles
    // after one dispatch instead of re-rendering on every pass.
    setMapCapabilities(capabilities);
  }, [capabilities, setMapCapabilities]);

  // ── §15 Time Machine — the per-offset payload ────────────────────────────────
  // When the user scrubs to a non-NOW offset, the map shows a DIFFERENT instant
  // fetched from GET /api/map/projection/temporal — real predictions/history, not
  // the NOW map relabelled (§37). At NOW this fetches nothing; the screen keeps
  // using the useMapEntities objects for the present.
  const temporal = useTemporalEntities({
    lat: fallbackLat,
    lng: fallbackLng,
    zoom: cameraZoom ?? paramZoom,
    offset: timeOffset,
    active: capabilities.TIME_MACHINE === true,
  });

  // ── §3 / §26 Live Pulse ─────────────────────────────────────────────────────
  // "Bottom Live Pulse card summarizes the most important nearby change." The
  // card itself decides WHICH item is most important, via the pure
  // selectHeadlinePulseItem, so that choice is deterministic and testable rather
  // than baked into this screen.
  const pulseQuery = pulseQueryForMap({
    mode: machine.mode as MapMode, center: cameraCenter ?? null, citySlug: null,
  });
  const { items: pulseItems, dismiss: dismissPulse } = useLivePulse({
    context: pulseQuery.context, lat: pulseQuery.lat, lng: pulseQuery.lng, citySlug: pulseQuery.citySlug,
    mapMode: machine.mode, paused: !screenFocused || mode === 'passport',
  });

  // ── §35 telemetry ───────────────────────────────────────────────────────────
  // Retries survive map unmounts only within the same authenticated owner epoch.
  const [telemetryOwner, setTelemetryOwner] = useState<ReturnType<typeof captureMapTelemetryOwner>>(null);
  useEffect(() => {
    bindMapTelemetryOwner(userId, onAuthChange);
    let stopSession: (() => void) | undefined;
    const startSession = () => {
      stopSession?.();
      stopSession = undefined;
      const owner = captureMapTelemetryOwner(userId);
      setTelemetryOwner(owner);
      if (!owner) return;
      setMapTelemetryTransport(
        createFetchTelemetryTransport({
          baseUrl: process.env.EXPO_PUBLIC_API_BASE_URL ?? '',
          getToken: freshToken,
        }),
      );
      const sub = AppState.addEventListener('change', (state) => {
        if (owner.isCurrent()) notifyMapAppStateChange(state);
      });
      emitMapEvent('map_opened', {
        entry: entryPoint,
        mode: machine.mode,
        zoom: cameraZoom ?? paramZoom,
        hasTripContext: entityTypes.includes('trips'),
        hasCrewContext: entityTypes.includes('friends'),
      });
      stopSession = () => {
        sub.remove();
        if (owner.isCurrent()) void endMapSession();
      };
    };
    startSession();
    const unsubscribe = subscribeMapTelemetryOwner(startSession);
    return () => {
      unsubscribe();
      stopSession?.();
    };
  }, [userId]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── §28 offline base-map hygiene ─────────────────────────────────────────────
  // "Clearly label stale cached intelligence" applies to cached geography too:
  // drop offline base-map packs past the base_map_region TTL (and any beyond the
  // class's entry cap) whenever the map opens. Fire-and-forget and fails soft —
  // it downloads nothing, only prunes, and reports `offline_unavailable` on a
  // build without the native OfflineManager (web / Jest). Creating a pack is a
  // deliberate act a §28 "download this area" surface owns; this is the upkeep
  // that keeps whatever exists inside policy.
  useEffect(() => {
    void pruneBaseMapRegions().catch(() => {});
  }, []);

  // ── §30 Back ladder ─────────────────────────────────────────────────────────
  // Overlay -> selection -> secondary mode -> let the router pop. Navigation is
  // deliberately NOT a rung: a stray back must not drop the user out of
  // turn-by-turn.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const outcome = resolveBack(machine);
      if (!outcome.handled) return false;
      dispatchMapEvent({ type: 'BACK' });
      return true;
    });
    return () => sub.remove();
  }, [machine, dispatchMapEvent]);

  // ── §30 END_NAVIGATION on return from external routing ───────────────────────
  // Navigate hands off to the device's maps app (see handleMapAction), which
  // backgrounds Portava. There is no in-app turn-by-turn to "finish", so the
  // honest end of the navigation framing is the moment the user comes BACK: the
  // app returns to the foreground. This listener is mounted ONLY while a
  // navigation is active, so a plain background/foreground with nothing routing
  // dispatches nothing, and END_NAVIGATION on a null navigation is a machine
  // no-op regardless. On return the destination pin's §5 promotion is released.
  const hasNavigation = machine.navigation !== null;
  useEffect(() => {
    if (!hasNavigation) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') dispatchMapEvent({ type: 'END_NAVIGATION' });
    });
    return () => sub.remove();
  }, [hasNavigation, dispatchMapEvent]);

  // ── Compass search override ─────────────────────────────────────────────────
  // When a Compass query is active, compassOverrideEntities replaces defaultEntities
  // for both the marker layers and the carousel.  Cleared via the ✕ dismiss button.
  const [compassFound, setCompassOverrideEntities] = useState<MapEntity[] | null>(null); /* A search shows what was hidden before it; what is hidden from one of its cards goes. */ const [hiddenAtSearch, setHiddenAtSearch] = useState<HiddenSets>(NOTHING_HIDDEN); const compassOverrideEntities = useMemo(() => compassFound && leaveHidden(compassFound, (e) => fromMapObject(objectOf(e)), hiddenCards, hiddenAtSearch), [compassFound, hiddenCards, hiddenAtSearch]);
  const [compassQuery, setCompassQuery] = useState<string | null>(null); const [asking, setAsking] = useState(false); const [askNow, setAskNow] = useState(0); const [compassAnswer, setCompassAnswer] = useState<CompassAnswer | null>(null); const answeredRef = useRef<CompassMapCandidate[]>([]); const overtakenRef = useRef<(() => boolean) | null>(null); const [barHeight, setBarHeight] = useState(0); const [shelfHeight, setShelfHeight] = useState(0); const [shelfSizes, setShelfSizes] = useState({ chips: 0, timeMachine: TIME_MACHINE_HEIGHT, livePulse: LIVE_PULSE_HEIGHT, pinActions: PIN_ACTIONS_HEIGHT });
  /**
   * §14: Compass Map Mode "reduces visual noise and highlights approximately
   * three to five best next moves". These are the picks as MapObjects, carrying
   * RENDERING_PRIORITY.compass_recommendation and the §6 star treatment.
   */
  const [compassPicked, setCompassPickObjects] = useState<MapObject[] | null>(null); const compassPickObjects = useMemo(() => /* no answer, no picks: coming back to the map ends the search */ (!compassPicked || !compassFound ? null : compassOverrideEntities && compassFound !== compassOverrideEntities ? compassPicked.filter((o) => compassOverrideEntities.some((e) => rawObjectId(e.id) === rawObjectId(o.id))) : compassPicked), [compassPicked, compassFound, compassOverrideEntities]);

  // ── Geocode-and-fly ──────────────────────────────────────────────────────────
  // Converts a free-text query to coordinates via Nominatim (free, no API key)
  // then flies the camera there.  Runs independently of entity coordinates so
  // the map moves even when Compass returns results without lat/lng.
  const geocodeAndFly = useCallback(async (query: string, signal: AbortSignal, onlyAreas = false, isCity = false): Promise<FoundPlace | null> => { // where it took the map; null when it did not
    try {
      const url =
        `https://nominatim.openstreetmap.org/search` +
        `?q=${encodeURIComponent(query)}&format=json&limit=1&accept-language=en`; // Compass knows the city as "Florence"
      const res = await fetch(url, {
        headers: { 'User-Agent': 'TravelBuddyApp/1.0 (map-search)' }, signal,
      });
      if (!res.ok) {
        console.debug('[Map] geocode: HTTP', res.status);
        return null;
      }
      const hits: Array<{ lat: string; lon: string; display_name: string; name?: string; addresstype?: string }> = await res.json();
      if (!hits[0] || (onlyAreas && !isArea(hits[0].addresstype))) {
        console.debug('[Map] geocode: no results');
        return null;
      }
      const lat = parseFloat(hits[0].lat);
      const lng = parseFloat(hits[0].lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || signal.aborted) return null; const wide = isCity ? undefined : wideFound(hits[0].addresstype); // Singapore is a country as well
      console.debug('[Map] geocode succeeded');
      if (cameraRef.current && typeof cameraRef.current.easeTo === 'function') {
        console.debug('[Map] geocode: calling easeTo');
        cameraRef.current.easeTo({ center: [lng, lat], zoom: wide === 'country' ? 4 : 11, duration: 700 }); return { lat, lng, wide, town: isTown(hits[0].addresstype) ? hits[0].name || hits[0].display_name.split(',')[0]!.trim() || undefined : undefined };
      } else {
        console.debug('[Map] geocode: camera ref not ready');
      }
    } catch (err) {
      console.debug('[Map] geocode error', err instanceof TypeError ? 'TypeError' : 'Error');
    } return null;
    // cameraRef is a stable React ref — intentionally excluded from deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleCompassResults(entities: MapEntity[], query: string, answer: CompassAnswer | null = null) { const overtaken = overtakenRef.current?.() ?? false; overtakenRef.current = null; if (overtaken) live?.stayFor(entities);
    setCompassOverrideEntities(entities); setHiddenAtSearch(hiddenNow());
    setCompassQuery(query); setCompassAnswer(answer); if (previewDetent === 'collapsed') setPreviewDetent('medium'); // the answer stands on the cards

    // §14 — run the results through the Compass map model rather than rendering
    // them raw. It enforces the 3-5 bound, builds the "WHY THIS OPTION" lines,
    // and (the part that matters) is structurally unable to upgrade a
    // recommendation's confidence or freshness beyond its source: a Compass pick
    // over a stale place stays stale. §37: "Do not let Compass invent live
    // conditions."
    const candidates: CompassMapCandidate[] = entities.map((e, i) => {
      // AskCompassBar projects its results (projectCompassResult), so `payload`
      // is a MapObject here just as it is for every other producer.
      const obj = objectOf(e) ?? undefined;
      return {
        id: rawObjectId(e.id), score: entities.length - i, // the server's order, the best first
        // AskCompassBar projects its results now, so `obj` is always present
        // here and the raw-payload fallback this used to carry is unreachable.
        title: obj?.title ?? 'Suggestion',
        subtitle: obj?.subtitle,
        lat: e.lat,
        lng: e.lng,
        kind: obj?.kind,
        // Carry-through only — never a value this screen invented.
        source: obj
          ? { confidence: obj.confidence, freshness: obj.freshness, activity: obj.activity }
          : undefined,
        // matchesIntent is deliberately absent: whether a candidate matches the
        // §13 intent is a RANKING judgement, and §14 says Compass "reasons over
        // structured state produced elsewhere". The screen cannot know it, and
        // guessing would put a "Matches current intent" line under something
        // nothing verified. buildWhyLines omits the line when the input is absent.
        privacyClass: obj?.privacyClass,
        provenance: obj?.provenance,
        sourceRefs: obj?.sourceRefs,
        detailRoute: obj?.interaction?.detailRoute ?? e.detailRoute,
        distanceKm: obj?.distanceKm ?? null,
        raw: e.payload,
      };
    });
    // A new question starts a new round count — "show me something else" is
    // scoped to one decision, not to the session.
    alternativeRoundRef.current = 0; answeredRef.current = candidates;
    const picked = selectCompassPicks(candidates);
    // `ok:false` means fewer than the §14 minimum survived. Render what there
    // is rather than nothing — but do not pad the list to reach three.
    setCompassPickObjects(
      picked.picks.length > 0 ? (compassPicksToMapObjects(picked.picks) as MapObject[]) : null,
    );
    const nothing = entities.length === 0 ? nothingFound(query, answer) : null; AccessibilityInfo.announceForAccessibility(nothing ? `${nothing.title}. ${nothing.body}` : answerLabel(query, entities.length, answer)); setTimeOffset(NOW_OFFSET); /* it is about now */ if (overtaken) return; area.dropAnswer(); // A server that says what it understood has looked in one city, and the map goes to the pins it found there. Without
    // any it goes to the city that was named, or to an area with the name that was typed: "karaoke" must not end at a shop on the other side of the world, so the command channel, which takes any hit, is not asked.
    if (answer?.city && entities[0]) { setSelectedEntityId(null); area.answeredIn(answer.city, entities); return; } if (answer?.city && answer.cityNamed) { if (answer.city !== area.city) area.choose(legacyToPlace(answer.city), null, (q, signal) => geocodeAndFly(q, signal, false, true), true); return; }
    if (answer) { const name = placeToLookUp(query, answer); if (name) area.answer((q, signal) => geocodeAndFly(q, signal, true), (_camera, look) => look(name), name); } else area.answer(geocodeAndFly, (cameraRef, geocodeAndFly) => flyToCompassQuery(query, cameraRef, geocodeAndFly)); // TM-social MAP-F04: the server command channel; geocodeAndFly only when it is off/unreachable
  } /** "Show me something else": the next picks of the same answer, and the cards go to the first of them that is not in front already. */
  function showPicksOfRound(round: number) { const picks = picksOfRound(answeredRef.current.filter((c) => shownEntities.some((e) => rawObjectId(e.id) === c.id)), round), inFront = rawObjectId(shownEntities[activeIndex]?.id ?? ''), next = picks.find((p) => p.candidate.id !== inFront) ?? picks[0], at = shownEntities.findIndex((e) => rawObjectId(e.id) === next?.candidate.id); if (at < 0) return; setCompassPickObjects(compassPicksToMapObjects(picks) as MapObject[]); area.goElsewhere(); carouselRef.current?.scrollToIndex(at); handleCarouselIndexChange(at); }
  function handleCompassClear() {
    setCompassOverrideEntities(null);
    setCompassQuery(null);
    setCompassPickObjects(null); area.dropAnswer();
  }

  // ── Place entities ──────────────────────────────────────────────────────────
  // Convert fetched DiscoveryPlace objects into MapEntity envelopes so they
  // participate in the carousel / handleSelectEntity flow (same as buddies,
  // events, gems, etc.).  EntityMapLayers filters 'places' out (not a
  // ToggleableEntityType), so the DiscoveryMapView's own visiblePlaces loop
  // remains the sole renderer for place pins — no double rendering.
  const placeEntities = useMemo(
    (): MapEntity<DiscoveryPlace>[] =>
      legacyPlaces
        .filter((p) => p.lat != null && p.lng != null)
        .map((p) => ({
          id: `place:${p.id}`,
          type: 'places' as const,
          lat: p.lat as number,
          lng: p.lng as number,
          payload: p,
          // detailRoute drives navigation in MapCarousel and MapEntityPreviewCard;
          // without it the card falls back to the Discover tab stub.
          // Canonical rows route by their bare uuid so the full place page (living
          // surface + Quick Signal) loads; discovery/OSM rows keep the payload route.
          detailRoute: `/place/${encodeURIComponent(p.canonicalPlaceId ?? p.id)}?placeJson=${encodeURIComponent(JSON.stringify(p))}`,
          actionCapabilities: ['save', 'directions', 'add_to_trip', 'share'] as import('../../src/types/mapTypes.ts').MapActionCapability[],
        })),
    [legacyPlaces],
  );

  // ── §16 / §19 the one layer decision on this screen ─────────────────────────
  // Declared here rather than beside the render pipeline below because the
  // MARKERS need it too: `filterByLayers` was imported and never called, so the
  // Layers sheet wrote preferences that could not reach a drawn pin.
  //
  // `liveCamera` (declared above, before useMapEntities) is where the camera
  // ENDED UP. It takes precedence over cameraZoom/cameraCenter, which are
  // written when the screen COMMANDS a camera move (a carousel swipe, a marker
  // tap) and describe where the camera was SENT. When the two disagree the
  // camera is the authority.
  const worldView = (browseWithoutLocation || choosing || locationState.permissionStatus !== 'unknown') && !origin && !position; useMapToLatePlace(cameraRef, { worldView, place: origin ?? position, zoom: paramZoom, moved: !!liveCamera || area.moved, waits: area.looking || area.wantsMe }); // without a map nothing answers the zoom buttons or a city that is chosen
  const activeZoom = liveCamera?.zoom ?? cameraZoom ?? (worldView ? 1 : paramZoom);
  const zoomBand = zoomRenderBand(activeZoom);

  const layerContext = useMemo(
    () => ({
      ...DEFAULT_LAYER_CONTEXT,
      mode: machine.mode,
      // §16 names zoom and trip state as inputs to automatic relevance, and the
      // screen already knows both — passing the defaults instead told the
      // contextual layers the map was always at city zoom with no trip.
      zoomBand,
      tripActive: tripId != null,
    }),
    [machine.mode, zoomBand, tripId],
  );

  /**
   * The §16 preferences, composed with the legacy `MapFilterSheet` toggle set.
   *
   * Two layer controls coexist (they have different storage keys — see the
   * LayersSheet comment below), and only the legacy one was reaching markers.
   * Now both do, composed so that:
   *
   *   - a legacy toggle that is ON asserts an explicit `on` for the §16 layers
   *     it speaks for. Without this the §16 DEFAULTS (Hidden Gems off, Buddies
   *     off, Trip contextual) would silently delete gem, buddy, trip and crew
   *     pins the user never asked to hide — including from the Gems and Circle
   *     entry points, which would then open onto an empty map;
   *   - an explicit LayersSheet choice OUTRANKS that seed, because it is the
   *     newer and more specific control and `layerPrefs` only ever contains
   *     keys the user actually touched (§16: an explicit choice outranks the
   *     automatic resolution).
   *
   * A legacy toggle that is OFF asserts nothing: `EntityMapLayers` already
   * drops those pins, so the §16 default is left to speak for the layer.
   *
   * Net effect on what is drawn: relative to before, this can only ever REMOVE
   * objects, and only ones a user explicitly switched off.
   */
  const effectiveLayerPrefs = useMemo<LayerPreferences>(() => {
    const seeded: Partial<Record<ToggleableLayerId, 'on'>> = {};
    for (const legacy of TOGGLEABLE_LAYERS) {
      if (!enabledLayers.includes(legacy)) continue;
      for (const layer of LAYERS_FOR_LEGACY_TOGGLE[legacy]) seeded[layer] = 'on';
    }
    return { ...seeded, ...layerPrefs };
  }, [enabledLayers, layerPrefs]);

  /**
   * The kinds the user EXPLICITLY ASKED FOR — the trigger for the owner's
   * "cull, but never to empty" ruling (see `CollisionOptions.requestedKinds`).
   *
   * Two signals, and the second is not optional:
   *
   *  1. `?entityTypes=…`. A deep link that names a layer is the clearest form
   *     of the request: `/map?entityTypes=gems` is the Gems tab's "View on
   *     map", and it is the entry point the ruling was written about — it
   *     passes no `zoom`, so it lands at 11, one band below where §17
   *     introduces `hidden_gem`.
   *
   *  2. An explicit `on` in `effectiveLayerPrefs`. The deep link says "show me
   *     gems now"; the layer switch says "show me gems always". They are the
   *     same request through different doors, and honouring only the first
   *     would blank the gem layer for a user who turned Hidden Gems on in the
   *     §16 sheet and then opened the map from anywhere else — the identical
   *     failure, reached by a different route. It also has to be the COMPOSED
   *     preferences, because this screen must not hold two answers to "is this
   *     layer on": the legacy `MapFilterSheet` toggle is a real user-facing
   *     control, and the seed above already treats its ON state as an explicit
   *     `on` that outranks §16's automatic default.
   *
   * What does NOT count: a `LAYER_DEFAULTS` value. `relevant_places` defaults
   * to `on`, and reading a default as a request would arm the guard for
   * `place` — the most common object on the map — for every user on every
   * screen, which would retire §17's "individual places only from district in"
   * altogether. Absence of a key is the automatic state, not a request.
   *
   * `KIND_TO_ENTITY_TYPE` is many-to-one (the zone and forecast kinds all map
   * to `places` because the legacy renderer had nowhere else to put them), so
   * `?entityTypes=places` nominates `memory` and `safety_notice` too. Harmless
   * by construction: §17 introduces both in the `world` row, so they are never
   * band-culled and the waiver can never have anything to do.
   */
  const requestedKinds = useMemo<MapObjectKind[]>(() => {
    const named = new Set(
      entityTypes.split(',').map((s: string) => s.trim()).filter(Boolean),
    );
    return MAP_OBJECT_KINDS.filter((kind) => {
      if (named.has(KIND_TO_ENTITY_TYPE[kind])) return true;
      const layer = layerForKind(kind);
      return !isAlwaysOnLayer(layer) && (effectiveLayerPrefs[layer] === 'on' || (kind === 'saved_place' && effectiveLayerPrefs.relevant_places === 'on')); // else the ordinary pin stood there without the gold one that goes before it
    });
  }, [entityTypes, effectiveLayerPrefs]);

  /**
   * §15 — is the Time Machine scrubbed AWAY from now?
   *
   * Passport mode is excluded outright: it never opens the §15 control, has no
   * temporal payload, and taking the branch below there would blank it.
   */
  const atTemporalOffset = mode !== 'passport' && !offsetsEqual(timeOffset, NOW_OFFSET);

  /**
   * The objects the §16 decision is made over: the pipeline's INPUT, before any
   * filtering, so a marker can be matched to the object it came from.
   *
   * §15 — AT A NON-NOW OFFSET THE INPUT IS THE TEMPORAL PAYLOAD, and this is
   * the whole of the fix for "the Time Machine shows the wrong data". Only the
   * `permittedObjects` memo used to swap the base, far below; everything
   * upstream of it — this base, the §16 hidden-id set and, decisively, the
   * ENTITY list the marker layer draws from — stayed pinned to the NOW map. So
   * scrubbing to Yesterday drew today's live markers (the entity ids were not
   * among those it had judged, so the "pass anything it never judged"
   * escape hatch waved every one of them through) while the historical payload,
   * which has no entity at all, drew nothing. The user saw today and was told
   * it was yesterday.
   *
   * Swapping it HERE means one base feeds §16 filtering, the entity list and
   * `objects`; §17 and §31 take the pins of that list (`pinSource`), so no two
   * stages disagree about the instant on screen. An offset without data yields
   * an EMPTY base — the honest empty state — never a fallback to today.
   */
  const pipelineBase = atTemporalOffset
    ? temporal.objects
    : (compassPickObjects ?? (tripObjects ?? defaultObjects));

  /**
   * Ids the layers say NO to.
   *
   * Deliberately a HIDDEN set rather than a kept set. `useMapEntities` builds
   * its entities from these very objects (`mapObjectsToEntities` preserves
   * `obj.id`), so the two lists match by id — but the entity list ALSO carries
   * things that are not asked about here: discovery places and passport stamps,
   * which have no MapObject at all, and Compass results, whose PICKS can stand
   * here under an id of their own (`event:<id>` for the result `<id>`).
   * Filtering to a kept set would delete every one of those and blank passport
   * mode outright. An id is dropped only when the pipeline actually looked at
   * it and said no; everything else passes through untouched.
   */
  const layerHiddenIds = useMemo(() => {
    const hidden = new Set<string>();
    if (pipelineBase.length === 0) return hidden;
    const visible = new Set(
      filterByLayers(pipelineBase, effectiveLayerPrefs, layerContext).map((o) => o.id),
    );
    for (const o of pipelineBase) if (!visible.has(o.id)) hidden.add(o.id);
    return hidden;
  }, [pipelineBase, effectiveLayerPrefs, layerContext]);

  // The active entity list.  Priority order:
  //   1. Compass override (active search result)
  //   2. Passport entities when mode=passport
  //   3. Default hook-sourced entities + place entities
  //
  // §15 — at a non-NOW offset the entities ARE the temporal payload, projected
  // through the same envelope useMapEntities uses (`mapObjectsToEntities`
  // copies `obj.id` verbatim, which is what lets the marker filter below match
  // them back to their objects). The NOW sources are all excluded on purpose:
  // `defaultEntities` is today's live map, `placeEntities` is today's Discovery
  // fetch, and a Compass override is a search over the present. None of them is
  // evidence about another instant, and drawing them under a past or future
  // label is exactly §37's "predictions must not look like observations" read
  // in both directions.
  const temporalEntities = useMemo(
    () => mapObjectsToEntities(temporal.objects) as MapEntity[],
    [temporal.objects],
  );
  const allEntities = atTemporalOffset
    ? temporalEntities
    : compassOverrideEntities ?? (
      mode === 'passport' ? passportEntities : [...defaultEntities, ...placeEntities]
    );

  // One list drives the markers AND the carousel, so a card can never advertise
  // a pin the map is not drawing. Identity is preserved when nothing is hidden,
  // which keeps the compass/passport branches referentially stable exactly as
  // before.
  const entities = layerHiddenIds.size === 0
    ? allEntities
    : allEntities.filter((e) => !layerHiddenIds.has(e.id)); /* TR425: the viewer's own layover is drawn and has a card, but it is kept out of `entities`, which decides below where the map opens: a stopover half a world away must not take the camera from the trip. Only a tap or a swipe goes there. It comes last, so every other index stays what it was. Like the pins of the present it follows the Trips layer and the chips, and leaves the map to a Compass answer and to the Time Machine. */ const layoverEntities = useMemo(() => (layoverPins.objects.length === 0 || atTemporalOffset || compassOverrideEntities !== null || !enabledLayers.includes('trips') ? NO_ENTITIES : mapObjectsToEntities(homeVisibleObjects(layoverPins.objects, homeFilter, effectiveLayerPrefs, layerContext)) as MapEntity[]), [atTemporalOffset, compassOverrideEntities, enabledLayers, layoverPins.objects, homeFilter, effectiveLayerPrefs, layerContext]);
  const shownEntities = useMemo(() => (layoverEntities.length === 0 ? entities : [...entities, ...layoverEntities]), [entities, layoverEntities]);
  // ── Carousel state ──────────────────────────────────────────────────────────
  // activeIndex / setActiveIndex come from the map store (carouselIndex / setCarouselIndex).
  const carouselRef = useRef<MapCarouselRef>(null);
  // Tracks whether focusId has already been applied — only snap once on first load.
  const focusAppliedRef = useRef(false);
  // "first mount only" guard — initialization effects (proximity selection,
  // focusId snap) must not run again when the screen re-focuses after a detail
  // push/pop. useFocusEffect handles restoration; this guards the entities effect.
  const hasInitializedRef = useRef(false);
  // The card a swipe, a tap or a link chose. It outlives its sheet: closing that ends the selection, not the choice, and
  // the strip stays on this card while the same pins come again. A new search or another mode starts afresh.
  const chosenCard = useRef<string | null>(null), chosenAmong = useRef<unknown>(null);
  // Set to true immediately before a detail-screen push (via onBeforeNavigate).
  // Lets useFocusEffect distinguish a back-nav re-focus (restore) from a
  // tab-switch re-focus (clear stale selection + re-run proximity).
  const pushedToDetailRef = useRef(false);
  // Guards useFocusEffect from running the tab-switch path on the very first
  // mount — the entities effect already handles proximity on mount, and calling
  // scrollToIndex(_, false) before selection is established breaks the
  // backNavRestoration tests.
  const hasFocusedOnceRef = useRef(false);

  // Auto-select closest entity whenever the entities list changes.
  // If focusId is set and not yet applied, prefer that entity over proximity.
  // On re-focus after back-navigation, selectedEntityId is non-null: if the
  // entity is still in the list, use its index instead of re-computing proximity
  // so the map doesn't flash a reset state.
  useEffect(() => {
    const source = compassFound ?? mode ?? null;
    if (source !== chosenAmong.current) { chosenAmong.current = source; chosenCard.current = null; }
    if (entities.length === 0) {
      // Only reset index to 0 on the very first mount, not on every entities
      // update — avoids clobbering the restored index on a re-fetch.
      if (!hasInitializedRef.current) setActiveIndex(0);
      hasInitializedRef.current = true;
      return;
    }

    hasInitializedRef.current = true;

    // focusId snap: find matching entity and center on it (once only).
    // Accepts both the raw ID (e.g. "abc123") and the prefixed form used by
    // useMapEntities (e.g. "event:abc123") so callers can pass either.
    if (focusId && !focusAppliedRef.current && compassFound === null) { // an answer goes where the answer is
      const focusIndex = entities.findIndex(
        (e) => e.id === focusId || e.id.endsWith(`:${focusId}`),
      );
      if (focusIndex >= 0) {
        focusAppliedRef.current = true;
        chosenCard.current = entities[focusIndex].id;
        setActiveIndex(focusIndex);
        carouselRef.current?.scrollToIndex(focusIndex);
        const entity = entities[focusIndex];
        // §30 FOCUS_OBJECT — frame the deep-linked object WITHOUT selecting it.
        // This snap centres the camera on a focusId without opening its sheet
        // (a marker tap does that via SELECT_OBJECT), so the machine's framing
        // event is FOCUS_OBJECT: camera → the kind's framing, cameraTargetId →
        // the object, selection untouched. Kind comes off the entity's own
        // MapObject; the reducer no-ops on a malformed kind, so a payload-less
        // entity simply leaves the machine framing where it was.
        const focusObj = objectOf(entity);
        if (focusObj) {
          dispatchMapEvent({ type: 'FOCUS_OBJECT', objectId: focusObj.id, objectKind: focusObj.kind });
        }
        if (area.untaken() && cameraRef.current && typeof cameraRef.current.easeTo === 'function') { // the pin can load after the traveler went elsewhere
          cameraRef.current.easeTo({
            center: [entity.lng, entity.lat],
            zoom: zoomForEntity(entity.type),
            duration: 400,
          });
        }
        return;
      }
      // focusId not matched — fall through to proximity selection; camera stays on
      // city default (no crash, per robustness requirement).
    }

    // Restoration path: if returning from a detail screen, selectedEntityId is
    // still set in the store. Use that entity's current index so the carousel
    // doesn't jump to a proximity-sorted position after the entity list re-fetches.
    // selectedEntityId is intentionally excluded from deps (we only want this
    // effect to fire when entities changes, not on every selection change).
    const stayOn = selectedEntityId ?? chosenCard.current;
    if (stayOn) {
      const restoredIndex = shownEntities.findIndex((e) => e.id === stayOn);
      if (restoredIndex >= 0) {
        setActiveIndex(restoredIndex);
        if (restoredIndex !== activeIndex) carouselRef.current?.scrollToIndex(restoredIndex, false); // the same card at another place in the list
        // Camera position is already stored from before the push (Phase 1) —
        // no easeTo needed here.
        return;
      }
    }

    let bestIndex = 0;
    if (userLat != null && userLng != null) {
      let bestDist = Infinity;
      entities.forEach((e, i) => {
        const d = haversineKm(userLat, userLng, e.lat, e.lng);
        if (d < bestDist) { bestDist = d; bestIndex = i; }
      }); if (compassFound && bestDist > 40) bestIndex = 0; // an answer about another city: the best of it, and not the one that happens to lie towards the traveler
    }
    setActiveIndex(bestIndex);
    // Scroll carousel to that card (may not be mounted yet on first render —
    // the FlatList initialScrollIndex handles the initial position instead).
    carouselRef.current?.scrollToIndex(bestIndex);
    // Pan the camera to the selected entity.
    const entity = entities[bestIndex];
    if (!choosing && entity && cameraRef.current && live?.mayGoToPin(entity.id, compassFound ?? mode ?? null) !== false) { // not away from where a hand, a link or "centre on me" put the map
      if (cameraRef.current && typeof cameraRef.current.easeTo === 'function') {
        cameraRef.current.easeTo({
          center: [entity.lng, entity.lat],
          zoom: zoomForEntity(entity.type),
          duration: 400,
        });
      }
    }
  // Deliberately exclude userLat/userLng and selectedEntityId from deps —
  // fire only when the entity list changes, not on location or selection updates.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entities]);

  // What stays free between the controls at the top and the buttons for a chosen pin; the same sum as `bottom` below. Refs, because a drawn pin keeps the handler it was drawn with.
  const pinRoomTop = mapNoticeTop(insets.top), pinShelf = mapBottomLayout({
    windowHeight, safeBottom: insets.bottom, controlsBottom: mapTopControlsBottom(insets.top), buttonsBottom: mapButtonsBottom(insets.top), noticesBottom: pinRoomTop,
    bar: isFlagEnabled('map_search_enabled') ? barHeight : 0, detent: previewDetent, shelfHeight: 0,
  }).shelf, pinRoomBottom = pinShelf === null ? 0 : windowHeight - pinShelf - shelfSizes.pinActions;
  useEffect(() => { pinRoom.current = { top: pinRoomTop, bottom: pinRoomBottom, height: windowHeight }; }, [pinRoomTop, pinRoomBottom, windowHeight]);

  /** Called when the user swipes the carousel to a new card. */
  const handleCarouselIndexChange = useCallback(
    (index: number) => {
      setActiveIndex(index);
      const entity = shownEntities[index];
      if (!entity) return;
      // Keep selectedEntityId on the card the user is actually looking at.
      // mapStore documents this field as "which entity marker / carousel card
      // is active", but only marker taps ever set it, so after a swipe the
      // selected pin stayed on the previously TAPPED entity while the camera
      // and the card moved on — a highlight pointing at the wrong pin. This
      // fires only on real user-driven index changes: handleMomentumScrollEnd
      // guards on clamped !== activeIndex, and the tab-switch and restoration
      // paths call setActiveIndex directly rather than going through here.
      chosenCard.current = entity.id;
      setSelectedEntityId(entity.id);
      const zoom = zoomForEntity(entity.type), centre = pinRoom.current ? centreForPin(entity, zoom, live?.get().bearing ?? 0, pinRoom.current) : { lat: entity.lat, lng: entity.lng };
      // Capture camera position in the store so it can be restored on back.
      setCameraCenter(centre);
      setCameraZoom(zoom);
      if (cameraRef.current && typeof cameraRef.current.easeTo === 'function') {
        cameraRef.current.easeTo({
          center: [centre.lng, centre.lat],
          zoom,
          duration: 400,
        });
      }
    },
    [shownEntities, setCameraCenter, setCameraZoom, setActiveIndex, setSelectedEntityId, live],
  );

  // ── §17 / §31 render pipeline ───────────────────────────────────────────────
  // Order matters and follows §19: layers decide what MAY be drawn, the zoom
  // band decides what is legible at this scale, Time Machine coerces forecasts
  // so they cannot look like observations, and only then does §31 collision
  // decide what actually fits.
  //
  // `activeZoom` / `zoomBand` / `layerContext` are declared with the marker
  // filter above — the markers need the same decision, and one screen must not
  // hold two answers to "is this layer on".
  //
  // §17 is deliberately NOT applied here any more. The pins get it inside
  // `prepareForRender` below, because that is where the "cull, but never to
  // empty" ruling can see whether culling a kind would leave it with nothing —
  // a question this stage cannot answer, since the answer depends on what
  // survives collision. `objects` keeps the same rule for the rest.
  const permittedObjects: MapObject[] = useMemo(() => {
    // §14 — while a Compass query is active this holds the picks and nothing else:
    // "reduces visual noise and highlights approximately three to five best next
    // moves". Every result of the answer still has its pin, and opens (`asPicked`).
    // 1. §16 layers, then §3's chip. homeVisibleObjects composes them in that
    //    order so a chip can only ever narrow what the layers already permit —
    //    a chip must never switch a layer back on.
    // §15 — `pipelineBase` IS the per-offset payload at a non-NOW offset now
    // (predictions / observed history), so this stage no longer picks a second
    // base of its own. It used to, and that was the bug: this memo swapped to
    // `temporal.objects` while the entity list and the §16 hidden-id set kept
    // reading the NOW map, so the two halves of the screen drew different
    // instants. One base, decided once, above.
    const base = pipelineBase;
    // §16 layers still narrow the per-offset payload. In TIME_MACHINE mode the
    // layer context forces `live_activity` on (predictions map to it) and leaves
    // relevant_places on (historical places map to that), so the real payload
    // survives the filter rather than being silently dropped.
    const permitted = homeVisibleObjects(base, homeFilter, effectiveLayerPrefs, layerContext);
    // 2. §15 — the ONE construction point: a forecast becomes kind 'prediction'
    //    and loses any live freshness, so zoneStyle gives it the dashed treatment
    //    (§37). On the temporal payload this is the enforcement pass (a prediction
    //    stays a prediction); on the NOW map it is a no-op.
    return toTemporalObjects(permitted, timeOffset) as unknown as MapObject[];
  }, [
    pipelineBase,
    temporal.objects,
    homeFilter,
    effectiveLayerPrefs,
    layerContext,
    timeOffset,
  ]);

  // Badge counts must use the same layer-aware path as the objects themselves,
  // or a chip can advertise results the map will not draw.
  const chipCounts = useMemo(
    () => homeChipCounts(compassPickObjects ?? defaultObjects, effectiveLayerPrefs, layerContext),
    [compassPickObjects, defaultObjects, effectiveLayerPrefs, layerContext],
  );

  // §15 — the TimeMachineControl's own view of the offset: the city timeline and
  // a representative forecast confidence, derived from the SAME real per-offset
  // payload the map draws (temporal.objects at a non-NOW offset, the NOW map at
  // NOW). An offset with nothing to show yields an empty timeline, which
  // CityTimeline renders as its honest "no city trend" state — never a blank that
  // reads as "nothing is happening".
  const temporalView = useMemo(() => {
    const source = atTemporalOffset ? temporal.objects : (compassPickObjects ?? defaultObjects);
    return buildTemporalView(source, timeOffset);
  }, [atTemporalOffset, timeOffset, temporal.objects, compassPickObjects, defaultObjects]);

  const viewport = useMemo<ScreenViewport>(
    () => ({
      zoom: activeZoom, width: windowWidth, height: windowHeight,
      center: {
        lat: liveCamera?.lat ?? cameraCenter?.lat ?? fallbackLat ?? 0,
        lng: liveCamera?.lng ?? cameraCenter?.lng ?? fallbackLng ?? 0,
      },
    }),
    [activeZoom, liveCamera, cameraCenter, fallbackLat, fallbackLng, windowWidth, windowHeight],
  );
  // What stands on the map as a pin. All of these are judged against each other
  // below, and nothing else is, whatever the chip: a chip, and the map of a
  // trip, narrow `permittedObjects` and not what is drawn. The viewer's layover
  // is not among them (`layoverEntities`): its words have to be read.
  // `entities` is a new list on every render; its sources are not.
  const pinSource = atTemporalOffset
    ? temporalEntities
    : compassOverrideEntities ?? (mode === 'passport' ? passportEntities : defaultEntities);
  const pins = useMemo(
    () => pinObjects(pinSource, enabledLayers).filter((o) => !layerHiddenIds.has(o.id)),
    [pinSource, enabledLayers, layerHiddenIds],
  );
  // The server rounds where a Buddy meets, so several stand on one point at every
  // zoom: three or more stay one bubble with their number.
  const bubbleOf = useMemo(() => buddyBubbles(pins, activeZoom), [pins, activeZoom]);
  const answerOnMap = pinSource === compassOverrideEntities;

  // §31 — collision only among the point-shaped markers. `dropped` is surfaced
  // rather than swallowed: a hidden object the user cannot reach is a silent
  // truncation, and the count is what an "N more" affordance needs.
  //
  // This is also where §17 band culling happens now, because only here is the
  // "cull, but never to empty" ruling decidable: `requestedKinds` lets the
  // resolver waive the band gate for a kind the user asked for when applying it
  // would leave that kind with nothing on screen. The input is pins alone, so no
  // area is waived — §17 keeps its full force over Levels 2-3, where the failure
  // the ruling names (a marker layer that goes blank at the band boundary) does
  // not exist. An answer of Compass is drawn at every zoom.
  const renderResult = useMemo(
    () =>
      prepareForRender(
        pins,
        {
          viewport,
          requestedKinds,
          applyZoomBands: !answerOnMap,
          bubbleOf,
          // §3 — under Gems a gem must not give way to an ordinary place. For You
          // asks for nothing in particular. The chips count the picks of an
          // answer too, so they hold for its pins as well.
          askedFor: homeFilter === 'for_you' ? undefined : (o) => matchesHomeFilter(o, homeFilter),
          promotion: {
            selectedId: machine.selection?.objectId ?? null,
            navigationTargetId: machine.navigation?.destinationObjectId ?? null,
            // §14/§31 — promoteAll recomputes renderingPriority from each
            // object's KIND, so the Compass rung the pick producer stamped is
            // discarded unless the ids are named here, and the "3-5 best next
            // moves" lose to ordinary events. A pick is one under every chip.
            compassRecommendationIds: pinsOfPicks(pins, pipelineBase, answerOnMap),
          },
        },
      ),
    [
      pins,
      pipelineBase,
      answerOnMap,
      bubbleOf,
      homeFilter,
      requestedKinds,
      viewport,
      machine.selection?.objectId,
      machine.navigation,
    ],
  );

  /**
   * Everything §17 says is legible right now — the screen's own view of "what
   * is on the map" under the chosen chip. A requested kind is never culled to
   * empty (see `requestedKinds`). Areas are not waived, and a Buddy has the kind
   * of one: here it would get a circle around it.
   */
  const objects: MapObject[] = useMemo(
    () => permittedObjects.filter(
      (o) => isKindVisibleAtBand(o.kind, zoomBand) || (requestedKinds.includes(o.kind) && !isZoneKind(o.kind)),
    ),
    [permittedObjects, zoomBand, requestedKinds],
  );

  // §5 levels 2-3: zones render beneath everything and skip collision.
  //
  // `crowd_flow` is included even though it is NOT a ZoneKind, and that is
  // deliberate rather than sloppy. This array feeds two layers — ActivityZone
  // and CrowdFlowLayer — and each re-filters for what it draws: ActivityZone
  // keeps only isZoneKind, CrowdFlowLayer keeps only 'crowd_flow'. Filtering to
  // ZONE_KINDS here therefore starved the flow layer of every object it exists
  // to render, so §10 would have gone live and drawn nothing.
  //
  // It must NOT be added to ZONE_KINDS to fix that: a flow is a LineString and
  // ActivityZone draws polygons, so widening the kind list would send it to a
  // renderer that cannot draw it. The feed widens; the vocabulary does not.
  // `traveler_flow` rides the same widening as `crowd_flow`, for the same
  // reason and with the same limit: it is a LineString, so TravelerFlowLayer
  // owns it and ActivityZone must never be asked to draw it. `world_pulse` is
  // NOT listed here — it is a polygon and is a real member of ZONE_KINDS, so
  // isZoneKind already admits it.
  const zoneObjects = useMemo(
    () => objects.filter((o) => isZoneKind(o.kind) || o.kind === 'crowd_flow' || o.kind === 'traveler_flow'),
    [objects],
  );

  /**
   * What the MARKER LAYER draws: the pins that survived §17 and §31, plus
   * everything that is no pin of this layer, which passes through untouched —
   * discovery place pins, passport stamps, the viewer's own layover. Filtering
   * the markers to `kept` alone would delete every one of them and blank
   * passport mode outright.
   *
   * Until this landed the map was handed the raw `entities` array, so the whole
   * declutter stage was computed and thrown away — and the "+N more nearby"
   * chip counted markers that were still on screen, an affordance offering to
   * reveal what was never hidden. Under every chip but For You that was still so
   * for whatever the chip leaves out: nobody judged it, and it was drawn on top
   * of its neighbours.
   *
   * Matched by id because `MapEntity` and `MapObject` are two envelopes over
   * the same object (`mapObjectToEntity` copies `obj.id` verbatim).
   *
   * The CAROUSEL deliberately keeps the full `entities` list: collision.ts is
   * explicit that "a hidden object the user cannot reach is a silent
   * truncation", so a decluttered pin stays reachable as a card.
   */
  const renderedEntities = useMemo(() => {
    if (pins.length === 0) return shownEntities;
    const judged = new Set(pins.map((o) => o.id));
    const kept = new Set(renderResult.kept.map((o) => o.id));
    return shownEntities.filter((e) => kept.has(e.id) || !judged.has(e.id));
  }, [shownEntities, renderResult.kept, pins]);

  /**
   * The "+N more nearby" count — only markers that are genuinely not drawn.
   *
   * Two things make that true, and neither was true before:
   *
   *  1. `renderedEntities` above actually removes them. While the map drew the
   *     raw list this number described objects the user could already see: an
   *     affordance offering to reveal what was never hidden.
   *  2. It is read off the FINAL pass, after the emptiness guard has re-admitted
   *     any waived kind and §31 has re-judged it. A pin the guard put back is
   *     not counted as hidden; one that then lost an overlap is.
   *
   * The chip promises "zoom in to see them", so an object with nothing to reveal
   * must not be counted. None is: the pass is given pins alone.
   *
   * Band drops are deliberately NOT counted. The chip is §31's affordance —
   * "N more nearby", i.e. behind this pin. A kind §17 has not introduced yet is
   * not nearby-and-hidden; it is not part of this altitude's vocabulary.
   */
  const hiddenByCollision = renderResult.collisionDroppedCount;

  // ── §8 the selected MapObject, and its §30 overlays ─────────────────────────
  // What the chip or the trip leaves opens while its pin is drawn, also where `objects` leaves
  // the kind to a closer zoom: a Buddy. Of an answer of Compass every pin that is drawn opens.
  const selectedObject = useMemo(() => {
    const isIt = (o: MapObject) => o.id === machine.selection?.objectId; const pin = renderResult.kept.find(isIt);
    return objects.find(isIt) ?? (pin && (answerOnMap ? asPicked(pin, compassPickObjects) : permittedObjects.find(isIt))) ?? null;
  }, [objects, permittedObjects, renderResult.kept, answerOnMap, compassPickObjects, machine.selection?.objectId]);
  useEffect(() => { if (machine.selection && !selectedObject) dispatchMapEvent({ type: 'CLEAR_SELECTION' }); }, [hiddenCards.category, hiddenCards.topic]); /* the card that was hidden does not open again by itself */ const [whyObject, setWhyObject] = useState<MapObject | null>(null);
  // §25 long-press. A press always has a point under it, so the target is a
  // union: an object when one is under the finger, a bare coordinate otherwise.
  const [longPress, setLongPress] = useState<{
    target: LongPressTarget;
    anchor?: { x: number; y: number } | null;
  } | null>(null);
  const [contributeObject, setContributeObject] = useState<MapObject | null>(null);
  /**
   * §38 arrival prompt. The id of the object whose contribution sheet was opened
   * BY an arrival (not a manual tap), so `contribution_submitted` can carry
   * `prompt: 'arrival'` and close the §38 loop. Compared by id in onSubmit so no
   * manual open path has to know about it; cleared on close.
   */
  const [arrivalPromptId, setArrivalPromptId] = useState<string | null>(null);
  /**
   * §38: picks we have already surfaced the arrival prompt for this session, so
   * a one-tap prompt does not re-fire every time GPS re-enters the radius. A ref
   * (not state) — it must not trigger a re-render or re-run the detector.
   */
  const arrivalPromptedIdsRef = useRef<Set<string>>(new Set());

  // ── §38 arrival one-tap prompt ──────────────────────────────────────────────
  // "The user taps Go There … arrives, and later answers a one-tap prompt about
  // the crowd. That observation re-enters the Live Intelligence pipeline." When
  // the user's real position reaches a Compass Pick they have not yet been asked
  // about, surface the contribution sheet ONCE and mark it arrival-triggered so
  // contribution_submitted carries prompt:'arrival' and closes the loop. Gated
  // on no sheet already being open, so it never yanks the user off something
  // they are already doing. detectArrivalPick is pure and fail-closed.
  useEffect(() => {
    if (mode === 'passport') return;
    // §22 gate, and it MUST be here — above detectArrivalPick and above the
    // arrivalPromptedIdsRef.current.add() below. Returning after the add would
    // correctly keep the sheet shut, but would also burn the pick as
    // already-prompted for the rest of the session: turn the flag on and that
    // pick never prompts again. A silent under-count, not a closed door.
    if (!contributionsEnabled) return;
    if (contributeObject !== null) return; // don't interrupt an open sheet
    if (userLat == null || userLng == null) return;
    const pick = detectArrivalPick(
      { lat: userLat, lng: userLng },
      compassPickObjects ?? compassPicked, // also of a search that ended when the traveler left the map
      arrivalPromptedIdsRef.current,
    );
    if (!pick) return;
    arrivalPromptedIdsRef.current.add(pick.id);
    setArrivalPromptId(pick.id);
    setContributeObject(pick);
  }, [mode, userLat, userLng, compassPickObjects, compassPicked, contributeObject, contributionsEnabled]);

  /**
   * §25 `report` on a person or a listing. Held as the OBJECT rather than a
   * boolean so the sheet's subject cannot drift from the thing that was
   * reported when the selection changes underneath it.
   */
  const [reportTarget, setReportTarget] = useState<MapObject | null>(null);
  /** §25 `save` — the subject of the wishlist picker, null when it is closed. */
  const [saveTarget, setSaveTarget] = useState<AddToTripPayload | null>(null);
  const [meetTarget, setMeetTarget] = useState<MeetTarget | null>(null);
  const [meetSurface, setMeetSurface] =
    useState<'action_rail' | 'long_press' | 'place_sheet'>('action_rail');

  // ── §12 Locate My Friends ───────────────────────────────────────────────────
  // The session id is the whole mount condition. It is NOT gated on a feature
  // flag: the panel handles `enabled: false` itself, and its Leave control
  // renders unconditionally — gating the mount would reintroduce exactly the
  // stranding bug the un-gated DELETE route was written to prevent.
  const [locateSessionId, setLocateSessionId] = useState<string | null>(null);
  const [locateStarting, setLocateStarting] = useState(false);
  const locateEpoch = useRef(0);
  useEffect(() => {
    const resetLocateState = () => {
      locateEpoch.current++;
      setLocateSessionId(null);
      setLocateStarting(false);
    };
    resetLocateState();
    const unsubscribe = subscribeMapTelemetryOwner(resetLocateState);
    return () => {
      locateEpoch.current++;
      unsubscribe();
    };
  }, [userId]);
  // §12 "temporary and auto-expiring": the session's lifetime is CHOSEN here,
  // not baked in. Defaults to two hours (the length the old frozen chip used)
  // and every offered option is ≤ the server's 12h cap.
  const [locateTtlMinutes, setLocateTtlMinutes] = useState<number>(
    DEFAULT_LOCATE_FRIENDS_TTL_MINUTES,
  );

  const startLocateFriends = useCallback(
    async (scope: { kind: 'trip' | 'circle' | 'event' | 'plan'; id: string }, ttlMinutes: number) => {
      // Last line of defence before a session is started: a TTL outside the
      // server's [1, 720]-minute window never reaches the API. There is no
      // default here — an unusable value is refused, not silently corrected.
      if (!isTtlWithinBound(ttlMinutes)) return;
      const telemetryOwner = captureMapTelemetryOwner();
      if (!telemetryOwner) return;
      const requestEpoch = locateEpoch.current;
      setLocateStarting(true);
      const res = await startLocateFriendsSession({
        groupScopeKind: scope.kind,
        groupScopeId: scope.id,
        // §12 "temporary and auto-expiring" — required, never defaulted here.
        ttlMinutes,
      }).catch(() => null);
      if (!telemetryOwner.isCurrent() || requestEpoch !== locateEpoch.current) return;
      setLocateStarting(false);
      if (!res || !res.ok || !res.data.session) return;

      setLocateSessionId(res.data.session.id);
      // §35 crew_locate_started, with the rung ACTUALLY requested after the
      // purpose ceiling was applied — not the one this screen asked for.
      if (telemetryOwner?.isCurrent()) emitMapEvent('crew_locate_started', {
        crewSize: countBucket(0),
        requestedPrecision: res.data.requestedClass,
        ttl: durationBucketMs(ttlMinutes * 60_000),
        source: machine.mode === 'TRIP' ? 'trip_map' : 'action_rail',
      });
    },
    [machine.mode],
  );
  /**
   * §25 "Create checkpoint" — §12's manual rung, into the live group session.
   *
   * The session id is the whole precondition, and it is the SAME value the menu
   * was gated on (`checkpointScopeId` below): with no session there is nobody
   * the checkpoint could reach, which is why the row is disabled rather than
   * this function guessing at a scope.
   *
   * The label comes from `describeTarget` — the object's own title, or the
   * coarsened coordinate for a press on bare map — so the name the group reads
   * is the name the menu showed the user in its header. What is NOT sent is the
   * pressed point; see `publishManualCheckpoint`.
   *
   * A refusal is reported, not swallowed: the ladder can decline (`stored:
   * false`) and so can the transport, and a checkpoint the group never received
   * must not look like one they did.
   */
  const dropCheckpoint = useCallback(
    async (target: LongPressTarget) => {
      if (!locateSessionId) return;
      const label = describeTarget(target);
      const res = await publishManualCheckpoint({ sessionId: locateSessionId, label }).catch(
        () => null,
      );
      if (!res || !res.ok || !res.data.stored) {
        Alert.alert('Could not drop the checkpoint', 'Please try again.');
        return;
      }
      Alert.alert('Checkpoint dropped', `Your group can see “${label}”.`);
    },
    [locateSessionId],
  );

  /** §35 alternative_requested: which round of "show me something else" this is. */
  const alternativeRoundRef = useRef(0);

  const overlayOpen = (o: 'INTENT' | 'LAYERS' | 'FILTERS' | 'SEARCH') =>
    machine.overlays.includes(o);

  /**
   * §25 action dispatch, shared by the persistent rail and the §8 Live Place
   * sheet.
   *
   * EVERY value in `MAP_ACTIONS` is handled here. That is a deliberate
   * invariant, not a coincidence: the rail draws four fixed slots, but the
   * sheet renders `orderedActions(obj)` — whatever the projection declared —
   * so any action a projection offers and this switch omits becomes a rendered
   * button that silently does nothing when pressed. `default` therefore exists
   * only for a null-ish slug at runtime, never as a resting place for an
   * action someone still has to wire. `mapActionDispatch.component.test.tsx`
   * pins the completeness so the next action added to the union cannot land
   * offered-but-inert.
   *
   * Routes to the SAME flows MapEntityActionRow already uses, rather than
   * reimplementing them — two navigate paths would drift.
   */
  const askCompassHere = useCallback((about?: string | null) => { dispatchMapEvent({ type: 'ENTER_MODE', mode: 'COMPASS' }); if (about) router.push({ pathname: '/(tabs)/ai', params: { prefillMessage: about } } as never); else if (isFlagEnabled('map_search_enabled')) setAskNow((n) => n + 1); else router.push('/(tabs)/ai' as never); }, [dispatchMapEvent, isFlagEnabled]); /* the mode alone shows nothing; without the bar its own page takes the question */ const handleMapAction = useCallback(
    (action: MapAction, obj: MapObject | null) => {
      // The rail renders with nothing selected too, so a null subject is a
      // normal state rather than a bug — the action simply has no object.
      if (!obj) return;
      const c = centroidOf(obj.geometry);
      switch (action) {
        case 'navigate':
          // §30 START_NAVIGATION — §5 gives active navigation standing camera
          // precedence, so the machine enters FOCUS_ROUTE and promotes THIS
          // object's pin (renderResult reads navigation.destinationObjectId).
          // Routing itself is the device's maps app (openInMaps), which has no
          // in-app session to observe; END_NAVIGATION fires when the user
          // returns to Portava (the AppState effect below). routeId must be a
          // non-empty string for the reducer to accept it.
          dispatchMapEvent({
            type: 'START_NAVIGATION',
            routeId: `route:${rawObjectId(obj.id)}`,
            destinationObjectId: obj.id,
          });
          if (c) { void contributeNavigationIntent(c); openInMaps(c.lat, c.lng); }
          return;
        case 'contribute':
          // Declared in MAP_ACTIONS but not currently emitted by any projector
          // (they all offer `report` on a contributable object instead). Gated
          // anyway so the door is shut wherever it is eventually opened — the
          // REAL entry point is the `report` branch below.
          if (!contributionsEnabled) return;
          setContributeObject(obj);
          return;
        case 'ask_compass':
          askCompassHere(compassQuestionAbout(obj));
          return;
        case 'view':
          if (obj.interaction?.detailRoute) router.push(obj.interaction.detailRoute as never);
          return;
        case 'meet_here':
          setMeetSurface('action_rail');
          setMeetTarget({ kind: 'object', object: obj });
          return;
        case 'add_to_trip':
          // Opens a flow this screen does not own (the plan picker). Navigating
          // to the detail surface is the honest step; a fake confirmation here
          // would be worse than the handoff.
          if (obj.interaction?.detailRoute) router.push(obj.interaction.detailRoute as never);
          return;
        case 'save':
          // The SAME picker MapEntityActionRow opens, given the same payload
          // shape. Offered by livePlaceModel and clientProjection; until now it
          // fell through `default` and the button did nothing.
          setSaveTarget(savePayloadForObject(obj));
          return;
        case 'share':
          void shareMapObject(obj);
          return;
        case 'join':
          void joinMapObject(obj, compassPickObjects !== null ? 'compass' : 'map');
          return;
        case 'message':
          void messageMapObject(obj);
          return;
        case 'follow':
          void followMapObject(obj);
          return;
        case 'block':
          blockMapObject(obj);
          return;
        case 'book':
          // A buddy pin's booking surface IS its detail route — the same push
          // `MapEntityActionRow`'s Book button makes. Reading it off the object
          // rather than rebuilding `/(rent-a-buddy)/buddy/:id` here keeps one
          // definition of where a buddy lives.
          if (obj.interaction?.detailRoute) router.push(obj.interaction.detailRoute as never);
          return;
        case 'report':
          // TWO different things are called `report`, and routing one into the
          // other's flow is the failure that matters. A CONTRIBUTABLE object
          // means "report what is here" — an observation about a place, which is
          // the contribution sheet, exactly as the long-press menu routes it.
          // Anything else is a MODERATION report about a person or a listing,
          // which is the ReportSheet. A harassment report must never land in a
          // place-observation flow.
          //
          // §22 GATE. With capture switched off a contributable object's Report
          // does NOTHING — the button is hidden by LivePlaceSheet and the
          // long-press row is disabled-with-reason, so this is the backstop for
          // any caller that hands the action over anyway. It deliberately does
          // NOT fall through to setReportTarget: routing a place-observation
          // into the human-moderation queue is the exact inversion the comment
          // above forbids, and "the button still does something" is not a reason
          // to file the wrong kind of report.
          if (obj.interaction?.contributable) {
            if (!contributionsEnabled) return;
            setContributeObject(obj);
          } else {
            setReportTarget(obj);
          }
          return;
        case 'create_checkpoint':
          // §12: a checkpoint is a manual position report INTO a group or event
          // map. With no session there is nobody to tell — the long-press menu
          // disables the row with this reason, and the sheet has no disabled
          // state, so it is said here rather than failing silently.
          if (!locateSessionId) {
            Alert.alert('No group map active', 'Join a group or event map to drop a checkpoint.');
            return;
          }
          void dropCheckpoint(objectTarget(obj));
          return;
        default:
          return;
      }
    },
    // `contributionsEnabled` MUST be listed. Flags arrive from a fetch, so on
    // the first render it is false for every session; memoising this callback
    // without it would freeze that first-render `false` in place and the §22
    // entry point would stay dead even after the flag is switched on.
    [
      dispatchMapEvent, askCompassHere,
      compassPickObjects,
      locateSessionId,
      dropCheckpoint,
      contributionsEnabled,
    ],
  );

  /**
   * §25 long-press — the gesture that opens the menu.
   *
   * Until this existed, `longPress` was state with no producer: the menu was
   * mounted, its seven rows resolved correctly, and nothing on the map could
   * ever set a target. The native map is the only thing that can report where a
   * press landed on the ground, so the gesture starts there and `pressTarget`
   * turns the point into §25's union.
   *
   * WHAT IS PRESSABLE IS WHAT §31 SAYS IS DRAWN. `renderResult.kept` is the
   * collision-resolved marker set — the pins that are on the map, under every
   * chip — and `zoneObjects` is Levels 2-3. Testing the
   * press against anything wider would let a finger land on an object the map
   * decided not to show, which is the §31 truncation problem in reverse.
   *
   * The anchor is the press point in the map view's own pixels. The map fills
   * this screen, so that is the window point the menu opens under; the menu
   * clamps it to the viewport itself, and falls back to centred if it is
   * missing.
   */
  const handleMapLongPress = useCallback(
    (press: { lat: number; lng: number; screenX?: number; screenY?: number }) => {
      const inBubble = buddyBubbles(renderResult.kept, activeZoom); const target = longPressTargetAt( // in a bubble they have no pin where they are
        { markers: renderResult.kept.filter((pin) => !inBubble.has(pin.id)).map((pin) => answerOnMap ? asPicked(pin, compassPickObjects) : pin), areas: zoneObjects },
        { lat: press.lat, lng: press.lng, zoom: activeZoom },
      );
      setLongPress({ target, anchor: press.screenX === undefined || press.screenY === undefined ? null : { x: press.screenX, y: press.screenY } });
    },
    [renderResult.kept, answerOnMap, compassPickObjects, zoneObjects, activeZoom],
  );

  /** Called when the user taps a marker on the map. */
  const handleSelectEntity = useCallback(
    (entity: MapEntity) => {
      const index = shownEntities.findIndex((e) => e.id === entity.id);
      if (index < 0 || choosing) return;
      setActiveIndex(index);
      chosenCard.current = entity.id;
      setSelectedEntityId(entity.id);
      // Capture camera position so it survives a detail-screen push.
      setCameraCenter({ lat: entity.lat, lng: entity.lng });
      setCameraZoom(zoomForEntity(entity.type));
      carouselRef.current?.scrollToIndex(index); const layover = layoverMarker(entity); if (layover && !pushedToDetailRef.current) { pushedToDetailRef.current = true; router.push(layover.route as never); } // TR425: this marker says which layover it is, so a tap opens it, and a double tap opens it once; coming back restores the map as from a card
      const bearing = live?.get().bearing ?? 0, room = pinRoom.current;
      if (!layover && room && settledAt.current && pinIsCovered(entity, settledAt.current, bearing, room)) { // the buttons that come up for it would lie on the pin
        const { lat, lng } = centreForPin(entity, settledAt.current.zoom, bearing, room);
        cameraRef.current?.easeTo?.({ center: [lng, lat], duration: 400 });
      }
    },
    [shownEntities, choosing, setActiveIndex, setSelectedEntityId, setCameraCenter, setCameraZoom, live],
  );

  /**
   * Called when the user taps a venue/place pin in DiscoveryMapView.
   * Converts the DiscoveryPlace to its MapEntity ID and delegates to
   * handleSelectEntity so the carousel scrolls to the matching card.
   */
  const handleSelectPlace = useCallback(
    (place: DiscoveryPlace) => {
      const entityId = `place:${place.id}`;
      const entity = entities.find((e) => e.id === entityId);
      if (entity) handleSelectEntity(entity);
    },
    [entities, handleSelectEntity],
  );

  // ── Back-navigation state restoration / tab-switch stale-selection clear ──
  // useFocusEffect fires every time the screen gains focus — both after a
  // back-nav from a detail screen and after a tab switch.
  //
  // We use pushedToDetailRef to tell these two cases apart:
  //   • true  → the focus came from popping a detail push → restore
  //   • false → the focus came from a tab switch (or first mount) → clear
  //
  // IMPORTANT — empty deps / ref-backed values:
  // React Navigation re-fires useFocusEffect whenever the callback reference
  // changes, even while the screen is already focused.  A non-empty dep array
  // would therefore run the stale-selection clear on every selection change or
  // entity refresh — not just on real tab-switch focus events.  All dynamic
  // values are mirrored into refs so the callback is always the same object.
  const _fe_selectedEntityId = useRef(selectedEntityId);
  _fe_selectedEntityId.current = selectedEntityId;
  const _fe_activeIndex = useRef(activeIndex);
  _fe_activeIndex.current = activeIndex;
  const _fe_entities = useRef(entities);
  _fe_entities.current = entities;
  const _fe_userLat = useRef(userLat);
  _fe_userLat.current = userLat;
  const _fe_userLng = useRef(userLng);
  _fe_userLng.current = userLng;
  const _fe_setSelectedEntityId = useRef(setSelectedEntityId);
  _fe_setSelectedEntityId.current = setSelectedEntityId;
  const _fe_setActiveIndex = useRef(setActiveIndex);
  _fe_setActiveIndex.current = setActiveIndex;
  const _fe_setCompassOverrideEntities = useRef(setCompassOverrideEntities);
  _fe_setCompassOverrideEntities.current = setCompassOverrideEntities;
  const _fe_setCompassQuery = useRef(setCompassQuery);
  _fe_setCompassQuery.current = setCompassQuery;

  useFocusEffect(
    useCallback(() => {
      if (!hasFocusedOnceRef.current) {
        hasFocusedOnceRef.current = true;
        // First mount: entities effect owns proximity selection. The only
        // restoration that can happen here is if selectedEntityId was already
        // set in the store before mount (tests simulate this; production always
        // starts null). Never run the tab-switch clear on first mount.
        if (!_fe_selectedEntityId.current) return;
        carouselRef.current?.scrollToIndex(_fe_activeIndex.current, false);
        return;
      }

      if (pushedToDetailRef.current) {
        // Back-nav: restore the previously selected entity's carousel position.
        pushedToDetailRef.current = false;
        if (!_fe_selectedEntityId.current) return;
        carouselRef.current?.scrollToIndex(_fe_activeIndex.current, false);
      } else {
        // Tab-switch: clear any stale selectedEntityId and Compass search state
        // so the map doesn't open with a ghost highlight or stale search results,
        // then snap the carousel to the proximity-nearest entity.
        chosenCard.current = null;
        _fe_setSelectedEntityId.current(null);
        _fe_setCompassOverrideEntities.current(null);
        _fe_setCompassQuery.current(null);
        const ents = _fe_entities.current;
        if (ents.length === 0) return;
        let bestIndex = 0;
        const lat = _fe_userLat.current;
        const lng = _fe_userLng.current;
        if (lat != null && lng != null) {
          let bestDist = Infinity;
          ents.forEach((e, i) => {
            const d = haversineKm(lat, lng, e.lat, e.lng);
            if (d < bestDist) { bestDist = d; bestIndex = i; }
          });
        }
        _fe_setActiveIndex.current(bestIndex);
        carouselRef.current?.scrollToIndex(bestIndex, false);
      }
    // Empty deps — all dynamic values read through refs above. Keeps the
    // callback stable so useFocusEffect fires ONLY on true navigation focus
    // transitions, never on in-focus dep changes (selection updates, entity refreshes).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  // Web: show static placeholder.
  if (Platform.OS === 'web') {
    return <WebPlaceholder />;
  }

  // Permission denied with no coords at all: show prompt card.
  const permDenied = locationState.permissionStatus === 'denied' || locationState.permissionStatus === 'unavailable';
  const hasNoCoords = !origin && !position;
  if (permDenied && hasNoCoords && !browseWithoutLocation) {
    return <PermissionPrompt onBrowse={() => setBrowseWithoutLocation(true)} />;
  }

  // Permission denied but we have city/destination coords — show an inline banner
  // instead of blocking the map entirely.
  const showCityLocationBanner = permDenied && !hasNoCoords && !choosing;

  // Below open cards, and on a small phone, the bar is only its text field: with everything there would be no map left between them and the header.
  const barCompact = (previewDetent !== 'collapsed' || windowHeight < 700) && !asking;
  // The lines below the controls: how many stand there before the one about what was not read, which is only away while another hour is chosen.
  const placesAreFew = !choosing && (legacyPlacesActive ? placesPartial && places.length > 0 : projectedPlacesActive && !!placesUnread && !atTemporalOffset && compassOverrideEntities === null && shownEntities.some(isProjectedPlaceEntity));
  const modeRung = Number(showCityLocationBanner) + Number(placesAreFew), noticesAbove = modeRung + Number(mode === 'passport' || mode === 'circle');
  const mapUnread = !choosing && (!!entitiesError || !!unreadLayers?.length || layoverPins.unread); const readMapAgain = () => { if (layoverPins.unread) void layoverPins.refresh(); if (entitiesError || unreadLayers?.length) refreshEntities(); };
  // What the open cards are told of it. While they have nothing else to show and nothing at all was read, the card says it with its own button, and the notice above would only say it again.
  const chooseCity = worldView && !liveCamera && !mode && compassOverrideEntities === null ? () => setCityOpen(true) : undefined, partlyRead = !entitiesError && (!unreadLayers?.length || enabledLayers.some((l) => !unreadLayers.includes(l)));
  const searched = compassOverrideEntities !== null, retryOnCard = mapUnread && mode !== 'passport' && !atTemporalOffset && !searched ? readMapAgain : undefined;
  const cardSaysIt = !!retryOnCard && !chooseCity && !partlyRead && !(legacyPlacesActive && (placesLoading || placesError || placesEmpty)) && shownEntities.length === 0 && previewDetent !== 'collapsed' && !asking, unreadRung = Number(mapUnread && !cardSaysIt), nothingRead = (entitiesLoading || (!!retryOnCard && !partlyRead)) && shownEntities.length === 0 && defaultObjects.length === 0 && legacyPlaces.length === 0 && !searched; // not yet, or not at all: then "0" would say that nothing is here
  const noticesBottom = mapNoticeTop(insets.top) + noticeRung * (noticesAbove + unreadRung + Number(!!area.notFound) + Number(!!staleness));
  const bottom = mapBottomLayout({
    windowHeight, safeBottom: insets.bottom, controlsBottom: mapTopControlsBottom(insets.top), buttonsBottom: mapButtonsBottom(insets.top),
    noticesBottom,
    bar: isFlagEnabled('map_search_enabled') ? barHeight : 0, detent: previewDetent, shelfHeight,
  });
  // On a small phone "+N more nearby" lay behind the line that says what is missing, and neither could be read. It is back when the cards are closed.
  const moreFits = bottom.shelf !== null && windowHeight - bottom.shelf - MAP_BUTTON >= noticesBottom;
  const onShelf = shelfParts({
    room: bottom.shelfRoom, chips: shelfSizes.chips, pinActions: selectedObject ? shelfSizes.pinActions : null, timeMachine: machine.capabilities.TIME_MACHINE ? shelfSizes.timeMachine : null,
    livePulse: pulseItems.length > 0 && !compassQuery && !selectedObject ? shelfSizes.livePulse : null,
  });
  const measured = (part: keyof typeof shelfSizes) => (e: LayoutChangeEvent) => {
    const height = Math.round(e.nativeEvent.layout.height);
    setShelfSizes((sizes) => (sizes[part] === height ? sizes : { ...sizes, [part]: height }));
  };
  const projectedCount = shownEntities.filter(isProjectedPlaceEntity).length; // "0 places" only where they were read: another hour never brings any, and a search says what it found itself
  const placesKnown = placesOnMap({ asked: placesWanted && !chooseCity && !atTemporalOffset, brings: projectedPlacesActive && !searched, count: projectedCount + legacyPlaces.length, loading: !searched && (entitiesLoading || gatewayVerdictPending), failed: !searched && (!partlyRead || placesUnread), own: legacyPlacesActive ? { loading: placesLoading, failed: !!placesError } : null });
  const MapComponent = DiscoveryMapView!;
  return (
    <View style={s.root}><FrontStatusBar style="light" />
      {/* Full-screen map — externalCameraRef wires MapTopControls' recenter
          button to the Camera element rendered inside DiscoveryMapView.
          Entity layers (Buddies, Events, Gems, Trips, Friends) are injected
          via entities/enabledEntityLayers props. */}
      <MapComponent
        places={legacyPlaces} projectedPlaces={projectedCount} placesAsked={placesKnown !== 'off'} placesLoading={placesKnown === 'loading'} placesError={placesKnown === 'failed' ? 'Places did not load' : null} narrow={windowWidth < 360 * fontScale}
        onSelectPlace={handleSelectPlace}
        fallbackLat={cameraCenter?.lat ?? fallbackLat}
        fallbackLng={cameraCenter?.lng ?? fallbackLng}
        fallbackZoom={cameraZoom ?? paramZoom}
        allowWorldView={worldView}
        userLat={userLat}
        userLng={userLng}
        externalCameraRef={cameraRef}
        entities={renderedEntities}
        zoneObjects={zoneObjects}
        enabledEntityLayers={enabledLayers} transportLayerOn={resolveLayers(effectiveLayerPrefs, layerContext).transport.visible} // census-map M122 (lead ruling D-36a): the Transport layer restyles the base map
        onSelectEntity={handleSelectEntity}
        selectedEntityId={selectedEntityId}
        onCameraChange={handleCameraChange} onRest={(at) => { settledAt.current = at; }}
        onCameraUnsettled={protectArea ? protect.unsettle : undefined}
        // §30: a user drag/pinch hands the camera to the machine (FREE_EXPLORE).
        // Gated inside DiscoveryMapView on the SDK's userInteraction flag, so a
        // programmatic easeTo (recenter, carousel, focus) never lands here.
        onUserPan={() => { area.leave(); dispatchMapEvent({ type: 'USER_PANNED' }); }} onRecenter={area.goToMe /* its own button */}
        filterRowOffset={mapTopControlsBottom(insets.top) /* the All / Picks / Venues row stands under the chips, at the left */} topInset={mapTopControlsBottom(insets.top) + MAP_BUTTON + MAP_GAP /* and the map's legend and travelers buttons under Recenter, in the column at the right: with no topInset they sat behind the status bar and MapHeader */}
        onLongPressMap={choosing ? undefined : handleMapLongPress}
      />

      {/* ── §3 header: menu · city/area · search · layers ─────────────────── */}
      <MapHeader
        topInset={insets.top}
        city={area.name /* the chosen city, that of the link, or the place the map opened on: whichever is on the screen */}
        besideBack // no menu here: it went back, as "Back" (MapTopControls) does, which now stands beside this field
        onCityPress={() => setCityOpen(true)}
        onSearchPress={() => dispatchMapEvent({ type: 'OPEN_OVERLAY', overlay: 'SEARCH' })}
        onLayersPress={() => dispatchMapEvent({ type: 'OPEN_OVERLAY', overlay: 'LAYERS' })}
      />

      {/* ── §3 filter chips: For You · Live · People · Events · Gems ────────
          A transient lens over what the layers already permit — never a way to
          switch a layer back on. */}
      <MapFilterChips
        topInset={mapHeaderStackOffset(insets.top)}
        active={homeFilter}
        counts={chipCounts} loading={nothingRead} besideFilters
        onSelect={setHomeFilter}
      />

      {/* Floating top controls: Back, Recenter, Filters */}
      <MapTopControls
        cameraRef={cameraRef}
        userLat={userLat != null && Number.isFinite(userLat) ? userLat : null}
        userLng={userLng != null && Number.isFinite(userLng) ? userLng : null}
        fallbackLat={fallbackLat}
        fallbackLng={fallbackLng}
        // The header owns the city name now; showing it twice is noise.
        title={null}
        topInset={mapTopControlsBottom(insets.top)} backTop={insets.top} filtersTop={mapHeaderStackOffset(insets.top)}
        onFiltersPress={() => dispatchMapEvent({ type: 'OPEN_OVERLAY', overlay: 'FILTERS' })}
        // §30 RECENTER — return camera control to the machine (FOLLOW_USER).
        // The button's own easeTo does the move; this records the intent.
        onRecenter={() => { area.goToMe(); dispatchMapEvent({ type: 'RECENTER' }); }} finding={!!findingMe} // no position: ask for one, and where the phone refuses, show the way to Settings
        onFindMe={() => { area.findMe(); void requestLocation().catch(() => {}).then(() => setBrowseWithoutLocation(false)); }} />

      {/* §3 floating controls: zoom in/out + orientation reset (compass → N), from activeZoom — the camera's REAL zoom — so a
          tap is one level from where the map is. Not while somebody asks Compass: above the keyboard they would lie on
          "Send", and another layer for the bar would move its text field, which closes the keyboard. ProtectAreaPanel has its own. */}
      {asking || choosing || bottom.zoom === null ? null : <MapFloatingControls
        cameraRef={cameraRef}
        zoom={activeZoom}
        bottomInset={bottom.zoom} onMiddleMenu={liveCamera ? () => handleMapLongPress({ lat: liveCamera.lat, lng: liveCamera.lng }) : undefined}
      />}

      {/* Places loading indicator — small spinner overlay while getDiscoveryPlaces
          is in-flight.  Rendered over the map (not in the carousel) so the user
          sees immediate feedback even before the carousel area appears. */}
      {legacyPlacesActive && placesLoading ? (
        <View style={s.placesLoadingOverlay} pointerEvents="none">
          <ActivityIndicator size="small" color={mapInk.words} />
        </View>
      ) : null}

      {/* Bottom carousel — floats above the AskCompassBar; z-index below MapTopControls */}
      <MapCarousel
        ref={carouselRef}
        entities={shownEntities}
        // §35: the carousel cannot infer this. A decisionId stays live across
        // the whole accept -> route -> arrive -> contribute loop, so "a decision
        // is open" is not the same claim as "these cards are that decision's
        // options".
        compassResults={compassOverrideEntities !== null} noAnswer={compassQuery && compassFound?.length === 0 && !atTemporalOffset ? { ...nothingFound(compassQuery, compassAnswer), onBack: handleCompassClear } : undefined}
        activeIndex={activeIndex}
        onIndexChange={(index) => { area.goElsewhere(); handleCarouselIndexChange(index); }}
        onFiltersPress={() => dispatchMapEvent({ type: 'OPEN_OVERLAY', overlay: 'FILTERS' })} onChooseCity={chooseCity} mapPartlyRead={partlyRead} onMapRetry={retryOnCard}
        onBeforeNavigate={() => { pushedToDetailRef.current = true; }}
        passportLoading={mode === 'passport' ? passportLoading : undefined}
        passportError={mode === 'passport' ? passportError : undefined}
        onPassportRetry={mode === 'passport' ? handlePassportRetry : undefined}
        // Before the first answer nothing is known, and "No results nearby" would be an answer. With every layer off, nothing is asked.
        placesLoading={legacyPlacesActive ? placesLoading : entitiesLoading && mode !== 'passport' && enabledLayers.length > 0 && !atTemporalOffset && compassOverrideEntities === null && !worldView}
        placesError={legacyPlacesActive ? placesError : undefined}
        placesEmpty={legacyPlacesActive ? placesEmpty : undefined}
        onPlacesRetry={legacyPlacesActive ? handlePlacesRetry : undefined}
        style={[
          s.carousel,
          { bottom: bottom.card, maxHeight: bottom.cardMax }, asking && s.away, choosing && s.away, // where the bar is while the keyboard is open
        ]}
      />

      {/* City-location banner — shown when location permission is denied but
          city/destination coords are available so the map still renders. Every notice here hangs under the floating header stack (mapNoticeTop — what the traveller saw before is there). */}
      {showCityLocationBanner ? (
        <View style={[s.cityBanner, { top: mapNoticeTop(insets.top) }]} pointerEvents="none">
          <AlertTriangle size={17} color={mapInk.accent} strokeWidth={2.3} />
          <Text style={s.cityBannerText} numberOfLines={2} maxFontSizeMultiplier={maxTextScale.control}>
            Using city location. Turn on location for better results
          </Text>
        </View>
      ) : null}
      {placesAreFew ? (<View style={[s.cityBanner, { top: mapNoticeTop(insets.top) + (showCityLocationBanner ? noticeRung : 0) }]} pointerEvents="none" testID="map-places-partial"><AlertTriangle size={17} color={mapInk.accent} strokeWidth={2.3} /><Text style={s.cityBannerText} numberOfLines={2} maxFontSizeMultiplier={maxTextScale.control}>{listPartialNotice('places', 'map')}</Text></View>) : null}{area.notFound ? (<View style={[s.cityBanner, { top: mapNoticeTop(insets.top) + noticeRung * (noticesAbove + unreadRung) }]} pointerEvents="none" testID="map-city-not-found" accessibilityLiveRegion="polite"><AlertTriangle size={17} color={mapInk.accent} strokeWidth={2.3} /><Text style={s.cityBannerText} numberOfLines={2} maxFontSizeMultiplier={maxTextScale.control}>{area.notFound}</Text></View>) : null}
      {/* Passport mode banner */}
      {mode === 'passport' ? (
        <View style={[s.cityBanner, { top: mapNoticeTop(insets.top) + modeRung * noticeRung }]} pointerEvents="none">
          <Stamp size={17} color={mapInk.accent} strokeWidth={2.3} /><Text style={s.cityBannerText} numberOfLines={2} maxFontSizeMultiplier={maxTextScale.control}>Passport map · your travel stamps</Text>
        </View>
      ) : mode === 'circle' ? (
        <View style={[s.cityBanner, { top: mapNoticeTop(insets.top) + modeRung * noticeRung }]} pointerEvents="none">
          <Users size={17} color={mapInk.accent} strokeWidth={2.3} /><Text style={s.cityBannerText} numberOfLines={2} maxFontSizeMultiplier={maxTextScale.control}>Circle map · friends nearby</Text>
        </View>
      ) : null}

      {/* ── AskCompassBar + active filter label — floating bottom overlay ──
          Only rendered when the map_search_enabled feature flag is on.
          If the flag is off (or unknown / fetch failed), the bar is hidden. */}
      {isFlagEnabled('map_search_enabled') && !choosing && (
        <View style={[s.bottomOverlay, { paddingBottom: Math.max(space.sm, MAP_STATUS_ROOM - Math.max(insets.bottom, space.md)) }]} pointerEvents="box-none" onLayout={(e) => { if (!asking) setBarHeight(e.nativeEvent.layout.height); }}>
          {/* Active Compass filter label — shown while a query is active */}
          {compassQuery ? (
            <View style={s.filterLabel}>
              <Text style={s.filterLabelText} numberOfLines={1}>
                {answerLabel(compassQuery, compassFound?.length ?? 0, compassAnswer)}
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Clear"
                style={s.filterClearBtn}
                onPress={handleCompassClear}
                hitSlop={{ top: 14, bottom: 12, left: 13, right: 13 }}
              >
                <XIcon size={16} color={mapInk.words} strokeWidth={2.5} />
              </Pressable>
            </View>
          ) : null}

          {/* §13 Intent entry — "tell Portava what you want right now".
              Shows the active intent's label so a live TTL is visible rather
              than silently expiring behind a generic button. */}
          {barCompact ? null : <Pressable
            style={s2.intentChip}
            onPress={() => dispatchMapEvent({ type: 'OPEN_OVERLAY', overlay: 'INTENT' })}
            accessibilityRole="button"
            accessibilityLabel="Set what you want right now" accessibilityValue={spokenValue(activeIntent(intent)?.kind)}
          >
            <Text style={s2.intentChipText} numberOfLines={1}>
              {activeIntent(intent) ? `Intent: ${activeIntent(intent)!.kind}` : 'What do you want right now?'}
            </Text>
          </Pressable>}

          {/* Ask Compass search bar */}
          <AskCompassBar
            city={area.city ?? ''} cityUnknown={area.elsewhere}
            userLat={userLat}
            userLng={userLng}
            bottomInset={insets.bottom}
            onResults={handleCompassResults} onAsking={setAsking} compact={barCompact} askNow={askNow} onAsk={() => { overtakenRef.current = area.question(); }}
            onClear={handleCompassClear}
          />
        </View>
      )}


      {/* The shelf: what comes and goes above the card of nearby places, one below the other. Not while somebody asks
          Compass: the keyboard lifts the bar to this place. */}
      {asking || choosing || bottom.shelf === null ? null : (
        <View style={[s.shelf, { bottom: bottom.shelf }]} pointerEvents="box-none" onLayout={(e) => setShelfHeight(e.nativeEvent.layout.height)}>
          <View style={s.shelfChips} pointerEvents="box-none" onLayout={measured('chips')}>
            {/* ── §11 Optimize Today ──────────────────────────────────────────────
                A PROPOSAL, never a rewrite. Acceptance persists through the Trips
                write path (persistOptimizeAcceptance → owner-only batch reorder), so
                the accepted order is durable — not a local-only shuffle. §11: "the
                map should not silently rewrite the canonical Trip." */}
            {tripId && tripStops.length > 1 ? (
              <Pressable
                style={s2.optimizeChip}
                onPress={() =>
                  setProposal(
                    optimizeToday(tripStops, {
                      now: new Date().toISOString(),
                      lodging: composedTrip?.source.lodging ?? null,
                      // §11 saved-ideas factor: an idea barely off the route may be
                      // proposed as an addition (the sheet shows it; the user accepts).
                      savedIdeas: composedTrip?.source.savedIdeas,
                      maxSavedIdeaInsertions: 1,
                    }),
                  )
                }
                accessibilityRole="button"
                accessibilityLabel="Optimize today's plan"
              >
                <Text style={s2.optimizeChipText}>Optimize today</Text>
              </Pressable>
            ) : null}

            {/* ── §31 "N more" ────────────────────────────────────────────────────
                Objects hidden by collision. Rendered because the alternative is a
                silent truncation: the user sees a sparse map and has no way to know
                anything was withheld, which reads as "there is nothing here". */}
            {hiddenByCollision > 0 && moreFits ? (
              <Pressable
                style={s2.moreChip}
                onPress={() => {
                  // easeTo is the v11 replacement for setCamera; guard its existence
                  // so a future API change fails soft rather than throwing.
                  //
                  // Steps up from `activeZoom` — the camera's REAL zoom — not from
                  // the store's commanded one. This chip's whole promise is "zoom in
                  // to see them", and off the stale value a user already pinched to
                  // 16 would be eased to 12.5: a zoom OUT that hides more, not less.
                  const cam = cameraRef.current;
                  const lat = liveCamera?.lat ?? cameraCenter?.lat ?? fallbackLat;
                  const lng = liveCamera?.lng ?? cameraCenter?.lng ?? fallbackLng;
                  if (cam && typeof cam.easeTo === 'function' && lat != null && lng != null) {
                    cam.easeTo({
                      center: [lng, lat],
                      zoom: Math.min(activeZoom + 1.5, 18),
                      duration: 400,
                    });
                  }
                }}
                accessibilityRole="button"
                accessibilityLabel={`${hiddenByCollision} more nearby. Zoom in to see them`}
              >
                <Text style={s2.moreChipText}>+{hiddenByCollision} more nearby</Text>
              </Pressable>
            ) : null}

            {/* ── §14 "show me something else" ────────────────────────────────────
                The affordance §35's alternative_requested measures. Re-asks Compass
                within the SAME decision, incrementing the round, so a user who
                rejects three suggestions is one decision with three rounds rather
                than three unrelated asks. */}
            {compassQuery && compassPickObjects && !atTemporalOffset && (!compassAnswer || (compassFound?.length ?? 0) > COMPASS_MAP_MAX_PICKS) ? (
              <Pressable
                style={s2.altChip}
                onPress={() => {
                  alternativeRoundRef.current += 1;
                  emitMapEvent('alternative_requested', {
                    reason: 'not_interested',
                    round: alternativeRoundRef.current,
                  });
                  if (compassAnswer) showPicksOfRound(alternativeRoundRef.current); else area.answer(geocodeAndFly, (cameraRef, geocodeAndFly) => flyToCompassQuery(compassQuery, cameraRef, geocodeAndFly));
                }}
                accessibilityRole="button"
                accessibilityLabel="Show me something else"
              >
                <Text style={s2.altChipText}>Show me something else</Text>
              </Pressable>
            ) : null}
            {/* Another hour is chosen and there is no room for the Time Machine: what the map shows, and the way back. */}
            {atTemporalOffset && !onShelf.timeMachine ? (
              <Pressable style={s2.altChip} onPress={() => setTimeOffset(NOW_OFFSET)} accessibilityRole="button" testID="map-back-to-now">
                <Text style={s2.altChipText}>Showing {offsetLabel(timeOffset)} · Back to now</Text>
              </Pressable>
            ) : null}
          </View>

          {/* The two cards below stand only where there is room for them: shelfParts. */}
          {/* ── §15 Time Machine scrubber ──────────────────────────────────────
              Rendered only when the surface is actually enabled — canEnterMode fails
              closed, so an unbuilt surface is unreachable rather than half-present. */}
          {onShelf.timeMachine ? (
            <View onLayout={measured('timeMachine')} pointerEvents="box-none"><TimeMachineControl
              offset={timeOffset}
              onChange={setTimeOffset}
              timeline={temporalView.timeline}
              forecastConfidence={temporalView.forecastConfidence}
              style={s.shelfCard}
            /></View>
          ) : null}

          {/* ── §3 / §26 Live Pulse card ────────────────────────────────────────
              Pulse and Map are two presentations of the SAME intelligence (§26), so
              the tap goes through pulseItemToMapState — the one translation both
              surfaces use — rather than this screen inventing its own routing.
              Hidden while a Compass query or a selection already owns the bottom
              of the screen; §3 says cards must not permanently consume the viewport. */}
          {onShelf.livePulse ? (
            <View onLayout={measured('livePulse')} pointerEvents="box-none"><LivePulseCard
              items={pulseItems}
              onDeepLink={(deepLink, item) => {
                if (deepLink.mode) dispatchMapEvent({ type: 'ENTER_MODE', mode: deepLink.mode });
                if (deepLink.selectedObjectId) {
                  // §26 guarantee at the handoff: a card the user just read is about
                  // to become a marker they read. If the two surfaces disagree about
                  // the SAME subject's live state, selecting the marker would show a
                  // second truth — so reconcileOrDrop against the map's own object
                  // and, on divergence, FALL CLOSED: move the camera to the area but
                  // do not open a sheet that contradicts the card (§37: no stale
                  // claim rendered live). Silence on both sides is not a divergence,
                  // so a Pulse item that states no intel axes always selects.
                  const targetObj = objects.find((o) => o.id === deepLink.selectedObjectId) ?? null;
                  const verdict = targetObj
                    ? reconcileOrDrop(item as PulseIntelItem, targetObj)
                    : { ok: true as const };
                  if (verdict.ok) {
                    dispatchMapEvent({
                      type: 'SELECT_OBJECT',
                      objectId: deepLink.selectedObjectId,
                      objectKind: 'place',
                    });
                  } else if (__DEV__) {
                    console.warn(
                      '[map] §26 Pulse↔Map divergence — deep-link select suppressed',
                      verdict.divergences,
                    );
                  }
                }
                const target = deepLink.cameraTarget;
                const cam = cameraRef.current;
                if (target?.center && cam && typeof cam.easeTo === 'function') { area.goElsewhere();
                  cam.easeTo({
                    center: [target.center.lng, target.center.lat],
                    zoom: target.zoom ?? 14,
                    duration: 600,
                  });
                }
              }}
              onDismiss={(item) => dismissPulse(item.id, item)}
            /></View>
          ) : null}

          {/* ── §25 persistent action rail ──────────────────────────────────────
              Ask Compass · Meet Here · Add to Trip · Navigate. Actions are driven
              by the selected object's own interaction config; the rail keeps four
              slots so it never reflows. */}
          {selectedObject ? (
            <View onLayout={measured('pinActions')} pointerEvents="box-none"><MapBottomActions
              selected={selectedObject}
              onAction={handleMapAction}
            /></View>
          ) : null}
        </View>
      )}

      {/* ── §28 cached-intelligence banner ──────────────────────────────────
          "Clearly label stale cached intelligence with last-updated time."
          rehydrate() has already downgraded each object's freshness, so nothing
          on screen is claiming to be live — this says WHY it looks quiet. */}
      {staleness && !choosing && previewDetent !== 'full' ? ( // the last line of the notices: at insets.top + 116 it lay behind the controls' card, and nobody could read it
        <View style={[s.cityBanner, { top: mapNoticeTop(insets.top) + noticeRung * (noticesAbove + unreadRung + Number(!!area.notFound)) }]} pointerEvents="none" testID="map-saved-data">
          <Text style={s.cityBannerText} numberOfLines={2} maxFontSizeMultiplier={maxTextScale.control}>{staleness.label} · showing saved data</Text>
        </View>
      ) : null}{atTemporalOffset || choosing || cardSaysIt || previewDetent === 'full' /* the open card lies there */ ? null : <MapUnreadNotice failed={!!entitiesError} layers={unreadLayers} layovers={layoverPins.unread} onRetry={readMapAgain} top={mapNoticeTop(insets.top) + noticeRung * noticesAbove} />}

      {/* ── §8 Live Place sheet ─────────────────────────────────────────────
          Replaces the legacy preview card for objects whose contract says they
          open a sheet. The map stays visible behind Peek and Half (§32). */}
      {selectedObject?.interaction?.opensSheet && !choosing ? (
        <LivePlaceSheet
          object={selectedObject}
          openSource={answerOnMap ? 'compass_pick' : 'marker'}
          onAction={handleMapAction}
          onClose={() => dispatchMapEvent({ type: 'CLEAR_SELECTION' })}
          onWhyPress={(obj) => {
            setWhyObject(obj);
            // §35's `lineCount` means "how many provenance lines the §9 panel
            // SHOWED", and the panel below is `buildWhyPanel(obj)` — which
            // synthesises its evidence whenever the server sent no
            // `provenance.lines`. Computing the payload from the raw object
            // reported 0 for every synthesised panel, i.e. for the common case.
            // The rule lives in one place now; see whyShownOpened.ts.
            // `WhyShownSheet` is rendered below without a `now` prop, so the
            // event and the panel resolve against the same default clock.
            emitMapEvent('why_shown_opened', whyShownOpenedPayload(obj));
          }}
          contributionsEnabled={contributionsEnabled}
          onContribute={setContributeObject}
        />
      ) : null}

      {/* ── §9 "Why Portava says this" ──────────────────────────────────── */}
      <WhyShownSheet
        visible={whyObject !== null}
        object={whyObject}
        onClose={() => setWhyObject(null)}
      />

      {/* ── §22 one-tap contribution ────────────────────────────────────────
          An observation, never a rating — and a reward may never raise
          confidence (§22, §37).

          The sheet owns the submission (see its header): a photo attaches to an
          observation that already exists, so the act is two calls in §21's
          order and only the sheet can show the contributor how both landed.
          `onSubmit` is telemetry, and must not post again. */}
      <MapContributionSheet
        // Backstop only. The real gate is at each entry point above — hiding
        // the sheet while leaving the affordances tappable would trade an
        // honest after-the-fact refusal for a silent no-op button.
        visible={contributionsEnabled && contributeObject !== null}
        object={contributeObject}
        onClose={() => { setContributeObject(null); setArrivalPromptId(null); }}
        onRequestMedia={requestContributionMedia}
        onSubmit={(contribution) => {
          if (!contributeObject || !telemetryOwner?.isCurrent()) return;
          // §38: a submission whose sheet was opened by an arrival carries
          // prompt:'arrival' — the loop's VERIFY step, attributable to the pick
          // the user was routed to. Everything else is a manual 'sheet' open.
          const arrivalTriggered =
            arrivalPromptId !== null && contributeObject.id === arrivalPromptId;
          emitMapEvent('contribution_submitted', {
            ref: describeMapObject(contributeObject),
            contributionKind: contribution.kind,
            prompt: arrivalTriggered ? 'arrival' : 'sheet',
          });
        }}
      />

      {/* ── §25 Report ──────────────────────────────────────────────────────
          The moderation sheet MapEntityActionRow already opens, reached from
          the §8 sheet as well as the carousel card. `subjectType` decides which
          queue it lands in, so it is derived from the object's kind rather than
          defaulted — a circle member is a USER and a buddy pin is a LISTING. */}
      <ReportSheet
        visible={reportTarget !== null}
        subjectType={reportTarget ? moderationSubjectOf(reportTarget) : 'post'}
        subjectId={reportTarget ? rawObjectId(reportTarget.id) : ''}
        subjectUserId={reportTarget ? personUserId(reportTarget) : null}
        subjectName={reportTarget ? reportTarget.title : null}
        onClose={() => setReportTarget(null)}
      />

      {/* ── §25 Save ────────────────────────────────────────────────────────
          The picker MapEntityActionRow already opens, reached from the rail and
          the §8 sheet as well as the carousel card. One implementation, one
          storage path — a second "save" would be a second source of truth for
          what the user has saved. */}
      <TripWishlistPicker
        visible={saveTarget !== null}
        place={saveTarget}
        onClose={() => setSaveTarget(null)}
      />

      <OptimizeTodaySheet
        proposal={proposal}
        onClose={() => setProposal(null)}
        onDismiss={(p) => {
          // Returns the CURRENT ordering — the canonical plan stands.
          dismissProposal(p, new Date().toISOString());
          setProposal(null);
        }}
        onAccept={(p) => {
          const activeTripId = tripId;
          if (!activeTripId) { setProposal(null); return; }
          // Append accepted ideas after the existing stops rather than at
          // sort_order 0 — the batch reorder then places them by the plan.
          let appendOrder =
            (composedTrip?.source.stops ?? []).reduce((m, st) => Math.max(m, st.orderIndex), -1) + 1;
          void (async () => {
            const result = await persistOptimizeAcceptance(p, new Date().toISOString(), {
              // Owner-only batch reorder — the durable Trips write (§20).
              reorder: (ids) => reorderPlanItems(activeTripId, ids),
              // An accepted saved-idea insertion becomes a real plan item via
              // the canonical create path, not a fabricated stop.
              addSavedIdea: async (idea) => {
                const item = await createPlanItem(activeTripId, {
                  title: idea.title,
                  category: 'activity',
                  sourceType: idea.savedIdeaId ? 'place' : 'manual',
                  ...(idea.savedIdeaId ? { sourceId: idea.savedIdeaId } : {}),
                  lat: idea.lat,
                  lng: idea.lng,
                  ...(idea.subtitle ? { locationName: idea.subtitle } : {}),
                  sortOrder: appendOrder++,
                });
                return item.id;
              },
            });
            if (result.persisted) {
              // Durable — re-read the trip so the map reflects the saved order
              // and any added ideas from the canonical source of truth.
              const refreshed = await buildComposedTrip();
              setComposedTrip(refreshed);
            } else {
              // The write did not land: reflect the accepted order locally so
              // the map still shows it, WITHOUT claiming it was saved.
              setComposedTrip((prev) => {
                if (!prev) return prev;
                const byId = new Map((prev.source.stops ?? []).map((st) => [st.id, st]));
                const reordered = result.orderedStopIds
                  .map((id) => byId.get(id))
                  .filter((st): st is TripStop => st != null);
                const rest = (prev.source.stops ?? []).filter(
                  (st) => !result.orderedStopIds.includes(st.id),
                );
                return { ...prev, source: { ...prev.source, stops: [...reordered, ...rest] } };
              });
            }
            setProposal(null);
          })();
        }}
      />

      {/* ── §25 long-press menu ─────────────────────────────────────────────
          Seven actions, always all seven, disabled-with-reason rather than
          hidden so the menu cannot reflow between targets. */}
      <MapLongPressMenu
        target={longPress?.target ?? null}
        visible={longPress != null}
        anchor={longPress?.anchor}
        context={{
          checkpointScopeId: locateSessionId,
          // §25 "Share permitted location" opens onto the active §12 session —
          // the bounded, expiring, revocable channel. Same value as the
          // checkpoint scope: with no live session, neither row has anywhere to go.
          shareChannelSessionId: locateSessionId,
          // §22: with capture switched off the "Report what is here" row is
          // disabled-with-reason rather than hidden, preserving §25's fixed
          // seven rows while closing the path.
          contributionsEnabled,
          now: Date.now(),
        }}
        onClose={() => setLongPress(null)}
        onSelect={(action, target) => {
          setLongPress(null);
          if (action === 'report' && target.kind === 'object') {
            setContributeObject(target.object);
            return;
          }
          if (action === 'meet_here') {
            // A long-press can land on empty map, so the target is a union —
            // proposeMeetHere decides whether it can anchor a meeting at all.
            setMeetSurface('long_press');
            setMeetTarget(
              target.kind === 'object'
                ? { kind: 'object', object: target.object }
                : { kind: 'coordinate', lat: target.lat, lng: target.lng },
            );
            return;
          }
          if (action === 'ask_compass') {
            const pt = coordinateOf(target);
            if (pt) { area.goElsewhere(); cameraRef.current?.easeTo?.({ center: [pt.lng, pt.lat], duration: 500 }); } askCompassHere();
            return;
          }
          if (action === 'create_checkpoint') {
            void dropCheckpoint(target);
            return;
          }
          // §25 "Share permitted location" opens a bounded, expiring share on
          // the live §12 session — NEVER §8's permanent link (`shareMapObject` /
          // `Share.share`). The bound is recomputed with `resolveShareBound` so
          // the publish is capped on the same numbers the menu was gated on. The
          // menu only enabled this row when a session channel exists, so a null
          // session here would be a contradiction — but it is still checked, and
          // a refusal is reported rather than faked as a success.
          if (action === 'share') {
            const bound = resolveShareBound(target, {
              shareChannelSessionId: locateSessionId,
              now: Date.now(),
            });
            const pt = coordinateOf(target);
            if (!bound || !pt || !locateSessionId) return;
            void sharePermittedLocation({ sessionId: locateSessionId, point: pt, bound })
              .then((res) => {
                if (res.ok && res.data.stored) {
                  Alert.alert(
                    'Location shared with your group',
                    'They can see it until the session ends. Leave the session to stop sharing.',
                  );
                } else {
                  Alert.alert('Could not share your location', 'Please try again.');
                }
              })
              .catch(() => {
                Alert.alert('Could not share your location', 'Please try again.');
              });
            return;
          }
          // `save` and `add_to_trip` reach the flows the rail already owns —
          // the wishlist picker and the detail-surface handoff — rather than a
          // second copy of either. Both need a place record, so the menu
          // disables them for a bare coordinate and only an object gets here.
          if (target.kind === 'object') handleMapAction(action, target.object);
        }}
      />

      {/* ── The area to protect ─────────────────────────────────────────────
          The dot in the middle of the map; below it the zoom buttons and the
          panel. Their column ends under the dot, however large the text is,
          and nothing else is drawn there meanwhile. */}
      {protectArea && screenFocused && userId ? (
        <ProtectAreaPanel
          category={protectArea}
          needs={protect.needs}
          placeKnown={!!(origin || position)}
          busy={protect.busy}
          onProtect={protect.confirm}
          cameraRef={cameraRef}
          zoom={activeZoom}
        />
      ) : null}

      {/* ── §12 Locate My Friends ───────────────────────────────────────────
          Mounted on the session id alone. The panel owns its own read and
          publish polls and tears both down with its effect, so a closed screen
          cannot keep publishing someone's position. */}
      {locateSessionId && userId ? (
        <LocateFriendsPanel
          live={{ sessionId: locateSessionId, viewerMemberId: userId, active: screenFocused }}
          onLeave={() => setLocateSessionId(null)}
          onEndSession={() => setLocateSessionId(null)}
        />
      ) : machine.mode === 'LOCATE_FRIENDS' && tripId ? (
        // §12: the session's bounded lifetime is CHOSEN here rather than baked
        // in. The chips pick a duration (every one ≤ the server's 12h cap); the
        // Start control opens the session with the chosen TTL — required and
        // never defaulted on the wire, so the consent stamp on the membership
        // row is always a stamp on a bounded session.
        <View style={[s2.ttlChooser, { bottom: insets.bottom + 200 }]}>
          <Text style={s2.ttlChooserTitle}>Locate my friends · for how long?</Text>
          <View style={s2.ttlChooserRow}>
            {LOCATE_FRIENDS_TTL_OPTIONS.map((opt) => {
              const selected = opt.minutes === locateTtlMinutes;
              return (
                <Pressable
                  key={opt.minutes}
                  style={[s2.ttlChip, selected && s2.ttlChipSelected]}
                  disabled={locateStarting}
                  onPress={() => setLocateTtlMinutes(opt.minutes)}
                  accessibilityRole="button"
                  accessibilityState={{ selected }} {...webState({ selected })}
                  accessibilityLabel={opt.accessibilityLabel}
                >
                  <Text style={[s2.ttlChipText, selected && s2.ttlChipTextSelected]}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Pressable
            style={[s2.optimizeChip, s2.ttlStart]}
            disabled={locateStarting}
            onPress={() => void startLocateFriends({ kind: 'trip', id: tripId }, locateTtlMinutes)}
            accessibilityRole="button"
            accessibilityLabel="Start locating friends" accessibilityState={{ disabled: locateStarting, busy: locateStarting }}
          >
            <Text style={s2.optimizeChipText}>
              {locateStarting ? 'Starting…' : 'Start'}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {/* ── §25 Meet Here ───────────────────────────────────────────────────
          The rung the meeting point publishes at is decided by the model from
          the subject, never requested here. An aggregate subject is refused
          with its reason shown rather than silently doing nothing. */}
      <MeetHereSheet
        target={meetTarget} tripId={tripId}
        surface={meetSurface}
        onClose={() => setMeetTarget(null)}
        onRefused={(info) => {
          if (!telemetryOwner?.isCurrent()) return;
          const subject =
            meetTarget?.kind === 'object' ? describeMapObject(meetTarget.object) : null;
          // Only an object can be refused — a user's own dropped pin always
          // qualifies — so a null subject here would be a contradiction.
          if (subject) {
            emitMapEvent('meet_here_refused', {
              ref: subject,
              reason: info.reason,
              surface: info.surface,
            });
          }
        }}
        onCreated={(info) => {
          if (!telemetryOwner?.isCurrent()) return;
          const subject =
            meetTarget?.kind === 'object' ? describeMapObject(meetTarget.object) : null;
          if (subject) {
            emitMapEvent('meet_here_created', {
              ref: subject,
              audience: info.audience,
              invitees: countBucket(info.inviteeCount),
              // The rung it ACTUALLY published at, not the one asked for.
              sharedAs: info.sharedAs,
            });
          }
        }}
      />

      {/* ── §27 Search ──────────────────────────────────────────────────────
          "Geographic results should center or frame the relevant map object."
          A result with no geometry yields frame.kind === 'none', and the camera
          deliberately does NOT move — it navigates instead. Flying somewhere
          confident and wrong is the failure this avoids. */}
      <MapSearchSheet
        visible={overlayOpen('SEARCH')}
        onClose={() => dispatchMapEvent({ type: 'CLOSE_OVERLAY', overlay: 'SEARCH' })}
        lat={area.searchFrom?.lat ?? userLat ?? fallbackLat}
        lng={area.searchFrom?.lng ?? userLng ?? fallbackLng}
        city={area.city}
        onSelect={(result, frame) => {
          dispatchMapEvent({ type: 'CLOSE_OVERLAY', overlay: 'SEARCH' });
          const cam = cameraRef.current; if (frame.kind !== 'none' && ['place', 'event', 'hidden_gem'].includes(result.type)) setSearchedIds((ids) => [result.id, ...ids.filter((id) => id !== result.id)].slice(0, 5));
          if (frame.kind === 'none') {
            // No geometry: honour the detail route rather than moving the map.
            if (result.detailRoute) router.push(result.detailRoute as never);
            return;
          }
          if (!cam || typeof cam.easeTo !== 'function') return; area.goElsewhere();
          if (frame.kind === 'center') {
            cam.easeTo({
              center: [frame.center.lng, frame.center.lat],
              zoom: frame.zoom,
              duration: 600,
            });
          } else {
            // An Area FRAMES its bounds rather than centring on a centroid.
            // v11 takes a single [west, south, east, north] tuple; frameFor has
            // already applied its own fractional padding around the subject.
            cam.fitBounds?.(
              [frame.bounds.west, frame.bounds.south, frame.bounds.east, frame.bounds.north],
              { duration: 600 },
            );
          }
        }}
      />
      <MapCityPicker visible={cityOpen} onClose={() => setCityOpen(false)} onPick={(place, view) => { if (previewDetent === 'full') setPreviewDetent('medium'); /* the open card would cover the map */ dispatchMapEvent({ type: 'USER_PANNED' }); if (compassFound?.length === 0) handleCompassClear(); /* "nothing found" was about the city before */ area.choose(place, view, geocodeAndFly); }} />
      {/* ── §13 Intent Mode ─────────────────────────────────────────────────
          Temporary context with a TTL — never a preference rewrite. */}
      <IntentSheet
        visible={overlayOpen('INTENT')}
        intent={activeIntent(intent)}
        onChange={setIntent}
        onClear={clearIntent}
        onClose={() => dispatchMapEvent({ type: 'CLOSE_OVERLAY', overlay: 'INTENT' })}
        bottomInset={insets.bottom}
      />

      {/* ── §16 Layers + legend ─────────────────────────────────────────────
          The tri-state sheet over MapObject kinds. The legacy MapFilterSheet
          below still drives the old MapEntity layer set; they use different
          storage keys and coexist until the projection path is the only one. */}
      <LayersSheet
        visible={overlayOpen('LAYERS')}
        onClose={() => dispatchMapEvent({ type: 'CLOSE_OVERLAY', overlay: 'LAYERS' })}
        preferences={layerPrefs}
        onChangePreferences={setLayerPrefs}
        context={layerContext}
      />

      {/* ── §33 FILTERS overlay ──────────────────────────────────────────────
          This sheet used to be driven by a plain `useState` that bypassed the
          machine entirely, so `MAP_OVERLAYS`' declared `'FILTERS'` state was
          never entered by anything outside the reducer's own tests — a dead
          state in the machine and a sheet outside it (census-map M226). It is
          the machine's now, which is what makes D1 mutual exclusion real:
          opening Filters closes Layers, Search and Intent, and hardware back
          resolves through `resolveBack` like every other overlay. */}
      <MapFilterSheet
        visible={overlayOpen('FILTERS')}
        onClose={() => dispatchMapEvent({ type: 'CLOSE_OVERLAY', overlay: 'FILTERS' })}
        enabledLayers={enabledLayers}
        onChangeEnabledLayers={setEnabledLayers}
      />
    </View>
  );
}

/** Styles for the surfaces added by the Map spec integration. */
const s2 = StyleSheet.create({
  // The pills of the map (mapLook): dark, and orange with ink for the one that does most.
  intentChip: { ...mapLook.pill, alignSelf: 'flex-start', marginLeft: MAP_EDGE, marginBottom: 6, maxWidth: '92%' },
  intentChipText: { ...mapLook.pillText, flexShrink: 1 },
  moreChip: mapLook.pill,
  moreChipText: mapLook.pillText,
  altChip: mapLook.pill,
  altChipText: { ...mapLook.pillText, flexShrink: 1 },
  optimizeChip: { ...mapLook.pill, ...mapLook.pillMain },
  optimizeChipText: { ...mapLook.pillText, ...mapLook.pillMainText },
  ttlChooser: { // a panel that asks for an answer, in front of the card of nearby places (10) and the zoom buttons (20)
    position: 'absolute', zIndex: 25,
    alignSelf: 'center',
    width: '92%',
    maxWidth: 420,
    gap: 16,
    padding: 20,
    borderRadius: 28,
    backgroundColor: mapChrome.surface,
    borderWidth: 1,
    borderColor: mapChrome.hairlineStrong,
    ...mapChrome.float,
  },
  ttlChooserTitle: { fontSize: 21, lineHeight: 25, fontWeight: '800', letterSpacing: -0.75, color: mapInk.words },
  ttlChooserRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  ttlChip: {
    minWidth: 64,
    minHeight: 44,
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: mapChrome.surfaceInset,
  },
  ttlChipSelected: { backgroundColor: mapInk.words },
  ttlChipText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: mapInk.words },
  ttlChipTextSelected: { color: brand.ink },
  ttlStart: { minHeight: 54 },
});

const s = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: mapChrome.surfaceDeep,
  },
  // Bottom carousel strip — floats above safe area, below top controls.
  carousel: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 10,
  },
  away: { opacity: 0, pointerEvents: 'none' },
  // Above the carousel: what comes and goes (mapBottomLayout).
  shelf: { position: 'absolute', left: 0, right: 0, gap: space.sm },
  shelfChips: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.sm, paddingHorizontal: space.md },
  shelfCard: { marginHorizontal: space.md },
  // Floating bottom overlay — stacked above the map, transparent background
  // so the map is visible through the gaps between the bar and chips.
  bottomOverlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    gap: space.xs,
  },
  // A line that says something about the map: beside the column at the right, not across it. As tall as its rung allows.
  cityBanner: {
    ...mapLook.notice,
    position: 'absolute',
    left: MAP_EDGE,
    maxWidth: 420,
    marginRight: MAP_COLUMN,
    minHeight: 34,
    zIndex: 15,
  },
  cityBannerText: { ...mapLook.noticeText, flexShrink: 1 },
  noticeAction: { flexShrink: 0, fontWeight: '800', color: mapInk.accent },
  // Places loading indicator — small spinner centered over the map
  placesLoadingOverlay: {
    position: 'absolute',
    top: '50%' as any,
    alignSelf: 'center',
    zIndex: 12,
    backgroundColor: mapChrome.surface,
    borderRadius: radius.pill,
    padding: 13,
    ...mapChrome.float,
  },
  // What the map shows an answer to, while it does
  filterLabel: { ...mapLook.pill, marginHorizontal: MAP_EDGE, alignSelf: 'flex-start', paddingRight: 6, marginBottom: 2 },
  filterLabelText: { ...mapLook.pillText, flexShrink: 1 },
  filterClearBtn: {
    width: avatar.s32, height: avatar.s32,
    borderRadius: avatar.s32 / 2,
    backgroundColor: mapChrome.surfaceInset,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

/** One notice's height, with two lines of 13pt words in it and a gap below it: the next notice drops one rung. */
const mapNoticeRung = (fontScale: number) => 14 + 2 + 2 * Math.ceil(17 * Math.min(Math.max(fontScale, 1), maxTextScale.control)) + 6;

/** The end of what stands across the whole width at the top: the field with the city, and the row of filter chips under
 *  it. DiscoveryMapView's row All / Picks / Venues begins from here, at the left, and the column of round buttons at the
 *  right. */
function mapTopControlsBottom(safeAreaTop: number): number {
  return mapHeaderStackOffset(safeAreaTop) + MAP_FILTER_CHIPS_HEIGHT;
}

/** Where the map's notices start: under the row All / Picks / Venues, beside the column at the right. At a fixed top 0 / 26 /
 *  52 the "Using city location" banner sat behind the status bar and the Dynamic Island, and the passport / circle pill
 *  under the map header (zIndex 30), so the traveller could read neither. */
function mapNoticeTop(safeAreaTop: number): number {
  return mapTopControlsBottom(safeAreaTop) + MAP_GAP + MAP_BUTTON + MAP_GAP;
}

/** The end of the lowest round button at the top right: Recenter, then DiscoveryMapView's legend and travelers. They are
 *  always rendered, so the zoom buttons below always clear them. */
function mapButtonsBottom(safeAreaTop: number): number {
  return mapTopControlsBottom(safeAreaTop) + 3 * (MAP_GAP + MAP_BUTTON);
}

/** A layer that was not read must not look like a layer with nothing in it. */
function MapUnreadNotice({ failed, layers, layovers, onRetry, top }: {
  failed: boolean;
  layers: readonly ToggleableEntityType[] | undefined; /** It could not be read whether the viewer has a layover on this trip (TR425). */ layovers: boolean;
  onRetry: () => void;
  top: number;
}) {
  if (!failed && !layers?.length && !layovers) return null;
  return (
    <View style={[s.cityBanner, { top }]} testID="map-unread-notice" accessibilityLiveRegion="polite">
      <AlertTriangle size={17} color={mapInk.accent} strokeWidth={2.3} />
      <Text style={s.cityBannerText} numberOfLines={2} maxFontSizeMultiplier={maxTextScale.control}>
        {failed ? 'The map could not be updated.' : `Not loaded: ${[...(layers ?? []).map((l) => MAP_LAYER_CONFIG[l].label), ...(layovers ? ['Layovers'] : [])].join(', ')}.`}
      </Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Try loading the map again" onPress={onRetry} hitSlop={16}>
        <Text style={[s.cityBannerText, s.noticeAction]} numberOfLines={1} maxFontSizeMultiplier={maxTextScale.control}>Try again</Text>
      </Pressable>
    </View>
  );
}

/** Which pins are picks of Compass. A result of an answer and its pick can carry one id under two names: `x` and `event:x`. */
function pinsOfPicks(pins: readonly MapObject[], objects: readonly MapObject[], answerOnMap: boolean): string[] {
  const named = (id: string) => (answerOnMap ? rawObjectId(id) : id);
  const picks = new Set(compassRecommendationIdsOf([...objects, ...pins]).map(named));
  return pins.filter((o) => picks.has(named(o.id))).map((o) => o.id);
}

/** The pick behind a pin of an answer, which knows more than the result it was made from. After the fifth a result is no pick. */
function asPicked(pin: MapObject, picks: readonly MapObject[] | null): MapObject {
  return picks?.find((o) => rawObjectId(o.id) === rawObjectId(pin.id)) ?? offeredLikeAPick(pin);
}
