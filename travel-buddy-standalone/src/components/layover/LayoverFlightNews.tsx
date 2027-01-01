/**
 * LayoverFlightNews — the short way from the flight times to "Your flight", where a new time, a delay or a cancellation
 * is reported.
 *
 * That chapter stands near the end of a long page, and somebody who hears of a delay at the gate cannot look for it.
 * This holds no form: there is one of each, and this goes there. It stands once on the page, under the flight times:
 * in the clock at the top, or in the return card while that one stands above the clock.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ArrowDown, PlaneTakeoff } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';
import { lay, press } from './layoverKit.tsx';
import { fmtClock, inOnePiece } from './layoverFormat.ts';
import { flightNews, overviewDisruptionOf } from './layoverDisruptionView.ts'; import type { LayoverReentryContext } from '../../services/layover.ts';

/** What it stands on: the ink of the clock, the return card on that same ink, or its orange. */
export type NewsGround = 'ink' | 'line' | 'orange';

export function LayoverFlightNews({ disruption, reentry, departureTime, clockKnown, timezone, on, onPress }: {
  /** The overview's `disruption` member, as it came. */
  disruption: unknown; /** What Trips has of the flight of somebody who is back, and the departure time that the page shows. */ reentry?: LayoverReentryContext | null; departureTime: string; clockKnown?: boolean; timezone: string | null; on: NewsGround; onPress: () => void;
}) {
  const news = flightNews(overviewDisruptionOf(disruption), (iso) => inOnePiece(fmtClock(iso, timezone)), { reentry, departureTime, clockKnown });
  const dark = on !== 'orange', ink = dark ? brand.paper : brand.ink;
  return (
    <Pressable
      testID="layover-flight-news"
      accessibilityRole="button"
      accessibilityHint="Goes to Your flight on this page"
      style={press(styles.row, on === 'ink' ? styles.onInk : on === 'line' ? styles.onLine : styles.onOrange)}
      onPress={onPress}
    >
      <PlaneTakeoff size={21} strokeWidth={2.3} color={dark && news.recorded ? brand.accent : ink} style={styles.icon} />
      <View style={styles.words}>
        <Text style={[lay.label, { color: ink }]} testID="layover-flight-news-title">{news.title}</Text>
        <Text style={[lay.quiet, dark && styles.quietOnInk]} testID="layover-flight-news-detail">{news.detail}</Text>
      </View>
      <ArrowDown size={20} strokeWidth={2.5} color={ink} style={styles.icon} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 22, paddingHorizontal: 16, paddingVertical: 9 },
  onInk: { backgroundColor: brand.inkLine },
  onLine: { backgroundColor: brand.ink },
  onOrange: { backgroundColor: brand.paper },
  icon: { flexShrink: 0 },
  words: { flex: 1, minWidth: 0 },
  quietOnInk: { color: brand.onInk },
});
