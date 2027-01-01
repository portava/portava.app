/**
 * calls/GroupCallScreen — in-room UI for group voice rooms (Crew Calls).
 * Participant list with avatars, active-speaker indicator, participant
 * count, mute/speaker/leave controls, and minimize (spec Phase 4).
 */
import React from 'react';
import {
  View, Text, StyleSheet, ActivityIndicator, FlatList,
} from 'react-native';
import { AboveSheets } from '../AboveSheets.tsx';
import { CallAvatar } from './CallAvatar.tsx'; import { FrontStatusBar } from '../ui/FrontStatusBar.tsx';
import type { CallPhase } from '../../context/CallContext.tsx';
import type { CallParticipantDto } from '../../services/calls.ts';
import { CallControls } from './CallControls.tsx'; import { CALL, call } from './callLook.ts';

function fmtElapsed(sec: number): string {
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function participantLabel(p: CallParticipantDto): string {
  return p.name ?? (p.handle ? `@${p.handle}` : 'Traveler');
}

export function GroupCallScreen({
  visible, phase, elapsedSec, participants, participantCount, activeSpeakerIds,
  micMuted, speakerOn,
  onToggleMute, onToggleSpeaker, onHangUp, onMinimize,
}: {
  visible: boolean;
  phase: CallPhase;
  elapsedSec: number;
  participants: CallParticipantDto[];
  participantCount: number;
  activeSpeakerIds: string[];
  micMuted: boolean;
  speakerOn: boolean;
  onToggleMute: () => void;
  onToggleSpeaker: () => void;
  onHangUp: () => void;
  onMinimize: () => void;
}) {
  const statusLine =
    phase === 'connecting' ? 'Connecting…'
    : phase === 'reconnecting' ? 'Reconnecting…'
    : phase === 'connected' ? fmtElapsed(elapsedSec)
    : '';
  const count = Math.max(participantCount, 1);
  const speaking = new Set(activeSpeakerIds);

  return (
    <AboveSheets visible={visible} animationType="slide" onRequestClose={onMinimize}>
      <View style={call.root}><FrontStatusBar style="light" />
        <View style={[call.column, s.top]}>
          <Text style={call.room} accessibilityRole="header">Crew Call</Text>
          <Text style={call.quiet}>{count} {count === 1 ? 'person' : 'people'}</Text>
          <View style={call.statusRow}>
            {(phase === 'connecting' || phase === 'reconnecting') ? (
              <ActivityIndicator size="small" color={CALL.words} />
            ) : null}
            <Text style={call.status}>{statusLine}</Text>
          </View>
        </View>

        <FlatList
          data={participants}
          keyExtractor={(p) => p.userId}
          style={call.list}
          contentContainerStyle={[call.column, call.listContent]}
          renderItem={({ item }) => {
            const isSpeaking = speaking.has(item.userId);
            return (
              <View style={call.person} accessibilityLabel={`${participantLabel(item)}${isSpeaking ? ', speaking' : ''}`}>
                <View style={[call.ring, isSpeaking && call.ringOn]}>
                  <CallAvatar uri={item.avatarUrl} name={participantLabel(item)} size={52} initialsSize={18} />
                </View>
                <Text style={call.personName} numberOfLines={1}>{participantLabel(item)}</Text>
                {isSpeaking ? <Text style={call.speaking}>Speaking</Text> : null}
              </View>
            );
          }}
          ListEmptyComponent={<Text style={call.empty}>Connecting to the room…</Text>}
        />

        <CallControls
          micMuted={micMuted}
          cameraOn={false}
          speakerOn={speakerOn}
          showVideoControls={false}
          onToggleMute={onToggleMute}
          onToggleCamera={() => {}}
          onFlipCamera={() => {}}
          onToggleSpeaker={onToggleSpeaker}
          onHangUp={onHangUp}
          onMinimize={onMinimize}
        />
      </View>
    </AboveSheets>
  );
}

const s = StyleSheet.create({
  top: { gap: 4, paddingHorizontal: 24 },
});
