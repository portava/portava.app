import { withServiceRequest, type ServiceResponse } from '../../services/serviceRequest.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
/**
 * TM-live (WP-11) — the one request helper every live decision surface uses.
 *
 * WHY A HELPER, AND WHY THESE FOUR STATES
 * =======================================
 * Every surface in this folder renders a server answer about the world (is it
 * busy, should I go, what changed) or about the viewer's own day. The rule they
 * share is DV-83's: a read that failed is never shown as an empty or complete
 * answer. So a call resolves to exactly one of:
 *
 *   ok          — the server answered 2xx with a body
 *   off         — nothing was asked: not configured here, not signed in, or the
 *                 server says the feature is disabled (`feature_disabled`)
 *   refused     — the server considered it and said no, with its status and code
 *   unavailable — the request failed or its fate is unknown (network, 5xx,
 *                 an unreadable body). Never merged with `refused`.
 *
 * Like `features/trips/shared/auth.ts`, this never imports `lib/supabase.ts`
 * at module load, so a test fakes only `fetch` (and sets a token source).
 */
type TokenSource = () => Promise<string | null>;

let _testToken: TokenSource | null = null;

/** Test seam: a token source to use instead of apiToken.ts; null restores. */
export function _setLiveTestToken(fn: TokenSource | null): void {
  _testToken = fn;
}

/** Same computation as lib/supabase.ts's isSupabaseConfigured, read at call time. */
export function isConfigured(): boolean {
  return Boolean(process.env.EXPO_PUBLIC_SUPABASE_URL && process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY);
}

export const apiBase = (): string => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

async function bearerToken(): Promise<string | null> {
  if (_testToken) return _testToken();
  const { freshToken } = await import('../../services/apiToken.ts');
  return freshToken();
}

export type LiveCall<T> =
  | { kind: 'ok'; status: number; body: T }
  | { kind: 'off'; reason: 'not_configured' | 'signed_out' | 'feature_disabled'; detail: string | null }
  | { kind: 'refused'; status: number; error: string; reason: string | null; detail: string | null; body: any }
  | { kind: 'unavailable'; status: number | null; detail: string; body?: any };

export async function liveRequest<T = any>(
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown,
): Promise<LiveCall<T>> {
  return withServiceRequest<LiveCall<T>>(async (request) => {
    if (!isConfigured() || !apiBase()) return { kind: 'off', reason: 'not_configured', detail: null };
    const token = await request.token(bearerToken);
    if (!token) return { kind: 'off', reason: 'signed_out', detail: null };
    let res: ServiceResponse;
    try {
      res = await request.fetch(`${apiBase()}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (e: any) {
      return { kind: 'unavailable', status: null, detail: String(e?.message ?? 'network error') };
    }
    const parsed: any = await res.json().catch(() => undefined);
    if (res.ok) {
      if (parsed === undefined || parsed === null || typeof parsed !== 'object') {
        return { kind: 'unavailable', status: res.status, detail: 'unreadable response' };
      }
      return { kind: 'ok', status: res.status, body: parsed as T };
    }
    const error = typeof parsed?.error === 'string' ? parsed.error : `http_${res.status}`;
    const detail = typeof parsed?.detail === 'string' ? parsed.detail : typeof parsed?.message === 'string' ? parsed.message : null;
    if (error === 'feature_disabled' || parsed?.reason === 'FEATURE_DISABLED') return { kind: 'off', reason: 'feature_disabled', detail };
    if (res.status >= 500 || res.status === 0) {
      const why = typeof parsed?.reason === 'string' ? parsed.reason : null;
      return { kind: 'unavailable', status: res.status, detail: why ? `${why}${detail ? ` — ${detail}` : ''}` : detail ?? error, body: parsed ?? null };
    }
    return { kind: 'refused', status: res.status, error, reason: typeof parsed?.reason === 'string' ? parsed.reason : null, detail, body: parsed ?? null };

  }).catch((e: unknown): LiveCall<T> => { return { kind: 'unavailable', status: null, detail: e instanceof Error ? e.message : 'Network error' }; });
}

/**
 * What the server itself adds for people, as sentences; '' when there is nothing. "… could not be read" only says once more
 * what the page says already, and "Canonical subject unavailable" is a note for a developer.
 */
export function serverAdds(call: { kind: string; detail?: string | null }): string {
  const own = errorCopy((call.detail ?? '').replace(/^\w+ — /, ''), '').trim(); // the code stays with the call, for whoever compares it
  const said = own.replace(/^[^.]* could(?: not|n't) be (?:read|loaded)(?: right now)?(?:\.\s*|$)/, '');
  if (!said || (call.kind === 'unavailable' && /^[^.]* (?:unavailable|refused)$/.test(said))) return '';
  return `${said}${/[.!?…]$/.test(said) ? '' : '.'}`;
}

/** What a surface says for a call that did not succeed: what is missing, that this is no "none", and the server's own sentence where it has one for people. A refusal is not an outage, so it is said in other words. */
export function failureLine(call: Exclude<LiveCall<unknown>, { kind: 'ok' }>, what: string, not = 'there is nothing to tell you'): string {
  if (call.kind === 'off') return call.reason === 'signed_out' ? `Sign in to see ${what}.` : 'This is not available yet.';
  const final = call.kind === 'refused' && call.status !== 429, said = serverAdds(call); // "too many requests" is over in a moment
  return `${what.charAt(0).toUpperCase()}${what.slice(1)} ${final ? 'cannot be shown.' : `could not be loaded. That does not mean ${not}.`}${said ? ` ${said}` : ''}`;
}
