/** One line above the grid: how much is on in the city at this minute. It opens Events. */
import React, { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import { ArrowRight } from 'lucide-react-native';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { brand, displayText } from '../../theme/brand.ts';
import { dot } from '../../theme/tokens.ts';
import { useReducedMotionSetting } from '../../features/wall/hooks/useReducedMotionSetting.ts';
import { useScreenFocused } from '../../hooks/useScreenFocused.ts';
import type { NowWords } from './roamWeave.ts';

export function RoamNowLine({ count, words, live }: NowWords) {
  const { fontScale } = useWindowDimensions();
  return (
    <Pressable
      testID="roam-now-line"
      accessibilityRole="button" accessibilityLabel={`${count} ${words}`} accessibilityHint="Opens Events"
      onPress={() => router.push('/(tabs)/events' as never)}
      style={({ pressed }) => [s.row, pressed && s.pressed]}
    >
      {live ? <LiveDot /> : null}
      <Text style={s.words}>
        <Text style={[displayText(Math.round(30 / Math.max(1, Math.min(fontScale, 1.4)))), s.count]}>{count}</Text>
        {` ${words}`}
      </Text>
      <ArrowRight size={22} strokeWidth={2.4} color={brand.ink} />
    </Pressable>
  );
}

/** Something is on: the ring around the dot opens and fades. It rests while the page is not in front, and for good where motion is turned down. */
function LiveDot() {
  const open = useSharedValue(0.4), still = useReducedMotionSetting(), focused = useScreenFocused();
  useEffect(() => {
    if (still || !focused) { cancelAnimation(open); open.value = 0.4; return; }
    open.value = 0;
    open.value = withRepeat(withTiming(1, { duration: 1900 }), -1);
    return () => cancelAnimation(open);
  }, [still, focused, open]);
  const ring = useAnimatedStyle(() => ({ opacity: 0.6 * (1 - open.value), transform: [{ scale: 0.45 + 0.55 * Math.sqrt(open.value) }] }));
  return (
    <View style={s.live} aria-hidden>
      <Animated.View style={[s.ring, ring]} />
      <View style={s.dot} />
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 16, paddingBottom: 6 },
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  words: { flex: 1, fontSize: 19, lineHeight: 31, fontWeight: '800', letterSpacing: -0.6, color: brand.ink },
  count: { color: brand.ink, fontVariant: ['tabular-nums'] },
  live: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: 12, backgroundColor: brand.orange },
  dot: { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: brand.orange },
});
