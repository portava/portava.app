/**
 * calls/EventRoomScreen — in-room UI for Event Voice Rooms (spec Phase 5).
 *
 * Role-aware: listeners see a Raise-hand control and a mic that stays off
 * (publishing is denied at the token grant server-side); speakers get the
 * normal mute toggle; hosts/co-hosts additionally get a moderation sheet on
 * each participant (promote/demote, mute, remove) plus End room. All
 * moderation is authorized server-side through the canonical engine.
 */
import React from 'react';
import {
  View, Text, StyleSheet, ActivityIndicator, SectionList,
  Pressable, Alert,
} from 'react-native';
import { AboveSheets } from '../AboveSheets.tsx';
import { CallAvatar } from './CallAvatar.tsx'; import { FrontStatusBar } from '../ui/FrontStatusBar.tsx';
import { Hand, MicOff } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts'; import { avatar } from '../../theme/tokens.ts';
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

const SPEAKER_ROLES = new Set(['host', 'cohost', 'speaker']);

export interface EventRoomModeration {
  promote(userId: string): void;
  demote(userId: string): void;
  mute(userId: string): void;
  remove(userId: string): void;
  endRoom(): void;
}

export function EventRoomScreen({
  visible, phase, elapsedSec, participants, activeSpeakerIds,
  myRole, myUserId, handRaised, micMuted, speakerOn,
  onToggleMute, onToggleSpeaker, onToggleHand, onHangUp, onMinimize,
  moderation, roomPending = false, removalsToRetry = [],
}: {
  visible: boolean;
  phase: CallPhase;
  elapsedSec: number;
  participants: CallParticipantDto[];
  activeSpeakerIds: string[];
  /** My room role: host | cohost | speaker | listener. */
  myRole: string | null;
  myUserId: string | null;
  handRaised: boolean;
  micMuted: boolean;
  speakerOn: boolean;
  onToggleMute: () => void;
  onToggleSpeaker: () => void;
  onToggleHand: () => void;
  onHangUp: () => void;
  onMinimize: () => void;
  /** Present only for hosts/co-hosts — drives the moderation sheet. */
  moderation?: EventRoomModeration;
  roomPending?: boolean;
  removalsToRetry?: CallParticipantDto[];
}) {
  const statusLine =
    phase === 'connecting' ? 'Connecting…'
    : phase === 'reconnecting' ? 'Reconnecting…'
    : phase === 'connected' ? fmtElapsed(elapsedSec)
    : '';
  const speaking = new Set(activeSpeakerIds);
  const isListener = myRole === 'listener';
  const waiting = roomPending || phase !== 'connected';
  const canModerate = !!moderation && (myRole === 'host' || myRole === 'cohost');

  const speakers = participants.filter((p) => SPEAKER_ROLES.has(p.role));
  const listeners = participants.filter((p) => !SPEAKER_ROLES.has(p.role));
  const listenerCount = listeners.length;
  const sections = [
    { title: 'Speakers', data: speakers },
    { title: `Listening · ${listenerCount}`, data: listeners },
  ];

  const openModeration = (p: CallParticipantDto) => {
    if (waiting || !canModerate || !moderation || p.userId === myUserId) return;
    const isStaff = p.role === 'host' || p.role === 'cohost';
    const isSpeaker = p.role === 'speaker';
    const buttons: Array<{ text: string; style?: 'cancel' | 'destructive'; onPress?: () => void }> = [];
    if (!isStaff && !isSpeaker) buttons.push({ text: 'Invite to speak', onPress: () => moderation.promote(p.userId) });
    if (isSpeaker) buttons.push({ text: 'Move to listeners', onPress: () => moderation.demote(p.userId) });
    if (!isStaff) buttons.push({ text: 'Mute', onPress: () => moderation.mute(p.userId) });
    if (!isStaff) buttons.push({ text: 'Remove from room', style: 'destructive', onPress: () => moderation.remove(p.userId) });
    buttons.push({ text: 'Cancel', style: 'cancel' });
    Alert.alert(participantLabel(p), 'Moderate this participant', buttons);
  };

  return (
    <AboveSheets visible={visible} animationType="slide" onRequestClose={onMinimize}>
      <View style={call.root}><FrontStatusBar style="light" />
        <View style={[call.column, s.top]}>
          <Text style={call.room} accessibilityRole="header">Live Voice Room</Text>
          <Text style={call.quiet}>{listenerCount} listening</Text>
          <View style={call.statusRow}>
            {(phase === 'connecting' || phase === 'reconnecting') ? (
              <ActivityIndicator size="small" color={CALL.words} />
            ) : null}
            <Text style={call.status} accessibilityLiveRegion="polite">{roomPending ? 'Confirming room change…' : statusLine}</Text>
          </View>
        </View>

        <SectionList
          sections={sections}
          keyExtractor={(p) => p.userId}
          style={call.list}
          contentContainerStyle={[call.column, call.listContent]}
          renderSectionHeader={({ section }) => (
            <Text style={s.sectionHeader} accessibilityRole="header">{section.title}</Text>
          )}
          renderItem={({ item }) => {
            const isSpeaking = speaking.has(item.userId);
            const hasHand = !!item.handRaisedAt;
            return (
              <Pressable
                style={({ pressed }) => [call.person, pressed && call.pressed]}
                disabled={!canModerate || waiting || item.userId === myUserId}
                onLongPress={() => openModeration(item)}
                onPress={() => openModeration(item)}
                accessibilityRole={canModerate ? 'button' : undefined}
                accessibilityLabel={`${participantLabel(item)}${hasHand ? ', hand raised' : ''}${isSpeaking ? ', speaking' : ''}`}
              >
                <View style={[call.ring, isSpeaking && call.ringOn]}>
                  <CallAvatar uri={item.avatarUrl} name={participantLabel(item)} size={52} initialsSize={18} />
                </View>
                <Text style={call.personName} numberOfLines={1}>{participantLabel(item)}</Text>
                {hasHand ? <View style={s.hand}><Hand size={18} strokeWidth={2.3} color={brand.ink} /></View> : null}
                {isSpeaking ? <Text style={call.speaking}>Speaking</Text> : null}
              </Pressable>
            );
          }}
          ListEmptyComponent={<Text style={call.empty}>Connecting to the room…</Text>}
        />

        {isListener ? (
          <View style={s.listenerBar}>
            <View style={s.listenerNote}>
              <MicOff size={18} strokeWidth={2.2} color={CALL.quiet} />
              <Text style={s.listenerNoteText}>You're listening</Text>
            </View>
            <Pressable
              style={({ pressed }) => [s.handBtn, handRaised && s.handBtnActive, pressed && call.pressed]}
              onPress={onToggleHand}
              disabled={waiting}
              accessibilityState={{ busy: roomPending, disabled: waiting }}
              accessibilityRole="button"
              accessibilityLabel={handRaised ? 'Lower hand' : 'Raise hand'}
            >
              <Hand size={19} strokeWidth={2.3} color={handRaised ? brand.ink : CALL.words} />
              <Text style={[s.handText, handRaised && s.handTextActive]}>
                {handRaised ? 'Lower hand' : 'Raise hand'}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {canModerate && removalsToRetry.map(row => (
          <RetryRemoval key={row.userId} person={participantLabel(row)} busy={roomPending}
            disabled={waiting} onPress={() => moderation!.remove(row.userId)} />
        ))}
        {canModerate ? (
          <Pressable
            style={({ pressed }) => [s.endRoomBtn, pressed && call.pressed]}
            disabled={waiting}
            accessibilityState={{ busy: roomPending, disabled: waiting }}
            onPress={() => {
              Alert.alert('End room', 'End this voice room for everyone?', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'End room', style: 'destructive', onPress: () => moderation!.endRoom() },
              ]);
            }}
            accessibilityRole="button"
            accessibilityLabel="End room"
          >
            <Text style={s.endRoomText}>End room for everyone</Text>
          </Pressable>
        ) : null}

        <CallControls
          micMuted={micMuted}
          cameraOn={false}
          speakerOn={speakerOn}
          showVideoControls={false}
          muteDisabled={isListener}
          onToggleMute={isListener ? () => {} : onToggleMute}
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
  sectionHeader: { fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.45, color: CALL.quiet, marginTop: 14, marginBottom: 2 },
  hand: { width: avatar.s34, height: avatar.s34, borderRadius: avatar.s34 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: CALL.words },
  listenerBar: { ...StyleSheet.flatten(call.column), flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 24, marginBottom: 6 },
  listenerNote: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  listenerNoteText: { ...StyleSheet.flatten(call.quiet), fontSize: 16, lineHeight: 21, flexShrink: 1 },
  handBtn: { minHeight: 48, borderRadius: 24, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, backgroundColor: CALL.step },
  handBtnActive: { backgroundColor: CALL.words },
  handText: { fontSize: 16, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: CALL.words },
  handTextActive: { color: brand.ink },
  endRoomBtn: { alignSelf: 'center', minHeight: 44, justifyContent: 'center', paddingHorizontal: 20 },
  endRoomText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: CALL.warn, textAlign: 'center' },
});

/** The server refuses the removed person already. This repeats only the disconnection it could not confirm. */
function RetryRemoval({ person, busy, disabled, onPress }: { person: string; busy: boolean; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable style={({ pressed }) => [s.endRoomBtn, pressed && call.pressed]} disabled={disabled} accessibilityState={{ busy, disabled }} onPress={onPress}
      accessibilityRole="button" accessibilityLabel={`Disconnect ${person} again`}>
      <Text style={s.endRoomText}>{`${person} may still be connected. Disconnect again`}</Text>
    </Pressable>
  );
}
