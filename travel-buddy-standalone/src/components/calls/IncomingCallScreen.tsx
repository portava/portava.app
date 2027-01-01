/**
 * calls/IncomingCallScreen — full-screen incoming call UI (spec §12).
 * Voice calls: Decline / Accept. Video calls: Decline / Accept Voice /
 * Accept Video — the camera never turns on without explicit action.
 * It rings until a button is touched: what comes after that (no network, no
 * microphone) is on the screen.
 */
import React, { useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { AboveSheets } from '../AboveSheets.tsx';
import { CallAvatar } from './CallAvatar.tsx'; import { FrontStatusBar } from '../ui/FrontStatusBar.tsx';
import { Phone, PhoneOff, Video } from 'lucide-react-native';
import type { IncomingCallInfo } from '../../context/CallContext.tsx';
import { startRinging } from '../../lib/ring.ts';
import { brand } from '../../theme/brand.ts'; import { CALL, call } from './callLook.ts';
import { VerifiedStamp } from '../ui/VerifiedStamp.tsx';

export function IncomingCallScreen({
  info, visible, onAcceptVoice, onAcceptVideo, onDecline,
}: {
  info: IncomingCallInfo | null;
  visible: boolean;
  onAcceptVoice: () => void;
  onAcceptVideo: () => void;
  onDecline: () => void;
}) {
  const [touched, setTouched] = useState<string | null>(null);
  const ringingFor = visible && info && info.callId !== touched ? info.callId : null;
  useEffect(() => (ringingFor ? startRinging() : undefined), [ringingFor]);

  if (!info) return null;
  const { callId } = info;
  const answer = (act: () => void) => () => { setTouched(callId); act(); };
  const isVideo = info.callType === 'video';
  const displayName = info.caller.name
    ?? (info.caller.handle ? `@${info.caller.handle}` : 'Traveler');

  return (
    <AboveSheets visible={visible} animationType="fade" onRequestClose={onDecline}>
      <View style={call.root}><FrontStatusBar style="light" />
        <View style={[call.top, s.top]}>
          <CallAvatar uri={info.caller.avatarUrl} name={displayName} size={148} initialsSize={50} />
          <View style={s.nameRow}>
            <Text style={[call.name, s.name]} numberOfLines={2}>{displayName}</Text>
            {info.caller.verified ? <VerifiedStamp size="sm" dark /> : null}
          </View>
          <Text style={call.status}>
            {isVideo ? 'Incoming video call' : 'Incoming voice call'}
          </Text>
          <Text style={call.quiet}>
            {info.contextType === 'rent_a_buddy' ? 'Rent a Buddy · Rumazi' : 'Telegraph · Rumazi'}
          </Text>
        </View>

        <View style={s.actions}>
          <ActionBtn color={CALL.end} label="Decline" onPress={answer(onDecline)}>
            <PhoneOff size={29} strokeWidth={2.2} color={CALL.words} />
          </ActionBtn>
          <ActionBtn color={CALL.take} label={isVideo ? 'Accept as voice' : 'Accept'} onPress={answer(onAcceptVoice)}>
            <Phone size={29} strokeWidth={2.2} color={CALL.words} />
          </ActionBtn>
          {isVideo ? (
            <ActionBtn color={CALL.words} label="Accept with video" onPress={answer(onAcceptVideo)}>
              <Video size={29} strokeWidth={2.2} color={brand.ink} />
            </ActionBtn>
          ) : null}
        </View>
      </View>
    </AboveSheets>
  );
}

function ActionBtn({ color: bg, label, onPress, children }: {
  color: string; label: string; onPress: () => void; children: React.ReactNode;
}) {
  return (
    <View style={s.actionWrap}>
      <Pressable
        style={({ pressed }) => [call.round, { backgroundColor: bg }, pressed && call.pressed]}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={label}
      >
        {children}
      </Pressable>
      <Text style={s.actionLabel}>{label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  top: { flex: 1, justifyContent: 'center' },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 18 },
  name: { maxWidth: 300 },
  actions: { flexDirection: 'row', justifyContent: 'center', alignItems: 'flex-start', gap: 12, paddingHorizontal: 16, paddingBottom: 26 },
  actionWrap: { flex: 1, minWidth: 0, maxWidth: 112, alignItems: 'center', gap: 10 },
  actionLabel: { fontSize: 15, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: CALL.words, textAlign: 'center' },
});
