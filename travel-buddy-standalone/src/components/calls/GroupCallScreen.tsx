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
import { CallAvatar } from './CallAvatar.tsx';
import type { CallPhase } from '../../context/CallContext.tsx';
import type { CallParticipantDto } from '../../services/calls.ts';
import { CallControls } from './CallControls.tsx'; import { tr } from '../../i18n/index.ts';

function fmtElapsed(sec: number): string {
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function participantLabel(p: CallParticipantDto): string {
  return p.name ?? (p.handle ? `@${p.handle}` : tr('calls.traveler'));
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
    phase === 'connecting' ? tr('calls.connecting')
    : phase === 'reconnecting' ? tr('calls.reconnecting')
    : phase === 'connected' ? fmtElapsed(elapsedSec)
    : '';
  const count = Math.max(participantCount, 1);
  const speaking = new Set(activeSpeakerIds);

  return (
    <AboveSheets visible={visible} animationType="slide" onRequestClose={onMinimize}>
      <View style={s.root}>
        <View style={s.top}>
          <Text style={s.title}>{tr('calls.crewCall')}</Text>
          <Text style={s.count}>{tr('calls.people', { count })}</Text>
          <View style={s.statusRow}>
            {(phase === 'connecting' || phase === 'reconnecting') ? (
              <ActivityIndicator size="small" color="#D1D5DB" />
            ) : null}
            <Text style={s.status}>{statusLine}</Text>
          </View>
        </View>

        <FlatList
          data={participants}
          keyExtractor={(p) => p.userId}
          style={s.list}
          contentContainerStyle={s.listContent}
          renderItem={({ item }) => {
            const isSpeaking = speaking.has(item.userId);
            return (
              <View style={s.row} accessibilityLabel={isSpeaking ? tr('calls.personSpeaking', { name: participantLabel(item) }) : participantLabel(item)}>
                <View style={[s.avatarWrap, isSpeaking && s.avatarSpeaking]}>
                  <CallAvatar uri={item.avatarUrl} name={participantLabel(item)} size={46} initialsSize={16} />
                </View>
                <Text style={s.rowName} numberOfLines={1}>{participantLabel(item)}</Text>
                {isSpeaking ? <Text style={s.speakingTag}>{tr('calls.speaking2')}</Text> : null}
              </View>
            );
          }}
          ListEmptyComponent={<Text style={s.empty}>{tr('calls.connectingToTheRoom')}</Text>}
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
  root: {
    flex: 1, backgroundColor: '#101828',
    justifyContent: 'space-between', paddingTop: 84, paddingBottom: 46,
  },
  top: { alignItems: 'center', gap: 4 },
  title: { fontSize: 24, fontWeight: '800', color: '#fff' },
  count: { fontSize: 14.5, color: '#9CA3AF', fontWeight: '600' },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 24 },
  status: { fontSize: 15, color: '#D1D5DB', fontVariant: ['tabular-nums'] },
  list: { flex: 1, marginTop: 18 },
  listContent: { paddingHorizontal: 24, gap: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatarWrap: { borderRadius: 27, borderWidth: 2, borderColor: 'transparent', padding: 2 },
  avatarSpeaking: { borderColor: '#34D399' },
  rowName: { flex: 1, fontSize: 16, fontWeight: '600', color: '#F3F4F6' },
  speakingTag: { fontSize: 12, fontWeight: '700', color: '#34D399' },
  empty: { textAlign: 'center', color: '#6B7280', fontSize: 14, marginTop: 30 },
});
