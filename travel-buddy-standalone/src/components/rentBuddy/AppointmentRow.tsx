import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { router } from 'expo-router';
import { ArrowRight, CalendarClock } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';

interface AppointmentRowProps {
  city: string;
  tripId?: string;
  bookingDate?: string;
  service?: string;
  /** How many come along, when the questions were answered. */
  party?: string;
}

/** For whoever has a day and an hour already: the way to a Buddy who fits them. */
export function AppointmentRow({ city, tripId, bookingDate, service, party }: AppointmentRowProps) {
  return (
    <Pressable style={({ pressed }) => [s.appointment, pressed && s.pressed]} accessibilityRole="button" onPress={() =>
      router.push({ pathname: '/(rent-a-buddy)/appointments' as any, params: { market: city, tripId, bookingDate, service, party } })}>
      <CalendarClock size={25} strokeWidth={2.2} color={brand.ink} />
      <Text style={s.text}>Match a fixed appointment</Text>
      <ArrowRight size={21} strokeWidth={2.3} color={brand.ink} />
    </Pressable>
  );
}

const s = StyleSheet.create({
  appointment: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 66, marginHorizontal: 16, marginTop: 22, borderRadius: corner.tile, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: brand.tint },
  text: { ...voice.card, fontSize: 18, lineHeight: 23, color: brand.ink, flex: 1 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.9 },
});
