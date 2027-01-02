/**
 * mediaUrl — client-side signed-URL hydration layer (SEC-02 gate).
 *
 * Wraps batchSignUrls so that every rendering surface can resolve
 * `post-media` and `profile-media` URLs through the sign endpoint before
 * they are bound to an <Image source>.
 *
 * Both buckets are PRIVATE, so this is not an optimisation — it is the only
 * way media renders at all. Upload endpoints return a bare `<bucket>/<path>`
 * reference and older rows hold full public URLs into those same private
 * buckets; neither form loads in an <Image>. Both are accepted by the sign
 * endpoint (see api-server lib/mediaUrl.ts appStorageUrlInfo) and both come
 * back as self-authenticating signed URLs.
 *
 * A surface that binds a URL without going through here renders blank.
 *
 * Exports:
 *   PRIVATE_BUCKETS           — the two buckets going private
 *   hydrateMediaUrls(urls)    — async: resolve a list of URLs to signed
 *                               URLs (or null for server-rejected entries)
 *   useHydratedMedia(urls)    — React hook wrapping hydrateMediaUrls;
 *                               returns { resolved, loading }
 */

import { useState, useEffect, useMemo } from 'react';
import { batchSignUrls, lastSignOutcome, signerRefused } from '../lib/batchSignMedia.ts';
import { mediaSigningReference } from './playbackUri.ts';
import { useMediaScopeKey } from '../hooks/useMediaScopeKey.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from './discoveryViewerScope.ts';
import { resolveMediaRequestSources, type MediaRequestSource } from './mediaRequestSource.ts';

/** The two Supabase storage buckets that are private. */
export const PRIVATE_BUCKETS: string[] = [...PRIVATE_MEDIA_BUCKETS]; // the list lives in ./playbackUri.ts (2026-10-24) so a player can ask without importing the sign client

// The bucket rule moved to ./playbackUri.ts storageBucketOf (2026-10-24): ONE copy, importable by players
// without the sign client. extractBucket below delegates to it.

/**
 * Extract the storage bucket from a URL or bare storage path.
 *
 * Accepts two formats:
 *   1. Supabase public URL: `https://…/storage/v1/object/public/<bucket>/…`
 *   2. Bare storage path: `<bucket>/<path>` — returned by upload endpoints
 *      after the bucket-privacy migration (no URL scheme, bucket name first).
 *
 * Returns null for anything that doesn't match either format.
 */
function extractBucket(url: string): string | null {
  return storageBucketOf(url);
  // Format 1: full Supabase public URL — `…/storage/v1/object/public/<bucket>/…`
  // Format 2: bare storage path "bucket/path" — no scheme, no double-slash
  // (both are implemented once, in ./playbackUri.ts)
  //
  //
  //
  //
  //
}

/**
 * Resolve a list of URLs through the signed-URL layer.
 *
 * - Private-bucket URLs (`post-media`, `profile-media`) are forwarded to
 *   `batchSignUrls`.  If the server returns `null` for a URL (unauthorized /
 *   unrecognised), the result entry is `null` — the caller must show the
 *   designed fallback.
 * - Non-private-bucket URLs and non-storage URLs are returned unchanged.
 *
 * @param transform  Optional image-transform options forwarded to the sign
 *   endpoint.  When supplied, the server generates a `/render/image/sign/` URL
 *   that Supabase resizes on the fly — the only supported resize path for
 *   private-bucket media.
 */
export async function hydrateMediaUrls(
  urls: string[],
  transform?: { width?: number; quality?: number },
): Promise<Record<string, string | null>> {
  const result: Record<string, string | null> = {};
  if (urls.length === 0) return result;

  // Partition into private-bucket vs. pass-through
  const privateBucketUrls: string[] = [];
  for (const url of urls) {
    const bucket = extractBucket(url);
    if (bucket && PRIVATE_BUCKETS.includes(bucket)) {
      privateBucketUrls.push(url);
    } else {
      result[url] = url; // non-private-bucket or non-storage: pass through unchanged
    }
  }

  if (privateBucketUrls.length === 0) return result;

  // Call batchSignUrls (handles chunking ≤50 per request + LRU cache).
  // batchSignUrls returns the original URL when the server returns null or on
  // error; compare to detect those cases and surface them as null to the caller.
  const scope = currentDiscoveryScope();
  const refs = privateBucketUrls.map(mediaSigningReference);
  const signed = await batchSignUrls([...new Set(refs)], transform);
  for (const url of privateBucketUrls) {
    const ref = mediaSigningReference(url);
    const signedUrl = signed.get(ref);
    // An unchanged ref means the signer refused or could not be reached.
    result[url] = signedUrl && signedUrl !== ref ? signedUrl : null;
  }

  if (!isCurrentDiscoveryScope(scope)) {
    for (const url of privateBucketUrls) result[url] = null;
    return result;
  }
  const unsigned = privateBucketUrls.filter((u) => result[u] === null);
  if (unsigned.length > 0) await applyOfflineCopies(unsigned, result);
  if (!isCurrentDiscoveryScope(scope)) for (const url of privateBucketUrls) result[url] = null;

  return result;
}

/**
 * §39 offline / degraded mode, at the one place every surface resolves media.
 *
 * For a private reference that did NOT come back signed, the reason decides:
 *   • the sign endpoint was UNREACHABLE → the copy the offline media cache
 *     stored for this account (services/media/mediaCache.ts), if any, is
 *     served as a local file — a picture from when it was last authorized,
 *     labelled "Cached · updated …" by the surface that shows its projection;
 *   • the server DENIED it → whatever the cache holds of it is deleted now. A
 *     device copy never outlives a refusal the device has been told about.
 * Anything else (never attempted, no session) resolves to null exactly as
 * before. Never throws: a cache that cannot answer is a cache miss.
 */
async function applyOfflineCopies(refs: string[], result: Record<string, string | null>): Promise<void> {
  try {
    const { getMediaCache } = await import('./media/mediaCache.ts');
    const cache = await getMediaCache();
    for (const ref of refs) {
      const storageRef = mediaSigningReference(ref);
      const outcome = lastSignOutcome(storageRef);
      if (outcome === 'unreachable') {
        result[ref] = await cache.localFileFor(storageRef);
      } else if (outcome === 'denied') {
        void cache.forgetRef(storageRef);
      }
    }
  } catch {
    // no cache available — the refs stay null, the designed fallback
  }
}

/** True for a reference into one of the PRIVATE buckets (it must be signed to load). */
export function isPrivateMediaRef(url: string): boolean {
  return isPrivateMediaRefOf(url); // ./playbackUri.ts — the one rule
  //
}

// A page of sibling images mounts in one turn. Share only that turn's
// single-ref lookups. The signer still owns verification, chunking, expiry
// and retries. Never join a request already on the wire.
type HydrationBatch = {
  refs: Set<string>;
  result: Promise<Record<string, string | null>>;
};
const pendingTiles = new Map<string, HydrationBatch>();

function hydrateMountedMedia(
  refs: string[],
  transform?: { width?: number; quality?: number },
): Promise<Record<string, string | null>> {
  const uri = refs[0];
  if (refs.length !== 1 || !uri || !isPrivateMediaRef(uri)) {
    return hydrateMediaUrls(refs, transform);
  }
  const scope = currentDiscoveryScope();
  // The epoch changes on account, audience and consent changes.
  const key = `${scope.epoch}:${transform?.width ?? ''}:${transform?.quality ?? ''}`;
  let batch = pendingTiles.get(key);
  if (!batch) {
    const members = new Set<string>();
    const result = Promise.resolve().then(() => {
      pendingTiles.delete(key);
      if (!isCurrentDiscoveryScope(scope)) return {};
      return hydrateMediaUrls([...members], transform);
    });
    batch = { refs: members, result };
    pendingTiles.set(key, batch);
  }
  batch.refs.add(uri);
  return batch.result.then(
    answers => ({ [uri]: isCurrentDiscoveryScope(scope) ? answers[uri] ?? null : null }),
    () => ({ [uri]: null }),
  );
}

/**
 * React hook that resolves a URL list through the signed-URL layer.
 *
 * - Deduplicates the URL list.
 * - Rechecks when the unique references, audience or transform change.
 * - Returns `{ resolved, loading }`:
 *     resolved  — Record<originalUrl, signedUrl | null>
 *     loading   — true while the first async call is in-flight
 *     waiting   — true for a null that is not final: the signer gave no
 *                 answer about the picture, or there was no token to ask with
 *
 * @param transform Optional size and quality for the authorized image request.
 * @param heldScopeKey An earlier key of the same scope, from a caller that keeps
 *   its answer through a credential refresh (hooks/useSizedMedia.ts).
 */
export function useHydratedMedia(
  urls: (string | null | undefined)[],
  transform?: { width?: number; quality?: number },
  heldScopeKey?: string,
): { resolved: Record<string, string | null>; sources: Record<string, MediaRequestSource | null>; waiting: Record<string, boolean>; loading: boolean } {
  const currentScopeKey = useMediaScopeKey();
  const scopeKey = heldScopeKey ?? currentScopeKey;
  const [answer, setAnswer] = useState<{ key: string; resolved: Record<string, string | null>; sources: Record<string, MediaRequestSource | null>; waiting: Record<string, boolean> } | null>(null);

  // Build a stable string key from the SORTED unique non-null URLs so the
  // effect only re-fires when the content changes, not on every render.
  const stableKey = useMemo(() => {
    const unique = [...new Set(urls.filter((u): u is string => !!u))].sort();
    return unique.join('\0');
  }, [urls]); // eslint-disable-line react-hooks/exhaustive-deps

  // Capture transform options at hook definition time.  They are expected to
  // be a stable literal (e.g. `{ width: 400, quality: 80 }`) at each call
  // site, so no useMemo is needed.
  const transformRef = useMemo(
    () => transform,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [transform?.width, transform?.quality],
  );
  const requestKey = JSON.stringify([scopeKey, stableKey, transformRef]);

  useEffect(() => {
    // Reconstruct the URL list from the stable key (avoids stale-closure issues).
    const unique = stableKey ? stableKey.split('\0') : [];
    if (unique.length === 0) {
      return;
    }

    let cancelled = false;
    hydrateMountedMedia(unique, transformRef).then(async (result) => {
      const sources = await resolveMediaRequestSources(result);
      if (!cancelled) {
        setAnswer({ key: requestKey, resolved: Object.fromEntries(Object.entries(sources).map(([key, source]) => [key, source?.uri ?? null])), sources,
          waiting: Object.fromEntries(Object.keys(sources).filter(key => !sources[key]).map(key => [key, mayStillBeSigned(key)])) });
      }
    }).catch(() => {
      if (!cancelled) setAnswer({ key: requestKey, resolved: Object.fromEntries(unique.map(uri => [uri, null])), sources: {}, waiting: {} });
    });
    return () => {
      cancelled = true;
    };
  }, [stableKey, transformRef, requestKey]);

  // Do not expose the previous viewer/source for even one render while the
  // effect starts a new permission check.
  return { resolved: answer?.key === requestKey ? answer.resolved : EMPTY_HYDRATED_MEDIA,
    sources: answer?.key === requestKey ? answer.sources : EMPTY_MEDIA_SOURCES,
    waiting: answer?.key === requestKey ? answer.waiting : NOTHING_WAITING,
    loading: stableKey.length > 0 && answer?.key !== requestKey };
}
/** Is the missing address of `url` only missing for the moment? Always, but for a refusal of the picture itself: an anonymous scope can be a signed-in viewer whose token could not be refreshed (discoveryViewerScope.ts). */
function mayStillBeSigned(url: string): boolean {
  return isPrivateMediaRef(url) && !signerRefused(mediaSigningReference(url));
}
const NOTHING_WAITING: Record<string, boolean> = Object.freeze({});
const EMPTY_HYDRATED_MEDIA: Record<string, string | null> = Object.freeze({});
const EMPTY_MEDIA_SOURCES: Record<string, MediaRequestSource | null> = Object.freeze({});
import { PRIVATE_MEDIA_BUCKETS, storageBucketOf, isPrivateMediaRefOf } from './playbackUri.ts'; export { isLoadablePlaybackUri, playbackUriState, type PlaybackUriState } from './playbackUri.ts'; // 2026-10-24 video playback: the playback rule sits next to useHydratedMedia
