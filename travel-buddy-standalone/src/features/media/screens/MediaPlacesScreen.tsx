/**
 * MediaPlacesScreen — the PLACES lens (spec §5/§13/§14).
 *
 * Visual reality organized around canonical Places. The lens overview lists the
 * neighbourhood/place entry points around the viewer (sourced from the World
 * projection's city visual state). Selecting one loads its Place Current View
 * (§13) — the current-picture badge, the perspective mosaic (Street · Entrance
 * · Rooftops …), and, in Time mode, the observed-vs-forecast rail (§17).
 *
 * Everything degrades cleanly while /media/places/:id is landing in the parallel
 * backend PR (a 404 → empty state, never a crash). Map mode is the one Media
 * Map (census-media §19): the lens's places positioned by the canonical Map.
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { COMPASS_UNAVAILABLE_NOTICE, createPressGuard, placeCompassHandoff, type MediaCompassHandoff } from '../state/compassHandoff.ts';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { ChevronLeft, MapPin, Compass, ChevronRight, Camera } from 'lucide-react-native';
import { color, radius, space } from '../../../theme/tokens.ts';
import type { PresentationMode, CityVisualZone } from '../types/mediaContext.ts';
import type { PlaceCurrentView } from '../types/perspective.ts';
import type { MediaProjection } from '../types/media.ts';
import { isPlaceViewEmpty } from '../services/mediaProjection.ts';
import { placeViewOffline, mediaMapOffline } from '../../../services/media/mediaOffline.ts'; // §39 offline place view; the map's clusters + covers (census-media §29)
import { CurrentPictureBadge } from '../components/CurrentPictureBadge.tsx';
import { IntelligenceStrip } from '../components/IntelligenceStrip.tsx';
import { PerspectiveMosaic } from '../components/PerspectiveMosaic.tsx';
import { LensStateView } from '../components/LensStateView.tsx';
import { relativeAgeLabel } from '../state/freshness.ts';
import { zoneStateLabel } from '../state/cityPulse.ts';
import type { MediaMapCluster } from '../state/mediaMapStore.ts';
import { MediaMapScreen } from './MediaMapScreen.tsx';
import { MediaTimelineScreen } from './MediaTimelineScreen.tsx';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MediaPlacesScreenProps {
  mode: PresentationMode;
  /** Neighbourhood/place entry points, from the World projection. */
  zones: CityVisualZone[]; /** How the reading of the World behind the zones went. */ world?: 'loading' | 'unread' | 'read'; onReload?: () => void;
  onOpenMedia?: (media: MediaProjection) => void;
  /**
   * §14 contextual open: tapping a perspective hands the whole Place Current
   * View so the viewer can navigate the place's OTHER perspectives (the entry-
   * context collection), not a global feed. Preferred over onOpenMedia when set.
   */
  onOpenPerspective?: (args: { media: MediaProjection; view: PlaceCurrentView }) => void;
  onAskCompass?: (placeId: string) => void;
  /** Preferred over onAskCompass: carries a prompt built from the live, visible place (nothing else). */
  onCompassHandoff?: (handoff: MediaCompassHandoff) => void;
  /** Map mode: coarse city scope and viewport centre (census-media §19). */
  city?: string | null;
  center?: { lat: number; lng: number } | null;
  /** §14 Map entry context from a selected place's map cluster. */
  onOpenCluster?: (cluster: MediaMapCluster) => void;
  /** §4 Media Contribution: add your own current view of a canonical place. */
  onContribute?: (placeId: string) => void;
}

export function MediaPlacesScreen({
  mode,
  zones,
  onOpenMedia,
  onOpenPerspective,
  onAskCompass,
  onCompassHandoff,
  city = null,
  center = null,
  onOpenCluster,
  onContribute, world = 'read', onReload,
}: MediaPlacesScreenProps) {
  const [selected, setSelected] = useState<{ id: string; name: string } | null>(null);

  if (selected) {
    return (
      <PlaceDetail
        placeId={selected.id}
        placeName={selected.name}
        mode={mode}
        onBack={() => setSelected(null)}
        onOpenMedia={onOpenMedia}
        onOpenPerspective={onOpenPerspective}
        onAskCompass={onAskCompass}
        onCompassHandoff={onCompassHandoff}
        city={city}
        center={center}
        onOpenCluster={onOpenCluster}
        onContribute={onContribute}
      />
    );
  }

  if (mode === 'map') {
    // PLACES → Map: the lens's places on the one Media Map. Opening a cluster
    // SELECTS that place in this lens (its current view), rather than leaving it.
    return (
      <MediaMapScreen
        city={city}
        center={center}
        title="Places"
        onOpenCluster={(c) => setSelected({ id: c.placeId, name: c.label })}
      />
    );
  }

  if (zones.length === 0) {
    return (
      <LensStateView
        status={world === 'loading' ? 'loading' : world === 'unread' ? 'error' : 'empty'} onRetry={world === 'unread' ? onReload : undefined}
        title={world === 'unread' ? undefined : 'No places around you yet'}
        message={world === 'unread' ? undefined : "Places show up here once there is something to see near you."}
      />
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false}>
      <Text style={styles.intro}>Places around you — tap one to see its current picture.</Text>
      {zones.map((z) => (
        <Pressable
          key={z.id}
          style={({ pressed }) => [styles.placeRow, pressed && styles.pressed]}
          onPress={() => setSelected({ id: z.id, name: z.name })}
          accessibilityRole="button"
          accessibilityLabel={`Open ${z.name}`} accessibilityValue={spokenValue([zoneSubtitle(z), z.uncertaintyLabel].filter(Boolean).join(', '))}
        >
          <MapPin size={18} color={color.onInkMute} strokeWidth={2} />
          <View style={{ flex: 1 }}>
            <Text style={styles.placeName}>{z.name}</Text>
            <Text style={styles.placeState}>{zoneSubtitle(z)}</Text><ZoneUncertainty zone={z} />
          </View>
          <ChevronRight size={18} color={color.faint} strokeWidth={2} />
        </Pressable>
      ))}
    </ScrollView>
  );
}

function PlaceDetail({
  placeId,
  placeName,
  mode,
  onBack,
  onOpenMedia,
  onOpenPerspective,
  onAskCompass,
  onCompassHandoff,
  city,
  center,
  onOpenCluster,
  onContribute,
}: {
  placeId: string;
  placeName: string;
  mode: PresentationMode;
  onBack: () => void;
  onOpenMedia?: (media: MediaProjection) => void;
  onOpenPerspective?: (args: { media: MediaProjection; view: PlaceCurrentView }) => void;
  onAskCompass?: (placeId: string) => void;
  onCompassHandoff?: (handoff: MediaCompassHandoff) => void;
  city: string | null;
  center: { lat: number; lng: number } | null;
  onOpenCluster?: (cluster: MediaMapCluster) => void;
  onContribute?: (placeId: string) => void;
}) {
  // Map mode for ONE place: the world's clusters restricted to this place, so
  // the map shows where it sits without inventing a point if the Map has none.
  const loadThisPlace = useMemo(
    () => (opts: { signal: AbortSignal }) =>
      mediaMapOffline({ city, signal: opts.signal }).then((r) => // §39 "Map thumbnails" (census-media §29, MD300)
        r.ok ? { ok: true as const, data: r.data.clusters.filter((c) => c.placeId === placeId), offline: r.offline } : r,
      ),
    [city, placeId],
  );
  const fetcher = useCallback(
    (opts: { signal: AbortSignal }) => {
      // The §43 place view is keyed by a canonical place UUID. A zone that is only
      // label-resolved (no canonical place) cannot be opened — short-circuit to a
      // clean empty state instead of a doomed 400 (§33/§39 degrade behavior).
      if (!UUID_RE.test(placeId)) {
        return Promise.resolve({ ok: true as const, data: null });
      }
      return placeViewOffline(placeId, { signal: opts.signal });
    },
    [placeId],
  );
  // Empty when the projection is absent OR carries zero perspectives — a real
  // place with no media yet renders the honest "No current picture" state.
  const { state, reload, cachedLabel } = useOfflineLens<PlaceCurrentView | null>(
    fetcher,
    isPlaceViewEmpty,
    [placeId],
  );

  const view = state.status === 'ready' ? state.data ?? null : null;
  const [compassNotice, setCompassNotice] = useState<string | null>(null);
  const latest = useRef({ placeId, view, cachedLabel });
  latest.current = { placeId, view, cachedLabel };
  const guard = useRef(createPressGuard()).current;
  const askCompass = () => {
    // Bind at tap time; the press is the one that happened on THIS place's live view.
    const l = latest.current;
    if (!onCompassHandoff) { onAskCompass?.(placeId); return; }
    const h = placeCompassHandoff({ placeId: l.placeId, view: l.view, cachedLabel: l.cachedLabel });
    if (!h) { setCompassNotice(COMPASS_UNAVAILABLE_NOTICE); return; }
    setCompassNotice(null);
    if (guard(l.placeId + '|' + h.prompt)) onCompassHandoff(h);
  };

  return (
    <View style={styles.detail}>
      <View style={styles.detailHeader}>
        <Pressable accessibilityRole="button" onPress={onBack} hitSlop={10} accessibilityLabel="Back to places">
          <ChevronLeft size={24} color={color.onInk} strokeWidth={2} />
        </Pressable>
        <Text style={styles.detailTitle} numberOfLines={1}>
          {view?.placeName ?? placeName}
        </Text>
        {onContribute && UUID_RE.test(placeId) ? (
          // §4 Media Contribution — only a CANONICAL place can hold a perspective.
          <Pressable
            onPress={() => onContribute(placeId)}
            hitSlop={{ top: 11, right: 6, bottom: 11, left: 16 }}
            accessibilityRole="button"
            accessibilityLabel="Add your view of this place"
            testID="place-add-your-view"
          >
            <Camera size={22} color={color.onInk} strokeWidth={2} />
          </Pressable>
        ) : null}
        {onAskCompass || onCompassHandoff ? (
          <Pressable accessibilityRole="button"
            onPress={askCompass}
            hitSlop={{ top: 11, right: 16, bottom: 11, left: 6 }}
            accessibilityLabel="Ask Compass about this place"
          >
            <Compass size={22} color={color.onInk} strokeWidth={2} />
          </Pressable>
        ) : (
          <View style={{ width: 22 }} />
        )}
      </View>

      {compassNotice ? <Text style={styles.coverage} accessibilityLiveRegion="polite">{compassNotice}</Text> : null}
      {mode === 'time' ? (
        // The §17 Time rail is its own place-scoped projection (GET /media/timeline),
        // independent of the current-picture load, so it renders even when this
        // place has no observed media yet (it may still carry Typical / Likely-Next).
        <MediaTimelineScreen placeId={placeId} label={view?.placeName ?? placeName} onOpenMedia={onOpenMedia} />
      ) : mode === 'map' ? (
        <MediaMapScreen
          city={city}
          center={center}
          loadClusters={loadThisPlace}
          reloadKey={placeId}
          title={view?.placeName ?? placeName}
          emptyTitle="Not on the map yet"
          emptyMessage="This place appears on the map once it has perspectives the map can place."
          onOpenCluster={onOpenCluster}
        />
      ) : state.status !== 'ready' || !view ? (
        <><LensStateView
          status={state.status === 'idle' ? 'loading' : state.status}
          title={state.status === 'error' ? undefined : 'No current picture yet'}
          message={state.status === 'error' ? undefined : 'When people share perspectives from here, the current view appears.'}
          onRetry={reload}
        />{state.status === 'empty' ? <PlaceMissionPrompt placeId={placeId} placeName={placeName} city={city} consensus={null} onContribute={onContribute} /> : null}</>
      ) : (
        <ScrollView contentContainerStyle={styles.detailContent} showsVerticalScrollIndicator={false}>
          <View style={styles.pictureBlock}>
            {view.stateLabel ? <Text style={styles.stateLabel}>{view.stateLabel}</Text> : null}<PictureCaveats cachedLabel={cachedLabel} consensus={view.consensus ?? null} />
            {view.areaName ? <Text style={styles.areaLabel}>{view.areaName}</Text> : null}
            <CurrentPictureBadge
              strength={view.currentPicture.strength}
              sourceCount={view.currentPicture.sourceCount}
            />
            <Text style={styles.coverage}>
              {view.currentPicture.perspectiveCount}{' '}
              {view.currentPicture.perspectiveCount === 1 ? 'perspective' : 'perspectives'} ·{' '}
              {view.currentPicture.contributorCount}{' '}
              {view.currentPicture.contributorCount === 1 ? 'contributor' : 'contributors'}
              {relativeAgeLabel(view.currentPicture.ageMinutes)
                ? ` · updated ${relativeAgeLabel(view.currentPicture.ageMinutes)}`
                : ''}
            </Text>
          </View><PlaceMissionPrompt placeId={placeId} placeName={view.placeName ?? placeName} city={city} consensus={view.consensus ?? null} onContribute={onContribute} />

          {view.heroMedia[0] ? (
            <View style={styles.heroStripBlock}>
              {view.heroMedia[0].publishedAt && <Text style={styles.coverage}>
                {view.heroMedia[0].observedAt ? "Observed " + dayTime(view.heroMedia[0].observedAt) : "Observation time unknown"}
                {" · Published " + dayTime(view.heroMedia[0].publishedAt)}
              </Text>}
              <IntelligenceStrip
                observationClass={view.heroMedia[0].observationClass}
                freshness={view.heroMedia[0].freshness}
                ageMinutes={view.heroMedia[0].ageMinutes}
                perspectiveLabel={view.heroMedia[0].perspectiveKey ?? null}
              />
            </View>
          ) : null}

          <PerspectiveMosaic
            media={view.heroMedia}
            groups={view.groups}
            // §14: prefer the contextual open (hands the whole current view so the
            // viewer can navigate this place's OTHER perspectives), else the
            // generic per-item open.
            onOpen={
              onOpenPerspective
                ? (media) => onOpenPerspective({ media, view })
                : onOpenMedia
            }
          />
        </ScrollView>
      )}
    </View>
  );
}

/** Zone list sub-line: the live state when present, else honest coverage copy. */
function zoneSubtitle(z: CityVisualZone): string {
  if (z.state != null) return zoneStateLabel(z.state);
  if (z.perspectiveCount != null && z.perspectiveCount > 0) {
    return `${z.perspectiveCount} ${z.perspectiveCount === 1 ? 'perspective' : 'perspectives'}`;
  }
  return 'Tap to see its current picture';
}

const styles = StyleSheet.create({
  listContent: { paddingVertical: space.lg, gap: space.sm, paddingBottom: space.xxxl },
  intro: { color: color.onInkMute, fontSize: 13, lineHeight: 18, paddingHorizontal: space.lg, marginBottom: space.xs },
  placeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    marginHorizontal: space.lg,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    borderRadius: radius.md,
    backgroundColor: 'rgba(250,249,246,0.05)',
  },
  pressed: { opacity: 0.7 },
  placeName: { color: color.onInk, fontSize: 16, fontWeight: '800', letterSpacing: -0.3 },
  placeState: { color: color.onInkMute, fontSize: 12, fontWeight: '600', marginTop: 1 },
  detail: { flex: 1 },
  detailHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
  },
  detailTitle: { flex: 1, color: color.onInk, fontSize: 20, fontWeight: '800', letterSpacing: -0.5 },
  detailContent: { gap: space.lg, paddingBottom: space.xxxl },
  pictureBlock: { paddingHorizontal: space.lg, gap: space.sm },
  stateLabel: { color: color.onInk, fontSize: 22, fontWeight: '800', letterSpacing: -0.6 },
  areaLabel: { color: color.onInkMute, fontSize: 13, fontWeight: '700', marginTop: -2 },
  coverage: { color: color.onInkMute, fontSize: 13, fontWeight: '600' },
  heroStripBlock: { paddingHorizontal: space.lg },
});

/**
 * Under the place's state: the §39 "Cached · updated …" label whenever the view
 * came from the offline cache, and the §18 uncertainty line exactly when the
 * server says the reports disagree (services/media/mediaIntelligence.ts).
 * Defined, with its imports, at the TAIL so no line above moves — census-media
 * cites this file by line (census-media §22).
 */
function PictureCaveats({ cachedLabel, consensus }: { cachedLabel: string | null; consensus: VisualConsensusView | null }) {
  const banner = uncertaintyBanner(consensus);
  return (
    <>
      {cachedLabel ? <Text style={styles.areaLabel} accessibilityRole="text">{cachedLabel}</Text> : null}
      {banner ? <Text style={styles.areaLabel} accessibilityRole="alert">{banner}</Text> : null}
    </>
  );
}

import { useOfflineLens } from '../../../services/media/useOfflineLens.ts';
import { uncertaintyBanner, type VisualConsensusView } from '../../../services/media/mediaIntelligence.ts';

// ── census-media §26: §18 on the zone list, and the §19 prompt on the place view ──
// Appended at the TAIL, with their imports, so no line above moves: census-media
// cites this file by line (MD13, MD31, and §19–§22's evidence).

/**
 * MD152 on the Places lens overview: the zone's §18 "Mixed reports" line under
 * its sub-line, exactly when the server's zone consensus says its reports
 * disagree (features/media/services/mediaProjection.ts `zoneUncertainty`).
 */
function ZoneUncertainty({ zone }: { zone: CityVisualZone }) {
  if (!zone.uncertaintyLabel) return null;
  return (
    <Text style={tailStyles.zoneUncertainty} accessibilityRole="alert" testID={`places-zone-uncertainty-${zone.id}`}>
      {zone.uncertaintyLabel}
    </Text>
  );
}

/**
 * MD153 — §19's prompt on the §13 Place Current View, where the spec's "Last
 * visual update Nm ago" belongs and where the server's §18
 * `requestAnotherObservation` arrives. The prompt is dark unless
 * `media_request_a_view_enabled` is on, and it renders only for a canonical
 * place (the coverage read is keyed by a places.id UUID). Its three actions:
 *   - Take a photo → this lens's existing §4 contribution flow (`onContribute`);
 *   - Say how busy it is → the existing Quick Signal composer for this place,
 *     which keeps its own flag, consent gate and private default;
 *   - ask nearby contributors → §19 Request a View (POST /media/view-requests).
 */
function PlaceMissionPrompt({
  placeId,
  placeName,
  city,
  consensus,
  onContribute,
}: {
  placeId: string;
  placeName: string;
  city: string | null;
  consensus: VisualConsensusView | null;
  onContribute?: (placeId: string) => void;
}) {
  if (!UUID_RE.test(placeId)) return null;
  return (
    <View style={tailStyles.missionWrap}>
      <RequestAViewPrompt
        placeId={placeId}
        city={city}
        requestAnotherObservation={consensus?.requestAnotherObservation === true}
        onTakePhoto={onContribute ? () => onContribute(placeId) : undefined}
        onAnswerNow={() =>
          router.push({
            pathname: '/intel/quick-signal',
            params: { subjectId: placeId, subjectName: placeName, context: 'arrival' },
          } as never)
        }
        tone="ink"
      />
    </View>
  );
}

const tailStyles = StyleSheet.create({
  zoneUncertainty: { ...typography.label, color: color.warn, marginTop: space.xs },
  missionWrap: { paddingHorizontal: space.lg },
});

import { router } from 'expo-router';
import { typography } from '../../../theme/tokens.ts';
import { RequestAViewPrompt } from '../components/RequestAViewPrompt.tsx';
import { dayTime } from '../../../lib/dateTime/dayTime.ts'; import { spokenValue } from '../../../lib/spokenValue.ts';
