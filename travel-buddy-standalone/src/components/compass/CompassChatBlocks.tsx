/**
 * CompassChatBlocks — Phase 5 dynamic UI rendering for Compass chat replies.
 *
 * Maps server-validated `uiBlocks` (every entity backed by real Phase 4 tool
 * data — real ids, real handles, real coordinates) plus the itinerary payload
 * to inline chat interfaces:
 *
 *   place_cards → compact place cards   (tap → map focus / search fallback)
 *   event_cards → compact event cards   (tap → /event/[id])
 *   person_cards → circle-member cards  (tap → /u/[handle])
 *   map          → map preview rows     (tap → /map centered on the place)
 *   comparison   → comparison table     (row tap → the entity's screen)
 *   itinerary payload → day timeline
 *
 * No dead ends: every card and row navigates to a real screen, and place
 * cards expose "Plan" through the existing PlanPicker flow (user-confirmed;
 * mutations never fire from a bare tap).
 *
 * What was hidden from a card is taken out before this (lib/compassShownBlocks.ts).
 */
import { codeWords } from '../../lib/codeWords.ts';
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, View, Text, Pressable, StyleSheet, Image, Linking } from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { directionsUrl } from '../../lib/maps.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from '../../services/discoveryViewerScope.ts';
import { useRouter, useFocusEffect } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import {
  MapPin, ChevronRight, History, Plus, Radio, Sparkles, Star, Navigation, UsersRound, type LucideIcon,
} from 'lucide-react-native';
import {
  reportCompassViewed,
  type CompassUiBlock, type CompassUiPlace, type CompassUiEvent, type CompassUiPerson,
  type CompassComparisonRow, type CompassAskPayload, type CompassUiConfidence,
} from '../../services/compass.ts';
import { resolveHeaderImage } from '../../lib/visuals/resolveHeaderImage.ts';
import type { HeaderCandidate } from '../../lib/visuals/resolveHeaderImage.ts';
import { AiRepresentationLabel } from '../visuals/AiRepresentationLabel.tsx';
import { EventPhoto } from '../events/EventPhoto.tsx';
import { Avatar } from '../ui/Avatar.tsx';
import { SHADES } from '../ui/CityPhoto.tsx';
import { SheetEnd, SheetHandle, sheetLook } from '../ui/SheetParts.tsx';
import { TicketTear } from '../ui/Ticket.tsx';
import { PartTitle, Pill, PlaceTicket } from './compassLook.tsx';
import { formatCompassEventChip } from '../../utils/compassFormat.ts';
import { CompassMiniMap } from './CompassMiniMap';
import { CompassWhySheet } from './CompassWhySheet.tsx';
import {
  haversineKm, formatDistanceKm, type CompassMiniMapPoint,
} from './compassMiniMapShared.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { avatar, dot } from '../../theme/tokens.ts';
import { HideCardMenu } from './HideCardMenu.tsx';
import { canHide, fromFeedback } from '../../services/hiddenChoices.ts';
import type { HideableCard } from '../../types/hideableCard.ts'; import { spokenValue } from '../../lib/spokenValue.ts'; import { webName } from '../../lib/spokenOnWeb.ts';

export interface CompassChatBlocksProps {
  blocks?: CompassUiBlock[];
  payload?: CompassAskPayload | null;
  /** Opens the existing PlanPicker flow for a real place (user confirms the write). */
  onAddPlaceToPlan?: (place: CompassUiPlace) => void;
}

export function CompassChatBlocks({ blocks, payload, onAddPlaceToPlan }: CompassChatBlocksProps) {
  const hasBlocks = (blocks ?? []).length > 0;
  const hasItinerary = payload?.type === 'itinerary' && (payload.days ?? []).length > 0;
  if (!hasBlocks && !hasItinerary) return null;

  return (
    <View style={s.wrap}>
      {(blocks ?? []).map((b, i) => (
        <BlockRenderer key={`${b.type}_${i}`} block={b} onAddPlaceToPlan={onAddPlaceToPlan} />
      ))}
      {hasItinerary ? <ItineraryBlock payload={payload!} /> : null}
    </View>
  );
}

function BlockRenderer({ block, onAddPlaceToPlan }: {
  block: CompassUiBlock;
  onAddPlaceToPlan?: (place: CompassUiPlace) => void;
}) {
  switch (block.type) {
    case 'place_cards':
      return (
        <View style={s.stack}>
          {block.places.map((p) => (
            <PlaceBlockCard key={p.id} place={p} onAddToPlan={onAddPlaceToPlan} />
          ))}
        </View>
      );
    case 'event_cards':
      return <EventCardsBlock events={block.events} />;
    case 'person_cards':
      return (
        <View style={s.stack}>
          {block.people.map((p) => <PersonBlockCard key={p.handle} person={p} />)}
        </View>
      );
    case 'map':
      return <MapBlock places={block.places} />;
    case 'comparison':
      return <ComparisonBlock columns={block.columns} rows={block.rows} />;
    default:
      return null;
  }
}

// ── "Hide this category" / "Mute #topic" ──────────────────────────────────────

/** Over the picture and never on the title: the menu is a round button of its own, and no part of the title's button. */
function CardMenu({ card, name, onInk }: { card: HideableCard; name: string; /** On an ink ticket: white dots, no ground. */ onInk?: boolean }) {
  if (!canHide(card)) return null;
  return <HideCardMenu card={card} label={`Hide or mute from ${name}`} style={onInk ? s.menuOnInk : s.menuOnPhoto} tint={onInk ? brand.paper : brand.ink} />;
}

// ── Navigation targets (all real screens) ─────────────────────────────────────

function hasCoordinates(point: { lat?: number | null; lng?: number | null } | null | undefined): point is { lat: number; lng: number } {
  return point != null && typeof point.lat === 'number' && Math.abs(point.lat) <= 90
    && typeof point.lng === 'number' && Math.abs(point.lng) <= 180;
}

export function usePlaceNavigation() {
  const router = useRouter();
  return (place: CompassUiPlace) => {
    // Fire-and-forget "viewed" outcome — the user actually opened this card.
    // Prefer the server-issued recommendation token (exact attribution);
    // fall back to the bare item id on older payloads.
    reportCompassViewed(place.recommendationToken ?? null, place.id);
    if (hasCoordinates(place)) {
      router.push({
        pathname: '/map',
        params: {
          // §35: this session originates from Compass.
          entry: 'compass',
          lat: String(place.lat),
          lng: String(place.lng),
          focusId: place.id,
          title: place.name,
          ...(place.category ? { category: place.category } : {}), ...(place.city ? { city: place.city } : {}),
        },
      } as any);
    } else {
      router.push({ pathname: '/search', params: { q: place.name, type: 'places' } } as any);
    }
  };
}

// ── Confidence pill (Phase 8) ─────────────────────────────────────────────────
//
// Surfaces the server's data-confidence label honestly:
//   verified_live → "Checked live", community_reported → "Community reports",
//   historical → "Past records", ai_inference → "Inferred by AI".
// Each has its own sign beside its word, so none of them is told by a colour.

const CONFIDENCE_LOOK: Record<string, { text: string; Icon: LucideIcon }> = {
  verified_live:      { text: 'Checked live',      Icon: Radio },
  community_reported: { text: 'Community reports', Icon: UsersRound },
  historical:         { text: 'Past records',      Icon: History },
  ai_inference:       { text: 'Inferred by AI',    Icon: Sparkles },
};

/** Plain-language explanation for each source class (tap-to-explain sheet). */
const CONFIDENCE_EXPLANATION: Record<string, string> = {
  verified_live:      'This info was checked against a live source, so it reflects what\u2019s happening right now.',
  community_reported: 'This info comes from reports by travelers in the community. It\u2019s usually reliable, but hasn\u2019t been verified live.',
  historical:         'This info is based on past records. Things like hours or availability may have changed since it was last checked.',
  ai_inference:       'This info was inferred by AI from general knowledge, not confirmed by a live source or the community. Double-check before relying on it.',
};

/** "Checked Jul 21, 10:30 AM" — falls back to null when the date is invalid. */
function formatCheckedAt(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    return `Checked ${d.toLocaleString(undefined, {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    })}`;
  } catch {
    return `Checked ${d.toISOString()}`;
  }
}

function ConfidencePill({ confidence, testID, onInk }: {
  confidence?: CompassUiConfidence | null;
  testID: string;
  onInk?: boolean;
}) {
  const [open, setOpen] = useState(false);
  useFocusEffect(useCallback(() => () => setOpen(false), []));
  if (!confidence) return null;
  const c = CONFIDENCE_LOOK[confidence.sourceClass];
  if (!c) return null;
  const checked = formatCheckedAt(confidence.checkedAt);
  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        style={({ pressed }) => [s.sure, onInk && s.sureOnInk, pressed && s.pressed]}
        accessibilityRole="button"
        accessibilityLabel={`Data confidence: ${confidence.label}. Tap to learn what this means.`} accessibilityValue={spokenValue(c.text !== confidence.label && c.text)} {...webName(`Data confidence: ${confidence.label}. Tap to learn what this means.`, c.text !== confidence.label && c.text)}
        testID={testID}
      >
        <c.Icon size={16} strokeWidth={2.4} color={onInk ? brand.paper : brand.ink} />
        <Text style={[s.sureText, onInk && s.onInk]}>{c.text}</Text>
      </Pressable>
      <Modal
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        <View style={sheetLook.scrimAround}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setOpen(false)}
            accessible={false}
            testID={`${testID}-sheet-backdrop`}
          />
          {/* Contain body taps here. The surrounding card has its own navigation action. */}
          <Pressable accessible={false} onPress={event => event?.stopPropagation()}
            style={sheetLook.page} testID={`${testID}-sheet`}
            accessibilityViewIsModal onAccessibilityEscape={() => setOpen(false)}>
            <SheetHandle />
            <View style={s.sureSheet}>
              <c.Icon size={30} strokeWidth={2.2} color={brand.ink} />
              <Text style={s.sureTitle}>
                {confidence.label}
              </Text>
              <Text style={s.sureBody}>
                {CONFIDENCE_EXPLANATION[confidence.sourceClass]}
              </Text>
              {confidence.dataNote ? (
                <Text style={s.sureNote} testID={`${testID}-sheet-note`}>
                  {confidence.dataNote}
                </Text>
              ) : null}
              {checked ? (
                <Text style={s.sureChecked} testID={`${testID}-sheet-checked`}>
                  {checked}
                </Text>
              ) : null}
              <Pill label="Got it" tone="main" large accessibilityLabel="Close data confidence explanation" onPress={() => setOpen(false)} testID={`${testID}-sheet-close`} style={s.sureClose} />
            </View>
            <SheetEnd />
          </Pressable>
        </View>
      </Modal>
    </>
  );
}

// ── Place ─────────────────────────────────────────────────────────────────────

function PlaceBlockCard({ place, onAddToPlan }: {
  place: CompassUiPlace;
  onAddToPlan?: (place: CompassUiPlace) => void;
}) {
  const openPlace = usePlaceNavigation();
  const [directionsFailed, setDirectionsFailed] = useState(false);
  const [opening, setOpening] = useState(false);
  const activeLink = useRef<object | null>(null);
  const mapLink = hasCoordinates(place) ? directionsUrl('web', place.lat, place.lng) : null;
  useLayoutEffect(() => {
    setDirectionsFailed(false);
    setOpening(false);
    return () => { activeLink.current = null; };
  }, [mapLink, place.id]);
  const openDirections = async () => {
    if (!mapLink || activeLink.current) return;
    const attempt = currentDiscoveryScope();
    activeLink.current = attempt;
    setOpening(true);
    setDirectionsFailed(false);
    try {
      if (await Linking.openURL(mapLink) === false) throw new Error('Directions unavailable');
    } catch {
      if (activeLink.current === attempt && isCurrentDiscoveryScope(attempt)) {
        setDirectionsFailed(true);
        AccessibilityInfo.announceForAccessibility?.('Could not open directions. Try again.');
      }
    } finally {
      if (activeLink.current === attempt) {
        activeLink.current = null;
        setOpening(false);
      }
    }
  };
  const [whyOpen, setWhyOpen] = useState(false);
  const whyButton = useRef<View>(null);
  // The AI chat tab stays mounted across navigation (it's a persistent tab,
  // not a stack screen), so tapping into a place and coming back would
  // otherwise leave this sheet's local state open — a "ghost sheet" that
  // reappears without the trigger being pressed again. Close on blur.
  useFocusEffect(useCallback(() => () => {
    setWhyOpen(false);
    activeLink.current = null;
    setOpening(false);
    setDirectionsFailed(false);
  }, []));
  // Track hero image load errors so we can fall back to the ticket on ink
  const [imageError, setImageError] = useState(false);

  // Build candidates with real source metadata so isRepresentation is correct.
  const _compassCandidates: HeaderCandidate[] = [];
  if (place.headerImageUrl) {
    _compassCandidates.push({
      url: place.headerImageUrl,
      source: ((place.headerImageSource as HeaderCandidate['source']) ?? 'provider'),
    });
  }
  // No picture of the category as a last resort: here it would stand under the name of this place (PlaceTicket).
  const resolvedCompass = resolveHeaderImage(_compassCandidates, {
    entityType: 'place',
    category: place.category ?? undefined,
  });
  const resolvedUrl = resolvedCompass?.url ?? null;
  const hasImage = Boolean(resolvedUrl) && !imageError;

  return (
    <>
      {/* The card keeps its whole-card touch target and pressed style, but is not
          one accessibility stop: "View <place>" is its own stop, and the confidence,
          Plan, Directions and Why controls inside are reached separately. */}
      <Pressable
        style={({ pressed }) => [s.card, pressed && s.pressed]}
        onPress={() => openPlace(place)}
        accessible={false}
        testID={`compass-block-place-${place.id}`}
      >
        <View style={s.photo}>
          {/* Hero image: rendered when the resolver returns a URL */}
          {hasImage ? (
            <Image
              source={{ uri: resolvedUrl! }}
              style={StyleSheet.absoluteFill}
              resizeMode="cover"
              accessibilityLabel={place.name}
              testID={`compass-block-place-image-${place.id}`}
              onError={() => setImageError(true)}
            />
          ) : (
            <PlaceTicket style={s.noPhoto} testID={`compass-block-place-strip-${place.id}`} />
          )}
          {hasImage ? <LinearGradient colors={SHADES.foot.colors} locations={SHADES.foot.locations} style={StyleSheet.absoluteFill} pointerEvents="none" /> : null}
          <View style={s.photoWords}>
            {place.category ? <Text style={s.kind}>{codeWords(place.category)}</Text> : null}
            <View
              style={s.titleRow}
              accessible
              accessibilityRole="button"
              accessibilityLabel={`View ${place.name}`}
              accessibilityActions={[{ name: 'activate' }]}
              onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'activate') openPlace(place); }}
              testID={`compass-block-place-open-${place.id}`}
            >
              <Text style={s.photoTitle} numberOfLines={2}>{place.name}</Text>
            </View>
          </View>
          <CardMenu card={fromFeedback(place.feedback)} name={place.name} />
        </View>
        <View style={s.cardBody}>
          {/* AI-generated representation disclosure: shown below the picture when source=ai_generated */}
          {resolvedCompass?.isRepresentation && !imageError && hasImage && (
            <AiRepresentationLabel
              testID={`compass-block-place-ai-label-${place.id}`}
            />
          )}
          <View style={s.facts}>
            {place.rating != null ? (
              <View style={s.fact}>
                <Star size={18} strokeWidth={2} color={brand.ink} fill={brand.orange} />
                <Text style={s.factStrong}>{place.rating.toFixed(1)}</Text>
              </View>
            ) : null}
            {place.openNow != null ? (
              <Text style={place.openNow ? s.factStrong : s.factShut} testID={`compass-open-now-${place.id}`}>
                {place.openNow ? 'Open now' : 'Closed now'}
              </Text>
            ) : null}
            {(place.neighborhood || place.city) ? (
              <Text style={[s.factText, s.factWhere]} numberOfLines={2}>{place.neighborhood ?? place.city}</Text>
            ) : null}
          </View>
          {place.blurb ? <Text style={s.blurb} numberOfLines={3}>{place.blurb}</Text> : null}
          <View style={s.cardActions}>
            {onAddToPlan ? (
              <Pill label="Plan" icon={Plus} tone="ink" onPress={() => onAddToPlan(place)} accessibilityLabel={`Add ${place.name} to plan`} testID={`compass-block-place-plan-${place.id}`} />
            ) : null}
            {/* Honest coordinates only, no name-only fallback. Mirrors PlaceCard/PlaceDetailSheet. */}
            {mapLink ? (
              <Pill label="Directions" icon={Navigation} tone="paper" onPress={openDirections} accessibilityState={{ busy: opening, disabled: opening }} accessibilityLabel={`Directions to ${place.name}`} testID={`compass-block-place-directions-${place.id}`} />
            ) : null}
          </View>
          {directionsFailed ? <Text style={s.failed}>Could not open directions. Try again.</Text> : null}
          {place.confidence || place.recommendationToken ? (
            <View style={s.basis}>
              <ConfidencePill confidence={place.confidence} testID={`compass-confidence-${place.id}`} />
              {place.recommendationToken ? (
                <Pressable
                  ref={whyButton}
                  style={({ pressed }) => [s.whyBtn, pressed && s.pressed]}
                  onPress={() => setWhyOpen(true)}
                  accessibilityRole="button"
                  accessibilityLabel={`Why am I seeing ${place.name}?`}
                  testID={`compass-block-place-why-${place.id}`}
                >
                  <Text style={s.whyBtnText}>Why this?</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
      </Pressable>
      {place.recommendationToken ? (
        <CompassWhySheet
          visible={whyOpen}
          recommendationId={place.recommendationToken}
          onClose={() => setWhyOpen(false)}
          returnFocusRef={whyButton}
        />
      ) : null}
    </>
  );
}

// ── Event ─────────────────────────────────────────────────────────────────────

function EventBlockCard({ event }: { event: CompassUiEvent }) {
  'use no memo'; const router = useRouter();
  const [whyOpen, setWhyOpen] = useState(false);
  const whyButton = useRef<View>(null);
  useFocusEffect(useCallback(() => () => setWhyOpen(false), []));
  const openEvent = () => {
    reportCompassViewed(event.recommendationToken ?? null, event.id);
    router.push(`/event/${event.id}` as any);
  };
  return (
    <>
      <Pressable
        style={({ pressed }) => [s.ticket, pressed && s.pressed]}
        onPress={openEvent}
        accessible={false}
        testID={`compass-block-event-${event.id}`}
      >
        <View style={s.ticketTop}>
          <View style={s.ticketWords}>
            <Text style={s.when}>{formatCompassEventChip(event.startsAt, null, event.timezone)}</Text>
            <View
              accessible
              accessibilityRole="button"
              accessibilityLabel={`View event ${event.title}`}
              accessibilityActions={[{ name: 'activate' }]}
              onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'activate') openEvent(); }}
              testID={`compass-block-event-open-${event.id}`}
            >
              <Text style={s.ticketTitle} numberOfLines={3}>{event.title}</Text>
            </View>
            {event.city ? <Text style={s.ticketCity} numberOfLines={1}>{event.city}</Text> : null}
          </View>
          <EventPhoto category={event.category} shade="none" width={96} style={s.ticketPhoto} />
        </View>
        {event.description ? <Text style={s.ticketBlurb} numberOfLines={3}>{event.description}</Text> : null}
        <TicketTear ground={brand.paper} line="#5A5A62" />
        <View style={s.ticketFoot}>
          <ConfidencePill confidence={event.confidence} testID={`compass-confidence-${event.id}`} onInk />
          {hasCoordinates(event) ? (
            <Pill label="Map" icon={MapPin} tone="onInk"
              onPress={() => {
                reportCompassViewed(event.recommendationToken ?? null, event.id);
                router.push({
                  pathname: '/map',
                  params: {
                    // §35: this session originates from Compass.
                    entry: 'compass',
                    lat: String(event.lat),
                    lng: String(event.lng),
                    focusId: event.id,
                    title: event.title,
                    ...(event.category ? { category: event.category } : {}), ...(event.city ? { city: event.city } : {}),
                  },
                } as any);
              }}
              accessibilityLabel={`View ${event.title} on map`}
              testID={`compass-block-event-map-${event.id}`}
            />
          ) : null}
          {event.recommendationToken ? (
            <Pressable
              ref={whyButton}
              style={({ pressed }) => [s.whyBtn, pressed && s.pressed]}
              onPress={() => setWhyOpen(true)}
              accessibilityRole="button"
              accessibilityLabel={`Why am I seeing ${event.title}?`}
              testID={`compass-block-event-why-${event.id}`}
            >
              <Text style={[s.whyBtnText, s.onInk]}>Why this?</Text>
            </Pressable>
          ) : null}
          <View style={s.ticketMenu}><CardMenu card={fromFeedback(event.feedback)} name={event.title} onInk /></View>
        </View>
      </Pressable>
      {event.recommendationToken ? (
        <CompassWhySheet
          visible={whyOpen}
          recommendationId={event.recommendationToken}
          onClose={() => setWhyOpen(false)}
          returnFocusRef={whyButton}
        />
      ) : null}
    </>
  );
}

// ── Event cards block (mini-map preview + cards) ──────────────────────────────

function EventCardsBlock({ events }: { events: CompassUiEvent[] }) {
  const router = useRouter();
  const coordEvents = events.filter((e) => hasCoordinates(e));
  const points: CompassMiniMapPoint[] = coordEvents.map((e) => ({
    id: e.id, label: e.title, lat: e.lat!, lng: e.lng!,
  }));
  const first = coordEvents[0];
  return (
    <View style={s.stack}>
      {points.length > 0 && first ? (
        <CompassMiniMap
          points={points}
          onPress={() => {
            reportCompassViewed(first.recommendationToken ?? null, first.id);
            router.push({
              pathname: '/map',
              params: {
                // §35: this session originates from Compass.
                entry: 'compass',
                lat: String(first.lat),
                lng: String(first.lng),
                focusId: first.id,
                title: first.title,
                ...(first.category ? { category: first.category } : {}), ...(first.city ? { city: first.city } : {}),
              },
            } as any);
          }}
          testID="compass-block-event-map-preview"
        />
      ) : null}
      {events.map((e) => <EventBlockCard key={e.id} event={e} />)}
    </View>
  );
}

// ── Person ────────────────────────────────────────────────────────────────────

function PersonBlockCard({ person }: { person: CompassUiPerson }) {
  const router = useRouter();
  return (
    <Pressable
      style={({ pressed }) => [s.person, pressed && s.pressed]}
      onPress={() => router.push(`/u/${encodeURIComponent(person.handle)}` as any)}
      accessibilityRole="button"
      accessibilityLabel={`View profile @${person.handle}`} accessibilityValue={spokenValue(person.circleName)} {...webName(`View profile @${person.handle}`, person.circleName)}
      testID={`compass-block-person-${person.handle}`}
    >
      <Avatar name={person.handle} size={avatar.s56} />
      <View style={s.personWords}>
        <Text style={s.personName} numberOfLines={1}>@{person.handle}</Text>
        {person.circleName ? <Text style={s.factText} numberOfLines={2}>{person.circleName}</Text> : null}
      </View>
      <ChevronRight size={20} strokeWidth={2.2} color={brand.secondary} />
    </Pressable>
  );
}

// ── Map ───────────────────────────────────────────────────────────────────────

/** What a comparison knows of one place: the server writes a dash where it knows nothing. */
const told = (value: string | null | undefined) => (value && value !== '\u2014' ? value : null);

function placesToPoints(places: CompassUiPlace[]): CompassMiniMapPoint[] {
  return places
    .filter((p) => hasCoordinates(p))
    .map((p) => ({ id: p.id, label: p.name, lat: p.lat!, lng: p.lng! }));
}

function MapBlock({ places }: { places: CompassUiPlace[] }) {
  const openPlace = usePlaceNavigation();
  const points = placesToPoints(places);
  const firstWithCoords = places.find((p) => hasCoordinates(p));
  return (
    <View style={s.mapBlock}>
      <PartTitle>On the map</PartTitle>
      {points.length > 0 ? (
        <CompassMiniMap
          points={points}
          onPress={firstWithCoords ? () => openPlace(firstWithCoords) : undefined}
          testID="compass-block-map-preview"
        />
      ) : null}
      {places.map((p) => {
        const card = fromFeedback(p.feedback), menu = canHide(card);
        return (
          <View key={p.id} style={s.mapLine}>
            <Pressable
              style={({ pressed }) => [s.mapRow, pressed && s.pressed]}
              onPress={() => openPlace(p)}
              accessibilityRole="button"
              accessibilityLabel={`Show ${p.name} on the map`} accessibilityValue={spokenValue(p.city)} {...webName(`Show ${p.name} on the map`, p.city)}
              testID={`compass-block-map-${p.id}`}
            >
              <MapPin size={22} strokeWidth={2.2} color={brand.ink} />
              <View style={s.mapRowWords}>
                <Text style={s.mapRowText} numberOfLines={2}>{p.name}</Text>
                {p.city ? <Text style={s.factText}>{p.city}</Text> : null}
              </View>
              {menu ? null : <ChevronRight size={20} strokeWidth={2.2} color={brand.secondary} />}
            </Pressable>
            <HideCardMenu card={card} label={`Hide or mute from ${p.name}`} />
          </View>
        );
      })}
    </View>
  );
}

// ── Comparison ────────────────────────────────────────────────────────────────

function ComparisonBlock({ columns, rows }: { columns: string[]; rows: CompassComparisonRow[] }) {
  const router = useRouter();
  const openPlace = usePlaceNavigation();

  const openRow = (row: CompassComparisonRow) => {
    if (row.kind === 'event') {
      reportCompassViewed(row.event?.recommendationToken ?? null, row.id);
      router.push(`/event/${row.id}` as any);
    } else if (row.place) {
      openPlace(row.place);
    } else {
      reportCompassViewed(null, row.id);
      router.push({ pathname: '/search', params: { q: row.label, type: 'places' } } as any);
    }
  };

  // Inline distance context: when at least two compared entities carry real
  // coordinates, show them on a mini-map with the pairwise distance delta.
  // Rows of either kind count — places and events (hydrated venue coords).
  const rowCoords = (r: CompassComparisonRow): { lat: number; lng: number } | null => {
    const src = r.kind === 'event' ? r.event : r.place;
    return hasCoordinates(src) ? { lat: src.lat, lng: src.lng } : null;
  };
  const coordRows = rows.filter((r) => rowCoords(r) != null);
  const points: CompassMiniMapPoint[] = coordRows.map((r) => {
    const c = rowCoords(r)!;
    return { id: r.id, label: r.label, lat: c.lat, lng: c.lng };
  });
  const deltas: string[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[0], b = points[i];
    deltas.push(`${a.label} ↔ ${b.label} · ${formatDistanceKm(haversineKm(a.lat, a.lng, b.lat, b.lng))}`);
  }

  const cardOf = (r: CompassComparisonRow) => fromFeedback((r.kind === 'event' ? r.event : r.place)?.feedback);

  return (
    <View style={s.table}>
      {points.length >= 2 ? (
        <View style={s.compareMapWrap}>
          <CompassMiniMap
            points={points}
            height={170}
            onPress={coordRows[0] ? () => openRow(coordRows[0]) : undefined}
            testID="compass-block-compare-map"
          />
          {deltas.map((d, i) => (
            <Text key={i} style={s.compareDelta} testID={`compass-block-compare-delta-${i}`}>
              {d}
            </Text>
          ))}
        </View>
      ) : null}
      {/* Each one is a block with its name on top and its values under it, each value with its own name. As columns side by
          side, five of them would cut the words on a small phone. */}
      {rows.map((r) => (
        <View key={`${r.kind}_${r.id}`} style={s.compared}>
          <Pressable
            style={({ pressed }) => [s.comparedOpen, pressed && s.pressed]}
            onPress={() => openRow(r)}
            accessibilityRole="button"
            accessibilityLabel={`Open ${r.label}`} accessibilityValue={spokenValue(columns.map((c, ci) => `${c}: ${told(r.values[ci]) ?? 'not known'}`).join(', '))} {...webName(`Open ${r.label}`, columns.map((c, ci) => `${c}: ${told(r.values[ci]) ?? 'not known'}`).join(', '))}
            testID={`compass-block-compare-${r.id}`}
          >
            <Text style={s.comparedName} numberOfLines={3}>{r.label}</Text>
            <View style={s.comparedFacts}>
              {columns.map((c, ci) => (
                <View key={ci} style={s.comparedFact}>
                  <Text style={[s.comparedValue, !told(r.values[ci]) && s.comparedNone]}>{told(r.values[ci]) ?? 'Not known'}</Text>
                  <Text style={s.comparedKey}>{c}</Text>
                </View>
              ))}
            </View>
          </Pressable>
          <HideCardMenu card={cardOf(r)} label={`Hide or mute from ${r.label}`} style={s.comparedMenu} />
        </View>
      ))}
    </View>
  );
}

// ── Itinerary / timeline ──────────────────────────────────────────────────────

function ItineraryBlock({ payload }: { payload: CompassAskPayload }) {
  const days = payload.days ?? [];
  return (
    <View style={s.itinerary} testID="compass-block-itinerary">
      {payload.destination ? (
        <Text style={s.itineraryDest} numberOfLines={3}>{payload.destination}</Text>
      ) : null}
      {days.map((day, di) => (
        <View key={`${day.label}_${di}`} style={s.dayRow}>
          <View style={s.dayRail}>
            <View style={s.dayDot} />
            {di < days.length - 1 ? <View style={s.dayLine} /> : null}
          </View>
          <View style={[s.dayBody, di === days.length - 1 && s.dayLast]}>
            <Text style={s.dayLabel}>{day.label}</Text>
            {(day.highlights ?? []).map((h, hi) => (
              <Text key={hi} style={s.dayHighlight}>{h}</Text>
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  wrap:       { gap: 26, marginTop: 8 },
  stack:      { gap: 14 },
  pressed:    { transform: [{ scale: 0.975 }], opacity: 0.88 },
  onInk:      { color: brand.paper },

  // A place: its picture with its name on it, then what is known of it.
  card:       { backgroundColor: brand.soft, borderRadius: corner.card, overflow: 'hidden' },
  photo:      { minHeight: 214, justifyContent: 'flex-end', backgroundColor: brand.ink },
  noPhoto:    { position: 'absolute', top: 40, left: 26 },
  photoWords: { padding: 20, paddingTop: 74, gap: 2 },
  kind:       { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.15, color: brand.paper, textTransform: 'capitalize' },
  titleRow:   { flexDirection: 'row', alignItems: 'center' },
  photoTitle: { ...voice.section, fontSize: 28, lineHeight: 32, color: brand.paper, flex: 1 },
  menuOnPhoto: { position: 'absolute', top: 14, right: 14, borderRadius: 22, backgroundColor: brand.paper },
  menuOnInk:  { borderRadius: 22 },
  cardBody:   { padding: 20, paddingTop: 16, gap: 12 },
  facts:      { flexDirection: 'row', alignItems: 'center', columnGap: 14, rowGap: 4, flexWrap: 'wrap' },
  fact:       { flexDirection: 'row', alignItems: 'center', gap: 6 },
  factStrong: { ...voice.button, fontSize: 17, color: brand.ink, fontVariant: ['tabular-nums'] },
  factShut:   { ...voice.button, fontSize: 17, color: brand.strong },
  factText:   { fontSize: 16, lineHeight: 21, letterSpacing: -0.2, color: brand.secondary },
  factWhere:  { flexShrink: 1 },
  blurb:      { fontSize: 17, lineHeight: 24, letterSpacing: -0.2, color: brand.ink },
  failed:     { fontSize: 16, lineHeight: 22, fontWeight: '600', color: brand.strong },
  cardActions:{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  // What the card rests on, under what can be done with it.
  basis:      { flexDirection: 'row', alignItems: 'center', columnGap: 16, flexWrap: 'wrap', marginBottom: -8 },
  sure:       { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 7 },
  sureOnInk:  { paddingRight: 4 },
  sureText:   { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.15, color: brand.ink, textDecorationLine: 'underline' },
  sureSheet:  { paddingHorizontal: 22, paddingTop: 14, paddingBottom: 8, gap: 12 },
  sureTitle:  { ...voice.section, color: brand.ink },
  sureBody:   { fontSize: 18, lineHeight: 26, letterSpacing: -0.25, color: brand.ink },
  sureNote:   { fontSize: 16, lineHeight: 23, fontWeight: '700', color: brand.ink },
  sureChecked:{ fontSize: 15, lineHeight: 21, color: brand.secondary, fontVariant: ['tabular-nums'] },
  sureClose:  { marginTop: 8 },
  whyBtn:     { minHeight: 44, justifyContent: 'center' },
  whyBtnText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.15, color: brand.ink, textDecorationLine: 'underline' },

  // An event: an ink ticket, with what can be done on its stub.
  ticket:     { backgroundColor: brand.ink, borderRadius: corner.ticket, overflow: 'hidden' },
  ticketTop:  { flexDirection: 'row', gap: 16, padding: 20, paddingBottom: 12 },
  ticketWords:{ flex: 1, minWidth: 0, gap: 5 },
  when:       { ...voice.button, fontSize: 17, lineHeight: 22, color: brand.accent, fontVariant: ['tabular-nums'] },
  ticketTitle:{ ...voice.card, fontSize: 23, lineHeight: 27, color: brand.paper },
  ticketCity: { fontSize: 16, lineHeight: 21, color: brand.onInk },
  ticketPhoto:{ width: 88, height: 88, borderRadius: 20 },
  ticketBlurb:{ fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.onInk, paddingHorizontal: 20, paddingBottom: 8 },
  ticketFoot: { flexDirection: 'row', alignItems: 'center', columnGap: 14, rowGap: 4, flexWrap: 'wrap', paddingHorizontal: 20, paddingTop: 6, paddingBottom: 14 },
  ticketMenu: { marginLeft: 'auto', marginRight: -10 },

  person:     { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: brand.soft, borderRadius: corner.tile, padding: 14, paddingRight: 18 },
  personWords:{ flex: 1, minWidth: 0 },
  personName: { fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },

  mapBlock:   { gap: 12 },
  mapLine:    { flexDirection: 'row', alignItems: 'center' },
  mapRow:     { flex: 1, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 13, paddingVertical: 6 },
  mapRowWords:{ flex: 1, minWidth: 0 },
  mapRowText: { fontSize: 18, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },

  compareMapWrap: { gap: 8 },
  compareDelta: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, color: brand.ink, fontVariant: ['tabular-nums'] },
  table:        { gap: 12 },
  compared:     { backgroundColor: brand.soft, borderRadius: corner.tile },
  comparedOpen: { padding: 18, gap: 12 },
  comparedName: { ...voice.card, fontSize: 22, lineHeight: 26, color: brand.ink, paddingRight: 36 },
  comparedFacts:{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 22, rowGap: 10 },
  comparedFact: { minWidth: 74, maxWidth: '100%' },
  comparedValue:{ fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.4, color: brand.ink, fontVariant: ['tabular-nums'] },
  /** Said, and not left out: who compares two places has to see that nobody knows it of one of them. */
  comparedNone: { fontWeight: '600', color: brand.secondary },
  comparedKey:  { fontSize: 14, lineHeight: 19, color: brand.secondary },
  comparedMenu: { position: 'absolute', top: 6, right: 6 },

  itinerary:    { backgroundColor: brand.soft, borderRadius: corner.card, padding: 22, paddingBottom: 24 },
  itineraryDest:{ ...voice.section, fontSize: 30, lineHeight: 34, color: brand.ink, marginBottom: 18 },
  dayRow:       { flexDirection: 'row', gap: 16 },
  dayRail:      { alignItems: 'center', width: 14 },
  dayDot:       { width: dot.s12, height: dot.s12, borderRadius: dot.s12 / 2, backgroundColor: brand.orange, marginTop: 7 },
  dayLine:      { flex: 1, width: 2, backgroundColor: '#C9CBD1', marginTop: 4, marginBottom: -2 },
  dayBody:      { flex: 1, minWidth: 0, paddingBottom: 22, gap: 5 },
  dayLast:      { paddingBottom: 0 },
  dayLabel:     { ...voice.card, color: brand.ink },
  dayHighlight: { fontSize: 17, lineHeight: 24, letterSpacing: -0.2, color: brand.ink },
});
