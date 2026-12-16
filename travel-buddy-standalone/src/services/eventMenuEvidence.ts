import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { invalidateEventMenus } from './eventMenuRevision.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts';

type PendingView = { owner: MessagingOwnerRequest; request: Promise<boolean> };
const pendingViews = new Map<string, PendingView>();
const itemKey = (id: string, response: string) => JSON.stringify([response, id]);

function pendingFor(key: string, owner: MessagingOwnerRequest) {
  const entry = pendingViews.get(key);
  return entry && entry.owner.ownerId === owner.ownerId && entry.owner.sessionId === owner.sessionId
    && entry.owner.isCurrent() ? entry.request : undefined;
}

async function submit(id: string, response: string, kind: 'visible_impression' | 'hide', owner: MessagingOwnerRequest) {
  try {
    const result = await fetchOwnedApi('/api/events/' + encodeURIComponent(id) + '/menu-evidence', {
      method: 'POST',
      owner,
      body: { response, kind },
    });
    if (result.status >= 500 || result.status === 429) throw new Error('Evidence temporarily unavailable');
    if (!result.ok || !owner.isCurrent()) return false;
    if (kind !== 'hide') return true;
    const receipt: unknown = await result.json();
    return owner.isCurrent() && !!receipt && typeof receipt === 'object' && 'status' in receipt &&
      (receipt.status === 'private_hidden' || receipt.status === 'accepted' || receipt.status === 'replayed');
  } finally {
    // Even a lost acknowledgement can follow a committed hide. Re-read, never
    // replay the write or let a previous login invalidate the next viewer.
    if (kind === 'hide' && owner.isCurrent()) invalidateEventMenus();
  }
}

export function recordCardEvidence(id: string, response: string, kind: 'visible_impression' | 'hide',
  owner = captureMessagingOwnerRequest(),
) {
  if (!owner?.isCurrent()) return Promise.resolve(false);
  if (kind === 'hide') return submit(id, response, kind, owner);
  const key = itemKey(id, response);
  const existing = pendingFor(key, owner);
  if (existing) return existing;
  const request = submit(id, response, kind, owner).finally(() => {
    // The previous session can settle after a fresh view reused this item key.
    if (pendingViews.get(key)?.request === request) pendingViews.delete(key);
  });
  pendingViews.set(key, { owner, request });
  return request;
}

// A fast tap can navigate before the measured impression is acknowledged.
// Wait only for a measurement already in flight; an action never invents one.
export async function postAttributedEvent(id: string, response: string, path: string, body: object) {
  const owner = captureMessagingOwnerRequest();
  if (!owner) throw new Error('Sign in to update this event');
  await pendingFor(itemKey(id, response), owner)?.catch(() => false);
  if (!owner.isCurrent()) throw new Error('The event session changed');
  return fetchOwnedApi(path, { method: 'POST', owner, headers: { 'x-event-menu-response': response }, body });
}
