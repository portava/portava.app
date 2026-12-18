/**
 * featuredPermissionEntry — maps a tap on a Featured permission notice (in-app
 * toast, warm push, cold push) to the Activity Center, where the existing
 * decision card lives. The URL carries one opaque identifier and nothing else:
 * no post text, category or user details, and no authority. The Activity
 * Center re-reads the viewer's own notification before offering any action.
 *
 *   /notifications?featuredRequest=<notification id>   exact notice
 *   /notifications?featuredPost=<post id>              legacy notice with no
 *                                                      notification id; the
 *                                                      screen refuses to guess
 *                                                      when it is not unique
 *
 * Ordinary post links are not touched. The shared route normalizer is not
 * changed; callers ask this module first.
 */

export const FEATURED_REQUEST_EVENT = 'featured.permission_request';

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
// The marker the server template builds. Only this exact shape is a Featured entry.
const LEGACY_MARKER = /^\/post\/([A-Za-z0-9_-]{1,128})\?featured_permission=1$/;

export interface FeaturedEntrySource {
  eventType?: unknown;
  /** The notification row id. Push data names it notificationId. */
  id?: unknown;
  notificationId?: unknown;
  actionUrl?: unknown;
}

export function legacyFeaturedPostId(actionUrl: unknown): string | null {
  return typeof actionUrl === 'string' ? LEGACY_MARKER.exec(actionUrl.trim())?.[1] ?? null : null;
}

/** Returns the Activity Center route for a Featured permission tap, or null for any other notice. */
export function featuredEntryRoute(source: FeaturedEntrySource | null | undefined): string | null {
  if (!source) return null;
  const { eventType, actionUrl } = source;
  const marked = legacyFeaturedPostId(actionUrl);
  if (eventType !== FEATURED_REQUEST_EVENT && marked === null) return null;
  // A malformed canonical field must not fall through to another destination.
  if (actionUrl != null && typeof actionUrl !== 'string') return null;
  const id = typeof source.notificationId === 'string' ? source.notificationId
    : typeof source.id === 'string' ? source.id : null;
  if (id !== null && SAFE_ID.test(id)) return `/notifications?featuredRequest=${encodeURIComponent(id)}`;
  const post = marked ?? (typeof actionUrl === 'string' ? /^\/post\/([A-Za-z0-9_-]{1,128})(?:\?|$)/.exec(actionUrl.trim())?.[1] ?? null : null);
  return post ? `/notifications?featuredPost=${encodeURIComponent(post)}` : null;
}
