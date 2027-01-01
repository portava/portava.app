import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFsqPhoto } from '../../hooks/useFsqPhoto.ts';
import { resolveHeaderImage } from '../../lib/visuals/resolveHeaderImage.ts';
import type { HeaderCandidate } from '../../lib/visuals/resolveHeaderImage.ts';
import { AiRepresentationLabel } from '../visuals/AiRepresentationLabel.tsx';
import { ImageSourceBadge } from '../visuals/ImageSourceBadge.tsx';
import { usePlaceImage } from '../../hooks/usePlaceImage.ts';
import {
  View, Text, Pressable, ScrollView, StyleSheet, Linking,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { Platform } from 'react-native';
import { X, MapPin, MapPinned, Globe, Phone, Plus, Bookmark, Navigation, Clock, Star, ListPlus, Sparkles, Info, Radio, Check } from 'lucide-react-native';
import { closeThenNavigate } from '../../lib/deferredNavigate.ts';
import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx';
import { useSession } from '../../context/SessionContext.tsx'; import { openablePlaceWebsite } from '../../lib/placeWebsite.ts';
import { GenerateHeaderSheet } from '../events/GenerateHeaderSheet.tsx';
import type { DiscoveryPlace, PlaceLiveStatus, WikidataEnrichment } from '../../services/discovery.ts';
import { getPlaceLiveStatus, getWikidataEnrichment, recordAlreadyKnown } from '../../services/discovery.ts'; import { listedHoursText, LISTED_HOURS_UNVERIFIED_NOTE } from '../../features/discovery/listedHours.ts';
import { checkSaved, toggleSave } from '../../services/collections.ts'; import { bookmarkPlaceId } from '../../lib/tripPlaceId.ts'; import { useMapPlaceBookmark } from '../../hooks/useMapPlaceBookmark.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { shadow, avatar } from '../../theme/tokens.ts';
import { KindTicket } from './PlaceCard.tsx';
import { TripWishlistPicker } from './TripWishlistPicker.tsx';
import { usePlainBottomInset } from '../../hooks/useBottomInset.ts';
import { useRankOutcome, type RankSurface } from '../../hooks/useRankOutcome.ts';
import { HideCardMenu } from '../compass/HideCardMenu.tsx'; import { isHiddenCard, useHiddenChoices, type HideableCard } from '../../services/hiddenChoices.ts'; import { useDiscoveryDwell } from '../../hooks/useDiscoveryDwell.ts'; import { useOpenPlaceRecheck } from '../../hooks/useGivenPlaceRecheck.ts';
import { DisplayMediaImage, MediaFallback } from '../ui/DisplayMediaImage.tsx';
import { getPlaceCategoryFallback } from '../../utils/placeCategoryFallback.ts';
import { useResolvedLocation } from '../../context/locationContextValue.ts'; // read-only: no location hook behind it (census-layover L164, §70)
import { haversineKm, travelTimeLabel } from '../../utils/geoDistance.ts';

const SHEET_IMAGE_HEIGHT = 192;

// ── Props ─────────────────────────────────────────────────────────────────────

interface PlaceDetailSheetProps {
  /**
   * The rank_events surface the shown place's impression was written under,
   * supplied by the surface that served it ('discovery' on the Discover
   * screen). Absent — e.g. the Layover map card — the sheet reports nothing.
   */
  rankSurface?: RankSurface | null;
  place: DiscoveryPlace | null;
  visible: boolean;
  onClose: () => void;
  onAddToPlan?: (place: DiscoveryPlace) => void; /* without it, "Plan" is not offered */
  /**
   * Explore's city context, for the question whether the place may stay
   * (useOpenPlaceRecheck). The live open-now lookup takes the place's own
   * coordinates and never this (lead ruling D-67).
   */
  city?: string | null; /** Id to bookmark, when it is not the place's own. Null: this is no place, so there is nothing to bookmark or to put into a trip. */ saveId?: string | null; /** For a place that Rumazi suggested: the ⋯ menu to hide its category or mute a topic. */ hideable?: HideableCard;
}

export function PlaceDetailSheet({ place, visible, onClose, onAddToPlan, city, rankSurface, saveId = place ? bookmarkPlaceId(place.id) : null, hideable }: PlaceDetailSheetProps) { const hidden = useHiddenChoices(); const gone = visible && !!hideable && isHiddenCard(hidden, hideable); useEffect(() => { if (gone) onClose(); }, [gone]); // eslint-disable-line react-hooks/exhaustive-deps
  const plainInset = usePlainBottomInset(); useOpenPlaceRecheck(visible && rankSurface === 'discovery' && place?.recommendationId ? place : null, city ?? null, onClose); // only what a list of Discovery served: its rules are asked
  // Outcome reporting for the ranking loop — same rules as PlaceCard: tap for
  // Directions / opening the full place page, save for a confirmed bookmark or
  // a trip-wishlist add; Plan is intent (opens a picker) and is not emitted.
  const { reportTap, reportSave } = useRankOutcome({ surface: rankSurface ?? null });
  // `04` §7 dwell (census-discovery §55): active / passive-foreground / idle on
  // this served place, bound to its exposure id. Inert unless the dwell flag
  // (3395, seeded OFF) is on, the surface served it, and the viewer is signed in.
  const dwell = useDiscoveryDwell({ surface: rankSurface ?? null, itemId: place?.id ?? null, recommendationId: place?.recommendationId ?? null, visible });
  const listed = useMapPlaceBookmark(saveId), itemId = listed ? null : saveId; /* collections refuse an id of the map data */ const [itemSaved, setSaved] = useState(false); const saved = listed?.saved ?? itemSaved; const saveTicket = useRef(0); // the newest tap or place; an older reply may not repaint it
  const [pickerVisible, setPickerVisible] = useState(false);
  const [liveStatus, setLiveStatus]     = useState<PlaceLiveStatus | null>(null);
  const [generateSheetVisible, setGenerateSheetVisible] = useState(false);
  // Local override applied when an AI header is accepted — so the image updates
  // immediately without needing to refetch the parent data.
  const [localAiHeaderUrl, setLocalAiHeaderUrl] = useState<string | null>(null);
  // Wikidata enrichment — description, Wikipedia link, Commons image.
  // Fetched lazily when the sheet opens for a place that has a wikidataId.
  const [wikidataEnrichment, setWikidataEnrichment] = useState<WikidataEnrichment | null>(null);
  // "Already know it" — optimistic confirmation once the already_known signal
  // is recorded (or already was: the write is idempotent server-side).
  const [known, setKnown] = useState(false);

  // Feature flag + role guard for the "Generate header image" admin action.
  const { isEnabled } = useFeatureFlags();
  const { role } = useSession();
  const canGenerateHeader = isEnabled('ai_place_headers_enabled') && role === 'admin';

  // User location — used to compute distance when place.distanceKm is absent.
  const resolvedLocation = useResolvedLocation();
  const effectiveHeaderUrl = localAiHeaderUrl ?? place?.headerImageUrl ?? null;
  const effectiveHeaderSource = localAiHeaderUrl ? 'ai_generated' : (place?.headerImageSource ?? null);
  const isAiHeader = effectiveHeaderSource === 'ai_generated';
  const fsqPassthrough = isAiHeader ? undefined : (effectiveHeaderUrl ?? undefined);
  const photoUrl = useFsqPhoto(place?.name ?? '', place?.lat, place?.lng, fsqPassthrough, place?.id, visible && !!place);

  // Reset local override and enrichment when a different place is shown.
  useEffect(() => {
    setLocalAiHeaderUrl(null);
    setWikidataEnrichment(null);
    setKnown(false);
  }, [place?.id]);

  // Fetch Wikidata enrichment lazily when the sheet opens for a place that
  // has a wikidataId. Any failure is silently ignored — the sheet still works
  // without enrichment.
  useEffect(() => {
    if (!place?.wikidataId || !visible) return;
    let cancelled = false;
    getWikidataEnrichment(place.wikidataId)
      .then((data) => { if (!cancelled) setWikidataEnrichment(data); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [place?.id, place?.wikidataId, visible]);

  // Build candidates with real source metadata so the resolver can set
  // isRepresentation correctly for the AI disclosure label.
  const _sheetCandidates: HeaderCandidate[] = [];
  if (effectiveHeaderUrl) {
    _sheetCandidates.push({
      url: effectiveHeaderUrl,
      source: (effectiveHeaderSource as HeaderCandidate['source']) ?? 'provider',
    });
  }
  if (photoUrl && photoUrl !== effectiveHeaderUrl) {
    _sheetCandidates.push({ url: photoUrl, source: 'provider' });
  }
  // osmImageUrl is the second-lowest-priority candidate — only used when no
  // headerImageUrl or FSQ photo is available.
  if (place?.osmImageUrl && place.osmImageUrl !== effectiveHeaderUrl && place.osmImageUrl !== photoUrl) {
    _sheetCandidates.push({ url: place.osmImageUrl, source: 'provider' });
  }
  // Wikidata Commons image (P18) is the absolute lowest-priority candidate —
  // only used when no headerImageUrl, FSQ photo, or OSM image is available.
  // Special:FilePath redirects to the actual file, so it renders as a normal
  // image URL. Wikimedia content is freely licensed (CC-BY-SA / public domain).
  if (wikidataEnrichment?.commonsImageUrl) {
    const commonsUrl = wikidataEnrichment.commonsImageUrl;
    const alreadyPresent = _sheetCandidates.some((c) => c.url === commonsUrl);
    if (!alreadyPresent) {
      _sheetCandidates.push({ url: commonsUrl, source: 'provider' });
    }
  }
  const resolvedSheet = place ? resolveHeaderImage(_sheetCandidates, {
    entityType: 'place',
    category: place.category,
    // No generic photograph masquerading as this particular place.
    // DisplayMediaImage renders the neutral category panel when no image matches.
  }) : null;

  useEffect(() => {
    // Reset FIRST so the previous place's bookmark state never shows on the new
    // place while the async check is in flight — leaving it stale showed the wrong
    // icon and made the next save/unsave tap toggle against the wrong base value.
    // The cancelled guard drops a slow response for a place the user already left.
    setSaved(false); const ticket = ++saveTicket.current;
    if (itemId === null) return;
    let cancelled = false;
    checkSaved('place', itemId)
      .then(({ saved, ok }) => { if (!cancelled && ticket === saveTicket.current && ok !== false) setSaved(saved); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [place?.id, itemId]);

  // Live open-now lookup (Phase 8) — honest degradation: any failure leaves
  // liveStatus null and no pill is shown; a status is never invented. The
  // place's own coordinates go with it (lead ruling D-67); without them the
  // server answers "can't verify" and the hours below say so.
  useEffect(() => {
    setLiveStatus(null);
    if (!place || !visible) return;
    let cancelled = false;
    getPlaceLiveStatus(place.name, { lat: place.lat, lng: place.lng })
      .then((ls) => { if (!cancelled) setLiveStatus(ls); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [place?.id, place?.lat, place?.lng, visible]);

  const liveOpenNow: boolean | null =
    liveStatus?.available && typeof liveStatus.openNow === 'boolean'
      ? liveStatus.openNow
      : null;

  // Effective distance — prefer server-supplied value, fall back to computing
  // from the user's resolved location coords.
  const distanceKm = useMemo<number | null>(() => {
    if (place?.distanceKm != null) return place.distanceKm;
    if (!place || place.lat == null || place.lng == null) return null;
    const coords = resolvedLocation?.coords;
    if (!coords) return null;
    return haversineKm(coords.lat, coords.lng, place.lat, place.lng);
  }, [place, resolvedLocation]);

  const placeImage = usePlaceImage({
    url: resolvedSheet?.url ?? null,
    imageSourceType: place?.imageSourceType,
    accuracyStatus: place?.accuracyStatus,
    disclaimerRequired: place?.disclaimerRequired,
    disclaimerText: place?.disclaimerText,
    isRepresentation: resolvedSheet?.isRepresentation,
    altText: place?.name,
  });

  if (!place) return null;

  const fallbackDesc = getPlaceCategoryFallback(place.category, place.type);

  const openWeb = () => {
    const site = openablePlaceWebsite(place.website); if (site) Linking.openURL(site).catch(() => {});
  };

  const openPhone = () => {
    if (place.phone) Linking.openURL(`tel:${place.phone}`).catch(() => {});
  };

  // Honest coordinates only: never fall back to a name-only Google Maps
  // query. A name-only "destination" search silently used the VIEWER's
  // current location as the implicit origin/anchor and frequently failed to
  // resolve (e.g. an idea-style title like "Beach bonfire & music" isn't a
  // geocodable address), producing bogus cross-city directions. If we don't
  // have the real place's coordinates, we don't offer directions.
  const hasRealCoords = place.lat != null && place.lng != null;

  const openMap = () => {
    if (!hasRealCoords) return;
    const url = `https://www.openstreetmap.org/?mlat=${place.lat}&mlon=${place.lng}&zoom=17`;
    Linking.openURL(url).catch(() => {});
  };

  const openDirections = () => {
    if (!hasRealCoords) return;
    reportTap(place.id, place.recommendationId);
    if (Platform.OS === 'web') {
      // Open in a new tab on web — navigating the current tab to
      // maps.google.com blanks the PWA instead of just launching directions.
      // Matches the pattern used by the Roam "Navigate" chip (openInMaps.ts).
      if (typeof window !== 'undefined') {
        window.open(`https://maps.google.com/?q=${place.lat},${place.lng}`, '_blank');
      }
      return;
    }
    // Include the place name alongside the coordinates so Google Maps labels
    // the destination correctly instead of resolving the pin to whatever
    // business happens to be nearest those coordinates (e.g. "BDO ATM").
    const destination = `${place.lat},${place.lng}(${encodeURIComponent(place.name)})`;
    Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${destination}`).catch(() => {});
  };

  // "Already know it" — records an already_known memory-feedback signal for this
  // discovery-served place (drives §7 New-to-Me suppression) AND reports the
  // discovery rank outcome so the interaction closes the impression→outcome loop
  // on the surface it was served from. Optimistic: the confirmation shows on tap
  // and the write is idempotent, so a failure or a repeat both leave it "known".
  const handleAlreadyKnown = () => {
    if (!place || known) return;
    setKnown(true);
    reportTap(place.id, place.recommendationId);
    recordAlreadyKnown(place.id).catch(() => {});
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <Pressable accessible={false} style={styles.backdrop} onPress={onClose} />

      <View style={styles.sheet} onTouchStart={dwell.noteInteraction}>
        {/* Handle */}
        <View style={styles.handle} />

        {/* Image header — category fallback when no real image available */}
        <View style={styles.imageWrap}>
          <DisplayMediaImage
            uri={resolvedSheet?.url ?? null}
            width={0}
            height={SHEET_IMAGE_HEIGHT}
            style={styles.sheetImage}
            resizeMode="cover"
            alt={placeImage.accessibilityLabel ?? place.name}
            fallback={
              <MediaFallback
                icon={<KindTicket label={fallbackDesc.label} onInk />}
                label={fallbackDesc.label}
                bg={brand.ink}
                style={[StyleSheet.absoluteFill, styles.kind]}
              />
            }
            testID="place-sheet-image"
          />
          {/* Image source badge — accuracy pipeline labels; falls back to legacy AI label */}
          {placeImage.sourceLabel !== null ? (
            <ImageSourceBadge
              sourceLabel={placeImage.sourceLabel}
              disclaimerRequired={placeImage.disclaimerRequired}
              disclaimerText={placeImage.disclaimerText}
              placeId={place.id}
              imageUrl={resolvedSheet?.url ?? undefined}
              style={styles.aiLabel}
              testID="place-sheet-image-source-badge"
            />
          ) : resolvedSheet?.isRepresentation ? (
            <AiRepresentationLabel style={styles.aiLabel} testID="place-sheet-ai-label" />
          ) : null}
          {/* Open/closed overlay on image */}
          {liveOpenNow != null && (
            <View
              style={styles.liveOverlay}
              testID={`place-open-now-${place.id}`}
              accessibilityLabel={liveOpenNow ? 'Open now, verified live' : 'Closed now, verified live'}
            >
              <Text style={[styles.liveOverlayText, { color: liveOpenNow ? '#047857' : '#B91C1C' }]}>
                {liveOpenNow ? 'Open now' : 'Closed now'}
              </Text>
            </View>
          )}
        </View>

        {/* Illustrative image disclaimer — shown inline (not hidden behind a tap) per spec:
            "displayed visibly (not hidden behind a tap)" for illustrative_only accuracy status. */}
        {placeImage.sourceLabel === 'illustrative' && placeImage.disclaimerText ? (
          <View
            style={styles.illustrative}
            testID="place-sheet-illustrative-disclaimer"
          >
            <Text style={styles.illustrativeText}>
              {placeImage.disclaimerText}
            </Text>
          </View>
        ) : null}

        {/* Header row: name + type + save + close */}
        <View style={styles.header}>
          <View style={styles.headerWords}>
            <Text accessibilityRole="header" style={[styles.name, place.name.length > 34 && styles.longName]} numberOfLines={6}>{place.name}</Text>
            <View style={styles.typeRow}>
              {/* Specific place type label */}
              {(place.type || place.category) ? (
                <Text style={styles.type}>
                  {capitalize(place.type ?? place.category)}
                </Text>
              ) : null}{listed?.waiting ? <Text style={styles.lastKnownNote}>Waiting to sync</Text> : null}
            </View>
          </View>
          {saveId !== null && <Pressable accessibilityRole="button" accessibilityLabel={saved ? 'Remove place from saved' : 'Save place'}
            style={({ pressed }) => [styles.iconBtn, saved && styles.iconBtnOn, pressed && styles.pressed]}
            onPress={() => {
              if (listed) { void listed.toggle(place).then(ok => { if (ok) reportSave(place.id, place.recommendationId); }); return; } if (itemId === null) return;
              const next = !saved;
              setSaved(next); const ticket = ++saveTicket.current;
              toggleSave('place', itemId, !next)
                .then((nowSaved) => {
                  if (ticket === saveTicket.current) setSaved(nowSaved);
                  // Outcomes follow the API, not the tap: only a CONFIRMED save.
                  if (next && nowSaved) reportSave(place.id, place.recommendationId);
                })
                .catch(() => { if (ticket === saveTicket.current) setSaved(!next); });
            }}
            hitSlop={8} disabled={listed?.busy}
            testID="place-sheet-save"
          >
            <Bookmark size={22} strokeWidth={2.2} color={brand.ink} fill={saved ? brand.ink : 'none'} />
          </Pressable>}
          {hideable ? <HideCardMenu card={hideable} label={`Hide or mute from ${place.name}`} style={styles.iconBtn} tint={brand.ink} /> : null}<Pressable accessibilityRole="button" accessibilityLabel="Close place details" onPress={onClose} style={({ pressed }) => [styles.iconBtn, styles.closeBtn, pressed && styles.pressed]} hitSlop={8}>
            <X size={21} strokeWidth={2.4} color={brand.paper} />
          </Pressable>
        </View>

        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
          onScrollBeginDrag={dwell.noteInteraction}
        >
          {/* Distance + travel time */}
          {distanceKm != null && (
            <View style={styles.infoRow} testID="place-sheet-distance">
              <Navigation size={18} strokeWidth={2.2} color={brand.ink} />
              <Text style={styles.infoText}>
                {distanceKm < 1
                  ? `${Math.round(distanceKm * 1000)} m away`
                  : `${distanceKm.toFixed(1)} km away`}
                {' · '}
                <Text style={styles.travelTime}>{travelTimeLabel(distanceKm)}</Text>
              </Text>
            </View>
          )}

          {/* Address */}
          {place.address && (
            <View style={styles.infoRow}>
              <MapPin size={18} strokeWidth={2.2} color={brand.ink} />
              <Text style={styles.infoText}>{place.address}</Text>
            </View>
          )}

          {/* Rating */}
          {place.rating != null && (
            <View style={styles.infoRow}>
              <Star size={18} strokeWidth={2.2} color={brand.orange} fill={brand.orange} />
              <Text style={styles.infoText}>
                <Text style={styles.strongInfo}>{place.rating.toFixed(1)}</Text>
                <Text> · OSM community rating</Text>
              </Text>
            </View>
          )}

          {/* Opening hours */}
          {place.openingHours && (
            <View style={styles.infoRow}>
              <Clock size={18} strokeWidth={2.2} color={brand.ink} />
              <Text style={styles.infoText} testID="place-detail-listed-hours">
                {listedHoursText(place.openingHours)}
                {liveStatus != null && liveOpenNow == null ? (
                  <Text style={styles.lastKnownNote}>  · {LISTED_HOURS_UNVERIFIED_NOTE}</Text>
                ) : null}
              </Text>
            </View>
          )}

          {/* Map thumbnail area — tap to open */}
          {place.lat != null && place.lng != null && (
            <Pressable accessibilityRole="link" style={({ pressed }) => [styles.mapThumb, pressed && styles.pressed]} onPress={openMap}>
              <MapPinned size={26} strokeWidth={2.1} color={brand.accent} />
              <View>
                <Text style={styles.mapThumbTitle}>View on map</Text>
                <Text style={styles.mapThumbSub}>
                  {place.lat.toFixed(4)}, {place.lng.toFixed(4)}
                </Text>
              </View>
            </Pressable>
          )}

          {/* Description — prefer the place's own description; fall back to
              the Wikidata English description when available and no local one. */}
          {(place.description || wikidataEnrichment?.description) && (
            <View style={styles.section}>
              <Text accessibilityRole="header" style={styles.sectionLabel}>About</Text>
              <Text style={styles.desc}>{place.description ?? wikidataEnrichment?.description}</Text>
            </View>
          )}

          {/* Tags */}
          {place.tags.filter((t) => !isInternalTag(t)).length > 0 && (
            <View style={styles.section}>
              <Text accessibilityRole="header" style={styles.sectionLabel}>Tags</Text>
              <View style={styles.tagRow}>
                {place.tags.filter((t) => !isInternalTag(t)).map((tag) => (
                  <View key={tag} style={styles.tag}>
                    <Text style={styles.tagText}>{capitalize(tag)}</Text>
                  </View>
                ))}
              </View>
            </View>
          )}

          {/* Contact — always shows phone (or "Phone not available") */}
          <View style={styles.section}>
            <Text accessibilityRole="header" style={styles.sectionLabel}>Contact</Text>
            <View style={styles.linkRow}>
              {/* Phone — tappable or "Phone not available" */}
              <Pressable accessibilityRole="link"
                style={styles.linkBtn}
                onPress={place.phone ? openPhone : undefined}
                disabled={!place.phone}
                testID="place-sheet-phone"
              >
                <Phone size={18} strokeWidth={2.2} color={place.phone ? brand.ink : brand.secondary} />
                <Text style={[styles.linkText, !place.phone && styles.linkTextNA]}>
                  {place.phone ?? 'Phone not available'}
                </Text>
              </Pressable>
              {openablePlaceWebsite(place.website) && (
                <Pressable accessibilityRole="link" style={styles.linkBtn} onPress={openWeb}>
                  <Globe size={18} strokeWidth={2.2} color={brand.ink} />
                  <Text style={styles.linkText} numberOfLines={1}>Website</Text>
                </Pressable>
              )}
              {wikidataEnrichment?.wikipediaUrl && (
                <Pressable accessibilityRole="link"
                  style={styles.linkBtn}
                  onPress={() => Linking.openURL(wikidataEnrichment.wikipediaUrl!).catch(() => {})}
                  testID="place-sheet-wikipedia"
                >
                  <Info size={18} strokeWidth={2.2} color={brand.ink} />
                  <Text style={styles.linkText} numberOfLines={1}>Wikipedia</Text>
                </Pressable>
              )}
              {place.wikidataId && (
                <Pressable accessibilityRole="link"
                  style={styles.linkBtn}
                  onPress={() => Linking.openURL(`https://www.wikidata.org/wiki/${place.wikidataId}`).catch(() => {})}
                  testID="place-sheet-wikidata"
                >
                  <Info size={18} strokeWidth={2.2} color={brand.ink} />
                  <Text style={styles.linkText} numberOfLines={1}>Wikidata</Text>
                </Pressable>
              )}
            </View>
          </View>

          {/* "Already know it" — only for discovery-served places (a served
              rank context exists), so the outcome always has a surface to
              attribute to. Feeds §7 New-to-Me novelty suppression. */}
          {rankSurface ? (
            <Pressable
              style={({ pressed }) => [
                styles.alreadyKnownBtn,
                known && styles.alreadyKnownBtnActive,
                !known && pressed && styles.pressed,
              ]}
              onPress={handleAlreadyKnown}
              disabled={known}
              accessibilityRole="button"
              accessibilityLabel={known ? 'Marked as already known' : 'I already know this place'}
              testID="place-sheet-already-known"
            >
              <Check size={18} strokeWidth={2.4} color={brand.ink} />
              <Text style={styles.alreadyKnownText}>
                {known ? 'Marked as known' : 'I already know it'}
              </Text>
            </Pressable>
          ) : null}

          {/* Attribution — events are member-hosted activities, not resolved
              venues, so the OSM attribution (which implies venue data) would
              be misleading. */}
          <Text style={styles.attribution}>
            {place.isCompassEvent
              ? 'Hosted event · not a verified venue'
              : (place.attribution ?? 'Place data © OpenStreetMap contributors (ODbL)')}
          </Text>
        </ScrollView>

        {/* Admin: generate AI header image */}
        {canGenerateHeader && (
          <Pressable accessibilityRole="button"
            style={({ pressed }) => [styles.generateHeaderBtn, pressed && styles.pressed]}
            onPress={() => setGenerateSheetVisible(true)}
            testID="place-sheet-generate-header-btn"
          >
            <Sparkles size={18} strokeWidth={2.2} color={brand.ink} />
            <Text style={styles.generateHeaderText}>Generate header image</Text>
          </Pressable>
        )}

        {/* Canonical rows have a full place page (living surface + Quick Signal
            capture) — the sheet was a dead end without this. */}
        {place.canonicalPlaceId ? (
          <Pressable
            testID="place-sheet-open-full"
            accessibilityRole="button"
            accessibilityLabel="Open the full place page with live signals"
            style={({ pressed }) => [styles.openPlaceBtn, pressed && styles.pressed]}
            onPress={() => {
              reportTap(place.id, place.recommendationId);
              closeThenNavigate(onClose, `/place/${place.canonicalPlaceId}`);
            }}
          >
            <Radio size={20} strokeWidth={2.2} color={brand.paper} />
            <Text style={styles.openPlaceText}>Open place page · live signals</Text>
          </Pressable>
        ) : null}

        {/* Footer actions */}
        <View style={[styles.footer, { paddingBottom: plainInset }]}>
          {hasRealCoords ? (
            <Pressable accessibilityRole="link" style={({ pressed }) => [styles.wishlistBtn, pressed && styles.pressed]} onPress={openDirections} testID="place-sheet-directions">
              <Navigation size={17} strokeWidth={2.4} color={brand.ink} />
              <Text style={styles.wishlistText}>Directions</Text>
            </Pressable>
          ) : null}
          {saveId !== null && <Pressable accessibilityRole="button"
            style={({ pressed }) => [styles.wishlistBtn, pressed && styles.pressed]}
            onPress={() => setPickerVisible(true)}
          >
            <ListPlus size={18} strokeWidth={2.4} color={brand.ink} />
            <Text style={styles.wishlistText}>Save to Trip</Text>
          </Pressable>}
          {onAddToPlan ? <Pressable accessibilityRole="button" style={({ pressed }) => [styles.addBtn, pressed && styles.pressed]} onPress={() => onAddToPlan(place)}>
            <Plus size={19} strokeWidth={2.5} color={brand.ink} />
            <Text style={styles.addText}>Plan</Text>
          </Pressable> : null}
        </View>
      </View>

      <TripWishlistPicker
        place={place}
        visible={pickerVisible}
        onClose={() => setPickerVisible(false)}
        onSaved={() => {
          setPickerVisible(false);
          // The picker only calls onSaved after the API accepted the add.
          reportSave(place.id, place.recommendationId);
        }}
      />

      {canGenerateHeader && (
        <GenerateHeaderSheet
          visible={generateSheetVisible}
          entityType="place"
          entityId={place.id}
          onDismiss={() => setGenerateSheetVisible(false)}
          onAccepted={(url) => {
            setLocalAiHeaderUrl(url);
            setGenerateSheetVisible(false);
          }}
        />
      )}
    </Modal>
  );
}

function capitalize(s: string) {
  // Internal category/tag values can arrive as snake_case or camelCase
  // (e.g. "traveler_pick", "hiddenGem") — always render Title Case words,
  // never the raw internal token.
  return s
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(' ')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

/** Raw OpenStreetMap node/way/relation IDs (e.g. "osm:node/123") are internal
 * data and must never be shown to users — filter them out of the tags list. */
function isInternalTag(tag: string): boolean {
  return /^osm[:/]/i.test(tag);
}

const styles = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(20,20,22,0.6)' },
  sheet: {
    position: 'absolute', bottom: 0, maxHeight: '90%',
    width: '100%', maxWidth: 720, alignSelf: 'center', // on a wide window as wide as the page behind it
    backgroundColor: brand.paper, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, overflow: 'hidden',
    ...shadow.float,
  },
  handle: { width: 40, height: 5, borderRadius: 3, backgroundColor: brand.line, alignSelf: 'center', marginTop: 10, marginBottom: 10 },

  // ── Image ─────────────────────────────────────────────────────────────────
  imageWrap: { width: '100%', height: SHEET_IMAGE_HEIGHT, overflow: 'hidden', position: 'relative' },
  aiLabel: { position: 'absolute', bottom: 12, left: 16 },
  sheetImage: { width: '100%' as any, height: SHEET_IMAGE_HEIGHT },
  kind: { alignItems: 'flex-start', justifyContent: 'flex-end', paddingHorizontal: 14, paddingBottom: 20, gap: 10 },
  liveOverlay: { position: 'absolute', top: 12, left: 16, minHeight: 34, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 17, backgroundColor: brand.paper },
  liveOverlayText: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2 },
  illustrative: { backgroundColor: brand.tint, paddingHorizontal: 20, paddingVertical: 10 },
  illustrativeText: { fontSize: 14, lineHeight: 19, letterSpacing: -0.2, color: brand.ink },

  // ── Header ────────────────────────────────────────────────────────────────
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 4, paddingLeft: 20, paddingRight: 14, paddingTop: 16, paddingBottom: 10 },
  headerWords: { flex: 1, minWidth: 0, paddingTop: 4, paddingRight: 6 },
  name: { ...voice.section, fontSize: 25, lineHeight: 28, color: brand.ink },
  longName: { fontSize: 21, lineHeight: 25 },
  type: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.3, color: brand.secondary },
  typeRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, marginTop: 4 },
  lastKnownNote: { fontSize: 14, lineHeight: 19, color: brand.secondary },
  iconBtn: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center' },
  iconBtnOn: { backgroundColor: brand.orange },
  closeBtn: { backgroundColor: brand.ink },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24, gap: 14 },
  infoRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 11 },
  infoText: { flex: 1, fontSize: 16, lineHeight: 21, letterSpacing: -0.3, color: brand.secondary },
  strongInfo: { fontWeight: '700', color: brand.ink },
  travelTime: { color: brand.ink, fontWeight: '700' },
  mapThumb: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: brand.ink, borderRadius: corner.ticket, paddingHorizontal: 18, paddingVertical: 16 },
  mapThumbTitle: { ...voice.button, fontSize: 17, color: brand.paper },
  mapThumbSub: { ...voice.print, fontSize: 14, lineHeight: 18, color: brand.onInk, marginTop: 1 },
  section: { gap: 8, marginTop: 8 },
  sectionLabel: { ...voice.card, color: brand.ink },
  desc: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
  tagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tag: { minHeight: 34, justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 6, borderRadius: 17, backgroundColor: brand.soft },
  tagText: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  linkRow: { gap: 0 },
  linkBtn: { flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 46, paddingVertical: 8 },
  linkText: { flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  linkTextNA: { fontWeight: '400', color: brand.secondary },
  attribution: { fontSize: 13, lineHeight: 18, letterSpacing: -0.1, color: brand.secondary, marginTop: 8 },
  alreadyKnownBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', marginTop: 6, minHeight: 46, paddingHorizontal: 18, paddingVertical: 10, borderRadius: 23, backgroundColor: brand.soft },
  alreadyKnownBtnActive: { backgroundColor: brand.tint },
  alreadyKnownText: { ...voice.button, fontSize: 15, flexShrink: 1, color: brand.ink },

  // ── Actions ───────────────────────────────────────────────────────────────
  generateHeaderBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, marginHorizontal: 16, marginTop: 10, minHeight: 50, borderRadius: 25, paddingHorizontal: 20, paddingVertical: 12, backgroundColor: brand.tint },
  generateHeaderText: { ...voice.button, flexShrink: 1, color: brand.ink },
  openPlaceBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, marginHorizontal: 16, marginTop: 10, minHeight: 52, borderRadius: 26, paddingHorizontal: 20, paddingVertical: 13, backgroundColor: brand.ink },
  openPlaceText: { ...voice.button, flexShrink: 1, color: brand.paper },
  // Three buttons with large words do not fit beside each other: they take the next line.
  footer: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, paddingTop: 10 },
  wishlistBtn: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, minHeight: 52, borderRadius: 26, paddingHorizontal: 9, paddingVertical: 13, backgroundColor: brand.soft },
  wishlistText: { ...voice.button, fontSize: 14.5, flexShrink: 1, color: brand.ink },
  addBtn: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, minHeight: 52, borderRadius: 26, paddingHorizontal: 13, paddingVertical: 13, backgroundColor: brand.orange },
  addText: { ...voice.button, flexShrink: 1, color: brand.ink },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
});

export default PlaceDetailSheet;
