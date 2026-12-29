import React, { useMemo } from 'react';
import { StyleSheet, Text } from 'react-native';
import { brand } from '../../theme/brand.ts';

/** Keep the city selectable even when its timezone is missing or unsupported. */
export function DestinationTime({ timezone, now }: { timezone?: string | null; now: number }) {
  const clock = useMemo(() => {
    if (!timezone) return null;
    try {
      return new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', minute: '2-digit' });
    } catch {
      return null;
    }
  }, [timezone]);
  return clock ? <Text style={styles.time}>{clock.format(now)}</Text> : null;
}

const styles = StyleSheet.create({
  time: { fontVariant: ['tabular-nums'], color: brand.secondary, fontWeight: '500', fontSize: 13 },
});
