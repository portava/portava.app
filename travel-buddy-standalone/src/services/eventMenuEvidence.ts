import { captureMessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts';

const pendingViews = new Map<string, Promise<boolean>>();
const itemKey = (id: string, response: string) => response + '/' + id;

async function submit(id: string, response: string, kind: 'visible_impression' | 'hide') {
  const owner = captureMessagingOwnerRequest();
  if (!owner) return false;
  const result = await fetchOwnedApi('/api/events/' + encodeURIComponent(id) + '/menu-evidence', {
    method: 'POST',
    owner,
    body: { response, kind },
  });
  if (result.status >= 500 || result.status === 429) throw new Error('Evidence temporarily unavailable');
  return result.ok && owner.isCurrent();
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
