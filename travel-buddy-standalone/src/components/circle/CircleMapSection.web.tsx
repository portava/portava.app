/**
 * CircleMapSection.web.tsx — web-safe stub for CircleMapSection.
 * Metro automatically picks this file over CircleMapSection.tsx when bundling for web.
 * Accepts the same Props interface as the native component so imports stay identical.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { MapPin } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts'; import { circle } from './circleLook.ts';

export interface MapMember {
  userId: string;
  lat: number;
  lng: number;
  isStale: boolean;
}

export interface MapMeetingPoint {
  lat: number;
  lng: number;
  label: string;
}

interface Props {
  members: MapMember[];
  meetingPoint: MapMeetingPoint | null;
  meetingPointLabel?: string | null;
}

export function CircleMapSection({ meetingPoint, meetingPointLabel }: Props) {
  const label = meetingPoint?.label ?? meetingPointLabel;
  return (
    <View style={[circle.strip, s.banner]}>
      <MapPin size={20} strokeWidth={2.2} color={brand.ink} />
      <Text style={s.bannerText}>
        {label
          ? `Meeting point: ${label}`
          : 'Map view is available in the mobile app.'}
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  banner: { paddingRight: 16 },
  bannerText: { ...circle.small, color: brand.ink, flex: 1 },
});
