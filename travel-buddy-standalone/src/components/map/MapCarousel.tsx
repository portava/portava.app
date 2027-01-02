import { StampArtwork } from '../StampArtwork.tsx';
/**
 * MapCarousel — horizontally swipeable card strip that floats above the
 * bottom safe area on the full-screen map screen.
 *
 * Bi-directional sync:
 *   Card → Map:  onMomentumScrollEnd reads activeIndex → calls onIndexChange,
 *               which the parent uses to call easeTo on the camera.
 *   Map → Card:  parent calls scrollToIndex (via forwarded ref) when a marker
 *               is tapped. Where the strip rests after that is not a choice of
 *               the person and is not reported back.
 *
 * Animation:
 *   Active card is full scale + full opacity; adjacent cards are 96% scale +
 *   80% opacity, interpolated from the scroll offset via Reanimated.
 */
import { tripSeenBy } from '../../lib/tripSeenBy.ts';
import { EventViewport } from '../../features/eventMenu/EventMenuScrollView.tsx';
import { VisibleProjectedRecommendation } from '../discovery/VisibleRecommendation.tsx';
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react';
import {
  Alert, FlatList, ScrollView,
  PanResponder,
  View,
  Text,
  Pressable,
  StyleSheet, Platform,
  Dimensions,
  AccessibilityInfo,
  NativeSyntheticEvent,
  NativeScrollEvent,
} from 'react-native';
import { CachedImage } from '../CachedImage.tsx'; import { avatarImageUri } from '../../lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): an avatar is Portava storage or nothing
import { buddyServiceName } from '../../lib/buddyServices.ts';
import { Avatar } from '../ui/Avatar.tsx';
import Animated, {
  useAnimatedScrollHandler,
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  withTiming,
  interpolate,
  Extrapolation,
  type SharedValue,
} from 'react-native-reanimated';
import { router } from 'expo-router';
import {
  CalendarDays, Compass,
  ChevronDown, ChevronUp,
  Users,
  MapPin,
  Star,
  Sparkles,
  Plane,
  Heart,
  SlidersHorizontal,
  Stamp,
  AlertTriangle, BadgeCheck, Clock,
  RefreshCw,
  X, type LucideIcon,
} from 'lucide-react-native';
import { TicketShape } from '../ui/Ticket.tsx';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { brand, corner, voice } from '../../theme/brand.ts';
import { mapChrome } from '../../theme/mapChrome.ts';
import { MAP_EDGE, mapInk, mapLook } from './mapLook.ts';
import { CARD_PICTURE, CardDay, CardFact, CardPaper, CardPicture, CardSign, CardWords, PAPERS, placeSign, usePaper, type Paper } from './MapCardParts.tsx';
import { useEventLive } from './eventLive.ts';
import { radius, avatar, dot, maxTextScale } from '../../theme/tokens.ts';
import { eventDay } from '../../lib/eventDateTime.ts';
import { useMapStore } from '../../stores/mapStore.tsx';
import type { PreviewDetent } from '../../stores/mapStore.tsx';
import { MapEntityActionRow } from './MapEntityActionRow.tsx';
import { isApproximate, MAP_LAYER_CONFIG } from '../../types/mapTypes.ts';
import { freshnessLabel } from '../../features/map/truth/liveTruth.ts';
import type { MapEntity, MapEntityType, PassportCountryPayload } from '../../types/mapTypes.ts';
import {
  isForecastKind,
  type MapObject,
  type MapObjectKind,
  type PrivacyClass,
} from '../../types/mapObjects.ts';
import {
  currentDecisionId,
  describeMapObject,
  distanceBucket,
  emitMapEvent,
  type MapObjectRef,
} from '../../features/map/telemetry/mapTelemetry.ts';
import { DisplayMediaImage } from '../ui/DisplayMediaImage.tsx';
import { getPlaceCategoryFallback } from '../../utils/placeCategoryFallback.ts';
import type { DiscoveryPlace } from '../../services/discovery.ts';
import { openDirectThread } from '../../services/messaging.ts'; import { chatNotOpened } from '../../features/telegraph/sharing/chatNotOpened.ts';
import {
  buddyCardPayload,
  eventCardPayload,
  friendCardPayload,
  gemCardPayload,
  isMapObject,
  objectOf,
  passportCardPayload,
  placeCardPayload,
  tripCardPayload,
} from '../../types/mapCardPayloads.ts';
import { useFsqPhoto } from '../../hooks/useFsqPhoto.ts';
import { resolveHeaderImage } from '../../lib/visuals/resolveHeaderImage.ts';
import type { HeaderCandidate } from '../../lib/visuals/resolveHeaderImage.ts';

import { AiRepresentationLabel } from '../visuals/AiRepresentationLabel.tsx'; import { formatISODay } from '../../lib/dateTime/formatters.ts';
import { dollarsText } from '../../lib/currencyDigits.ts';

// ── §35 telemetry ─────────────────────────────────────────────────────────────
//
// `describeMapObject` is the only sanctioned way to put an object into a §35
// payload; it takes a contract `MapObject`, so one is recovered from the legacy
// envelope first. See the fuller note in MapEntityActionRow.tsx — this copy
// exists because every candidate shared host is wholesale `jest.mock`ed by one
// of the existing component tests, and this lane may not add files.

const TELEMETRY_KIND_BY_TYPE: Record<MapEntityType, MapObjectKind> = {
  places: 'place',
  events: 'event',
  gems: 'hidden_gem',
  trips: 'trip_stop',
  friends: 'crew_member',
  buddies: 'buddy_zone',
  travelers: 'social_zone',
  stamps: 'memory',
};

/** DERIVED §23 rung — legacy envelopes record none. See MapEntityActionRow.tsx. */
const TELEMETRY_PRIVACY_BY_TYPE: Record<MapEntityType, PrivacyClass> = {
  places: 'place_level',
  events: 'place_level',
  gems: 'place_level',
  trips: 'place_level',
  friends: 'approximate',
  buddies: 'approximate',
  travelers: 'aggregate_only',
  stamps: 'aggregate_only',
};

const TELEMETRY_ZONE_KINDS: readonly MapObjectKind[] = [
  'activity_zone',
  'crowd_flow',
  'social_zone',
  'prediction',
];

function entityTelemetryRef(entity: MapEntity): MapObjectRef {
  if (isMapObject(entity.payload)) return describeMapObject(entity.payload);
  return describeMapObject({
    id: entity.id,
    kind: TELEMETRY_KIND_BY_TYPE[entity.type],
    geometry: { type: 'Point', coordinates: [entity.lng, entity.lat] },
    title: '',
    privacyClass: TELEMETRY_PRIVACY_BY_TYPE[entity.type],
    renderingPriority: 0,
  });
}

function entityKind(entity: MapEntity): MapObjectKind {
  return isMapObject(entity.payload)
    ? entity.payload.kind
    : TELEMETRY_KIND_BY_TYPE[entity.type];
}

function entityDistanceKm(entity: MapEntity): number | null {
  if (!isMapObject(entity.payload)) return null;
  const d = entity.payload.distanceKm;
  return typeof d === 'number' ? d : null;
}

// ── Constants ─────────────────────────────────────────────────────────────────

const SCREEN_WIDTH = Dimensions.get('window').width;
const CARD_WIDTH = SCREEN_WIDTH - 40; // the rest shows that there is a next one
const CARD_MARGIN = 4; // half of the gap between cards
const SNAP_INTERVAL = CARD_WIDTH + CARD_MARGIN * 2;
const CARD_OFFSET = MAP_EDGE; // the card begins where the field above and the bar below it begin

// ── Peek-strip / collapse / detent constants ───────────────────────────────────

/** Height of the always-visible peek strip: a pill of 44 with the handle and the entity's name, and the gap below it. */
const PEEK_HEIGHT = 52;
/**
 * Maximum height of the scrollable card area below the peek strip.
 * Sized to accommodate the tallest possible card body + action row.
 *
 * Worst-case breakdown (a place or a buddy with two rows of buttons):
 *   padding 10 + picture 88 + gap 10 + button rows 38 + 6 + 38 + padding 10 = 200.
 */
const CARD_AREA_HEIGHT = 200;
/** Spring config — snappy with a subtle settle. */
const SPRING_CFG = { damping: 18, stiffness: 220, mass: 0.9 } as const;

/**
 * Total container height for each of the three detent positions.
 *
 *  collapsed — only the peek strip (handle + label row)
 *  medium    — peek strip + card carousel (current default)
 *  full      — peek strip + cards + extended entity detail (~72% of screen)
 */
const SCREEN_HEIGHT = Dimensions.get('window').height;
const DETENT_COLLAPSED_H = PEEK_HEIGHT;                        // 52 px
const DETENT_MEDIUM_H    = PEEK_HEIGHT + CARD_AREA_HEIGHT;    // 216 px
const DETENT_FULL_H      = Math.round(SCREEN_HEIGHT * 0.72);  // ≈ 600 px

function detentToHeight(d: PreviewDetent): number {
  if (d === 'collapsed') return DETENT_COLLAPSED_H;
  if (d === 'full')      return DETENT_FULL_H;
  return DETENT_MEDIUM_H;
}

// ── Animated FlatList ─────────────────────────────────────────────────────────

const AnimatedFlatList = Animated.createAnimatedComponent(FlatList<MapEntity>);

// ── Peek-strip helpers ────────────────────────────────────────────────────────

/**
 * One-line display label for the peek strip.
 *
 * Every projected object carries a non-empty `title` (isRenderable drops the
 * ones that don't), so there is nothing to reach into `payload` for. The two
 * producers that do not project — the places layer and passport mode — are
 * read through their own guards.
 */
function getEntityPeekLabel(entity: MapEntity | undefined): string {
  if (!entity) return 'Nearby';
  const obj = objectOf(entity);
  if (obj) return obj.title;
  if (entity.type === 'stamps') {
    return passportCardPayload(entity.payload)?.country ?? 'Country';
  }
  if (entity.type === 'places') {
    return discoveryPlaceOf(entity)?.name ?? 'Place';
  }
  return 'Nearby';
}

/**
 * The 'places' layer is built directly in app/map/index.tsx from a
 * `DiscoveryPlace` and never goes through a projector, so this is the one place
 * a card still reads a service DTO — behind a guard, and only for that layer.
 */
function discoveryPlaceOf(entity: MapEntity): DiscoveryPlace | null {
  const p = entity.payload;
  if (p == null || typeof p !== 'object') return null;
  return typeof (p as { name?: unknown }).name === 'string' ? (p as DiscoveryPlace) : null;
}

/**
 * Always-visible strip at the top of the carousel container.
 * Shows the active entity's title and type while the cards are closed, and which
 * one of them it is while they are open; a drag handle, and a detent toggle button.
 *
 * Three-detent behaviour:
 *   collapsed → ChevronUp → medium
 *   medium    → ChevronUp → full   (strip tap → collapsed), or ChevronDown → collapsed when full has nothing to add
 *   full      → X         → medium
 *
 * Receives the PanResponder's panHandlers so dragging anywhere on the strip
 * triggers the spring snap — a tap (dy < threshold) passes through to the
 * inner Pressable.
 */
function PeekStrip({
  entity,
  place,
  detent,
  onMoveToDetent,
  panHandlers,
}: {
  entity: MapEntity | undefined;
  /** Which of the cards this is: said above the open cards, which say the name themselves. */
  place: string | null;
  detent: PreviewDetent;
  onMoveToDetent: (d: PreviewDetent) => void;
  panHandlers: Record<string, unknown>;
}) {
  const open = detent !== 'collapsed' && place !== null, label = open ? 'Nearby' : getEntityPeekLabel(entity);
  const cfg = entity ? MAP_LAYER_CONFIG[entity.type] : null;
  const isAtFull = detent === 'full';
  const isAtCollapsed = detent === 'collapsed';
  const closes = detent === 'medium' && !hasMoreInFull(entity);

  return (
    <View style={cs.peekStrip} {...panHandlers}>
      {/* Label row — tapping opens the cards and closes them again (below closed cards the Compass bar shows everything).
          Not one element for VoiceOver: the button inside it would be out of reach. */}
      <Pressable
        accessible={false}
        style={cs.peekRow}
        onPress={isAtFull ? undefined : () => onMoveToDetent(isAtCollapsed ? 'medium' : 'collapsed')}
      >
        {/* Drag handle bar — visual affordance for the gesture */}
        <View style={cs.handleBar} />
        {cfg && !open ? <View style={[cs.peekDot, { backgroundColor: cfg.color }]} /> : null}
        <Text style={cs.peekTitle} numberOfLines={1} maxFontSizeMultiplier={maxTextScale.tight}>{label}</Text>
        {cfg ? <Text style={cs.peekKind} numberOfLines={1} maxFontSizeMultiplier={maxTextScale.tight}>{open ? place : cfg.label}</Text> : null}
        {/* Toggle: X collapses from full → medium; ChevronUp expands to next detent */}
        <Pressable
          onPress={() => {
            if (isAtFull) onMoveToDetent('medium');
            else if (isAtCollapsed) onMoveToDetent('medium');
            else onMoveToDetent(closes ? 'collapsed' : 'full');
          }}
          hitSlop={8}
          style={({ pressed }) => [cs.peekActionBtn, pressed && mapLook.pressed]}
          accessibilityRole="button"
          accessibilityLabel={isAtFull || closes ? 'Collapse card' : 'Expand card'}
          // A finger closes the cards with a tap on the strip, which VoiceOver does not see.
          accessibilityActions={detent === 'medium' ? [{ name: 'close', label: 'Close cards' }] : undefined}
          onAccessibilityAction={() => onMoveToDetent('collapsed')}
          testID="peek-detent-btn"
        >
          {isAtFull
            ? <X size={18} color={mapInk.words} strokeWidth={2.4} />
            : closes ? <ChevronDown size={20} color={mapInk.words} strokeWidth={2.4} /> : <ChevronUp size={20} color={mapInk.words} strokeWidth={2.4} />
          }
        </Pressable>
      </Pressable>
    </View>
  );
}

// ── Per-type mini card bodies ─────────────────────────────────────────────────

/** The picture at the left, the words beside it. The kind of the thing stands above its name: that line is the card's button for a screen reader. */
function CardTop({ picture, kind, beside, children }: { picture: React.ReactNode; kind: React.ReactNode; /** Beside the kind: where an event or a buddy is. */ beside?: string | null; children: React.ReactNode }) {
  const paper = usePaper();
  return (
    <View style={cs.topRow}>
      <CardPicture>{picture}</CardPicture>
      <View style={cs.topText}>
        <View style={cs.kindRow}>{kind}{beside ? <Text style={[cs.beside, { color: paper.quiet }]} numberOfLines={1}>{beside}</Text> : null}</View>
        {children}
      </View>
    </View>
  );
}

function BuddyCardBody({ obj, kind }: { obj: MapObject; kind: React.ReactNode }) {
  const p = buddyCardPayload(obj);
  const cats = (p?.categories ?? []).slice(0, 2).map(buddyServiceName).join(' · ');
  return (
    <CardTop
      kind={kind} beside={p?.city}
      picture={p?.coverPhotoUrl ? <CachedImage source={{ uri: p.coverPhotoUrl }} thumbnailWidth={CARD_PICTURE * 3} style={cs.picture} fallbackLabel="" /> : <CardSign icon={Users} />}
    >
      <CardWords name={obj.title} sub={cats}>
        {p?.averageRating != null && <CardFact icon={Star} filled tint={brand.orange}>{p.averageRating.toFixed(1)}</CardFact>}
        {p?.hourlyRateUsd != null && <CardFact>{dollarsText(p.hourlyRateUsd)}/hr</CardFact>}
        {/* Nothing about being free: the server does not tell the map (lib/buddyMapRead.ts), so nobody knows it here. */}
      </CardWords>
    </CardTop>
  );
}

/** Whether it happens now is the same rule as for its pin: eventLive.ts. */
function EventCardBody({ obj, kind }: { obj: MapObject; kind: React.ReactNode }) {
  const p = eventCardPayload(obj), { live, minutesLeft } = useEventLive(obj);
  const dateLabel = eventDay(p?.startsAt, p?.timezone) || null;
  return (
    <CardTop
      kind={kind} beside={p?.locationName}
      picture={
        <DisplayMediaImage
          uri={p?.coverUrl ?? null}
          width={CARD_PICTURE}
          height={CARD_PICTURE}
          style={cs.picture}
          fallback={dateLabel ? <CardDay startsAt={p?.startsAt} timezone={p?.timezone} /> : <CardSign icon={CalendarDays} />}
        />
      }
    >
      <CardWords name={obj.title} lines={2}>
        {live ? <CardFact dotTint={brand.ink}>Happening now</CardFact> : dateLabel ? <CardFact icon={CalendarDays}>{dateLabel}</CardFact> : null}
        {minutesLeft != null && minutesLeft >= 0 && <CardFact>Ends in {minutesLeft}m</CardFact>}
      </CardWords>
    </CardTop>
  );
}

function GemCardBody({ obj, kind }: { obj: MapObject; kind: React.ReactNode }) {
  const p = gemCardPayload(obj);
  const verification = verificationLabel(p?.verificationLevel);
  return (
    <CardTop
      kind={kind}
      picture={p?.thumbnailUrl ? <CachedImage source={{ uri: p.thumbnailUrl }} thumbnailWidth={CARD_PICTURE * 3} style={cs.picture} fallbackLabel="" /> : <CardSign icon={Sparkles} />}
    >
      <CardWords name={obj.title} capital sub={obj.subtitle}>
        {isApproximate(obj.privacyClass) ? <CardFact icon={MapPin}>Approximate area</CardFact> : null}
        {verification ? <CardFact icon={BadgeCheck}>{verification}</CardFact> : null}
      </CardWords>
    </CardTop>
  );
}

/**
 * The gem's verification level in the product's own words. `unverified` gets no
 * chip at all rather than a chip that says so — an absent claim is not a claim.
 */
function verificationLabel(level: string | null | undefined): string | null {
  switch (level) {
    case 'community':    return 'Community verified';
    case 'guide':        return 'Guide verified';
    case 'gps_verified': return 'GPS verified';
    case 'admin':        return 'Rumazi verified';
    default:             return null;
  }
}

function TripCardBody({ obj, kind }: { obj: MapObject; kind: React.ReactNode }) {
  const p = tripCardPayload(obj);
  const dateRange = [p?.startDate, p?.endDate]
    .filter((d): d is string => !!d)
    .map((d) => formatISODay(d, undefined, { month: 'short', day: 'numeric' }))
    .join(' to ');
  const where = p?.destinationCity
    ? `${p.destinationCity}${p.destinationCountry ? `, ${p.destinationCountry}` : ''}`
    : null;
  return (
    // No cover image: `projectTrip` emits six fields and `coverUrl` is not among them, on either path. See
    // docs/map-card-projection-gaps.md.
    <CardTop kind={kind} picture={<CardSign icon={Plane} />}>
      <CardWords name={obj.title} sub={where}>
        {dateRange ? <CardFact icon={CalendarDays}>{dateRange}</CardFact> : null}
        {/* No `.replace('_', ' ')` here: TripVisibility has no underscored
            member, and the call used to throw outright once `payload` became a
            MapObject and `visibility` came back undefined. */}
        {p?.visibility ? <CardFact>{tripSeenBy(p.visibility)}</CardFact> : null}
      </CardWords>
    </CardTop>
  );
}

function FriendCardBody({ obj, kind }: { obj: MapObject; kind: React.ReactNode }) {
  'use no memo'; // it says how old the position is
  const p = friendCardPayload(obj);
  const locationLabel = p?.city ?? 'Area location';
  return (
    <CardTop
      kind={kind}
      picture={avatarImageUri(p?.avatarUrl)
        ? <CachedImage source={{ uri: avatarImageUri(p?.avatarUrl) ?? undefined }} thumbnailWidth={CARD_PICTURE * 3} style={cs.picture} fallbackLabel="" />
        : <CardSign icon={Heart} />}
    >
      <CardWords name={obj.title}>
        <CardFact icon={MapPin}>Near {locationLabel}</CardFact>
        {/* As old as its pin says: a position without its age reads as now. */}
        {obj.freshness != null ? <CardFact icon={Clock}>{freshnessLabel(obj.freshness, obj.observedAt)}</CardFact> : null}
        {/* Not "Open to meet": that is a switch of their own (app/availability.tsx), and the map is not told how it stands. */}
      </CardWords>
    </CardTop>
  );
}

/**
 * Fallback body for a projected object whose kind has no card of its own
 * (a Compass result for a zone kind, an aggregated activity zone). Renders the
 * two fields every MapObject guarantees rather than nothing.
 */
function GenericObjectCardBody({ obj, kind }: { obj: MapObject; kind: React.ReactNode }) {
  const category = placeCardPayload(obj)?.category;
  return (
    <CardTop kind={kind} picture={<CardSign icon={category ? placeSign(getPlaceCategoryFallback(category).label) : MapPin} />}>
      <CardWords name={obj.title} lines={2} capital sub={obj.subtitle} />
    </CardTop>
  );
}

function PlaceCardBody({ place, kind }: { place: DiscoveryPlace; kind: React.ReactNode }) {
  // attribution may be an array (canonical place) or a single string / null (discovery place).
  const attributionList: string[] = Array.isArray((place as any).attribution)
    ? (place as any).attribution as string[]
    : [];
  // Category fallback — never show a plain MapPin icon; the sign of its kind instead.
  const fallbackDesc = getPlaceCategoryFallback(place.category, place.type);
  // Specific sub-type label (e.g. "café") if available, otherwise category.
  const typeLabel = (place.type ?? place.category).replace(/_/g, ' ');
  // When AI-generated, fetch FSQ independently — a real photo can override the AI candidate.
  const _carouselHeaderSource = (place as any).headerImageSource as string | null | undefined;
  const _carouselFsqPassthrough = _carouselHeaderSource === 'ai_generated'
    ? undefined
    : ((place as any).headerImageUrl as string | undefined ?? undefined);
  const photoUrl = useFsqPhoto(place.name, place.lat, place.lng, _carouselFsqPassthrough);

  // Build candidates with real source metadata so isRepresentation is correct.
  const _carouselCandidates: HeaderCandidate[] = [];
  if ((place as any).headerImageUrl) {
    _carouselCandidates.push({
      url: (place as any).headerImageUrl as string,
      source: (_carouselHeaderSource as HeaderCandidate['source']) ?? 'provider',
    });
  }
  if (photoUrl && photoUrl !== (place as any).headerImageUrl) {
    _carouselCandidates.push({ url: photoUrl, source: 'provider' });
  }
  const resolvedCarousel = resolveHeaderImage(_carouselCandidates, {
    entityType: 'place',
    category: place.category,
    // No stock photo of the category: it would pass for this place. Without a picture the card draws its sign.
  });

  return (
    <>
      <CardTop
        kind={kind}
        picture={
          <DisplayMediaImage
            uri={resolvedCarousel?.url ?? null}
            width={CARD_PICTURE}
            height={CARD_PICTURE}
            style={cs.picture}
            resizeMode="cover"
            alt={place.name}
            fallback={<CardSign icon={placeSign(fallbackDesc.label)} />}
          />
        }
      >
        {/* Specific place type label — never text-only. Beside it the address or the neighborhood. */}
        <CardWords name={place.name} capital sub={[typeLabel, (place as any).neighborhood ?? place.address].filter(Boolean).join(' · ')}>
          {place.rating != null && <CardFact icon={Star} filled tint={brand.orange}>{place.rating.toFixed(1)}</CardFact>}
          {place.distanceKm != null && (
            <CardFact icon={MapPin}>
              {place.distanceKm < 1
                ? `${Math.round(place.distanceKm * 1000)} m`
                : `${place.distanceKm} km`}
            </CardFact>
          )}
        </CardWords>
      </CardTop>
      {/* Attribution — canonical place sources (OSM / Foursquare etc.) */}
      {attributionList.length > 0 && (
        <View style={cs.attributionRow}>
          {attributionList.map((attr, i) => (
            <Text key={i} style={cs.attributionText}>{attr}</Text>
          ))}
        </View>
      )}
      {/* AI-generated representation disclosure */}
      {resolvedCarousel?.isRepresentation && (
        <AiRepresentationLabel testID={`map-carousel-ai-label-${place.id}`} />
      )}
    </>
  );
}

function StampCardBody({ payload, kind }: { payload: PassportCountryPayload; kind: React.ReactNode }) {
  const { country, stampCount, cities } = payload;
  const cityLabel = cities.slice(0, 3).join(' · ');
  return (
    <CardTop
      kind={kind}
      picture={cities[0]
        ? <View style={cs.stampArt}><StampArtwork size={avatar.s72} stamp={{id:'map-'+country,kind:'city',label:cities[0],city:cities[0],country,earnedAt:''}}/></View>
        : <CardSign icon={Stamp} />}
    >
      <CardWords name={country} sub={cityLabel}>
        <CardFact icon={Stamp} tint={brand.strong}>{stampCount} {stampCount === 1 ? 'stamp' : 'stamps'}</CardFact>
        {cities.length > 0 && <CardFact icon={MapPin}>{cities.length} {cities.length === 1 ? 'city' : 'cities'}</CardFact>}
      </CardWords>
    </CardTop>
  );
}

// ── What stands in place of the cards ─────────────────────────────────────────

/** The sign of a message, at the top right of its card: orange where there is just nothing, ink where something failed. */
function MessageSign({ icon: Icon, failed }: { icon: LucideIcon; failed?: boolean }) {
  return (
    <View style={cs.messageSign} pointerEvents="none">
      <View style={StyleSheet.absoluteFill}><TicketShape width={50} height={36} fill={failed ? brand.ink : brand.orange} tilted /></View>
      <View><Icon size={19} color={failed ? brand.accent : brand.ink} strokeWidth={2.3} /></View>
    </View>
  );
}

/** The one button of a message, or the second one beside it. */
function MessageButton({ label, name, icon: Icon, quiet, onPress }: { label: string; name?: string; icon?: LucideIcon; quiet?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={name ?? label} style={({ pressed }) => [cs.messageBtn, quiet && cs.messageBtnQuiet, pressed && mapLook.pressed]} onPress={onPress}>
      {Icon ? <Icon size={17} color={brand.ink} strokeWidth={2.5} /> : null}
      <Text style={cs.messageBtnText}>{label}</Text>
    </Pressable>
  );
}

/** While something is read: the card it will become. */
function LoadingCard({ title, body }: { title: string; body: string }) {
  return (
    <View style={[cs.card, cs.loadingCard]} accessibilityRole="text">
      <View style={cs.topRow}>
        <ShimmerBox width={CARD_PICTURE} height={CARD_PICTURE} borderRadius={corner.tile - 4} />
        <View style={cs.topText}>
          <Text style={cs.loadingTitle}>{title}</Text>
          <Text style={cs.messageBody}>{body}</Text>
        </View>
      </View>
      <View style={cs.loadingButtons}>
        <ShimmerBox width={132} height={avatar.s38} borderRadius={avatar.s38 / 2} />
        <ShimmerBox width={96} height={avatar.s38} borderRadius={avatar.s38 / 2} />
      </View>
    </View>
  );
}

/** `onChooseCity`: no place is known, so nothing was looked for, and no filter is to blame. */ function EmptyCard({ onFiltersPress, onChooseCity, onMapRetry }: { onFiltersPress?: () => void; onChooseCity?: () => void; /** A part of the map could not be read. */ onMapRetry?: () => void }) {
  return (
    <View style={[cs.card, cs.messageCard]} accessibilityRole="text">
      <MessageSign icon={onChooseCity ? MapPin : onMapRetry ? AlertTriangle : SlidersHorizontal} failed={!onChooseCity && !!onMapRetry} />
      <Text style={cs.messageTitle}>{onChooseCity ? 'No place chosen yet' : onMapRetry ? 'Not everything was loaded' : 'No results nearby'}</Text>
      <Text style={cs.messageBody}>{onChooseCity ? 'Choose a city, or zoom in on the map, to see what is there.' : onMapRetry ? 'What was loaded shows nothing here. Try again, or adjust your filters.' : 'Try adjusting your filters to see more on the map.'}</Text>
      <View style={cs.messageButtons}>{onMapRetry && !onChooseCity ? <MessageButton icon={RefreshCw} name="Retry loading the map" onPress={onMapRetry} label="Try again" /> : null}{(onChooseCity ?? onFiltersPress) && (
        <MessageButton quiet={!onChooseCity && !!onMapRetry} onPress={(onChooseCity ?? onFiltersPress)!} label={onChooseCity ? 'Choose a city' : 'Adjust filters'} />
      )}</View>
    </View>
  );
}

// ── Passport error card ───────────────────────────────────────────────────────

function PassportErrorCard({
  onRetry,
}: {
  onRetry?: () => void;
}) {
  return (
    <View style={[cs.card, cs.messageCard]} accessibilityRole="text">
      <MessageSign icon={AlertTriangle} failed />
      <Text style={cs.messageTitle}>Couldn't load your stamps</Text>
      <Text style={cs.messageBody}>
        Check your connection and try again.
      </Text>
      {onRetry && <View style={cs.messageButtons}><MessageButton icon={RefreshCw} label="Tap to retry" name="Retry loading passport stamps" onPress={onRetry} /></View>}
    </View>
  );
}

// ── Places error card ─────────────────────────────────────────────────────────

function PlacesErrorCard({ onRetry, what = 'places' }: { onRetry?: () => void; /** 'the map': more than the places could not be read. */ what?: 'places' | 'the map' }) {
  return (
    <View style={[cs.card, cs.messageCard]} accessibilityRole="text" accessibilityLiveRegion={what === 'the map' ? 'polite' : undefined /* the notice of the map page, which was read out, steps back for this card */}>
      <MessageSign icon={AlertTriangle} failed />
      <Text style={cs.messageTitle}>Couldn't load {what}</Text>
      <Text style={cs.messageBody}>
        Check your connection and try again. {/* longer than this, the card cuts off its own button */}
      </Text>
      {onRetry && <View style={cs.messageButtons}><MessageButton icon={RefreshCw} label="Tap to retry" name={`Retry loading ${what}`} onPress={onRetry} /></View>}
    </View>
  );
}

// ── Places empty card ─────────────────────────────────────────────────────────

function PlacesEmptyCard({ onRetry }: { onRetry?: () => void }) {
  return (
    <View style={[cs.card, cs.messageCard]} accessibilityRole="text">
      <MessageSign icon={MapPin} />
      <Text style={cs.messageTitle}>No places found nearby</Text>
      <Text style={cs.messageBody}>
        We couldn't find any places in this area. Try a different location or category.
      </Text>
      {onRetry && <View style={cs.messageButtons}><MessageButton label="Refresh" name="Refresh places" onPress={onRetry} /></View>}
    </View>
  );
}

// ── Full-detent extended entity detail ───────────────────────────────────────
//
// Shown only when previewDetent === 'full'. Surfaces description, extra stats,
// and address-like fields that are already present in the payload but don't
// fit in the medium card area. No new data fetching required.

function EntityFullDetail({ entity }: { entity: MapEntity }) {
  // Extended content, built ONLY from fields the projection emits.
  //
  // Gem description / best-time / price-range and event description / address
  // used to be read here off the raw service DTO. Neither projector emits them,
  // so on the gateway path they were always undefined and the block rendered
  // nothing — see docs/map-card-projection-gaps.md for the full list and how to
  // restore each one. Trip notes are likewise not projected.
  const typeContent = (() => {
    const obj = objectOf(entity);
    if (!obj) return null;
    switch (obj.kind) {
      case 'buddy_zone': {
        const p = buddyCardPayload(obj);
        if (!p) return null;
        const where = p.city
          ? `${p.city}${p.country ? `, ${p.country}` : ''}`
          : p.country;
        return (
          <>
            {p.bio ? (
              <Text style={cs.fullDetailText} numberOfLines={5}>{p.bio}</Text>
            ) : null}
            {p.languages.length > 0 && (
              <View style={cs.fullDetailRow}>
                <Text style={cs.fullDetailLabel}>Languages</Text>
                <Text style={cs.fullDetailValue}>{p.languages.join(', ')}</Text>
              </View>
            )}
            {p.responseTimeH != null && (
              <View style={cs.fullDetailRow}>
                <Text style={cs.fullDetailLabel}>Response time</Text>
                <Text style={cs.fullDetailValue}>~{p.responseTimeH}h</Text>
              </View>
            )}
            {where ? (
              <View style={cs.fullDetailRow}>
                <Text style={cs.fullDetailLabel}>Where</Text>
                <Text style={cs.fullDetailValue}>{where}</Text>
              </View>
            ) : null}
          </>
        );
      }
      default:
        return null;
    }
  })();

  if (!typeContent) return null;
  return <View style={cs.fullDetail}>{typeContent}</View>;
}

/** Whether the fully opened state says anything that the card does not. Only a Buddy has more: the text, the languages, the answer time. */
export function hasMoreInFull(entity: MapEntity | undefined): boolean {
  const obj = entity && objectOf(entity), p = obj?.kind === 'buddy_zone' ? buddyCardPayload(obj) : null;
  return !!p && (!!p.bio || p.languages.length > 0 || p.responseTimeH != null);
}

// ── Single animated card wrapper ──────────────────────────────────────────────

export function MapEntityCard({
  entity,
  index,
  scrollX,
  onBeforeNavigate,
  onPress,
  isRecommendation,
}: {
  entity: MapEntity;
  index: number;
  scrollX: SharedValue<number>;
  /** Called before any detail push so the map screen can record the nav origin. */
  onBeforeNavigate?: () => void;
  onPress: () => void;
  /** §35: this card is an option of the active Compass decision. */
  isRecommendation?: boolean;
}) {
  const { setSelectedEntityId, previewDetent } = useMapStore();
  const isExpanded = previewDetent !== 'collapsed';

  const animStyle = useAnimatedStyle(() => {
    const inputRange = [
      (index - 1) * SNAP_INTERVAL,
      index * SNAP_INTERVAL,
      (index + 1) * SNAP_INTERVAL,
    ];
    const scale = interpolate(
      scrollX.value,
      inputRange,
      [0.96, 1, 0.96],
      Extrapolation.CLAMP,
    );
    const opacity = interpolate(
      scrollX.value,
      inputRange,
      [0.8, 1, 0.8],
      Extrapolation.CLAMP,
    );
    return { transform: [{ scale }], opacity };
  });

  const cfg = MAP_LAYER_CONFIG[entity.type];

  const obj = objectOf(entity);
  // An event is a ticket, as everywhere in the app: orange while it happens, ink while it is ahead.
  const { live } = useEventLive(obj), paper: Paper = obj?.kind !== 'event' ? 'paper' : live ? 'now' : 'ink';

  const renderBody = (kind: React.ReactNode) => {
    if (obj) {
      switch (obj.kind) {
        case 'buddy_zone':  return <BuddyCardBody obj={obj} kind={kind} />;
        case 'event':       return <EventCardBody obj={obj} kind={kind} />;
        case 'hidden_gem':  return <GemCardBody obj={obj} kind={kind} />;
        case 'trip_stop':   return <TripCardBody obj={obj} kind={kind} />;
        case 'crew_member': return <FriendCardBody obj={obj} kind={kind} />;
        default:            return <GenericObjectCardBody obj={obj} kind={kind} />;
      }
    }
    // The two producers that do not project.
    if (entity.type === 'stamps') {
      const stamp = passportCardPayload(entity.payload);
      return stamp ? <StampCardBody payload={stamp} kind={kind} /> : null;
    }
    if (entity.type === 'places') {
      const place = discoveryPlaceOf(entity);
      return place ? <PlaceCardBody place={place} kind={kind} /> : null;
    }
    return null;
  };

  const navigateToDetail = () => {
    // Capture selectedEntityId in the store BEFORE pushing so that when the
    // user navigates back, useFocusEffect can restore the map to this entity.
    setSelectedEntityId(entity.id);

    // Friends are the one asynchronous case: /messages/[id] takes a THREAD id,
    // which has to be resolved from the user id first. onBeforeNavigate fires
    // only inside the callback, after the push is confirmed, so a failed lookup
    // never sets the back-nav flag when no push actually occurs.
    if (obj?.kind === 'crew_member') {
      const p = friendCardPayload(obj);
      if (!p) return;
      void openDirectThread(p.userId).then((res) => {
        if (res.ok && res.data?.threadId) {
          onBeforeNavigate?.();
          router.push(`/messages/${res.data.threadId}?threadType=direct&otherUserId=${encodeURIComponent(p.userId)}` as any);
        } else Alert.alert('Could not open conversation', chatNotOpened(res));
      });
      return;
    }

    if (entity.type === 'stamps') {
      onBeforeNavigate?.();
      const country = passportCardPayload(entity.payload)?.country.trim();
      router.push(country ? `/passport/country/${encodeURIComponent(country)}` : '/(tabs)/passport');
      return;
    }

    // Every projector already built this card's detail route — the card used to
    // rebuild it from `payload.id`, which on a MapObject is the PREFIXED map id
    // (`gem:abc`), not the domain id the route expects.
    const route = obj?.interaction?.detailRoute ?? entity.detailRoute;
    if (!route) return;
    onBeforeNavigate?.();
    router.push(route as any);
  };

  const typeLabel = cfg.label, named = obj?.title ?? (entity.type === 'stamps' ? passportCardPayload(entity.payload)?.country : discoveryPlaceOf(entity)?.name); // the same name as in the strip above the cards
  const openCard = () => { onPress(); navigateToDetail(); };

  return (
    <Animated.View style={[cs.cardWrapper, animStyle]}><ScrollView testID="map-card-scroll" style={cs.cardScroll} nestedScrollEnabled alwaysBounceVertical={false} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      <Pressable
        style={[cs.card, { backgroundColor: PAPERS[paper].ground, borderColor: PAPERS[paper].edge }]}
        onPress={openCard}
        accessible={false}
      ><CardPaper.Provider value={paper}>
        {/* Keep the detail action separate from image information and row actions. */}
        {renderBody(<View
          style={cs.kind}
          accessible
          accessibilityRole="button"
          accessibilityLabel={`${[named, `${typeLabel} card`].filter(Boolean).join(', ')}. Double-tap to view details.`}
          accessibilityHint="Swipe left or right to browse nearby entities"
          accessibilityActions={[{ name: 'activate' }]}
          onAccessibilityAction={({ nativeEvent }) => {
            if (nativeEvent.actionName === 'activate') openCard();
          }}
        >
          <View style={[cs.kindDot, { backgroundColor: live ? brand.ink : cfg.color }]} />
          <Text style={[cs.kindText, { color: PAPERS[paper].quiet }]}>{typeLabel}</Text>
        </View>)}
        {isExpanded && (
          <MapEntityActionRow
            entity={entity}
            onBeforeNavigate={onBeforeNavigate}
            isRecommendation={isRecommendation}
            paper={paper}
          />
        )}
      </CardPaper.Provider></Pressable></ScrollView>
    </Animated.View>
  );
}

// ── MapCarousel public ref ────────────────────────────────────────────────────

export interface MapCarouselRef {
  /**
   * Scroll the FlatList to the given index.
   * @param index  - zero-based card index
   * @param animated - whether to animate the scroll (default true).
   *                   Pass false for instant restoration (e.g. back-navigation).
   */
  scrollToIndex: (index: number, animated?: boolean) => void;
}

// ── Main component ────────────────────────────────────────────────────────────

interface MapCarouselProps {
  entities: MapEntity[];
  activeIndex: number;
  onIndexChange: (index: number) => void;
  onFiltersPress?: () => void; /** Given while no place is known: the empty card then asks for one. */ onChooseCity?: () => void; /** Given while something on the map could not be read: an empty list is then no answer. */ onMapRetry?: () => void; /** Only a part of it: the rest was read. */ mapPartlyRead?: boolean;
  /** Passport mode: true while the getPassportMap fetch is in-flight. */
  passportLoading?: boolean;
  /** Passport mode: non-null when getPassportMap returned ok:false. */
  passportError?: string | null;
  /** Passport mode: called when the user taps "Retry". */
  onPassportRetry?: () => void;
  /** Places layer: true while the getDiscoveryPlaces fetch is in-flight. */
  placesLoading?: boolean;
  /** Places layer: non-null when getDiscoveryPlaces returned ok:false or threw. */
  placesError?: string | null;
  /** Places layer: true when the fetch succeeded but returned zero results. */
  placesEmpty?: boolean;
  /** Places layer: called when the user taps "Retry" or "Refresh". */
  onPlacesRetry?: () => void;
  /**
   * Called immediately before any card detail push (router.push). The map
   * screen uses this to distinguish a back-nav re-focus from a tab-switch
   * re-focus so it can decide whether to restore or clear selectedEntityId.
   */
  onBeforeNavigate?: () => void;
  /**
   * §35: true when `entities` is the result list of an active Compass ask.
   *
   * The map screen is the only place that knows this (it swaps
   * `compassOverrideEntities` in for the default entity list), and the carousel
   * cannot infer it: a decisionId stays active across the whole
   * accept → route → arrive → contribute loop, so "a decision is open" is NOT
   * the same claim as "these cards are that decision's options". Without this
   * flag `compass_option_selected` and `recommendation_accepted` are not
   * sourceable honestly, so they are simply not emitted.
   */
  compassResults?: boolean; /** Compass was asked and found nothing to show: what the card says, and the way back to the map. */ noAnswer?: NoAnswer;
  style?: any;
}

export const MapCarousel = forwardRef<MapCarouselRef, MapCarouselProps>(
  function MapCarousel(
    {
      entities,
      activeIndex,
      onIndexChange,
      onFiltersPress, onChooseCity, onMapRetry, mapPartlyRead,
      passportLoading,
      passportError,
      onPassportRetry,
      placesLoading,
      placesError,
      placesEmpty,
      onPlacesRetry,
      onBeforeNavigate,
      compassResults, noAnswer,
      style,
    },
    ref,
  ) {
    const flatListRef = useRef<FlatList<MapEntity>>(null);
    const scrollX = useSharedValue(0);

    // ── Store integration ────────────────────────────────────────────────────
    // previewDetent is the single source of truth for the sheet height tier.
    // Phase 2D (back-navigation) will call setPreviewDetent from outside to
    // restore state; Phase 2C (this file) is the only writer of the animation.
    const { previewDetent, setPreviewDetent } = useMapStore();

    // ── Reduce-motion detection ──────────────────────────────────────────────
    // Mirror the pattern used by StampEarnedToast: read once on mount and
    // subscribe to changes so runtime accessibility changes are respected.
    const reduceMotionRef = useRef(false);
    useEffect(() => {
      AccessibilityInfo.isReduceMotionEnabled().then((v) => {
        reduceMotionRef.current = v;
      });
      const sub = AccessibilityInfo.addEventListener(
        'reduceMotionChanged',
        (v) => { reduceMotionRef.current = v; },
      );
      return () => sub.remove();
    }, []);

    // ── Animated height ──────────────────────────────────────────────────────
    // Total container height (not card area) so overflow:hidden clips cleanly.
    const animHeight = useSharedValue(detentToHeight(previewDetent));

    // isMounted guard — skip the animation on the very first effect run since
    // animHeight is already initialised to the correct value.
    const isMountedRef = useRef(false);
    useEffect(() => {
      if (!isMountedRef.current) {
        isMountedRef.current = true;
        return;
      }
      const target = detentToHeight(previewDetent);
      if (reduceMotionRef.current) {
        animHeight.value = withTiming(target, { duration: 0 });
      } else {
        animHeight.value = withSpring(target, SPRING_CFG);
      }
      // animHeight and reduceMotionRef are stable Reanimated / React refs.
    }, [previewDetent]); // eslint-disable-line react-hooks/exhaustive-deps

    const containerAnimStyle = useAnimatedStyle(() => ({
      height: animHeight.value,
    }));

    // ── PanResponder (three-detent) ──────────────────────────────────────────
    // Uses refs so the stable PanResponder always sees the latest state without
    // being recreated on every render.
    const setPreviewDetentRef = useRef(setPreviewDetent);
    setPreviewDetentRef.current = setPreviewDetent;

    // Swiped on to a card with nothing more to say: back to the open card, not an empty page under it.
    const more = hasMoreInFull(entities[activeIndex] ?? entities[0]), moreRef = useRef(more); moreRef.current = more;
    useEffect(() => { if (previewDetent === 'full' && !more) setPreviewDetent('medium'); }, [previewDetent, more, setPreviewDetent]);

    const currentDetentRef = useRef<PreviewDetent>(previewDetent);
    useEffect(() => { currentDetentRef.current = previewDetent; }, [previewDetent]);

    const panResponder = useRef(
      PanResponder.create({
        // Only claim the gesture if there's clear vertical intent.
        onStartShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 2,
        onMoveShouldSetPanResponder:  (_, g) => Math.abs(g.dy) > 5,
        onPanResponderRelease: (_, g) => {
          const curr = currentDetentRef.current;
          // Drag up past 30 px threshold → advance to next detent.
          if (g.dy < -30) {
            if (curr === 'collapsed') setPreviewDetentRef.current('medium');
            else if (curr === 'medium' && moreRef.current) setPreviewDetentRef.current('full');
          }
          // Drag down past 30 px threshold → step back to previous detent.
          else if (g.dy > 30) {
            if (curr === 'full') setPreviewDetentRef.current('medium');
            else if (curr === 'medium') setPreviewDetentRef.current('collapsed');
          }
        },
      }),
    ).current;

    // The map is moving the strip, no finger is on it. Until it has arrived, a rest on the way is nobody's choice: it
    // must not select that card, open its sheet and take the map there.
    const movedByMap = useRef(false);
    useImperativeHandle(ref, () => ({
      scrollToIndex: (index: number, animated = true) => {
        if (index >= entities.length) return;
        movedByMap.current = animated && Math.abs(scrollX.value - index * SNAP_INTERVAL) > 1;
        // To the card's own snap point, which is its place in getItemLayout. Not "the middle of the view": the list does
        // not know its width before it is laid out and then rests half a card off.
        flatListRef.current?.scrollToIndex({ index, animated }); // a list throws at an index past its end, and a layover that ended while its page was open takes the last card along
      },
    }));

    const scrollHandler = useAnimatedScrollHandler({
      onScroll: (event) => {
        scrollX.value = event.contentOffset.x;
      },
    });

    // ── §35 selection telemetry ──────────────────────────────────────────────
    //
    // Fire-and-forget: this never blocks, reorders or gates the selection it
    // reports. `opened` distinguishes a TAP (which pushes the detail screen)
    // from a swipe that merely moves the selection — only a tap is treated as
    // choosing a Compass option or accepting a recommendation.
    const emitSelection = useCallback(
      (index: number, opened: boolean) => {
        const entity = entities[index];
        if (!entity) return;
        try {
          const kind = entityKind(entity);
          const isCompassOption = compassResults === true;

          if (TELEMETRY_ZONE_KINDS.includes(kind)) {
            emitMapEvent('zone_selected', {
              ref: entityTelemetryRef(entity),
              source: isCompassOption ? 'compass_pick' : 'marker',
              forecast: isForecastKind(kind),
            });
          } else {
            emitMapEvent('place_opened', {
              ref: entityTelemetryRef(entity),
              source: isCompassOption ? 'compass_pick' : 'marker',
              rank: index,
            });
          }

          if (!opened || !isCompassOption) return;

          const distanceKm = entityDistanceKm(entity);
          emitMapEvent('compass_option_selected', {
            ref: entityTelemetryRef(entity),
            optionIndex: index,
            optionCount: entities.length,
            ...(distanceKm != null ? { distance: distanceBucket(distanceKm) } : {}),
          });

          // Opening a pick is one of §35's acceptance routes. Gated on an
          // actually-live decision so a stale flag can never manufacture one.
          if (currentDecisionId() !== null) {
            emitMapEvent('recommendation_accepted', {
              ref: entityTelemetryRef(entity),
              via: 'open',
              optionIndex: index,
              optionCount: entities.length,
            });
          }
        } catch {
          // Deliberately swallowed.
        }
      },
      [entities, compassResults],
    );

    const handleMomentumScrollEnd = useCallback(
      (e: NativeSyntheticEvent<NativeScrollEvent>) => {
        const offsetX = e.nativeEvent.contentOffset.x;
        const index = Math.round(offsetX / SNAP_INTERVAL);
        const clamped = Math.max(0, Math.min(index, entities.length - 1));
        if (movedByMap.current) { if (clamped === activeIndex) movedByMap.current = false; return; }
        if (clamped !== activeIndex) {
          emitSelection(clamped, false);
          onIndexChange(clamped);
        }
      },
      [entities.length, activeIndex, onIndexChange, emitSelection],
    );

    // Active entity for the peek strip label (falls back to first entity when
    // activeIndex is out of range).
    const peekEntity = entities[activeIndex] ?? entities[0];

    // Card-area content — same as before; empty/loading/error handled here.
    // Visible only when detent > collapsed (overflow:hidden clips the card area).
    const renderCardArea = () => {
      if (entities.length === 0) { if (noAnswer) return <NoAnswerCard {...noAnswer} />;
        if (passportLoading) return <LoadingCard title="Loading your stamps…" body="Fetching your passport map, hang tight." />;
        if (passportError)   return <PassportErrorCard onRetry={onPassportRetry} />;
        if (placesLoading)   return <LoadingCard title="Loading places…" body="Finding places nearby, hang tight." />;
        if (placesError)     return <PlacesErrorCard onRetry={onPlacesRetry} />;
        if (placesEmpty)     return <PlacesEmptyCard onRetry={onPlacesRetry} />;
        if (onMapRetry && !onChooseCity && !mapPartlyRead) return <PlacesErrorCard what="the map" onRetry={onMapRetry} />; return <EmptyCard onFiltersPress={onFiltersPress} onChooseCity={onChooseCity} onMapRetry={onMapRetry} />;
      }
      return (
        <AnimatedFlatList testID="map-card-strip" keyboardShouldPersistTaps="handled"
          ref={flatListRef}
          data={entities}
          keyExtractor={(item) => item.id}
          horizontal
          showsHorizontalScrollIndicator={false}
          snapToInterval={SNAP_INTERVAL}
          snapToAlignment="start" // the padding gives the card its place already; "center" let a swiped card rest beside it
          decelerationRate="fast"
          contentContainerStyle={{
            paddingLeft: CARD_OFFSET - CARD_MARGIN, paddingRight: SCREEN_WIDTH - SNAP_INTERVAL - CARD_OFFSET + CARD_MARGIN, // so that the last card reaches the same place
          }}
          onScroll={scrollHandler}
          scrollEventThrottle={16}
          onScrollBeginDrag={() => { movedByMap.current = false; }}
          onMomentumScrollEnd={handleMomentumScrollEnd}
          initialScrollIndex={activeIndex}
          getItemLayout={(_data, index) => ({
            length: SNAP_INTERVAL,
            offset: SNAP_INTERVAL * index,
            index,
          })}
          renderItem={({ item, index }) => (
            <VisibleProjectedRecommendation recommendation={item.recommendation}>
            <MapEntityCard
              entity={item}
              index={index}
              scrollX={scrollX}
              onBeforeNavigate={onBeforeNavigate}
              isRecommendation={compassResults}
              onPress={() => {
                emitSelection(index, true);
                if (index !== activeIndex) onIndexChange(index);
              }}
            />
            </VisibleProjectedRecommendation>
          )}
        />
      );
    };

    return (
      <Animated.View
        style={[cs.container, containerAnimStyle, style]}
        accessibilityRole="scrollbar"
      >
        {/* Always-visible peek strip — drag handle + entity label + detent toggle */}
        <PeekStrip
          entity={peekEntity}
          place={entities.length ? `${Math.max(entities.indexOf(peekEntity), 0) + 1} of ${entities.length}` : null}
          detent={previewDetent}
          onMoveToDetent={setPreviewDetent}
          panHandlers={panResponder.panHandlers as Record<string, unknown>}
        />
        {/* Card carousel — clipped to zero when collapsed via overflow:hidden, and then out of reach of a screen reader and the keyboard too */}
        <EventViewport viewportRef={flatListRef} active={previewDetent !== 'collapsed'}>
          <View style={[cs.cards, previewDetent === 'collapsed' && cs.cardsAway]} aria-hidden={previewDetent === 'collapsed' || undefined}>{entities.length ? renderCardArea() : <ScrollView testID="map-card-message" style={cs.cardScroll} alwaysBounceVertical={false} keyboardShouldPersistTaps="handled">{renderCardArea()}</ScrollView>}</View>
        </EventViewport>
        {/* Full-detent extended detail — only rendered in the full state */}
        {previewDetent === 'full' && peekEntity ? (
          <ScrollView key={peekEntity.id} style={cs.fullDetailScroll} testID="carousel-full-detail" keyboardShouldPersistTaps="handled"><EntityFullDetail entity={peekEntity} /></ScrollView>
        ) : null}
      </Animated.View>
    );
  },
);

// ── Styles ────────────────────────────────────────────────────────────────────

const cs = StyleSheet.create({
  // As tall as it is, also below closed cards: squeezed, what is in it came up behind the strip.
  cards: { height: CARD_AREA_HEIGHT, flexShrink: 0 }, cardsAway: Platform.select({ web: { visibility: 'hidden', transitionProperty: 'visibility', transitionDuration: '300ms' /* seen until the strip has closed */ } as object, default: {} }),
  container: {
    // Positioned by parent (absolute, bottom + safeArea).
    // overflow:'hidden' is required so the card area is clipped to zero height
    // when the carousel is collapsed — without it cards bleed below the container
    // on iOS (RN doesn't clip children by default).
    overflow: 'hidden',
  },

  // ── Peek strip: a dark pill, and the gap below it ───────────────────────────
  peekStrip: { height: PEEK_HEIGHT, paddingHorizontal: MAP_EDGE, paddingBottom: 8 },
  handleBar: {
    position: 'absolute',
    top: 5,
    left: '50%',
    marginLeft: -16,
    width: 32,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(242,245,247,0.34)',
  },
  peekRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingLeft: 17,
    paddingRight: 5,
    borderRadius: radius.pill,
    backgroundColor: mapChrome.surface,
    borderWidth: 1,
    borderColor: mapChrome.hairlineStrong,
  },
  peekDot: { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2 },
  peekTitle: { flexShrink: 1, fontSize: 16, lineHeight: 21, fontWeight: '800', letterSpacing: -0.45, color: mapInk.words },
  peekKind: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.15, color: mapInk.quiet },
  peekActionBtn: {
    marginLeft: 'auto',
    width: avatar.s34, height: avatar.s34,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: avatar.s34 / 2,
    backgroundColor: mapChrome.surfaceInset,
    flexShrink: 0,
  },

  // ── A card ──────────────────────────────────────────────────────────────────
  cardWrapper: {
    width: CARD_WIDTH,
    marginHorizontal: CARD_MARGIN,
  }, cardScroll: { height: CARD_AREA_HEIGHT, flexGrow: 0, borderRadius: corner.card }, // a card that larger text makes taller scrolls; with overflow 'visible' iOS squeezes it to this height instead
  card: {
    backgroundColor: brand.paper,
    borderRadius: corner.card,
    borderWidth: 1,
    borderColor: brand.paper,
    padding: 9,
    gap: 10,
  },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 13 },
  topText: { flex: 1, minWidth: 0, paddingRight: 6 },
  picture: { width: CARD_PICTURE, height: CARD_PICTURE },
  stampArt: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  kindRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginBottom: 1 },
  kind: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 },
  beside: { flexShrink: 1, fontSize: 13, lineHeight: 17, letterSpacing: -0.1 },
  kindDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2 },
  kindText: { fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.15 },
  attributionRow: { gap: 1, paddingHorizontal: 4 },
  attributionText: { fontSize: 12, lineHeight: 16, color: brand.secondary },

  // ── A message in place of the cards, and what is still being read ───────────
  messageCard: { width: SCREEN_WIDTH - 2 * MAP_EDGE, alignSelf: 'center', alignItems: 'flex-start', gap: 5, padding: 18 },
  messageSign: { position: 'absolute', top: 11, right: 14, width: 50, height: 36, alignItems: 'center', justifyContent: 'center' },
  messageTitle: { ...voice.card, color: brand.ink, paddingRight: 54 },
  messageBody: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary, paddingRight: 8 },
  messageButtons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 9 },
  messageBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 46, paddingHorizontal: 20, borderRadius: radius.pill, backgroundColor: brand.orange },
  messageBtnQuiet: { backgroundColor: brand.soft },
  messageBtnText: { ...voice.button, color: brand.ink },
  loadingCard: { width: SCREEN_WIDTH - 2 * MAP_EDGE, alignSelf: 'center' },
  loadingTitle: { fontSize: 20, lineHeight: 24, fontWeight: '800', letterSpacing: -0.7, color: brand.ink },
  loadingButtons: { flexDirection: 'row', gap: 6 },

  // ── Full-detent extended detail section ──────────────────────────────────────
  fullDetailScroll: { flex: 1, marginTop: 8, marginHorizontal: MAP_EDGE, borderRadius: corner.card, backgroundColor: brand.paper },
  fullDetail: { padding: 20, gap: 14 },
  fullDetailText: { fontSize: 17, lineHeight: 25, letterSpacing: -0.25, color: brand.ink },
  fullDetailRow: { flexDirection: 'row', alignItems: 'baseline', gap: 12 },
  fullDetailLabel: { width: 118, fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.secondary },
  fullDetailValue: { flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
});

interface NoAnswer { title: string; body: string; onBack: () => void }

function NoAnswerCard({ title, body, onBack }: NoAnswer) {
  return (
    <View style={[cs.card, cs.messageCard]} accessibilityRole="text">
      <MessageSign icon={Compass} />
      <Text style={cs.messageTitle}>{title}</Text>
      <Text style={cs.messageBody}>{body}</Text>
      <View style={cs.messageButtons}><MessageButton onPress={onBack} label="Back to the map" /></View>
    </View>
  );
}
