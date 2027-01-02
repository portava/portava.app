/**
 * DiscoveryOutputKindsRail — one strip for one of `01` §4's three output kinds
 * PDE ranks and nothing on the client asked for: Trails, Shared Moments and
 * emerging discoveries (census-discovery §94, lane W11-X2; §91.7 item 2; DC-01).
 *
 * GATED ON THE SERVER'S OWN FLAG. `discovery_output_kinds_enabled` (3483,
 * seeded FALSE) is read through FeatureFlagsContext, which fails soft to OFF.
 * With it off — or the viewer signed out, or emerging discoveries asked for
 * with no destination — the rail renders nothing and sends NO request, so the
 * For You tab is byte-identical to before (DiscoveryOutputKindsRail.component
 * test O1/O2).
 *
 * WHAT IT SAYS. The server's page in the server's order. An empty page renders
 * nothing: absence is not an error. A failed read (`unavailable`, the route's
 * 503) is never that silence: it gets the browse list's no-rows sentence from
 * register D-W10-S1-2 ("Some trails couldn’t be loaded just now" / "This is on
 * our side, not your filters…"), the same rule DiscoveryEventPostsRail follows.
 * A transport failure, a 404 (flag off at the server) and a sign-out render
 * nothing, as the event rail's transport failure does.
 *
 * READ-ONLY CARDS. The client has no Trail or emerging-place screen to open, so
 * a card names the item and does not navigate (register D-W11X2-6).
 */
import {VisibleRecommendation} from './VisibleRecommendation.tsx';
import {EventMenuScrollView} from '../../features/eventMenu/EventMenuScrollView.tsx';
import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx';
import {
  getOutputKindRecommendations, outputKindItemLabel, outputKindItemId,
  type OutputKind, type OutputKindItem,
} from '../../services/discoveryRecommendations.ts';
import { listPartialEmptyTitle, LIST_PARTIAL_EMPTY_BODY } from '../../services/discoveryCoverageNotice.ts'; import { useReturns } from '../../hooks/useRefreshOnReturn.ts'; import { CardsInViewContext } from '../../hooks/useCardRecheck.ts'; import { useServedItemsRecheck } from '../../hooks/useServedItemsRecheck.ts'; import { outputKindsStillShown } from '../../services/cardRecheck.ts';
import { brand, corner, voice } from '../../theme/brand.ts';

/** The server's flag, read by name (api-server migration 3483). */
export const DISCOVERY_OUTPUT_KINDS_FLAG = 'discovery_output_kinds_enabled';

const TITLE: Record<OutputKind, string> = {
  trails: 'Trails for you',
  shared_moments: 'Your shared moments',
  emerging_discoveries: 'Emerging nearby',
};
const NOUN: Record<OutputKind, string> = {
  trails: 'trails',
  shared_moments: 'shared moments',
  emerging_discoveries: 'emerging places',
};

/** Each rail has its own ground, so that two of them under each other are not one. */
const LOOK: Record<OutputKind, { ground: string; words: string }> = {
  trails: { ground: brand.ink, words: brand.paper },
  shared_moments: { ground: brand.orange, words: brand.ink },
  emerging_discoveries: { ground: brand.tint, words: brand.ink },
};

interface Props {
  kind: OutputKind;
  destination: string | null;
  /** The viewer is signed in: every order this route serves is the viewer's own. */
  enabled: boolean; /** census-discovery §98: bumped by the tab's pull-to-refresh. */ refreshKey?: number;
}

export function DiscoveryOutputKindsRail({ kind, destination, enabled, refreshKey = 0 }: Props) {  // census-discovery §98: refreshKey is the tab's pull-to-refresh, so "try again" can be done
  const flagOn = useFeatureFlags().isEnabled(DISCOVERY_OUTPUT_KINDS_FLAG);
  const active = enabled && flagOn && (kind !== 'emerging_discoveries' || !!destination);
  if (!active) return null;
  // Drop the previous viewport and its visibility bindings on refresh, even
  // while the next page is pending. The parent already keys on audience.
  return <RecommendationPage key={JSON.stringify([kind, destination, refreshKey])}
    kind={kind} destination={destination} />;
}

/** The name of the item in its impression row. */
function servedItem(kind: OutputKind, item: OutputKindItem): string {
  const id = outputKindItemId(kind, item);
  return kind === 'trails' ? `trail/${id}` : kind === 'shared_moments' ? `moment/${id}` : id;
}

function RecommendationPage({ kind, destination }: Pick<Props, 'kind' | 'destination'>) {
  const [items, setItems] = useState<OutputKindItem[]>([]);
  const [failed, setFailed] = useState(false);
  const returns = useReturns(false);  // each one asks again: the items stay until the answer is here, and go when there is none
  useEffect(() => {
    let cancelled = false;
    getOutputKindRecommendations(kind, { destination })
      .then((r) => {
        if (cancelled) return;
        if (r.ok) { setItems(r.items); setFailed(false); return; }
        setItems([]);
        setFailed(r.reason === 'unavailable');
      })
      .catch(() => { if (!cancelled) { setItems([]); setFailed(false); } });
    return () => { cancelled = true; };
  }, [kind, destination, returns]);

  const idOf = (item: OutputKindItem) => outputKindItemId(kind, item).replace(/^db\//, '');
  const cards = useServedItemsRecheck(items.map((item) => [servedItem(kind, item), idOf(item)]),
    (ids, signal) => outputKindsStillShown(kind, destination, ids, signal), (gone) => setItems((now) => now.filter((item) => !gone.has(idOf(item)))));

  if (failed) {
    return (
      <View style={styles.section} testID={`discovery-output-kind-${kind}-unavailable`}>
        <Text accessibilityRole="header" style={styles.title}>{TITLE[kind]}</Text>
        <Text style={styles.noticeText}>{listPartialEmptyTitle(NOUN[kind])}</Text>
        <Text style={styles.noticeText}>{LIST_PARTIAL_EMPTY_BODY}</Text>
      </View>
    );
  }

  if (items.length === 0) return null;

  return (
    <View style={styles.section} testID={`discovery-output-kind-${kind}`}>
      <Text accessibilityRole="header" style={styles.title}>{TITLE[kind]}</Text>
      <CardsInViewContext.Provider value={cards}><EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rail}>
        {items.map((item) => {
          const id = outputKindItemId(kind, item);
          return (
            <VisibleRecommendation key={id} item={servedItem(kind, item)} token={item.recommendationId} style={[styles.card, { backgroundColor: LOOK[kind].ground }]} testID={`discovery-output-kind-item-${id}`}>
              <Text style={[styles.cardTitle, { color: LOOK[kind].words }]} numberOfLines={3}>{outputKindItemLabel(kind, item) ?? ''}</Text>
            </VisibleRecommendation>
          );
        })}
      </EventMenuScrollView></CardsInViewContext.Provider>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: 34 },
  title: { ...voice.section, color: brand.ink, paddingHorizontal: 20, marginBottom: 14 },
  rail: { paddingHorizontal: 16, gap: 10 },
  card: { width: 204, minHeight: 138, justifyContent: 'flex-end', padding: 18, borderRadius: corner.tile },
  cardTitle: { ...voice.card },
  noticeText: { fontSize: 16, lineHeight: 23, letterSpacing: -0.25, color: brand.secondary, paddingHorizontal: 20 },
});

export default DiscoveryOutputKindsRail;
