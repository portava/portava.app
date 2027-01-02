/**
 * The body of a pin on the full map.
 *
 * One language for all of them, so that a city full of pins still reads: an ink body with a white sign in it, and
 * around it a ring in the colour that says what it is (the colours of the legend and of MAP_LAYER_CONFIG). An event is
 * a square with round corners, a gem stands on its point, everything else is round: whoever cannot tell two colours
 * apart still tells two shapes apart. What is happening now is orange with ink on it, and nothing else on the map is.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';
import { mapChrome } from '../../theme/mapChrome.ts';
import { avatar, dot, maxTextScale } from '../../theme/tokens.ts';
import { mapInk } from './mapLook.ts';

export type PinShape = 'round' | 'square' | 'point';

export function MapPinDisc({ icon: Icon, tint, shape = 'round', live = false, filled = false, gold = false, testID }: {
  icon: LucideIcon;
  /** The colour that says what it is. */
  tint: string;
  shape?: PinShape;
  /** Happening now, by the same rule as on its card (eventLive.ts). */
  live?: boolean;
  /** The sign is a filled shape: a star. */
  filled?: boolean;
  /** The gold marker of the legend (LayersSheet.tsx): the sign itself is in the colour too, and half filled. */
  gold?: boolean;
  testID?: string;
}) {
  const sign = live ? brand.ink : gold ? tint : mapInk.words;
  return (
    <View testID={testID} style={s.box}>
      <View style={[s.body, s[shape], { borderColor: live ? mapInk.words : tint }, live && s.live]} />
      {/* In a box of its own: on web a bare drawing lies under the body, whatever the order here. */}
      <View><Icon size={17} color={sign} strokeWidth={2.4} fill={gold ? `${tint}55` : filled ? sign : 'none'} /></View>
    </View>
  );
}

/** The point below a pin: exactly where it is. Never below one that stands for an area (EntityMarkers.tsx, Foot). */
export function PinFoot({ tint }: { tint: string }) {
  return <View testID="pin-foot" style={[s.foot, { backgroundColor: tint }]} />;
}

/** Several of one kind at one place. It is wider than a pin, and says how many in heavy figures. */
export function ClusterDisc({ count, tint }: { count: number; tint: string }) {
  return (
    <View style={[s.cluster, { borderColor: tint }]}>
      <Text style={s.count} numberOfLines={1} maxFontSizeMultiplier={maxTextScale.tight}>{count}</Text>
    </View>
  );
}

const lift = {
  shadowColor: '#000', shadowOpacity: 0.45, shadowRadius: 6, shadowOffset: { width: 0, height: 3 }, elevation: 5,
} as const;

const s = StyleSheet.create({
  box: { width: avatar.s40, height: avatar.s40, alignItems: 'center', justifyContent: 'center' },
  body: { ...StyleSheet.absoluteFillObject, margin: 1, borderWidth: 3, backgroundColor: mapChrome.surfaceDeep, ...lift },
  round: { borderRadius: avatar.s40 / 2 },
  square: { borderRadius: 12 },
  // A square on its point is wider than a round pin by its corners, so its sides are shorter.
  point: { margin: 4, borderRadius: 9, transform: [{ rotate: '45deg' }] },
  live: { backgroundColor: brand.orange },
  foot: { width: dot.s7, height: dot.s7, borderRadius: dot.s7 / 2, alignSelf: 'center', marginTop: 1, borderWidth: 1, borderColor: mapChrome.surfaceDeep },
  cluster: {
    minWidth: avatar.s46, height: avatar.s46, borderRadius: avatar.s46 / 2, paddingHorizontal: 9, borderWidth: 3,
    backgroundColor: mapChrome.surfaceDeep, alignItems: 'center', justifyContent: 'center', ...lift,
  },
  count: { fontSize: 19, lineHeight: 23, fontWeight: '900', letterSpacing: -0.7, fontVariant: ['tabular-nums'], color: mapInk.words },
});
