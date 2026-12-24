/**
 * calls/CallSurface — the ONE root-level presenter for all call UI (spec §12,
 * §13, §16). Mounted once inside <CallProvider> in the root layout, so the
 * incoming/outgoing screens and the minimized pill overlay any screen and
 * survive navigation without a second call instance ever being created.
 */
import React, { useEffect, useRef } from 'react';
import { Alert, View, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCallState, useCallActions } from '../../context/CallContext.tsx';
import { useSession } from '../../context/SessionContext.tsx';
import { IncomingCallScreen } from './IncomingCallScreen.tsx';
import { OutgoingCallScreen } from './OutgoingCallScreen.tsx';
import { GroupCallScreen } from './GroupCallScreen.tsx';
import { EventRoomScreen } from './EventRoomScreen.tsx';
import { ActiveCallPill } from './ActiveCallPill.tsx';
import { ensureCallMediaPermissions } from '../../services/callPermissions.ts'; import { tr } from '../../i18n/index.ts';
const IN_CALL_PHASES = new Set(['outgoing_ringing', 'connecting', 'connected', 'reconnecting']);

export function CallSurface() {
  const state = useCallState();
  const actions = useCallActions();
  const { isAuthed, userId, sessionRevision } = useSession();
  const insets = useSafeAreaInsets();

  // Restore an in-progress call after app relaunch (once per sign-in).
  const restored = useRef<string | null>(null);
  useEffect(() => {
    if (!isAuthed || !userId) { restored.current = null; return; }
    const key = `${userId}:${sessionRevision}`;
    if (restored.current === key) return;
    restored.current = key;
    actions.restoreActiveCall().catch(() => {});
  }, [isAuthed, userId, sessionRevision, actions]);

  // Surface call outcomes/errors exactly once ("No answer", "Call declined", …).
  const lastError = useRef<string | null>(null);
  useEffect(() => {
    if (!state.error || state.error === lastError.current) {
      if (!state.error) lastError.current = null;
      return;
    }
    lastError.current = state.error;
    Alert.alert(tr('calls.call'), state.error, [{ text: tr('common.ok'), onPress: () => actions.dismissError() }]);
  }, [state.error, actions]);

  const inCall = IN_CALL_PHASES.has(state.phase);
  const isVideo = state.session?.callType === 'video';
  const isGroup = state.session?.callType === 'group_voice';
  const isEventRoom = isGroup && state.session?.contextType === 'event';
  const peerName = state.peer?.name ?? tr('calls.traveler');
  const groupCount = Math.max(state.participantCount, 1);
  const pillLabel = isEventRoom
    ? tr('calls.voiceRoomListening', { groupCount })
    : isGroup
      ? tr('calls.crewCallPeople', { count: groupCount })
      : tr('calls.callWith', { peerName });
  const canModerate = state.myRole === 'host' || state.myRole === 'cohost';
  const moderate = (uid: string, action: 'speaker' | 'listener' | 'mute' | 'remove') => {
    const target = state.participants.find(p => p.userId === uid) ?? (action === 'remove' ? state.removalsToRetry?.find(p => p.userId === uid) : undefined);
    if (target) void actions.moderateParticipant(target, action);
  };

  const incoming = useRef(state.incoming);
  incoming.current = state.incoming;
  useEffect(() => () => { incoming.current = null; }, []);

  async function acceptWith(asVideo: boolean) {
    const inc = state.incoming;
    if (!inc) return;
    const wanted = asVideo && inc.callType === 'video' ? 'video' : 'voice';
    const allowed = await ensureCallMediaPermissions(wanted, () => incoming.current === inc);
    if (incoming.current !== inc) return;
    if (allowed === null) return; // mic denied — keep ringing so they can retry/decline
    await actions.accept(allowed === 'video');
  }

  return (
    <>
      <IncomingCallScreen
        info={state.incoming}
        visible={state.phase === 'incoming_ringing'}
        onAcceptVoice={() => { void acceptWith(false); }}
        onAcceptVideo={() => { void acceptWith(true); }}
        onDecline={() => { void actions.decline(); }}
      />

      <EventRoomScreen
        visible={inCall && !state.minimized && !!isEventRoom}
        phase={state.phase}
        elapsedSec={state.elapsedSec}
        participants={state.participants}
        activeSpeakerIds={state.activeSpeakerIds}
        myRole={state.myRole}
        myUserId={userId}
        handRaised={state.handRaised}
        micMuted={state.micMuted}
        speakerOn={state.speakerOn}
        onToggleMute={() => { void actions.toggleMute(); }}
        onToggleSpeaker={() => { void actions.toggleSpeaker(); }}
        onToggleHand={() => { void actions.setHandRaised(!state.handRaised); }}
        onHangUp={() => { void actions.hangUp(); }}
        onMinimize={() => actions.setMinimized(true)}
        roomPending={state.roomPending} removalsToRetry={state.removalsToRetry}
        moderation={canModerate && state.session ? {
          promote: uid => moderate(uid, 'speaker'),
          demote: uid => moderate(uid, 'listener'),
          mute: uid => moderate(uid, 'mute'),
          remove: uid => moderate(uid, 'remove'),
          endRoom: () => { void actions.endEventRoom(); },
        } : undefined}
      />

      <GroupCallScreen
        visible={inCall && !state.minimized && isGroup && !isEventRoom}
        phase={state.phase}
        elapsedSec={state.elapsedSec}
        participants={state.participants}
        participantCount={state.participantCount}
        activeSpeakerIds={state.activeSpeakerIds}
        micMuted={state.micMuted}
        speakerOn={state.speakerOn}
        onToggleMute={() => { void actions.toggleMute(); }}
        onToggleSpeaker={() => { void actions.toggleSpeaker(); }}
        onHangUp={() => { void actions.hangUp(); }}
        onMinimize={() => actions.setMinimized(true)}
      />

      <OutgoingCallScreen
        visible={inCall && !state.minimized && !isGroup}
        phase={state.phase}
        isVideo={!!isVideo}
        elapsedSec={state.elapsedSec}
        peerName={peerName}
        peerAvatarUrl={state.peer?.avatarUrl ?? null}
        micMuted={state.micMuted}
        cameraOn={state.cameraOn}
        speakerOn={state.speakerOn}
        onToggleMute={() => { void actions.toggleMute(); }}
        onToggleCamera={() => { void actions.toggleCamera(); }}
        onFlipCamera={() => { void actions.flipCamera(); }}
        onToggleSpeaker={() => { void actions.toggleSpeaker(); }}
        onHangUp={() => { void actions.hangUp(); }}
        onMinimize={() => actions.setMinimized(true)}
      />

      {inCall && state.minimized ? (
        <View style={[s.pillWrap, { top: insets.top }]} pointerEvents="box-none">
          <ActiveCallPill
            label={pillLabel}
            elapsedSec={state.elapsedSec}
            micMuted={state.micMuted}
            hideMute={isEventRoom && (!state.myRole || state.myRole === 'listener')}
            reconnecting={state.phase === 'reconnecting'}
            onPress={() => actions.setMinimized(false)}
            onToggleMute={() => { void actions.toggleMute(); }}
            onHangUp={() => { void actions.hangUp(); }}
          />
        </View>
      ) : null}
    </>
  );
}

const s = StyleSheet.create({
  pillWrap: { position: 'absolute', left: 0, right: 0, zIndex: 999, elevation: 12 },
});
