/**
 * batchSignMedia — batch-sign helper for list screens.
 *
 * Calls POST /api/media/sign with up to 50 app-storage URLs per request,
 * caches results for the server-issued TTL minus a 5-minute safety buffer
 * (55 minutes for the current 3600 s server TTL), and silently falls back to the original URL
 * on any error (including 429). Cache hits are served without a network request.
 *
 * ## Authorization is mandatory
 *
 * POST /api/media/sign runs requireUser. This helper used to send only a
 * Content-Type header, so every request 401'd, fell into the catch below, and
 * passed the ORIGINAL url straight through to <Image> — which, since both
 * buckets went private, is a bare `post-media/…` reference with no scheme.
 * That rendered as dead whitespace on every media surface in the app. The
 * bearer token is not optional here; without it this function silently does
 * nothing useful.
 *
 * ## No feature-flag gate
 *
 * The `media_private_buckets_enabled` gate that used to short-circuit this
 * function is gone. The buckets ARE private and the server signs
 * unconditionally (see api-server routes/mediaFile.ts), so a client-side gate
 * could only ever turn the one working URL path off. Signing is now the only
 * behaviour.
 *
 * The cache is LRU-bounded to MAX_CACHE_SIZE entries. On each cache hit the
 * entry is moved to the tail (most-recently-used position). When a new entry
 * would exceed the cap the oldest (head) entry is evicted first.
 *
 * Exports:
 *   batchSignUrls(urls)      — resolve signed/relay URLs for a list of sources
 *   _resetBatchSignCache()   — clear the cache (tests only)
 *   _getCacheSize()          — current cache size (tests only)
 */

import { currentDiscoveryScope, isCurrentDiscoveryScope, onDiscoveryScopeChange, viewerKeyForToken } from '../services/discoveryViewerScope.ts';

const API_BASE = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

// ── Token provider (test seam) ───────────────────────────────────────────────

let _testTokenProvider: (() => Promise<string | null>) | null = null;

/**
 * Inject a fake token provider. Tests only — pass null to reset.
 * Mirrors the seam in services/media.ts so signing can be exercised without
 * standing up a Supabase session.
 */
export function _setTestSignTokenProvider(fn: (() => Promise<string | null>) | null): void {
  _testTokenProvider = fn;
}

/**
 * apiToken is imported lazily: it reaches lib/supabase.ts, which pulls in
 * react-native, which the node:test runner cannot transform. Deferring the
 * import keeps this module importable from plain node tests — they set the
 * seam above, so the real path is never evaluated there.
 */
async function signToken(): Promise<string | null> {
  if (_testTokenProvider) return _testTokenProvider();
  try {
    const { freshToken } = await import('../services/apiToken.ts');
    return await freshToken();
  } catch {
    return null;
  }
}

const BATCH_SIZE = 50;
/**
 * Safety buffer subtracted from the server-issued signed-URL TTL before the
 * cached entry is treated as expired.  Ensures the client re-signs before the
 * actual token expires, preventing mid-session 403s.
 */
const SIGN_TTL_SAFETY_BUFFER_S = 5 * 60; // 5 minutes
/** Fallback cache lifetime when the server omits ttlSeconds. */
const FALLBACK_CACHE_TTL_MS = 55 * 60 * 1000; // 55 minutes (3600 - 300)
const MAX_CACHE_SIZE = 500;

interface CacheEntry {
  url: string;
  expiresAt: number;
}

const _cache = new Map<string, CacheEntry>();

/** Clear the signed-URL cache. For use in tests only. */
export function _resetBatchSignCache(): void {
  _cache.clear();
}

/** Return the current number of cached entries. For use in tests only. */
export function _getCacheSize(): number {
  return _cache.size;
}

/**
 * Evict a single URL from the signed-URL cache.
 * Used by hydrateMediaUrls on re-hydration after a 403/onError so the next
 * batchSignUrls call for that URL fetches a fresh signed URL from the server.
 */
export function _evictBatchSignEntry(url: string): void {
  for (const key of _cache.keys()) {
    if (key === url || key.startsWith(url + '\0')) _cache.delete(key);
  }
}

/**
 * Insert or refresh an entry in the LRU cache.
 * - If the key already exists, delete it first so the re-inserted entry
 *   moves to the tail (most-recently-used position).
 * - If inserting would exceed MAX_CACHE_SIZE, evict the oldest (head) entry.
 */
function _cacheSet(key: string, entry: CacheEntry): void {
  if (_cache.has(key)) {
    // Move to tail by deleting and re-inserting.
    _cache.delete(key);
  } else if (_cache.size >= MAX_CACHE_SIZE) {
    // Evict the least-recently-used (head) entry.
    const oldest = _cache.keys().next().value;
    if (oldest !== undefined) {
      _cache.delete(oldest);
    }
  }
  _cache.set(key, entry);
}

/**
 * Look up an entry and, on a valid hit, promote it to the tail (LRU refresh).
 * Returns the entry if present and not expired, otherwise undefined.
 */
function _cacheGet(key: string, now: number): CacheEntry | undefined {
  const entry = _cache.get(key);
  if (!entry) return undefined;
  if (now >= entry.expiresAt) {
    // Lazily evict expired entry.
    _cache.delete(key);
    return undefined;
  }
  // Promote to tail (most-recently-used).
  _cache.delete(key);
  _cache.set(key, entry);
  return entry;
}

/**
 * Resolve a list of URLs through the batch-sign endpoint.
 *
 * - Cache hits: returned immediately, no network call.
 * - Cache misses: batched into ≤50-URL POST requests.
 * - Error/429: falls back to the original URL silently.
 * - No session: returns all originals (the caller renders its empty state).
 *
 * @param transform  Optional image-transform options forwarded to the server.
 *   When supplied, the server calls `createSignedUrl` with a `transform` block
 *   so the resulting `/render/image/sign/` URL is resized at delivery time.
 *   This is the only supported resize path for private-bucket media — appending
 *   query params to an already-signed URL has no effect.
 *   Cache keys include the transform dimensions so callers requesting the same
 *   URL at different sizes get separate cached entries.
 *
 * @returns Map from original URL → signed/relay URL (or original on fallback).
 */
export async function batchSignUrls(
  urls: string[],
  transform?: { width?: number; quality?: number },
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (urls.length === 0) return result; if (transform && urls.some(isVideoRef)) { const [videos, stills] = await Promise.all([batchSignUrls(urls.filter(isVideoRef)), batchSignUrls(urls.filter((u) => !isVideoRef(u)), transform)]); return new Map([...videos, ...stills]); } // Supabase's image transform answers 400 for a video: sign videos plainly

  const scope = currentDiscoveryScope();
  const token = await signToken();
  const viewer = viewerKeyForToken(token);
  const unchanged = () => isCurrentDiscoveryScope(scope) && (scope.viewer === undefined || scope.viewer === viewer);
  const withheld = () => new Map(urls.map(url => [url, url]));
  if (!unchanged()) return withheld();
  if (viewer !== cacheViewer) {
    _cache.clear(); _lastOutcome.clear(); cacheViewer = viewer;
  }
  if (!token) return withheld();
  const now = Date.now();

  // Build a stable cache-key suffix that encodes the transform so that the
  // same URL requested at different sizes gets separate cache entries.
  const transformSuffix =
    transform && (transform.width !== undefined || transform.quality !== undefined)
      ? `\x00w${transform.width ?? ''}q${transform.quality ?? ''}`
      : '';

  // Partition: cached vs. needs fetch
  const toFetch: string[] = [];
  for (const url of new Set(urls)) {
    const cacheKey = url + transformSuffix;
    const entry = _cacheGet(cacheKey, now);
    if (entry) {
      result.set(url, entry.url);
    } else {
      toFetch.push(url);
    }
  }

  if (toFetch.length === 0) return result;

  // Batch into ≤BATCH_SIZE chunks
  for (let i = 0; i < toFetch.length; i += BATCH_SIZE) {
    const batch = toFetch.slice(i, i + BATCH_SIZE);
    try {
      const r = await fetch(`${API_BASE}/api/media/sign`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          urls: batch,
          ...(transform && (transform.width !== undefined || transform.quality !== undefined)
            ? { transform }
            : undefined),
        }),
      });
      if (!unchanged() || viewer !== cacheViewer) return withheld();
      if (r.status === 401 || r.status === 403) {
        for (const url of batch) {
          _evictBatchSignEntry(url); noteSignOutcome(url, 'denied'); result.set(url, url);
        }
        continue;
      }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      // Server returns { signed: { [url]: string | null }, ttlSeconds: number }
      const body = (await r.json()) as {
        signed?: Record<string, string | null>;
        ttlSeconds?: number;
      };
      // Use the server-reported TTL minus the safety buffer so the cache evicts
      // entries before the actual signed URL expires, preventing mid-session 403s.
      if (!unchanged() || viewer !== cacheViewer) return withheld();
      const cacheTtlMs = typeof body.ttlSeconds === 'number'
        ? Math.max(0, body.ttlSeconds - SIGN_TTL_SAFETY_BUFFER_S) * 1000
        : FALLBACK_CACHE_TTL_MS;
      const expiresAt = now + cacheTtlMs;
      for (const url of batch) {
        const cacheKey = url + transformSuffix;
        const signedUrl = body.signed?.[url] ?? null;
        noteSignOutcome(url, signedUrl ? 'signed' : 'denied');
        if (signedUrl) {
          if (cacheTtlMs > 0) _cacheSet(cacheKey, { url: signedUrl, expiresAt });
          result.set(url, signedUrl);
        } else {
          _evictBatchSignEntry(url);
          // null = unauthorized or unrecognized — fall back to original per-URL
          result.set(url, url);
        }
      }
    } catch {
      if (!unchanged() || viewer !== cacheViewer) return withheld();
      // Silently fall back: pass through the original URLs for this batch.
      // On 429 the caller already has the cached value; new URLs fall back.
      for (const url of batch) {
        if (!result.has(url)) result.set(url, url);
        noteSignOutcome(url, 'unreachable');
      }
    }
  }

  return result;
}

// ── Why the last sign attempt did not produce a URL (Media §39) ──────────────
//
// batchSignUrls hands back the ORIGINAL url both when the server refused it and
// when the server could not be reached, and every existing caller treats the two
// alike. The offline media cache must not: a copy cached on this device may be
// shown while the sign endpoint is UNREACHABLE, and must be deleted the moment
// the server DENIES it. This records which of the two the last attempt was.
// Appended at the tail so no line above moves.
const _lastOutcome = new Map<string, 'signed' | 'denied' | 'unreachable'>();
const MAX_OUTCOMES = 2000;
let cacheViewer: string | undefined;
onDiscoveryScopeChange(() => { _cache.clear(); _lastOutcome.clear(); cacheViewer = undefined; });

function noteSignOutcome(url: string, outcome: 'signed' | 'denied' | 'unreachable'): void {
  _lastOutcome.delete(url);
  if (_lastOutcome.size >= MAX_OUTCOMES) {
    const oldest = _lastOutcome.keys().next().value;
    if (oldest !== undefined) _lastOutcome.delete(oldest);
  }
  _lastOutcome.set(url, outcome);
}

/** The outcome of the last sign attempt for `url`, or null if it was never attempted (or was served from cache). */
export function lastSignOutcome(url: string): 'signed' | 'denied' | 'unreachable' | null {
  return _lastOutcome.get(url) ?? null;
}
import { isVideoRef } from './media/videoPosterRef.ts';
