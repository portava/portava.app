import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, Linking, PixelRatio, useWindowDimensions } from 'react-native';
import {
  BedDouble, Bookmark, CalendarDays, Check, Footprints, HeartPulse, Landmark, ListPlus, MapPin, Martini, Navigation, Palette, Plus, Route, ShoppingBag, Star,
  ThumbsDown, ThumbsUp, TramFront, Trees, Utensils, Waves, Wrench, type LucideIcon,
} from 'lucide-react-native';
import { StampIcon } from '../stamps/StampIcon.tsx';
import type { DiscoveryPlace, PlaceLiveStatus } from '../../services/discovery.ts';
import { getPlaceLiveStatusCached } from '../../services/discovery.ts';
import { placeLiveAnchorOf } from '../../features/discovery/placeLiveAnchor.ts'; import { listedHoursText } from '../../features/discovery/listedHours.ts';
import { useFsqPhoto } from '../../hooks/useFsqPhoto.ts';
import { isFoursquarePhotoUrl } from '../../services/fsqPhotoLookup.ts';
import { resolveHeaderImage } from '../../lib/visuals/resolveHeaderImage.ts';
import type { HeaderCandidate } from '../../lib/visuals/resolveHeaderImage.ts';
import { AiRepresentationLabel } from '../visuals/AiRepresentationLabel.tsx';
import { ImageSourceBadge } from '../visuals/ImageSourceBadge.tsx';
import { usePlaceImage } from '../../hooks/usePlaceImage.ts';
import { checkSaved, saveItem, unsaveItem } from '../../services/collections.ts';
import { onDiscoveryScopeChange } from '../../services/discoveryViewerScope.ts';
import { getSavedListIds } from '../../services/discoveryBookmarks.ts'; import { bookmarkPlaceId, tripPlaceIds } from '../../lib/tripPlaceId.ts'; import { useMapPlaceBookmark } from '../../hooks/useMapPlaceBookmark.ts';
import { usePlanPicker } from '../PlanPickerController.tsx';
import { useRankOutcome, type RankSurface } from '../../hooks/useRankOutcome.ts';
import type { RouteStopDraft } from '../RouteBuilderSheet.tsx';
import { brand, corner, voice } from '../../theme/brand.ts';
import { color, avatar, dot } from '../../theme/tokens.ts';
import { TicketShape } from '../ui/Ticket.tsx';
import { TripWishlistPicker } from './TripWishlistPicker.tsx';
import { DisplayMediaImage, MediaFallback } from '../ui/DisplayMediaImage.tsx';
import { getPlaceCategoryFallback } from '../../utils/placeCategoryFallback.ts';
import { DiscoveryCandidateChips } from './DiscoveryCandidateChips.tsx'; import { HideCardMenu } from '../compass/HideCardMenu.tsx'; import type { HideableCard } from '../../services/hiddenChoices.ts';

/** Raw OpenStreetMap node/way/relation IDs (e.g. "osm:node/123") are internal
 * data and must never be shown to users — filter them out of the tags list.
 * Mirrors PlaceDetailSheet.tsx's isInternalTag. */
function isInternalTag(tag: string): boolean {
  return /^osm[:/]/i.test(tag);
}

const HEADER_HEIGHT = 244, BARE_HEIGHT = 172;

/** One icon for each label of getPlaceCategoryFallback. */
const KIND_ICONS: Record<string, LucideIcon> = {
  'Food & Dining': Utensils, Nightlife: Martini, Activities: Footprints, Events: CalendarDays, Beach: Waves, Transport: TramFront, 'Arts & Culture': Palette,
  Outdoors: Trees, Park: Trees, Shopping: ShoppingBag, Services: Wrench, Health: HeartPulse, Lodging: BedDouble, Museum: Landmark, Landmark,
};
export const kindIcon = (label: string): LucideIcon => KIND_ICONS[label] ?? MapPin;

/** A place without a photograph: its kind on a ticket. Two grounds, so that a list of them is not one block. */
export function KindTicket({ label, onInk }: { label: string; onInk: boolean }) {
  const Icon = kindIcon(label);
  return (
    <View style={styles.kind}>
      <TicketShape width={92} height={62} fill={onInk ? brand.orange : brand.ink} tilted />
      <View style={styles.kindIcon}><Icon size={29} strokeWidth={2.1} color={onInk ? brand.ink : brand.paper} /></View>
    </View>
  );
}

interface PlaceCardProps {
  place: DiscoveryPlace;
  onPress: () => void;
  onAddToPlan: () => void;
  onAddToRoute?: (draft: RouteStopDraft) => void;
  /** Show the distance badge. Defaults to true; pass false to hide it (e.g. non-nearest sorts). */
  showDistance?: boolean;
  /**
   * @deprecated Explore's city context. It no longer disambiguates the live
   * open-now lookup: the place's own coordinates do (lead ruling D-67), and a
   * card without them fetches no live pill. Accepted so callers need not change.
   */
  city?: string | null;
  /**
   * The rank_events surface this card's impression was written under, supplied
   * by the tab that served it ('discovery' for GET /discovery + the community
   * list). Absent ⇒ the card reports nothing: an outcome without a served
   * impression has nothing to close the predicted→realized loop against.
   */
  rankSurface?: RankSurface | null;
  /**
   * "Not interested" — called with this place's id AFTER the server has
   * ACCEPTED the dismissal, so the owner can drop it from the list it is
   * rendering.
   *
   * ABSENT ⇒ NO CONTROL IS RENDERED, and that is the point of making it a prop
   * rather than something this card decides for itself. The suppression is
   * viewer-scoped and lives on the `discovery` surface's `rank_events` rows, so
   * it only means anything where those rows exist. A card rendered somewhere
   * that served no impression would offer a button that cannot work, and the
   * owner of the screen is the only thing that knows which case it is in — the
   * same rule `rankSurface` already follows.
   */
  onDismissed?: (placeId: string) => void; /** Id to bookmark, when it is not the place's own. Null: this is no place, so there is nothing to bookmark or to put into a trip. */ saveId?: string | null; /** The answer this card came from, and whether its detail sheet is open: see useReadSavedAgain. */ answer?: unknown; sheetOpen?: boolean; /** What can be hidden from here; absent where the card is no suggestion. */ hideable?: HideableCard;
  /** Stands in the row of buttons, before the icons. */ share?: React.ReactNode; /** The menu of the list, after the icons. */ menu?: React.ReactNode;
}

export function PlaceCard({ place, onPress, onAddToPlan, onAddToRoute, showDistance = true, rankSurface, onDismissed, saveId = bookmarkPlaceId(place.id), answer, sheetOpen = false, hideable, share, menu }: PlaceCardProps) {
  const listed = useMapPlaceBookmark(saveId), itemId = listed ? null : saveId; /* collections refuse an id of the map data */ const [itemSaved, setSaved] = useState(false); const saved = listed?.saved ?? itemSaved;
  const [pickerVisible, setPickerVisible] = useState(false);
  const [savedCount, setSavedCount]     = useState(0);
  // The header spans the card, so it never needs more pixels than the window
  // is wide. Without a width, a private header is signed as its full original.
  const headerPixelWidth = PixelRatio.getPixelSizeForLayoutSize(useWindowDimensions().width);

  // Outcome reporting for the ranking loop (impression → tap → save). Ids only;
  // the server matches the most recent impression for (user, item, surface).
  //   tap  — the card opens its detail, or Directions launches (engagement with
  //          THIS item; under-claims rather than over-claims the funnel rung).
  //   save — a bookmark / stamp that the API confirmed, or a trip-wishlist add.
  //   Plan / Route open pickers in the parent and are intent, not outcomes —
  //   deliberately not emitted (see useEventRsvp.ts for the same rule).
  const { reportTap, reportSave, reportDismiss } = useRankOutcome({ surface: rankSurface ?? null });

  /**
   * Set when a dismissal was attempted and the server did NOT accept it.
   *
   * The card deliberately does NOT disappear in that case. An optimistic hide
   * would be a claim — "this is gone" — that the next refresh contradicts, on
   * the one control whose entire meaning is that it sticks. Saying so costs one
   * line of text and keeps the control honest about what it did.
   */
  const [dismissFailed, setDismissFailed] = useState(false);
  const [dismissing, setDismissing]       = useState(false);

  const { isAdded } = usePlanPicker();
  const alreadyAdded = isAdded(place.id);
  const savedCountTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [liveStatus, setLiveStatus] = useState<PlaceLiveStatus | null>(null);
  // When the server marks the image as AI-generated we still want to try FSQ —
  // a real provider photo (higher priority) will override the AI candidate.
  // For all other sources the existing URL is already the best photo available.
  const isAiHeader = place.headerImageSource === 'ai_generated';
  const fsqPassthrough = isAiHeader ? undefined : (place.headerImageUrl ?? undefined);
  const photoUrl = useFsqPhoto(place.name, place.lat, place.lng, fsqPassthrough, place.id);

  // Build candidates with correct source metadata so the resolver can set
  // isRepresentation correctly for the AI disclosure label.
  const _resolverCandidates: HeaderCandidate[] = [];
  if (place.headerImageUrl) {
    _resolverCandidates.push({
      url: place.headerImageUrl,
      source: (place.headerImageSource as HeaderCandidate['source']) ?? 'provider',
      attribution: typeof place.attribution === 'string' ? place.attribution : undefined,
    });
  }
  // FSQ is a separate provider candidate — the resolver picks the highest-ranked.
  if (photoUrl && photoUrl !== place.headerImageUrl) {
    _resolverCandidates.push({ url: photoUrl, source: 'provider' });
  }
  // osmImageUrl is the lowest-priority candidate — only used when no
  // headerImageUrl or FSQ photo is available. The OSM image tag can be a
  // Wikimedia Commons page URL (not a direct image), so it is tried last.
  if (place.osmImageUrl && place.osmImageUrl !== place.headerImageUrl && place.osmImageUrl !== photoUrl) {
    _resolverCandidates.push({ url: place.osmImageUrl, source: 'provider' });
  }
  const resolved = resolveHeaderImage(_resolverCandidates, {
    entityType: 'place',
    category: place.category,
    // No generic photograph masquerading as this particular place.
    // DisplayMediaImage renders the neutral category panel when no image matches.
  });

  // Live open-now pill — viewport-gated: FlatList only mounts near-viewport
  // rows, and the 600 ms delay skips cards flung past while scrolling. The
  // service layer dedupes, caches (10 min) and limits concurrency, so there is
  // no request storm. Honest degradation: any failure leaves the pill hidden.
  // The place's own coordinates are the identity anchor (lead ruling D-67):
  // without them nothing can be verified as this place, so nothing is fetched.
  useEffect(() => {
    setLiveStatus(null);
    const anchor = placeLiveAnchorOf({ lat: place.lat, lng: place.lng });
    if (!anchor) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      getPlaceLiveStatusCached(place.name, anchor)
        .then((ls) => { if (!cancelled) setLiveStatus(ls); })
        .catch(() => {});
    }, 600);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [place.id, place.name, place.lat, place.lng]);

  const liveOpenNow: boolean | null =
    liveStatus?.available && typeof liveStatus.openNow === 'boolean'
      ? liveStatus.openNow
      : null;

  const revision = useRef(0);
  const saving = useRef(false);
  const [itemPending, setSavePending] = useState(false); const savePending = listed?.busy ?? itemPending;
  const [itemError, setSaveError] = useState(false); const saveError = listed?.failed ?? itemError;
  const itemGeneration = useRef(0);

  const readSaved = useCallback(async (ticket: number, again = false) => { if (itemId === null) return;
    try {
      const answer = await checkSaved('place', itemId);
      if (ticket === revision.current && answer.ok !== false) { setSaved(answer.saved); if (again) setSaveError(false); }
    } catch { /* An unreadable result cannot replace the last confirmed state. */ }
  }, [itemId]);

  const refreshSavedCount = useCallback(() => {
    const ticket = itemGeneration.current;
    Promise.all(tripPlaceIds(place.id).map(id => getSavedListIds(id))).then(found => {
      if (ticket === itemGeneration.current) setSavedCount(new Set(found.flatMap(lists => [...lists]).filter(list => list !== 'global')).size); // the general list is no trip
    }).catch(() => {});
  }, [place.id]);

  useEffect(() => {
    const refresh = () => {
      itemGeneration.current++;
      saving.current = false;
      setSavePending(false); setSaveError(false); setSaved(false); setSavedCount(0);
      void readSaved(++revision.current);
      if (savedCountTimer.current) clearTimeout(savedCountTimer.current);
      savedCountTimer.current = setTimeout(refreshSavedCount, 800);
    };
    refresh();
    const unsubscribe = onDiscoveryScopeChange(refresh);
    return () => {
      unsubscribe(); revision.current++; itemGeneration.current++;
      if (savedCountTimer.current) clearTimeout(savedCountTimer.current);
    };
  }, [readSaved, refreshSavedCount]); useReadSavedAgain(answer, sheetOpen, () => { if (!saving.current) void readSaved(++revision.current, true); });

  const toggleSaved = async () => {
    if (listed) { if (await listed.toggle(place)) reportSave(place.id, place.recommendationId); return; } if (saving.current || itemId === null) return;
    saving.current = true;
    const ticket = ++revision.current;
    const next = !saved;
    setSavePending(true); setSaveError(false); setSaved(next);
    try {
      const ok = await (next ? saveItem('place', itemId) : unsaveItem('place', itemId));
      if (revision.current !== ticket) return;
      if (!ok) throw new Error('unacknowledged bookmark');
      if (next) reportSave(place.id, place.recommendationId);
    } catch {
      if (revision.current !== ticket) return;
      setSaved(!next); setSaveError(true);
      await readSaved(ticket);
    } finally {
      if (revision.current === ticket) { saving.current = false; setSavePending(false); }
    }
  };

  // Honest coordinates only — no name-only fallback. A name-only Google Maps
  // query silently anchored on the viewer's own location and frequently
  // couldn't resolve idea-style titles (e.g. "Beach bonfire & music") as an
  // address, producing bogus cross-city directions. See PlaceDetailSheet for
  // the matching fix.
  const openDirections = () => {
    if (place.lat == null || place.lng == null) return;
    reportTap(place.id, place.recommendationId);
    // Pin the exact coordinate as the destination — never a name/query search.
    // A name search (e.g. "maps/search/?query=Cebu+Zoo") can return a list of
    // similarly-named results instead of navigating to this specific place.
    const url = `https://www.google.com/maps/dir/?api=1&destination=${place.lat},${place.lng}`;
    Linking.openURL(url).catch(() => {});
  };

  const openPlace = () => { reportTap(place.id, place.recommendationId); onPress(); };
  const fallbackDesc = getPlaceCategoryFallback(place.category, place.type);
  const headerHeight = resolved?.url ? HEADER_HEIGHT : BARE_HEIGHT, onInk = (place.id.charCodeAt(place.id.length - 1) || 0) % 2 === 0;

  const placeImage = usePlaceImage({
    url: resolved?.url ?? null,
    imageSourceType: place.imageSourceType,
    accuracyStatus: place.accuracyStatus,
    disclaimerRequired: place.disclaimerRequired,
    disclaimerText: place.disclaimerText,
    isRepresentation: resolved?.isRepresentation,
    altText: place.name,
  });

  return (
    <View style={styles.card}>
      {/* Header image — category fallback when no real image available */}
      <View style={[styles.imageHeader, { height: headerHeight }]} testID={`place-card-image-${place.id}`}>
        <DisplayMediaImage
          uri={resolved?.url ?? null}
          width={0}
          height={headerHeight}
          thumbnailWidth={headerPixelWidth}
          style={[styles.headerImage, { height: headerHeight }]}
          resizeMode="cover"
          alt={placeImage.accessibilityLabel ?? place.name}
          fallback={
            <MediaFallback
              icon={<KindTicket label={fallbackDesc.label} onInk={onInk} />}
              label={fallbackDesc.label}
              bg={onInk ? brand.ink : brand.orange}
              style={[StyleSheet.absoluteFill, styles.categoryFallback, (placeImage.sourceLabel !== null || resolved?.isRepresentation) && styles.aboveBadge]}
            />
          }
          testID={`place-card-img-${place.id}`}
        />
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={openPlace} />
        {/* Image source badge — accuracy pipeline labels supersede legacy AI representation label */}
        {placeImage.sourceLabel !== null ? (
          <ImageSourceBadge
            sourceLabel={placeImage.sourceLabel}
            disclaimerRequired={placeImage.disclaimerRequired}
            disclaimerText={placeImage.disclaimerText}
            placeId={place.id}
            imageUrl={resolved?.url ?? undefined}
            style={styles.sourceBadge}
            testID={`image-source-badge-${place.id}`}
          />
        ) : resolved?.isRepresentation ? (
          <AiRepresentationLabel
            style={styles.aiLabel}
            testID={`ai-representation-${place.id}`}
          />
        ) : null}
        {/* Open/closed overlay pill on the image */}
        {liveOpenNow != null && (
          <View
            style={styles.liveOverlay}
            pointerEvents="none" testID={`card-open-now-${place.id}`}
            accessibilityLabel={liveOpenNow ? 'Open now, verified live' : 'Closed now, verified live'}
          >
            <View style={[styles.liveDot, { backgroundColor: liveOpenNow ? '#047857' : '#B91C1C' }]} />
            <Text style={[styles.liveOverlayText, { color: liveOpenNow ? '#047857' : '#B91C1C' }]}>
              {liveOpenNow ? 'Open now' : 'Closed now'}
            </Text>
          </View>
        )}
        {/* Rating overlay on image */}
        {place.rating != null && (
          <View pointerEvents="none" testID={`place-card-rating-${place.id}`} style={[styles.ratingOverlay, saveId !== null && styles.ratingBesideStamp]}>
            <Star size={15} strokeWidth={2.2} color={brand.accent} fill={brand.accent} />
            <Text style={styles.ratingOverlayValue}>{place.rating.toFixed(1)}</Text>
          </View>
        )}

        {/* Stamp (collect) affordance — top-right overlay. Always rendered on
            the image header, whether the image is a real cover photo or the
            category fallback, so it never depends on image presence. Mirrors
            the `saved` state also exposed via the Bookmark action below. */}
        {saveId !== null && <Pressable
          style={({ pressed }) => [styles.stampOverlay, pressed && styles.pressed]}
          hitSlop={8}
          onPress={toggleSaved}
              disabled={savePending}
          accessibilityRole="button"
          accessibilityLabel={saved ? 'Remove stamp' : 'Stamp this place'}
          testID={`place-card-stamp-${place.id}`}
        >
          <StampIcon size={25} color={brand.ink} active={saved} />
        </Pressable>}
      </View>

      {/* FSQ photo credit — required by Foursquare API terms when an FSQ photo is displayed */}
      {resolved?.url && isFoursquarePhotoUrl(resolved.url) && (
        <Text style={styles.fsqCredit} testID="fsq-photo-credit" numberOfLines={1}>
          Powered by Foursquare
        </Text>
      )}

      {/* Place details */}
      <View style={styles.body}>
          <Pressable
            style={({ pressed }) => [styles.words, pressed && styles.wordsPressed]}
            onPress={openPlace}
            // Use the visible summary as the button name. Keep independent actions outside.
            accessibilityRole="button"
            testID={`place-card-${place.id}`}
          >
            <Text style={styles.name} numberOfLines={2}>{place.name}</Text>

            {/* Type + distance + hours */}
            <View style={styles.metaRow}>
              {/* Specific place type (e.g. "café", not just "food") */}
              {(place.type || place.category) && (
                <Text style={styles.typeText} numberOfLines={1}>{capitalize(place.type ?? place.category)}</Text>
              )}
              {place.distanceKm != null && showDistance && (
                <View style={styles.distBadge}>
                  <Navigation size={15} strokeWidth={2.2} color={brand.ink} />
                  <Text style={styles.distBadgeText}>
                    {place.distanceKm < 1
                      ? `${Math.round(place.distanceKm * 1000)} m`
                      : `${place.distanceKm} km`}
                  </Text>
                </View>
              )}
              {place.openingHours ? ( // lead ruling D-67: stored hours are a listing, never a live check — labelled as such
                <Text style={styles.hours} numberOfLines={2} testID="place-card-listed-hours">{listedHoursText(formatHoursShort(place.openingHours))}</Text>
              ) : null}
            </View>

            {/* Neighborhood + address line */}
            {(place.neighborhood || place.address) && (
              <View style={styles.addressRow}>
                <MapPin size={15} strokeWidth={2.2} color={brand.secondary} />
                <Text style={styles.addressText} numberOfLines={1}>
                  {[place.neighborhood, place.address].filter(Boolean).join(' · ')}
                </Text>
              </View>
            )}

            {/* Description */}
            {place.description ? (
              <Text style={styles.desc} numberOfLines={2}>{place.description}</Text>
            ) : null}

            {/* DiscoveryCandidate projection — DSV2-04 (observed vs predicted, and
                stale why-now) and DC-22 (reason labels). Additive: renders nothing
                at all unless the server attached a `candidate`, which it only does
                with `discovery_candidate_projection_enabled` on. */}
            <DiscoveryCandidateChips candidate={place.candidate} />

            {/* Tags — raw OSM node/way/relation IDs (e.g. "osm:node/123") are
                internal data and must never be shown to users. */}
            {place.tags.filter((t) => !isInternalTag(t)).length > 0 && (
              <View style={styles.tagRow}>
                {place.tags.filter((t) => !isInternalTag(t)).map((tag) => (
                  <View key={tag} style={styles.tag}>
                    <Text style={styles.tagText}>{tag}</Text>
                  </View>
                ))}
              </View>
            )}

            {/* Community vote / review counts */}
            {((place.worthItCount != null && place.worthItCount > 0) ||
              (place.avgRating != null && place.avgRating > 0)) && (
              <View style={styles.voteRow}>
                {place.avgRating != null && place.avgRating > 0 && (
                  <View style={styles.voteBadge}>
                    <Star size={15} strokeWidth={2.2} color={brand.strong} fill={brand.strong} />
                    <Text style={styles.voteText}>
                      {place.avgRating.toFixed(1)}
                      {place.reviewCount != null && place.reviewCount > 0
                        ? ` (${place.reviewCount})`
                        : ''}
                    </Text>
                  </View>
                )}
                {place.worthItCount != null && place.worthItCount > 0 && (
                  <View style={styles.voteBadge}>
                    <ThumbsUp size={15} strokeWidth={2.2} color={brand.ink} />
                    <Text style={styles.voteText}>{place.worthItCount} worth it</Text>
                  </View>
                )}
              </View>
            )}

            {saveError && <Text accessibilityRole="alert" style={styles.dismissFailedText}>Bookmark update could not be confirmed. Tap to try again.</Text>}{listed?.waiting && <Text style={styles.waiting}>Waiting to sync</Text>}
            {/* Saved-to-trips badge */}
            {savedCount > 0 && (
              <View style={styles.savedBadge}>
                <ListPlus size={16} strokeWidth={2.2} color={brand.ink} />
                <Text style={styles.savedBadgeText}>
                  {savedCount === 1 ? 'Saved to 1 trip' : `Saved to ${savedCount} trips`}
                </Text>
              </View>
            )}

            {/* FSQ attribution — required by CC BY 4.0 wherever FSQ data is displayed */}
            {place.attribution ? (
              <Text style={styles.attribution} numberOfLines={1}>{place.attribution}</Text>
            ) : null}
          </Pressable>
          {/* Action row */}
          <View style={styles.actionRow}>
            <Pressable
              style={({ pressed }) => [
                styles.actionBtn,
                alreadyAdded ? styles.actionBtnAdded : styles.planBtn,
                !alreadyAdded && pressed && styles.pressed,
              ]}
              onPress={alreadyAdded ? undefined : onAddToPlan}
              disabled={alreadyAdded}
              accessibilityRole="button"
              // "Added" and its tick are drawn, and the state says it too.
              accessibilityState={{ disabled: alreadyAdded, selected: alreadyAdded }}
              testID={`place-card-plan-${place.id}`}
            >
              {alreadyAdded
                ? <Check size={18} strokeWidth={2.4} color={brand.ink} />
                : <Plus size={18} strokeWidth={2.4} color={brand.paper} />
              }
              <Text style={[styles.actionText, !alreadyAdded && styles.planText]}>
                {alreadyAdded ? 'Added' : 'Plan'}
              </Text>
            </Pressable>

            {onAddToRoute && (
              <Pressable
                style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
                onPress={() => onAddToRoute({
                  id:         `place-${place.id}`,
                  title:      place.name,
                  lat:        place.lat ?? null,
                  lng:        place.lng ?? null,
                  sourceType: 'discovery',
                  sourceId:   place.id,
                  category:   place.category ?? null,
                })}
                  accessibilityRole="button"
                testID={`place-card-route-${place.id}`}
              >
                <Route size={17} strokeWidth={2.2} color={brand.ink} />
                <Text style={styles.actionText}>Route</Text>
              </Pressable>
            )}

            {(place.lat != null && place.lng != null) && (
              <Pressable
                style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
                onPress={openDirections}
                  accessibilityRole="button"
                testID={`place-card-directions-${place.id}`}
              >
                <Navigation size={17} strokeWidth={2.2} color={brand.ink} />
                <Text style={styles.actionText}>Directions</Text>
              </Pressable>
            )}

            {share}
            <View style={styles.iconActions}>
            {/*
              A TOGGLE whose only visual state was the glyph's fill colour, and
              which announced as an unnamed button in both states. Role, a label
              that names the place (the card is one of many identical rows) and
              `selected` so the saved state is not carried by colour alone.
            */}
            {saveId !== null && <Pressable
              style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
              onPress={toggleSaved}
              disabled={savePending}
              accessibilityRole="button"
              accessibilityLabel={saved ? `Remove ${place.name} from saved` : `Save ${place.name}`}
              accessibilityState={{ selected: saved, busy: savePending }}
              testID={`place-card-save-${place.id}`}
            >
              <Bookmark size={22} strokeWidth={2.1} color={saved ? brand.strong : brand.ink} fill={saved ? brand.strong : 'none'} />
            </Pressable>}

            {/* It writes to a trip, whose list takes places only. */}
            {saveId !== null && <Pressable
              style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
              onPress={() => setPickerVisible(true)}
              accessibilityRole="button"
              accessibilityLabel={`Add ${place.name} to a trip wishlist`}
              testID={`place-card-wishlist-${place.id}`}
            >
              <ListPlus size={23} strokeWidth={2.1} color={brand.ink} />
            </Pressable>}

            {/*
              "Not interested". Rendered only when the owner passed BOTH a
              rank surface (so an impression row exists to dismiss against) and
              an `onDismissed` handler (so something will act on it). Either
              missing means the control could not do what it says, and a button
              that cannot work should not be drawn.

              The card is removed by the OWNER, and only after the server
              accepted the dismissal — never optimistically. See `dismissFailed`.
            */}
            {rankSurface && onDismissed ? (
              <Pressable
                style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
                onPress={() => {
                  if (dismissing) return;
                  setDismissing(true);
                  setDismissFailed(false);
                  void reportDismiss(place.id, place.recommendationId)
                    .then((ok) => {
                      setDismissing(false);
                      if (ok) onDismissed(place.id);
                      else setDismissFailed(true);
                    })
                    .catch(() => {
                      setDismissing(false);
                      setDismissFailed(true);
                    });
                }}
                disabled={dismissing}
                  accessibilityRole="button"
                accessibilityLabel={`Not interested in ${place.name}`}
                // `disabled` already stops the second press and told nobody: the
                // control still announced as pressable while the request ran.
                accessibilityState={{ disabled: dismissing, busy: dismissing }}
                testID={`place-card-dismiss-${place.id}`}
              >
                <ThumbsDown size={21} strokeWidth={2.1} color={dismissFailed ? '#A23429' : brand.ink} />
              </Pressable>
            ) : null}{hideable ? <HideCardMenu card={hideable} label={`Hide or mute from ${place.name}`} tint={brand.ink} /> : null}{menu}
            </View>
          </View>
          {dismissFailed ? (
            /*
              The card deliberately stays put, so this sentence is the WHOLE of
              the outcome. Drawn and unannounced it was indistinguishable from a
              tap that did nothing — the failure mode this control was written to
              avoid, surviving in the one channel nobody checked.
            */
            <Text
              style={styles.dismissFailedText}
              accessibilityRole="alert"
              accessibilityLiveRegion="assertive"
              testID={`place-card-dismiss-failed`}
            >
              Couldn’t hide this just now. Tap again to retry.
            </Text>
          ) : null}
      </View>

      <TripWishlistPicker
        place={place}
        visible={pickerVisible}
        onClose={() => {
          setPickerVisible(false);
          refreshSavedCount();
        }}
        onSaved={() => {
          setSavedCount((c) => c + 1);
          setPickerVisible(false);
          // The picker only calls onSaved after the API accepted the add.
          reportSave(place.id, place.recommendationId);
        }}
      />
    </View>
  );
}

function formatHoursShort(hours: string): string {
  if (!hours) return '';
  return hours.length > 24 ? hours.slice(0, 24) + '…' : hours;
}

function capitalize(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function categoryColor(cat: string): string {
  switch (cat) {
    case 'places':    return '#0A6EBD';
    case 'food':      return '#D4722A';
    case 'nightlife': return '#7C3AED';
    case 'activities':return '#2E7D5B';
    case 'events':    return '#B45309';
    case 'beaches':   return '#0891B2';
    case 'transport': return '#475569';
    case 'for_you':
    default:          return color.signal;
  }
}

const styles = StyleSheet.create({
  // No box: the photograph is the card, and the words stand on the page under it.
  card: { marginHorizontal: 16, marginBottom: 38 },
  pressed: { transform: [{ scale: 0.95 }], opacity: 0.8 },

  // ── Photograph ──────────────────────────────────────────────────
  imageHeader: { width: '100%', overflow: 'hidden', borderRadius: corner.card, backgroundColor: brand.ink },
  headerImage: { width: '100%' },
  // At the lower left: the open state and the rating have the top.
  categoryFallback: { alignItems: 'flex-start', justifyContent: 'flex-end', paddingHorizontal: 12, paddingBottom: 16, gap: 11 },
  aboveBadge: { paddingBottom: 52 },
  kind: { marginLeft: 8, width: 92, height: 62, alignItems: 'center', justifyContent: 'center' },
  kindIcon: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  stampOverlay: {
    position: 'absolute', top: 12, right: 12,
    width: avatar.s46, height: avatar.s46, borderRadius: avatar.s46 / 2,
    alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper,
  },
  liveOverlay: { position: 'absolute', top: 17, left: 14, flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 36, borderRadius: 18, paddingHorizontal: 13, paddingVertical: 7, backgroundColor: brand.paper },
  liveDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2 },
  liveOverlayText: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.25 },
  aiLabel: { position: 'absolute', bottom: 12, left: 12 },
  // Light, because it lies on a photograph of any colour.
  sourceBadge: { position: 'absolute', bottom: 12, left: 12, backgroundColor: 'rgba(255,255,255,0.94)' },
  ratingOverlay: { position: 'absolute', top: 17, right: 14, flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 36, borderRadius: 18, paddingHorizontal: 13, paddingVertical: 7, backgroundColor: brand.ink },
  ratingBesideStamp: { right: 12 + avatar.s46 + 8 }, // the stamp button lay on it
  ratingOverlayValue: { fontSize: 15, lineHeight: 19, fontWeight: '800', letterSpacing: -0.3, color: brand.paper },

  // ── Words ───────────────────────────────────────────────────────
  body: { paddingHorizontal: 4, paddingTop: 15, gap: 14 },
  words: { gap: 6 },
  wordsPressed: { opacity: 0.6 },
  name: { ...voice.section, fontSize: 25, lineHeight: 29, color: brand.ink },
  metaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 12, rowGap: 3 },
  typeText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, maxWidth: '100%', textTransform: 'capitalize' },
  distBadge: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  distBadgeText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  hours: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary, maxWidth: '100%' },
  addressRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  addressText: { flex: 1, fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  desc: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.secondary },
  tagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  tag: { maxWidth: '100%', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: brand.soft },
  tagText: { fontSize: 13, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15, color: brand.ink, textTransform: 'capitalize' },
  voteRow: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 4 },
  voteBadge: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  voteText: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  savedBadge: { flexDirection: 'row', alignItems: 'center', gap: 7, alignSelf: 'flex-start', borderRadius: 18, paddingHorizontal: 13, paddingVertical: 8, marginTop: 4, backgroundColor: brand.tint },
  savedBadgeText: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  waiting: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.secondary },
  attribution: { fontSize: 11, lineHeight: 15, color: brand.secondary },
  fsqCredit: { fontSize: 11, lineHeight: 15, color: brand.secondary, textAlign: 'right', paddingHorizontal: 6, paddingTop: 6 },
  dismissFailedText: { fontSize: 14, lineHeight: 20, letterSpacing: -0.15, color: '#A23429' },

  // ── Buttons ─────────────────────────────────────────────────────
  // Three with a word fill a row; what does not fit goes on, and the icons have the row under it.
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  actionBtn: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 48, borderRadius: 24, paddingHorizontal: 12, paddingVertical: 12, backgroundColor: brand.soft },
  planBtn: { backgroundColor: brand.ink },
  actionBtnAdded: { backgroundColor: brand.tint },
  actionText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  planText: { color: brand.paper },
  // Stays together: "Not interested" was cut off by the edge of the card.
  iconActions: { flexDirection: 'row', alignItems: 'center', marginLeft: -11 }, // the first icon stands under the edge of the words
  iconBtn: { width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center' },
});

export default PlaceCard;

/**
 * The place can also be saved or removed on its detail sheet, in Compass Picks
 * or on another screen, while this card stays. So a new answer for the list, and
 * closing the sheet, ask for the saved state again. What is shown stays until
 * that is known, and a save that is still running here decides for itself. The
 * answer also ends the notice of an earlier save that failed.
 */
function useReadSavedAgain(answer: unknown, sheetOpen: boolean, read: () => void) {
  const last = useRef({ answer, sheetOpen });
  useEffect(() => {
    const before = last.current;
    last.current = { answer, sheetOpen };
    if (before.answer !== answer || (before.sheetOpen && !sheetOpen)) read();
  }, [answer, sheetOpen]); // eslint-disable-line react-hooks/exhaustive-deps -- `read` is new on each render and is no reason to ask
}
