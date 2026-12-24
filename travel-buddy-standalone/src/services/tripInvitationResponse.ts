import { fetchOwnedApi } from './ownedApiRequest.ts'; import { tr } from '../i18n/index.ts';

type Action = 'accept' | 'decline' | 'cancel';

/** The server issues one opaque revision per invitation, shared by Trips and
 * Requests. Derive the same key across screens and restarts without saving a
 * private inbox or actor identifier on the device. Never retry automatically. */
export async function postTripInvitation(
  screen: 'trips' | 'requests', tripId: string, action: Action,
  revision?: string, isCurrent?: () => boolean, inviteeId?: string,
) {
  if (revision !== undefined && !/^[a-f0-9]{64}$/.test(revision)) {
    throw new Error(tr('trips.refreshInvitationsBeforeResponding'));
  }
  const id = encodeURIComponent(tripId);
  const path = screen === 'trips' ? `/api/trips/${id}/${action}-invite`
    : `/api/me/requests/trip_invite/${id}/${action}`;
  const told = action === 'cancel' ? () => {} : announceAnswer; // a cancelled invitation was never in the sender's own list
  const res = await fetchOwnedApi(path, {
    method: 'POST', isCurrent, body: action === 'cancel' ? { inviteeId } : undefined,
    headers: revision ? {
      'Idempotency-Key': `invitation-${action}-${revision}`,
      'X-Trip-Invitation-Revision': revision,
    } : undefined,
  }).finally(told); // also when refused or unanswered: the list on screen may be out of date
  const data = await res.json();
  const expected = action === 'accept' ? (screen === 'trips' ? 'accepted' : 'member')
    : action === 'decline' ? 'declined' : 'cancelled';
  if (res.ok && (data?.tripId !== tripId || data?.status !== expected
      || (action === 'accept' && screen === 'trips' && data.role !== 'member')
      || (action === 'cancel' && (!inviteeId || data.inviteeId !== inviteeId)))) {
    throw new Error(tr('trips.couldNotConfirmInvitationRefreshTry'));
  }
  return { ok: res.ok, status: res.status, data };
}

const answerListeners = new Set<() => void>();

/** Called once an answer to a received invitation has ended, whatever its result. Returns the unsubscribe. */
export function onInvitationAnswered(listener: () => void): () => void {
  answerListeners.add(listener);
  return () => { answerListeners.delete(listener); };
}

function announceAnswer(): void {
  for (const listener of answerListeners) listener();
}
