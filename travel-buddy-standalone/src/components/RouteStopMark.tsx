/**
 * The number of a stop, the same on both maps, in the list of a route and in the sheet that makes one: ink while it lies
 * ahead, orange when it is the next one, a tick once one was there, grey when it was skipped.
 */
import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Check } from 'lucide-react-native';
import { avatar } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';

const SIZES = { small: avatar.s30, map: avatar.s34, large: avatar.s44 } as const;

export function RouteStopMark({ number, status, next, size = 'small', onMap, style }: {
  number: number; status?: string; next?: boolean; size?: keyof typeof SIZES; /** A white edge, for the map below it. */ onMap?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const px = SIZES[size];
  const done = status === 'arrived';
  const skipped = status === 'skipped';
  return (
    <View style={[s.mark, { width: px, height: px, borderRadius: px / 2 }, next && s.next, done && s.done, skipped && s.skipped, onMap && s.onMap, style]}>
      {done
        ? <Check size={Math.round(px * 0.52)} strokeWidth={3} color={brand.ink} />
        : <Text style={[s.number, { fontSize: Math.round(px * 0.46), lineHeight: Math.round(px * 0.6) }, next && s.numberNext]} maxFontSizeMultiplier={1.15}>{number}</Text>}
    </View>
  );
}

const s = StyleSheet.create({
  mark: { alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  next: { backgroundColor: brand.orange },
  done: { backgroundColor: '#DDDEE3' },
  skipped: { backgroundColor: '#70707A' },
  onMap: { borderWidth: 2, borderColor: brand.paper },
  number: { fontWeight: '800', letterSpacing: -0.4, color: brand.paper, textAlign: 'center' },
  numberNext: { color: brand.ink },
});
