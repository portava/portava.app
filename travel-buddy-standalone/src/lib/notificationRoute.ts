/**
 * notificationRoute — turns a notification's stored `actionUrl` into a path
 * this app has a screen for.
 *
 * Notification rows and push payloads carry the URL the server built when the
 * notification was created, and several server templates built paths no
 * screen answers, so a tap opened "This screen doesn't exist.":
 *
 *   /feed                       an @mention with no post id (old rows)
 *   /circle/<type>/<id>         every Find Your Circle notice, the safety
 *                               alert included; the screen is /circle-presence
 *   /airport/sessions/<id>      layover "head back" warnings and opportunity
 *                               notices; the dashboard is /layover/<id>
 *   /route-plan/<id>            the Compass "leave earlier" nudge; the screen
 *                               is /route/<id>
 *   /trip/<id>?show=payments    a Trail payment that outlived the trip or the
 *                               person's place on it. The trip may not open any
 *                               more; its payments do, on /trip-payments/<id>.
 *                               An app without that screen opens the trip.
 *
 * The server templates for the first, second and fourth now build the right
 * path; this mapping keeps rows already stored (and layover notices, whose
 * stored URL also keys the server's supersede check) opening the right screen.
 * A missing identifier interpolated into a stored ID route cannot open a detail screen.
 */

const CIRCLE = /^\/circle\/(trip|event)\/([^/?#]+)\/?$/;
const AIRPORT_SESSION = /^\/airport\/sessions\/([^/?#]+)\/?$/;
const TRIP_PAYMENTS = /^\/trip\/([a-zA-Z0-9-]+)\/?\?show=payments$/;
const ROUTE_PLAN = /^\/route-plan\/([^/?#]+)\/?$/;

const ID_ROOTS = new Set([
  '/trip', '/post', '/posts', '/messages', '/event', '/meetup', '/gems', '/stamp', '/safe-return',
  '/route', '/route-plan', '/airport/sessions', '/layover', '/circle/trip', '/circle/event',
  '/rent-a-buddy/booking', '/rent-a-buddy/bookings', '/rent-a-buddy/buddy',
  '/(rent-a-buddy)/booking', '/(rent-a-buddy)/bookings', '/(rent-a-buddy)/buddy',
]);

export function normalizeNotificationRoute(actionUrl: string | null | undefined): string | null {
  if (typeof actionUrl !== 'string') return null;
  const url = actionUrl.trim();
  const path = url.split(/[?#]/, 1)[0]!;
  if (!url.startsWith('/') || /^\/(?:\/|%2f)/i.test(path) || /[\\\x00-\x1f\x7f]/.test(url)
      || /(?:^|\/)\.{1,2}(?:\/|$)|%5c/i.test(decodeSafe(path)) || decodeSafe(path).includes('\\')) return null;

  // Missing template values can become literal "undefined" or "null".
  // Limit this check to ID fields. Names on profile routes may be real handles.
  const missing = /\/(?:undefined|null)\/?$/.exec(path);
  if (missing && ID_ROOTS.has(path.slice(0, missing.index))) return null;
  if (path === '/(tabs)/discovery' && /[?&]compassPlaceId=(?:undefined|null)(?:[&#]|$)/.test(url)) return null;

  if (url === '/feed' || url === '/feed/') return '/(tabs)';

  const circle = CIRCLE.exec(url);
  if (circle) {
    return `/circle-presence?contextType=${encodeURIComponent(circle[1])}&contextId=${encodeURIComponent(decodeSafe(circle[2]))}`;
  }

  const buddyBooking = /^\/rent-a-buddy\/bookings?\/([a-zA-Z0-9_-]+)\/?$/.exec(url);
  if (buddyBooking) return `/(rent-a-buddy)/booking/${buddyBooking[1]}`;

  const session = AIRPORT_SESSION.exec(url);
  if (session) return `/layover/${session[1]}`;

  const payments = TRIP_PAYMENTS.exec(url);
  if (payments) return `/trip-payments/${payments[1]}`;

  const plan = ROUTE_PLAN.exec(url);
  if (plan) return `/route/${plan[1]}`;

  return url;
}

function decodeSafe(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}
