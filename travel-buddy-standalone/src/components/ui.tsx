import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ViewStyle,
  StyleProp,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { color, space, radius } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';
import { webState } from '../lib/spokenOnWeb.ts';
import { choice } from './ui/formKit.tsx';

/** A short fact on a pill: solid orange for the one that counts, quiet otherwise. `onInk`: for a dark ground. */
const STAMP = {
  ink: { ground: brand.soft, words: brand.ink },
  deep: { ground: brand.ink, words: brand.paper },
  signal: { ground: brand.orange, words: brand.ink },
  onInk: { ground: brand.inkLine, words: brand.paper },
} as const;

export function Stamp({
  label,
  tone = 'ink',
  rotate = 0,
  style,
}: {
  label: string;
  tone?: keyof typeof STAMP;
  /** Several of them stand in a row, and only one thing on a page may lean: a few degrees asked for here are not drawn. */
  rotate?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const lean = Math.abs(rotate) > 5 ? { transform: [{ rotate: `${rotate}deg` }] } : null;
  return (
    <View style={[styles.stamp, { backgroundColor: STAMP[tone].ground }, lean, style]}>
      <Text style={[styles.stampText, { color: STAMP[tone].words }]} numberOfLines={1}>
        {label.charAt(0).toUpperCase() + label.slice(1)}
      </Text>
    </View>
  );
}

/** Soft pill chip for filters / categories (non-stamp, quieter). */
export function Chip({
  label,
  active,
  count,
  onPress,
}: {
  label: string;
  active?: boolean;
  /** When provided, appends "· N" after the label. 0 dims the chip. */
  count?: number;
  onPress?: () => void;
}) {
  const isEmpty = count !== undefined && count === 0;
  const displayLabel = count !== undefined && count > 0 ? `${label} · ${count}` : label;
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [choice.chip, active && choice.on, pressed && choice.pressed]}
      hitSlop={{ top: 3, bottom: 3 }}
      accessibilityState={{ selected: active }} {...webState({ selected: active })}
      accessibilityRole="button"
    >
      <Text style={[choice.text, isEmpty && styles.chipTextEmpty, active && choice.textOn]}>
        {displayLabel}
      </Text>
    </Pressable>
  );
}

import { withStorageParams } from './CachedImage.tsx';
import { AvatarImage } from './ui/DisplayMediaImage.tsx';
import type { IdentityInput } from '../utils/identity.ts';

/**
 * Avatar — circular user photo that degrades to initials, never a blank circle.
 * Pass `user` for initials-capable fallback; omit for a generic placeholder.
 */
export function Avatar({
  uri,
  size = 36,
  user,
}: {
  uri?: string | null;
  size?: number;
  user?: IdentityInput | null;
}) {
  const resolvedUri = uri ? withStorageParams(uri, 'width=100&quality=80') : null;
  return (
    <AvatarImage
      uri={resolvedUri ?? undefined}
      user={user}
      size={size}
      bg={brand.ink}
    />
  );
}

/** Bottom-up gradient scrim — readability rule for any text-over-image. */
export function Scrim({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <LinearGradient
      colors={[color.scrimTop, color.scrimBottom]}
      locations={[0.35, 1]}
      style={[StyleSheet.absoluteFill, style]}
      pointerEvents="none"
    />
  );
}

/** brightness > 0.62 means overlay text won't hold contrast -> use caption-below fallback. */
export function needsContrastFallback(brightness?: number) {
  return (brightness ?? 0) > 0.62;
}

const styles = StyleSheet.create({
  stamp: { borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6, alignSelf: 'flex-start' },
  stampText: { fontSize: 13, lineHeight: 17, fontWeight: '800', letterSpacing: -0.2, fontVariant: ['tabular-nums'] },
  // Nothing behind it: said more quietly, still easy to read.
  chipTextEmpty: { color: brand.secondary, fontWeight: '500' },
});
