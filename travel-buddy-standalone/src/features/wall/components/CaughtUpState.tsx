/**
 * CaughtUpState — the end-of-feed state (Wall spec §27/§32).
 *
 * Following is a predictable catch-up mode, so reaching the end of eligible
 * followed content is a real, positive state ("You're all caught up"), not an
 * error or an empty void. For You is exploratory and effectively endless, so
 * this is used mainly for Following, but it also covers the safe empty-feed
 * case (degraded / disabled) with a calm, non-alarming message.
 *
 * Being caught up is a moment: the sentence is as large as a headline, and its
 * last word hangs. The two others hold still.
 */

import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { CloudOff, RefreshCw } from 'lucide-react-native';
import { color, space, radius, icon } from '../../../theme/tokens.ts';
import { brand } from '../../../theme/brand.ts';
import { TiltHeading } from '../../../components/ui/TiltHeading.tsx';

export function CaughtUpState({
  variant = 'caught_up',
  onRefresh,
}: {
  /**
   * 'caught_up' = reached end of Following; 'empty' = nothing to show yet;
   * 'unavailable' = the Wall could not be read (census-wall §19) — which is
   * not the same as there being nothing to show, and must not look like it.
   */
  variant?: 'caught_up' | 'empty' | 'unavailable';
  onRefresh?: () => void;
}) {
  const title =
    variant === 'caught_up'
      ? "You're all caught up"
      : variant === 'unavailable'
        ? "Couldn't load the Wall"
        : 'Nothing here yet';
  const subtitle =
    variant === 'caught_up'
      ? 'You have seen every new post from people you follow.'
      : variant === 'unavailable'
        ? "This isn't the same as nothing new. Check your connection and try again."
        : 'When there is something to see, it will show up here.';
  return (
    <View style={s.container} testID={`wall-caught-up-${variant}`}>
      {variant === 'caught_up' ? (
        <TiltHeading lead={"You're all\ncaught"} accent="up" size={52} accentColor={brand.strong} label={title} />
      ) : (
        <>
          {variant === 'unavailable' ? <CloudOff size={icon.s26} strokeWidth={2.2} color={color.ink} /> : null}
          <Text accessibilityRole="header" style={s.title}>{title}</Text>
        </>
      )}
      <Text style={s.subtitle}>{subtitle}</Text>
      {onRefresh ? (
        <Pressable
          style={({ pressed }) => [s.refresh, pressed && s.pressed]}
          onPress={onRefresh}
          accessibilityRole="button"
          accessibilityLabel="Refresh feed"
        >
          <RefreshCw size={icon.s18} strokeWidth={2.4} color={color.onInk} />
          <Text style={s.refreshText}>Refresh</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  container: { alignItems: 'flex-start', paddingVertical: space.xxxl, paddingHorizontal: space.lg, gap: space.md },
  title: { fontSize: 34, lineHeight: 38, fontWeight: '800', letterSpacing: -1.3, color: color.ink },
  subtitle: { fontSize: 18, lineHeight: 26, letterSpacing: -0.25, color: color.mute },
  refresh: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    minHeight: 54,
    marginTop: space.md,
    borderRadius: radius.pill,
    backgroundColor: color.ink,
    paddingHorizontal: space.xl,
    paddingVertical: space.md,
  },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  refreshText: { fontSize: 17, lineHeight: 22, letterSpacing: -0.3, color: color.onInk, fontWeight: '700' },
});
