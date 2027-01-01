/**
 * EntityMarkers — marker components and grid-based clustering for all
 * non-traveler entity layers (Buddies, Events, Gems, Trips, Friends).
 *
 * Architecture mirrors TravelerMapLayer:
 *   - Generic `clusterEntities` pure fn — same 60-px-cell grid as travelers.
 *   - Per-type marker views (BuddyMarker, EventMarker, …).
 *   - `EntityMapLayers` — renders all enabled layers from a flat MapEntity[].
 *
 * Clustering rule: ≥ 3 entities of the same type in the same grid cell
 * collapse to a count bubble with a ring in the layer's accent colour.
 */
import React, { createContext, useContext, useMemo, useRef } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { CachedImage } from '../CachedImage.tsx'; import { avatarImageUri } from '../../lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): an avatar is Portava storage or nothing
/*
 * On iOS a pin is one element for VoiceOver, which takes its words from the marker and hides the button in it
 * (SpokenMarker.tsx). So the marker and the button get the same name, both from pinName.ts.
 */
import {
  Users,
  CalendarDays,
  Sparkles,
  Plane,
  Heart,
  Stamp,
  MapPin, Shield, type LucideIcon,
} from 'lucide-react-native';
import { VisibleProjectedRecommendation } from '../discovery/VisibleRecommendation.tsx';
import { isApproximate, MAP_LAYER_CONFIG } from '../../types/mapTypes.ts';
import { mapObjectsToEntities, type MapEntity, type MapEntityType, type ToggleableEntityType } from '../../types/mapTypes.ts';
import {
  buddyCardPayload,
  friendCardPayload,
  objectOf,
  passportCardPayload,
} from '../../types/mapCardPayloads.ts';
import { avatar, color, maxTextScale } from '../../theme/tokens.ts'; import { brand } from '../../theme/brand.ts'; import { mapChrome } from '../../theme/mapChrome.ts'; import { mapInk } from './mapLook.ts'; import { ClusterDisc, MapPinDisc, PinFoot } from './MapPinDisc.tsx'; import { useEventLive } from './eventLive.ts'; import { clusterPinName, countryPinName, entityPinName, hasPin } from './pinName.ts'; import { SpokenMarker } from './SpokenMarker.tsx'; import { CheckpointPin } from './CheckpointPin.tsx'; import { LAYER_META } from '../../features/map/layers/layerModel.ts'; import { MIN_BUBBLE, ZOOM_BAND_MIN } from '../../features/map/render/collision.ts';
import { mayRenderAsLive, type FreshnessState, type MapObject, type MapObjectKind } from '../../types/mapObjects.ts';
import { belowItsPlace, layoverMarker } from '../../features/trips/map/tripLayoverPoints.ts'; import { LayoverPill } from '../../features/trips/map/LayoverOnMap.tsx';

/**
 * A `places` entity that came THROUGH the projection — its payload is a
 * gateway `place` MapObject (Map spec §19).
 *
 * Two other things share the legacy `places` entity type and must NOT be drawn
 * here: the legacy Discovery envelope (`payload` is a `DiscoveryPlace`), which
 * DiscoveryMapView's own pin loop already renders — drawing it again would
 * double every pin — and the zone/forecast kinds that `KIND_TO_ENTITY_TYPE`
 * folds onto `places` for want of a legacy layer, which ActivityZoneLayer draws
 * as polygons. A saved place, a memory and a safety notice are drawn here too, each with its own sign (OWN_SIGN).
 */
export function isProjectedPlaceEntity(entity: MapEntity): boolean {
  return entity.type === 'places' && objectOf(entity)?.kind === 'place';
}

// ── Clustering ─────────────────────────────────────────────────────────────────

const MIN_CLUSTER = MIN_BUBBLE;

export interface EntityCluster {
  key: string;
  type: MapEntityType;
  lat: number;
  lng: number;
  items: MapEntity[];
}

/**
 * Groups entities of the same type into grid cells. Cells ≈ 60 screen px at
 * the current zoom so overlapping markers merge naturally.
 * Only collapses when ≥ MIN_CLUSTER items share a cell.
 */
export function clusterEntities(entities: MapEntity[], zoom: number): EntityCluster[] {
  const z = Math.max(1, Math.min(20, zoom));
  const cellDeg = (360 / Math.pow(2, z)) * (60 / 512);

  // Group by type + cell
  const buckets = new Map<string, MapEntity[]>();
  for (const e of entities) {
    const cellKey = layoverMarker(e) ? `layover:${e.id}` : neverCounted(e) ? `own:${e.id}` : `${ownSign(e) ? objectOf(e)?.kind : e.type}:${Math.floor(e.lng / cellDeg)}:${Math.floor(e.lat / cellDeg)}`; // the viewer's own layover is never one of a count: its marker has to read. Nor are a safety notice and a meeting point
    const arr = buckets.get(cellKey);
    if (arr) arr.push(e);
    else buckets.set(cellKey, [e]);
  }

  const out: EntityCluster[] = [];
  for (const [key, items] of buckets) {
    const type = items[0].type;
    if (items.length < MIN_CLUSTER) {
      // Below threshold → individual markers
      for (const item of items) {
        out.push({ key: `${key}:${item.id}`, type, lat: item.lat, lng: item.lng, items: [item] });
      }
    } else {
      // Collapse to cluster bubble
      const lat = items.reduce((s, i) => s + i.lat, 0) / items.length;
      const lng = items.reduce((s, i) => s + i.lng, 0) / items.length;
      out.push({ key, type, lat, lng, items });
    }
  }
  return out;
}

// ── Cluster bubble (generic, per-type colour) ─────────────────────────────────

function ClusterBubble({
  count,
  first,
  onPress,
  selected = false,
}: {
  count: number;
  first: MapEntity; // all of one cluster are of one kind
  onPress: () => void;
  /** True when this cluster contains the currently selected entity. */
  selected?: boolean;
}) {
  const tint = pinTint(first);
  const body = (
    <Pressable accessibilityRole="button" accessibilityLabel={clusterPinName(count, first)} accessibilityState={{ selected }} {...webState({ selected })} onPress={onPress} hitSlop={6}>
      <ClusterDisc count={count} tint={tint} />
    </Pressable>
  );
  // A selected entity can be INSIDE a cluster — it is still selected, and the
  // carousel is showing its card. Without this the highlight would vanish the
  // moment three entities collapsed, which is the zoom level where finding the
  // right pin matters most.
  if (!selected) return body;
  return (
    <View testID="entity-cluster-selected" style={[sel.ring, { borderColor: tint }]}>
      {body}
    </View>
  );
}

// ── The touch surface every marker shares ─────────────────────────────────────

/**
 * A long press on a marker, with the screen point it happened at.
 *
 * The point is what anchors the §25 menu under the finger. It is `pageX/pageY`
 * — window coordinates — because that is the frame the menu positions itself
 * in; the marker's own local coordinates would put the card at the top-left of
 * a 32 pt pin.
 */
export type MarkerLongPress = (entity: MapEntity, page?: { x: number; y: number }) => void; // no point: opened as an action, not by a finger

/**
 * The one Pressable behind every marker, so both gestures are wired once.
 *
 * WHY MARKERS NEED THEIR OWN LONG PRESS. `DiscoveryMapView` also listens for
 * MapLibre's map-level `onLongPress`, and that is what covers bare map and §6
 * zones (style layers, which take no RN touch). It cannot cover markers: a
 * `Marker` is a native view whose children are React Native views, so the
 * Pressable below claims the touch on start and the map's own gesture
 * recogniser never sees it. Without this a long press on a pin — the case §25's
 * `save`, `Add to Trip` and `report` rows exist for — would do nothing.
 *
 * WHY THE `didLongPress` REF. On this stack React Native fires `onPress` after
 * `onLongPress` for the same gesture, which is why the filter row in
 * `DiscoveryMapView` already carries this exact guard. Without it, long-pressing
 * a pin would also SELECT it, opening the carousel card and the §8 sheet behind
 * the menu that just opened over them.
 */
function MarkerTouch({
  entity,
  onPress,
  onLongPress,
  children,
  accessibilityLabel,
}: {
  entity: MapEntity;
  onPress: (e: MapEntity) => void;
  onLongPress?: MarkerLongPress;
  children: React.ReactNode;
  /** Spoken for the pin. A pin whose meaning is its colour has none without this. */
  accessibilityLabel?: string;
}) {
  const didLongPress = useRef(false); const selected = useContext(PinSelected);
  return (
    <Pressable
      testID={`entity-pin-${entity.id}`}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel} accessibilityState={{ selected }} {...webState({ selected })} accessibilityActions={onLongPress ? [{ name: 'longpress', label: 'More actions here' }] : undefined} onAccessibilityAction={({ nativeEvent }) => { if (nativeEvent.actionName === 'longpress') onLongPress?.(entity); }}
      hitSlop={6}
      onPress={() => {
        // Suppress the onPress that React Native fires after onLongPress.
        if (didLongPress.current) { didLongPress.current = false; return; }
        onPress(entity);
      }}
      onLongPress={
        onLongPress
          ? (e) => {
              didLongPress.current = true;
              const { pageX, pageY } = e.nativeEvent;
              onLongPress(
                entity,
                Number.isFinite(pageX) && Number.isFinite(pageY) ? { x: pageX, y: pageY } : undefined,
              );
            }
          : undefined
      }
    >
      {children}
    </Pressable>
  );
}

/**
 * The point below a pin says that this is the place itself. What the server only gives as an area (a buddy, a protected
 * gem) gets none: it is drawn near where it is, and must not look surer than that.
 */
function Foot({ entity, tint }: { entity: MapEntity; tint: string }) {
  const obj = objectOf(entity);
  return obj && isApproximate(obj.privacyClass) ? null : <PinFoot tint={tint} />;
}

// ── Buddy marker ──────────────────────────────────────────────────────────────

function BuddyMarker({ entity, name, onPress, onLongPress }: { entity: MapEntity; name: string; onPress: (e: MapEntity) => void; onLongPress?: MarkerLongPress }) {
  const cfg = MAP_LAYER_CONFIG.buddies;
  // `entity.payload` is the projected MapObject, not a BuddyProfile — the cover
  // photo is one level deeper, on the payload the projector chose. This used to
  // read `entity.payload.coverPhotoUrl` behind an `as MapEntity<BuddyProfile>`
  // cast at the dispatch site, so it was always undefined and every buddy pin
  // drew the generic glyph.
  const coverPhotoUrl = buddyCardPayload(objectOf(entity))?.coverPhotoUrl ?? null;
  return (
    <MarkerTouch entity={entity} onPress={onPress} onLongPress={onLongPress} accessibilityLabel={name}>
      {coverPhotoUrl ? (
        <View style={[pin.photoWrap, { borderColor: cfg.color }]}>
          <CachedImage source={{ uri: coverPhotoUrl }} thumbnailWidth={PIN_PICTURE} style={pin.photo} fallbackLabel="" />
        </View>
      ) : (
        <MapPinDisc icon={Users} tint={cfg.color} />
      )}
      <Foot entity={entity} tint={cfg.color} />
    </MarkerTouch>
  );
}

// ── Event marker ──────────────────────────────────────────────────────────────

function EventMarker({ entity, name, onPress, onLongPress }: { entity: MapEntity; name: string; onPress: (e: MapEntity) => void; onLongPress?: MarkerLongPress }) {
  const cfg = MAP_LAYER_CONFIG.events, { live } = useEventLive(objectOf(entity));
  return (
    <MarkerTouch entity={entity} onPress={onPress} onLongPress={onLongPress} accessibilityLabel={name}>
      <MapPinDisc icon={CalendarDays} tint={cfg.color} shape="square" live={live} />
      <Foot entity={entity} tint={live ? brand.orange : cfg.color} />
    </MarkerTouch>
  );
}

// ── Gem marker ────────────────────────────────────────────────────────────────

function GemMarker({ entity, name, onPress, onLongPress }: { entity: MapEntity; name: string; onPress: (e: MapEntity) => void; onLongPress?: MarkerLongPress }) {
  const cfg = MAP_LAYER_CONFIG.gems;
  return (
    <MarkerTouch entity={entity} onPress={onPress} onLongPress={onLongPress} accessibilityLabel={name}>
      <MapPinDisc icon={Sparkles} tint={cfg.color} shape="point" />
      <Foot entity={entity} tint={cfg.color} />
    </MarkerTouch>
  );
}

// ── Place marker (projected canonical place) ─────────────────────────────────

/**
 * §6: "Standard marker | Place". Drawn ONLY for a projected place — see
 * isProjectedPlaceEntity. It reads nothing off the payload: a place pin is
 * identity + position, and every live axis (§7) is the Live Place sheet's to
 * show, with its freshness and confidence beside it, not a glyph's to imply.
 */
function PlaceMarker({ entity, name, onPress, onLongPress }: { entity: MapEntity; name: string; onPress: (e: MapEntity) => void; onLongPress?: MarkerLongPress }) {
  const cfg = MAP_LAYER_CONFIG.places;
  return (
    <MarkerTouch entity={entity} onPress={onPress} onLongPress={onLongPress} accessibilityLabel={name}>
      <MapPinDisc testID="entity-pin-place" icon={MapPin} tint={cfg.color} />
      <Foot entity={entity} tint={cfg.color} />
    </MarkerTouch>
  );
}

// ── Trip marker ───────────────────────────────────────────────────────────────

function TripMarker({ entity, name, onPress, onLongPress }: { entity: MapEntity; name: string; onPress: (e: MapEntity) => void; onLongPress?: MarkerLongPress }) {
  const cfg = MAP_LAYER_CONFIG.trips;
  return (
    <MarkerTouch entity={entity} onPress={onPress} onLongPress={onLongPress} accessibilityLabel={name}>
      <MapPinDisc icon={Plane} tint={cfg.color} />
      <Foot entity={entity} tint={cfg.color} />
    </MarkerTouch>
  );
}

// ── Friend marker ─────────────────────────────────────────────────────────────

/**
 * Trips spec §10.2: "marker visual treatment and accessible text expose
 * freshness". The object's `freshness` is the server's verdict on the
 * position's own clock (the Trip Map's crew pins carry it from
 * `freshnessClass`; the Map's own friend objects from their producers), and
 * the pin says it two ways — in its ring, and in the label a screen reader
 * speaks — rather than drawing every friend pin the same. A pin with no
 * freshness is `unknown`: muted, never live (§37 fail-closed rung).
 */
function pinFreshnessTreatment(freshness: FreshnessState | undefined): 'live' | 'recent' | 'stale' | 'unknown' {
  if (freshness == null) return 'unknown';
  if (!mayRenderAsLive(freshness)) return 'stale';
  return freshness === 'live' ? 'live' : 'recent';
}

function FriendMarker({ entity, name, onPress, onLongPress }: { entity: MapEntity; name: string; onPress: (e: MapEntity) => void; onLongPress?: MarkerLongPress }) {
  const cfg = MAP_LAYER_CONFIG.friends;
  // Same shape as BuddyMarker: the avatar is on the projected payload, not on
  // the envelope. An avatar is the whole point of a friend pin — §23 puts these
  // at `approximate`, the rung where mayRenderIdentity() permits a face — so
  // this read being silently undefined blanked exactly the thing that matters.
  const obj = objectOf(entity);
  const avatarUrl = friendCardPayload(obj)?.avatarUrl ?? null;
  const treatment = pinFreshnessTreatment(obj?.freshness);
  const ringColor = treatment === 'live' ? brand.orange : treatment === 'recent' ? cfg.color : color.mute;
  return (
    <MarkerTouch entity={entity} onPress={onPress} onLongPress={onLongPress} accessibilityLabel={name}>
      <View
        testID={`entity-pin-freshness-${treatment}`}
        style={[
          pin.avatarWrap,
          { borderColor: ringColor },
          // A stale or unknown position is kept — §10.4: last-known data may
          // remain useful — but drawn as what it is: dimmed, dashed, never the
          // solid live ring.
          (treatment === 'stale' || treatment === 'unknown') && pin.avatarWrapStale,
        ]}
      >
        {avatarImageUri(avatarUrl) ? (
          <CachedImage source={{ uri: avatarImageUri(avatarUrl) ?? undefined }} thumbnailWidth={PIN_PICTURE} style={pin.friendImg} fallbackLabel="" />
        ) : (
          <View style={pin.friendFallback}>
            <Heart size={18} color={mapInk.words} strokeWidth={2.3} />
          </View>
        )}
      </View>
    </MarkerTouch>
  );
}

/** How many pixels of a picture a pin needs: a city full of them must not each load a whole cover. */
const PIN_PICTURE = avatar.s38 * 3;

const pin = StyleSheet.create({
  // A person or a buddy's cover: the photo is the pin, and the ring says which kind.
  photoWrap: {
    width: avatar.s46, height: avatar.s46,
    borderRadius: avatar.s46 / 2,
    borderWidth: 3,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    backgroundColor: mapChrome.surfaceDeep,
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
    elevation: 5,
  },
  photo: {
    width: avatar.s38, height: avatar.s38,
    borderRadius: avatar.s38 / 2,
  },
  avatarWrapStale: { opacity: 0.55, borderStyle: 'dashed' },
  avatarWrap: {
    width: avatar.s46, height: avatar.s46,
    borderRadius: avatar.s46 / 2,
    borderWidth: 3,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: mapChrome.surfaceDeep,
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
    elevation: 5,
  },
  friendImg: {
    width: avatar.s38, height: avatar.s38,
    borderRadius: avatar.s38 / 2,
  },
  friendFallback: {
    width: avatar.s38, height: avatar.s38,
    borderRadius: avatar.s38 / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // How many stamps: top right of the pin, in ink on white.
  badge: {
    position: 'absolute',
    top: -6,
    right: -7,
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
    backgroundColor: mapInk.words,
  },
  // Wider offset for double-digit counts (10–99) so the badge clears the pin icon
  badgeDouble: {
    right: -12,
  },
  badgeText: {
    color: brand.ink,
    fontSize: 13,
    lineHeight: 16,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
});

// ── Stamp marker (passport mode) ──────────────────────────────────────────────

import { StampArtwork } from '../StampArtwork.tsx';
import { webState } from '../../lib/spokenOnWeb.ts';

function StampMarker({ entity, onPress, onLongPress }: { entity: MapEntity; onPress: (e: MapEntity) => void; onLongPress?: MarkerLongPress }) {
  const cfg = MAP_LAYER_CONFIG.stamps;
  // Passport pins are NOT projected — buildPassportEntities in app/map/index.tsx
  // builds this payload directly — so this one is read through its own guard.
  const card = passportCardPayload(entity.payload); const stampCount = card?.stampCount ?? 0;
  const isDouble = stampCount >= 10;
  return (
    <MarkerTouch entity={entity} onPress={onPress} onLongPress={onLongPress} accessibilityLabel={countryPinName(card?.country, stampCount)}>
      {card?.cities[0] ? (
        <StampArtwork size={avatar.s44} stamp={{
          id: 'pin-' + card.country, kind: 'city', label: card.cities[0],
          city: card.cities[0], country: card.country, earnedAt: '',
        }} />
      ) : (
        <MapPinDisc icon={Stamp} tint={cfg.color} />
      )}
      {stampCount > 1 && (
        <View
          style={[
            pin.badge,
            isDouble && pin.badgeDouble,
          ]}
        >
          <Text style={pin.badgeText} maxFontSizeMultiplier={maxTextScale.tight}>{stampCount}</Text>
        </View>
      )}
      <PinFoot tint={cfg.color} />
    </MarkerTouch>
  );
}

// ── Render single marker by type ──────────────────────────────────────────────

/**
 * Selection ring.
 *
 * Applied in SingleMarker rather than inside each of the six marker components
 * so "selected" is one decision in one place. Every marker type gets the same
 * affordance, and a seventh marker added later inherits it without being told.
 *
 * The ring is a real visual change — the pin lies on white, as everything
 * chosen on this map does, inside a ring in the colour of its layer — not a
 * testID. A selected pin has to be findable on a map full of pins.
 */
const sel = StyleSheet.create({
  ring: {
    padding: 5,
    borderRadius: 999,
    borderWidth: 3,
    backgroundColor: mapInk.words,
    shadowColor: '#000',
    shadowOpacity: 0.5,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 7,
  },
});

function SingleMarker({
  entity,
  name,
  onPress,
  onLongPress,
  selected = false,
}: {
  entity: MapEntity;
  name: string;
  onPress: (e: MapEntity) => void;
  /** §25 long-press. Omitted ⇒ the marker keeps tap-only behaviour. */
  onLongPress?: MarkerLongPress;
  /** True when this entity is the one the carousel card is showing. */
  selected?: boolean;
}) {
  const inner = renderMarkerBody(entity, name, onPress, onLongPress);
  if (!selected) return inner;
  return (
    <View
      testID="entity-pin-selected"
      style={[sel.ring, { borderColor: pinTint(entity) }]}
    >
      <PinSelected.Provider value>{inner}</PinSelected.Provider>
    </View>
  );
}

function renderMarkerBody(
  entity: MapEntity,
  name: string,
  onPress: (e: MapEntity) => void,
  onLongPress?: MarkerLongPress,
) {
  const t = { name, onPress, onLongPress };
  switch (entity.type) {
    case 'buddies':
      return <BuddyMarker entity={entity} {...t} />;
    case 'events':
      return <EventMarker entity={entity} {...t} />;
    case 'gems':
      return <GemMarker entity={entity} {...t} />;
    case 'trips':
      return layoverMarker(entity) ? <LayoverMarker entity={entity} {...t} /> : objectOf(entity)?.kind === 'meeting_point' ? <MeetingPointMarker entity={entity} {...t} /> : <TripMarker entity={entity} {...t} />;
    case 'friends':
      return <FriendMarker entity={entity} {...t} />;
    case 'stamps':
      return <StampMarker entity={entity} {...t} />;
    case 'places':
      // Projected places, and what has a sign of its own. The legacy Discovery envelope keeps its own
      // renderer in DiscoveryMapView, and zone kinds keep ActivityZoneLayer.
      return isProjectedPlaceEntity(entity) ? <PlaceMarker entity={entity} {...t} /> : ownSign(entity) ? <OwnSignMarker entity={entity} {...t} /> : null;
    default:
      return null;
  }
}

// ── EntityMapLayers — main export ─────────────────────────────────────────────

export interface EntityMapLayersProps {
  entities: MapEntity[];
  enabledLayers: ToggleableEntityType[];
  zoom: number;
  onSelectEntity: (entity: MapEntity) => void;
  onPressCluster: (lat: number, lng: number, currentZoom: number) => void;
  /**
   * The entity the carousel card is currently showing, from mapStore.
   *
   * The store has held this value since the map screen was built and nothing on
   * the map ever read it, so selection existed as state and never as pixels —
   * tapping a pin moved the camera and the carousel but left every pin looking
   * identical.
   */
  selectedEntityId?: string | null;
  /**
   * §25 long-press on a single pin.
   *
   * Only single markers carry it. A CLUSTER deliberately does not: "Meet here"
   * or "Save location" against three collapsed entities has no subject, and the
   * cluster's own tap already does the useful thing — zoom in until they
   * separate, at which point each pin answers for itself.
   */
  onLongPressEntity?: MarkerLongPress;
}

/**
 * Renders all entity type markers inside the MapLibre <Map> component.
 * Clusters entities of the same type when ≥ 3 appear in the same grid cell.
 */
export function EntityMapLayers({
  entities,
  enabledLayers,
  zoom,
  onSelectEntity,
  onPressCluster,
  selectedEntityId = null,
  onLongPressEntity,
}: EntityMapLayersProps) {
  const filtered = useMemo(
    // 'stamps' is not a ToggleableEntityType (it's never user-toggled) but
    // must still render in passport mode — always pass it through.
    //
    // A PROJECTED place (or saved place, memory, safety notice) is not one either: its layer is §16's `relevant_places`,
    // and that decision has already been made upstream by the map shell's
    // layer pipeline (filterByLayers over the projected objects), which removes
    // the entity from `entities` when the layer is off. What reaches here has
    // been permitted; gating it on the legacy pin toggles would hide it behind
    // a switch that does not exist.
    //
    // hasPin says all of this. The map screen asks it too, before it decides
    // which of two overlapping pins gives way (pinObjects), so the two cannot
    // disagree about what stands on the map. An entity without a pin would get
    // no marker below anyway (EntityPin).
    () => entities.filter((e) => hasPin(e, enabledLayers)),
    [entities, enabledLayers],
  );

  const clusters = useMemo(
    () => clusterEntities(filtered, bubbleZoom(zoom)),
    [filtered, zoom],
  );
  const layovers = clusters.filter((c) => layoverMarker(c.items[0]));
  return (
    <PinsNamed.Provider value={zoom >= ZOOM_BAND_MIN.street}>
      {clusters.map((c) => {
        if (c.items.length === 1) {
          return (
            <EntityPin
              key={`ent-${c.items[0].id}`}
              entity={c.items[0]}
              lngLat={[c.lng, c.lat]}
              offset={belowItsPlace(layovers, layovers.indexOf(c))}
              onPress={onSelectEntity}
              onLongPress={onLongPressEntity}
              selected={c.items[0].id === selectedEntityId}
            />
          );
        }
        const selected = selectedEntityId != null && c.items.some((i) => i.id === selectedEntityId);
        return (
          <SpokenMarker key={`entc-${c.key}`} name={clusterPinName(c.items.length, c.items[0])} selected={selected} lngLat={[c.lng, c.lat]}>
            <ClusterBubble
              count={c.items.length}
              first={c.items[0]}
              selected={selected}
              onPress={() => onPressCluster(c.lat, c.lng, zoom)}
            />
          </SpokenMarker>
        );
      })}
    </PinsNamed.Provider>
  );
}

/** One entity at its place. An entity that has no pin gets no marker: an empty one would be a stop with nothing to say. */
function EntityPin({ entity, lngLat, offset, selected, onPress, onLongPress }: {
  entity: MapEntity;
  lngLat: [number, number];
  offset?: [number, number];
  selected: boolean;
  onPress: (e: MapEntity) => void;
  onLongPress?: MarkerLongPress;
}) {
  'use no memo'; // a friend's name says how old the position is
  const name = entityPinName(entity);
  if (name === null) return null;
  return (
    <SpokenMarker name={name} selected={selected} front={objectOf(entity)?.kind === 'safety_notice'} lngLat={lngLat} offset={offset}>
      <VisibleProjectedRecommendation recommendation={entity.recommendation}>
        <SingleMarker entity={entity} name={name} onPress={onPress} onLongPress={onLongPress} selected={selected} />
      </VisibleProjectedRecommendation>
    </SpokenMarker>
  );
}

// ── Layover marker (the trip's map) ───────────────────────────────────────────

/** The viewer's own layover, at its airport (features/trips/map/tripLayoverPoints.ts). It says so, for the eye and for a screen reader. */
function LayoverMarker({ entity, name, onPress, onLongPress }: { entity: MapEntity; name: string; onPress: (e: MapEntity) => void; onLongPress?: MarkerLongPress }) {
  const cfg = MAP_LAYER_CONFIG.trips;
  return (
    <MarkerTouch entity={entity} onPress={onPress} onLongPress={onLongPress} accessibilityLabel={name}>
      <LayoverPill title={name} tint={cfg.color} testID="entity-pin-layover" />
      <PinFoot tint={cfg.color} />
    </MarkerTouch>
  );
}

/** The ring of the selected pin is drawn around it, whatever its kind; the pin inside says the same. */
const PinSelected = createContext(false);

// ── What has a sign of its own (section 6): safety, saved places, memories, meeting points ───────────────────────────

/** The signs of the legend for what shares the `places` type with a place, in the colours of the legend (LAYER_META). */
const OWN_SIGN: Partial<Record<MapObjectKind, { icon: LucideIcon; tint: string; gold?: boolean; testID: string }>> = {
  safety_notice: { icon: Shield, tint: LAYER_META.safety.accent, testID: 'entity-pin-safety' },
  saved_place: { icon: MapPin, tint: LAYER_META.saved.accent, gold: true, testID: 'entity-pin-saved' },
  memory: { icon: MapPin, tint: LAYER_META.saved.accent, gold: true, testID: 'entity-pin-memory' },
};

function ownSign(entity: MapEntity) {
  const obj = entity.type === 'places' ? objectOf(entity) : null;
  return obj ? OWN_SIGN[obj.kind] : undefined;
}

/** A count would hide the one thing these have to say. The server never counts them either (NEVER_AGGREGATED_KINDS). */
function neverCounted(entity: MapEntity): boolean {
  const kind = objectOf(entity)?.kind;
  return kind === 'safety_notice' || kind === 'meeting_point';
}

/** The colour that says what a pin is. */
const pinTint = (entity: MapEntity): string => ownSign(entity)?.tint ?? (objectOf(entity)?.kind === 'meeting_point' ? LAYER_META.trip.accent : MAP_LAYER_CONFIG[entity.type].color);

/** Like a place pin it is identity and position only. A memory comes as an area, so it has no point below it (Foot). */
function OwnSignMarker({ entity, name, onPress, onLongPress }: { entity: MapEntity; name: string; onPress: (e: MapEntity) => void; onLongPress?: MarkerLongPress }) {
  const sign = ownSign(entity);
  if (!sign) return null;
  return (
    <MarkerTouch entity={entity} onPress={onPress} onLongPress={onLongPress} accessibilityLabel={name}>
      <MapPinDisc testID={sign.testID} icon={sign.icon} tint={sign.tint} gold={sign.gold} />
      <Foot entity={entity} tint={sign.tint} />
    </MarkerTouch>
  );
}

/**
 * Section 6: "Checkpoint pin | Meeting point". Its title stands below it from street level on. Not while it is selected,
 * because then its card says it, and not where only an area is known: such a pin has no name either (pinName.ts).
 */
function MeetingPointMarker({ entity, name, onPress, onLongPress }: { entity: MapEntity; name: string; onPress: (e: MapEntity) => void; onLongPress?: MarkerLongPress }) {
  const obj = objectOf(entity), selected = useContext(PinSelected), named = useContext(PinsNamed);
  const area = !obj || isApproximate(obj.privacyClass);
  return (
    <MarkerTouch entity={entity} onPress={onPress} onLongPress={onLongPress} accessibilityLabel={name}>
      <CheckpointPin testID="entity-pin-meeting-point" tint={pinTint(entity)} label={obj?.title ?? ''} compact={!named || selected || area || !obj?.title.trim()} area={area} />
    </MarkerTouch>
  );
}

/** Near enough for words on the map: from street level on, where section 17 brings in the meeting points. */
const PinsNamed = createContext(false);

/** The bubbles change at every half step of the zoom. */
const bubbleZoom = (zoom: number): number => Math.round(zoom * 2) / 2;

/** The Buddies among these pins that stand in a bubble with their number: the id of each, and its bubble. */
export function buddyBubbles(pins: readonly MapObject[], zoom: number): ReadonlyMap<string, string> {
  const bubbles = clusterEntities(mapObjectsToEntities(pins.filter((o) => o.kind === 'buddy_zone')), bubbleZoom(zoom)).filter((c) => c.items.length > 1);
  return new Map(bubbles.flatMap((c) => c.items.map((e) => [e.id, c.key] as const)));
}
