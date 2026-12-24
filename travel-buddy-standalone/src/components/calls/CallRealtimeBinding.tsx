/**
 * CallRealtimeBinding — routes Telegraph realtime call events into the ONE
 * client call manager (CallContext). Mounted once inside CallProvider in the
 * root layout; renders nothing.
 *
 * - call.incoming  → presentIncomingCall (full-screen UI via CallSurface)
 * - call.accepted  → outgoing ringing → connected (caller side)
 * - call.canceled / call.declined / call.missed / call.ended → clear a
 *   matching incoming banner or end the matching in-progress call with an
 *   honest outcome notice ("Call declined", "No answer", …).
 */
import { useEffect, useRef } from 'react';
import {
  telegraphRealtime, type TelegraphEvent, type RealtimeStatus,
} from '../../services/telegraphRealtimeService.ts';
import { useCallActions, useCallState, type IncomingCallInfo } from '../../context/CallContext.tsx';
import type { CallSessionDto } from '../../services/calls.ts'; import { tr } from '../../i18n/index.ts';

/** Outcome copy for a remote termination of OUR outgoing/active call. */
function outcomeNotice(evtType: string, phase: string): string | null {
  if (evtType === 'call.declined') return tr('calls.callDeclined');
  if (evtType === 'call.missed') return phase === 'outgoing_ringing' ? tr('calls.noAnswer') : null;
  return null; // canceled / ended — the other side simply hung up
}

export function CallRealtimeBinding() {
  const actions = useCallActions();
  const state = useCallState();

  // Refs so the single subscription always sees current state without resubscribing.
  const stateRef = useRef(state);
  stateRef.current = state;
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  useEffect(() => {
    const unsub = telegraphRealtime.subscribe((evt: TelegraphEvent) => {
      if (!evt.type.startsWith('call.')) return;
      const payload = (evt.payload ?? {}) as {
        callId?: string;
        session?: CallSessionDto;
        caller?: { id: string; name: string | null; handle?: string | null; avatarUrl: string | null };
      };
      const callId = payload.callId ?? payload.session?.id;
      if (!callId) return;
      const s = stateRef.current;
      const a = actionsRef.current;

      switch (evt.type) {
        case 'call.incoming': {
          const session = payload.session;
          if (!session) return;
          const info: IncomingCallInfo = {
            callId,
            callType: session.callType,
            contextType: session.contextType,
            threadId: session.threadId,
            caller: {
              id: payload.caller?.id ?? session.startedBy,
              name: payload.caller?.name ?? null,
              handle: payload.caller?.handle ?? null,
              avatarUrl: payload.caller?.avatarUrl ?? null,
            },
          };
          a.presentIncomingCall(info);
          return;
        }
        case 'call.accepted': {
          a.noteAccepted(callId);
          return;
        }
        case 'call.role_changed': {
          const p = payload as { userId?: string; role?: string };
          if (p.userId && p.role) a.noteRoleChanged(callId, p.userId, p.role);
          return;
        }
        case 'call.room_updated': {
          // Raise-hand / roster change in the room — refresh immediately so
          // hosts see raised hands without waiting for the periodic poll.
          a.noteRoomUpdated(callId);
          return;
        }
        case 'call.removed_from_room': {
          a.noteRemovedFromRoom(callId);
          return;
        }
        case 'call.canceled':
        case 'call.declined':
        case 'call.missed':
        case 'call.ended': {
          // Remote party ended/declined/canceled — dismiss a matching incoming
          // banner, or end a matching in-progress call with an outcome notice.
          if (s.incoming?.callId === callId) {
            // Incoming banner for a call that no longer rings: clear only the
            // banner state — never hangUp()/teardown, which would end an
            // unrelated in-progress call if one exists.
            a.dismissIncoming();
            return;
          }
          if (s.session?.id === callId) {
            a.endLocallyWithNotice(outcomeNotice(evt.type, s.phase));
          }
          return;
        }
        default:
          return;
      }
    });
    return unsub;
  }, []);

  // Reconnect catch-up: if the SSE stream was down while a call started
  // (backgrounded app, flaky network), the call.incoming event was lost.
  // When the stream reopens, ask the server for any still-open call so a
  // mid-ring session surfaces the incoming banner instead of silence.
  const lastStatus = useRef<RealtimeStatus | null>(null);
  useEffect(() => {
    const unsub = telegraphRealtime.onStatus((status) => {
      const prev = lastStatus.current;
      lastStatus.current = status;
      if (status === 'open' && prev !== null && prev !== 'open') {
        void actionsRef.current.restoreActiveCall();
      }
    });
    return unsub;
  }, []);

  return null;
}
