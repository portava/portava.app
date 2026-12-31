/**
 * TravelerStateChip — the §5 Current Traveler State pill for the Passport
 * header ("✈ Traveling · Da Nang", "🟢 Open to Plans", "Unavailable").
 *
 * Renders `projection.travelerState` — the SERVER-projected temporary state —
 * and nothing else. It replaces the legacy chip that re-derived a status on
 * the client from the AvailabilityStore, which (a) duplicated policy the
 * server owns (§4/§30) and (b) could not honour the viewer's permissions.
 *
 * §31 EXPIRY, ENFORCED HERE
 *   • Expiry-on-read: a state whose `expiresAt` has passed is never rendered.
 *   • Lapse while visible: the chip arms one timer for `expiresAt` and hides
 *     itself the moment it lapses.
 *   • Either lapse emits `availability_expired` (§32) exactly once per state
 *     instance — the seam's payload is empty, so no id or place leaves the
 *     device.
 *
 * §27: colour is paired with text and an icon; the tone never carries the
 * meaning alone.
 */
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import {
  Home,
  Plane,
  Compass,
  Sparkles,
  Ticket,
  Users,
  MoonStar,
} from 'lucide-react-native';
import type { TravelerStateKind, TravelerStateView } from '../../services/passportProjection.ts';
import {
  isTravelerStateExpired,
  msUntilTravelerStateExpiry,
  resolveTravelerStateForRender,
  travelerStateKey,
  travelerStateTone,
  type TravelerStateTone,
} from '../../lib/travelerState.ts';
import { trackAvailabilityExpired } from '../../features/passport/passportTelemetry.ts';
import { brand } from '../../theme/brand.ts';
import { dot, icon as iconSize } from '../../theme/tokens.ts';

const GLYPH: Record<TravelerStateKind, React.ComponentType<{ size: number; color: string; strokeWidth?: number }>> = {
  home: Home,
  traveling: Plane,
  exploring: Compass,
  open_to_plans: Sparkles,
  at_event: Ticket,
  with_crew: Users,
  unavailable: MoonStar,
};

/** The state is told by its words, its glyph and this dot. The pill itself is ink for every state. */
const TONES: Record<TravelerStateTone, string> = {
  positive: '#22C55E',
  social: '#45B8CC', // blue-teal is the color of availability and of being out with others; the lightness is for the ink pill (7.6)
  muted: brand.onInk,
};

/**
 * The §31 policy as a hook: returns the state to render as current (or null)
 * and emits availability_expired once per lapsed state instance.
 * `now` is injectable for deterministic tests.
 */
export function useCurrentTravelerState(
  state: TravelerStateView | null | undefined,
  now: () => number = Date.now,
): TravelerStateView | null {
  // Re-render trigger when the armed timer fires.
  const [, setLapseTick] = useState(0);
  const emittedRef = useRef<Set<string>>(new Set());

  const nowMs = now();
  const current = resolveTravelerStateForRender(state, nowMs);
  const key = state ? travelerStateKey(state) : null;
  const expiredNow = !!state && isTravelerStateExpired(state, nowMs);

  // Expiry-on-read: the state arrived (from the server or a cache) already lapsed.
  useEffect(() => {
    if (!key || !expiredNow) return;
    if (emittedRef.current.has(key)) return;
    emittedRef.current.add(key);
    trackAvailabilityExpired();
  }, [key, expiredNow]);

  // Lapse while visible: arm exactly one timer for this state instance.
  useEffect(() => {
    if (!state || !key) return;
    const delay = msUntilTravelerStateExpiry(state, now());
    if (delay === null) return;
    const handle = setTimeout(() => {
      if (!emittedRef.current.has(key)) {
        emittedRef.current.add(key);
        trackAvailabilityExpired();
      }
      setLapseTick((n) => n + 1);
    }, delay);
    return () => clearTimeout(handle);
    // `now` is a stable seam; re-arming on it would re-fire timers every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return current;
}

export interface TravelerStateChipProps {
  /** `projection.travelerState` — undefined/null renders nothing. */
  state: TravelerStateView | null | undefined;
  /** Owner: opens the availability editor. Viewer: opens the read-only status sheet. */
  onPress?: () => void;
  testID?: string;
  /** Test seam for the §31 clock. */
  now?: () => number;
}

export function TravelerStateChip({ state, onPress, testID, now }: TravelerStateChipProps) {
  const current = useCurrentTravelerState(state, now);
  if (!current) return null;

  const tone = TONES[travelerStateTone(current.state)];
  const Glyph = GLYPH[current.state];

  return (
    <Pressable
      style={s.chip}
      onPress={onPress}
      disabled={!onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityState={{ disabled: !onPress }}
      accessibilityLabel={`Current state: ${current.label}`}
      testID={testID ?? 'traveler-state-chip'}
    >
      <View style={[s.dot, { backgroundColor: tone }]} />
      <Glyph size={iconSize.s16} color={brand.paper} strokeWidth={2.2} />
      <Text style={s.label} numberOfLines={2} testID="traveler-state-label">
        {current.label}
      </Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    maxWidth: '100%',
    gap: 8,
    minHeight: 34,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: brand.ink,
  },
  dot: {
    width: dot.s8,
    height: dot.s8,
    borderRadius: dot.s8 / 2,
  },
  label: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '700',
    letterSpacing: -0.2,
    color: brand.paper,
    flexShrink: 1,
  },
});
