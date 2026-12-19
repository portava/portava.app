/**
 * Owner decision J (2026-12-18): a failure of the push provider as a whole is paged, not
 * only logged; a failure of one address is not.
 *
 *   - 401 / 403 from the provider: its credentials are refused. Page at once.
 *   - 404 from the provider: the endpoint itself is gone or misconfigured. Page.
 *     (One address the provider no longer knows is a per-address answer inside a 2xx
 *     reply, `DeviceNotRegistered`: that address alone is dealt with, nobody is paged.)
 *   - `InvalidCredentials` or `MismatchSenderId` for an address: the project's own push
 *     credentials are wrong for it, which no retry and no other address repairs. Page.
 *   - Any other 4xx for the whole request (not 429, which is a wait) `REFUSALS_BEFORE_PAGE`
 *     times in a row with no accepted request between: the requests themselves are wrong
 *     for everybody. Page.
 *   - A 2xx reply that carries request-level `errors` and no tickets: page, by its code.
 *   - A page with the same cause is sent once per `PAGE_AGAIN_AFTER_MS`; the ones held
 *     back are counted and reported with the next one. A page the pager could not take
 *     does not start that silence: it is tried again after `PAGER_RETRY_AFTER_MS`.
 *
 * NOT COVERED: the provider's push RECEIPTS, which nothing in this server reads. A problem
 * the provider reports only there (it reports some credential faults that way) is not paged.
 *
 * NOT CHOSEN HERE: which pager. Until `setPushProviderPager` is given one, a page is an
 * ERROR log line that starts with "PAGE", for a log alert to pick up. Nothing is sent
 * to any outside service by this file.
 */
import { logger } from "./logger.js";

export type PushProviderProblem =
  | { kind: "credentials_refused"; status: 401 | 403 }
  | { kind: "endpoint_missing"; status: 404 }
  | { kind: "project_credentials"; code: "InvalidCredentials" | "MismatchSenderId" }
  | { kind: "requests_refused"; status: number }
  | { kind: "request_errors"; code: string };

export interface PushProviderPage {
  /** Stable per cause: the same cause is paged once per window. */
  key: string;
  problem: PushProviderProblem;
  summary: string;
  /** Identical pages held back since the last one that went out. */
  suppressedSince: number;
  at: string;
}
export type PushProviderPager = (page: PushProviderPage) => void | Promise<void>;

export const PAGE_AGAIN_AFTER_MS = 15 * 60 * 1_000;
export const PAGER_RETRY_AFTER_MS = 60 * 1_000;
export const REFUSALS_BEFORE_PAGE = 3;

const SUMMARY: Record<PushProviderProblem["kind"], string> = {
  credentials_refused: "the push provider refused our credentials: no push is being delivered",
  endpoint_missing: "the push provider's endpoint answered 404: the endpoint or its configuration is broken, no push is being delivered",
  project_credentials: "the push provider reports wrong push credentials for this project: pushes to the affected platform are not delivered",
  requests_refused: "the push provider keeps refusing whole requests as wrong: no push is being delivered",
  request_errors: "the push provider answers with a request-level error and no tickets: no push is being delivered",
};

let pager: PushProviderPager | null = null;
let now: () => number = Date.now;
const last = new Map<string, { at: number; suppressed: number }>();
let refusalsInARow = 0;

/** Plug a pager in (an incident service, a chat hook). Pass null to go back to the log line. */
export function setPushProviderPager(p: PushProviderPager | null): void { pager = p; }
/** @internal Only call from tests. */
export function _resetPushProviderAlarm(clock?: () => number): void { last.clear(); refusalsInARow = 0; pager = null; now = clock ?? Date.now; }

/**
 * Tell the alarm how a whole request ended. Returns the problem to page for, if any: at once
 * for refused credentials or a missing endpoint, and after `REFUSALS_BEFORE_PAGE` other 4xx
 * answers in a row. An accepted request ends the row; a 429 or a 5xx neither adds nor ends it.
 */
export function noteRequestStatus(status: number): PushProviderProblem | null {
  if (status >= 200 && status < 300) { refusalsInARow = 0; return null; }
  const atOnce = problemForStatus(status);
  if (atOnce) return atOnce;
  if (status < 400 || status >= 500 || status === 429) return null;
  return ++refusalsInARow >= REFUSALS_BEFORE_PAGE ? { kind: "requests_refused", status } : null;
}

/** A 2xx reply with request-level `errors` and no tickets. The code is the provider's when it is a plain word. */
export function problemForRequestErrors(errors: unknown): PushProviderProblem | null {
  if (!Array.isArray(errors) || errors.length === 0) return null;
  const code = (errors[0] as { code?: unknown } | null)?.code;
  return { kind: "request_errors", code: typeof code === "string" && /^[A-Z_]{1,40}$/.test(code) ? code : "unknown" };
}

/** What an HTTP status of the whole request means for the provider, or null when it is not systemic. */
export function problemForStatus(status: number): PushProviderProblem | null {
  if (status === 401 || status === 403) return { kind: "credentials_refused", status };
  return status === 404 ? { kind: "endpoint_missing", status } : null;
}

/** What a per-address error code means for the provider, or null when it concerns that address alone. */
export function problemForTicketError(code: string): PushProviderProblem | null {
  return code === "InvalidCredentials" || code === "MismatchSenderId" ? { kind: "project_credentials", code } : null;
}

/**
 * Page for a systemic problem, unless the same cause was paged inside the window.
 * Returns whether a page went out. Never throws: a pager that fails is logged, and the
 * push path that called this goes on.
 */
export function reportPushProviderProblem(problem: PushProviderProblem): boolean {
  const key = "code" in problem ? `${problem.kind}:${problem.code}` : `${problem.kind}:${problem.status}`;
  const at = now();
  const seen = last.get(key);
  if (seen && at - seen.at < PAGE_AGAIN_AFTER_MS) { seen.suppressed++; return false; }
  const page: PushProviderPage = { key, problem, summary: SUMMARY[problem.kind], suppressedSince: seen?.suppressed ?? 0, at: new Date(at).toISOString() };
  last.set(key, { at, suppressed: 0 });
  logger.error({ page: { key: page.key, suppressedSince: page.suppressedSince }, pager: pager ? "configured" : "none" }, `PAGE — ${page.summary}`);
  if (pager) {
    // A page the pager did not take must not start fifteen minutes of silence: try again after a minute.
    const notTaken = (err: unknown): void => {
      logger.error({ err, key }, "push provider page could not be delivered to the pager");
      const entry = last.get(key);
      if (entry && entry.at === at) entry.at = at - PAGE_AGAIN_AFTER_MS + PAGER_RETRY_AFTER_MS;
    };
    try { void Promise.resolve(pager(page)).catch(notTaken); }
    catch (err) { notTaken(err); }
  }
  return true;
}
