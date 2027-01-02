/**
 * calls/ActiveCallPill — persistent minimized-call bar (spec §16).
 * Rendered above the app content (below any header) while a call is
 * minimized, surviving navigation. Tap → restore; quick mute + hang up.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Mic, MicOff, Phone } from 'lucide-react-native';
import { avatar, dot } from '../../theme/tokens.ts'; import { CALL, call } from './callLook.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

function fmtElapsed(sec: number): string {
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function ActiveCallPill({
  label, elapsedSec, micMuted, hideMute, reconnecting, onPress, onToggleMute, onHangUp,
}: {
  /** "Call with Alex" / "Crew Call · 4 people" */
  label: string;
  elapsedSec: number;
  micMuted: boolean;
  hideMute?: boolean;
  reconnecting?: boolean;
  onPress: () => void;
  onToggleMute: () => void;
  onHangUp: () => void;
}) {
  return (
    <View style={s.pill}>
      <Pressable style={({ pressed }) => [s.restore, pressed && call.pressed]}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={`Return to call. ${label}`} accessibilityValue={spokenValue(reconnecting && 'Reconnecting…')}
      >
        <View style={s.liveDot} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={s.label} numberOfLines={1}>{label}</Text>
          <Text style={s.time}>{reconnecting ? 'Reconnecting…' : fmtElapsed(elapsedSec)}</Text>
        </View>
      </Pressable>
      {!hideMute && <Pressable
        style={({ pressed }) => [s.iconBtn, micMuted && s.iconBtnOn, pressed && call.pressed]}
        onPress={onToggleMute}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={micMuted ? 'Unmute' : 'Mute'}
      >
        {micMuted ? <MicOff size={19} strokeWidth={2.2} color={CALL.ground} /> : <Mic size={19} strokeWidth={2.2} color={CALL.words} />}
      </Pressable>}
      <Pressable
        style={({ pressed }) => [s.iconBtn, s.endBtn, pressed && call.pressed]}
        onPress={onHangUp}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel="End call"
      >
        <View style={call.down}><Phone size={19} strokeWidth={2.2} color={CALL.words} /></View>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  pill: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    marginHorizontal: 12, marginTop: 6, minHeight: 56,
    paddingLeft: 18, paddingRight: 8, borderRadius: 28,
    backgroundColor: CALL.ground, borderWidth: 1, borderColor: CALL.step,
    shadowColor: '#141416', shadowOpacity: 0.24, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 6,
  },
  restore: { flex: 1, minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 12 },
  liveDot: { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: CALL.live },
  label: { fontSize: 15, lineHeight: 19, fontWeight: '700', letterSpacing: -0.25, color: CALL.words },
  time: { fontSize: 13, lineHeight: 17, color: CALL.quiet, fontVariant: ['tabular-nums'] },
  iconBtn: {
    width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2,
    backgroundColor: CALL.step,
    alignItems: 'center', justifyContent: 'center',
  },
  iconBtnOn: { backgroundColor: CALL.words },
  endBtn: { backgroundColor: CALL.end },
});
