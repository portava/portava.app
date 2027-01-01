/**
 * HiddenGemsMediaScreen — the §4 "Hidden Gems Media" screen and the HIDDEN GEMS
 * lens (spec §3 / §4 / §5 / §16 / §16.2 / §40 / §46.1; census-media §19).
 *
 * It renders the §16 gem-STATE projection served by `GET /media/gems`
 * (MediaGemStateService) — derived state, bounded evidence, and an order from
 * `rankGems`, in which saves and visits are not inputs (§16.2). It replaces the
 * pre-existing `components/media/GemsFeed`, which the World shell used to mount
 * here and which is a ranked SOCIAL feed over `GET /media/gems-feed`.
 *
 * It honours all three §5 modes for this lens:
 *   • OVERVIEW — the §3 lens output as sections: Recently confirmed · Worth the
 *     detour · Still hidden · Seasonal · Access changed · Visit gently;
 *   • VISUAL   — all gems as arches side by side, with their own imagery, each carrying
 *     the §46.1 contour treatment;
 *   • MAP      — the one Media Map, gems only, drawn as §46.1 contoured zones
 *     (approximate) or contoured markers (place-level), restricted to the gems
 *     this lens itself disclosed.
 *
 * "The gem table did not answer" is never rendered as "no gems here": an
 * undetermined list is an error state, and a partially-determined one says so.
 */
import React, { useCallback, useMemo } from 'react';
import { View, Text, ScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import { color } from '../../../theme/tokens.ts';
import type { PresentationMode } from '../types/mediaContext.ts';
import type { HiddenGemLensItem, HiddenGemLensProjection } from '../types/hiddenGemMedia.ts';
import type { ProjectionResult } from '../types/media.ts';
import { gemsOffline } from '../../../services/media/mediaOffline.ts'; // §39: the lens served from cache on an outage (census-media §23.5, MD297)
import { useOfflineLens } from '../../../services/media/useOfflineLens.ts';
import { gemLensReadState, isGemLensEmpty, sectionGemLens } from '../state/gemLens.ts';
import type { MediaMapCluster } from '../state/mediaMapStore.ts';
import { HiddenGemCard } from '../components/HiddenGemCard.tsx';
import { LensStateView } from '../components/LensStateView.tsx';
import { MediaMapScreen } from './MediaMapScreen.tsx';
import { GAP, PageHead, PartHead, kit } from '../components/worldKit.tsx';

export interface HiddenGemsMediaScreenProps {
  mode: PresentationMode;
  /** Coarse city label — the scope `GET /media/gems` reads. */
  city?: string | null;
  /** Coarse viewport centre for Map mode. */
  center?: { lat: number; lng: number } | null;
  onOpenGem?: (gemId: string) => void;
}

/** Gems-only map: the lens contributes no perspective clusters. */
const NO_CLUSTERS = (): Promise<ProjectionResult<MediaMapCluster[]>> =>
  Promise.resolve({ ok: true as const, data: [] });

export function HiddenGemsMediaScreen({ mode, city = null, center = null, onOpenGem }: HiddenGemsMediaScreenProps) {
  const fetcher = useCallback(
    (opts: { signal: AbortSignal }) => gemsOffline({ city, signal: opts.signal }),
    [city],
  );
  const { state, reload, cachedLabel } = useOfflineLens<HiddenGemLensProjection>(fetcher, isGemLensEmpty, [city]);
  const lens = state.data;
  const readState = gemLensReadState(lens);
  const gemIds = useMemo(() => new Set((lens?.gems ?? []).map((g) => g.gemId)), [lens]);
  const open = useCallback((g: HiddenGemLensItem) => onOpenGem?.(g.gemId), [onOpenGem]);

  const headline = <PageHead title="Hidden gems" label={city ? `${city} · Hidden Gems` : 'Hidden Gems'} max={84}
    line={state.status === 'ready' && lens && readState !== 'list_unreadable' ? 'Protected discovery, shown by current condition, never by popularity.' : undefined} />;

  if (state.status !== 'ready' || !lens || readState === 'list_unreadable') {
    const unreadable = state.status === 'error' || (state.status === 'ready' && readState === 'list_unreadable');
    return (
      <ScrollView contentContainerStyle={kit.page} showsVerticalScrollIndicator={false}>
      {headline}
      <LensStateView inline
        status={unreadable ? 'error' : state.status === 'idle' ? 'loading' : state.status}
        title={unreadable ? 'Hidden gems could not be read' : 'No hidden gems here yet'}
        message={
          unreadable
            ? 'We could not read gem conditions right now. That is not the same as there being none here.'
            : 'Hidden gems appear here once they are confirmed and safe to share. Protected places never do.'
        }
        onRetry={reload}
      />
      </ScrollView>
    );
  }

  if (mode === 'map') {
    return (
      <MediaMapScreen
        city={city}
        center={center}
        loadClusters={NO_CLUSTERS}
        includeGems
        allowGemIds={gemIds}
        reloadKey={lens.generatedAt ?? ''}
        title="Hidden Gems"
        emptyTitle="No hidden gems on the map yet"
        emptyMessage="Gems appear as contoured areas once the map can place them, never as an exact point."
        onOpenGem={onOpenGem}
      />
    );
  }

  const partial =
    readState === 'state_partial' ? (
      <Text style={styles.partial} testID="gem-lens-partial">
        Some gem conditions could not be read just now. States shown may be incomplete.
      </Text>
    ) : null;

  const notes = cachedLabel || partial ? (
    <View style={styles.notes}>
      {cachedLabel ? <Text style={styles.partial} testID="gem-lens-cached">{cachedLabel}</Text> : null}
      {partial}
    </View>
  ) : null;

  if (mode === 'visual') {
    return (
      <ScrollView contentContainerStyle={kit.page} showsVerticalScrollIndicator={false} testID="gem-lens-visual">
        {headline}
        {notes}
        <Arches gems={lens.gems} onOpen={open} />
      </ScrollView>
    );
  }

  // OVERVIEW (the lens default).
  const sections = sectionGemLens(lens.gems);
  return (
    <ScrollView contentContainerStyle={kit.page} showsVerticalScrollIndicator={false} testID="gem-lens-overview">
      {headline}
      {notes}
      {sections.map((section) => (
        <View key={section.key} testID={`gem-section-${section.key}`}>
          <PartHead title={section.label} />
          <Arches gems={section.gems} onOpen={open} />
        </View>
      ))}
    </ScrollView>
  );
}

/** Two arches beside each other. An odd one stands first and alone, as wide as both. */
function Arches({ gems, onOpen }: { gems: readonly HiddenGemLensItem[]; onOpen: (gem: HiddenGemLensItem) => void }) {
  const { fontScale } = useWindowDimensions(), single = fontScale > 1.35, odd = single ? gems.length : gems.length % 2;
  const pairs: HiddenGemLensItem[][] = [];
  for (let i = odd; i < gems.length; i += 2) pairs.push(gems.slice(i, i + 2));
  return (
    <View style={styles.arches}>
      {gems.slice(0, odd).map((g) => <HiddenGemCard key={g.gemId} gem={g} onOpen={onOpen} />)}
      {pairs.map((pair) => (
        <View key={pair[0].gemId} style={styles.pair}>
          {pair.map((g) => <HiddenGemCard key={g.gemId} gem={g} variant="tile" onOpen={onOpen} />)}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  notes: { ...kit.inset, gap: 4, marginTop: -26 },
  partial: { color: color.warn, fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2 },
  arches: { ...kit.inset, gap: GAP + 4 },
  pair: { flexDirection: 'row', alignItems: 'stretch', gap: GAP + 4 },
});
