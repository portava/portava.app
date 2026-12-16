/**
 * Requests service — unified inbox for social requests (friend, circle, trip invites).
 * All reads and writes go through the API server (service-role + JWT verification).
 *
 * Action functions (accept/decline/cancel) replace the fragmented per-domain calls
 * so that notifications.tsx has a single, consistent entry point for all request types.
 */
import { postTripInvitation } from './tripInvitationResponse.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts';

export type RequestType = 'friend_request' | 'circle_invite' | 'trip_invite';
export type RequestDirection = 'incoming' | 'outgoing';

export interface Actor {
  id: string;
  handle: string | null;
  name: string | null;
  avatarUrl: string | null;
}

export interface InboxItem {
  id: string;
  type: RequestType;
  direction: RequestDirection;
  status: string;
  actor: Actor | null;
  targetName: string | null;
  createdAt: string;
  invitationRevision?: string;
}

export type RequestErrorKind =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'invalid_payload'
  | 'db_error'
  | 'network_unreachable'
  | 'config_error';

export interface RequestResult<T = null> {
  ok: boolean;
  data: T | null;
  errorKind?: RequestErrorKind;
  message?: string;
  /** Server-supplied detail code, e.g. 'dob_missing' | 'age_not_eligible' */
  reason?: string;
}

// ── Internal helpers ──────────────────────────────────────────────────────────

function mapApiError<T>(status: number, body: any): RequestResult<T> {
  const code = (body?.error as RequestErrorKind) ?? 'db_error';
  const known: RequestErrorKind[] = ['unauthenticated', 'forbidden', 'not_found', 'invalid_payload', 'db_error'];
  const result: RequestResult<T> = {
    ok: false,
    data: null,
    errorKind: known.includes(code) ? code : 'db_error',
    message: body?.message ?? `API ${status}`,
  };
  if (body?.reason != null) result.reason = body.reason as string;
  return result;
}

function isNetworkError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  return e.message.includes('Network request failed') || e.message.includes('fetch');
}

async function request<T>(path: string, method: 'GET' | 'POST', body?: Record<string, unknown>): Promise<RequestResult<T>> {
  try {
    const res = await fetchOwnedApi(path, { method, body });
    if (!res.ok) return mapApiError<T>(res.status, await res.json().catch(() => ({})));
    return { ok: true, data: await res.json() };
  } catch (e) {
    return { ok: false, data: null, errorKind: isNetworkError(e) ? 'network_unreachable' : 'db_error',
      message: 'Unable to confirm this request. Refresh and try again.' };
  }
}

function apiPost<T>(path: string, body?: Record<string, unknown>) {
  return request<T>(path, 'POST', body);
}

// ── Read ──────────────────────────────────────────────────────────────────────

export async function getMyRequests(): Promise<RequestResult<{ items: InboxItem[] }>> {
  return request('/api/me/requests', 'GET');
}

export async function getRequestCount(): Promise<RequestResult<{ count: number }>> {
  return request('/api/me/requests/count', 'GET');
}

interface InvitationOptions { invitationRevision?: string; isCurrent?: () => boolean; inviteeId?: string }
async function respondToTrip(id:string, action:'accept'|'decline'|'cancel', options?:InvitationOptions): Promise<RequestResult> {
  try {
    const res = await postTripInvitation('requests', id, action, options?.invitationRevision,
      options?.isCurrent, options?.inviteeId);
    return res.ok ? {ok:true,data:res.data} : mapApiError(res.status, res.data);
  } catch (e) {
    return {ok:false,data:null,errorKind:isNetworkError(e)?'network_unreachable':'db_error',
      message:'Could not confirm this invitation. Refresh or retry.'};
  }
}

// ── Unified actions ───────────────────────────────────────────────────────────

/**
 * Accept an incoming request.
 * - friend_request: id = request UUID
 * - circle_invite:  id = invite UUID
 * - trip_invite:    id = trip UUID (invitee's perspective)
 */
export async function acceptRequest(type: RequestType, id: string, options?: InvitationOptions): Promise<RequestResult> {
  if (type === 'trip_invite') return respondToTrip(id, 'accept', options);
  return apiPost(`/api/me/requests/${type}/${id}/accept`);
}

/**
 * Decline an incoming request.
 * - friend_request: id = request UUID
 * - circle_invite:  id = invite UUID
 * - trip_invite:    id = trip UUID (invitee's perspective)
 */
export async function declineRequest(type: RequestType, id: string, options?: InvitationOptions): Promise<RequestResult> {
  if (type === 'trip_invite') return respondToTrip(id, 'decline', options);
  return apiPost(`/api/me/requests/${type}/${id}/decline`);
}

/**
 * Cancel an outgoing request.
 * - friend_request: id = request UUID (requester cancels)
 * - circle_invite:  id = invite UUID (owner cancels their outgoing invite)
 * - trip_invite: use the outgoing inbox id (trip|guest), or a trip id with inviteeId.
 */
export async function cancelRequest(
  type: RequestType,
  id: string,
  opts?: InvitationOptions,
): Promise<RequestResult> {
  if (type === 'trip_invite') {
    const [tripId, guest, extra] = id.split('|');
    const inviteeId = guest ?? opts?.inviteeId;
    if (!tripId || !inviteeId || extra !== undefined || (opts?.inviteeId && inviteeId !== opts.inviteeId)) {
      return {ok:false,data:null,errorKind:'invalid_payload',message:'Refresh the invitation before cancelling.'};
    }
    return respondToTrip(tripId, 'cancel', {...opts,inviteeId});
  }
  return apiPost(`/api/me/requests/${type}/${id}/cancel`);
}
