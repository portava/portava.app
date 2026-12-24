/**
 * Every request to our own API says which language the app is in, so that what the server writes comes in it.
 *
 * About 390 places call fetch directly, so the header is added once, around the global fetch, before any of them
 * loads. The few requests that do not go through it add it themselves: the event streams and the assistant's
 * stream write the header, and uploads from a file use withApiLanguage().
 */
import { appLocale } from './core.ts';

const HEADER = 'Accept-Language';

/** How every address of our own API begins. Without a base address the page itself comes from the API's server. */
function ownApi(): string[] {
  const base = (process.env.EXPO_PUBLIC_API_BASE_URL ?? '').replace(/\/+$/, '');
  if (!base) {
    const page = typeof window === 'undefined' ? undefined : window.location?.origin;
    return page ? ['/api/', `${page}/api/`] : ['/api/'];
  }
  const starts = ['/api/', `${base}/`];
  // Some callers write the address with new URL(), which may spell the same host differently.
  try { starts.push(`${new URL(base).origin}/`); } catch { /* only as it is written */ }
  return starts;
}

/**
 * The headers for a request to this address: the same ones, and the language when it is our own API. Never changes
 * the caller's object, and leaves a language that the caller set itself.
 */
export function withApiLanguage(address: string, headers: Record<string, string>): Record<string, string>;
export function withApiLanguage(address: string, headers: HeadersInit | undefined): HeadersInit | undefined;
export function withApiLanguage(address: string, headers: HeadersInit | undefined): HeadersInit | undefined {
  if (!ownApi().some((start) => address.startsWith(start))) return headers;
  const language = appLocale();
  if (!headers) return { [HEADER]: language };
  if (headers instanceof Headers) {
    if (headers.has(HEADER)) return headers;
    const copy = new Headers(headers);
    copy.set(HEADER, language);
    return copy;
  }
  const names = Array.isArray(headers) ? headers.map(([name]) => name) : Object.keys(headers);
  if (names.some((name) => name?.toLowerCase() === HEADER.toLowerCase())) return headers;
  return Array.isArray(headers) ? [...headers, [HEADER, language]] : { ...headers, [HEADER]: language };
}

const INSTALLED = Symbol.for('portava.apiLanguage');
type Fetch = typeof fetch & { [INSTALLED]?: true };

/** For boot.ts. Everything but the one header, the answer included, stays what the caller and the phone made it. */
export function installApiLanguage(): void {
  const send = globalThis.fetch as Fetch | undefined;
  if (typeof send !== 'function' || send[INSTALLED]) return;
  const sendInLanguage = (...request: Parameters<typeof fetch>): ReturnType<typeof fetch> => {
    const [input, init] = request;
    // A Request object goes out as it was made.
    const address = typeof input === 'string' ? input : input instanceof URL ? input.href : null;
    const headers = address === null ? init?.headers : withApiLanguage(address, init?.headers);
    return headers === init?.headers ? send(...request) : send(input, { ...init, headers });
  };
  globalThis.fetch = Object.assign(sendInLanguage, send, { [INSTALLED]: true as const });
}
