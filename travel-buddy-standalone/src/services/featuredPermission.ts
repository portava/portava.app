/**
 * featuredPermission — finds and answers one Featured permission request for
 * the signed-in viewer. Nothing here trusts push or toast metadata: the
 * request is re-read from the viewer's own notification list, and an action
 * names the exact Featured record the server created.
 */
import { listNotifications, visibleNotification, type AppNotification } from './notifications.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts';
import { captureMessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { FEATURED_REQUEST_EVENT } from '../lib/featuredPermissionEntry.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const FEATURED_PAGE_SIZE = 50;
/** A bounded walk: 20 × 50 admin notices. Past that the request is reported unconfirmed, not guessed. */
export const FEATURED_MAX_PAGES = 20;

export interface FeaturedRequest {
  notificationId: string;
  postId: string;
  featuredId: string;
}

/** The exact request a notice names, or null when its identity is missing or self-contradicting. */
export function featuredRequestOf(row: AppNotification, viewer: string): FeaturedRequest | null {
  if (!row || row.eventType !== FEATURED_REQUEST_EVENT || !visibleNotification(row, viewer)) return null;
  const meta = (row.metadata ?? {}) as Record<string, unknown>;
  const fromUrl = typeof row.actionUrl === 'string' ? /^\/post\/([A-Za-z0-9_-]{1,128})(?:\?|$)/.exec(row.actionUrl)?.[1] : undefined;
  const postId = fromUrl ?? (typeof meta.postId === 'string' ? meta.postId : undefined);
  if (!postId || !SAFE_ID.test(postId)) return null;
  if (meta.postId !== undefined && meta.postId !== postId) return null;
  const featuredId = meta.featuredId;
  if (typeof featuredId !== 'string' || !UUID.test(featuredId)) return null;
  if (row.sourceId != null && row.sourceId !== featuredId) return null;
  return { notificationId: row.id, postId, featuredId };
}

export type FeaturedLookup =
  | { status: 'found'; row: AppNotification; request: FeaturedRequest }
  | { status: 'unavailable'; reason: 'not_found' | 'conflict' | 'ambiguous' | 'failed' | 'stale' };

export type FeaturedTarget = { notificationId: string } | { postId: string };

/**
 * Walks the viewer's admin notices (cursor first, offset for older servers)
 * until the named request is found. Never returns a first matching post.
 */
export async function findFeaturedRequest(target: FeaturedTarget, isCurrent: () => boolean = () => true): Promise<FeaturedLookup> {
  const owner = captureMessagingOwnerRequest();
  if (!owner) return { status: 'unavailable', reason: 'stale' };
  const live = () => owner.isCurrent() && isCurrent();
  const byId = 'notificationId' in target;
  if (byId ? !SAFE_ID.test(target.notificationId) : !SAFE_ID.test(target.postId)) return { status: 'unavailable', reason: 'conflict' };
  const matches: Array<{ row: AppNotification; request: FeaturedRequest }> = [];
  let conflict = false;
  let next = { offset: 0 } as { cursor?: string; offset: number } | null;
  for (let pageNo = 0; next && pageNo < FEATURED_MAX_PAGES; pageNo++) {
    const res: Awaited<ReturnType<typeof listNotifications>> | null = await listNotifications({
      category: 'admin', limit: FEATURED_PAGE_SIZE, cursor: next.cursor, offset: next.cursor ? undefined : next.offset || undefined,
    }).catch(() => null);
    if (!live()) return { status: 'unavailable', reason: 'stale' };
    if (!res?.ok || !res.data) return { status: 'unavailable', reason: 'failed' };
    const { notifications, nextCursor, total } = res.data;
    for (const row of notifications) {
      if (byId ? row.id !== target.notificationId : (row.eventType !== FEATURED_REQUEST_EVENT || !postOf(row, target.postId))) continue;
      const request = featuredRequestOf(row, owner.ownerId);
      if (!request || (!byId && request.postId !== target.postId)) { conflict = true; continue; }
      if (byId) return { status: 'found', row, request };
      matches.push({ row, request });
    }
    // null is an explicit end; undefined is an older server that pages by offset.
    if (nextCursor) next = { cursor: nextCursor, offset: 0 };
    else if (nextCursor === null) next = null;
    else { const offset = next.offset + FEATURED_PAGE_SIZE; next = offset >= total ? null : { offset }; }
  }
  // Out of pages before the end of the list: the request is unconfirmed, not absent.
  if (next) return { status: 'unavailable', reason: 'failed' };
  if (!byId && matches.length === 1) return { status: 'found', ...matches[0]! };
  if (!byId && matches.length > 1) return { status: 'unavailable', reason: 'ambiguous' };
  return { status: 'unavailable', reason: conflict ? 'conflict' : 'not_found' };
}

function postOf(row: AppNotification, postId: string) {
  return typeof row.actionUrl === 'string' && new RegExp(`^/post/${postId}(?:\\?|$)`).test(row.actionUrl);
}

export type FeaturedAnswer = 'confirmed' | 'not_pending' | 'unconfirmed' | 'stale';

/**
 * Sends one explicit Accept or Decline. No retry, no replay. Success needs the
 * server's own acknowledgement of this exact record.
 *
 * Contract gap: decline-permission answers `{ ok: true }` without naming the
 * record. Because the request is scoped to featuredId + postId +
 * status=pending_permission, ok:true can only mean this record.
 */
export async function answerFeaturedPermission(
  request: FeaturedRequest, action: 'accept' | 'decline', isCurrent: () => boolean,
): Promise<FeaturedAnswer> {
  const owner = captureMessagingOwnerRequest();
  if (!owner || !isCurrent()) return 'stale';
  const live = () => owner.isCurrent() && isCurrent();
  try {
    const res = await fetchOwnedApi(
      `/api/admin/featured/${action}-permission/${request.postId}`,
      { method: 'POST', body: { featuredId: request.featuredId }, owner, isCurrent: live },
    );
    if (!live()) return 'stale';
    if (res.status === 404 || res.status === 403 || res.status === 409) return 'not_pending';
    if (!res.ok) return 'unconfirmed';
    const body = await res.json() as { ok?: unknown; featured?: Record<string, unknown> } | null;
    if (!live()) return 'stale';
    if (body?.ok !== true) return 'unconfirmed';
    if (action === 'decline') return 'confirmed';
    const f = body.featured;
    const post = f?.post_id ?? f?.postId;
    return f?.id === request.featuredId && post === request.postId && f?.status !== 'pending_permission'
      ? 'confirmed' : 'unconfirmed';
  } catch {
    return live() ? 'unconfirmed' : 'stale';
  }
}
