/**
 * PrivateRequestButton — shared "Send Request" / "Request sent" button for
 * private-profile surfaces.
 *
 * Used by:
 *   - app/u/[username].tsx  (private-profile wall)
 *   - src/components/compass/CompassTravelerRow.tsx  (traveler card)
 *
 * Calls followUser() internally; for private profiles the server converts a
 * follow into a friend request.  On success the button transitions to the
 * pending state and cannot be pressed again.
 */
import React, { useState, useEffect } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet, Alert } from 'react-native';
import { Clock, Lock } from 'lucide-react-native';
import { followUser } from '../../services/follows.ts';
import { brand, voice } from '../../theme/brand.ts';
import { space, radius } from '../../theme/tokens.ts'; import { errorCopy } from '../../lib/errorCopy.ts';

interface Props {
  userId: string;
  /** Pre-seed the pending state when the API already reported a pending request. */
  initialPending?: boolean;
  /** Optional callback fired after a successful send (before state update). */
  onRequestSent?: () => void;
  style?: object;
}

export function PrivateRequestButton({
  userId,
  initialPending = false,
  onRequestSent,
  style,
}: Props) {
  const [pending, setPending] = useState(initialPending);
  const [inFlight, setInFlight] = useState(false);

  // Sync prop changes so the wall button reflects state set by the header badge
  // (parent flips requestSent → initialPending becomes true → we disable here too).
  useEffect(() => {
    if (initialPending) setPending(true);
  }, [initialPending]);

  async function handlePress() {
    if (pending || inFlight) return;
    setInFlight(true);
    try {
      const res = await followUser(userId);
      if (res.ok) {
        // Flip local state first so the UI commits before any parent re-render
        // (e.g. a socialVersion bump that briefly unmounts the wall) can race
        // against the state update and leave the button stuck on "Send Request".
        setPending(true);
        onRequestSent?.();
      } else {
        Alert.alert('Could not send request', errorCopy(res.message, 'Please try again.'));
      }
    } catch {
      Alert.alert('Could not send request', 'Please try again.');
    } finally {
      setInFlight(false);
    }
  }

  if (pending) {
    return (
      <View style={[s.btn, s.pendingBtn, style]}>
        <Clock size={18} color={brand.ink} strokeWidth={2.3} />
        <Text style={[s.btnText, s.pendingText]}>Request sent</Text>
      </View>
    );
  }

  return (
    <Pressable accessibilityRole="button" accessibilityLabel={inFlight ? 'Sending…' : 'Send Request'} accessibilityState={{ busy: inFlight }}
      style={({ pressed }) => [s.btn, s.requestBtn, pressed && s.pressed, style]}
      onPress={handlePress}
      disabled={inFlight}
    >
      {inFlight
        ? <ActivityIndicator size="small" color={brand.paper} style={{ marginRight: 4 }} />
        : <Lock size={18} color={brand.paper} strokeWidth={2.3} />
      }
      <Text style={[s.btnText, s.requestText]}>
        {inFlight ? 'Sending…' : 'Send Request'}
      </Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    minHeight: 50,
    paddingVertical: space.md,
    paddingHorizontal: space.xl,
    borderRadius: radius.pill,
  },
  requestBtn: { backgroundColor: brand.ink },
  pendingBtn: { backgroundColor: brand.soft },
  btnText: { ...voice.button, flexShrink: 1 },
  requestText: { color: brand.paper },
  pendingText: { color: brand.ink },
});
