import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts';
import type { Memory } from './memories.ts';

import { POST_REFERENCE_MEDIA_TYPE, POST_REFERENCE_PREFIX as PREFIX, POST_UUID as UUID } from '../constants/postReference.ts'; import { tr } from '../i18n/index.ts';
export { POST_REFERENCE_MEDIA_TYPE } from '../constants/postReference.ts';
export function postReferenceId(mediaType?: string | null, uri?: string | null): string | null {
  if (mediaType !== POST_REFERENCE_MEDIA_TYPE || !uri?.startsWith(PREFIX)) return null;
  const id = uri.slice(PREFIX.length); return UUID.test(id) ? id : null;
}
/** Operation ids deduplicate one user's intent; they are not bearer credentials. */
export function newPostDestinationOperation(): string {
  const runtime = globalThis as { crypto?: { randomUUID?: () => string } };
  if (runtime.crypto?.randomUUID) return runtime.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
    const random = Math.floor(Math.random() * 16); return (ch === 'x' ? random : (random & 3) | 8).toString(16);
  });
}
export type PostDestination = 'memory' | 'highlight' | 'profile';
export type PostDestinationResult = { referenceId: string; memoryId: string | null; highlightId: string | null; profilePostId?: string | null; replayed?: boolean };
export type ReferenceMedia = { type: 'image' | 'video'; uri: string; thumbnailUri: string | null };
export type PostReferenceView = { available: true; postId: string; author: string; text: string; media?: ReferenceMedia[] } | { available: false };
type Result<T> = { ok: true; data: T } | { ok: false; message: string };
export type DestinationIntent = { operationId: string; destination: PostDestination; memoryId?: string | null; title?: string | null;
  note?: string | null; visibility?: 'only_me' | 'friends_only' | 'public' | 'private' };

async function request<T>(path: string, owner: MessagingOwnerRequest, body?: unknown, signal?: AbortSignal): Promise<Result<T>> {
  try {
    const response = await fetchOwnedApi(`/api${path}`, {
      owner, signal, method: body === undefined ? 'GET' : 'POST',
      ...(body === undefined ? {} : { body: body as object }),
    });
    if (!owner.isCurrent() || signal?.aborted) return { ok: false, message: tr('discovery.yourSignedSessionChangedReopenScreen') };
    let data: any;
    try { data = await response.json(); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; data = null; }
    if (!owner.isCurrent() || signal?.aborted) return { ok: false, message: tr('discovery.yourSignedSessionChangedReopenScreen') };
    if (!response.ok) return { ok: false, message: typeof data?.message === 'string' && data.message.trim()
      ? data.message : tr('discovery.sharingTemporarilyUnavailablePlease') };
    if (!data) return { ok: false, message: tr('discovery.theSaveCouldNotConfirmedTryAgain') };
    return { ok: true, data };
  } catch (error) {
    if (!owner.isCurrent() || signal?.aborted) return { ok: false, message: tr('discovery.yourSignedSessionChangedReopenScreen') };
    return { ok: false, message: error instanceof Error && (error.name === 'TimeoutError' || /timed out/.test(error.message))
      ? tr('discovery.sharingTookTooLongPleaseTryAgain') : tr('discovery.couldNotConnectTryAgain') };
  }
}
export async function savePostToDestination(postId: string, intent: DestinationIntent, owner: MessagingOwnerRequest): Promise<Result<PostDestinationResult>> {
  const result = await request<PostDestinationResult>(`/posts/${encodeURIComponent(postId)}/destinations`, owner, intent);
  if (!result.ok) return result;
  const row = result.data;
  const destinations = { memory: row?.memoryId, highlight: row?.highlightId, profile: row?.profilePostId };
  if (!row || !UUID.test(row.referenceId) || !UUID.test(destinations[intent.destination] ?? '')
    || Object.entries(destinations).some(([key, value]) => key !== intent.destination && value != null)) {
    return { ok: false, message: tr('discovery.theSaveCouldNotConfirmedTryAgain') };
  }
  return result;
}
export async function listPostDestinationMemories(owner: MessagingOwnerRequest, cursor?: string | null, signal?: AbortSignal): Promise<Result<{ memories: Memory[]; nextCursor: string | null }>> {
  const query = new URLSearchParams({ limit: '30' }); if (cursor) query.set('cursor', cursor);
  const result = await request<{ memories: Memory[]; nextCursor: string | null }>(`/users/${owner.ownerId}/memories?${query}`, owner, undefined, signal);
  if (!result.ok) return result;
  if (!Array.isArray(result.data?.memories) || result.data.memories.some(row => !row || typeof row.id !== 'string' || row.ownerId !== owner.ownerId || typeof row.visibility !== 'string')
    || (result.data.nextCursor != null && typeof result.data.nextCursor !== 'string')) return { ok: false, message: tr('discovery.yourMemoriesCouldNotLoadedTryAgain') };
  return result;
}
function validMediaUri(uri: unknown): uri is string {
  if (typeof uri !== 'string' || /[\u0000-\u001f\\?#]/.test(uri)) return false;
  const [bucket, owner, ...parts] = uri.split('/');
  return bucket === 'post-media' && !!owner && owner !== '.' && owner !== '..'
    && parts.length > 0 && parts.every(part => part !== '' && part !== '.' && part !== '..');
}
async function readCheckedPost(path: string, owner: MessagingOwnerRequest, signal?: AbortSignal): Promise<Result<PostReferenceView>> {
  const result = await request<PostReferenceView>(path, owner, undefined, signal);
  if (!result.ok) return result;
  const row = result.data;
  if (row?.available === false) return { ok: true, data: { available: false } };
  if (row?.available !== true || !UUID.test(row.postId) || typeof row.author !== 'string' || typeof row.text !== 'string'
    || (row.media != null && (!Array.isArray(row.media) || row.media.some(item => !item || !['image', 'video'].includes(item.type)
      || !validMediaUri(item.uri) || (item.thumbnailUri != null && !validMediaUri(item.thumbnailUri)))))) {
    return { ok: false, message: tr('discovery.thisSharedPostCouldNotCheckedTry') };
  }
  return result;
}
export function readPostReference(referenceId: string, owner: MessagingOwnerRequest, signal?: AbortSignal) {
  return readCheckedPost(`/post-references/${encodeURIComponent(referenceId)}`, owner, signal);
}
export function readPostSharePreview(postId: string, owner: MessagingOwnerRequest, signal?: AbortSignal) {
  return readCheckedPost(`/posts/${encodeURIComponent(postId)}/share-preview`, owner, signal);
}
export { captureMessagingOwnerRequest as capturePostDestinationOwner };
