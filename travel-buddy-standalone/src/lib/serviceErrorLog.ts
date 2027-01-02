/**
 * serviceErrorLog — keep the diagnostic, stop shipping it to the user.
 *
 * Services used to put `res.statusText`, `HTTP ${res.status}` or `String(err)`
 * into the `error` string a screen renders. That is two problems wearing one
 * coat: a user reads "Forbidden", AND the status code is the only place the
 * failure was ever recorded. Removing the machine string from `error` without
 * recording it somewhere would fix the first by making the second permanent —
 * an opaque failure nobody can debug is a different bug, not a fix.
 *
 * So the rule is: the diagnostic (status, statusText, the operation name, the
 * error class and any known code) moves to the log/Sentry, while the user gets
 * a sentence written for them. Other server or exception text can quote what a
 * person typed, so it is logged by size only; the screen still receives it.
 */
import { getSentry } from './sentry.ts';

export interface ServiceErrorDetail {
  /** HTTP status, when the failure came from a response rather than a throw. */
  status?: number;
  /** Only standard HTTP reason phrases may be logged. */
  statusText?: string;
  /** The original value: a caught error, a response body, a raw string. Never logged whole. */
  raw?: unknown;
}

/** Fixed texts only: API error codes (api-server lib/http.ts) and the platform's own fetch failures. */
const LOGGABLE_TEXTS: ReadonlySet<string> = new Set([
  'unauthenticated', 'forbidden', 'not_member', 'invalid_payload', 'not_found', 'db_error',
  'server_not_configured', 'feature_disabled', 'rate_limited', 'blocked_user', 'duplicate_report',
  'conflict', 'gone', 'upstream_error', 'degraded_unavailable',
  'Network request failed', 'Network request timed out', 'Failed to fetch', 'Load failed', 'Aborted',
  'The operation was aborted.', 'The user aborted a request.', 'signal timed out',
]);

const OPERATIONS = /^(?:blocks|hashtag|reports|tagging|tripCrewLocation)\.(?:request|threw)$/;
const HTTP_TEXTS = new Set([
  'Bad Request', 'Unauthorized', 'Forbidden', 'Not Found', 'Method Not Allowed', 'Request Timeout',
  'Conflict', 'Gone', 'Unprocessable Entity', 'Too Many Requests', 'Internal Server Error',
  'Not Implemented', 'Bad Gateway', 'Service Unavailable', 'Gateway Timeout',
]);
const ERROR_CLASSES = new Set(['There was a problem', 'TypeError', 'SyntaxError', 'RangeError', 'AbortError', 'TimeoutError']);

function describeText(text: string): string {
  const trimmed = text.trim();
  return LOGGABLE_TEXTS.has(trimmed) ? trimmed : `[text, ${trimmed.length} chars]`;
}

function describe(raw: unknown): string | undefined {
  if (raw == null) return undefined;
  if (typeof raw === 'string') return describeText(raw);
  if (raw instanceof Error) {
    const name = ERROR_CLASSES.has(raw.name) ? raw.name : 'There was a problem';
    return typeof raw.message === 'string' ? `${name}: ${describeText(raw.message)}` : name;
  }
  return Array.isArray(raw) ? `[array, ${raw.length} items]` : `[${typeof raw}]`;
}

/**
 * Record a service failure.
 *
 * `operation` is the call site in `service.function` form, so a log line points
 * at code rather than at a screen.
 */
export function logServiceError(operation: string, detail: ServiceErrorDetail = {}): void {
  let raw: string | undefined;
  try { raw = describe(detail.raw); } catch { raw = '[unreadable]'; }
  const { status, statusText } = detail;
  const payload = {
    operation: OPERATIONS.test(operation) ? operation : 'service.failure',
    status: status != null && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined,
    statusText: statusText && HTTP_TEXTS.has(statusText) ? statusText : undefined,
    raw,
  };

  // Neither diagnostic interface may interrupt the original recovery path.
  try { console.warn('[service-error]', JSON.stringify(payload)); } catch { /* unavailable */ }

  // Sentry breadcrumb rather than an exception: these are handled failures, and
  // a breadcrumb attaches the status to whatever the user does next (including
  // a crash) without inventing an alert-worthy event for every 403.
  try {
    getSentry()?.addBreadcrumb?.({
      category: 'service-error',
      level: 'error',
      message: payload.operation,
      data: payload,
    });
  } catch {
    /* logging must never be the thing that breaks a request path */
  }
}
