/**
 * Friends service — typed client over the API server for friend requests,
 * friendships, circle invites, and profile-by-handle lookup.
 *
 * All writes go through the API server (service-role + user JWT verification).
 * The client never writes directly to friend_requests or user_friendships.
 */
import { postTripInvitation } from './tripInvitationResponse.ts';
import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts';
import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';
import { freshToken as freshApiToken } from './apiToken.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope, viewerKeyForToken } from './discoveryViewerScope.ts';

export type FriendStatus = 'none' | 'outgoing_pending' | 'incoming_pending' | 'friends' | 'self';

export interface FriendUser {
  id: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
  followsYou?: boolean | null; // null: not known, or a member across a block
  youFollow?: boolean | null;
  /** True when the user holds verified traveler status. */
  verified?: boolean;
}

export interface FriendStatusResult {
  userId: string;
  status: FriendStatus;
  requestId?: string;
}

export interface FriendRequest {
  requestId: string;
  status: string;
  createdAt: string;
  user: FriendUser | null;
}

export interface FriendRow extends FriendUser {
  since: string;
}

export type FriendErrorKind =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'invalid_payload'
  | 'db_error'
  | 'network_unreachable'
  | 'config_error';

export interface FriendResult<T> {
  ok: boolean;
  data: T | null;
  errorKind?: FriendErrorKind;
  message?: string;
}

function apiBase(): string { return process.env.EXPO_PUBLIC_API_BASE_URL ?? ''; }

async function freshToken(): Promise<string | null> {
  return freshApiToken();
}

function mapApiError<T>(status: number, body: any): FriendResult<T> {
  const code = (body?.error as FriendErrorKind) ?? 'db_error';
  const known: FriendErrorKind[] = ['unauthenticated', 'forbidden', 'not_found', 'invalid_payload', 'db_error'];
  return { ok: false, data: null, errorKind: known.includes(code) ? code : 'db_error', message: body?.message ?? `API ${status}` };
}

function isNetworkError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  return e.message.includes('Network request failed') || e.message.includes('fetch');
}

// Capture ownership before token refresh. An account switch during that await
// must not send the old profile's action using the newly signed-in account.
async function request<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<FriendResult<T>> {
  if (!isSupabaseConfigured || !apiBase()) return method === 'GET'
    ? { ok: true, data: null } : { ok: false, data: null, errorKind: 'config_error' };
  const scope = currentDiscoveryScope();
  const refused = (): FriendResult<T> => ({ ok: false, data: null, errorKind: 'unauthenticated' });
  try {
    const token = await freshToken();
    if (!token || !isCurrentDiscoveryScope(scope)
      || (scope.viewer !== undefined && viewerKeyForToken(token) !== scope.viewer)) return refused();
    const res = await fetch(`${apiBase()}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!isCurrentDiscoveryScope(scope)) return refused();
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      return isCurrentDiscoveryScope(scope) ? mapApiError<T>(res.status, error) : refused();
    }
    const data = await res.json();
    return isCurrentDiscoveryScope(scope) ? { ok: true, data } : refused();
  } catch (e) {
    if (!isCurrentDiscoveryScope(scope)) return refused();
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : 'Unknown' };
  }
}

function apiDelete<T>(path: string): Promise<FriendResult<T>> { return request('DELETE', path); }
function apiPost<T>(path: string, body?: unknown): Promise<FriendResult<T>> { return request('POST', path, body); }
function apiGet<T>(path: string): Promise<FriendResult<T>> { return request('GET', path); }

// ── Friend requests ──────────────────────────────────────────────────────────

export async function getFriendStatus(userId: string): Promise<FriendResult<FriendStatusResult>> {
  return apiGet(`/api/users/${userId}/friend-status`);
}

/**
 * Resolve the local friend-status transition after a successful
 * POST /users/:id/friend-request. The API auto-accepts when the other user
 * already had a pending request to us — in that case the response is
 * { status: "friends", autoAccepted: true } and the UI must jump straight
 * to the friends state (no "Request Sent").
 */
export function resolveSendFriendRequestOutcome(
  data: { requestId?: string; status?: string; autoAccepted?: boolean } | null | undefined,
): { status: FriendStatus; requestId?: string; autoAccepted: boolean } {
  if (data?.status === 'friends' || data?.autoAccepted) {
    return { status: 'friends', requestId: undefined, autoAccepted: true };
  }
  return { status: 'outgoing_pending', requestId: data?.requestId, autoAccepted: false };
}

export async function sendFriendRequest(userId: string): Promise<FriendResult<{ requestId?: string; status: string; autoAccepted?: boolean }>> {
  return apiPost(`/api/users/${userId}/friend-request`);
}

export async function acceptFriendRequest(requestId: string): Promise<FriendResult<{ status: string }>> {
  return apiPost(`/api/friend-requests/${requestId}/accept`);
}

export async function declineFriendRequest(requestId: string): Promise<FriendResult<{ status: string }>> {
  return apiPost(`/api/friend-requests/${requestId}/decline`);
}

export async function cancelFriendRequest(requestId: string): Promise<FriendResult<{ status: string }>> {
  return apiPost(`/api/friend-requests/${requestId}/cancel`);
}

export async function getIncomingFriendRequests(): Promise<FriendResult<{ requests: FriendRequest[] }>> {
  return apiGet('/api/me/friend-requests/incoming');
}

export async function getOutgoingFriendRequests(): Promise<FriendResult<{ requests: FriendRequest[] }>> {
  return apiGet('/api/me/friend-requests/outgoing');
}

export async function getMyFriends(): Promise<FriendResult<{ friends: FriendRow[] }>> {
  return apiGet('/api/me/friends');
}

export async function removeFriend(friendId: string): Promise<FriendResult<{ status: string; friendId: string }>> {
  return apiDelete(`/api/me/friends/${encodeURIComponent(friendId)}`);
}

async function readRoster<T>(path: string, context?: OwnedApiContext): Promise<FriendResult<T>> {
  if (!context) return apiGet(path);
  try {
    const res = await fetchOwnedApi(path, context);
    const data = await res.json();
    return res.ok ? {ok: true, data} : mapApiError(res.status, data);
  } catch {
    return {ok: false, data: null, errorKind: 'network_unreachable'};
  }
}

/** Only a complete, unambiguous list can establish absence after a lost reply. */
export function completeTripRoster(data: { members: FriendUser[]; invited?: FriendUser[] } | null):
    data is { members: FriendUser[]; invited: FriendUser[] } {
  if (!Array.isArray(data?.members) || !Array.isArray(data.invited)) return false;
  const ids = [...data.members, ...data.invited].map(person => person?.id);
  return ids.every(id => typeof id === 'string' && id.trim().length > 0) && new Set(ids).size === ids.length;
}

export async function getTripMembers(tripId: string, context?: OwnedApiContext): Promise<FriendResult<{ members: FriendUser[]; invited?: FriendUser[] }>> {
  return readRoster(`/api/trips/${encodeURIComponent(tripId)}/members`, context);
}

export async function getCircleMembers(circleOwnerId: string, context?: OwnedApiContext): Promise<FriendResult<{ members: FriendUser[] }>> {
  return readRoster(`/api/circles/${encodeURIComponent(circleOwnerId)}/members`, context);
}

export interface InvitableUsersResult {
  groupMembers: FriendUser[];
  otherFollowers: FriendUser[];
}

export async function getTripInvitableUsers(tripId: string, context?: OwnedApiContext): Promise<FriendResult<InvitableUsersResult>> {
  return readRoster(`/api/trips/${encodeURIComponent(tripId)}/invitable-users`, context);
}

export async function getCircleInvitableUsers(circleOwnerId: string): Promise<FriendResult<InvitableUsersResult>> {
  return apiGet(`/api/circles/${encodeURIComponent(circleOwnerId)}/invitable-users`);
}

// ── Profile lookup ───────────────────────────────────────────────────────────

export async function getProfileByHandle(handle: string): Promise<FriendResult<any>> {
  return apiGet(`/api/users/by-handle/${encodeURIComponent(handle)}`);
}

export async function getProfileById(userId: string): Promise<FriendResult<any>> {
  return apiGet(`/api/users/${userId}`);
}

// ── Circle invites ───────────────────────────────────────────────────────────

export async function sendCircleInvite(recipientId: string): Promise<FriendResult<{ inviteId: string; status: string }>> {
  return apiPost('/api/circle-invites', { recipientId });
}

export async function acceptCircleInvite(inviteId: string): Promise<FriendResult<{ status: string }>> {
  return apiPost(`/api/circle-invites/${inviteId}/accept`);
}

export async function declineCircleInvite(inviteId: string): Promise<FriendResult<{ status: string }>> {
  return apiPost(`/api/circle-invites/${inviteId}/decline`);
}

// ── Trip invites ─────────────────────────────────────────────────────────────

export type TripInviteReceipt = { status: string; role?: string; tripId?: string; userId?: string };

/** The create receipt echoes both IDs. The older idempotent response only names
 * the role. A role of invited means pending, not an accepted crew member. */
export function tripInviteOutcome(data: TripInviteReceipt | null, tripId: string, userId: string) {
  if (!data || (data.tripId !== undefined && data.tripId !== tripId)
    || (data.userId !== undefined && data.userId !== userId)) return 'unknown';
  if (data.status === 'invited' && data.tripId === tripId && data.userId === userId) return 'created';
  if (data.status !== 'already_member') return 'unknown';
  if (data.role === 'invited') return 'pending';
  return data.role && ['owner','co_host','member','viewer'].includes(data.role) ? 'member' : 'unknown';
}

export async function sendTripInvite(tripId: string, userId: string, isCurrent?: () => boolean, idempotencyKey?: string): Promise<FriendResult<TripInviteReceipt>> {
  const path = `/api/trips/${encodeURIComponent(tripId)}/invite`;
  try {
    const res = await fetchOwnedApi(path, { method: 'POST', body: { userId }, isCurrent,
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined });
    const data = await res.json();
    return res.ok ? { ok: true, data } : mapApiError(res.status, data);
  } catch {
    return { ok: false, data: null, errorKind: 'network_unreachable', message: 'Check the guest list before retrying.' };
  }
}

async function answerTripInvite(tripId: string, action: 'accept'|'decline', revision?: string): Promise<FriendResult<{status:string}>> {
  try {
    const res = await postTripInvitation('trips', tripId, action, revision);
    return res.ok ? {ok:true,data:res.data} : mapApiError(res.status,res.data);
  } catch {
    return {ok:false,data:null,errorKind:'network_unreachable',message:'Refresh your invitations and try again.'};
  }
}

export async function acceptTripInvite(tripId: string, revision?: string): Promise<FriendResult<{ status: string }>> {
  return answerTripInvite(tripId, 'accept', revision);
}

export async function declineTripInvite(tripId: string, revision?: string): Promise<FriendResult<{ status: string }>> {
  return answerTripInvite(tripId, 'decline', revision);
}

// ── Circle membership (owner actions) — TM-social PLAT-F11 ──────────────────

/**
 * DELETE /circles/:circleOwnerId/members/:memberId — the circle OWNER removes
 * an accepted member. The server refuses anyone but the owner (403), answers
 * 404 when the person is not a member, and only reports "removed" once the
 * membership row is observably gone (routes/friends.ts). A failure here is
 * shown to the owner; it is never reported as a removal.
 */
export async function removeCircleMember(
  circleOwnerId: string,
  memberId: string,
): Promise<FriendResult<{ status: string; memberId: string }>> {
  return apiDelete(
    `/api/circles/${encodeURIComponent(circleOwnerId)}/members/${encodeURIComponent(memberId)}`,
  );
}
