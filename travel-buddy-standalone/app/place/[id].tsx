/**
 * Place detail screen — /place/[id]
 *
 * Two rendering paths:
 *
 * 1. Canonical places (external_places_enabled flag ON, canonical UUID):
 *    Fetches the canonical place envelope from the API and renders its photograph and name, PlaceCard
 *    plus the standard MapEntityActionRow and a report button.
 *
 * 2. Discovery places (OSM / db-style IDs from the map layer):
 *    getCanonicalPlace returns null for non-canonical IDs. The caller encodes
 *    the DiscoveryPlace payload as `placeJson` in the URL so this screen can
 *    render a full detail view without a second network round-trip.
 *    Falls back to "Place not available" only when neither source has data.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet, Linking } from 'react-native';
import { useFocusEffect, useLocalSearchParams, Stack } from 'expo-router';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { getMentionPlace } from '../../src/services/tagging.ts';
import { loadSavedPlaces } from '../../src/services/savedPlaces.ts';
import { needsSavedPreview, savedPlacePreview } from '../../src/lib/savedPlaceDestination.ts';
import { NavigationRouteContext } from '@react-navigation/native';
import { firstParam, singleQueryText } from '../../src/lib/routeParams.ts';
import { Flag, MapPin, MapPinOff, Globe, Phone, Bookmark, Navigation, Clock } from 'lucide-react-native';
import { brand, voice } from '../../src/theme/brand.ts';
import { getCanonicalPlace, getPlaceLiving } from '../../src/services/places';
import { useFeatureFlags } from '../../src/context/FeatureFlagsContext';
import { PlaceCard } from '../../src/components/place/PlaceCard';
import { PlaceInfoSection } from '../../src/components/place/PlaceInfoSection';
import { PlaceReportSheet } from '../../src/components/PlaceReportSheet';
import { MapEntityActionRow } from '../../src/components/map/MapEntityActionRow';
import { DetailRow, Facts, FootButton, PhotoButton, PhotoPage, PhotoPageLoading, PillButton, Section, TicketCard, Words, type Fact } from '../../src/components/place/PhotoPage';
import { PhotoWords } from '../../src/components/place/PhotoWords';
import { placePicture } from '../../src/components/place/placePicture'; import { CachedImage } from '../../src/components/CachedImage'; import { kindInWords, placeLine } from '../../src/components/place/placeWords';
import { AiRepresentationLabel } from '../../src/components/visuals/AiRepresentationLabel';
import { AppHeader } from '../../src/components/ui/AppHeader'; import { EmptyState } from '../../src/components/ui/EmptyState'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton';
import { openDirectionsTo } from '../../src/lib/maps';
import { TripWishlistPicker } from '../../src/components/discovery/TripWishlistPicker';
import { checkSaved, toggleSave } from '../../src/services/collections'; import { bookmarkPlaceId } from '../../src/lib/tripPlaceId.ts'; import { useMapPlaceBookmark } from '../../src/hooks/useMapPlaceBookmark.ts';
import { freshToken as freshApiToken } from '../../src/services/apiToken';
import { getPlaceLiveStatus } from '../../src/services/discovery'; import { listedHoursText, LISTED_HOURS_UNVERIFIED_NOTE } from '../../src/features/discovery/listedHours';
import { ReviewsSection } from '../../src/components/ReviewsSection';
import { WorthItVoteRow } from '../../src/components/WorthItVoteRow';
import { useSession } from '../../src/context/SessionContext'; import { openablePlaceWebsite } from '../../src/lib/placeWebsite.ts';
import { LivingDestinationPage } from '../../src/components/place/living/LivingDestinationPage';
import { RequestAViewPrompt } from '../../src/features/media/components/RequestAViewPrompt'; import { PlaceLivePanel } from '../../src/features/live/PlaceLivePanel';
import type { CanonicalPlace } from '../../src/types/canonicalPlace';
import type { MapEntity } from '../../src/types/mapTypes';
import type { DiscoveryPlace, PlaceLiveStatus } from '../../src/services/discovery';
import type { PlaceLivingResponse } from '../../src/types/placeLiving';

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Build a synthetic MapEntity from the canonical place envelope so
 * MapEntityActionRow can render Save · Directions · Add to Trip · Share.
 */
function buildMapEntity(place: CanonicalPlace): MapEntity {
  return {
    id:   place.id,
    type: 'places',
    lat:  place.coordinates.lat,
    lng:  place.coordinates.lng,
    payload: {
      id:       place.id,
      name:     place.name,
      category: place.category,
      address:  place.address,
      city:     place.city,
      lat:      place.coordinates.lat,
      lng:      place.coordinates.lng,
      rating:   place.rating ?? null,
    },
    detailRoute: place.detailRoute,
    actionCapabilities: ['save', 'directions', 'add_to_trip', 'share'],
  };
}

// Map sends either its public canonical ID or the discovery row ID. A link
// cannot supply a different row for live lookups, saves or trip additions.
function parsePlaceJson(id: string | null, raw: string | null | undefined): DiscoveryPlace | null {
  if (!id || !raw) return null;
  try {
    // Older links can still carry the entire encoded JSON object. Never
    // decode the contents of already parsed query text.
    const json = raw.trimStart().startsWith('{') ? raw : decodeURIComponent(raw);
    const p: Partial<DiscoveryPlace> | null = JSON.parse(json);
    if (!p || typeof p.id !== 'string' || !p.id.trim() || (p.canonicalPlaceId ?? p.id) !== id
      || typeof p.name !== 'string' || !p.name.trim() || typeof p.category !== 'string'
      || !Array.isArray(p.tags) || !p.tags.every(tag => typeof tag === 'string')) return null;
    if ([p.type, p.address, p.description, p.openingHours, p.website, p.phone]
      .some(v => v != null && typeof v !== 'string')) return null;
    if ((p.lat != null && (!Number.isFinite(p.lat) || Math.abs(p.lat) > 90))
      || (p.lng != null && (!Number.isFinite(p.lng) || Math.abs(p.lng) > 180))
      || (p.rating != null && !Number.isFinite(p.rating))) return null;
    return p as DiscoveryPlace;
  } catch {
    return null;
  }
}

const goBack = () => returnToPreviousScreen('/(tabs)/discovery');

/** Kilometres as they are said: "350 m", "2.4 km", "18 km". */
const howFar = (km: number) => km < 1 ? `${Math.max(10, Math.round(km * 100) * 10)} m` : km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km).toLocaleString()} km`;

// ── Discovery-place fallback view ─────────────────────────────────────────────

function DiscoveryFallback({ place, savedPreview = false, city = null }: { place: DiscoveryPlace; savedPreview?: boolean; city?: string | null }) {
  const saveId = savedPreview ? null : bookmarkPlaceId(place.id), listed = useMapPlaceBookmark(saveId), itemId = listed ? null : saveId; /* collections refuse an id of the map data */ const [itemSaved, setSaved] = useState(false); const saved = listed?.saved ?? itemSaved;
  const [pickerVisible, setPickerVisible] = useState(false);
  const [liveStatus, setLiveStatus] = useState<PlaceLiveStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSaved(false);
    if (itemId === null) return;
    checkSaved('place', itemId)
      .then(({ saved: s, ok }) => { if (!cancelled && ok !== false) setSaved(s); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [itemId]);

  useEffect(() => {
    setLiveStatus(null);
    // A private device save is not a public map result. Do not automatically
    // send its label or coordinates to the live-status endpoint.
    if (savedPreview) return;
    let cancelled = false;
    getPlaceLiveStatus(place.name, { lat: place.lat, lng: place.lng }) // lead ruling D-67: the place's own coordinates
      .then((ls) => { if (!cancelled) setLiveStatus(ls); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [place.id, place.name, place.lat, place.lng, savedPreview]);

  const liveOpenNow: boolean | null =
    liveStatus?.available && typeof liveStatus.openNow === 'boolean'
      ? liveStatus.openNow
      : null;

  const openMap = () => {
    if (place.lat != null && place.lng != null) {
      Linking.openURL(
        `https://www.openstreetmap.org/?mlat=${place.lat}&mlon=${place.lng}&zoom=17`,
      ).catch(() => {});
    } else {
      const q = encodeURIComponent(place.name + (place.address ? ` ${place.address}` : ''));
      Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${q}`).catch(() => {});
    }
  };

  const openDirections = () => {
    if (place.lat != null && place.lng != null) {
      Linking.openURL(
        `https://www.google.com/maps/dir/?api=1&destination=${place.lat},${place.lng}`,
      ).catch(() => {});
    } else {
      Linking.openURL(
        `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(place.name)}`,
      ).catch(() => {});
    }
  };

  const website = openablePlaceWebsite(place.website);
  const facts: Fact[] = [];
  if (liveOpenNow != null) facts.push({ value: liveOpenNow ? 'Open' : 'Closed', label: 'right now' });
  // As measured where the place was found, never from where the reader of a link stands.
  if (!savedPreview && typeof place.distanceKm === 'number' && Number.isFinite(place.distanceKm) && place.distanceKm >= 0) facts.push({ value: howFar(place.distanceKm), label: 'from your search' });
  if (place.rating != null) facts.push({ value: place.rating.toFixed(1), label: 'OSM community rating' });

  return (
    <>
      <PhotoPage
        name={place.name}
        city={city}
        mark={MapPin}
        below={<PhotoWords line={placeLine({ category: place.type || place.category, neighborhood: place.neighborhood })} city={city} />}
        onBack={goBack}
        buttons={savedPreview ? null : (
          <PhotoButton icon={Bookmark} on={saved} label={saved ? 'Remove place from saved' : 'Save place'}
            onPress={() => {
              if (listed) { void listed.toggle(place); return; } if (itemId === null) return;
              const next = !saved; setSaved(next);
              toggleSave('place', itemId, !next)
                .then(setSaved)
                .catch(() => setSaved((s) => !s));
            }} />
        )}
        foot={(
          <>
            <FootButton tone="soft" label="Save to Trip" onPress={() => setPickerVisible(true)} />
            <FootButton role="link" icon={Navigation} label="Directions" onPress={openDirections} />
          </>
        )}
      >
        <Facts facts={facts} />
        {listed?.waiting ? <View style={ps.note}><Text style={ps.small}>Waiting to sync</Text></View> : null}

        {place.description ? <Section title="About"><Words>{place.description}</Words></Section> : null}

        {place.address || place.openingHours || website || place.phone ? (
          <Section title="Before you go">
            {place.openingHours ? (
              <DetailRow icon={Clock}>
                <Text style={ps.strong} testID="place-fallback-listed-hours">
                  {listedHoursText(place.openingHours)}
                  {liveStatus != null && liveOpenNow == null ? (
                    <Text style={ps.small}>  · {LISTED_HOURS_UNVERIFIED_NOTE}</Text>
                  ) : null}
                </Text>
              </DetailRow>
            ) : null}
            {place.address ? <DetailRow icon={MapPin} title={place.address} /> : null}
            {website ? <DetailRow role="link" icon={Globe} title="Website" onPress={() => Linking.openURL(website).catch(() => {})} /> : null}
            {place.phone ? <DetailRow role="link" icon={Phone} title={place.phone} onPress={() => Linking.openURL(`tel:${place.phone}`).catch(() => {})} /> : null}
          </Section>
        ) : null}

        {place.lat != null && place.lng != null ? (
          <Section>
            <TicketCard dark role="link" icon={MapPin} title="View on map" note={`${place.lat.toFixed(4)}, ${place.lng.toFixed(4)}`} onPress={openMap} />
          </Section>
        ) : null}

        {place.tags.length > 0 ? (
          <Section title="Tags"><Words quiet>{place.tags.map((tag) => kindInWords(tag) ?? tag).join(', ')}</Words></Section>
        ) : null}

        <Section><Text style={ps.small}>Place data © OpenStreetMap contributors (ODbL)</Text></Section>
      </PhotoPage>

      <TripWishlistPicker
        place={place}
        visible={pickerVisible}
        onClose={() => setPickerVisible(false)}
        onSaved={() => setPickerVisible(false)}
      />
    </>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

export default function PlaceDetailScreen() {
  const params = useLocalSearchParams<{ id: string; placeJson?: string; city?: string; savedPlaceId?: string; mention?: string }>();
  if (params.mention !== undefined) {
    if (params.mention !== '1' || typeof params.id !== 'string' || !params.id ||
        params.savedPlaceId !== undefined || params.placeJson !== undefined) return <PlaceUnavailable />;
    return <ScopedPlaceDetail id={params.id} source="mention" />;
  }
  if (params.savedPlaceId !== undefined) {
    // A library link conveys identifiers only. Never fall back to map JSON
    // after a failed or refused read, even if the link supplies both.
    const { id, savedPlaceId } = params;
    if (typeof id !== 'string' || typeof savedPlaceId !== 'string' || !id || !savedPlaceId) return <PlaceUnavailable />;
    return <ScopedPlaceDetail id={id} source="library" raw={savedPlaceId} />;
  }
  return <PlacePage params={params} />;
}

type ScopedPlace = { id: string; source: 'mention'; raw?: never } | { id: string; source: 'library'; raw: string | null };

function ScopedPlaceDetail(props: ScopedPlace) {
  const [attempt, setAttempt] = useState(0);
  const scope = usePrivateSurfaceKey();
  const { isAuthed, userId } = useSession();
  if (!isAuthed || !userId) return <PlaceUnavailable />;
  return <ScopedPlaceRead key={JSON.stringify([scope, userId, props.source, props.id, props.raw, attempt])} retry={() => setAttempt(n => n + 1)} {...props} />;
}

function ScopedPlaceRead({ id, raw, source, retry }: ScopedPlace & { retry: () => void }) {
  const [place, setPlace] = useState<DiscoveryPlace | null>();
  usePrivateFocusEffect(useCallback(() => {
    const controller = new AbortController();
    setPlace(undefined);
    const read = source === 'mention' ? getMentionPlace(id, controller.signal) :
      loadSavedPlaces().then(result => savedPlacePreview(id, raw, result.places));
    void read.catch(() => null).then(result => {
      if (!controller.signal.aborted) setPlace(result);
    });
    return () => { controller.abort(); setPlace(undefined); };
  }, [id, raw, source]));
  if (place === null) return <PlaceUnavailable retry={source === 'mention' ? retry : undefined} />;
  return (
    <>
      <Stack.Screen options={{ title: source === 'mention' ? 'Place' : 'Saved place', headerShown: false }} />
      {place ? <DiscoveryFallback place={place} savedPreview /> : <PhotoPageLoading onBack={goBack} />}
    </>
  );
}

function PlacePage({ params }: { params: { id: string; placeJson?: string; city?: string } }) {
  const id = firstParam(params.id);
  const city = firstParam(params.city);

  const { isEnabled: isFlagEnabled, isLivePlacesEnabled } = useFeatureFlags();
  const { isAuthed } = useSession();

  // undefined = loading, null = not found / flag off
  const [canonicalPlace, setCanonicalPlace] = useState<CanonicalPlace | null | undefined>(undefined);
  // undefined = loading, null = not available (living endpoint not accessible)
  const [living, setLiving] = useState<PlaceLivingResponse | null | undefined>(undefined);
  const [reportOpen, setReportOpen] = useState(false); const [lostPicture, setLostPicture] = useState<string | null>(null);

  // Parse discovery-place fallback from URL param (set by map/index.tsx placeEntities).
  const route = React.useContext(NavigationRouteContext)?.params;
  const discoveryPlace = React.useMemo(() => parsePlaceJson(
    typeof params.id === 'string' ? id : null, singleQueryText(route, 'placeJson', params.placeJson),
  ), [route, id, params.id, params.placeJson]);

  useFocusEffect(useCallback(() => {
    // When external_places_enabled flag is off, skip the canonical fetch entirely
    // and fall through to the discovery fallback — fail-soft, no crash.
    if (!id || !isFlagEnabled('external_places_enabled')) {
      setCanonicalPlace(null);
      setLiving(null);
      return;
    }
    // Canonical discovery remains independent; the experiential living page
    // requires the reversible Live Places master switch.
    let current = true;
    void Promise.all([
      getCanonicalPlace(id, undefined, true),
      isLivePlacesEnabled('live_places_enabled') ? getPlaceLiving(id) : Promise.resolve(null),
    ]).then(([place, livingData]) => {
      if (!current) return;
      setCanonicalPlace(place);
      setLiving(livingData);
    });
    return () => { current = false; };
  }, [id, isFlagEnabled, isLivePlacesEnabled]));

  // ── Place engagement signal — write a place_view rank event on mount ─────────
  // Fire-and-forget: failures are non-fatal. A missed signal never blocks the UI.
  // Only fires when the viewer is authenticated and the route param is a
  // UUID-style canonical place id (non-canonical discovery IDs are OSM slugs).
  useEffect(() => {
    if (!isAuthed || !id) return;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    if (!isUuid) return;
    const write = async () => {
      try {
        const base = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
        if (!base) return;
        const token = await freshApiToken();
        if (!token) return;
        await fetch(`${base}/api/rank-events`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ event_type: 'place_view', entity_type: 'place', entity_id: id }),
        });
      } catch {
        /* non-fatal — signal missed, screen unaffected */
      }
    };
    void write();
  }, [isAuthed, id]);

  // ── Loading ─────────────────────────────────────────────────────────────────
  if (canonicalPlace === undefined || living === undefined) {
    return (
      <>
        <Stack.Screen options={{ title: 'Place', headerShown: false }} />
        <PhotoPageLoading onBack={goBack} />
      </>
    );
  }

  // ── Canonical place — Living Destination Page ────────────────────────────────
  // When the living endpoint returns data, render the full LivingDestinationPage.
  // Falls back to the classic PlaceCard layout when living is null (e.g. network
  // error, endpoint unavailable, or non-UUID place ID).
  if (canonicalPlace !== null && living !== null) {
    return (
      <>
        <Stack.Screen options={{ title: canonicalPlace.name, headerShown: false }} />
        <LivingDestinationPage
          place={canonicalPlace}
          living={living}
          placeDaysEnabled={isLivePlacesEnabled('place_days_enabled')}
          onReport={() => setReportOpen(true)}
        />
        <PlaceReportSheet
          visible={reportOpen}
          onClose={() => setReportOpen(false)}
          placeId={canonicalPlace.id}
          placeName={canonicalPlace.name}
        />
      </>
    );
  }

  // ── Canonical place — classic fallback layout ────────────────────────────────
  // Living endpoint unavailable (null): render existing PlaceCard view.
  if (canonicalPlace !== null) {
    const entity = buildMapEntity(canonicalPlace), picture = placePicture(canonicalPlace), generated = picture?.isRepresentation === true, gone = generated && lostPicture === picture.url;
    const { lat, lng } = canonicalPlace.coordinates;
    return (
      <>
        <Stack.Screen options={{ title: canonicalPlace.name, headerShown: false }} />
        <PhotoPage
          name={canonicalPlace.name}
          photo={generated ? undefined : picture?.url} // a generated picture is drawn here, so that its label goes when it does not load
          pictures={generated ? width => (gone ? null : <CachedImage source={{ uri: picture.url }} thumbnailWidth={Math.min(1400, width * 2)} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setLostPicture(picture.url)} />) : undefined}
          city={canonicalPlace.city}
          mark={MapPin}
          above={generated && !gone ? <AiRepresentationLabel testID="canonical-place-ai-label" style={ps.generated} /> : undefined}
          below={<PhotoWords line={placeLine(canonicalPlace)} city={picture ? null : canonicalPlace.city} />}
          onBack={goBack}
          foot={lat != null && lng != null ? <FootButton icon={Navigation} label="Get Directions" onPress={() => openDirectionsTo(lat, lng)} /> : undefined}
        >
          <PlaceCard place={canonicalPlace} />
          {/* Supplemental section: full opening hours + provisional disclaimer.
              PlaceCard already shows phone, website, and address. */}
          <PlaceInfoSection place={canonicalPlace} supplemental /><PlaceLivePanel placeId={canonicalPlace.id} neighborhood={canonicalPlace.neighborhood} />{/* TM-live WP-11: decision, live state, typical, pulse, session */}
          <Section title="Keep it or pass it on"><MapEntityActionRow entity={entity} /></Section>
          {/* Media v2 Phase 10 (§19): Request-a-View when visual coverage is
              stale. ADDITIVE + flag-gated (media_request_a_view_enabled) —
              renders nothing until the capability is enabled. */}
          <View style={ps.column}><RequestAViewPrompt placeId={canonicalPlace.id} city={city} /></View>
          <PlaceRecapsSection placeId={canonicalPlace.id} enabled={isLivePlacesEnabled('place_recaps_enabled')} />{/* HM-F19; then Worth-It / Skip-It voting */}
          <Section><WorthItVoteRow entityId={canonicalPlace.id} entityType="place" /></Section>

          {/* Reviews */}
          <Section>
            <ReviewsSection
              entityType="place"
              entityId={canonicalPlace.id}
              entityName={canonicalPlace.name}
              canReview={isAuthed}
            />
          </Section>

          <Section><PillButton icon={Flag} label="Report a problem with this place" testID="place-detail-report-btn" onPress={() => setReportOpen(true)} /></Section>
        </PhotoPage>
        <PlaceReportSheet
          visible={reportOpen}
          onClose={() => setReportOpen(false)}
          placeId={canonicalPlace.id}
          placeName={canonicalPlace.name}
        />
      </>
    );
  }

  // ── Discovery-place fallback ────────────────────────────────────────────────
  // getCanonicalPlace returned null (non-canonical ID or flag off).
  // Render from the placeJson payload passed by map/index.tsx.
  if (discoveryPlace) {
    return (
      <>
        <Stack.Screen options={{ title: discoveryPlace.name, headerShown: false }} />
        <DiscoveryFallback place={discoveryPlace} city={city} />
      </>
    );
  }

  return needsSavedPreview(id) ? <ScopedPlaceDetail id={id} source="library" raw={null} /> : <PlaceUnavailable />;
}

function PlaceUnavailable({ retry }: { retry?: () => void }) {
  return (
    <View style={ps.page}>
      <Stack.Screen options={{ title: 'Place', headerShown: false }} />
      <AppHeader variant="detail" quiet title="Place" onBack={goBack} />
      <View style={ps.middle}>
        <EmptyState icon={MapPinOff} title="Place not available" description="This place can't be shown right now."
          primaryAction={retry ? { label: 'Try again', onPress: retry } : undefined} />
      </View>
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const ps = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  generated: { backgroundColor: brand.paper, minHeight: 28, paddingHorizontal: 12 },
  middle: { flex: 1, justifyContent: 'center', paddingBottom: 64 },
  column: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20 },
  note: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 12 },
  strong: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  small: { ...voice.print, fontSize: 14, lineHeight: 19, color: brand.secondary },
});

// Testing mode WP-07 (HM-F19): your recaps of this place. Imported at the TAIL; ESM hoists it.
import { PlaceRecapsSection } from '../../src/features/placeRecaps/PlaceRecapsSection.tsx';
