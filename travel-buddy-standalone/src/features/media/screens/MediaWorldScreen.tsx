/**
 * MediaWorldScreen — the NOW / World dashboard (spec §4.1/§20).
 *
 * The DEFAULT Media page: a visual dashboard of the world, NOT a list of
 * creator posts (§4.1, §46.2). From the top:
 *   - the lead          (the first place that is changing, as wide as the screen, with the headline on it)
 *   - ChangingNow cards (what else is shifting right now)
 *   - CityVisualPulse   (city visual state: An Thuong ↑ Building …)
 *   - the crowd flow    (where the night is moving)
 *   - ForYouNowStrip    (Nightlife · 18 fresh perspectives …)
 *
 * The controls of the shell float over the lead (`top` is the room they take), and get a ground of ink as soon as it has
 * been scrolled past (`onOverPhoto`).
 *
 * Presentation modes (§5): Overview (the dashboard), Map (the one Media Map —
 * MediaMapScreen, place-level clusters positioned by the canonical Map), and
 * Time (MediaTimelineScreen: the §17 rail with observed-vs-forecast styling).
 *
 * All content comes from a projection the parent loads; this screen only reads
 * it and renders empty/loading/error cleanly.
 */
import React, { useEffect, useRef } from 'react';
import { View, ScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import type { WorldViewState } from '../state/worldState.ts';
import type { PresentationMode, CityVisualZone, ChangingNowItem, ForYouNowItem } from '../types/mediaContext.ts';
import type { MediaProjection } from '../types/media.ts';
import { CityVisualPulse } from '../components/CityVisualPulse.tsx';
import { ForYouNowStrip } from '../components/ForYouNowStrip.tsx';
import { ChangingNowCard } from '../components/ChangingNowCard.tsx';
import { CityLead } from '../components/CityLead.tsx';
import { FOOT, Mosaic, PageHead, PartHead, useRoom } from '../components/worldKit.tsx';
import { useNowCovers } from '../hooks/useNowCovers.ts';
import { MediaTimelineScreen } from './MediaTimelineScreen.tsx';
import { LensStateView } from '../components/LensStateView.tsx';
import { MediaMapScreen } from './MediaMapScreen.tsx';
import type { MediaMapCluster } from '../state/mediaMapStore.ts'; import { NowCrowdFlowSection } from '../components/CrowdFlowCard.tsx'; // §22 "where the night is moving" (census-media MD162 §51): imported on this line so no cited line below moves

export interface MediaWorldScreenProps {
  state: WorldViewState;
  mode: PresentationMode;
  onReload?: () => void;
  onSelectZone?: (zone: CityVisualZone) => void;
  onOpenChanging?: (item: ChangingNowItem) => void;
  onWhyThis?: (item: ChangingNowItem) => void;
  /** A hidden gem on the map (its row or its zone). */
  onOpenGem?: (gemId: string) => void;
  onSelectForYou?: (item: ForYouNowItem) => void; city?: string | null; center?: { lat: number; lng: number } | null; onOpenCluster?: (cluster: MediaMapCluster) => void; onOpenMedia?: (media: MediaProjection) => void;
  /** "as of" line of the dashboard (§39), under its headline. */
  asOfLabel?: string | null;
  /** The height of the controls floating over the dashboard. */
  top?: number;
  /** Told whether a picture lies under those controls right now. */
  onOverPhoto?: (over: boolean) => void;
}

export function MediaWorldScreen({
  state,
  mode,
  onReload,
  onSelectZone,
  onOpenChanging,
  onWhyThis,
  onOpenGem,
  onSelectForYou, city = null, center = null, onOpenCluster, onOpenMedia, asOfLabel = null, top = 0, onOverPhoto,
}: MediaWorldScreenProps) {
  const window = useWindowDimensions(), [room, onLayout] = useRoom(), photoUnder = useRef(false);
  const pictures = mode !== 'time' && mode !== 'map' && state.status !== 'error' && (state.data?.cityVisualState.length ?? 0) + (state.data?.changingNow.length ?? 0) > 0;
  const covers = useNowCovers({ city: city ?? state.data?.city?.name ?? null, wanted: pictures, refreshKey: state.data?.generatedAt ?? null });
  // The controls have to be told when the page changes to one without a picture, not only when it is scrolled.
  const setOver = (over: boolean) => { if (photoUnder.current !== over) { photoUnder.current = over; onOverPhoto?.(over); } };
  const showsLead = pictures && state.status !== 'loading' && state.status !== 'idle' && state.status !== 'empty';
  useEffect(() => { setOver(showsLead); }, [showsLead]); // eslint-disable-line react-hooks/exhaustive-deps

  // Time mode is its own projection (GET /media/timeline), so it stands on its
  // own regardless of the World dashboard load — render it first.
  if (mode === 'time') {
    return <MediaTimelineScreen onOpenMedia={onOpenMedia} />;
  }

  const world = state.data, cityLabel = city ?? world?.city?.name ?? null;
  const showEmptyOrLoading =
    state.status === 'loading' || state.status === 'empty' || state.status === 'error' || !world;
  const headline = (max: number) => (
    <PageHead title={cityLabel ? `${cityLabel} now` : 'Around you now'} label={cityLabel ? `${cityLabel} · Around you now` : 'Around you now'} line={asOfLabel ?? undefined} max={max} />
  );
  let emptyState: React.ReactNode = null;

  if (showEmptyOrLoading && mode !== 'map') { // Map, like Time, loads its own projection
    emptyState = (
      <LensStateView
        status={state.status === 'idle' ? 'loading' : state.status}
        title={state.status === 'error' ? 'World couldn’t load' : 'No recent posts here'}
        message={
          state.status === 'error'
            ? 'Try again to load recent activity.'
            : 'Photos and videos shared around this area will appear here.'
        }
        onRetry={onReload}
        inline
      />
    );
    if (state.status !== 'empty' || !world) {
      return (
        <ScrollView contentContainerStyle={[styles.content, { paddingTop: top + 14 }]} showsVerticalScrollIndicator={false}>
          {headline(84)}
          {emptyState}
        </ScrollView>
      );
    }
  }

  if (mode === 'map') {
    // NOW → Map: the one Media Map — world perspective counts positioned by the
    // canonical Map, plus §46.1 gem zones. Loads its own projections.
    return (
      <MediaMapScreen
        city={city ?? world?.city?.name ?? null}
        center={center}
        includeGems
        onOpenGem={onOpenGem}
        onOpenCluster={onOpenCluster}
      />
    );
  }
  if (!world) return null; // unreachable: showEmptyOrLoading covers it; narrows the type

  // The lead is the first changing place, if there is a picture of it. Else the most covered place that has one.
  const coverOf = (placeId?: string | null) => (placeId ? covers.get(placeId) ?? null : null);
  const first = world.changingNow[0], leads = first !== undefined && (!!first.heroMedia?.[0]?.thumbnailUrl || coverOf(first.placeId) !== null);
  const changing = leads ? world.changingNow.slice(1) : world.changingNow;
  const seen = leads ? null : [...world.cityVisualState].sort((a, b) => (b.perspectiveCount ?? 0) - (a.perspectiveCount ?? 0))
    .flatMap((z) => { const cover = coverOf(z.id); return cover ? [{ name: z.name, cover }] : []; })[0] ?? null;
  const height = Math.round(Math.max(540, Math.min(window.height * 0.82, 880)));

  // Overview (default dashboard)
  return (
    <ScrollView contentContainerStyle={[styles.content, !showsLead && { paddingTop: top + 14 }]} showsVerticalScrollIndicator={false} onLayout={onLayout}
      scrollEventThrottle={32} onScroll={(event) => { if (showsLead) setOver(event.nativeEvent.contentOffset.y < height - top - 170); }}>
      {!showsLead ? headline(84) : leads ? (
        <ChangingNowCard item={first} cover={coverOf(first.placeId)} width={room} height={height} top={top} lead={headline(92)} onPress={onOpenChanging} onWhyThis={onWhyThis} />
      ) : (
        <CityLead city={cityLabel} seen={seen} width={room} height={height} top={top}>{headline(92)}</CityLead>
      )}

      {changing.length > 0 ? (
        <View>
          <PartHead title={leads ? 'Also changing now' : 'Changing now'} />
          <Mosaic items={changing} keyOf={(item) => item.id} low={changing.some((item) => item.uncertaintyLabel) ? 236 : 196}>
            {(item, box) => (
              <ChangingNowCard item={item} cover={coverOf(item.placeId)} width={box.width} height={box.height} onPress={onOpenChanging} onWhyThis={onWhyThis} />
            )}
          </Mosaic>
        </View>
      ) : null}

      {world.cityVisualState.length > 0 ? <CityVisualPulse zones={world.cityVisualState} onSelectZone={onSelectZone} /> : null}

      {/* §22 WHERE THE NIGHT IS MOVING (census-media MD162 §51): the gateway's
          crowd flows, each end paired with its zone's recent perspectives.
          Renders nothing unless a served flow pairs — never "nothing is moving". */}
      <NowCrowdFlowSection
        city={city ?? world.city?.name ?? null}
        center={center}
        refreshKey={world.generatedAt ?? null}
        onOpenEnd={onOpenCluster}
        emptyState={emptyState}
      />

      {world.forYouNow.length > 0 ? <ForYouNowStrip items={world.forYouNow} onSelect={onSelectForYou} /> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { flexGrow: 1, gap: 44, paddingBottom: FOOT },
});
