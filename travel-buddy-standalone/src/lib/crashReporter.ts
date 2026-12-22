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

/**
 * Report a React render error captured by an ErrorBoundary.
 *
 * - In development: logs a restricted object to console.error only.
 * - In production: POSTs to POST /api/crash-report so the error appears in
 *   the API server log, then also writes to console.error for device logs,
 *   and forwards to Sentry with userId and componentStack attached.
 *
 * PRIVACY: only userId (not email, name, or any other PII) is included.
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
    console.error('[CrashReporter]', __DEV__ ? report : JSON.stringify(report));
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
  if (!apiBase) return;
  try {
    void fetch(`${apiBase}/api/crash-report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(report),
    }).catch(() => {});
  } catch { /* Even a missing fetch implementation must not break recovery. */ }
}
