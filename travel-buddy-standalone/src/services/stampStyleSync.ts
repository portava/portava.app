import { savedFront, type SavedFront, type StampStyle } from '../lib/cityStamps/personal.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts';

export type SyncResult =
  | { status: 'saved' | 'conflict'; front: SavedFront }
  | { status: 'failed' };

const failed = { status: 'failed' } as const;

function owns(owner: MessagingOwnerRequest | null, account: string): owner is MessagingOwnerRequest {
  return !!owner && account === 'u:' + owner.ownerId && owner.isCurrent();
}

async function readCurrent(owner: MessagingOwnerRequest, id: string) {
  try {
    const response = await fetchOwnedApi('/api/stamps/' + encodeURIComponent(id), { owner });
    if (!response.ok) return null;
    const row = (await response.json())?.stamp;
    if (!owner.isCurrent() || row?.userId !== owner.ownerId || row?.id !== id ||
        row.isRevoked !== false || !row.city) return null;
    return savedFront(row);
  } catch { return null; }
}

/** Fetch once for the open detail, never once per grid tile. */
export async function refreshStampStyle(account: string, id: string) {
  const owner = captureMessagingOwnerRequest();
  return owns(owner, account) ? readCurrent(owner, id) : null;
}

function sameStyle(a: StampStyle | null, b: StampStyle | null) {
  return a === b || (!!a && !!b && a.light === b.light && a.activity === b.activity && a.district === b.district);
}

/** Do not replay an uncertain write. Read the stamp back under the same login. */
export async function syncStampStyle(account: string, id: string, personalStyle: StampStyle | null, expectedVersion: number): Promise<SyncResult> {
  const owner = captureMessagingOwnerRequest();
  if (!owns(owner, account)) return failed;
  try {
    const response = await fetchOwnedApi('/api/stamps/' + encodeURIComponent(id) + '/style', {
      owner, method: 'PATCH', body: { personalStyle, expectedVersion },
    });
    if (response.ok) {
      const row = await response.json();
      const front = savedFront(row);
      if (front && row.id === id && front.styleVersion === expectedVersion + 1 &&
          sameStyle(front.personalStyle, personalStyle) && owner.isCurrent()) return { status: 'saved', front };
    } else if (response.status < 500 && response.status !== 409) return failed;
  } catch { /* request could have committed */ }
  if (!owner.isCurrent()) return failed;
  const front = await readCurrent(owner, id);
  if (!front || front.styleVersion <= expectedVersion) return failed;
  return { status: sameStyle(front.personalStyle, personalStyle) ? 'saved' : 'conflict', front };
}
