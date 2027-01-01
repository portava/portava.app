/**
 * RouteMinimapView.web.tsx — web-safe stub for RouteMinimapView.
 * react-native-maps uses codegenNativeComponent (TurboModules) which is not
 * available in react-native-web. Metro automatically picks this file over
 * RouteMinimapView.tsx when bundling for web, so the native file is unchanged.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { CityPhoto } from './ui/CityPhoto.tsx';
import { brand, corner } from '../theme/brand.ts';
import { RouteStopMark } from './RouteStopMark.tsx';
import type { FullRoutePlan } from '../services/routePlan.ts';

interface Props {
  routePlan: FullRoutePlan;
  userLat?: number | null;
  userLng?: number | null;
  onExpand?: () => void;
  height?: number;
}

export function RouteMinimapView({ routePlan, height = 220 }: Props) {
  const { stops } = routePlan;

  const next = stops.findIndex((stop) => stop.checkpointStatus === 'pending');
  return (
    <CityPhoto scene="road" shade="foot" width={900} height={700} style={[s.container, { minHeight: height }]}>
      <View style={s.list} aria-hidden>
        {stops.map((stop, idx) => <RouteStopMark key={stop.id} number={idx + 1} status={stop.checkpointStatus} next={idx === next} size="map" onMap />)}
      </View>
      <Text style={s.bannerText}>Map view is available in the mobile app.</Text>
    </CityPhoto>
  );
}

const s = StyleSheet.create({
  container: { borderRadius: corner.card, justifyContent: 'flex-end', padding: 20, gap: 14 },
  bannerText: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.paper },
  list: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
});
