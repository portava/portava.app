import React, { useEffect, useState } from 'react';
import { AppState, StyleSheet, Text } from 'react-native';
import { color, space, type as t } from '../../../theme/tokens.ts';

export function PlaceCrowdWarning({ validUntil, unavailable }: { validUntil?: string | number | null; unavailable?: boolean }) {
  const expires = typeof validUntil === 'number' ? validUntil : validUntil ? Date.parse(validUntil) : NaN;
  const [clock, setClock] = useState(Date.now);
  const current = Math.max(clock, Date.now());
  useEffect(() => {
    if (!Number.isFinite(expires) || expires <= current) return;
    const tick = () => setClock(Date.now());
    const timer = setTimeout(tick, Math.min(expires - current, 2_147_483_647));
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') tick(); });
    return () => { clearTimeout(timer); subscription.remove(); };
  }, [expires, current]);
  if (unavailable) return (
    <Text accessibilityLiveRegion="polite" style={styles.unavailable}>Current crowd conditions could not be checked.</Text>
  );
  if (!Number.isFinite(expires) || expires <= current) return null;
  return (
    <Text accessibilityRole="alert" style={styles.notice}>
      Unsafe crowding reported at this place.
    </Text>
  );
}

const styles = StyleSheet.create({
  unavailable: { ...t.small, color: color.mute, margin: space.lg },
  notice: { ...t.body, color: color.ink, borderLeftWidth: 3, borderLeftColor: color.signalStrong, margin: space.lg, paddingLeft: space.md },
});
