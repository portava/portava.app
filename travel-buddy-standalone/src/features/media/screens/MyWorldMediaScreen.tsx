/**
 * MyWorldMediaScreen — the MY WORLD lens (spec §5/§29/§30/§31).
 *
 * The owner's own library and personal experience history. The §43 /media/me
 * projection returns real, bucketed collections (All · Posts · Postcards ·
 * Memories · Trips · Tagged · Hidden Gems) plus owner-only operational buckets
 * (Drafts · Archived · Uploads · Processing) — this lens drives its filter chips
 * from those buckets and their true counts, and renders the selected bucket as a
 * Grid / Timeline / Map. Passport remains the primary Postcard surface — this
 * lens does not duplicate the full Passport media product (§29).
 *
 * It also renders the §31 / §31.1 Memory Integration surface — the owner's OWN
 * derived memory groupings + Hidden Gem Memory lines — as a private "Your travel
 * memory" section (MyWorldMemorySection), clearly framed as owner-only. This is
 * the viewer's OWN My World; another user's is never rendered here.
 *
 * census-media §19 added three things: the MAP mode (the one Media Map, placing
 * the owner's own published + tagged media by canonical place — `myMediaStore.
 * mapMediaOf`), "SEARCH MY WORLD" (§30: `GET /media/search?scope=me` through
 * MediaSearchScreen), and bucket/search state moved into `state/myMediaStore`.
 * Degrades cleanly (§33/§39): 404 / empty ⇒ clean empty state, never a throw.
 */
import React, { useCallback, useMemo, useReducer } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import { Search, X } from 'lucide-react-native';
import { color } from '../../../theme/tokens.ts';
import { corner, voice } from '../../../theme/brand.ts';
import { CachedImage } from '../../../components/CachedImage.tsx';
import { WordsShade } from '../../../components/media/WordsShade.tsx';
import { observationClassLabel, relativeAgeLabel } from '../state/freshness.ts';
import { spokenValue } from '../../../lib/spokenValue.ts';
import { COLUMN, PHOTO_WORDS, PageHead, PartHead, RoundIcon, WorldChip, kit, useRoom } from '../components/worldKit.tsx';
import type { PresentationMode } from '../types/mediaContext.ts';
import type { MediaProjection } from '../types/media.ts';
import type { MyWorldLibrary } from '../types/myWorld.ts';
import { fetchMyWorld, isMyWorldEmpty } from '../services/mediaProjection.ts';
import { useLensProjection } from '../hooks/useLensProjection.ts';
import { PerspectiveMosaic } from '../components/PerspectiveMosaic.tsx';
import { LensStateView } from '../components/LensStateView.tsx';
import { MyWorldMemorySection } from '../components/MyWorldMemorySection.tsx'; import { FailedUploadsSection } from '../components/FailedUploadsSection.tsx';
import {
  INITIAL_MY_MEDIA_STATE,
  activeBucket,
  mapMediaOf,
  myMediaReducer,
  orderedBuckets,
} from '../state/myMediaStore.ts';
import { clustersFromOwnMedia, type MediaMapCluster } from '../state/mediaMapStore.ts';
import { MediaMapScreen } from './MediaMapScreen.tsx';
import { MediaSearchScreen, type MediaSearchScreenProps } from './MediaSearchScreen.tsx';

export interface MyWorldMediaScreenProps {
  mode: PresentationMode;
  onOpenMedia?: (media: MediaProjection) => void;
  /** Map mode: the viewer's coarse location, the viewport centre. */
  center?: { lat: number; lng: number } | null;
  /** Map mode: open one of your own places' perspectives (§14 Map entry). */
  onOpenCluster?: (cluster: MediaMapCluster) => void;
  onOpenPlace?: (placeId: string) => void;
  onOpenGem?: MediaSearchScreenProps['onOpenGem'];
  onOpenExperience?: MediaSearchScreenProps['onOpenExperience'];
  onOpenPerson?: MediaSearchScreenProps['onOpenPerson'];
}

export function MyWorldMediaScreen({ mode, onOpenMedia, center = null, onOpenCluster, onOpenPlace, onOpenGem, onOpenExperience, onOpenPerson }: MyWorldMediaScreenProps) {
  const [my, dispatch] = useReducer(myMediaReducer, INITIAL_MY_MEDIA_STATE);

  const fetcher = useCallback((opts: { signal: AbortSignal }) => fetchMyWorld({ signal: opts.signal }), []);
  const { state, reload } = useLensProjection<MyWorldLibrary>(fetcher, isMyWorldEmpty, []);

  const buckets = useMemo(() => orderedBuckets(state.data?.buckets ?? []), [state.data]);
  const active = activeBucket(buckets, my.selectedKey);
  const media = active?.media ?? [];
  const memory = state.data?.memory ?? null;

  // Map mode positions YOUR places — the owner's published + tagged media,
  // clustered by the canonical place each projection already names.
  const ownClusters = useMemo(() => clustersFromOwnMedia(mapMediaOf(buckets)), [buckets]);
  const loadOwnClusters = useMemo(
    () => () => Promise.resolve({ ok: true as const, data: ownClusters }),
    [ownClusters],
  );

  if (my.searchOpen) {
    return (
      <View style={styles.wrap}>
        <View style={styles.searchHeader}>
          <Text style={styles.searchTitle} accessibilityRole="header">Search my world</Text>
          <RoundIcon icon={X} onPress={() => dispatch({ type: 'close_search' })} accessibilityLabel="Close search" testID="my-world-search-close" />
        </View>
        <MediaSearchScreen initialScope="me" fixedScope onOpenMedia={onOpenMedia} onOpenPlace={onOpenPlace} onOpenGem={onOpenGem} onOpenExperience={onOpenExperience} onOpenPerson={onOpenPerson} />
      </View>
    );
  }

  const search = (
    <View style={kit.inset}><Pressable
      style={({ pressed }) => [styles.search, pressed && kit.pressed]}
      onPress={() => dispatch({ type: 'open_search' })}
      accessibilityRole="button"
      accessibilityLabel="Search my world"
      testID="my-world-search-open"
    >
      <Search size={20} color={color.onInk} strokeWidth={2.3} />
      <Text style={styles.searchText}>Search my world</Text>
    </Pressable></View>
  );
  const chips = buckets.length > 0 ? (
    <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={styles.chipBar} contentContainerStyle={kit.chips}>
      {buckets.map((b) => (
        <WorldChip key={b.key} title={b.label} count={b.count > 0 ? b.count : null} selected={active?.key === b.key}
          onPress={() => dispatch({ type: 'select_bucket', key: b.key })} />
      ))}
    </ScrollView>
  ) : null;

  if (mode === 'map') {
    return (
      <View style={styles.wrap}>
        <View style={styles.above}>{search}{chips}</View>
        <MediaMapScreen
          center={center}
          loadClusters={loadOwnClusters}
          reloadKey={state.data?.generatedAt ?? String(ownClusters.length)}
          title="My World"
          emptyTitle="Your world on the map"
          emptyMessage="Places you capture gather here by place, never as a precise point. Your library and memory live in Grid and Timeline."
          onOpenCluster={onOpenCluster}
        />
      </View>
    );
  }

  if (state.status !== 'ready' || !state.data) {
    return (
      <ScrollView contentContainerStyle={kit.page} showsVerticalScrollIndicator={false}>
        <PageHead title="My world" label="My World" max={92} />
        {search}
        <LensStateView inline
          status={state.status === 'idle' ? 'loading' : state.status}
          title={state.status === 'error' ? undefined : 'Your world is waiting'}
          message={state.status === 'error' ? undefined : 'Media you capture and are tagged in will gather here as your travel history.'}
          onRetry={reload}
        />
      </ScrollView>
    );
  }

  // Ready with content (empty ⇒ status 'empty' ⇒ handled above). The newest
  // picture carries the page. The private §31 memory section comes before the
  // library, shows regardless of which bucket is active, and self-hides when
  // there is nothing to remember. The buckets stand right above what they choose.
  const newest = (buckets.find((b) => b.key === 'all') ?? buckets[0])?.media.find((m) => m.thumbnailUrl) ?? null;
  return (
    <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      {newest ? <Newest media={newest} onOpen={onOpenMedia} /> : <PageHead title="My world" label="My World" max={92} />}
      {search}
      <FailedUploadsSection />
      {memory ? <MyWorldMemorySection memory={memory} /> : null}
      <View>
        <PartHead title="Your library" line={mode === 'timeline' && media.length > 0 ? 'Newest first: your captures over time.' : null} />
        {chips}
        <View style={styles.bucket}>
          {media.length > 0 ? (
            <PerspectiveMosaic media={media} onOpen={onOpenMedia} />
          ) : (
            <View style={styles.bucketEmpty}>
              <Text style={styles.placeholderTitle}>Nothing in {active?.label ?? 'this collection'} yet</Text>
              <Text style={kit.line}>
                {active && active.count > 0
                  ? `${active.label} lives in its own space, with ${active.count} item${active.count === 1 ? '' : 's'} to open there.`
                  : 'Pick another collection, or add media to fill this one.'}
              </Text>
            </View>
          )}
        </View>
      </View>
    </ScrollView>
  );
}

/** The newest picture of the owner, with the headline on it. */
function Newest({ media, onOpen }: { media: MediaProjection; onOpen?: (media: MediaProjection) => void }) {
  const [room, onLayout] = useRoom(COLUMN), { height } = useWindowDimensions();
  const age = media.freshnessLabel ?? relativeAgeLabel(media.ageMinutes);
  return (
    <View style={[styles.newest, { minHeight: Math.round(Math.max(340, Math.min(room * 1.12, height * 0.6))) }]} onLayout={onLayout}>
      <Pressable disabled={!onOpen} onPress={onOpen ? () => onOpen(media) : undefined} style={({ pressed }) => [StyleSheet.absoluteFill, pressed && styles.dim]}
        accessibilityRole="button" accessibilityLabel="Your newest perspective" accessibilityValue={spokenValue([media.mediaType === 'video' && 'Video', observationClassLabel(media.observationClass), age].filter(Boolean).join(', '))}>
        {media.thumbnailUrl ? <CachedImage source={{ uri: media.thumbnailUrl }} style={styles.fill} resizeMode="cover" fallbackBg={color.mute} /> : null}
      </Pressable>
      <View pointerEvents="none" style={styles.newestWords}>
        <WordsShade colors={PHOTO_WORDS} left={2000} right={2000} fade={150} />
        <PageHead title="My world" label="My World" max={92} line={['Your newest', observationClassLabel(media.observationClass), age].filter(Boolean).join(' · ')} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  above: { gap: 12, paddingBottom: 12 },
  content: { ...kit.page, paddingTop: 0 },
  chipBar: { flexGrow: 0, flexShrink: 0, width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  bucket: { marginTop: 14 },
  search: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, borderRadius: 28, backgroundColor: 'rgba(250,249,246,0.10)' },
  searchText: { color: color.onInk, fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.4 },
  newest: { ...kit.column, overflow: 'hidden', justifyContent: 'flex-end', backgroundColor: '#1B1B18', borderBottomLeftRadius: corner.card, borderBottomRightRadius: corner.card },
  newestWords: { paddingBottom: 22 },
  fill: { width: '100%', height: '100%' },
  dim: { opacity: 0.88 },
  bucketEmpty: { ...kit.inset, gap: 6, paddingVertical: 18 },
  placeholderTitle: { ...voice.card, color: color.faint },
  searchHeader: { ...kit.column, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 20, paddingRight: 12, paddingBottom: 4 },
  searchTitle: { ...voice.section, color: color.onInk, flexShrink: 1 },
});
