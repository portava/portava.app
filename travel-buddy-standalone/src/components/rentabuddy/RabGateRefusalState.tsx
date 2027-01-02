/**
 * RabGateRefusalState — a refused Rent-a-Buddy gate, shown as its own state.
 *
 * Testing mode (lane tm-rab, WP-01): when a server gate refuses, the app says
 * which gate refused and what unblocks it — never an empty list and never a
 * generic error. The sentence comes from `describeGateRefusal`
 * (src/services/rentABuddyGates.ts); this component only renders it.
 *
 * A traveller cannot do anything with the name of a switch. So the plain words
 * (`refusal.plain`) and what they can do themselves come first, and the gate
 * and its cure lie one tap away for whoever runs the app.
 *
 * `compact` renders an inline card (inside a screen that still has other
 * content, e.g. a booking whose Start was refused); the default fills the
 * screen (a list or a whole surface the gate closed).
 */
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { ChevronDown, ChevronUp, ShieldOff } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import type { GateRefusal } from '../../services/rentABuddyGates.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

export function RabGateRefusalState({
  refusal,
  onRetry,
  compact = false,
  testID = 'rab-gate-refusal',
}: {
  refusal: GateRefusal;
  /** Offered as "Check again" — a gate can be lifted while the screen is open. */
  onRetry?: () => void;
  compact?: boolean;
  testID?: string;
}) {
  const [details, setDetails] = useState(false), Chevron = details ? ChevronUp : ChevronDown;
  return (
    <View style={compact ? s.card : s.full} testID={testID} accessibilityRole="summary">
      <View style={compact ? s.headCompact : s.head}>
        <ShieldOff size={compact ? 23 : 38} strokeWidth={2.1} color={compact ? brand.ink : brand.orange} />
        <Text style={compact ? s.titleCompact : s.title}>{refusal.plain.title}</Text>
      </View>
      <Text style={s.body}>{refusal.plain.body}</Text>
      <View style={s.actions}>
        {refusal.action ? (
          <Pressable
            style={({ pressed }) => [s.primary, pressed && s.pressed]}
            onPress={() => router.push(refusal.action!.route as any)}
            accessibilityRole="button"
          >
            <Text style={s.actionText}>{refusal.action.label}</Text>
          </Pressable>
        ) : null}
        {onRetry ? (
          <Pressable
            style={({ pressed }) => [s.secondary, compact && s.secondaryCompact, pressed && s.pressed]}
            onPress={onRetry}
            accessibilityRole="button"
            testID={`${testID}-retry`}
          >
            <Text style={s.actionText}>Check again</Text>
          </Pressable>
        ) : null}
      </View>
      <Pressable style={({ pressed }) => [s.more, pressed && s.pressed]} onPress={() => setDetails(d => !d)} accessibilityRole="button" accessibilityState={{ expanded: details }} {...webState({ expanded: details })} testID={`${testID}-details`}>
        <Text style={s.moreText}>Details for the Rumazi team</Text>
        <Chevron size={17} strokeWidth={2.3} color={brand.ink} />
      </Pressable>
      {details ? (
        <View style={s.details}>
          <Text style={s.small}>{refusal.title}. {refusal.body}</Text>
          <View>
            <Text style={s.label}>Refused by</Text>
            <Text style={s.small} testID={`${testID}-gate`}>{refusal.gate}</Text>
          </View>
          <View>
            <Text style={s.label}>What unblocks it</Text>
            <Text style={s.small} testID={`${testID}-unblock`}>{refusal.unblock}</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  full: { flex: 1, justifyContent: 'center', paddingHorizontal: 22, paddingVertical: 30, gap: 12, backgroundColor: brand.paper },
  card: { gap: 9, padding: 20, borderRadius: corner.tile, backgroundColor: brand.tint },
  head: { gap: 14 },
  headCompact: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  title: { ...voice.section, fontSize: 34, lineHeight: 37, fontWeight: '900', letterSpacing: -1.3, color: brand.ink },
  titleCompact: { ...voice.card, color: brand.ink, flex: 1 },
  body: { fontSize: 16, lineHeight: 22, letterSpacing: -0.3, color: brand.ink },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  primary: { minHeight: 52, justifyContent: 'center', borderRadius: 26, paddingHorizontal: 24, paddingVertical: 13, backgroundColor: brand.orange },
  secondary: { minHeight: 52, justifyContent: 'center', borderRadius: 26, paddingHorizontal: 24, paddingVertical: 13, backgroundColor: brand.soft },
  secondaryCompact: { backgroundColor: brand.paper },
  actionText: { ...voice.button, color: brand.ink },
  more: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  moreText: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  details: { gap: 12 },
  label: { fontSize: 14, lineHeight: 19, fontWeight: '800', letterSpacing: -0.25, color: brand.ink },
  small: { fontSize: 14, lineHeight: 20, letterSpacing: -0.15, color: brand.ink },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
});
