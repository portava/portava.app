/**
 * DiscoveryMapView.web.tsx — honest web fallback.
 *
 * react-native-maps (and any native map SDK) uses native modules unavailable on
 * web. Metro picks THIS file automatically when bundling for web, so the native
 * DiscoveryMapView.tsx is never compiled there — that is what prevents the
 * native-map web crash.
 *
 * The Discovery toggle in discovery.tsx is currently hidden on web
 * (Platform.OS !== 'web'), so in normal use this never renders. But returning an
 * honest, styled message — instead of null — means that IF the toggle is ever
 * shown on web (or this view is mounted directly), the user sees a clear
 * "available on mobile" state rather than a blank area.
 *
 * This imports NO native map module. Safe on web.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { MapPin } from 'lucide-react-native';
import type { DiscoveryPlace } from '../../services/discovery.ts';
import { brand, voice } from '../../theme/brand.ts';
import { space } from '../../theme/tokens.ts';
import { TicketShape } from '../ui/Ticket.tsx';

export interface DiscoveryMapViewProps { children?: React.ReactNode;
  places: DiscoveryPlace[];
  onSelectPlace: (place: DiscoveryPlace) => void;
}

export function DiscoveryMapView(_props: DiscoveryMapViewProps) {
  return (
    <View style={s.root}>
      <View style={s.mark}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={92} height={64} tilted /></View>
        <View><MapPin size={28} strokeWidth={2.2} color={brand.ink} /></View>
      </View>
      <Text style={s.title}>Map is available on mobile</Text>
      <Text style={s.body}>
        Open Rumazi on your phone to explore the interactive map. The list
        view here shows the same places.
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, justifyContent: 'center', gap: space.sm, padding: space.xxl, minHeight: 240 },
  mark: { width: 92, height: 64, alignItems: 'center', justifyContent: 'center', marginBottom: space.sm },
  title: { ...voice.section, color: brand.ink },
  body: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary, maxWidth: 420 },
});

export default DiscoveryMapView;
