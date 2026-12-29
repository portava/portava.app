import { redactCrashBreadcrumb, redactCrashEvent } from "./crashInputPrivacy.js";

/** Both server entry points must use the same crash-only export policy. */
export const diagnosticOptions = {
  sendDefaultPii: false,
  sendClientReports: false,
  beforeBreadcrumb: redactCrashBreadcrumb,
  beforeSend: redactCrashEvent,
  // Omitting the rate lets the Node SDK read SENTRY_TRACES_SAMPLE_RATE.
  // Also drop explicit transactions and traces sampled by a parent process.
  tracesSampleRate: 0,
  tracePropagationTargets: [],
  beforeSendTransaction: () => null,
};
