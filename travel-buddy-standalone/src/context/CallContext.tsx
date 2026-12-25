/**
 * CallContext — the ONE client call manager (spec §30).
 *
 * Owns current call state, mic/camera/speaker flags, minimized state, ring
 * timeout, and the media connection lifecycle. Screens consume this context;
 * nothing else in the app may connect to LiveKit directly.
 *
 * Media is behind a LiveKitBridge port so this file has no native SDK
 * import: the app wires the real bridge (built on @livekit/react-native)
 * into <CallProvider bridge={...}>. Until a bridge is provided, calls fail
 * gracefully with a clear error.
 *
 * Outgoing semantics: the caller connects to the room immediately but the
 * UI phase stays 'outgoing_ringing' until the server publishes
 * call.accepted (routed here via noteAccepted). The local ring timer is a
 * UI mirror of the server sweep — on expiry the call ends with "No answer"
 * so the user is never stuck.
 */
import React, {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react';
import {
  startCall as apiStart, acceptCall as apiAccept, declineCall as apiDecline,
  endCall as apiEnd, joinCall as apiJoin, leaveCall as apiLeave, getActiveCall,
  startGroupCall as apiStartGroup, getCall as apiGetCall,
  setHandRaised as apiSetHand, muteParticipant, removeParticipant, setParticipantRole,
  type CallJoinGrant, type CallSessionDto, type CallContextType as CallCtxType, type CallType,
  type CallParticipantDto,
} from '../services/calls.ts';
import { onAuthChange } from '../services/auth.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';

/** Ring window mirror of the server's CALL_CONFIG.RING_TIMEOUT_MS. */
const RING_TIMEOUT_MS = 45_000;

// ── Media bridge port (implemented with @livekit/react-native) ──────────────

export interface LiveKitBridge {
  connect(opts: { url: string; token: string; videoEnabled: boolean; microphoneEnabled?: boolean }): Promise<void>;
  disconnect(): Promise<void>;
  setMicEnabled(on: boolean): Promise<void>;
  setCameraEnabled(on: boolean): Promise<void>;
  flipCamera(): Promise<void>;
  setSpeakerphone(on: boolean): Promise<void>;
  /** Fires on transport changes so the UI can show "Reconnecting…". */
  onConnectionState?(cb: (state: 'connected' | 'reconnecting' | 'disconnected') => void): () => void;
  /** Fires with the identities currently speaking (group active-speaker ring). */
  onActiveSpeakers?(cb: (userIds: string[]) => void): () => void;
}

// ── Public state shape ───────────────────────────────────────────────────────

export type CallPhase =
  | 'idle'
  | 'outgoing_ringing'
  | 'incoming_ringing'
  | 'connecting'
  | 'connected'
  | 'reconnecting';

export interface CallPeerInfo {
  id: string;
  name: string | null;
  handle: string | null;
  avatarUrl: string | null;
  verified?: boolean;
}

export interface IncomingCallInfo {
  callId: string;
  callType: CallType;
  contextType: CallCtxType;
  threadId: string | null;
  caller: CallPeerInfo;
}

export interface CallState {
  phase: CallPhase;
  session: CallSessionDto | null;
  incoming: IncomingCallInfo | null;
  /** The other party of the current 1:1 call (drives call-screen identity). */
  peer: CallPeerInfo | null;
  minimized: boolean;
  micMuted: boolean;
  cameraOn: boolean;
  speakerOn: boolean;
  /** Elapsed seconds while connected (drives "04:23" in the pill). */
  elapsedSec: number;
  error: string | null;
  /** Group rooms: participants currently in the room (joined only). */
  participants: CallParticipantDto[];
  /** Group rooms: live participant count (drives "Crew Call · N people"). */
  participantCount: number;
  /** Group rooms: user ids currently speaking (active-speaker indicator). */
  activeSpeakerIds: string[];
  /** Event rooms: my room role (host | cohost | speaker | listener). */
  myRole: string | null;
  /** Event rooms: whether my own hand is raised. */
  handRaised: boolean;
  roomPending: boolean;
  /** Removed participants whose media disconnects remain unconfirmed. */
  removalsToRetry: CallParticipantDto[];
}

export interface CallActions {
  startDirectCall(input: {
    threadId: string; calleeId: string;
    contextType: 'telegraph_dm' | 'rent_a_buddy';
    callType: 'voice' | 'video';
    peer?: CallPeerInfo;
  }): Promise<boolean>;
  /**
   * Start OR join the trip crew's voice room. The server resolves concurrent
   * starts: if a room is already live, this lands the caller in it.
   */
  startCrewCall(input: { tripId: string }): Promise<boolean>;
  /** Host/co-host: open the event's voice room (server enforces host-only). */
  startEventRoom(input: { eventId: string }): Promise<boolean>;
  /** Attendees: join a live event voice room by call id (listener by default). */
  joinEventRoom(input: { callId: string }): Promise<boolean>;
  /** Host action. Leave local media up until the room really ended. */
  endEventRoom(): Promise<void>;
  /** Event rooms: raise or lower my hand. */
  setHandRaised(raised: boolean): Promise<void>;
  moderateParticipant(target: CallParticipantDto, action: 'speaker' | 'listener' | 'mute' | 'remove'): Promise<void>;
  /** Realtime: my role changed (promotion/demotion) — refresh grant + media. */
  noteRoleChanged(callId: string, userId: string, role: string): void;
  /** Realtime: I was removed from the room — leave immediately. */
  noteRemovedFromRoom(callId: string): void;
  /** Realtime: room state changed (raise-hand / roster) — refresh immediately. */
  noteRoomUpdated(callId: string): void;
  /** Realtime layer delivers incoming-call events here (spec §11). */
  presentIncomingCall(info: IncomingCallInfo): void;
  /**
   * Clear ONLY the incoming banner (remote cancel/decline/miss/end). Never
   * touches an in-progress call's session or media — unlike hangUp().
   */
  dismissIncoming(): void;
  /** Realtime call.accepted for our outgoing call — ringing → connected. */
  noteAccepted(callId: string): void;
  /** Remote outcome (declined / missed / canceled / ended) — end locally. */
  endLocallyWithNotice(notice: string | null): void;
  dismissError(): void;
  accept(asVideo?: boolean): Promise<boolean>;
  decline(): Promise<void>;
  hangUp(): Promise<void>;
  toggleMute(): Promise<void>;
  toggleCamera(): Promise<void>;
  flipCamera(): Promise<void>;
  toggleSpeaker(): Promise<void>;
  setMinimized(v: boolean): void;
  /** Restore an in-progress call after app relaunch (GET /calls/active). */
  restoreActiveCall(): Promise<void>;
}

const INITIAL: CallState = {
  phase: 'idle', session: null, incoming: null, peer: null, minimized: false,
  micMuted: false, cameraOn: false, speakerOn: false, elapsedSec: 0, error: null,
  participants: [], participantCount: 0, activeSpeakerIds: [],
  myRole: null, handRaised: false, roomPending: false, removalsToRetry: [],
};

/** Poll cadence for the group participant list while in a crew room. */
const GROUP_ROSTER_POLL_MS = 15_000;
/** How often, and after how long, the question for an open call is asked again when it was not answered. */
const RESTORE_REPEATS = 3;
const RESTORE_WAIT_MS = 2_000;

const StateCtx = createContext<CallState>(INITIAL);
const ActionsCtx = createContext<CallActions | null>(null);

export function useCallState(): CallState { return useContext(StateCtx); }
export function useCallActions(): CallActions {
  const a = useContext(ActionsCtx);
  if (!a) throw new Error('useCallActions must be used inside <CallProvider>');
  return a;
}

// ── Provider ─────────────────────────────────────────────────────────────────

export function CallProvider({
  bridge, children,
  ringTimeoutMs = RING_TIMEOUT_MS,
}: {
  bridge?: LiveKitBridge | null;
  children: React.ReactNode;
  /** Override the 45s ring mirror for unit tests (pass a small value). */
  ringTimeoutMs?: number;
}) {
  const [state, setState] = useState<CallState>(INITIAL);
  const ringTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ringUntil = useRef(0);
  const tick = useRef<ReturnType<typeof setInterval> | null>(null);
  const unbindConn = useRef<(() => void) | null>(null);
  const unbindSpeakers = useRef<(() => void) | null>(null);
  const groupPoll = useRef<ReturnType<typeof setInterval> | null>(null);
  const sessionRef = useRef<CallSessionDto | null>(null);
  const joinRef = useRef<string | undefined>(undefined);
  // The request object also identifies one attempt, even on same-room reentry.
  const attempt = useRef<MessagingOwnerRequest | null>(null);
  const incoming = useRef<IncomingCallInfo | null>(null);
  /** The call that this phone has tried to answer. */
  const answering = useRef<IncomingCallInfo | null>(null);
  const mounted = useRef(true);
  const restoreRevision = useRef(0);
  const rosterRevision = useRef(0);
  const canSpeak = useRef(false);
  const roomControl = useRef<MessagingOwnerRequest | null>(null);
  const handRevision = useRef(0);
  const latest = useRef(state);
  const roleChanged = useRef<CallActions['noteRoleChanged'] | null>(null);
  React.useLayoutEffect(() => { latest.current = state; }, [state]);
  const begin = useCallback(() => {
    if (!mounted.current || attempt.current || incoming.current) return null;
    restoreRevision.current++;
    attempt.current = captureMessagingOwnerRequest();
    return attempt.current;
  }, []);
  /** While true, transport 'connected' events must not override ringing UI. */
  const holdRinging = useRef(false);

  const patch = useCallback((p: Partial<CallState>) => {
    setState((s) => ({ ...s, ...p }));
  }, []);

  const clearRing = useCallback(() => {
    if (ringTimer.current) { clearTimeout(ringTimer.current); ringTimer.current = null; }
  }, []);
  const clearTimers = useCallback(() => {
    clearRing();
    if (tick.current) { clearInterval(tick.current); tick.current = null; }
    if (groupPoll.current) { clearInterval(groupPoll.current); groupPoll.current = null; }
  }, [clearRing]);

  const teardown = useCallback((error: string | null = null) => {
    restoreRevision.current++;
    rosterRevision.current++;
    attempt.current = null;
    roomControl.current = null;
    incoming.current = null;
    clearTimers();
    holdRinging.current = false;
    canSpeak.current = false;
    unbindConn.current?.(); unbindConn.current = null;
    unbindSpeakers.current?.(); unbindSpeakers.current = null;
    const connected = sessionRef.current;
    sessionRef.current = null;
    joinRef.current = undefined;
    if (mounted.current) setState({ ...INITIAL, error });
    if (connected) void bridge?.disconnect().catch(() => {});
  }, [bridge, clearTimers]);

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = onAuthChange((uid, sid) => {
      const owner = attempt.current;
      if (owner && (owner.ownerId !== uid || owner.sessionId !== sid)) teardown();
    });
    return () => { mounted.current = false; unsubscribe(); teardown(); };
  }, [teardown]);

  /** A late poll must never restore an old roster or a removed participant. */
  const refreshGroupRoster = useCallback(async (callId: string) => {
    const owner = attempt.current;
    if (!owner || sessionRef.current?.id !== callId) return;
    const revision = ++rosterRevision.current;
    const handAtRead = handRevision.current;
    const res = await apiGetCall(callId);
    if (attempt.current !== owner || revision !== rosterRevision.current) return;
    if (!res.ok || res.data?.session?.id !== callId || !Array.isArray(res.data.participants)) {
      patch({ participants: [], participantCount: 0, activeSpeakerIds: [] });
      if (res.error && ['context_not_found', 'not_event_eligible', 'removed_from_room', 'not_permitted', 'not_crew_member',
        'not_a_participant', 'age_ineligible', 'trust_ineligible', 'room_terminated'].includes(res.error))
        teardown('This room is no longer available.');
      return;
    }
    if (res.data.session.status !== 'active' || res.data.session.endedAt) { teardown(); return; }
    const joined = res.data.participants.filter((p) => p.status === 'joined');
    const me = joined.find(p => p.userId === owner.ownerId);
    const heldRole = latest.current.myRole;
    patch({ participants: joined, participantCount: joined.length,
      ...(res.data.session.contextType === 'event' && handAtRead === handRevision.current && roomControl.current !== owner
        ? { handRaised: me?.role === 'listener' && !!me.handRaisedAt } : {}) });
    if (res.data.session.contextType === 'event' && me && heldRole && me.role !== heldRole) roleChanged.current?.(callId, owner.ownerId, me.role); // the realtime event was missed
  }, [patch, teardown]);

  /** Start the periodic roster poll for a group room. */
  const startGroupRosterPoll = useCallback((callId: string) => {
    if (groupPoll.current) clearInterval(groupPoll.current);
    void refreshGroupRoster(callId);
    groupPoll.current = setInterval(() => { void refreshGroupRoster(callId); }, GROUP_ROSTER_POLL_MS);
  }, [refreshGroupRoster]);

  const connectMedia = useCallback(async (
    owner: MessagingOwnerRequest,
    grant: CallJoinGrant,
    videoEnabled: boolean,
    opts?: { awaitAccept?: boolean; muted?: boolean },
  ): Promise<boolean> => {
    if (attempt.current !== owner) return false;
    const { session } = grant;
    const group = session.callType === 'group_voice';
    const event = session.contextType === 'event';
    const publish = event ? grant.canPublishAudio === true && ['host', 'cohost', 'speaker'].includes(grant.role ?? '')
      : grant.canPublishAudio !== false;
    const microphoneEnabled = publish && !opts?.muted;
    const fail = (message: string) => {
      if (attempt.current !== owner) return false;
      teardown(message);
      // Group leave ends the room only if nobody else is still there.
      void (group ? apiLeave(session.id, grant.joinId) : apiEnd(session.id)).catch(() => {});
      return false;
    };
    if (!bridge) return fail('Calling is not available in this build yet.');
    patch({ phase: 'connecting', session, micMuted: !microphoneEnabled, handRaised: false,
      myRole: event ? grant.role ?? 'listener' : null });
    sessionRef.current = session;
    joinRef.current = group ? grant.joinId : undefined;
    holdRinging.current = !!opts?.awaitAccept;
    try {
      await bridge.connect({ url: grant.livekitUrl, token: grant.token, videoEnabled, microphoneEnabled });
    } catch {
      return fail('Could not connect the call. Please try again.');
    }
    if (attempt.current !== owner) return false;
    canSpeak.current = publish;
    unbindConn.current = bridge.onConnectionState?.((cs) => {
      if (attempt.current !== owner) return;
      if (cs === 'reconnecting') patch({ phase: 'reconnecting' });
      else if (cs === 'connected') {
        if (!holdRinging.current) patch({ phase: 'connected' });
      } else if (cs === 'disconnected') void teardown(null);
    }) ?? null;
    unbindSpeakers.current?.();
    unbindSpeakers.current = bridge.onActiveSpeakers?.((ids) => {
      if (attempt.current === owner) patch({ activeSpeakerIds: ids });
    }) ?? null;
    // Elapsed timer runs for the whole call; it only counts while connected.
    if (tick.current) clearInterval(tick.current);
    tick.current = setInterval(() => {
      setState((s) => (s.phase === 'connected' ? { ...s, elapsedSec: s.elapsedSec + 1 } : s));
    }, 1_000);
    patch({ phase: holdRinging.current ? 'outgoing_ringing' : 'connected', cameraOn: videoEnabled, error: null });
    if (group) {
      await bridge.setSpeakerphone(true).catch(() => {});
      if (attempt.current !== owner) return false;
      patch({ speakerOn: true });
      startGroupRosterPoll(session.id);
    }
    return true;
  }, [bridge, patch, startGroupRosterPoll, teardown]);

  const ringOn = useCallback((owner: MessagingOwnerRequest, info: IncomingCallInfo, ms: number) => {
    ringTimer.current = setTimeout(() => {
      if (attempt.current === owner && incoming.current === info) teardown();
    }, ms);
  }, [teardown]);

  const presentIncoming = useCallback((info: IncomingCallInfo) => {
    const owner = begin();
    if (!owner) return;
    incoming.current = info;
    patch({ phase: 'incoming_ringing', incoming: info, error: null });
    ringUntil.current = Date.now() + ringTimeoutMs;
    ringOn(owner, info, ringTimeoutMs);
  }, [begin, patch, ringOn, ringTimeoutMs]);

  function validGrant(grant: CallJoinGrant | null | undefined) {
    return !!grant?.session?.id &&
      (grant.joinId === undefined || (typeof grant.joinId === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(grant.joinId))) &&
      !!grant.token && !!grant.livekitUrl && !grant.session.endedAt
      && ['active', 'ringing'].includes(grant.session.status);
  }

  const enterRoom = useCallback(async (contextType: 'trip_crew' | 'event', contextId: string | null, callId?: string) => {
    const owner = begin();
    if (!owner) return false;
    const res = contextId === null ? await apiJoin(callId!) : await apiStartGroup({ contextType, contextId });
    if (attempt.current !== owner) return false;
    const grant = res.data;
    if (!res.ok || !grant || !validGrant(grant) || grant.session.contextType !== contextType ||
      grant.session.callType !== 'group_voice' || (contextId === null ? grant.session.id !== callId : grant.session.contextId !== contextId)) {
      teardown(friendlyStartError(res.error));
      return false;
    }
    return connectMedia(owner, grant, false);
  }, [begin, connectMedia, teardown]);

  // Native alert callbacks can outlive the room, even when rejoining with
  // the same call ID. Capture the attempt that actually showed the control.
  const roomAttempt = state.session ? attempt.current : null;
  const runControl = useCallback(async (
    staff: boolean, perform: (callId: string, owner: MessagingOwnerRequest) => Promise<void>,
  ) => {
    const owner = roomAttempt;
    const current = latest.current;
    const s = current.session;
    if (!owner || attempt.current !== owner || !owner.isCurrent() || roomControl.current || !s ||
        s !== sessionRef.current || s.contextType !== 'event' || current.phase !== 'connected' ||
        (staff ? !['host','cohost'].includes(current.myRole ?? '') : current.myRole !== 'listener')) return;
    roomControl.current = owner;
    patch({ roomPending: true, error: null });
    try { await perform(s.id, owner); }
    catch {
      if (attempt.current === owner && owner.isCurrent()) patch({ error: 'Could not confirm the room change. Check again.' });
    } finally {
      if (roomControl.current === owner) {
        roomControl.current = null;
        patch({ roomPending: false });
      }
    }
  }, [roomAttempt, patch]);

  const actions = useMemo<CallActions>(() => ({
    async startDirectCall(input) {
      const owner = begin();
      if (!owner) return false;
      const { peer, ...request } = input;
      const res = await apiStart(request);
      if (attempt.current !== owner) return false;
      if (!res.ok || !res.data || !validGrant(res.data) || res.data.session.threadId !== input.threadId ||
        res.data.session.contextType !== input.contextType || res.data.session.callType !== input.callType) {
        teardown(friendlyStartError(res.error));
        return false;
      }
      patch({
        phase: 'outgoing_ringing', session: res.data.session, error: null,
        peer: peer ?? { id: input.calleeId, name: null, handle: null, avatarUrl: null },
      });
      sessionRef.current = res.data.session;
      const grant = res.data;
      // Ring timeout mirror — server sweep is authoritative; this keeps UI honest.
      clearRing();
      const ringing = grant.session.status === 'ringing';
      if (ringing) ringTimer.current = setTimeout(() => {
        if (attempt.current !== owner || !holdRinging.current) return;
        void apiEnd(grant.session.id).catch(() => {});
        void teardown('No answer');
      }, ringTimeoutMs);
      // Caller connects immediately and waits in-room for the callee.
      return connectMedia(owner, grant, input.callType === 'video', { awaitAccept: ringing });
    },

    startCrewCall({ tripId }) { return enterRoom('trip_crew', tripId); },
    startEventRoom({ eventId }) { return enterRoom('event', eventId); },
    joinEventRoom({ callId }) { return enterRoom('event', null, callId); },

    endEventRoom() {
      return runControl(true, async (callId, owner) => {
        const reply = await apiEnd(callId);
        if (attempt.current !== owner || !owner.isCurrent()) return;
        if (reply.ok && reply.data?.status === 'ended') teardown();
        else patch({ error: 'Could not confirm the room ended. Please try again.' });
      });
    },

    setHandRaised(raised) {
      return runControl(false, async (callId, owner) => {
        if (latest.current.handRaised === raised) return;
        const res = await apiSetHand(callId, raised);
        if (attempt.current !== owner || !owner.isCurrent()) return;
        handRevision.current++;
        if (res.ok && res.data?.ok === true && res.data.handRaised === raised) patch({ handRaised: raised });
        else {
          patch({ error: 'Could not confirm the hand change. Check again.' });
          void refreshGroupRoster(callId);
        }
      });
    },

    moderateParticipant(target, action) {
      return runControl(true, async (callId, owner) => {
        const uid = target.userId;
        const pending = latest.current.removalsToRetry;
        const unconfirmed = action === 'remove' ? pending.find(p => p.userId === uid) : undefined;
        const row = latest.current.participants.find(p => p.userId === uid) ?? unconfirmed;
        if (!row || uid === owner.ownerId || row.status !== 'joined' || row.joinedAt !== target.joinedAt ||
            row.role !== target.role || !['listener','speaker','participant'].includes(row.role)) {
          patch({ error: 'The room has changed. Check the current participant list.' });
          return;
        }
        const reply = action === 'mute' ? await muteParticipant(callId, uid)
          : action === 'remove' ? await removeParticipant(callId, uid)
          : await setParticipantRole(callId, uid, action);
        if (attempt.current !== owner || !owner.isCurrent()) return;
        if (action === 'remove' && reply.error === 'media_unconfirmed' && !unconfirmed) {
          patch({ removalsToRetry: [...pending, row] });
        } else if (unconfirmed && (reply.data?.ok === true || reply.error === 'context_not_found')) {
          patch({ removalsToRetry: pending.filter(p => p.userId !== uid) });
        }
        if (!reply.ok || reply.data?.ok !== true ||
            ((action === 'speaker' || action === 'listener') && (!('role' in reply.data) || reply.data.role !== action))) {
          const message = reply.error !== 'media_unconfirmed' ? 'Could not confirm the change. Check the participant list.'
            : action === 'remove' ? 'Room access removed. Live disconnection is unconfirmed.'
            : action === 'listener' ? 'Moved to listeners. Live mute is unconfirmed.'
            : 'Live mute is unconfirmed. Check the room and try again.';
          patch({ error: message });
        }
        void refreshGroupRoster(callId);
      });
    },

    noteRoleChanged(callId, userId) {
      const s = sessionRef.current;
      if (s?.id !== callId || s.contextType !== 'event') return;
      if (attempt.current?.ownerId !== userId) { void refreshGroupRoster(callId); return; }
      // Revoke the old media immediately. Only the latest server grant can
      // reconnect. A promotion must never automatically unmute the listener.
      const owner = captureMessagingOwnerRequest();
      if (!owner) { teardown(); return; }
      attempt.current = owner;
      canSpeak.current = false;
      clearTimers();
      unbindConn.current?.();
      unbindSpeakers.current?.();
      roomControl.current = null;
      patch({ phase: 'connecting', micMuted: true, myRole: null, activeSpeakerIds: [], handRaised: false, roomPending: false });
      void bridge?.disconnect().catch(() => {});
      void (async () => {
        const fresh = await apiJoin(callId);
        if (attempt.current !== owner) return;
        const grant = fresh.data;
        if (!fresh.ok || !grant || !validGrant(grant) || grant.session.id !== callId ||
          grant.session.contextType !== 'event' || grant.session.contextId !== s.contextId || grant.session.callType !== 'group_voice') {
          teardown('This room is no longer available.');
          return;
        }
        await connectMedia(owner, grant, false, { muted: true });
      })();
    },

    noteRemovedFromRoom(callId) {
      if (sessionRef.current?.id !== callId) return;
      void teardown('You were removed from this room.');
    },

    noteRoomUpdated(callId) {
      // Raise-hand / roster signal for OUR current room — refresh the roster
      // now instead of waiting for the periodic group poll.
      if (sessionRef.current?.id !== callId) return;
      void refreshGroupRoster(callId);
    },

    presentIncomingCall(info) { presentIncoming(info); },

    dismissIncoming() {
      if (incoming.current) teardown();
    },

    noteAccepted(callId) {
      // Answered on another phone of this person: this one stops ringing. Its own answer comes here too, and must not end the call.
      if (incoming.current?.callId === callId && answering.current !== incoming.current) { teardown(); return; }
      if (sessionRef.current?.id !== callId || !holdRinging.current) return;
      holdRinging.current = false;
      clearRing();
      // Use patch (unconditional spread) rather than a conditional setState
      // updater. The sessionRef guard above already ensures we are in
      // outgoing_ringing when this fires; patch avoids a React 19 concurrent-
      // mode quirk where a conditional updater whose strict-mode double-invoke
      // returns the same reference as the first call can defer the commit.
      patch({ phase: 'connected' });
    },

    endLocallyWithNotice(notice) { void teardown(notice); },

    dismissError() { patch({ error: null }); },

    async accept(asVideo = false) {
      const inc = state.incoming;
      const owner = attempt.current;
      if (!inc || incoming.current !== inc || !owner || sessionRef.current || !ringTimer.current) return false;
      answering.current = inc;
      clearRing();
      patch({ error: null });
      const res = await apiAccept(inc.callId, { asVideo });
      if (attempt.current !== owner || incoming.current !== inc) return false;
      const rest = ringUntil.current - Date.now();
      if (!res.ok && res.error === 'degraded_unavailable' && rest > 0) { // only not checked: the call still rings, for the time that is left
        answering.current = null; // the server has accepted nothing, so an acceptance from now on is one on another phone
        ringOn(owner, inc, rest);
        patch({ error: 'We could not connect you right now. Tap to try again.' });
        return false;
      }
      if (!res.ok || !res.data || !validGrant(res.data) || res.data.session.id !== inc.callId ||
        res.data.session.contextType !== inc.contextType || res.data.session.threadId !== inc.threadId ||
        res.data.session.callType !== inc.callType || inc.callType === 'group_voice') {
        teardown(friendlyStartError(res.error));
        return false;
      }
      incoming.current = null;
      patch({ incoming: null, peer: inc.caller });
      return connectMedia(owner, res.data, asVideo && inc.callType === 'video');
    },

    async decline() {
      const inc = state.incoming;
      if (!inc || incoming.current !== inc) return;
      teardown();
      await apiDecline(inc.callId).catch(() => {});
    },

    async hangUp() {
      const s = sessionRef.current;
      // An alert may stay open while the user moves to a different call.
      if (s !== state.session || incoming.current !== state.incoming ||
          (s?.callType === 'group_voice' && attempt.current !== roomAttempt)) return;
      const joinId = joinRef.current;
      teardown();
      if (s) await (s.callType === 'group_voice' ? apiLeave(s.id, joinId) : apiEnd(s.id)).catch(() => {});
    },

    async toggleMute() {
      const owner = attempt.current;
      if (!owner || !canSpeak.current || !bridge) return;
      const next = !state.micMuted;
      try { await bridge.setMicEnabled(!next); } catch { return; }
      if (attempt.current === owner) patch({ micMuted: next });
    },

    async toggleCamera() {
      const owner = attempt.current;
      if (!owner || sessionRef.current?.callType !== 'video' || !bridge) return;
      const next = !state.cameraOn;
      try { await bridge.setCameraEnabled(next); } catch { return; }
      if (attempt.current === owner) patch({ cameraOn: next });
    },

    async flipCamera() { if (sessionRef.current?.callType === 'video') await bridge?.flipCamera().catch(() => {}); },

    async toggleSpeaker() {
      const owner = attempt.current;
      if (!owner || !sessionRef.current || !bridge) return;
      const next = !state.speakerOn;
      try { await bridge.setSpeakerphone(next); } catch { return; }
      if (attempt.current === owner) patch({ speakerOn: next });
    },

    setMinimized(v) { if (sessionRef.current) patch({ minimized: v }); },

    async restoreActiveCall() {
      if (attempt.current || !mounted.current) return;
      const viewer = captureMessagingOwnerRequest();
      if (!viewer) return;
      const revision = ++restoreRevision.current;
      let res = await getActiveCall();
      for (let n = 0; !res.ok && n < RESTORE_REPEATS; n++) { // no answer is not "no call"
        await new Promise((done) => setTimeout(done, RESTORE_WAIT_MS));
        if (revision !== restoreRevision.current || !viewer.isCurrent()) return;
        res = await getActiveCall();
      }
      if (revision !== restoreRevision.current || !viewer.isCurrent()) return;
      const session = res.ok ? res.data?.session ?? null : null;
      if (!session) return;

      if (session.status === 'ringing') {
        // Reconnect landed mid-ring (SSE was down when the call started).
        // If we're the callee, surface the incoming banner — not silence.
        // The caller's own ringing session is handled by its live UI.
        if (session.startedBy === viewer.ownerId) return;
        // GET /calls/active includes the caller's privacy-safe identity when
        // the viewer is the callee — the restored banner matches call.incoming.
        const caller = res.ok ? res.data?.caller ?? null : null;
        presentIncoming({
          callId: session.id,
          callType: session.callType,
          contextType: session.contextType,
          threadId: session.threadId,
          caller: {
            id: session.startedBy,
            name: caller?.name ?? null,
            handle: caller?.handle ?? null,
            avatarUrl: caller?.avatarUrl ?? null,
          },
        });
        return;
      }

      if (session.status !== 'active' || session.endedAt) return;
      const owner = begin();
      if (!owner) return;
      const joined = await apiJoin(session.id);
      if (attempt.current !== owner) return;
      const grant = joined.data;
      if (!joined.ok || !grant || !validGrant(grant) || grant.session.id !== session.id ||
        grant.session.contextType !== session.contextType || grant.session.contextId !== session.contextId ||
        grant.session.callType !== session.callType || grant.session.threadId !== session.threadId) {
        teardown();
        return;
      }
      const ok = await connectMedia(owner, grant, false, { muted: true });
      if (ok && attempt.current === owner) patch({ minimized: true });
    },
  }), [runControl, roomAttempt, begin, bridge, clearRing, clearTimers, connectMedia, enterRoom, patch, presentIncoming, refreshGroupRoster, ringOn, ringTimeoutMs, state.session, state.myRole, state.cameraOn, state.incoming, state.micMuted, state.speakerOn, teardown]);
  React.useLayoutEffect(() => { roleChanged.current = actions.noteRoleChanged; }, [actions]);

  return (
    <StateCtx.Provider value={state}>
      <ActionsCtx.Provider value={actions}>{children}</ActionsCtx.Provider>
    </StateCtx.Provider>
  );
}

/** Map stable server deny reasons to honest, human copy (spec §13). */
function friendlyStartError(reason: string | undefined): string {
  switch (reason) {
    case 'callee_calls_disabled':
    case 'callee_video_disabled':
    case 'not_permitted':
    case 'messaging_not_permitted':
    case 'blocked':
      return "This person can't receive calls right now.";
    case 'rab_context_ineligible':
      return 'Calls are available while you have an active booking together.';
    case 'rab_calls_disabled':
      return "They aren't taking calls about bookings right now. You can still message here.";
    case 'video_calls_disabled':
      return 'They only take voice calls. Try a voice call instead.';
    case 'callee_busy':
      return 'They are on another call. Try again later.';
    case 'rate_limited':
    case 'redial_cooldown':
      return 'Please wait a moment before calling again.';
    case 'Backend not configured':
    case 'Not authenticated':
      return 'Calling is unavailable right now.';
    case 'not_event_host':
      return 'Only the event host can start the voice room.';
    case 'not_event_eligible':
      return 'This voice room is for event attendees.';
    case 'age_ineligible':
      return "This event's voice room isn't available for your age group.";
    case 'trust_ineligible':
      return 'Voice rooms need a higher Trust Score.';
    case 'removed_from_room':
      return "You can't rejoin this room.";
    case 'room_terminated':
      return 'This voice room has ended.';
    default:
      return 'Could not start the call. Please try again.';
  }
}
