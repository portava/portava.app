/**
 * MeetupAreaPreview.web.tsx — honest web fallback for the buddy profile
 * meetup-area map.
 *
 * MapLibre React Native is native-only. Metro picks THIS file on web so the
 * native MeetupAreaPreview.tsx is never compiled there. No fake map — just a
 * clear "view on mobile" notice with the same privacy framing.
 *
 * Props match MeetupAreaPreview.tsx exactly so the screen can import without
 * platform guards.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { MapPin } from 'lucide-react-native';
import { space } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { field } from '../ui/formKit.tsx';

export interface MeetupAreaPreviewProps {
  lat: number;
  lng: number;
}

export function MeetupAreaPreview(_props: MeetupAreaPreviewProps) {
  return (
    <View style={s.placeholder}>
      <MapPin size={34} strokeWidth={2.1} color={brand.orange} />
      <Text style={s.title}>Approximate meetup area pinned</Text>
      <Text style={s.body}>
        This buddy has pinned a rough meetup area (never an exact point). Open
        Rumazi on your phone to see it on the map.
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  placeholder: { backgroundColor: brand.soft, borderRadius: corner.tile, alignItems: 'flex-start', padding: space.xl, gap: space.sm },
  title: { ...voice.card, color: brand.ink },
  body: { ...field.hint, fontSize: 15, lineHeight: 21, maxWidth: 420 },
});
