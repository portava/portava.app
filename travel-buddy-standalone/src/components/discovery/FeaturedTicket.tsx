import React from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { ArrowUpRight } from 'lucide-react-native';
import { brand, corner } from '../../theme/brand.ts';
import { spokenValue } from '../../lib/spokenValue.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { TicketTear } from '../ui/Ticket.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';

/** This week's picks as a ticket: a photograph for the body, and an orange stub to tear off. `count` is null until it is known. */
export function FeaturedTicket({ count, onOpen }: { count: number | null; onOpen: () => void }) {
  const { fontScale } = useWindowDimensions();
  const picks = count != null && `${count} pick${count === 1 ? '' : 's'}`;
  return (
    <Pressable
      style={({ pressed }) => [s.ticket, pressed && s.pressed]}
      onPress={onOpen}
      accessibilityRole="button"
      accessibilityLabel="Featured by Rumazi: see this week's top picks" accessibilityValue={spokenValue(picks && `${picks} this week`)}
    >
      <CityPhoto scene="coast" width={760} height={420} style={s.body}>
        {/* The words begin above the foot of the photograph, so their side of it is darker too. */}
        <LinearGradient colors={['rgba(20,20,22,0.74)', 'rgba(20,20,22,0.1)']} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={StyleSheet.absoluteFill} pointerEvents="none" />
        <TiltHeading lead={picks ? `${picks} this` : 'Top picks this'} accent="week." size={Math.round(29 / Math.max(1, Math.min(fontScale, 1.3)))} color={brand.paper} />
        <Text style={s.by}>Featured by Rumazi</Text>
      </CityPhoto>
      <TicketTear vertical ground={brand.paper} line="#7E2414" />
      <View style={s.stub}><ArrowUpRight size={30} strokeWidth={2.4} color={brand.ink} /></View>
    </Pressable>
  );
}

const s = StyleSheet.create({
  ticket: { flexDirection: 'row', marginHorizontal: 16, borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.orange },
  body: { flex: 1, minHeight: 152, justifyContent: 'flex-end', paddingHorizontal: 18, paddingBottom: 15, paddingTop: 40 },
  by: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: brand.paper },
  stub: { width: 58, alignItems: 'center', justifyContent: 'center', paddingRight: 12 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
});
