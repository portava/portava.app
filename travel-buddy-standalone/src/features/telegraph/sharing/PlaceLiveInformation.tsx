import React, { useEffect, useState } from 'react';
import { AppState, Text, View } from 'react-native';
import { currentPlaceClaims, type PlaceLiveInformation as LiveInformation } from './placeLiveInformation.ts';
import { useTelegraphPalette } from '../theme/telegraphTheme.ts';

/** What is said about the place now, and nothing once it has expired: drawn below, and spoken by a card whose own label hides what is drawn in it. */
export function useCurrentPlaceClaims(value?: LiveInformation): string[] {
  'use no memo';
  const [now, setNow] = useState(Date.now);
  const expiry = value?.expiresAtMs;
  useEffect(() => {
    const tick = () => setNow(previous => Math.max(Date.now(), previous + 1));
    const remaining = typeof expiry === 'number' ? expiry - Date.now() : 0;
    const timer = remaining > 0 ? setTimeout(tick, Math.min(remaining, 2_147_483_647)) : undefined;
    const listener = AppState.addEventListener('change', state => { if (state === 'active') tick(); });
    return () => { if (timer) clearTimeout(timer); listener.remove(); };
  }, [expiry, now]);
  return currentPlaceClaims(value, Math.max(now, Date.now()));
}

export function PlaceLiveInformation({ value, textColor }: { value?: LiveInformation; textColor?: string }) {
  const palette = useTelegraphPalette(), claims = useCurrentPlaceClaims(value);
  if (!claims.length) return null;
  return <View testID="telegraph-place-live-information" style={{ gap: 3, paddingVertical: 6 }}>
    <Text style={{ color: textColor ?? palette.mute, fontSize: 13, lineHeight: 17, fontWeight: '600' }}>Current place information</Text>
    {claims.map((claim, index) => <Text key={`${index}:${claim}`} style={{ color: textColor ?? palette.recvText, fontSize: 14, lineHeight: 19 }}>{claim}</Text>)}
  </View>;
}
