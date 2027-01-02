/** On top of an open Passport that could not be read again: what was read before stays, and is said to be old. */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { brand, voice } from '../../theme/brand.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

export function PassportStaleNote({ busy, onRetry }: { busy: boolean; onRetry: () => void }) {
  const state = { busy, disabled: busy };
  return (
    <View style={s.note} testID="passport-stale">
      <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.text}>Could not refresh your passport. What you see may be out of date.</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Try again, refresh your passport" accessibilityState={state} {...webState(state)}
        disabled={busy} onPress={onRetry} hitSlop={4} style={({ pressed }) => [s.button, pressed && s.pressed]}>
        {/* The words keep their place, so that the button does not change its size. */}
        <Text style={[s.label, busy && s.away]}>Try again</Text>
        {busy && <View style={s.over}><ActivityIndicator size="small" color={brand.paper} /></View>}
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  note: {
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginHorizontal: 16, marginTop: 16,
    borderRadius: 24, paddingLeft: 18, paddingRight: 10, paddingVertical: 10, backgroundColor: brand.tint,
  },
  text: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.ink, flexGrow: 1, flexShrink: 1, flexBasis: 170 },
  button: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 18, backgroundColor: brand.ink },
  label: { ...voice.button, fontSize: 15, color: brand.paper },
  away: { opacity: 0 },
  over: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
});
