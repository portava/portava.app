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
import { AccessibilityInfo, View, Text, Pressable, Modal, StyleSheet, Image, Linking } from 'react-native';
import { directionsUrl } from '../../lib/maps.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from '../../services/discoveryViewerScope.ts';
import { useRouter, useFocusEffect } from 'expo-router';
import {
  MapPin, CalendarClock, Users, Map as MapIcon, Plus, Star, Sparkles, Navigation,
} from 'lucide-react-native'; import { ChevronRight } from '../icons/directional.tsx';
import {
  reportCompassViewed,
  type CompassUiBlock, type CompassUiPlace, type CompassUiEvent, type CompassUiPerson,
  type CompassComparisonRow, type CompassAskPayload, type CompassUiConfidence,
} from '../../services/compass.ts';
import { getPlaceCategoryFallback } from '../../utils/placeCategoryFallback.ts'; import { placeWord } from '../../features/discovery/placeWords.ts';
import { resolveHeaderImage } from '../../lib/visuals/resolveHeaderImage.ts';
import type { HeaderCandidate } from '../../lib/visuals/resolveHeaderImage.ts';
import { fallbackUriFor } from '../../lib/visuals/fallbackAssets.ts';
import { AiRepresentationLabel } from '../visuals/AiRepresentationLabel.tsx';
import { formatCompassEventChip } from '../../utils/compassFormat.ts';
import { CompassMiniMap } from './CompassMiniMap';
import { CompassWhySheet } from './CompassWhySheet.tsx';
import {
  haversineKm, formatDistanceKm, type CompassMiniMapPoint,
} from './compassMiniMapShared.ts';
import { color, space, radius, type as t, dot} from '../../theme/tokens.ts';
import { HideCardMenu } from './HideCardMenu.tsx';
import { canHide, fromFeedback } from '../../services/hiddenChoices.ts';
import type { HideableCard } from '../../types/hideableCard.ts'; import { formatDateTime, formatDecimal, tr } from '../../i18n/index.ts';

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

/** The title of a card with its menu beside it, so it may take two lines: never on the text, and never part of the title's own button. */
function CardHead({ card, name, underImage, children }: { card: HideableCard; name: string; underImage?: boolean; children: React.ReactNode }) {
  if (!canHide(card)) return <>{children}</>;
  return (
    <View style={[s.head, !underImage && s.headOnTop]}>
      <View style={s.headTitle}>{children}</View>
      <HideCardMenu card={card} label={tr('compass.hideOrMuteFrom', { name })} />
    </View>
  );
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
          ...(place.category ? { category: place.category } : {}),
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
//   verified_live → green "Live", community_reported → "Community",
//   historical → "Historical", ai_inference → "AI".

const CONFIDENCE_STYLE: Record<string, { text: string; fg: string; bg: string }> = {
  verified_live:      { text: tr('telegraph.live'),       fg: '#047857', bg: '#04785716' },
  community_reported: { text: tr('telegraph.community'),  fg: '#1D4ED8', bg: '#1D4ED816' },
  historical:         { text: tr('telegraph.historical'), fg: '#6B7280', bg: '#6B728016' },
  ai_inference:       { text: tr('telegraph.ai'),         fg: '#7C3AED', bg: '#7C3AED16' },
};

/** Plain-language explanation for each source class (tap-to-explain sheet). */
const CONFIDENCE_EXPLANATION: Record<string, string> = {
  verified_live:      tr('telegraph.thisInfoCheckedAgainstLiveSourceSo'),
  community_reported: tr('telegraph.thisInfoComesFromReportsTravelersCommunity'),
  historical:         tr('telegraph.thisInfoBasedPastRecordsThingsLike'),
  ai_inference:       tr('telegraph.thisInfoInferredAiFromGeneralKnowledge'),
};

/** "Checked Jul 21, 10:30 AM" — falls back to null when the date is invalid. */
function formatCheckedAt(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    return tr('telegraph.checked', { dateTime: formatDateTime(d, {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    }) });
  } catch {
    return tr('telegraph.checked2', { d: d.toISOString() });
  }
}

function ConfidencePill({ confidence, testID }: {
  confidence?: CompassUiConfidence | null;
  testID: string;
}) {
  const [open, setOpen] = useState(false);
  useFocusEffect(useCallback(() => () => setOpen(false), []));
  if (!confidence) return null;
  const c = CONFIDENCE_STYLE[confidence.sourceClass];
  if (!c) return null;
  const checked = formatCheckedAt(confidence.checkedAt);
  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={tr('telegraph.dataConfidenceTapLearnWhatMeans', { label: confidence.label })}
        testID={testID}
      >
        <Text style={[s.confidencePill, { color: c.fg, backgroundColor: c.bg }]}>
          {c.text}
        </Text>
      </Pressable>
      <Modal
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        <View style={s.confidenceBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setOpen(false)}
            accessible={false}
            testID={`${testID}-sheet-backdrop`}
          />
          {/* Contain body taps here. The surrounding card has its own navigation action. */}
          <Pressable accessible={false} onPress={event => event?.stopPropagation()}
            style={s.confidenceSheet} testID={`${testID}-sheet`}
            accessibilityViewIsModal onAccessibilityEscape={() => setOpen(false)}>
            <View style={s.confidenceSheetHead}>
              <Text style={[s.confidencePill, { color: c.fg, backgroundColor: c.bg }]}>
                {c.text}
              </Text>
              <Text style={s.confidenceSheetTitle} numberOfLines={2}>
                {confidence.label}
              </Text>
            </View>
            <Text style={s.confidenceSheetBody}>
              {CONFIDENCE_EXPLANATION[confidence.sourceClass]}
            </Text>
            {confidence.dataNote ? (
              <Text style={s.confidenceSheetNote} testID={`${testID}-sheet-note`}>
                {confidence.dataNote}
              </Text>
            ) : null}
            {checked ? (
              <Text style={s.confidenceSheetChecked} testID={`${testID}-sheet-checked`}>
                {checked}
              </Text>
            ) : null}
            <Pressable
              style={({ pressed }) => [s.confidenceSheetBtn, pressed && s.pressed]}
              onPress={() => setOpen(false)}
              accessibilityRole="button"
              accessibilityLabel={tr('telegraph.closeDataConfidenceExplanation')}
              testID={`${testID}-sheet-close`}
            >
              <Text style={s.confidenceSheetBtnText}>{tr('common.gotIt')}</Text>
            </Pressable>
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
      if (await Linking.openURL(mapLink) === false) throw new Error('Directions unavailable'); // i18n-ignore: caught below, which says it in its own words
    } catch {
      if (activeLink.current === attempt && isCurrentDiscoveryScope(attempt)) {
        setDirectionsFailed(true);
        AccessibilityInfo.announceForAccessibility?.(tr('telegraph.couldNotOpenDirectionsTryAgain'));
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
  // Track hero image load errors so we can fall back to the accent strip
  const [imageError, setImageError] = useState(false);
  const placeFallback = getPlaceCategoryFallback(place.category ?? '');

  // Build candidates with real source metadata so isRepresentation is correct.
  const _compassCandidates: HeaderCandidate[] = [];
  if (place.headerImageUrl) {
    _compassCandidates.push({
      url: place.headerImageUrl,
      source: ((place.headerImageSource as HeaderCandidate['source']) ?? 'provider'),
    });
  }
  const resolvedCompass = resolveHeaderImage(_compassCandidates, {
    entityType: 'place',
    category: place.category ?? undefined,
    fallbackUrlFor: fallbackUriFor,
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
        {/* Accent strip (hidden when a hero image is shown, to avoid visual noise) */}
        {!hasImage ? (
          <View
            style={[s.strip, { backgroundColor: placeFallback.color }]}
            testID={`compass-block-place-strip-${place.id}`}
          />
        ) : null}
        <View style={s.cardBody}>
          {/* Hero image — rendered when the resolver returns a URL */}
          {hasImage ? (
            <Image
              source={{ uri: resolvedUrl! }}
              style={s.placeHeroImage}
              resizeMode="cover"
              accessibilityLabel={place.name}
              testID={`compass-block-place-image-${place.id}`}
              onError={() => setImageError(true)}
            />
          ) : null}
          {/* AI-generated representation disclosure — shown below hero when source=ai_generated */}
          {resolvedCompass?.isRepresentation && !imageError && hasImage && (
            <AiRepresentationLabel
              style={s.aiLabel}
              testID={`compass-block-place-ai-label-${place.id}`}
            />
          )}
          <CardHead card={fromFeedback(place.feedback)} name={place.name} underImage={hasImage}>
            <View
              style={s.titleRow}
              accessible
              accessibilityRole="button"
              accessibilityLabel={tr('telegraph.view2', { name: place.name })}
              accessibilityActions={[{ name: 'activate' }]}
              onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'activate') openPlace(place); }}
              testID={`compass-block-place-open-${place.id}`}
            >
              <Text style={s.cardTitle} numberOfLines={canHide(fromFeedback(place.feedback)) ? 2 : 1}>{place.name}</Text>
              <ChevronRight size={14} color={color.faint} />
            </View>
          </CardHead>
          <View style={s.metaRow}>
            {place.category ? <Text style={s.metaChip}>{codeWords(placeWord(place, place.category))}</Text> : null}
            <ConfidencePill confidence={place.confidence} testID={`compass-confidence-${place.id}`} />
            {place.openNow != null ? (
              <Text style={[s.confidencePill, place.openNow
                ? { color: '#047857', backgroundColor: '#04785716' }
                : { color: '#B91C1C', backgroundColor: '#B91C1C16' }]}
                testID={`compass-open-now-${place.id}`}
              >
                {place.openNow ? tr('telegraph.openNow') : tr('telegraph.closedNow')}
              </Text>
            ) : null}
            {place.rating != null ? (
              <View style={s.inlineMeta}>
                <Star size={10} color="#F59E0B" fill="#F59E0B" />
                <Text style={s.metaText}>{formatDecimal(place.rating.toFixed(1))}</Text>
              </View>
            ) : null}
            {(place.neighborhood || place.city) ? (
              <View style={s.inlineMeta}>
                <MapPin size={10} color={color.mute} />
                <Text style={s.metaText} numberOfLines={1}>{place.neighborhood ?? place.city}</Text>
              </View>
            ) : null}
          </View>
          {place.blurb ? <Text style={s.blurb} numberOfLines={2}>{place.blurb}</Text> : null}
          <View style={s.cardActions}>
            {onAddToPlan ? (
              <Pressable
                style={({ pressed }) => [s.planBtn, pressed && s.pressed]}
                onPress={() => onAddToPlan(place)}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={tr('telegraph.addToPlan', { name: place.name })}
                testID={`compass-block-place-plan-${place.id}`}
              >
                <Plus size={12} color={color.signal} />
                <Text style={s.planBtnText}>{tr('telegraph.plan')}</Text>
              </Pressable>
            ) : null}
            {/* Honest coordinates only — no name-only fallback. Mirrors PlaceCard/PlaceDetailSheet. */}
            {mapLink ? (
              <Pressable
                style={({ pressed }) => [s.planBtn, pressed && s.pressed]}
                onPress={openDirections}
                accessibilityState={{ busy: opening, disabled: opening }}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={tr('telegraph.directionsTo3', { name: place.name })}
                testID={`compass-block-place-directions-${place.id}`}
              >
                <Navigation size={12} color={color.deep} />
                <Text style={[s.planBtnText, { color: color.deep }]}>{tr('telegraph.directions')}</Text>
              </Pressable>
            ) : null}
            {place.recommendationToken ? (
              <Pressable
                ref={whyButton}
                style={({ pressed }) => [s.whyBtn, pressed && s.pressed]}
                onPress={() => setWhyOpen(true)}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={tr('telegraph.whyAmISeeing', { name: place.name })}
                testID={`compass-block-place-why-${place.id}`}
              >
                <Sparkles size={12} color={color.mute} />
                <Text style={s.whyBtnText}>{tr('telegraph.whyThis')}</Text>
              </Pressable>
            ) : null}
          </View>
          {directionsFailed ? <Text style={s.blurb}>{tr('telegraph.couldNotOpenDirectionsTryAgain')}</Text> : null}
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
        style={({ pressed }) => [s.card, pressed && s.pressed]}
        onPress={openEvent}
        accessible={false}
        testID={`compass-block-event-${event.id}`}
      >
        <View style={[s.strip, { backgroundColor: '#B45309' }]} />
        <View style={s.cardBody}>
          <CardHead card={fromFeedback(event.feedback)} name={event.title}>
            <View
              style={s.titleRow}
              accessible
              accessibilityRole="button"
              accessibilityLabel={tr('telegraph.viewEvent', { title: event.title })}
              accessibilityActions={[{ name: 'activate' }]}
              onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'activate') openEvent(); }}
              testID={`compass-block-event-open-${event.id}`}
            >
              <Text style={s.cardTitle} numberOfLines={canHide(fromFeedback(event.feedback)) ? 2 : 1}>{event.title}</Text>
              <ChevronRight size={14} color={color.faint} />
            </View>
          </CardHead>
          <View style={s.metaRow}>
            <ConfidencePill confidence={event.confidence} testID={`compass-confidence-${event.id}`} />
            <View style={s.inlineMeta}>
              <CalendarClock size={10} color={color.mute} />
              <Text style={s.metaText}>{formatCompassEventChip(event.startsAt, null, event.timezone)}</Text>
            </View>
            {event.city ? (
              <View style={s.inlineMeta}>
                <MapPin size={10} color={color.mute} />
                <Text style={s.metaText} numberOfLines={1}>{event.city}</Text>
              </View>
            ) : null}
          </View>
          {event.description ? <Text style={s.blurb} numberOfLines={2}>{event.description}</Text> : null}
          <View style={s.cardActions}>
            {hasCoordinates(event) ? (
              <Pressable
                style={({ pressed }) => [s.planBtn, pressed && s.pressed]}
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
                      ...(event.category ? { category: event.category } : {}),
                    },
                  } as any);
                }}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={tr('telegraph.viewOnMap', { title: event.title })}
                testID={`compass-block-event-map-${event.id}`}
              >
                <MapPin size={12} color={color.signal} />
                <Text style={s.planBtnText}>{tr('telegraph.map')}</Text>
              </Pressable>
            ) : null}
            {event.recommendationToken ? (
              <Pressable
                ref={whyButton}
                style={({ pressed }) => [s.whyBtn, pressed && s.pressed]}
                onPress={() => setWhyOpen(true)}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={tr('telegraph.whyAmISeeing2', { title: event.title })}
                testID={`compass-block-event-why-${event.id}`}
              >
                <Sparkles size={12} color={color.mute} />
                <Text style={s.whyBtnText}>{tr('telegraph.whyThis')}</Text>
              </Pressable>
            ) : null}
          </View>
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
                ...(first.category ? { category: first.category } : {}),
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
      style={({ pressed }) => [s.card, pressed && s.pressed]}
      onPress={() => router.push(`/u/${encodeURIComponent(person.handle)}` as any)}
      accessibilityRole="button"
      accessibilityLabel={tr('telegraph.viewProfile', { handle: `@${person.handle}` })}
      testID={`compass-block-person-${person.handle}`}
    >
      <View style={[s.strip, { backgroundColor: color.deep }]} />
      <View style={s.cardBody}>
        <View style={s.titleRow}>
          <Text style={s.cardTitle} numberOfLines={1}>@{person.handle}</Text>
          <ChevronRight size={14} color={color.faint} />
        </View>
        {person.circleName ? (
          <View style={s.inlineMeta}>
            <Users size={10} color={color.mute} />
            <Text style={s.metaText} numberOfLines={1}>{person.circleName}</Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

// ── Map ───────────────────────────────────────────────────────────────────────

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
      <View style={s.mapHead}>
        <MapIcon size={12} color={color.signal} />
        <Text style={s.mapHeadText}>{tr('telegraph.onTheMap')}</Text>
      </View>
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
              accessibilityLabel={tr('telegraph.showOnTheMap', { name: p.name })}
              testID={`compass-block-map-${p.id}`}
            >
              <MapPin size={12} color={color.signal} />
              {/* With the menu the row is narrower: the city goes under the name. */}
              <View style={menu ? s.mapRowUnder : s.mapRowBeside}>
                <Text style={[s.mapRowText, !menu && s.mapRowFill]} numberOfLines={menu ? 2 : 1}>{p.name}</Text>
                {p.city ? <Text style={s.metaText}>{p.city}</Text> : null}
              </View>
              {menu ? null : <ChevronRight size={13} color={color.faint} />}
            </Pressable>
            <HideCardMenu card={card} label={tr('compass.hideOrMuteFrom', { name: p.name })} />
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

  // With a menu the name stands on its own line above the values: beside them, five narrow columns would cut the text on a small phone.
  const cardOf = (r: CompassComparisonRow) => fromFeedback((r.kind === 'event' ? r.event : r.place)?.feedback);
  const stacked = rows.some((r) => canHide(cardOf(r)));

  return (
    <View style={s.table}>
      {points.length >= 2 ? (
        <View style={s.compareMapWrap}>
          <CompassMiniMap
            points={points}
            height={140}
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
      <View style={[s.tableRow, s.tableHead]}>
        {stacked ? null : <Text style={[s.tableHeadCell, s.tableLabelCell]} numberOfLines={1}> </Text>}
        {columns.map((c) => (
          <Text key={c} style={[s.tableHeadCell, s.tableCell]} numberOfLines={1}>{c}</Text>
        ))}
      </View>
      {rows.map((r) => {
        const label = <Text style={[!stacked && s.tableLabelCell, s.tableLabelText]} numberOfLines={2}>{r.label}</Text>;
        const cells = columns.map((_, ci) => (
          <Text key={ci} style={[s.tableCell, s.tableCellText]} numberOfLines={2}>
            {r.values[ci] ?? '—'}
          </Text>
        ));
        return (
          <View key={`${r.kind}_${r.id}`}>
            <Pressable
              style={({ pressed }) => [s.tableRow, stacked && s.stackedRow, pressed && s.pressed]}
              onPress={() => openRow(r)}
              accessibilityRole="button"
              accessibilityLabel={tr('telegraph.open', { label: r.label })}
              testID={`compass-block-compare-${r.id}`}
            >
              {stacked ? <><View style={s.stackedHead}>{label}</View><View style={s.stackedCells}>{cells}</View></> : <>{label}{cells}</>}
            </Pressable>
            <HideCardMenu card={cardOf(r)} label={tr('compass.hideOrMuteFrom', { name: r.label })} style={s.stackedMenu} />
          </View>
        );
      })}
    </View>
  );
}

// ── Itinerary / timeline ──────────────────────────────────────────────────────

function ItineraryBlock({ payload }: { payload: CompassAskPayload }) {
  return (
    <View style={s.itinerary} testID="compass-block-itinerary">
      {payload.destination ? (
        <Text style={s.itineraryDest} numberOfLines={1}>{payload.destination}</Text>
      ) : null}
      {(payload.days ?? []).map((day, di) => (
        <View key={`${day.label}_${di}`} style={s.dayRow}>
          <View style={s.dayRail}>
            <View style={s.dayDot} />
            {di < (payload.days ?? []).length - 1 ? <View style={s.dayLine} /> : null}
          </View>
          <View style={s.dayBody}>
            <Text style={s.dayLabel}>{day.label}</Text>
            {(day.highlights ?? []).map((h, hi) => (
              <Text key={hi} style={s.dayHighlight}>• {h}</Text>
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  wrap:       { gap: space.sm, marginTop: space.sm },
  stack:      { gap: space.sm },
  pressed:    { opacity: 0.7 },

  card:       { flexDirection: 'row', backgroundColor: color.paper, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, overflow: 'hidden' },
  strip:      { width: 3 },
  cardBody:   { flex: 1, padding: space.md, gap: 4 },
  placeHeroImage: { width: '100%' as const, height: 100, borderRadius: radius.sm, marginBottom: 2 },
  aiLabel: { marginBottom: 2 },
  titleRow:   { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  // 44 pt high beside the title, with the menu up to the edge of the card.
  head:       { flexDirection: 'row', alignItems: 'center', marginEnd: -space.md },
  headOnTop:  { marginTop: -space.md },
  headTitle:  { flex: 1, paddingVertical: space.xs },
  cardTitle:  { ...t.bodyStrong, color: color.ink, flex: 1, fontSize: 13 },
  metaRow:    { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  metaChip:   { ...t.stamp, fontSize: 10, color: color.signal, backgroundColor: color.signal + '16', paddingHorizontal: space.sm, paddingVertical: 2, borderRadius: radius.pill, textTransform: 'capitalize' },
  confidencePill: { ...t.stamp, fontSize: 9, fontWeight: '700', paddingHorizontal: space.sm, paddingVertical: 2, borderRadius: radius.pill, overflow: 'hidden' },
  confidenceBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  confidenceSheet: { backgroundColor: color.paper, borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: 36, gap: space.sm },
  confidenceSheetHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  confidenceSheetTitle: { ...t.bodyStrong, color: color.ink, fontSize: 15, flex: 1 },
  confidenceSheetBody: { ...t.body, color: color.ink, fontSize: 13, lineHeight: 19 },
  confidenceSheetNote: { ...t.small, fontSize: 12, color: '#B45309', lineHeight: 17 },
  confidenceSheetChecked: { ...t.small, fontSize: 11, color: color.mute },
  confidenceSheetBtn: { backgroundColor: color.signal, borderRadius: radius.md, paddingVertical: 12, alignItems: 'center', marginTop: space.sm },
  confidenceSheetBtnText: { ...t.bodyStrong, color: '#fff', fontSize: 14 },
  inlineMeta: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  metaText:   { ...t.stamp, fontSize: 10, color: color.mute },
  blurb:      { ...t.small, fontSize: 11, color: color.mute, lineHeight: 15 },
  cardActions:{ flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap', marginTop: 2 },
  planBtn:    { flexDirection: 'row', alignItems: 'center', gap: 3, alignSelf: 'flex-start', backgroundColor: color.haze, paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.sm },
  planBtnText:{ ...t.stamp, fontSize: 10, fontWeight: '700', color: color.signal },
  whyBtn:     { flexDirection: 'row', alignItems: 'center', gap: 3, alignSelf: 'flex-start', backgroundColor: color.haze, paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.sm },
  whyBtnText: { ...t.stamp, fontSize: 10, fontWeight: '600', color: color.mute },

  mapBlock:   { backgroundColor: color.paper, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.sm, gap: 2 },
  mapHead:    { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: space.xs, paddingBottom: 4 },
  mapHeadText:{ ...t.stamp, fontFamily: 'Courier', fontSize: 9, color: color.signal, letterSpacing: 1 },
  mapLine:    { flexDirection: 'row', alignItems: 'center', borderTopWidth: 1, borderTopColor: color.haze },
  mapRow:     { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm, paddingHorizontal: space.xs },
  mapRowUnder:{ flex: 1 },
  mapRowBeside:{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm },
  mapRowFill: { flex: 1 },
  mapRowText: { ...t.small, fontWeight: '600', color: color.ink },

  compareMapWrap: { padding: space.sm, gap: 4 },
  compareDelta: { ...t.stamp, fontSize: 10, color: color.mute, paddingHorizontal: space.xs },

  table:        { backgroundColor: color.paper, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, overflow: 'hidden' },
  tableRow:     { flexDirection: 'row', alignItems: 'center', paddingVertical: space.sm, paddingHorizontal: space.sm, borderTopWidth: 1, borderTopColor: color.haze },
  stackedRow:   { flexDirection: 'column', alignItems: 'stretch', paddingTop: 0 },
  stackedHead:  { minHeight: 44, justifyContent: 'center', paddingEnd: 44 - space.sm },
  stackedCells: { flexDirection: 'row' },
  stackedMenu:  { position: 'absolute', top: 0, end: 0 },
  tableHead:    { borderTopWidth: 0, backgroundColor: color.haze + '55' },
  tableHeadCell:{ ...t.stamp, fontSize: 9, fontWeight: '700', color: color.mute, textTransform: 'uppercase', letterSpacing: 0.4 },
  tableLabelCell:{ flex: 1.2, paddingEnd: space.md },
  tableCell:    { flex: 1, paddingEnd: space.xs },
  tableLabelText:{ ...t.small, fontSize: 11, fontWeight: '700', color: color.ink },
  tableCellText:{ ...t.small, fontSize: 11, color: color.mute },

  itinerary:    { backgroundColor: color.paper, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, gap: 2 },
  itineraryDest:{ ...t.stamp, fontFamily: 'Courier', fontSize: 10, color: color.signal, letterSpacing: 1, textTransform: 'uppercase', marginBottom: 4 },
  dayRow:       { flexDirection: 'row', gap: space.sm },
  dayRail:      { alignItems: 'center', width: 12 },
  dayDot:       { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: color.signal, marginTop: 4 },
  dayLine:      { flex: 1, width: 2, backgroundColor: color.haze, marginTop: 2 },
  dayBody:      { flex: 1, paddingBottom: space.sm },
  dayLabel:     { ...t.small, fontWeight: '700', color: color.ink },
  dayHighlight: { ...t.small, fontSize: 11, color: color.mute, lineHeight: 16 },
});
