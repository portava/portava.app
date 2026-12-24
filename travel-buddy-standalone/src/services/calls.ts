/**
 * Calls service — typed client for the canonical Portava call APIs (§10).
 * Mirrors the availability.ts service pattern. All authorization happens
 * server-side; these wrappers just carry the session token.
 */
import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts'; import { tr } from '../i18n/index.ts';

export type CallType = 'voice' | 'video' | 'group_voice';
export type CallContextType = 'telegraph_dm' | 'rent_a_buddy' | 'trip_crew' | 'event';
export type CallStatus = 'ringing' | 'active' | 'ended' | 'missed' | 'declined' | 'canceled' | 'failed';

export interface CallSessionDto {
  id: string;
  callType: CallType;
  contextType: CallContextType;
  contextId: string;
  threadId: string | null;
  startedBy: string;
  status: CallStatus;
  startedAt: string;
  connectedAt: string | null;
  endedAt: string | null;
}

export interface CallJoinGrant {
  session: CallSessionDto;
  /** Group connection only. Never use a prior connection to leave a new one. */
  joinId?: string;
  /** LiveKit connection details — short-TTL, single-purpose. */
  livekitUrl: string;
  token: string;
  /** Event rooms: the caller's room role (host | cohost | speaker | listener). */
  role?: string;
  /** Event rooms: listener grants are subscribe-only (server-enforced). */
  canPublishAudio?: boolean;
}

export interface CallResult<T = null> {
  ok: boolean;
  data: T | null;
  /** Stable deny reason (callee_calls_disabled, blocked, …) or message. */
  error?: string;
}

async function api<T>(path: string, method: 'GET' | 'POST', body?: object): Promise<CallResult<T>> {
  try {
    const response = await fetchOwnedApi(path, { method, body });
    const data = await response.json();
    if (!response.ok) {
      const reason = data?.error === 'call_denied' && typeof data.reason === 'string' && /^[a-z_]{1,64}$/.test(data.reason)
        ? data.reason : 'unavailable';
      const partial = response.status === 503 && data?.error === 'media_unconfirmed' &&
        (path.endsWith('/mute') || (path.endsWith('/remove') && data.removed === true) ||
         (path.endsWith('/role') && data.role === 'listener' && (body as { role?: string })?.role === 'listener'));
      return { ok: false, data: null, error: partial ? 'media_unconfirmed' : reason };
    }
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, data: null, error: 'unavailable' };
  }
}

/** Start a direct call in a thread. Server enforces the full permission matrix. */
export async function startCall(input: {
  threadId: string;
  calleeId: string;
  contextType: Extract<CallContextType, 'telegraph_dm' | 'rent_a_buddy'>;
  callType: Extract<CallType, 'voice' | 'video'>;
}): Promise<CallResult<CallJoinGrant>> {
  return api('/api/calls', 'POST', input);
}

/** Start (or get) the group room for a trip crew / event. */
export async function startGroupCall(input: {
  contextType: Extract<CallContextType, 'trip_crew' | 'event'>;
  contextId: string;
}): Promise<CallResult<CallJoinGrant>> {
  return api('/api/calls', 'POST', { ...input, callType: 'group_voice', joinVersion: 1 });
}

export async function acceptCall(callId: string, opts?: { asVideo?: boolean }): Promise<CallResult<CallJoinGrant>> {
  return api(`/api/calls/${encodeURIComponent(callId)}/accept`, 'POST', opts ?? {});
}

export async function declineCall(callId: string): Promise<CallResult<{ status: CallStatus }>> {
  return api(`/api/calls/${encodeURIComponent(callId)}/decline`, 'POST');
}

export async function endCall(callId: string): Promise<CallResult<{ status: CallStatus }>> {
  return api(`/api/calls/${encodeURIComponent(callId)}/end`, 'POST');
}

export async function joinCall(callId: string): Promise<CallResult<CallJoinGrant>> {
  return api(`/api/calls/${encodeURIComponent(callId)}/join`, 'POST', { joinVersion: 1 });
}

export async function leaveCall(callId: string, joinId?: string): Promise<CallResult<{ status: CallStatus }>> {
  return api(`/api/calls/${encodeURIComponent(callId)}/leave`, 'POST', joinId === undefined ? undefined : { joinId });
}

/** Participant row + privacy-safe identity for the in-room list. */
export interface CallParticipantDto {
  userId: string;
  role: string;
  status: string;
  joinedAt: string | null;
  leftAt: string | null;
  /** Event rooms: set while the participant's hand is raised. */
  handRaisedAt?: string | null;
  name: string | null;
  handle: string | null;
  avatarUrl: string | null;
}

/** One call with its participant list (drives the group in-room UI). */
export async function getCall(callId: string): Promise<CallResult<{ session: CallSessionDto; participants: CallParticipantDto[] }>> {
  return api(`/api/calls/${encodeURIComponent(callId)}`, 'GET');
}

/** The live crew room for a trip, if any (members only). */
export function getCrewCall(tripId: string, context: OwnedApiContext) {
  return readGroupPresence('trip_crew', tripId, context);
}

/** The live voice room for an event, if any (event-eligible users only). */
export function getEventRoom(eventId: string, context: OwnedApiContext) {
  return readGroupPresence('event', eventId, context);
}

async function readGroupPresence(kind: 'event' | 'trip_crew', id: string, context: OwnedApiContext): Promise<CallResult<{
  session: CallSessionDto | null; participantCount: number; canStart: boolean;
}>> {
  const unavailable = { ok: false, data: null, error: tr('calls.roomStatusUnavailable') };
  if (!context.owner?.isCurrent()) return unavailable;
  try {
    const res = await fetchOwnedApi(`/api/calls/group/${kind}/${encodeURIComponent(id)}`, context);
    if (!res.ok) return unavailable;
    const data = await res.json();
    const room = data?.session;
    if (!Number.isSafeInteger(data?.participantCount) || data.participantCount < 0 || (kind === 'event' && typeof data.canStart !== 'boolean'))
      return unavailable;
    if (room === null ? data.participantCount !== 0 :
      !room || typeof room.id !== 'string' || !room.id || room.contextType !== kind ||
      room.contextId !== id || room.callType !== 'group_voice' || room.endedAt != null ||
      !['ringing', 'active'].includes(room.status)) return unavailable;
    // A successful crew read establishes membership. Event starts additionally require staff permission.
    return { ok: true, data: { session: room, participantCount: data.participantCount, canStart: kind === 'trip_crew' || data.canStart } };
  } catch {
    return unavailable;
  }
}

/** Raise or lower a hand in an event voice room. */
export async function setHandRaised(callId: string, raised: boolean): Promise<CallResult<{ ok: boolean; handRaised: boolean }>> {
  return api(`/api/calls/${encodeURIComponent(callId)}/hand`, 'POST', { raised });
}

/** Moderation (event room hosts/co-hosts only — server authorizes). */
export async function setParticipantRole(
  callId: string, userId: string, role: 'speaker' | 'listener',
): Promise<CallResult<{ ok: boolean; role: string }>> {
  return api(`/api/calls/${encodeURIComponent(callId)}/participants/${encodeURIComponent(userId)}/role`, 'POST', { role });
}

export async function muteParticipant(callId: string, userId: string): Promise<CallResult<{ ok: boolean }>> {
  return api(`/api/calls/${encodeURIComponent(callId)}/participants/${encodeURIComponent(userId)}/mute`, 'POST');
}

export async function removeParticipant(callId: string, userId: string): Promise<CallResult<{ ok: boolean }>> {
  return api(`/api/calls/${encodeURIComponent(callId)}/participants/${encodeURIComponent(userId)}/remove`, 'POST');
}

/** Privacy-safe caller identity attached to a restored ringing session. */
export interface CallCallerIdentity {
  id: string;
  name: string | null;
  avatarUrl: string | null;
  handle: string | null;
}

/** The viewer's currently open call, if any (rejoin/minimized-pill restore). */
export async function getActiveCall(): Promise<CallResult<{ session: CallSessionDto | null; caller?: CallCallerIdentity | null }>> {
  return api('/api/calls/active', 'GET');
}
