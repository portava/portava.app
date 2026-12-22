/**
 * mediaUploadRetry — find an owner's failed uploads and retry them
 * (testing-mode WP-17, flow MED-F25).
 *
 *   GET  /api/media/me/failed-uploads  the caller's own assets whose processing failed
 *   POST /api/media/:assetId/retry     re-queue one of them (a `media_assets.id`)
 *
 * A failed read is `{ ok: false }` — never an empty list, which would tell the
 * owner none of their uploads failed. `retryAvailable` is the server's word on
 * whether a retry can be queued now (the processing worker is on); when it is
 * false the client says so instead of offering a button that is refused.
 */
import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts';

const assetIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

export interface FailedUpload {
  id: string;
  mediaType: 'image' | 'video';
  thumbnailUrl: string | null;
  createdAt: string | null;
}

export type UploadRetryError = 'not_configured' | 'unauthenticated' | 'network' | 'server' | 'not_retryable' | 'unavailable' | 'not_found' | 'rate_limited';

export type UploadRetryResult<T> = { ok: true; data: T } | { ok: false; error: UploadRetryError; message?: string };

async function call(method: 'GET' | 'POST', path: string, context: OwnedApiContext): Promise<{ ok: true; status: number; json: Record<string, unknown> } | { ok: false; error: UploadRetryError; message?: string }> {
  if (!apiBase()) return { ok: false, error: 'not_configured' };
  if (!context.owner?.isCurrent()) return { ok: false, error: 'unauthenticated' };
  let res: Awaited<ReturnType<typeof fetchOwnedApi>>;
  let json: Record<string, unknown>;
  try {
    res = await fetchOwnedApi(path, { ...context, method });
    const data: unknown = await res.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, error: 'server' };
    json = data as Record<string, unknown>;
  } catch {
    return { ok: false, error: 'network' };
  }
  if (res.ok) return { ok: true, status: res.status, json };
  const code = typeof json.error === 'string' ? json.error : '';
  const error: UploadRetryError =
    res.status === 401 ? 'unauthenticated'
      : code === 'invalid_state_transition' ? 'not_retryable'
        : code === 'feature_disabled' ? 'unavailable'
          : code === 'not_found' ? 'not_found'
            : code === 'rate_limited' ? 'rate_limited'
              : 'server';
  return { ok: false, error };
}

export async function fetchFailedUploads(context: OwnedApiContext): Promise<UploadRetryResult<{ items: FailedUpload[]; retryAvailable: boolean }>> {
  const r = await call('GET', '/api/media/me/failed-uploads', context);
  if (!r.ok) return r;
  if (r.status !== 200 || !Array.isArray(r.json.items) || r.json.items.length > 50 || typeof r.json.retryAvailable !== 'boolean')
    return { ok: false, error: 'server' };
  const seen = new Set<string>();
  const items: FailedUpload[] = [];
  for (const raw of r.json.items as unknown[]) {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    if (typeof o.id !== 'string' || !assetIdPattern.test(o.id) || seen.has(o.id.toLowerCase()) ||
      (o.mediaType !== 'image' && o.mediaType !== 'video')) return { ok: false, error: 'server' };
    seen.add(o.id.toLowerCase());
    items.push({
      id: o.id,
      mediaType: o.mediaType === 'video' ? 'video' : 'image',
      thumbnailUrl: typeof o.thumbnailUrl === 'string' ? o.thumbnailUrl : null,
      createdAt: typeof o.createdAt === 'string' ? o.createdAt : null,
    });
  }
  return { ok: true, data: { items, retryAvailable: r.json.retryAvailable === true } };
}

export async function retryFailedUpload(assetId: string, context: OwnedApiContext): Promise<UploadRetryResult<{ alreadyQueued: boolean }>> {
  if (!assetIdPattern.test(assetId)) return { ok: false, error: 'not_found' };
  const r = await call('POST', `/api/media/${encodeURIComponent(assetId)}/retry`, context);
  if (!r.ok) return r;
  if (r.status !== 202 || r.json.retryQueued !== true || typeof r.json.alreadyQueued !== 'boolean')
    return { ok: false, error: 'server' };
  return { ok: true, data: { alreadyQueued: r.json.alreadyQueued } };
}

/** Owner-facing copy for a refused or failed retry. */
export function retryErrorCopy(error: UploadRetryError): string {
  switch (error) {
    case 'network': return 'Check your connection and try again.';
    case 'not_retryable': return 'This upload is no longer in a failed state, so there is nothing to retry.';
    case 'unavailable': return 'Retrying uploads is not available right now.';
    case 'not_found': return 'This upload could not be found.';
    case 'rate_limited': return 'Too many retries — wait a minute and try again.';
    case 'unauthenticated': return 'Sign in again to retry.';
    default: return 'Portava could not retry this upload right now. Please try again.';
  }
}
