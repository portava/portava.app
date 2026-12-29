/**
 * googlePhotoLookup — server-proxied Google Places (New) photo lookup.
 *
 * Second link in the Discovery place-photo fallback chain, after Foursquare
 * (fsqPhotoLookup.ts) comes up empty. Calls the api-server's
 * GET /api/places/photo route, which holds the GOOGLE_MAPS_API_KEY
 * server-side. A photo, and the answer that a place has none, are kept in
 * memory for 24 h; a lookup that failed is asked again sooner (photoMissKeptMs).
 *
 * Failures are silent — callers fall back to category artwork. Never throws.
 */
import { reportPhotoLookupResult, photoMissKeptMs, PHOTO_KEEP_MS } from './photoProviderOutage.ts';
import { placePhotoUrl } from '../lib/placePhotoUrl.ts';
import { requestDeadline } from '../lib/requestDeadline.ts';

const apiBase = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

/** The server gives its providers up to 7.5 s; ending sooner would drop an answer that was already paid for. */
const LOOKUP_DEADLINE_MS = 9_000;

interface CacheEntry { url: string | null; ts: number; keepMs: number }
const photoCache = new Map<string, CacheEntry>();

/**
 * In-flight dedup: if two callers request the same venue concurrently both
 * miss the empty cache before either one populates it. Instead of firing two
 * Google Places requests, the second caller joins the first caller's Promise.
 * The entry is deleted once the request settles so the resolved value is
 * picked up from photoCache on any subsequent call.
 */
const inFlightPhotos = new Map<string, Promise<string | null>>();

function cacheKey(name: string, lat: number | null, lng: number | null, placeKey?: string | null): string {
  const n = name.toLowerCase().trim().replace(/\s+/g, ' ');
  // Exact anchors and source identities keep adjacent same-name branches separate.
  return JSON.stringify([n, lat, lng, placeKey ?? null]);
}

/**
 * Look up a real photo for a place via Google Places (New), proxied through
 * the api-server. Returns a photo URL, or null when unavailable (missing
 * key, API not enabled on the Google Cloud project, no photo found, or a
 * network failure) — the caller then shows category-appropriate artwork.
 */
export async function lookupGooglePhoto(
  name: string,
  lat: number | null | undefined,
  lng: number | null | undefined,
  placeKey?: string | null,
): Promise<string | null> {
  if (!name.trim()) return null;

  const resolvedLat = lat ?? null;
  const resolvedLng = lng ?? null;
  const cKey = cacheKey(name, resolvedLat, resolvedLng, placeKey);

  const cached = photoCache.get(cKey);
  if (cached && Date.now() - cached.ts < cached.keepMs) return cached.url;

  // Return the existing in-flight promise so concurrent callers for the same
  // venue share one fetch instead of double-billing the API quota.
  const existing = inFlightPhotos.get(cKey);
  if (existing) return existing;

  const missed = (reason: string | null | undefined): null => {
    reportPhotoLookupResult('google', reason);
    photoCache.set(cKey, { url: null, ts: Date.now(), keepMs: photoMissKeptMs(reason) });
    return null;
  };

  const request = (async (): Promise<string | null> => {
    const deadline = requestDeadline(LOOKUP_DEADLINE_MS);
    try {
      const params = new URLSearchParams({ name: name.trim() });
      if (resolvedLat != null && resolvedLng != null) {
        params.set('lat', String(resolvedLat));
        params.set('lng', String(resolvedLng));
      }
      // Identifies the place so the server can store the resolved photo. What
      // gets stored for Google is the photo REFERENCE, never the media URL —
      // that URL carries the API key. Optional: without it, nothing persists
      // and the route behaves exactly as before.
      if (placeKey) params.set('placeKey', placeKey);

      const base = apiBase();
      const res = await deadline.wait(() => fetch(`${base}/api/places/photo?${params}`, { signal: deadline.signal }));

      if (!res.ok) {
        // The proxy itself is unreachable or erroring. That is an outage, not
        // evidence this place has no photo.
        return missed('proxy_http_error');
      }

      const body = (await deadline.wait(() => res.json())) as { photoUrl?: string | null; reason?: string | null };
      const photoUrl = placePhotoUrl(body.photoUrl, base);
      // SERVICE_DISABLED arrives here as `google_places_api_new_service_disabled`.
      // Discarding it is what let a project-wide disabled API look like a run
      // of places that happen to have no pictures.
      if (!photoUrl) return missed(body.reason);
      photoCache.set(cKey, { url: photoUrl, ts: Date.now(), keepMs: PHOTO_KEEP_MS });
      return photoUrl;
    } catch {
      return missed('proxy_unreachable');
    } finally {
      deadline.dispose();
      inFlightPhotos.delete(cKey);
    }
  })();

  inFlightPhotos.set(cKey, request);
  return request;
}
