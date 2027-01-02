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
import { Platform, View, Text, Pressable, ScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import { ChevronLeft, Compass, Camera, Play } from 'lucide-react-native';
import { color } from '../../../theme/tokens.ts';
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

  return <PlaceList zones={zones} city={city} onOpen={(z) => setSelected({ id: z.id, name: z.name })} />;
}

/** The places around the viewer. The first with a picture stands large, the others follow in rows with theirs. */
function PlaceList({ zones, city, onOpen }: { zones: CityVisualZone[]; city: string | null; onOpen: (zone: CityVisualZone) => void }) {
  const covers = useNowCovers({ city, wanted: true });
  const [room, onLayout] = useRoom(COLUMN), { fontScale } = useWindowDimensions();
  const large = zones.find((z) => covers.has(z.id)) ?? null;
  const said = (z: CityVisualZone) => {
    const age = relativeAgeLabel(covers.get(z.id)?.ageMinutes);
    return { sub: zoneSubtitle(z), views: z.state != null ? views(z) : null, taken: age ? `Picture taken ${age}` : null };
  };
  const spoken = (z: CityVisualZone) => { const { sub, views: n, taken } = said(z); return spokenValue([sub, n, taken, z.uncertaintyLabel].filter(Boolean).join(', ')); };
  return (
    <ScrollView contentContainerStyle={kit.page} showsVerticalScrollIndicator={false}>
      <PageHead title={city ? `Places in ${city}` : 'Places near you'} label={city ? `${city} · Places` : 'Places'} max={72}
        line="Places around you. Tap one to see its current picture." />
      <View onLayout={onLayout} style={kit.column}>
        {large ? (
          <Pressable
            style={({ pressed }) => [styles.large, { minHeight: Math.round(Math.min(room * 1.02, 480)) }, pressed && kit.pressed]}
            onPress={() => onOpen(large)}
            accessibilityRole="button"
            accessibilityLabel={`Open ${large.name}`} accessibilityValue={spoken(large)}
          >
            <View style={StyleSheet.absoluteFill}>
              <CachedImage source={{ uri: covers.get(large.id)!.uri }} style={styles.fill} resizeMode="cover" fallbackBg={color.mute} />
            </View>
            <View style={styles.largeWords}>
              <WordsShade colors={PHOTO_STATES} fade={150} />
              <Text style={[styles.largeName, { fontSize: nameSize(large.name, (room - 2 * EDGE) / Math.max(1, fontScale), 48, 28) }]}>{large.name}</Text>
              <ZoneFacts zone={large} facts={said(large)} />
            </View>
          </Pressable>
        ) : null}
        {zones.filter((z) => z !== large).map((z) => {
          const cover = covers.get(z.id);
          return (
            <Pressable
              key={z.id}
              style={({ pressed }) => [styles.placeRow, pressed && kit.pressed]}
              onPress={() => onOpen(z)}
              accessibilityRole="button"
              accessibilityLabel={`Open ${z.name}`} accessibilityValue={spoken(z)}
            >
              <View style={styles.thumb}>
                {cover ? <CachedImage source={{ uri: cover.uri }} style={styles.fill} resizeMode="cover" fallbackBg={color.mute} />
                  : <Text style={styles.initial}>{z.name.charAt(0).toUpperCase()}</Text>}
              </View>
              <View style={styles.rowWords}>
                <Text style={styles.placeName}>{z.name}</Text>
                <ZoneFacts zone={z} facts={said(z)} />
              </View>
            </Pressable>
          );
        })}
      </View>
    </ScrollView>
  );
}

const views = (z: CityVisualZone) => (z.perspectiveCount != null && z.perspectiveCount > 0 ? `${z.perspectiveCount} ${z.perspectiveCount === 1 ? 'perspective' : 'perspectives'}` : null);

/** What is known of a place in a list: its state, how much there is of it, how old its picture is. */
function ZoneFacts({ zone, facts }: { zone: CityVisualZone; facts: { sub: string; views: string | null; taken: string | null } }) {
  return (
    <>
      <View style={styles.facts}>
        {zone.state != null ? <StateMark state={zone.state} trend={zone.trend} /> : <Text style={styles.placeState}>{facts.sub}</Text>}
        {facts.views ? <Text style={styles.placeState}>{facts.views}</Text> : null}
      </View>
      {facts.taken ? <Text style={kit.small}>{facts.taken}</Text> : null}
      <ZoneUncertainty zone={zone} />
    </>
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

  const name = view?.placeName ?? placeName;
  const back = (onPhoto: boolean) => <RoundIcon icon={ChevronLeft} onPhoto={onPhoto} onPress={onBack} accessibilityLabel="Back to places" />;
  const ready = mode !== 'time' && mode !== 'map' && state.status === 'ready' && view !== null;
  const notice = compassNotice ? <Text style={[kit.inset, styles.coverage]} accessibilityLiveRegion="polite">{compassNotice}</Text> : null;
  // §4 Media Contribution — only a CANONICAL place can hold a perspective.
  const contribute = onContribute && UUID_RE.test(placeId) ? () => onContribute(placeId) : undefined;
  const asks = Boolean(onAskCompass || onCompassHandoff);

  if (ready) {
    return (
      <PlacePicture view={view} name={name} back={back} notice={notice} cachedLabel={cachedLabel} onContribute={contribute} onAsk={asks ? askCompass : undefined}
        // §14: prefer the contextual open (hands the whole current view so the
        // viewer can navigate this place's OTHER perspectives), else the
        // generic per-item open.
        onOpen={onOpenPerspective ? (media) => onOpenPerspective({ media, view }) : onOpenMedia}
        mission={<PlaceMissionPrompt placeId={placeId} placeName={name} city={city} consensus={view.consensus ?? null} onContribute={onContribute} />}
      />
    );
  }

  return (
    <View style={styles.detail}>
      <View style={styles.detailHeader}>
        {back(false)}
        <Text style={styles.detailTitle} numberOfLines={2} accessibilityRole="header">
          {name}
        </Text>
        {contribute ? <RoundIcon icon={Camera} onPress={contribute} accessibilityLabel="Add your view of this place" testID="place-add-your-view" /> : null}
        {asks ? <RoundIcon icon={Compass} onPress={askCompass} accessibilityLabel="Ask Compass about this place" /> : null}
      </View>

      {notice}
      {mode === 'time' ? (
        // The §17 Time rail is its own place-scoped projection (GET /media/timeline),
        // independent of the current-picture load, so it renders even when this
        // place has no observed media yet (it may still carry Typical / Likely-Next).
        <MediaTimelineScreen placeId={placeId} label={name} onOpenMedia={onOpenMedia} />
      ) : mode === 'map' ? (
        <MediaMapScreen
          city={city}
          center={center}
          loadClusters={loadThisPlace}
          reloadKey={placeId}
          title={name}
          emptyTitle="Not on the map yet"
          emptyMessage="This place appears on the map once it has perspectives the map can place."
          onOpenCluster={onOpenCluster}
        />
      ) : state.status === 'empty' || state.status === 'ready' ? (
        <ScrollView contentContainerStyle={styles.nothing} showsVerticalScrollIndicator={false}>
          <LensStateView inline
            status="empty"
            title="No current picture yet"
            message="When people share perspectives from here, the current view appears."
            onRetry={reload}
          />
          {state.status === 'empty' ? <PlaceMissionPrompt placeId={placeId} placeName={placeName} city={city} consensus={null} onContribute={onContribute} /> : null}
        </ScrollView>
      ) : (
        <LensStateView status={state.status === 'idle' ? 'loading' : state.status} onRetry={reload} shape="lead" />
      )}
    </View>
  );
}

/**
 * The §13 Place Current View: the newest picture of the place from edge to edge with its name on it, what kind of
 * evidence it is and how old, how well the place is covered, the one thing to do here, and every other perspective.
 */
function PlacePicture({ view, name, back, notice, cachedLabel, onContribute, onAsk, onOpen, mission }: {
  view: PlaceCurrentView; name: string; back: (onPhoto: boolean) => React.ReactNode; notice: React.ReactNode; cachedLabel: string | null;
  onContribute?: () => void; onAsk?: () => void; onOpen?: (media: MediaProjection) => void; mission: React.ReactNode;
}) {
  const [room, onLayout] = useRoom(), { height } = useWindowDimensions(), [byKeyboard, setByKeyboard] = useState(false);
  const hero = view.heroMedia[0] ?? null, age = relativeAgeLabel(view.currentPicture.ageMinutes);
  const kind = hero?.perspectiveKey ? view.groups.find((g) => g.key === hero.perspectiveKey)?.label ?? null : null;
  const { perspectiveCount, contributorCount } = view.currentPicture;
  const headline = <PageHead title={name} max={84} line={view.areaName ?? undefined} />;
  return (
    <ScrollView contentContainerStyle={styles.detailContent} showsVerticalScrollIndicator={false} onLayout={onLayout}>
      {hero ? (
        <View style={[styles.hero, { minHeight: Math.round(Math.max(360, Math.min(room * 1.16, height * 0.6))) }]}>
          {/* The same button as a tile of the mosaic below, where this picture is not shown a second time. */}
          <Pressable
            style={({ pressed }) => [StyleSheet.absoluteFill, pressed && styles.heroPressed]}
            onFocus={event => setByKeyboard(Platform.OS === 'web' && !!(event?.target as unknown as { matches?: (what: string) => boolean } | undefined)?.matches?.(':focus-visible'))} onBlur={() => setByKeyboard(false)}
            disabled={!onOpen} onPress={onOpen ? () => onOpen(hero) : undefined}
            accessibilityRole="button"
            accessibilityLabel={kind ? `${kind} perspective` : 'Perspective'} accessibilityValue={spokenValue([hero.mediaType === 'video' && 'Video', hero.freshnessLabel ?? relativeAgeLabel(hero.ageMinutes)].filter(Boolean).join(', '))}
          >
            {hero.thumbnailUrl ? <CachedImage source={{ uri: hero.thumbnailUrl }} style={styles.fill} resizeMode="cover" fallbackBg={color.mute} />
              : <View style={[styles.fill, styles.noPhoto]} />}
          </Pressable>
          <View style={styles.heroTop} pointerEvents="box-none">
            {back(true)}
            {hero.mediaType === 'video' ? <View style={styles.play} pointerEvents="none"><Play size={20} color={color.onInk} fill={color.onInk} strokeWidth={2.2} /></View> : null}
          </View>
          <View style={styles.heroWords} pointerEvents="none">
            <WordsShade colors={PHOTO_WORDS} left={2000} right={2000} fade={150} />
            {headline}
          </View>
          {byKeyboard ? <View style={styles.ring} pointerEvents="none" testID="place-picture-ring"><View style={styles.ringInner} /></View> : null}
        </View>
      ) : (
        <View style={styles.noHero}><View style={styles.backRow}>{back(false)}</View>{headline}</View>
      )}

      {hero ? (
        <View style={[kit.inset, styles.evidence]}>
          <IntelligenceStrip
            observationClass={hero.observationClass}
            freshness={hero.freshness}
            ageMinutes={hero.ageMinutes}
            perspectiveLabel={hero.perspectiveKey ?? null}
          />
          {hero.publishedAt && <Text style={kit.small}>
            {hero.observedAt ? "Observed " + dayTime(hero.observedAt) : "Observation time unknown"}
            {"\nPublished " + dayTime(hero.publishedAt)}
          </Text>}
        </View>
      ) : null}

      <View style={[kit.inset, styles.pictureBlock]}>
        {view.stateLabel ? <Text style={styles.stateLabel}>{view.stateLabel}</Text> : null}
        <PictureCaveats cachedLabel={cachedLabel} consensus={view.consensus ?? null} />
        <View style={styles.figures}>
          <Figure n={perspectiveCount} words={perspectiveCount === 1 ? 'perspective' : 'perspectives'} />
          <Figure n={contributorCount} words={contributorCount === 1 ? 'contributor' : 'contributors'} />
        </View>
        <CurrentPictureBadge
          strength={view.currentPicture.strength}
          sourceCount={view.currentPicture.sourceCount}
        />
        {age ? <Text style={styles.coverage}>Updated {age}</Text> : null}
      </View>

      {onContribute || onAsk ? (
        <View style={[kit.inset, styles.actions]}>
          {onContribute ? <RoundButton title="Add your view" icon={Camera} iconFirst onPress={onContribute} accessibilityLabel="Add your view of this place" testID="place-add-your-view" /> : null}
          {onAsk ? (
            <Pressable accessibilityRole="button" onPress={onAsk} accessibilityLabel="Ask Compass about this place" style={({ pressed }) => [styles.ask, pressed && kit.pressed]}>
              <Compass size={20} color={color.onInk} strokeWidth={2.3} />
              <Text style={styles.askText}>Ask Compass</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {notice}
      {mission}

      <View>
        <PartHead title="Views of this place" />
        <PerspectiveMosaic media={view.heroMedia} groups={view.groups} onOpen={onOpen} leadShown={hero !== null} />
      </View>
    </ScrollView>
  );
}

const Figure = ({ n, words }: { n: number; words: string }) => (
  <View accessible accessibilityLabel={`${n} ${words}`}><Text style={styles.figure}>{n}</Text><Text style={styles.figureWords}>{words}</Text></View>
);

/** Zone list sub-line: the live state when present, else honest coverage copy. */
function zoneSubtitle(z: CityVisualZone): string {
  if (z.state != null) return zoneStateLabel(z.state);
  if (z.perspectiveCount != null && z.perspectiveCount > 0) {
    return `${z.perspectiveCount} ${z.perspectiveCount === 1 ? 'perspective' : 'perspectives'}`;
  }
  return 'Tap to see its current picture';
}

const styles = StyleSheet.create({
  fill: { width: '100%', height: '100%' },
  noPhoto: { backgroundColor: '#22221E' },

  large: { overflow: 'hidden', justifyContent: 'flex-end', backgroundColor: '#1B1B18', borderRadius: corner.card, marginHorizontal: 8, marginBottom: 14 },
  largeWords: { paddingHorizontal: 18, paddingBottom: 18, gap: 4 },
  largeName: { fontWeight: '900', letterSpacing: -1.6, color: color.onInk },
  placeRow: { minHeight: 96, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: EDGE, paddingVertical: 8 },
  thumb: { width: 88, height: 88, borderRadius: 22, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: '#22221E' },
  initial: { ...displayText(44), color: color.faint },
  rowWords: { flex: 1, gap: 3 },
  placeName: { ...voice.card, color: color.onInk },
  facts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 3 },
  placeState: { color: color.onInkMute, fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2 },

  detail: { flex: 1 },
  detailHeader: { ...kit.column, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingBottom: 14 },
  detailTitle: { ...voice.section, flex: 1, color: color.onInk },
  nothing: { flexGrow: 1, paddingBottom: FOOT, gap: 34 },
  detailContent: { gap: 30, paddingBottom: FOOT },

  hero: { width: '100%', overflow: 'hidden', justifyContent: 'space-between', backgroundColor: '#1B1B18' },
  heroPressed: { opacity: 0.88 },
  /** The browser's own ring is cut off by the frame, and lies under the picture. This one is seen on a dark picture and on a light one. */
  ring: { position: 'absolute', top: 4, left: 4, right: 4, bottom: 4, borderWidth: 2, borderColor: color.ink },
  ringInner: { flex: 1, borderWidth: 2, borderColor: color.onInk },
  heroTop: { ...kit.column, flexDirection: 'row', justifyContent: 'space-between', padding: 12 },
  play: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,20,22,0.62)' },
  heroWords: { paddingTop: 70, paddingBottom: 22 },
  noHero: { gap: 14, paddingTop: 4 },
  backRow: { ...kit.column, paddingHorizontal: 12 },
  evidence: { gap: 9, marginTop: -8 },
  pictureBlock: { gap: 16 },
  stateLabel: { ...voice.section, color: color.onInk },
  areaLabel: { color: color.onInkMute, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2 },
  figures: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 36, rowGap: 12 },
  figure: { ...displayText(64), color: color.onInk, fontVariant: ['tabular-nums'] },
  figureWords: { color: color.onInkMute, fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2 },
  coverage: { color: color.onInkMute, fontSize: 16, lineHeight: 22, fontWeight: '500', letterSpacing: -0.2 },
  actions: { gap: 6 },
  ask: { minHeight: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 },
  askText: { color: color.onInk, ...voice.button },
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
  zoneUncertainty: { ...typography.label, fontSize: 14, lineHeight: 19, color: color.warn, marginTop: 2 },
  missionWrap: { ...kit.inset },
});

import { router } from 'expo-router';
import { avatar, typography } from '../../../theme/tokens.ts';
import { RequestAViewPrompt } from '../components/RequestAViewPrompt.tsx';
import { dayTime } from '../../../lib/dateTime/dayTime.ts'; import { spokenValue } from '../../../lib/spokenValue.ts';
import { corner, displayText, voice } from '../../../theme/brand.ts';
import { CachedImage } from '../../../components/CachedImage.tsx';
import { WordsShade } from '../../../components/media/WordsShade.tsx';
import { RoundButton } from '../../../components/auth/RoundButton.tsx';
import { StateMark } from '../components/StateMark.tsx';
import { useNowCovers } from '../hooks/useNowCovers.ts';
import { COLUMN, EDGE, FOOT, PHOTO_STATES, PHOTO_WORDS, PageHead, PartHead, RoundIcon, kit, nameSize, useRoom } from '../components/worldKit.tsx';
