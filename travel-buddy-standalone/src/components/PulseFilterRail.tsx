/**
 * PulseFilterRail — compact underline-tab row for feed/content category filters.
 *
 * Tab anatomy (icon mode):
 *   • Per-category icon on top, label underneath
 *   • Active tab: heavy-weight ink text + a thick orange bar below it
 *   • Inactive tab: muted text/icon, zero chrome
 *   • Row is CENTERED across the rail width (scrolls only on overflow)
 *
 * Scroll collapse:
 *   Labels collapse (height + opacity → 0) in sync with the floating nav bar
 *   (navBarProgress 0 → 1), leaving a compact icon-only strip while the user
 *   scrolls down the feed. Restores on scroll-up. Only applies when `icons`
 *   are provided — text-only rails keep their labels visible.
 *
 * Usage:
 *   <PulseFilterRail
 *     filters={['All', 'Plans', 'Posts', 'Hidden Gems', 'Circle']}
 *     active={active}                    // string[]
 *     onPress={(f) => toggle(f)}         // parent owns toggle logic
 *     labels={{ 'Hidden Gems': 'Gems' }} // display-only rename
 *     icons={{ All: LayoutGrid, ... }}   // per-value icon components
 *   />
 */
import React from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import Animated, { useAnimatedStyle, interpolate } from 'react-native-reanimated';
import { space } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';
import { navBarProgress } from '../hooks/useNavBarCollapse.ts';

export interface PulseFilterRailProps {
  /** Ordered list of filter values. These are also matched by string equality for active state. */
  filters: string[];
  /** Currently active filters — matched by string equality against `filters` values. */
  active: string[];
  /** Called when a filter is tapped — receives the filter value (not the display label). */
  onPress: (filter: string) => void;
  /**
   * Horizontal padding at both ends of the rail. Kept symmetric so the
   * centered layout stays balanced. Default: space.lg (16).
   */
  leadingPad?: number;
  /**
   * Optional display label overrides. Keys are filter values; values are the
   * label shown to the user. Unspecified filters fall back to the value itself.
   * Example: { 'Hidden Gems': 'Gems' } shows "Gems" but the value passed to
   * onPress and matched in `active` is still 'Hidden Gems'.
   */
  labels?: Record<string, string>;
  /**
   * Optional per-value icon components (e.g. lucide icons). When provided,
   * each tab renders icon-above-label and the labels collapse on scroll-down
   * leaving an icon-only strip.
   */
  icons?: Record<string, React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>>;
}

// The internal horizontal padding of each tab. The indicator is inset by 2 px
// so it feels narrower than the touch target but wider than the text.
const TAB_PAD_H = 12;
// Label line box height — the collapse animation shrinks exactly this.
const LABEL_H = 24;

export function PulseFilterRail({
  filters,
  active,
  onPress,
  leadingPad = space.lg,
  labels,
  icons,
}: PulseFilterRailProps) {
  const hasIcons = !!icons;

  // Label block collapses when the nav bar collapses. Static (full) when the
  // rail has no icons — otherwise collapsing would leave empty tabs.
  const animatedLabelWrap = useAnimatedStyle(() => {
    if (!hasIcons) return { height: LABEL_H, marginTop: 0, opacity: 1 };
    const p = navBarProgress.value;
    return {
      height: interpolate(p, [0, 1], [LABEL_H, 0]),
      marginTop: interpolate(p, [0, 1], [3, 0]),
      opacity: interpolate(p, [0, 0.5], [1, 0], 'clamp'),
    };
  }, [hasIcons]);

  return (
    <View style={s.wrap}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[
          s.row,
          { paddingHorizontal: Math.max(0, leadingPad - TAB_PAD_H) },
        ]}
      >
        {filters.map((f) => {
          const isActive = active.includes(f);
          const displayLabel = labels?.[f] ?? f;
          const Icon = icons?.[f];
          return (
            <Pressable
              key={f}
              style={({ pressed }) => [s.tab, pressed && s.pressed]}
              onPress={() => onPress(f)}
              hitSlop={{ top: 6, bottom: 6, left: 0, right: 0 }}
              accessibilityRole="button"
              accessibilityState={{ selected: isActive }}
              accessibilityLabel={`${displayLabel} filter${isActive ? ', selected' : ''}`}
            >
              {Icon ? (
                <>
                  <Icon size={22} strokeWidth={isActive ? 2.4 : 2.1} color={isActive ? brand.ink : brand.secondary} />
                  <Animated.View style={[s.labelClip, animatedLabelWrap]}>
                    <Text style={[s.label, isActive && s.labelActive]} numberOfLines={1}>
                      {displayLabel}
                    </Text>
                  </Animated.View>
                </>
              ) : (
                <Text style={[s.label, isActive && s.labelActive]} numberOfLines={1}>
                  {displayLabel}
                </Text>
              )}
              {isActive && <View style={s.indicator} />}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: {},
  row: {
    // Center the tab group; ScrollView still scrolls if tabs overflow.
    flexGrow: 1,
    justifyContent: 'center',
    // No paddingBottom: the bar sits flush at bottom: 0 of each tab
  },
  tab: {
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: TAB_PAD_H,
    paddingTop: 10,
    paddingBottom: 13,
    alignItems: 'center',
    justifyContent: 'center',
    // RN default position: 'relative' is the containing block for the indicator
  },
  pressed: { opacity: 0.7 },
  labelClip: {
    overflow: 'hidden',
    alignItems: 'center',
  },
  label: {
    fontSize: 17,
    lineHeight: LABEL_H,
    fontWeight: '600',
    color: brand.secondary,
    letterSpacing: -0.3,
  },
  labelActive: {
    fontWeight: '800',
    color: brand.ink,
    letterSpacing: -0.45,
  },
  indicator: {
    // As wide as the words, so that it reads as theirs.
    position: 'absolute',
    bottom: 0,
    left: TAB_PAD_H,
    right: TAB_PAD_H,
    height: 5,
    borderRadius: 3,
    backgroundColor: brand.orange,
  },
});
