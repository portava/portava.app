/**
 * MediaMapScreen — the §4 "Media Map" screen (spec §4/§21/§40/§46/§46.1;
 * census-media §19).
 *
 * §21: "Media Map consumes the canonical Map projection system; it does not own
 * a second location engine." The screen reads perspective COUNTS per canonical
 * place and positions them with the canonical Map gateway's own `place` objects
 * (`hooks/useMediaMap` → `state/mediaMapStore`). It is the one Media Map, used
 * standalone at `/media-map` AND as the Map presentation mode of the NOW,
 * PLACES, EXPERIENCES, HIDDEN GEMS and MY WORLD lenses — each passes the
 * cluster source it owns, and none of them draws a map of its own.
 *
 * What the viewer sees, in the §21 wireframe's order: the map (when a viewport
 * and positions exist), then the same clusters as a list — "Beach Festival · 24
 * perspectives" — so nothing is ever reachable ONLY by its pin. A cluster the
 * Map did not position is listed under "Not on this map view", never placed at
 * an invented point. Approximate hidden gems are contoured AREAS (§46.1).
 *
 * Tapping a cluster selects it; "See these perspectives" hands it to the
 * caller, which opens the §14 contextual viewer with the MAP entry context
 * (census MD92: "Map → current geographic cluster").
 */
import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { ArrowRight, MapPin } from 'lucide-react-native';
import { color } from '../../../theme/tokens.ts';
import { displayText, voice } from '../../../theme/brand.ts';
import { PageHead, WorldAction, kit } from '../components/worldKit.tsx';
import { CachedImage } from '../../../components/CachedImage.tsx'; import { clusterCoverImage } from '../state/mediaMapCover.ts'; // each cluster's server-chosen cover (census-media §29)
import { mediaMapOffline, type OfflineResult } from '../../../services/media/mediaOffline.ts'; // §39 "Map thumbnails" (census-media §29, MD300)
import { useMediaMap, MEDIA_MAP_ZOOM } from '../hooks/useMediaMap.ts';
import {
  positionsUnavailableCopy,
  selectMediaMapModel,
  type MediaMapCluster,
} from '../state/mediaMapStore.ts';
import { MediaMapCanvas, isMediaMapCanvasAvailable } from '../components/MediaMapCanvas.tsx';
import { FreshnessBadge } from '../components/FreshnessBadge.tsx'; import { freshnessClassLabel } from '../state/freshness.ts';
import { LensStateView } from '../components/LensStateView.tsx'; import { spokenValue } from '../../../lib/spokenValue.ts';
import { webState } from '../../../lib/spokenOnWeb.ts';

export interface MediaMapScreenProps {
  /** Coarse city label — the scope `GET /media/map` reads. */
  city?: string | null;
  /** The viewer's COARSE location: the viewport centre. Null ⇒ list only. */
  center?: { lat: number; lng: number } | null;
  /**
   * Override the cluster source. Default: `GET /media/map` for `city`. My World
   * passes the owner's own media grouped by place; the Places / Experiences
   * lenses pass a subset of the world's clusters.
   */
  loadClusters?: (opts: { signal: AbortSignal }) => Promise<OfflineResult<MediaMapCluster[]>>; // `offline` set ⇒ served from the §39 cache, and labelled
  /** Draw §46.1 gem zones from the canonical Map's `hidden_gem` objects. */
  includeGems?: boolean;
  /** Restrict drawn gems to these ids (the §16 lens's own disclosure). */
  allowGemIds?: ReadonlySet<string> | null;
  /** Re-load when any of these change (e.g. the lens's own data). */
  reloadKey?: string;
  title?: string;
  emptyTitle?: string;
  emptyMessage?: string;
  onOpenCluster?: (cluster: MediaMapCluster) => void;
  onOpenGem?: (gemId: string) => void;
}

function defaultLoader(city: string | null) {
  return (opts: { signal: AbortSignal }): Promise<OfflineResult<MediaMapCluster[]>> =>
    mediaMapOffline({ city, signal: opts.signal }).then((r) => // census-media §29: read through the §39 `map_thumbnails` cache; §24 cited this line when it read fetchMediaMap({ city, signal: opts.signal }).then((r) =>
      r.ok ? { ok: true as const, data: r.data.clusters, offline: r.offline } : r,
    );
}

export function MediaMapScreen({
  city = null,
  center = null,
  loadClusters,
  includeGems = false,
  allowGemIds = null,
  reloadKey = '',
  title = 'Media Map',
  emptyTitle = 'No perspectives on the map yet',
  emptyMessage = 'As people share perspectives from places around you, they gather here by place, never by precise location.',
  onOpenCluster,
  onOpenGem,
}: MediaMapScreenProps) {
  const { loader, cachedLabel } = useCachedLabel(useMemo(() => loadClusters ?? defaultLoader(city), [loadClusters, city]));
  const { state, reload, selectCluster } = useMediaMap({
    loadClusters: loader,
    center,
    includeGems,
    deps: [city, reloadKey],
  });
  const model = useMemo(() => selectMediaMapModel(state, { allowGemIds }), [state, allowGemIds]);

  const onSelect = useCallback(
    (placeId: string) => selectCluster(placeId === state.selectedPlaceId ? null : placeId),
    [selectCluster, state.selectedPlaceId],
  );

  if (state.status === 'idle' || state.status === 'loading' || state.status === 'error' || state.status === 'empty') {
    return (
      <LensStateView
        status={state.status === 'idle' ? 'loading' : state.status}
        title={state.status === 'error' ? 'The Media Map could not load' : emptyTitle}
        message={
          state.status === 'error'
            ? 'We could not load this right now. It does not mean that nobody is out. Please try again.'
            : emptyMessage
        }
        onRetry={reload}
        shape="rows"
      />
    );
  }

  const unavailableCopy = positionsUnavailableCopy(model.positionsUnavailable);
  const canDraw =
    center != null &&
    model.positionsUnavailable == null &&
    isMediaMapCanvasAvailable() &&
    (model.positioned.length > 0 || model.gemZones.length > 0);
  const listed = [...model.positioned, ...model.unpositioned];

  const count = (n: number) => `${n} ${n === 1 ? 'perspective' : 'perspectives'}`;
  const selected = model.selected;
  // With a map the chosen place opens at its foot, beside its pin. Without one, right under its row.
  const chosen = selected ? (
    <View style={canDraw ? styles.selected : styles.selectedInRow} testID="media-map-selected">
      {canDraw ? (
        <View>
          <Text style={styles.selectedTitle}>{selected.label}</Text>
          <Text style={kit.line}>{count(selected.perspectiveCount)} here</Text>
        </View>
      ) : null}
      {onOpenCluster ? <WorldAction title="See these perspectives" icon={ArrowRight} onPress={() => onOpenCluster(selected)} testID="media-map-open-cluster" /> : null}
    </View>
  ) : null;

  return (
    <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false} testID="media-map-screen">
      <PageHead title={title === 'Media Map' ? (city ? `${city} on the map` : 'Seen on the map') : `${title} on the map`} label={city ? `${city} · ${title}` : title} max={64}
        line={state.totalPerspectives > 0 ? `${count(state.totalPerspectives)} in all` : undefined}>
        {cachedLabel ? <Text style={tailStyles.cached} accessibilityRole="text" testID="media-map-cached">{cachedLabel}</Text> : null}
      </PageHead>

      {canDraw && center ? (
        <View>
          <MediaMapCanvas
            center={center}
            zoom={MEDIA_MAP_ZOOM}
            clusters={model.positioned}
            gemZones={model.gemZones}
            selectedPlaceId={state.selectedPlaceId}
            onSelectCluster={onSelect}
            onSelectGem={onOpenGem}
          />
          {chosen}
        </View>
      ) : unavailableCopy ? (
        <Text style={styles.note} testID="media-map-positions-unavailable">
          {unavailableCopy}
        </Text>
      ) : null}

      {canDraw && model.gemZones.some((z) => z.treatment === 'approximate_zone') ? (
        <Text style={styles.note}>Shaded areas are hidden gems shown only approximately, never a doorstep.</Text>
      ) : null}

      <View style={kit.column}>
        {listed.map((c, i) => {
          const firstUnpositioned = i === model.positioned.length && model.unpositioned.length > 0 && canDraw, isOn = state.selectedPlaceId === c.placeId;
          return (
            <React.Fragment key={c.placeId}>
              {firstUnpositioned ? <Text style={styles.subhead}>Not on this map view</Text> : null}
              <Pressable
                accessibilityState={{ selected: Boolean(isOn) }} {...webState({ selected: Boolean(isOn) })}
                style={({ pressed }) => [styles.row, isOn && styles.rowSelected, pressed && kit.pressed]}
                onPress={() => onSelect(c.placeId)}
                accessibilityRole="button"
                accessibilityLabel={`${c.label}, ${count(c.perspectiveCount)}`} accessibilityValue={spokenValue(c.freshness && freshnessClassLabel(c.freshness))}
                testID={`media-map-row-${c.placeId}`}
              >
                <ClusterRowMark placeId={c.placeId} cover={clusterCoverImage(c)} />
                <View style={styles.rowWords}>
                  <Text style={styles.rowLabel} numberOfLines={2}>
                    {c.label}
                  </Text>
                  {c.freshness ? <FreshnessBadge freshness={c.freshness} /> : null}
                </View>
                <View style={styles.rowCount}>
                  <Text style={styles.figure}>{c.perspectiveCount}</Text>
                  <Text style={styles.unit}>{c.perspectiveCount === 1 ? 'perspective' : 'perspectives'}</Text>
                </View>
              </Pressable>
              {isOn && !canDraw ? chosen : null}
            </React.Fragment>
          );
        })}
        {model.gemZones.map((g) => (
          <Pressable
            key={`gem-row-${g.gemId}`}
            style={({ pressed }) => [styles.row, pressed && kit.pressed]}
            onPress={() => onOpenGem?.(g.gemId)}
            accessibilityRole="button"
            testID={`media-map-gem-row-${g.gemId}`}
          >
            <View style={styles.mark}><View style={styles.gemDot} /></View>
            <View style={styles.rowWords}>
              <Text style={styles.rowLabel} numberOfLines={2}>
                {g.label}
              </Text>
              <Text style={kit.small}>{g.treatment === 'approximate_zone' ? 'Approximate area' : 'Hidden gem'}</Text>
            </View>
          </Pressable>
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { ...kit.page, gap: 24 },
  note: { ...kit.inset, ...kit.line },
  selected: { ...kit.inset, backgroundColor: color.ink, paddingTop: 18, gap: 12 },
  selectedInRow: { paddingLeft: 108, paddingRight: 20, paddingTop: 2, paddingBottom: 14, alignItems: 'flex-start' },
  selectedTitle: { ...voice.section, color: color.onInk },
  subhead: { ...kit.partTitle, paddingHorizontal: 20, paddingTop: 22, paddingBottom: 8 },
  row: { minHeight: 88, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 8 },
  rowSelected: { backgroundColor: 'rgba(250,249,246,0.12)' },
  rowWords: { flex: 1, gap: 4 },
  rowLabel: { ...voice.card, color: color.onInk },
  rowCount: { alignItems: 'flex-end' },
  figure: { ...displayText(34), color: color.onInk, fontVariant: ['tabular-nums'] },
  unit: { color: color.onInkMute, fontSize: 13, lineHeight: 17, fontWeight: '600' },
  mark: { width: 72, height: 72, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: '#22221E' },
  gemDot: { width: 20, height: 20, transform: [{ rotate: '45deg' }], backgroundColor: '#10B981' },
});

// ── census-media §29 (MD300) — appended at the TAIL so no line cited above moves ──
// (census-media cites :65 and :70; lane H's §27 cites :262.)

type ClusterLoader = (opts: { signal: AbortSignal }) => Promise<OfflineResult<MediaMapCluster[]>>;

/**
 * Whichever cluster source the map was given, remember whether its last answer
 * came from the offline cache, and say so: `cachedLabel` is the "Cached ·
 * updated 2h ago" of that answer, and null the moment a live answer replaces it
 * (the rule `useOfflineLens` keeps for the other lenses). A source that never
 * reads the cache (My World's own media) never sets it. §39: what the map shows
 * from the cache says its age, and nothing on it is presented as live.
 */
function useCachedLabel(base: ClusterLoader): { loader: ClusterLoader; cachedLabel: string | null } {
  const [cachedLabel, setCachedLabel] = useState<string | null>(null);
  const loader = useCallback<ClusterLoader>(
    async (opts) => {
      const r = await base(opts);
      if (!opts.signal.aborted) setCachedLabel(r.ok && r.offline ? r.offline.label : null);
      return r;
    },
    [base],
  );
  return { loader, cachedLabel };
}

/**
 * The mark at the head of a cluster's list row: its server-chosen cover through
 * the signing image component, or, with no cover, the pin it always had.
 */
function ClusterRowMark({ placeId, cover }: { placeId: string; cover: string | null }) {
  if (!cover) return <View style={styles.mark}><MapPin size={26} color={color.onInkMute} strokeWidth={2.2} /></View>;
  return (
    <CachedImage
      source={{ uri: cover }}
      style={tailStyles.rowCover}
      resizeMode="cover"
      fallbackLabel=""
      testID={`media-map-row-cover-${placeId}`}
    />
  );
}

const tailStyles = StyleSheet.create({
  rowCover: { width: 72, height: 72, borderRadius: 18, backgroundColor: '#22221E' },
  cached: { color: color.onInkMute, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2 },
});
