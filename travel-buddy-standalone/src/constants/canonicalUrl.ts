/**
 * canonicalUrl — the single source of truth for the origin of every shareable
 * link the app emits.
 *
 * ## Why this file exists
 *
 * Before 2026-08-07 there were seven independent URL builders: five hardcoded
 * `https://travelbuddy.app` inline, and two more (passportShareUtils,
 * stampShareUtils) each carried their own copy of an env-resolution helper with
 * `travelbuddy.app` as the fallback.
 *
 * `travelbuddy.app` is not ours. It resolves to an AWS host that 302-redirects
 * to a domain brokerage listing (`fortune.domains/name/TravelBuddy.app`), so
 * every link the app has ever shared pointed at a for-sale page. It is also
 * absent from the production CORS allowlist, which is a single value:
 * `ALLOWED_ORIGINS = "https://portava.replit.app"` (.replit [userenv.production]).
 *
 * ## Why rumazi.com
 *
 * It is the public domain, and the only one whose links the installed app
 * claims, per this tree's own configuration:
 *
 *   - app.json  ios.associatedDomains = ["applinks:rumazi.com"]
 *   - app.json  android.intentFilters autoVerify=true for
 *               https://rumazi.com/passport and /u
 *   - app.json  expo-router plugin origin https://rumazi.com/
 *   - eas.json  EXPO_PUBLIC_WEB_ORIGIN of the production and preview profiles
 *
 * It is not the API: eas.json and .replit name the Render service for that. The
 * website has to pass the share pages on to it. The beta profiles share links
 * under their own server, which alone knows what they point at.
 *
 * ## Resolution order
 *
 * Resolved at call time, not module-eval time, so tests can vary the env.
 * (In release builds Expo statically inlines `process.env.EXPO_PUBLIC_*`, so
 * the branch collapses to a literal anyway.)
 *
 *   1. EXPO_PUBLIC_WEB_ORIGIN            — explicit override; the documented input
 *   2. origin of EXPO_PUBLIC_API_BASE_URL — same host serves the API and the
 *                                           share landing pages
 *   3. CANONICAL_APP_URL                  — pinned default below
 *
 * ## The rule
 *
 * No web-origin literal belongs anywhere else in this tree. Build links with
 * `canonicalUrl('/posts/123')`. The `travelbuddy://` deep-link scheme is a
 * separate concern (app.json `scheme`) and is unaffected by this module.
 */

/** Pinned canonical origin. The only web-domain literal in the tree. */
export const CANONICAL_APP_URL = 'https://rumazi.com';
/** What builds shared under until October 2026. Read in links that were sent then, never written into a new one. */
const EARLIER_APP_URL = 'https://portava.replit.app';

function stripTrailingSlash(origin: string): string {
  return origin.replace(/\/+$/, '');
}

/**
 * The origin to use for shareable links right now.
 *
 * Always returns a usable origin with no trailing slash — never an empty
 * string, so callers never need their own `|| 'https://…'` fallback.
 */
export function canonicalOrigin(): string {
  const explicit = (process.env.EXPO_PUBLIC_WEB_ORIGIN ?? '').trim();
  if (explicit) return stripTrailingSlash(explicit);

  const apiBase = (process.env.EXPO_PUBLIC_API_BASE_URL ?? '').trim();
  if (apiBase) {
    try {
      return stripTrailingSlash(new URL(apiBase).origin);
    } catch {
      // Malformed API base — fall through to the pinned default.
    }
  }

  return CANONICAL_APP_URL;
}

/**
 * Whether a link's origin is the app's own. Links that were sent before keep the origin of their time: the public
 * domain, or the API's host while that served the share pages.
 */
export function isAppOrigin(origin: string): boolean {
  const own = [canonicalOrigin(), CANONICAL_APP_URL, CANONICAL_APP_URL.replace('://', '://www.'), EARLIER_APP_URL, (process.env.EXPO_PUBLIC_API_BASE_URL ?? '').trim()];
  return own.some((address) => { try { return new URL(address).origin === origin; } catch { return false; } });
}

/**
 * Build an absolute shareable URL from an app-relative path.
 *
 *   canonicalUrl('/posts/abc')  → 'https://rumazi.com/posts/abc'
 *   canonicalUrl('posts/abc')   → 'https://rumazi.com/posts/abc'
 *
 * Callers are responsible for encoding their own path segments.
 */
export function canonicalUrl(path: string): string {
  if (!path) return canonicalOrigin();
  return `${canonicalOrigin()}${path.startsWith('/') ? path : `/${path}`}`;
}
