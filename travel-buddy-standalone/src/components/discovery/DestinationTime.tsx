import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Moon, Sun } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';

/**
 * The time in a city now, with a sun or a moon beside it: whether it is a good moment to be there is seen before it is
 * read. Light words, for a photograph. Draws nothing when the timezone is missing or unsupported.
 */
export function DestinationTime({ timezone, now, large }: { timezone?: string | null; now: number; large?: boolean }) {
  const clock = useMemo(() => {
    if (!timezone) return null;
    try {
      return new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    } catch {
      return null;
    }
  }, [timezone]);
  const parts = clock?.formatToParts?.(now);
  const hour = Number(parts?.find((part) => part.type === 'hour')?.value) % 24;
  const minute = Number(parts?.find((part) => part.type === 'minute')?.value);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  const Sky = hour < 6 || hour >= 19 ? Moon : Sun;
  return (
    <View style={styles.row}>
      <Sky size={large ? 17 : 14} color={brand.paper} strokeWidth={2.4} aria-hidden />
      <Text style={[styles.time, large && styles.large]}>
        {hour % 12 || 12}:{String(minute).padStart(2, '0')}{hour >= 12 ? ' PM' : ' AM'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  time: { flexShrink: 1, fontVariant: ['tabular-nums'], color: brand.paper, fontWeight: '700', fontSize: 14, lineHeight: 18, letterSpacing: -0.25 },
  large: { fontSize: 18, lineHeight: 23, letterSpacing: -0.45 },
});
