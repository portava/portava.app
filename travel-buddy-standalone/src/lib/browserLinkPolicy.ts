import { toASCII } from 'tr46';
import { CANONICAL_APP_URL } from '../constants/canonicalUrl.ts';

/** A decision for an untrusted content link, including every browser redirect. */
export type BrowserLinkDecision =
  | { kind: 'web'; url: string; host: string; secure: boolean }
  | { kind: 'internal'; path: string; url: string }
  | { kind: 'external'; url: string }
  | { kind: 'blocked'; reason: string };

// These are deployment identities, not a suffix match or an environment-driven
// allowlist. See canonicalUrl.ts, deploymentConsistency.ts and app.json.
const CANONICAL_HOST = new URL(CANONICAL_APP_URL).hostname;
const APP_HOSTS = new Set([CANONICAL_HOST, `www.${CANONICAL_HOST}`, 'portava.replit.app']);
const UNSAFE_LITERAL = /[\s\u0000-\u001f\u007f-\u009f\\\u200b-\u200f\u202a-\u202e\u2060-\u206f]/;
const UNSAFE_DECODED = /[\u0000-\u001f\u007f-\u009f\\\u200b-\u200f\u202a-\u202e\u2060-\u206f]/;
const TOKEN = /^[a-zA-Z0-9_-]{1,256}$/;
const HANDLE = /^@?[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/;
const PHONE = /^\+?[0-9().-]+$/;

// Public share paths from shareAdapters.ts, canonicalMediaLink.ts and the
// passport/stamp/invite share helpers. Native singular aliases have screens too.
// A directory prefix alone must never authorize all of that directory's routes.
const ENTITY_ROUTES = new Set([
  'post', 'posts', 'trip', 'trips', 'event', 'place', 'memory', 'stamp', 'gems',
  'shared-moments', 'buddy', 'plan', 'media-viewer', 'invite',
]);
const RESERVED_SEGMENTS: Readonly<Record<string, ReadonlySet<string>>> = {
  trip: new Set(['new', 'edit', 'chat', 'join-requests']),
  memory: new Set(['new', 'edit', 'search', 'saved', 'chapters', 'timeline', 'location', 'place-history', 'people-history']),
  gems: new Set(['submit', 'guide', 'become-guide', 'bookmark-preview', 'share-icon-preview']),
  passport: new Set(['event', 'country', 'my-world', 'share', 'plans', 'recaps', 'yearbook', 'travel-identity', 'availability', 'remembers', 'shared-context', 'trust', 'journeys']),
};

function blocked(reason: string): BrowserLinkDecision {
  return { kind: 'blocked', reason };
}

function validHost(hostname: string): boolean {
  // URL already validates bracketed IPv6. HTTP domain names reach this check
  // only after the scoped UTS #46 conversion below.
  if (hostname.startsWith('[') && hostname.endsWith(']')) return true;
  const domain = hostname.endsWith('.') ? hostname.slice(0, -1) : hostname;
  return domain.length > 0 && domain.length <= 253 && domain.split('.').every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

function normalizedHttpHostname(hostname: string): string | null {
  if (hostname.startsWith('[') && hostname.endsWith(']')) return hostname.toLowerCase();
  // An explicit DNS root dot is valid, but it must remain visible and cannot
  // turn an app-domain spelling into an exact trusted host. UTS #46 recognizes
  // these equivalent dot separators; validate the labels without the root dot.
  const rootDot = /[.\u3002\uff0e\uff61]$/.test(hostname);
  try {
    const ascii = toASCII(rootDot ? hostname.slice(0, -1) : hostname, {
      checkHyphens: true,
      checkBidi: true,
      checkJoiners: true,
      useSTD3ASCIIRules: true,
      verifyDNSLength: true,
      processingOption: 'nontransitional',
    });
    return ascii ? `${ascii.toLowerCase()}${rootDot ? '.' : ''}` : null;
  } catch {
    return null;
  }
}

function validPhone(value: string): boolean {
  return PHONE.test(value) && /[0-9]/.test(value);
}

function validAddresses(value: string): boolean {
  return value.split(',').every(address => {
    const parts = address.split('@');
    return parts.length === 2 && /^[a-zA-Z0-9.!$%&'*+\-=_^`{|}~]+$/.test(parts[0])
      && validHost(parts[1]) && parts[1].includes('.');
  });
}

/** Restrict OS handoffs to a dialer, mail composer, or SMS composer. */
function communicationLink(url: URL): BrowserLinkDecision {
  if (url.host || url.hash) return blocked('This contact link is not valid.');
  const value = decodeURIComponent(url.pathname);
  const params = url.searchParams;
  if (url.protocol === 'tel:') {
    const [number, extension, ...extra] = value.split(';');
    if (url.search || extra.length || !validPhone(number)
      || (extension !== undefined && !/^ext=[0-9]+$/.test(extension))) {
      return blocked('This phone link is not valid.');
    }
  } else if (url.protocol === 'sms:') {
    if (!value.split(',').every(validPhone)) return blocked('This message link is not valid.');
    for (const key of params.keys()) {
      if (key !== 'body' || params.getAll(key).length !== 1) return blocked('This message link is not valid.');
    }
  } else {
    if (!validAddresses(value)) return blocked('This email link is not valid.');
    for (const key of params.keys()) {
      if (!['subject', 'body', 'cc', 'bcc'].includes(key) || params.getAll(key).length !== 1
        || ((key === 'cc' || key === 'bcc') && !validAddresses(params.get(key) ?? ''))) {
        return blocked('This email link is not valid.');
      }
    }
  }
  return { kind: 'external', url: url.toString() };
}

function isAuthPath(pathname: string): boolean {
  const path = decodeURIComponent(pathname).toLowerCase();
  return /^\/(?:\(auth\)|auth|sign-in|update-password|account-access|onboarding)(?:\/|$)/.test(path);
}

/** Return only a public native destination, with its documented share params. */
function publicAppPath(pathname: string, params: URLSearchParams): string | null {
  const parts = pathname.replace(/\/$/, '').split('/');
  if (parts[0] !== '') return null;
  const family = parts[1];
  let path: string;
  const allowedParams: string[] = [];
  if (parts.length === 4 && family === 'passport' && parts[2] === 'event') {
    const token = decodeURIComponent(parts[3]);
    if (!TOKEN.test(token)) return null;
    path = `/passport/event/${encodeURIComponent(token)}`;
  } else if (parts.length === 3) {
    if (family !== 'u' && family !== 'passport' && !ENTITY_ROUTES.has(family)) return null;
    const id = decodeURIComponent(parts[2]);
    if (RESERVED_SEGMENTS[family]?.has(id.toLowerCase())) return null;
    if (family === 'u' || family === 'passport') {
      if (!HANDLE.test(id)) return null;
      path = `/${family}/${id}`;
      allowedParams.push('stamp', 'via');
    } else {
      if (!TOKEN.test(id)) return null;
      path = `/${family}/${encodeURIComponent(id)}`;
      if (family === 'event') allowedParams.push('share');
    }
  } else {
    return null;
  }

  // Do not let query keys overwrite a path's id/username or introduce a redirect.
  // Unrelated tracking parameters and fragments do not enter the native router.
  const query = new URLSearchParams();
  for (const key of allowedParams) {
    if (!params.has(key)) continue;
    const value = params.get(key) ?? '';
    if (params.getAll(key).length !== 1 || (key === 'via' ? value !== 'qr' : !TOKEN.test(value))) return null;
    query.set(key, value);
  }
  const queryString = query.toString();
  return queryString ? `${path}?${queryString}` : path;
}

/**
 * Validate before loading, navigating, or handing a link to Linking.openURL.
 * Only an explicit `www.` prefix gets an inferred HTTPS scheme. Bare domains,
 * relative URLs and parser-repaired schemes are refused. Call this again for
 * every redirect: approving an HTTPS starting URL never approves its targets.
 *
 * Authentication URLs are deliberately refused here. Existing auth sessions
 * and the root recovery handler remain the only owners of those callbacks.
 */
export function classifyBrowserLink(raw: string): BrowserLinkDecision {
  if (typeof raw !== 'string' || !raw) return blocked('This link is empty.');
  if (UNSAFE_LITERAL.test(raw)) return blocked('This link contains unsupported characters.');
  let decoded: string;
  try { decoded = decodeURIComponent(raw); } catch { return blocked('This link has invalid URL encoding.'); }
  if (UNSAFE_DECODED.test(decoded)) return blocked('This link contains unsupported characters.');

  if (/^www\.(?:[/?#]|$)/i.test(raw)) return blocked('This website address is not valid.');
  const candidate = /^www\./i.test(raw) ? `https://${raw}` : raw;
  let url: URL;
  try { url = new URL(candidate); } catch { return blocked('This link is not a valid URL.'); }
  if (url.username || url.password) return blocked('Links containing sign-in credentials cannot be opened.');

  if (url.protocol === 'tel:' || url.protocol === 'mailto:' || url.protocol === 'sms:') {
    return communicationLink(url);
  }

  if (url.protocol === 'travelbuddy:') {
    // The public tour's explicit home button uses the ordinary session gate.
    // No authority, query, fragment or URL parser repair is accepted here.
    if (candidate === 'travelbuddy:///') return { kind: 'internal', path: '/', url: candidate };
    const nativeAuthority = /^travelbuddy:\/\/([^/?#]*)/i.exec(candidate)?.[1];
    if (nativeAuthority === undefined || /[@%]/.test(nativeAuthority) || url.port) return blocked('This app link is not valid.');
    const originalPath = candidate.replace(/^travelbuddy:\/\//i, '').split(/[?#]/, 1)[0];
    if (originalPath.split('/').some(segment => ['.', '..'].includes(decodeURIComponent(segment)))) {
      return blocked('This app link contains an unsupported path.');
    }
    const path = `${url.hostname ? `/${url.hostname}` : ''}${url.pathname}`;
    if (isAuthPath(path)) return blocked('Open this sign-in link through the dedicated account flow.');
    const internalPath = publicAppPath(path, url.searchParams);
    return internalPath ? { kind: 'internal', path: internalPath, url: url.toString() }
      : blocked('This app destination is not supported by the browser.');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') return blocked('This type of link cannot be opened.');
  const authority = /^https?:\/\/([^/?#]+)/i.exec(candidate)?.[1];
  if (!authority || /[@%]/.test(authority)) return blocked('This website address is not valid.');
  const inputHost = authority.replace(/:[0-9]+$/, '');
  const rawHost = inputHost.toLowerCase();
  const rawASCII = /^[\u0000-\u007f]+$/.test(inputHost);
  // Expo SDK54's URL implementation omits IDNA conversion. Use the same strict
  // UTS #46 conversion on all runtimes, and load/display the resulting host.
  const hostname = normalizedHttpHostname(url.hostname);
  if (!hostname || !validHost(hostname)) return blocked('This website address is not valid.');
  url.hostname = hostname;
  const trustedHost = rawASCII && APP_HOSTS.has(hostname) && rawHost === hostname;
  // Otherwise a fullwidth app-domain spelling could normalize into a trusted
  // URL and be promoted to native navigation when the WebView checks it again.
  if (APP_HOSTS.has(hostname) && !trustedHost) return blocked('This app website address is not valid.');
  // A URL parser removes dot segments. Refuse them before that repair can turn
  // a different supplied path into an allowlisted native destination.
  const originalPath = candidate.slice(candidate.indexOf('://') + 3 + authority.length).split(/[?#]/, 1)[0];
  if (originalPath.split('/').some(segment => ['.', '..'].includes(decodeURIComponent(segment)))) {
    return blocked('This link contains an unsupported path.');
  }
  if (trustedHost && isAuthPath(url.pathname)) return blocked('Open this sign-in link through the dedicated account flow.');
  if (trustedHost && url.protocol === 'https:' && !url.port) {
    const path = publicAppPath(url.pathname, url.searchParams);
    if (path) return { kind: 'internal', path, url: url.toString() };
  }
  return { kind: 'web', url: url.toString(), host: url.host, secure: url.protocol === 'https:' };
}

/** A validated ASCII/IDN host (with a non-default port); never echoes raw input. */
export function browserDisplayHost(raw: string): string {
  const link = classifyBrowserLink(raw);
  if (link.kind === 'web') return link.host;
  if (link.kind === 'internal' && /^https:\/\//i.test(link.url)) return new URL(link.url).host;
  return '';
}

/** URL-extension hint only; Content-Disposition downloads also need native handling. */
export function isBrowserDownloadUrl(raw: string): boolean {
  const link = classifyBrowserLink(raw);
  if (link.kind !== 'web') return false;
  const path = decodeURIComponent(new URL(link.url).pathname);
  return /\.(?:pdf|zip|rar|7z|tar|gz|bz2|xz|docx?|xlsx?|pptx?|csv|rtf|epub|ics|apk|dmg|exe)$/i.test(path);
}
