/**
 * ActiveLayoverPill — floating "resume layover" pill shown on the home tab
 * while a layover session is active.
 *
 * Geometry constants are exported so `useLayoverAwareBottomInset` can compute
 * the exact feed clearance needed when the pill is visible.
 */

// Re-export geometry constants so callers can import from either file.
export { LAYOVER_PILL_BOTTOM_OFFSET, LAYOVER_PILL_HEIGHT } from './layoverPillGeometry.ts';
import React from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronRight, Plane } from 'lucide-react-native';
import { brand, voice } from '../../theme/brand.ts';
import { TicketShape } from '../ui/Ticket.tsx';
import { useLayoverSessionContext } from '../../context/LayoverSessionContext.tsx';
import { fmtClock } from './layoverFormat.ts';
import { floatingTabBarMetrics } from '../navigation/floatingTabBarGeometry.ts';
import { LAYOVER_PILL_BOTTOM_OFFSET } from './layoverPillGeometry.ts';

export function ActiveLayoverPill() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { session, airport } = useLayoverSessionContext();
  const { fontScale } = useWindowDimensions();

  if (!session) return null;
  const label = airport?.iataCode ?? session.manualIata ?? 'Layover';
  const depLocal = fmtClock(session.departureTime, airport?.timezone).replace(/\s/g, '\u00A0'); // "10:46" and "AM" stay on one line

  return (
    <View style={[styles.wrap, { bottom: insets.bottom + LAYOVER_PILL_BOTTOM_OFFSET + floatingTabBarMetrics(fontScale).extraHeight }]} pointerEvents="box-none">
      <Pressable accessibilityRole="button" style={({ pressed }) => [styles.pill, pressed && styles.pressed]} onPress={() => router.push(`/layover/${session.id}` as any)}>
        <View style={styles.ticket}>
          <View style={StyleSheet.absoluteFill}><TicketShape width={34} height={24} tilted /></View>
          <View><Plane size={15} strokeWidth={2.3} color={brand.ink} /></View>
        </View>
        <Text style={styles.text} numberOfLines={2}>{/* the hour is never cut off: a small phone or large print takes a second line */}
          {label} layover · flight at {depLocal}
        </Text>
        <ChevronRight size={18} strokeWidth={2.3} color={brand.paper} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 40 },
  pill: {
    flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 44,
    backgroundColor: brand.ink, borderRadius: 999,
    paddingLeft: 11, paddingRight: 12, paddingVertical: 8,
    shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 12, shadowOffset: { width: 0, height: 4 },
    elevation: 6, maxWidth: '94%',
  },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
  ticket: { width: 34, height: 24, alignItems: 'center', justifyContent: 'center' },
  text: { ...voice.button, fontSize: 15, color: brand.paper, flexShrink: 1, fontVariant: ['tabular-nums'] },
});
