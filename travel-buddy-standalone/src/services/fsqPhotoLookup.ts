/**
 * fsqPhotoLookup — server-proxied Foursquare photo lookup for place cards.
 *
 * Calls the api-server's GET /api/places/fsq-photo route, which holds the
 * FOURSQUARE_API_KEY server-side and proxies the Foursquare Places API
 * call. Routing through the server avoids the CORS failure that occurs when
 * the browser calls Foursquare directly (Foursquare does not emit
 * Access-Control-Allow-Origin headers, so the preflight OPTIONS check is
 * blocked on the web build).
 *
 * Results are cached in memory (24 h TTL) so the same place is only fetched
 * once per app session. Failures are silent — callers fall back to
 * category artwork.
 *
 * ATTRIBUTION: any surface showing FSQ photos must display "Powered by
 * Foursquare" (FSQ API license requirement).
 */

import { reportPhotoLookupResult } from './photoProviderOutage.ts';
import { placePhotoUrl } from '../lib/placePhotoUrl.ts';
import { requestDeadline } from '../lib/requestDeadline.ts';

const apiBase = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

// Keep successful photos for the session. A provider outage during startup
// should only suppress immediate duplicate lookups, never the whole day.
const TTL_MS = 24 * 60 * 60 * 1000;

interface CacheEntry { url: string | null; ts: number }
const photoCache = new Map<string, CacheEntry>();

/**
 * In-flight dedup: if two callers request the same venue concurrently both
 * miss the empty cache before either one populates it. Instead of firing two
 * proxy requests, the second caller joins the first caller's Promise.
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
 * Returns true when `url` is served from a Foursquare photo CDN.
 * Use this to decide whether to render "Powered by Foursquare" attribution
 * next to a displayed image (required by FSQ API terms).
 */
export function isFoursquarePhotoUrl(url: string): boolean {
  return url.includes('4sqi.net') || url.includes('foursquare.com/img');
}

/**
 * Look up the primary Foursquare photo for a place by name + coordinates,
 * via the api-server proxy. Returns a photo URL string, or null when
 * unavailable. Never throws.
 */
export async function lookupFsqPhoto(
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
  if (cached && Date.now() - cached.ts < (cached.url ? TTL_MS : 30_000)) return cached.url;

  // Return the existing in-flight promise so concurrent callers for the same
  // venue share one proxy request instead of double-billing the API quota.
  const existing = inFlightPhotos.get(cKey);
  if (existing) return existing;

  const request = (async (): Promise<string | null> => {
    const deadline = requestDeadline(8_000);
    try {
      const params = new URLSearchParams({ name: name.trim() });
      if (resolvedLat != null && resolvedLng != null) {
        params.set('lat', String(resolvedLat));
        params.set('lng', String(resolvedLng));
      }
      // Identifies the place so the server can serve, and store, the canonical
      // resolved photo instead of every viewer re-paying the provider chain.
      // Optional on purpose: without it the route behaves exactly as before.
      if (placeKey) params.set('placeKey', placeKey);

      const base = apiBase();
      const res = await deadline.wait(() => fetch(`${base}/api/places/fsq-photo?${params}`, { signal: deadline.signal }));

      if (!res.ok) {
        // The proxy itself is unreachable or erroring. That is an outage, not
        // evidence this place has no photo.
        reportPhotoLookupResult('foursquare', 'proxy_http_error');
        photoCache.set(cKey, { url: null, ts: Date.now() });
        return null;
      }

      const body = (await deadline.wait(() => res.json())) as { photoUrl?: string | null; reason?: string | null };
      const photoUrl = placePhotoUrl(body.photoUrl, base);
      // The server computes `reason` on every failure path precisely so this
      // distinction survives. Reading only `photoUrl` is what made a dead
      // provider indistinguishable from a photoless place.
      if (!photoUrl) reportPhotoLookupResult('foursquare', body.reason);
      photoCache.set(cKey, { url: photoUrl, ts: Date.now() });
      return photoUrl;
    } catch {
      reportPhotoLookupResult('foursquare', 'proxy_unreachable');
      photoCache.set(cKey, { url: null, ts: Date.now() });
      return null;
    } finally {
      deadline.dispose();
      inFlightPhotos.delete(cKey);
    }
  })();

  inFlightPhotos.set(cKey, request);
  return request;
}
