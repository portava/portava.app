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
import { Sparkles } from 'lucide-react-native';
import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx';
import {
  getOutputKindRecommendations, outputKindItemLabel, outputKindItemId,
  type OutputKind, type OutputKindItem,
} from '../../services/discoveryRecommendations.ts';
import { listPartialEmptyTitle, LIST_PARTIAL_EMPTY_BODY, type ListNoun } from '../../services/discoveryCoverageNotice.ts'; import { useReturns } from '../../hooks/useRefreshOnReturn.ts';
import { color, space, radius, type as t } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

/** The server's flag, read by name (api-server migration 3483). */
export const DISCOVERY_OUTPUT_KINDS_FLAG = 'discovery_output_kinds_enabled';

const TITLE: Record<OutputKind, string> = {
  trails: tr('discovery.trailsForYou'),
  shared_moments: tr('discovery.yourSharedMoments'),
  emerging_discoveries: tr('discovery.emergingNearby'),
};
const NOUN: Record<OutputKind, ListNoun> = {
  trails: 'trails',
  shared_moments: 'shared moments',
  emerging_discoveries: 'emerging places',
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

function RecommendationPage({ kind, destination }: Pick<Props, 'kind' | 'destination'>) {
  const [items, setItems] = useState<OutputKindItem[]>([]);
  const [failed, setFailed] = useState(false);
  const returns = useReturns();  // each one asks again: the items stay until the answer is here, and go when there is none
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

  if (failed) {
    return (
      <View style={styles.section} testID={`discovery-output-kind-${kind}-unavailable`}>
        <View style={styles.header}>
          <Sparkles size={14} color={color.faint} />
          <Text style={styles.title}>{TITLE[kind]}</Text>
        </View>
        <Text style={styles.noticeText}>{listPartialEmptyTitle(NOUN[kind])}</Text>
        <Text style={styles.noticeText}>{LIST_PARTIAL_EMPTY_BODY}</Text>
      </View>
    );
  }

  if (items.length === 0) return null;

  return (
    <View style={styles.section} testID={`discovery-output-kind-${kind}`}>
      <View style={styles.header}>
        <Sparkles size={14} color={color.signal} />
        <Text style={styles.title}>{TITLE[kind]}</Text>
      </View>
      <EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rail}>
        {items.map((item) => {
          const id = outputKindItemId(kind, item);
          return (
            <VisibleRecommendation key={id} item={kind==='trails'?'trail/'+id:kind==='shared_moments'?'moment/'+id:id} token={item.recommendationId} style={styles.card} testID={`discovery-output-kind-item-${id}`}>
              <Text style={styles.cardTitle} numberOfLines={2}>{outputKindItemLabel(kind, item) ?? ''}</Text>
            </VisibleRecommendation>
          );
        })}
      </EventMenuScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: space.xl },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: space.lg, marginBottom: space.sm },
  title: { ...t.bodyStrong, color: color.ink, fontSize: 15 },
  rail: { paddingHorizontal: space.lg, paddingEnd: space.md, gap: space.sm },
  card: { width: 160, padding: space.md, borderRadius: radius.md, backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze },
  cardTitle: { ...t.small, color: color.ink },
  noticeText: { ...t.small, color: color.mute, paddingHorizontal: space.lg, lineHeight: 19 },
});

export default DiscoveryOutputKindsRail;
