/**
 * One request shape for the trips collaboration clients (WP-10: join
 * requests, lifecycle, shared contents, transport policy, saved places,
 * post-trip). Every client in src/features/trips/ used to restate it; the
 * five new ones share it so the three states are drawn the same way:
 *
 *   ok / done     the server answered and the answer is the data. Also when it
 *                 stored the write and says that something which follows it could
 *                 not be done (`outcome.recorded`): `warning` is what it says.
 *   refused       the server considered the request and said no, by name
 *                 (`reason` is the route's error code or the kernel's reason).
 *   unavailable   the request did not get an answer — offline, any 5xx, an
 *                 unreadable body. NEVER merged with `refused`, never drawn as
 *                 empty (DV-83). A write that ends this way may be stored,
 *                 unless it carries `sent: false`: then no request was made.
 *   off           this build is not configured, or nobody is signed in.
 *                 Nothing was asked, so nothing is claimed.
 *
 * Writes that the server routes through `trip_kernel_execute` read an
 * `Idempotency-Key` header (domain/trips/commands/tripKernel.ts
 * readCommandEnvelope). A key is minted once per user INTENT by the caller
 * (see `intentKey`) and reused when that intent is retried, so a retry after
 * a lost response is a duplicate receipt, not a second transition.
 */
import { isConfigured, apiBase, bearerToken } from './auth.ts'; import { trailPaymentNotice, type TrailPaymentNotice } from './trailPaymentNotice.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';

export type ApiRead<T> =
  | { state: 'ok'; data: T }
  | { state: 'off' }
  | { state: 'unavailable'; detail: string; status?: number; reason?: string };

export type ApiWrite<T> =
  | { state: 'done'; data: T; status: number; /** A Trail payment of the person acting that this write did not end (X-Trail-Payment). */ payment?: TrailPaymentNotice; /** It is stored, and this is what the server says could not be done with it. */ warning?: string }
  | { state: 'refused'; status: number; reason: string; detail: string }
  | { state: 'unavailable'; detail: string; /** No request was made, so nothing can be stored. */ sent?: false };

/** A fresh key for ONE user intent. Keep it and pass it again to retry that intent. */
export function intentKey(prefix: string): string {
  return `${prefix}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 10)}`;
}

type ErrBody = { error?: string; reason?: string; message?: string; detail?: string; outcome?: { recorded?: boolean } | null } | null;

/**
 * GET a JSON body and accept it only when `valid` says it has the shape the
 * caller will render. A body without its lists is not an empty list.
 */
export async function readTripJson<T>(path: string, valid: (b: any) => boolean): Promise<ApiRead<T>> {
  if (!isConfigured() || !apiBase()) return { state: 'off' };
  const token = await bearerToken();
  if (!token) return { state: 'off' };
  try {
    const res = await fetch(`${apiBase()}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as ErrBody;
      if (res.status === 404 && (body?.error === 'feature_disabled' || body?.reason === 'FEATURE_DISABLED')) return { state: 'off' };
      return {
        state: 'unavailable',
        detail: body?.message ?? body?.detail ?? `HTTP ${res.status}`,
        status: res.status,
        ...(body?.reason || body?.error ? { reason: body?.reason ?? body?.error } : {}),
      };
    }
    const body: unknown = await res.json().catch(() => null);
    if (body === null || !valid(body)) return { state: 'unavailable', detail: 'unreadable response' };
    return { state: 'ok', data: body as T };
  } catch (e: any) {
    return { state: 'unavailable', detail: String(e?.message ?? 'network error') };
  }
}

/**
 * Send a write. A 2xx is `done` (a 204 carries `null`); a 5xx or a body that
 * cannot be read on a failure is `unavailable`; any other failure is a named
 * refusal. `signal` ends a request that nobody answers.
 */
export async function sendTripWrite<T = unknown>(
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  opts: { idempotencyKey?: string; signal?: AbortSignal } = {},
): Promise<ApiWrite<T>> {
  if (!isConfigured() || !apiBase()) return { state: 'unavailable', detail: 'not configured', sent: false };
  const token = await bearerToken();
  if (!token) return { state: 'unavailable', detail: 'not signed in', sent: false };
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
  let res: Response;
  try {
    res = await fetch(`${apiBase()}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
  } catch (e: any) {
    // It may or may not have reached the server: retry with the SAME key.
    return { state: 'unavailable', detail: String(e?.message ?? 'network error') };
  }
  const payment = trailPaymentNotice(res.headers?.get?.('X-Trail-Payment'));
  const told = payment ? { payment } : {};
  if (res.status === 204) return { state: 'done', data: null as T, status: 204, ...told };
  const parsed = (await res.json().catch(() => undefined)) as unknown;
  if (res.ok) {
    if (parsed === undefined) return { state: 'unavailable', detail: `unreadable response (HTTP ${res.status})` };
    return { state: 'done', data: parsed as T, status: res.status, ...told };
  }
  const err = (parsed ?? null) as ErrBody;
  // A 500 also comes when the database stored the write and only its reply was lost.
  if (res.status >= 500) {
    if (err?.outcome?.recorded === true) return { state: 'done', data: parsed as T, status: res.status, ...told, warning: err.message ?? 'not finished' };
    return { state: 'unavailable', detail: err?.detail ?? err?.message ?? err?.reason ?? 'service unavailable' };
  }
  if (!err || (typeof err.reason !== 'string' && typeof err.error !== 'string')) {
    return { state: 'unavailable', detail: `unreadable response (HTTP ${res.status})` };
  }
  return {
    state: 'refused',
    status: res.status,
    reason: String(err.reason ?? err.error),
    detail: String(err.message ?? err.detail ?? `HTTP ${res.status}`),
  };
}

/** What to say about a failed write, for an Alert or an inline line. Only a refusal, or a request that was never made, means that nothing was saved. */
export function writeFailureText(w: Exclude<ApiWrite<unknown>, { state: 'done' }>): string {
  if (w.state === 'unavailable' && w.sent === false) return `Nothing was saved, because the change was not sent${w.detail === 'not signed in' ? ' (not signed in)' : ''}.`;
  const said = errorCopy(w.detail, '', ''); return w.state === 'refused' ? said || 'This change was not accepted. Nothing was saved.' : `We could not confirm this change. Check it before you try again.${said && ` (${said})`}`;
}

/** Whether a write that failed may be stored all the same, so that only a new read tells. */
export function mayBeStored(w: ApiWrite<unknown>): boolean {
  return w.state === 'unavailable' && w.sent !== false;
}

/**
 * Whether a read that failed leaves what was read before on screen, with a word that it is not fresh. Not when the
 * server considered the request and this person may not have the answer any more.
 */
export function keepsLast(read: ApiRead<unknown>): boolean {
  return read.state === 'unavailable' && ![401, 403, 404, 410].includes(read.status ?? 0);
}

/** A plan read the server refused. `detail` is its own words, for a card that shows them. */
export class TripPlanReadError extends Error {
  readonly status: number;
  readonly detail: string;
  constructor(status: number, body: { message?: unknown; detail?: unknown } | null) {
    super(`fetchTripPlan ${status}`);
    this.status = status;
    const said = body?.message ?? body?.detail;
    this.detail = typeof said === 'string' && said ? said : `HTTP ${status}`;
  }
}
