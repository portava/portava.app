import { UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts';

/**
 * What a server answers once it has stored something: the thing with its new id. An empty or unreadable answer does not
 * say that it arrived, also not with a good status, so no screen may call it sent. moderation.ts asks reports the same.
 */
export async function storedAnswer<T extends { id: string }>(res: Pick<Response, 'json'>): Promise<T> {
  const stored = await res.json().catch(() => null);
  if (typeof stored?.id !== 'string' || !stored.id.trim()) throw new Error(UNCONFIRMED_CHANGE);
  return stored;
}
