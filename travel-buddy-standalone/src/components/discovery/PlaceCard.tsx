import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, Linking, PixelRatio, useWindowDimensions } from 'react-native';
import { MapPin, Plus, Check, Bookmark, Navigation, Route, ThumbsUp, ThumbsDown } from 'lucide-react-native'; import { ChevronRight, ListPlus } from '../icons/directional.tsx';
import { StampIcon } from '../stamps/StampIcon.tsx';
import type { DiscoveryPlace, PlaceLiveStatus } from '../../services/discovery.ts';
import { getPlaceLiveStatusCached } from '../../services/discovery.ts';
import { placeLiveAnchorOf } from '../../features/discovery/placeLiveAnchor.ts'; import { listedHoursText } from '../../features/discovery/listedHours.ts'; import { placeKind, placeWord, wordCase } from '../../features/discovery/placeWords.ts';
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
import { color, space, radius, type as t, shadow, layout, avatar } from '../../theme/tokens.ts';
import { TripWishlistPicker } from './TripWishlistPicker.tsx';
import { DisplayMediaImage, MediaFallback } from '../ui/DisplayMediaImage.tsx';
import { getPlaceCategoryFallback } from '../../utils/placeCategoryFallback.ts';
import { DiscoveryCandidateChips } from './DiscoveryCandidateChips.tsx'; import { HideCardMenu } from '../compass/HideCardMenu.tsx'; import type { HideableCard } from '../../services/hiddenChoices.ts'; import { formatDecimal, formatDistance, tr } from '../../i18n/index.ts';

/** Raw OpenStreetMap node/way/relation IDs (e.g. "osm:node/123") are internal
 * data and must never be shown to users — filter them out of the tags list.
 * Mirrors PlaceDetailSheet.tsx's isInternalTag. */
function isInternalTag(tag: string): boolean {
  return /^osm[:/]/i.test(tag);
}

const HEADER_HEIGHT = 140, ACTION_GAP = 6, ACTION_HIT = { top: 8, bottom: 8, left: ACTION_GAP / 2, right: ACTION_GAP / 2 }; // six actions fit an iPhone in one row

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
}

export function PlaceCard({ place, onPress, onAddToPlan, onAddToRoute, showDistance = true, rankSurface, onDismissed, saveId = bookmarkPlaceId(place.id), answer, sheetOpen = false, hideable }: PlaceCardProps) {
  const listed = useMapPlaceBookmark(saveId), itemId = listed ? null : saveId; /* collections refuse an id of the map data */ const [itemSaved, setSaved] = useState(false); const saved = listed?.saved ?? itemSaved;
  const [pickerVisible, setPickerVisible] = useState(false);
  const [savedCount, setSavedCount]     = useState(0);
  // The header spans the card, so it never needs more pixels than the window
  // is wide. Without a width, a private header is signed as its full original.
  const headerPixelWidth = PixelRatio.getPixelSizeForLayoutSize(useWindowDimensions().width);
  const accent = categoryColor(place.category);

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
  const fallbackDesc = getPlaceCategoryFallback(place.category);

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
      <View style={styles.imageHeader} testID={`place-card-image-${place.id}`}>
        <DisplayMediaImage
          uri={resolved?.url ?? null}
          width={0}
          height={HEADER_HEIGHT}
          thumbnailWidth={headerPixelWidth}
          style={styles.headerImage}
          resizeMode="cover"
          alt={placeImage.accessibilityLabel ?? place.name}
          fallback={
            <MediaFallback
              icon={<Text style={styles.fallbackEmoji}>{fallbackDesc.emoji}</Text>}
              label={fallbackDesc.label}
              bg={fallbackDesc.color + '33'}
              style={StyleSheet.absoluteFill}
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
            style={styles.aiLabel}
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
            style={[styles.liveOverlay, liveOpenNow ? styles.liveOverlayOpen : styles.liveOverlayClosed]}
            pointerEvents="none" testID={`card-open-now-${place.id}`}
            accessibilityLabel={liveOpenNow ? tr('discovery.openNowVerifiedLive') : tr('discovery.closedNowVerifiedLive')}
          >
            <Text style={[styles.liveOverlayText, { color: liveOpenNow ? '#047857' : '#B91C1C' }]}>
              {liveOpenNow ? tr('discovery.openNow') : tr('discovery.closedNow')}
            </Text>
          </View>
        )}
        {/* Rating overlay on image */}
        {place.rating != null && (
          <View pointerEvents="none" testID={`place-card-rating-${place.id}`} style={[styles.ratingOverlay, saveId !== null && styles.ratingBesideStamp]}>
            <Text style={styles.ratingOverlayStar}>★</Text>
            <Text style={styles.ratingOverlayValue}>{formatDecimal(place.rating.toFixed(1))}</Text>
          </View>
        )}

        {/* Stamp (collect) affordance — top-right overlay. Always rendered on
            the image header, whether the image is a real cover photo or the
            category fallback, so it never depends on image presence. Mirrors
            the `saved` state also exposed via the Bookmark action below. */}
        {saveId !== null && <Pressable
          style={({ pressed }) => [styles.stampOverlay, pressed && { opacity: 0.7 }]}
          hitSlop={8}
          onPress={toggleSaved}
              disabled={savePending}
          accessibilityRole="button"
          accessibilityLabel={saved ? tr('discovery.removeStamp') : tr('discovery.stampThisPlace')}
          testID={`place-card-stamp-${place.id}`}
        >
          <StampIcon size={18} active={saved} />
        </Pressable>}
      </View>

      {/* FSQ photo credit — required by Foursquare API terms when an FSQ photo is displayed */}
      {resolved?.url && isFoursquarePhotoUrl(resolved.url) && (
        <Text style={styles.fsqCredit} testID="fsq-photo-credit" numberOfLines={1}>
          {tr('discovery.poweredByFoursquare')}
        </Text>
      )}

      {/* Content row: accent strip + body */}
      <View style={styles.contentRow}>
        {/* Left accent strip */}
        <View style={[styles.strip, { backgroundColor: accent }]} />

        <View style={styles.body}>
          <Pressable
            style={({ pressed }) => [{ gap: space.xs }, pressed && { opacity: layout.pressedOpacity }]}
            onPress={openPlace}
            // Use the visible summary as the button name. Keep independent actions outside.
            accessibilityRole="button"
            testID={`place-card-${place.id}`}
          >
            {/* Top row: name + chevron */}
            <View style={styles.titleRow}>
              <Text style={styles.name} numberOfLines={1}>{place.name}</Text>
              <ChevronRight size={16} color={color.faint} />
            </View>

            {/* Type + distance + hours */}
            <View style={styles.metaRow}>
              {/* Specific place type (e.g. "café", not just "food") */}
              {(place.type || place.category) && (
                <View style={[styles.typePill, { backgroundColor: accent + '22' }]}>
                  <Text style={[styles.typeText, { color: accent }]} numberOfLines={1}>
                    {capitalize(placeKind(place))}
                  </Text>
                </View>
              )}
              {place.distanceKm != null && showDistance && (
                <View style={styles.distBadge}>
                  <MapPin size={10} color="#0891B2" />
                  <Text style={styles.distBadgeText}>
                    {place.distanceKm < 1
                      ? formatDistance(Math.round(place.distanceKm * 1000), 'm')
                      : formatDistance(place.distanceKm, 'km')}
                  </Text>
                </View>
              )}
              {place.openingHours ? ( // lead ruling D-67: stored hours are a listing, never a live check — labelled as such
                <Text style={styles.hours} numberOfLines={1} testID="place-card-listed-hours">{listedHoursText(formatHoursShort(place.openingHours))}</Text>
              ) : null}
            </View>

            {/* Neighborhood + address line */}
            {(place.neighborhood || place.address) && (
              <View style={styles.addressRow}>
                <MapPin size={10} color={color.faint} />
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
                    <Text style={styles.tagText}>{placeWord(place, tag)}</Text>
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
                    <Text style={styles.voteStar}>★</Text>
                    <Text style={styles.voteText}>
                      {formatDecimal(place.avgRating.toFixed(1))}
                      {place.reviewCount != null && place.reviewCount > 0
                        ? ` (${place.reviewCount})`
                        : ''}
                    </Text>
                  </View>
                )}
                {place.worthItCount != null && place.worthItCount > 0 && (
                  <View style={styles.voteBadge}>
                    <ThumbsUp size={10} color={color.signal} />
                    <Text style={styles.voteText}>{tr('discovery.worthIt', { count: place.worthItCount })}</Text>
                  </View>
                )}
              </View>
            )}

            {saveError && <Text accessibilityRole="alert" style={styles.actionText}>{tr('discovery.bookmarkUpdateCouldNotConfirmedTapTry')}</Text>}{listed?.waiting && <Text style={[styles.actionText, { color: color.mute }]}>{tr('discovery.waitingToSync')}</Text>}
            {/* Saved-to-trips badge */}
            {savedCount > 0 && (
              <View style={styles.savedBadge}>
                <ListPlus size={11} color={color.deep} />
                <Text style={styles.savedBadgeText}>
                  {tr('discovery.savedToTrips', { count: savedCount })}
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
                alreadyAdded && styles.actionBtnAdded,
                !alreadyAdded && pressed && { opacity: 0.7 },
              ]}
              onPress={alreadyAdded ? undefined : onAddToPlan}
              disabled={alreadyAdded}
              hitSlop={ACTION_HIT}
              accessibilityRole="button"
              // "Added ✓" is the only signal that the press already happened,
              // and the tick is a glyph inside a Text. The state says it too.
              accessibilityState={{ disabled: alreadyAdded, selected: alreadyAdded }}
              testID={`place-card-plan-${place.id}`}
            >
              {alreadyAdded
                ? <Check size={14} color={color.deep} />
                : <Plus size={14} color={color.signal} />
              }
              <Text style={[styles.actionText, { color: alreadyAdded ? color.deep : color.signal }]}>
                {alreadyAdded ? tr('discovery.added') : tr('discovery.plan')}
              </Text>
            </Pressable>

            {onAddToRoute && (
              <Pressable
                style={({ pressed }) => [styles.actionBtn, pressed && { opacity: 0.7 }]}
                onPress={() => onAddToRoute({
                  id:         `place-${place.id}`,
                  title:      place.name,
                  lat:        place.lat ?? null,
                  lng:        place.lng ?? null,
                  sourceType: 'discovery',
                  sourceId:   place.id,
                  category:   place.category ?? null,
                })}
                hitSlop={ACTION_HIT}
                accessibilityRole="button"
                testID={`place-card-route-${place.id}`}
              >
                <Route size={14} color={color.deep} />
                <Text style={[styles.actionText, { color: color.deep }]}>{tr('discovery.route')}</Text>
              </Pressable>
            )}

            {(place.lat != null && place.lng != null) && (
              <Pressable
                style={({ pressed }) => [styles.actionBtn, pressed && { opacity: 0.7 }]}
                onPress={openDirections}
                hitSlop={ACTION_HIT}
                accessibilityRole="button"
                testID={`place-card-directions-${place.id}`}
              >
                <Navigation size={14} color={color.deep} />
                <Text style={[styles.actionText, { color: color.deep }]}>{tr('discovery.directions')}</Text>
              </Pressable>
            )}

            <View style={styles.iconActions}>
            {/*
              A TOGGLE whose only visual state was the glyph's fill colour, and
              which announced as an unnamed button in both states. Role, a label
              that names the place (the card is one of many identical rows) and
              `selected` so the saved state is not carried by colour alone.
            */}
            {saveId !== null && <Pressable
              style={({ pressed }) => [styles.saveBtn, saved && styles.saveBtnActive, pressed && { opacity: 0.7 }]}
              onPress={toggleSaved}
              disabled={savePending}
              hitSlop={ACTION_HIT}
              accessibilityRole="button"
              accessibilityLabel={saved ? tr('discovery.removeFromSaved', { name: place.name }) : tr('discovery.save', { name: place.name })}
              accessibilityState={{ selected: saved, busy: savePending }}
              testID={`place-card-save-${place.id}`}
            >
              <Bookmark size={14} color={saved ? color.signal : color.faint} fill={saved ? color.signal : 'none'} />
            </Pressable>}

            {/* It writes to a trip, whose list takes places only. */}
            {saveId !== null && <Pressable
              style={({ pressed }) => [styles.wishlistBtn, pressed && { opacity: 0.7 }]}
              onPress={() => setPickerVisible(true)}
              hitSlop={ACTION_HIT}
              accessibilityRole="button"
              accessibilityLabel={tr('discovery.addTripWishlist', { name: place.name })}
              testID={`place-card-wishlist-${place.id}`}
            >
              <ListPlus size={14} color={color.deep} />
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
                style={({ pressed }) => [styles.wishlistBtn, pressed && { opacity: 0.7 }]}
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
                hitSlop={ACTION_HIT}
                accessibilityRole="button"
                accessibilityLabel={tr('discovery.notInterestedIn', { name: place.name })}
                // `disabled` already stops the second press and told nobody: the
                // control still announced as pressable while the request ran.
                accessibilityState={{ disabled: dismissing, busy: dismissing }}
                testID={`place-card-dismiss-${place.id}`}
              >
                <ThumbsDown size={14} color={dismissFailed ? color.signal : color.faint} />
              </Pressable>
            ) : null}{hideable ? <HideCardMenu card={hideable} label={tr('compass.hideOrMuteFrom', { name: place.name })} style={styles.hideMenu} face={styles.wishlistBtn} tint={color.deep} /> : null}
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
              {tr('discovery.couldntHideJustNowTapAgainRetry')}
            </Text>
          ) : null}
        </View>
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
  card: {
    flexDirection: 'column',
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    marginHorizontal: space.lg,
    marginBottom: space.md,
    overflow: 'hidden',
    ...shadow.card,
  },

  // ── Image header ─────────────────────────────────────────────────────────────
  imageHeader: {
    width: '100%',
    height: HEADER_HEIGHT,
    overflow: 'hidden',
    backgroundColor: color.haze,
    position: 'relative',
  },
  headerImage: {
    width: '100%' as any,
    height: HEADER_HEIGHT,
  },
  stampOverlay: {
    position: 'absolute',
    top: 8,
    end: 8,
    width: avatar.s30, height: avatar.s30,
    borderRadius: avatar.s30 / 2,
    backgroundColor: 'rgba(255,255,255,0.9)',
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow.card,
  },
  fallbackEmoji: {
    fontSize: 36,
    lineHeight: 44,
    textAlign: 'center',
  },
  liveOverlay: {
    position: 'absolute',
    top: 8,
    start: 8,
    paddingHorizontal: space.sm,
    paddingVertical: 3,
    borderRadius: radius.pill,
  },
  liveOverlayOpen: {
    backgroundColor: 'rgba(255,255,255,0.92)',
  },
  liveOverlayClosed: {
    backgroundColor: 'rgba(255,255,255,0.92)',
  },
  liveOverlayText: {
    fontSize: 10,
    fontWeight: '700',
  },
  aiLabel: {
    position: 'absolute',
    bottom: 8,
    start: 8,
  },
  ratingOverlay: {
    position: 'absolute',
    top: 8,
    end: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    backgroundColor: 'rgba(0,0,0,0.5)',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: radius.pill,
  },
  ratingBesideStamp: { top: 13, end: 8 + avatar.s30 + space.sm }, // the stamp button lay on it
  ratingOverlayStar: {
    fontSize: 10,
    color: '#F59E0B',
    lineHeight: 13,
  },
  ratingOverlayValue: {
    fontSize: 10,
    color: '#fff',
    fontWeight: '700',
  },

  // ── Content row (strip + body) ────────────────────────────────────────────────
  contentRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  strip: {
    width: 4,
  },
  body: {
    flex: 1,
    paddingVertical: space.md,
    paddingHorizontal: space.md,
    gap: space.xs,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
  },
  name: {
    ...t.bodyStrong,
    color: color.ink,
    flex: 1,
    fontSize: 14,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    flexWrap: 'wrap',
  },
  typePill: {
    paddingHorizontal: space.sm,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  typeText: {
    ...t.stamp,
    fontSize: 10,
    textTransform: wordCase,
  },
  distBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#0891B215',
    paddingHorizontal: space.sm,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  distBadgeText: {
    ...t.stamp,
    color: '#0891B2',
    fontSize: 10,
    fontWeight: '600',
  },
  hours: {
    ...t.stamp,
    color: color.mute,
    fontSize: 10,
  },
  addressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  addressText: {
    ...t.small,
    color: color.faint,
    fontSize: 11,
    flex: 1,
  },
  desc: {
    ...t.small,
    color: color.mute,
    fontSize: 12,
    lineHeight: 17,
  },
  tagRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.xs,
    marginTop: 2,
  },
  tag: {
    backgroundColor: color.haze,
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
    paddingVertical: 2,
  },
  tagText: {
    ...t.stamp,
    color: color.mute,
    fontSize: 10,
    textTransform: wordCase,
  },
  dismissFailedText: {
    ...t.small,
    color: color.signal,
    marginTop: space.xs,
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: ACTION_GAP,
    marginTop: space.xs,
  },
  // Stays together: with little room it goes to a row of its own, where "Not interested" was cut off by the card's edge.
  iconActions: { flexDirection: 'row', alignItems: 'center', gap: ACTION_GAP, marginStart: 'auto' },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: ACTION_GAP,
    paddingVertical: 4,
    borderRadius: radius.sm,
    backgroundColor: color.haze,
  },
  actionBtnAdded: {
    opacity: 0.65,
  },
  actionText: {
    ...t.stamp,
    fontSize: 11,
    fontWeight: '600',
  },
  hideMenu: { margin: -8, marginStart: -5 }, // the gap at its start is narrower, and the button beside it keeps its own area
  saveBtn: {
    width: avatar.s28, height: avatar.s28,
    borderRadius: avatar.s28 / 2,
    backgroundColor: color.haze,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtnActive: {
    backgroundColor: color.signal + '18',
  },
  wishlistBtn: {
    width: avatar.s28, height: avatar.s28,
    borderRadius: avatar.s28 / 2,
    backgroundColor: color.deep + '14',
    alignItems: 'center',
    justifyContent: 'center',
  },
  attribution: {
    ...t.stamp,
    color: color.faint,
    fontSize: 9,
    marginTop: 2,
  },
  fsqCredit: {
    ...t.stamp,
    color: color.faint,
    fontSize: 9,
    textAlign: 'right',
    paddingHorizontal: space.sm,
    paddingTop: 2,
  },
  voteRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
  },
  voteBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    alignSelf: 'flex-start',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: color.signal + '14',
  },
  voteStar: {
    fontSize: 10,
    color: color.signal,
    lineHeight: 12,
  },
  voteText: {
    ...t.stamp,
    color: color.signal,
    fontSize: 10,
    fontWeight: '600',
  },
  savedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
    paddingHorizontal: space.sm,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: color.deep + '12',
  },
  savedBadgeText: {
    ...t.stamp,
    color: color.deep,
    fontSize: 10,
    fontWeight: '600',
  },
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
