/**
 * CompassMiniMap.web.tsx — web-safe sibling of CompassMiniMap.
 *
 * MapLibre React Native is native-only (codegen/TurboModules), so the web
 * build renders a flat pin strip instead of a map canvas. Same props, same
 * tap-through behaviour: pressing it fires `onPress` so the caller can open
 * the full map screen. Metro picks this file automatically on web, keeping
 * the native file (and its maplibre import) out of the web bundle.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { MapPin, Maximize2 } from 'lucide-react-native';
import { brand, corner } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import type { CompassMiniMapPoint } from './compassMiniMapShared.ts';

export interface CompassMiniMapProps {
  points: CompassMiniMapPoint[];
  onPress?: () => void;
  height?: number;
  testID?: string;
}

export function CompassMiniMap({ points, onPress, height = 160, testID }: CompassMiniMapProps) {
  if (points.length === 0) return null;
  return (
    <Pressable
      style={({ pressed }) => [s.container, { minHeight: Math.min(height, 160) }, pressed && s.pressed]}
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={['Open the full map', ...points.map((p, i) => `${i + 1} ${p.label}`)].join(', ')} // on the web a value is not passed on
      testID={testID}
    >
      <View style={s.banner}>
        <MapPin size={20} strokeWidth={2.2} color={brand.paper} />
        <Text style={s.bannerText}>Map preview is available in the mobile app.</Text>
        {onPress ? <Maximize2 size={18} strokeWidth={2.3} color={brand.paper} /> : null}
      </View>
      <View style={s.list}>
        {points.map((p, idx) => (
          <View key={p.id} style={s.row}>
            <View style={s.dot}><Text style={s.dotLabel}>{idx + 1}</Text></View>
            <Text style={s.rowLabel} numberOfLines={2}>{p.label}</Text>
          </View>
        ))}
      </View>
    </Pressable>
  );
}

const s = StyleSheet.create({
  container: { borderRadius: corner.tile, backgroundColor: brand.ink, padding: 18, gap: 16, justifyContent: 'space-between' },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  bannerText: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.onInk, flex: 1 },
  list: { gap: 9 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  dot: { width: avatar.s30, height: avatar.s30, borderRadius: avatar.s30 / 2, backgroundColor: brand.orange, alignItems: 'center', justifyContent: 'center' },
  dotLabel: { color: brand.ink, fontSize: 14, lineHeight: 18, fontWeight: '800' },
  rowLabel: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.paper, flex: 1 },
});
