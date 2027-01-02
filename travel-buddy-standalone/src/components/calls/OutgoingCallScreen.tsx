/**
 * calls/OutgoingCallScreen — outgoing/in-call screen for direct calls
 * (spec §13, §15). Phase-driven copy: Calling… / Connecting… /
 * Reconnecting… / timer while connected. Never leaves the user stuck —
 * ring timeout and connect failures are handled by CallContext.
 */
import React from 'react';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { AboveSheets } from '../AboveSheets.tsx';
import { CallAvatar } from './CallAvatar.tsx'; import { FrontStatusBar } from '../ui/FrontStatusBar.tsx';
import type { CallPhase } from '../../context/CallContext.tsx';
import { CallControls } from './CallControls.tsx'; import { CALL, call } from './callLook.ts';

function fmtElapsed(sec: number): string {
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function OutgoingCallScreen({
  visible, phase, isVideo, elapsedSec,
  peerName, peerAvatarUrl,
  micMuted, cameraOn, speakerOn,
  onToggleMute, onToggleCamera, onFlipCamera, onToggleSpeaker, onHangUp, onMinimize,
}: {
  visible: boolean;
  phase: CallPhase;
  isVideo: boolean;
  elapsedSec: number;
  peerName: string;
  peerAvatarUrl: string | null;
  micMuted: boolean;
  cameraOn: boolean;
  speakerOn: boolean;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  onFlipCamera: () => void;
  onToggleSpeaker: () => void;
  onHangUp: () => void;
  onMinimize: () => void;
}) {
  const statusLine =
    phase === 'outgoing_ringing' ? 'Calling…'
    : phase === 'connecting' ? 'Connecting…'
    : phase === 'reconnecting' ? 'Reconnecting…'
    : phase === 'connected' ? fmtElapsed(elapsedSec)
    : '';

  return (
    <AboveSheets visible={visible} animationType="slide" onRequestClose={onMinimize}>
      <View style={call.root}><FrontStatusBar style="light" />
        {/* Video surface placeholder — the LiveKit bridge renders remote/local
            tracks into this layer during Phase 2 integration. */}
        <View style={s.mediaLayer} />

        <View style={[call.top, s.top]}>
          <CallAvatar uri={peerAvatarUrl} name={peerName} size={148} initialsSize={50} />
          <Text style={[call.name, s.name]} numberOfLines={2}>{peerName}</Text>
          <View style={call.statusRow}>
            {(phase === 'connecting' || phase === 'reconnecting') ? (
              <ActivityIndicator size="small" color={CALL.words} />
            ) : null}
            <Text style={call.status}>{statusLine}</Text>
          </View>
        </View>

        <CallControls
          micMuted={micMuted}
          cameraOn={cameraOn}
          speakerOn={speakerOn}
          showVideoControls={isVideo}
          onToggleMute={onToggleMute}
          onToggleCamera={onToggleCamera}
          onFlipCamera={onFlipCamera}
          onToggleSpeaker={onToggleSpeaker}
          onHangUp={onHangUp}
          onMinimize={onMinimize}
        />
      </View>
    </AboveSheets>
  );
}

const s = StyleSheet.create({
  mediaLayer: { ...StyleSheet.absoluteFillObject },
  top: { flex: 1, justifyContent: 'center' },
  name: { maxWidth: 340, marginTop: 18 },
});
