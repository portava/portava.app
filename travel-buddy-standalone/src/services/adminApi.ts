/**
 * Shared authenticated fetch helpers for admin screens.
 *
 * Every admin surface (Schema Drift, Feature Flags, Hashtags, Stamp Catalog,
 * Rent a Buddy admin, the Connected Features drift badge, …) talks to the API
 * server with the same pattern: resolve the API base URL, refresh the Supabase
 * session for a fresh access token, and send it as a Bearer header. This
 * module is the single source of truth for that pattern so auth/token changes
 * only need to happen once.
 */
import { freshToken } from './apiToken.ts';
import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts';
import { answerWithin, CHANGE_ANSWER_MS, READ_ANSWER_MS } from '../lib/answerWithin.ts'; import { isDefiniteRefusal } from '../lib/refreshFailure.ts';

export { freshToken };

export type AdminApiResult<T> = { ok: true; data: T } | { ok: false; error: string; uncertain?: boolean; /** A read that got no answer, too many requests, or an error of the server itself: what is on screen may stay, as old. */ temporary?: true; denied?: boolean; /** A change that the server refused with 409: what is on screen is not how it stands by now. */ conflict?: true; reason?: string; warnings?: string[]; refusal?: AdminRefusal };

/** What the server itself answered. Only with `requestKey`; without it no answer of the server arrived. */
export interface AdminRefusal { status: number; code: string; unresolved: boolean }

export interface AdminRequestOptions {
  /** Map an HTTP 403 to the sentinel error string 'forbidden'; without `session`, a booking or Buddy profile of the administrator's own, and a refused layover category, keep their code. */
  treat403AsForbidden?: boolean;
  /** Sent as `Idempotency-Key`: the same key again is the same request. Not used with `session`. */
  requestKey?: string;
  /** More time than a read or a change normally gets: an upload, a payment, the deletion of an account. Without it a request with `session` gets ten seconds. */
  limitMs?: number;
  session?: OwnedApiContext;
}

/** A change that got no answer: the server may have made it. `uncertain` says the same to code. */
export const CHANGE_UNANSWERED = 'Rumazi did not answer, so this may or may not have been saved. Check it here before you try again.';

export function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

async function request<T>(
  path: string,
  init?: { method?: string; body?: unknown },
  opts?: AdminRequestOptions,
): Promise<AdminApiResult<T>> {
  if (opts?.session) {
    try {
      const response = await fetchOwnedApi(path, {
        ...opts.session, method: init?.method, body: init?.body as object | undefined, timeoutMs: opts.limitMs,
      });
      // A gateway may refuse access with an empty or non-JSON body. Keep
      // the HTTP refusal so the owning screen can retire its private rows.
      const data = await response.json().catch((error: unknown) => {
        if (response.status === 401 || response.status === 403) return { error: 'forbidden' };
        throw error;
      });
      if (opts.session.isCurrent?.() === false || !opts.session.owner?.isCurrent()) throw new Error();
      if (!response.ok) {
        const forbidden = opts.treat403AsForbidden && response.status === 403;
        const denied = response.status === 401 || (response.status === 403 && data?.error === 'forbidden')
          || (response.status === 503 && data?.error === 'db_error');
        return {
          ok: false, error: forbidden ? 'forbidden' : typeof data?.message === 'string' ? data.message : `HTTP ${response.status}`,
          denied, reason: typeof data?.reason === 'string' ? data.reason : undefined,
          // What a failed run could not finish. The person who retries needs it.
          warnings: Array.isArray(data?.warnings) ? data.warnings.filter((w: unknown): w is string => typeof w === 'string') : undefined,
          uncertain: init?.method === 'POST' && response.status >= 500 && response.status !== 503,
        };
      }
      return { ok: true, data: data as T };
    } catch {
      return { ok: false, error: 'Request could not be confirmed.', uncertain: init?.method === 'POST' };
    }
  }
  const change = !!init?.method;
  const unanswered: AdminApiResult<T> = change
    ? { ok: false, error: CHANGE_UNANSWERED, uncertain: true } : { ok: false, error: 'Rumazi did not answer. Please try again.', temporary: true };
  return answerWithin(opts?.limitMs ?? (change ? CHANGE_ANSWER_MS : READ_ANSWER_MS), signal => send<T>(path, init, opts, signal, unanswered), unanswered);
}

async function send<T>(
  path: string, init: { method?: string; body?: unknown } | undefined, opts: AdminRequestOptions | undefined,
  signal: AbortSignal, unanswered: AdminApiResult<T>,
): Promise<AdminApiResult<T>> {
  const token = await freshToken();
  if (!token) return { ok: false, error: 'Not authenticated' };
  if (signal.aborted) return unanswered; // never send a late request
  try {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, ...(opts?.requestKey && { 'Idempotency-Key': opts.requestKey }) };
    const fetchOpts: RequestInit = { headers, signal };
    if (init?.method) fetchOpts.method = init.method;
    if (init?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      fetchOpts.body = JSON.stringify(init.body);
    }
    const res = await fetch(`${apiBase()}${path}`, fetchOpts);
    if (opts?.treat403AsForbidden && res.status === 403) {
      // They are an administrator, but this one is for another: trying again, or signing in again, does not help.
      const said = (await res.json().catch(() => null) as { error?: unknown } | null)?.error;
      const code = typeof said === 'string' && /^(own_booking|own_buddy_profile|layover_\w+)$/.test(said) ? said : 'forbidden';
      return { ok: false, error: code, ...(opts.requestKey && { refusal: { status: 403, code, unresolved: false } }) };
    }
    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      const error = (b as any)?.message ?? `HTTP ${res.status}`, code = (b as any)?.error;
      if (init?.method && typeof code !== 'string' && (res.status === 502 || res.status === 504)) return unanswered; // a gateway stopped waiting
      if (!opts?.requestKey || typeof code !== 'string') return { ok: false, error, ...(!init?.method && !isDefiniteRefusal(res.status) && { temporary: true as const }), ...(init?.method && res.status === 409 && { conflict: true as const }) };
      return { ok: false, error, refusal: { status: res.status, code, unresolved: (b as any).unresolved !== undefined } };
    }
    // 204 No Content (e.g. DELETE) — no body to parse; return null as data.
    if (res.status === 204 || res.headers.get('content-length') === '0') {
      return { ok: true, data: null as unknown as T };
    }
    return { ok: true, data: await res.json() as T };
  } catch (e: any) { return init?.method || signal.aborted ? unanswered : { ok: false, error: e?.message ?? 'Network error', temporary: true }; }
}

/** Authenticated GET against the API server. */
export function adminGet<T>(path: string, opts?: AdminRequestOptions): Promise<AdminApiResult<T>> {
  return request<T>(path, undefined, opts);
}

/** Authenticated POST with an optional JSON body against the API server. */
export function adminPost<T>(path: string, body?: unknown, opts?: AdminRequestOptions): Promise<AdminApiResult<T>> {
  return request<T>(path, { method: 'POST', body }, opts);
}

/** Authenticated PATCH with a JSON body against the API server. */
export function adminPatch<T>(path: string, body: unknown, opts?: AdminRequestOptions): Promise<AdminApiResult<T>> {
  return request<T>(path, { method: 'PATCH', body }, opts);
}

/** Authenticated PUT with a JSON body against the API server. */
export function adminPut<T>(path: string, body: unknown, opts?: AdminRequestOptions): Promise<AdminApiResult<T>> {
  return request<T>(path, { method: 'PUT', body }, opts);
}

/** Authenticated DELETE against the API server. */
export function adminDelete<T>(path: string, opts?: AdminRequestOptions): Promise<AdminApiResult<T>> {
  return request<T>(path, { method: 'DELETE' }, opts);
}
