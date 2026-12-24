import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { invalidateEventMenus } from './eventMenuRevision.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts';

import { pendingFor, publishView } from './pendingVisibleEvidence.ts';

const itemKey = (id: string, response: string) => JSON.stringify(['event', response, id]);

async function submit(id: string, response: string, kind: 'visible_impression' | 'hide', owner: MessagingOwnerRequest) {
  try {
    const result = await fetchOwnedApi('/api/events/' + encodeURIComponent(id) + '/menu-evidence', {
      method: 'POST',
      owner,
      body: { response, kind },
    });
    if (result.status >= 500 || result.status === 429) throw new Error('Evidence temporarily unavailable'); // i18n-ignore: caught by every caller, never shown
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
  return publishView(key, owner, () => submit(id, response, kind, owner));
}

// A fast tap can navigate before the measured impression is acknowledged.
// Wait only for a measurement already in flight; an action never invents one.
export async function postAttributedEvent(id: string, response: string, path: string, body: object) {
  const owner = captureMessagingOwnerRequest();
  if (!owner) throw new Error('Sign in to update this event'); // i18n-ignore: caught by every caller, never shown
  await pendingFor(itemKey(id, response), owner)?.catch(() => false);
  if (!owner.isCurrent()) throw new Error('The event session changed'); // i18n-ignore: caught by every caller, never shown
  return fetchOwnedApi(path, { method: 'POST', owner, headers: { 'x-event-menu-response': response }, body });
}
