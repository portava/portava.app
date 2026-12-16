import { captureMessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { invalidateEventMenus } from './eventMenuRevision.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts';

const pendingViews = new Map<string, Promise<boolean>>();
const itemKey = (id: string, response: string) => response + '/' + id;

async function submit(id: string, response: string, kind: 'visible_impression' | 'hide') {
  const owner = captureMessagingOwnerRequest();
  if (!owner) return false;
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

export function recordCardEvidence(id: string, response: string, kind: 'visible_impression' | 'hide') {
  if (kind === 'hide') return submit(id, response, kind);
  const key = itemKey(id, response);
  const existing = pendingViews.get(key);
  if (existing) return existing;
  const request = submit(id, response, kind).finally(() => pendingViews.delete(key));
  pendingViews.set(key, request);
  return request;
}

// A fast tap can navigate before the measured impression is acknowledged.
// Wait only for a measurement already in flight; an action never invents one.
export async function postAttributedEvent(id: string, response: string, path: string, body: object) {
  const owner = captureMessagingOwnerRequest();
  if (!owner) throw new Error('Sign in to update this event');
  await pendingViews.get(itemKey(id, response))?.catch(() => false);
  return fetchOwnedApi(path, { method: 'POST', owner, headers: { 'x-event-menu-response': response }, body });
}
