/**
 * crashReporter — structured crash capture for ErrorBoundary onError callbacks.
 *
 * Crash reports are sent to the API server's POST /api/crash-report endpoint,
 * where they are written to the structured server log (visible in EAS device
 * logs and any log aggregator connected to the API server).
 *
 * Crashes are also forwarded to Sentry via Sentry.captureException so that
 * stack traces (with source maps uploaded during EAS builds) are available in
 * the Sentry dashboard without tailing server logs.
 */

import { AppState } from 'react-native';
import { diagnosticError, diagnosticFrames, diagnosticUserId } from './sentryPrivacy.ts';
import { getSentry } from './sentry.ts';

export interface CrashContext {
  userId?: string;
}

export interface CrashReport {
  timestamp: string;
  errorMessage: string;
  errorStack: string | undefined;
  componentStack: string;
  userId: string | undefined;
}

// A destination that raises a crash of its own while being written to must not
// start another report: that repeats without limit, network request included.
let reporting = false;

// One anonymous, already-sanitized report may survive a transport failure
// until the next foreground transition. Never write a stack to device storage,
// carry an account across logins, or replay a response (including HTTP 429).
let latestAttempt = 0;
let pending: { body: string; apiBase: string; expiresAt: number; remove: () => void } | undefined;

function clearPending() {
  const previous = pending;
  pending = undefined;
  try { previous?.remove(); } catch { /* recovery cannot depend on AppState */ }
}

export function retryPendingCrash(): void {
  const saved = pending;
  if (!saved || reporting) return;
  clearPending();
  if (__DEV__ || saved.expiresAt <= Date.now() || saved.apiBase !== process.env.EXPO_PUBLIC_API_BASE_URL) return;
  reporting = true;
  try {
    void fetch(`${saved.apiBase}/api/crash-report`, {
      method: 'POST', credentials: 'omit',
      headers: { 'Content-Type': 'application/json' }, body: saved.body,
    }).catch(() => {});
  } catch { /* A failed retry is final. */ }
  finally { reporting = false; }
}

function deferRetry(attempt: number, body: string, apiBase: string): void {
  if (attempt !== latestAttempt) return;
  try {
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active' && latestAttempt === attempt) retryPendingCrash();
    });
    pending = { body, apiBase, expiresAt: Date.now() + 5 * 60_000, remove: () => listener.remove() };
  } catch { /* An unavailable lifecycle must not prevent recovery. */ }
}

/**
 * Report a React render error captured by an ErrorBoundary.
 *
 * - In development: logs a restricted object to console.error only.
 * - In production: POSTs to POST /api/crash-report so the error appears in
 *   the API server log, then also writes to console.error for device logs,
 *   and forwards to Sentry. redactCrashInput takes userId and componentStack off there.
 *
 * Device logs and retry payloads omit the account identifier.
 */
export function reportCrash(
  error: Error,
  componentStack: string,
  context: CrashContext = {},
): void {
  if (reporting) return;
  reporting = true;
  try {
    sendReport(error, componentStack, context);
  } finally {
    reporting = false;
  }
}

function sendReport(error: Error, componentStack: string, context: CrashContext): void {
  const diagnostic = diagnosticError(error);
  const report: CrashReport = {
    timestamp: new Date().toISOString(),
    errorMessage: diagnostic.name,
    errorStack: diagnostic.stack,
    componentStack: diagnosticFrames(componentStack),
    userId: diagnosticUserId(context.userId),
  };

  try {
    const { userId: _omit, ...local } = report;
    console.error('[CrashReporter]', __DEV__ ? local : JSON.stringify(local));
  } catch { /* Device logging is independent of both reports. */ }
  if (__DEV__) return;

  // Production: forward to Sentry so readable stack traces appear in the
  // Sentry dashboard (source maps uploaded via @sentry/react-native EAS hook).
  try {
    const sentry = getSentry();
    sentry?.withScope(scope => {
      if (report.userId) scope.setUser({ id: report.userId });
      scope.setExtra('componentStack', report.componentStack);
      sentry.captureException(diagnostic);
    });
  } catch { /* Keep the independent API report available. */ }

  // Production: also POST to the API server so crashes appear in server logs
  // and any log aggregator / alerting pipeline connected to the API.
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  const attempt = ++latestAttempt;
  clearPending();
  if (!apiBase) return;
  const anonymous = JSON.stringify({ ...report, userId: undefined });
  try {
    void fetch(`${apiBase}/api/crash-report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(report),
    }).catch(() => deferRetry(attempt, anonymous, apiBase));
  } catch { deferRetry(attempt, anonymous, apiBase); }
}
