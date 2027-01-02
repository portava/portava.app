/**
 * StampButton — Rumazi's primary stamp interaction.
 *
 * What a press does
 * ──────────────────
 *   - The fill and the count change together, at the press. They are the stamp
 *     controller's optimistic state (useStamp, or a shared `controlledStamp`),
 *     drawn as it is: there is no second, delayed copy of it here.
 *   - The button answers in place: a short press bounce and count pop
 *     (useStampAnimation). Nothing travels, and nothing is drawn outside the
 *     button. (Until 2027-01-02 a 160 px stamp flew from the button to a fixed
 *     point of the window — half its width, 42% of its height — and the fill
 *     waited for that "impact". It landed on whatever happened to be there,
 *     played for a removal too, and while it flew every other stamp button in
 *     the app dropped its taps.)
 *   - One accepted add gives one cue. If the item draws a mark of its own
 *     inside its content it passes `onLocalBurst`, and that mark carries the
 *     haptic at contact. Otherwise the button gives the one haptic itself.
 *   - Removing a stamp is quiet: the fill clears, the count steps down, no
 *     haptic and no mark.
 *   - A refusal rolls back and says so (useStamp); the button never draws
 *     "stamped" for a request that was refused.
 *
 * Usage
 * ──────
 *   <StampButton
 *     entityType="post"
 *     entityId={post.id}
 *     initialCount={post.stampCount}
 *     initialIsStamped={post.isStamped}
 *   />
 *
 * Double-tap
 * ───────────
 *   A double tap on the content is add-only: call `add()` of the shared
 *   useStamp instance and land the item's own mark at the touch point
 *   (useCardStamp, PostCardStampBurst, StampItBurst).
 */
import React, { useCallback, useRef } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, { type AnimatedStyle } from 'react-native-reanimated';
import { color, layout } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { StampIcon } from './StampIcon.tsx';
import { useStampAnimation } from '../../hooks/useStampAnimation.ts';
import { useStamp, type UseStampReturn } from '../../hooks/useStamp.ts';
import { stampHaptic } from '../../lib/stampFeedback.ts'; import { spokenCount, UNREAD_COUNT_MARK } from '../../lib/unreadCount.ts';
import type { StampTheme } from './PortavaInkStamp.tsx'; import { spokenValue } from '../../lib/spokenValue.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface StampButtonProps {
  entityType: string;
  entityId: string;
  initialCount?: number | null; // null = the server could not read it (census-media §47); drawn as the mark
  initialIsStamped?: boolean; // left out where the page's own answer has no stamp state: the button then reads it. Never a made-up `false`, which shows a stored stamp as lost
  /**
   * @deprecated No effect. It chose the seal of the stamp that used to fly
   * across the window; kept so existing callers compile.
   */
  theme?: StampTheme;
  /** Size of the StampIcon glyph in px (default 22). */
  iconSize?: number;
  /**
   * Pins the icon's layout box independently of `iconSize`. Only needed in an
   * action row, where the stamp must be scaled past its nominal size to reach
   * the same *visible* size as the lucide icons beside it (see
   * components/ui/ActionRowIcon.tsx) without that larger viewport widening or
   * heightening the row. Defaults to `iconSize`, i.e. no change.
   */
  iconBoxSize?: number;
  /** Extra styles for the outer wrapper View. */
  style?: StyleProp<ViewStyle>;
  /**
   * Share a single useStamp instance with a sibling surface (e.g. a
   * card-level double-tap handler) instead of instantiating a private one.
   * When provided, `initialCount`/`initialIsStamped` are ignored — the
   * controlled instance is the sole source of truth for count/isStamped.
   */
  controlledStamp?: UseStampReturn;
  /**
   * @deprecated No effect: the button always answers in place now. Kept so
   * existing callers compile.
   */
  localBurst?: boolean;
  /**
   * Fired once for each accepted add, at the press — never for a removal, a
   * press that was ignored, or a confirmation from the server. The item uses
   * it to land its own mark inside its content; that mark then carries the
   * haptic, so the button gives none.
   */
  onLocalBurst?: () => void; /** 'onDark' (census-media §31.13): for a caller on a dark backing. The idle icon and the count draw in onInk, because `mute` cannot reach 4.5:1 on any dark ground; the stamped icon stays `signal`. Absent or 'default': renders exactly as before. */ tone?: 'default' | 'onDark';
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function StampButton({
  entityType,
  entityId,
  initialCount,
  initialIsStamped,
  iconSize = 22,
  iconBoxSize,
  style,
  controlledStamp,
  onLocalBurst, tone = 'default',
}: StampButtonProps) {
  // ── Stamp state (optimistic + rollback via useStamp) ─────────────────────
  // A private useStamp instance is always created (hooks can't be
  // conditional), but its state is only used when the caller doesn't supply
  // a shared `controlledStamp` instance (e.g. so a card-level double-tap
  // handler and this button stay in sync off ONE source of truth).
  const privateStamp = useStamp({
    entityType,
    entityId,
    initialCount,
    initialIsStamped, enabled: !controlledStamp,
  });
  // Drawn as it is. The names are kept from when this was a delayed copy.
  const { count: visualCount, isStamped: visualIsStamped, isLoading, countHidden = false, toggle } = controlledStamp ?? privateStamp;

  // ── Local button animation (press bounce + count pop) ────────────────────
  const { buttonStyle, countStyle, playStamp, playUnstamp } = useStampAnimation();

  // Closes the gap between a press and the render that shows `isLoading`: two
  // presses in one frame are one intent, so one request and one cue. It holds
  // the item it was pressed for, so a reused button is free for the next item.
  const item = `${entityType}:${entityId}`;
  const pressing = useRef<string | null>(null);

  // ── Press handler ─────────────────────────────────────────────────────────
  const handlePress = useCallback(() => {
    // Only THIS item's own request holds the button. Nothing any other item
    // does, and no animation, can swallow a press here.
    if (isLoading || pressing.current === item) return;
    pressing.current = item;
    const release = () => { if (pressing.current === item) pressing.current = null; };
    const adding = !visualIsStamped;

    // The lock is released whatever becomes of the request, and also when a
    // controller refuses on the spot: the button can never stay locked.
    try {
      void Promise.resolve(toggle()).finally(release);
    } catch {
      release();
      return;
    }
    adding ? playStamp() : playUnstamp();

    if (!adding) return; // a removal is quiet
    if (onLocalBurst) onLocalBurst(); else stampHaptic();
  }, [isLoading, item, visualIsStamped, toggle, playStamp, playUnstamp, onLocalBurst]);

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <View style={[s.wrapper, style]}>
      <Pressable
        onPress={handlePress}
        hitSlop={layout.hitSlop}
        accessibilityRole="button"
        accessibilityLabel={visualIsStamped ? 'Remove stamp' : 'Stamp'} accessibilityValue={spokenValue(countHidden ? undefined : spokenCount(visualCount))}
        accessibilityState={{ selected: visualIsStamped }} aria-pressed={visualIsStamped}
        disabled={isLoading}
      >
        <Animated.View style={[s.row, buttonStyle as AnimatedStyle<ViewStyle>]}>
          {/* Box defaults to iconSize, so the layout is unchanged unless a
              caller explicitly pins it (action rows — see iconBoxSize). */}
          <View
            style={{
              width: iconBoxSize ?? iconSize,
              height: iconBoxSize ?? iconSize,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <StampIcon size={iconSize} active={visualIsStamped} {...(tone === 'onDark' && !visualIsStamped ? { color: color.onInk } : {})} />
          </View>

          {!countHidden && (visualCount === null || visualCount > 0) && (
            <Animated.View style={countStyle as AnimatedStyle<ViewStyle>}>
              <Text
                style={tone === 'onDark' ? [s.count, onDark.count] : [s.count, visualIsStamped && s.countActive]}
                numberOfLines={1}
              >
                {visualCount ?? UNREAD_COUNT_MARK}
              </Text>
            </Animated.View>
          )}
        </Animated.View>
      </Pressable>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const s = StyleSheet.create({
  wrapper: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 44,
    minWidth: 36,
    justifyContent: 'center',
  },
  count: {
    fontSize: 14, lineHeight: 18, fontWeight: '800', letterSpacing: -0.2, fontVariant: ['tabular-nums'],
    color: brand.ink,
    minWidth: 16,
  },
  countActive: {
    color: color.signalStrong,
  },
});

// census-media §31.13 — the count under `tone="onDark"`. On a dark backing
// `mute` text reaches at most 3.79:1 (on pure black), so no backing brings the
// idle count to 4.5:1. On a dark ground the count keeps one colour in both
// states; the stamped state is carried by the icon (filled, tilted, `signal`)
// and by accessibilityState.selected. Only a caller that passes the tone reads it.
const onDark = StyleSheet.create({
  count: { color: color.onInk },
});
