/**
 * CrowdFlowCard — "WHERE THE NIGHT IS MOVING" in the NOW lens (spec §22 Crowd
 * Flow Integration; census-media MD162 §51; lead ruling D-26d).
 *
 *   Where the night is moving
 *   Beachfront        12 perspectives ● Fresh
 *        ↓
 *   An Thuong          8 perspectives ● Recent
 *   Activity appears to be moving toward An Thuong
 *
 * It is the one band of the page in the orange of the app: orange marks what is
 * live, and a served flow is live or it is not here.
 *
 * "Never expose individual routes." The card draws NO map, NO line and NO
 * coordinate: two zone names the Map gateway published, the spec's own "↓"
 * between them, the perspective counts at each zone's listed places, and the
 * spec's sentence about the destination zone. A flow's cohort size, its zone
 * ids, its geometry and its signal families are never rendered. Nothing here
 * names a person, a time a person moved, or a photo's author.
 *
 * No empty state, on purpose: with no flow to pair — flags off, a failed read,
 * an unread or partial end, nothing recent at either end — the card renders
 * nothing, so a failure is never shown as "the night is quiet".
 *
 * An end with recent perspectives opens its busiest place through the same §14
 * cluster opener the Media Map uses (`onOpenEnd`). An end with none shows its
 * name only — never "no perspectives here", which the client cannot know.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { ArrowDown } from 'lucide-react-native';
import { brand, voice } from '../../../theme/brand.ts';
import { FreshnessBadge } from './FreshnessBadge.tsx'; import { freshnessClassLabel } from '../state/freshness.ts';
import type { MediaMapCluster } from '../state/mediaMapStore.ts';
import type { NightFlowCardModel, NightFlowEndView } from '../state/crowdFlowPairing.ts';
import { EDGE, COLUMN, kit, nameSize, useRoom } from './worldKit.tsx';
import { useMediaCrowdFlow } from '../hooks/useMediaCrowdFlow.ts'; import { spokenValue } from '../../../lib/spokenValue.ts';

export const NIGHT_FLOW_HEADING = 'Where the night is moving';

export interface CrowdFlowCardProps {
  cards: readonly NightFlowCardModel[];
  /** Open an end's busiest recent place (the §14 cluster opener). */
  onOpenEnd?: (cluster: MediaMapCluster) => void;
}

function perspectivesLabel(n: number): string {
  return `${n} ${n === 1 ? 'perspective' : 'perspectives'}`;
}

function FlowEnd({
  end,
  onOpenEnd,
  testID,
}: {
  end: NightFlowEndView;
  onOpenEnd?: (cluster: MediaMapCluster) => void;
  testID: string;
}) {
  const [room, onLayout] = useRoom(COLUMN - 2 * EDGE), { fontScale } = useWindowDimensions();
  const size = nameSize(end.name, room / Math.max(1, fontScale), 40, 24);
  const paired = end.perspectiveCount > 0;
  const top = end.top;
  const pressable = paired && top !== null && onOpenEnd !== undefined;
  return (
    <Pressable
      onLayout={onLayout}
      style={({ pressed }) => [styles.end, pressed && pressable && kit.pressed]}
      onPress={pressable ? () => onOpenEnd!(top!) : undefined}
      disabled={!pressable}
      accessibilityRole={pressable ? 'button' : undefined}
      accessibilityLabel={paired ? `${end.name}, ${perspectivesLabel(end.perspectiveCount)}` : end.name} accessibilityValue={spokenValue(paired && end.freshness && freshnessClassLabel(end.freshness))}
      testID={testID}
    >
      <Text style={[styles.zoneName, { fontSize: size, lineHeight: Math.ceil(size * 1.05), letterSpacing: -0.04 * size }]} numberOfLines={2}>
        {end.name}
      </Text>
      {paired ? (
        <View style={styles.endMeta}>
          <Text style={styles.count}>{perspectivesLabel(end.perspectiveCount)}</Text>
          {end.freshness ? <FreshnessBadge onPhoto freshness={end.freshness} /> : null}
        </View>
      ) : null}
    </Pressable>
  );
}

export function CrowdFlowCard({ cards, onOpenEnd }: CrowdFlowCardProps) {
  if (cards.length === 0) return null;
  return (
    <View style={styles.card} testID="night-flow-card">
      <Text style={styles.heading} accessibilityRole="header">
        {NIGHT_FLOW_HEADING}
      </Text>
      {cards.map((c, i) => (
        <View key={c.key} style={styles.flow} testID={`night-flow-${i}`}>
          <FlowEnd end={c.from} onOpenEnd={onOpenEnd} testID={`night-flow-${i}-from`} />
          <View accessible accessibilityRole="image" accessibilityLabel="toward"><ArrowDown size={34} color={brand.ink} strokeWidth={2.8} /></View>
          <FlowEnd end={c.to} onOpenEnd={onOpenEnd} testID={`night-flow-${i}-to`} />
          <Text style={styles.sentence}>{c.sentence}</Text>
        </View>
      ))}
    </View>
  );
}

export interface NowCrowdFlowSectionProps {
  /** The coarse city label `GET /media/map` reads. */
  city: string | null;
  /** The viewer's coarse location. Null ⇒ nothing is read and nothing renders. */
  center: { lat: number; lng: number } | null;
  /** Re-read when the World dashboard reloads. */
  refreshKey?: string | null;
  onOpenEnd?: (cluster: MediaMapCluster) => void;
  style?: StyleProp<ViewStyle>;
  emptyState?: React.ReactNode;
}

/** The NOW lens's mount: reads, pairs, and renders the card — or nothing. */
export function NowCrowdFlowSection({ city, center, refreshKey = null, onOpenEnd, style, emptyState = null }: NowCrowdFlowSectionProps) {
  const cards = useMediaCrowdFlow({ city, center, refreshKey });
  if (cards.length === 0) return emptyState;
  return (
    <View style={style}>
      <CrowdFlowCard cards={cards} onOpenEnd={onOpenEnd} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: brand.orange, paddingVertical: 34, gap: 26 },
  heading: { ...voice.section, color: brand.ink, width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE },
  flow: { gap: 8, width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE },
  end: { gap: 7, minHeight: 44, justifyContent: 'center' },
  zoneName: { color: brand.ink, fontWeight: '900' },
  endMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  count: { color: brand.ink, fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3 },
  sentence: { color: brand.ink, fontSize: 17, lineHeight: 23, fontWeight: '500', letterSpacing: -0.25, marginTop: 8 },
});
