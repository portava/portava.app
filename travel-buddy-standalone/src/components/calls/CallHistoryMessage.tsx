/**
 * calls/CallHistoryMessage — call system messages in the thread timeline
 * (spec §18): "Missed voice call", "Call declined", "Voice call · 4 min", …
 * The server writes these lines; this component only renders them, adding a
 * permission-aware "Call back" affordance for missed incoming calls.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Phone, PhoneMissed, PhoneOff, Video } from 'lucide-react-native';
import { useTelegraphTheme, type TelegraphPalette } from '../../features/telegraph/theme/telegraphTheme.ts';
import { pressedLook, say } from '../../features/telegraph/ui/look.ts';

export type CallHistorySubtype =
  | 'call_ended' | 'call_missed' | 'call_declined' | 'call_canceled' | 'call_failed';

export function CallHistoryMessage({
  subtype, body, mine, onCallBack,
}: {
  subtype: string;
  body: string | null;
  /** True when the viewer started the call (sender of the system line). */
  mine: boolean;
  /**
   * Present only when calling back is still available (thread eligible and
   * viewer was the callee). The server remains the authorization.
   */
  onCallBack?: (type: 'voice' | 'video') => void;
}) {
  const { palette, styles: s } = useTelegraphTheme(makeStyles);
  const label = body && body.trim().length > 0 ? body : 'Call';
  const isMissed = subtype === 'call_missed';
  const isVideo = /video/i.test(label);
  const missedForViewer = isMissed && !mine;
  const Icon = missedForViewer ? PhoneMissed
    : subtype === 'call_declined' || subtype === 'call_canceled' || subtype === 'call_failed' ? PhoneOff
    : isVideo ? Video : Phone;
  const tone = missedForViewer ? palette.danger : palette.mute;

  return (
    <View style={s.wrap}>
      <View style={s.line}>
        <Icon size={16} strokeWidth={2.2} color={tone} />
        <Text style={[s.text, missedForViewer && s.missedText]}>{label}</Text>
      </View>
      {missedForViewer && onCallBack ? (
        <Pressable
          style={({ pressed }) => [s.callBackBtn, pressed && pressedLook]}
          onPress={() => onCallBack(isVideo ? 'video' : 'voice')}
          accessibilityRole="button"
          accessibilityLabel="Call back" accessibilityValue={{ text: isVideo ? 'Video call' : 'Voice call' }}
          hitSlop={6}
        >
          {isVideo ? <Video size={17} strokeWidth={2.2} color={palette.mainOn} /> : <Phone size={17} strokeWidth={2.2} color={palette.mainOn} />}
          <Text style={s.callBackText}>Call back</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

// A line of the conversation, not a box in it; the way back to a missed call is the one button.
const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  wrap: { alignItems: 'center', marginVertical: 10, gap: 8 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 12 },
  text: { ...say.small, color: p.mute },
  missedText: { color: p.danger, fontWeight: '700' },
  callBackBtn: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, borderRadius: 22, backgroundColor: p.main },
  callBackText: { ...say.button, color: p.mainOn },
});
