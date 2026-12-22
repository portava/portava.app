/**
 * The provider's delayed receipts (review of 2026-12-19, repair 7).
 *
 * Expo answers a send with a TICKET for each message: it took the message. Whether Apple or
 * Google then took it is told only later, in a RECEIPT that must be fetched by the ticket's id.
 * A broken Apple key or Firebase credential shows there and nowhere else: the tickets still say
 * ok, and until now every such push, an SOS included, stayed recorded as `sent` for good.
 *
 * What this reads: push attempts recorded `sent` with their ticket ids (the router and the
 * retry worker store them as `pushTicketIds`), older than RECEIPT_WAIT_MS and not read before.
 * A missed provider window is recorded as unknown without a new provider request. For each:
 *   - every receipt ok: the attempt is marked read and stays `sent`;
 *   - no receipt ok and at least one error: the attempt becomes `failed` with the provider's
 *     codes; for a safety notice that is a lost alert: the failure record and one ALARM;
 *   - some ok, some not: it stays `sent` (somebody was reached) and the codes are recorded;
 *   - a receipt the provider does not have yet: left for a later pass, until RECEIPT_GIVE_UP_MS,
 *     then marked read with the number that never came.
 * `InvalidCredentials` and `MismatchSenderId` are the project's fault, not an address's: they
 * page through lib/pushProviderAlarm.ts, once per cause (owner decision J).
 *
 * NOT COVERED, on purpose or for want of data:
 *   - a push sent without a notice (lib/pushWithRetry.ts) has no attempt row and so no stored
 *     ticket: its receipts are never read;
 *   - `DeviceNotRegistered` in a receipt names no address here: the ticket ids are stored
 *     without their addresses (tests pin that record), so the address is not cleared by this
 *     pass. It is cleared when a later send to it is refused at the ticket;
 *   - nothing is sent again because of a receipt. A lost safety alert raises the alarm.
 *
 * One request to the provider's receipts endpoint for each pass, never to its send endpoint.
 * It reads nothing unless push is switched on: PushRetryQueue.processQueue calls it only then.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "./logger.js";
import { retryClassFor } from "./push.js";
import { problemForStatus, problemForTicketError, reportPushProviderProblem } from "./pushProviderAlarm.js";

const logger = rootLogger.child({ service: "pushReceipts" });

const EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts";
/** Receipts are asked for this long after the send (the provider's own advice is about fifteen minutes). */
export const RECEIPT_WAIT_MS = 15 * 60_000;
/** A receipt still missing this long after the send is not waited for any more. */
export const RECEIPT_GIVE_UP_MS = 60 * 60_000;
/** The provider keeps receipts for about a day; older attempts are not asked about. */
export const RECEIPT_WINDOW_MS = 24 * 60 * 60_000;
/** Attempts read in one pass, and ticket ids in its one request (the provider's limit is higher). */
export const RECEIPT_ATTEMPTS_PER_PASS = 100;
export const RECEIPT_IDS_PER_REQUEST = 300;
const RECEIPT_REQUEST_TIMEOUT_MS = 20_000;

export const RECEIPTS_ALL_FAILED = "the provider reported after accepting this push that no device got it";
/** The same record a lost safety alert carries wherever it ends (lib/pushRetryQueue.ts LOST_ALERT_RECORD; repeated here so this module does not import the queue). */
const LOST_ALERT = { operationalFailure: true, fallbackChannel: "none: no fallback channel is configured" } as const;

let _testFetch: typeof fetch | null = null;
/** @internal Only call from tests. Pass null to restore the real fetch. */
export function _setTestReceiptsFetch(fn: typeof fetch | null): void { _testFetch = fn; }

interface Receipt { status?: unknown; details?: { error?: unknown } | null }
interface Attempt { id: string; notification_id: string | null; user_id: string | null; created_at: string; metadata: Record<string, unknown> | null }
export interface ReceiptPassResult { attempts: number; marked: number; failed: number; waiting: number }

const KNOWN_CODES = new Set(["DeviceNotRegistered", "MessageTooBig", "MessageRateExceeded", "MismatchSenderId", "InvalidCredentials"]);

const RECEIPT_ALARM = "push receipts: ALARM — a safety push the provider had accepted reached no device (provider receipt); it was recorded as sent until now and is not sent again";
/** How long the pass that recorded a loss, or took its owed alarm, has to raise the alarm before another pass may. */
const OWED_RECEIPT_ALARM_MS = 2 * 60_000;

async function clearOwedReceiptAlarm(db: SupabaseClient, id: string, metadata: Record<string, unknown>): Promise<void> {
  const { alarmOwed: _owed, alarmTakenAt: _taken, ...rest } = metadata;
  try {
    const cleared = await db.from("notification_delivery_attempts").update({ metadata: rest }).eq("id", id).eq("metadata->>alarmOwed", "true");
    if (cleared.error) logger.warn({ err: cleared.error, id }, "push receipts: the owed mark of a reported alarm could not be taken off; the alarm is raised once more after two minutes");
  } catch (err) { logger.warn({ err, id }, "push receipts: the owed mark of a reported alarm could not be taken off; the alarm is raised once more after two minutes"); }
}

/**
 * Independent tests of 2026-12-22, N2: receipt losses whose alarm is still owed, because the pass that recorded them
 * stopped (or lost the reply) before it raised the alarm. A pass takes the attempt for itself for two minutes, raises
 * the alarm, then takes the mark off; two passes at once raise one alarm.
 */
export async function reportOwedReceiptAlarms(
  db: SupabaseClient, nowMs: number,
  alarm: (fields: Record<string, unknown>, message: string) => void = logger.error.bind(logger),
): Promise<number> {
  const before = new Date(nowMs - OWED_RECEIPT_ALARM_MS).toISOString();
  // Exclude active claims before limiting the page. Recheck on the write in case a peer claimed it since.
  const available = `metadata->>alarmTakenAt.is.null,metadata->>alarmTakenAt.lt.${before}`;
  const owed = await db.from("notification_delivery_attempts").select("id, notification_id, user_id, error_message, metadata")
    .eq("channel", "push").eq("status", "failed").eq("metadata->>alarmOwed", "true").lt("metadata->>receiptsReadAt", before)
    .or(available).order("created_at", { ascending: true }).limit(RECEIPT_ATTEMPTS_PER_PASS);
  if (owed.error || !Array.isArray(owed.data)) { logger.warn({ err: owed.error }, "push receipts: could not look for owed alarms"); return 0; }
  let raised = 0;
  for (const row of owed.data as Array<{ id: string; notification_id: string | null; user_id: string | null; error_message: string | null; metadata: Record<string, unknown> | null }>) {
    const metadata = { ...(row.metadata ?? {}), alarmTakenAt: new Date(nowMs).toISOString() };
    let mine = true; // no usable answer: the alarm is raised, twice is the safe side
    try {
      const taken = await db.from("notification_delivery_attempts").update({ metadata }).eq("id", row.id).eq("status", "failed").eq("metadata->>alarmOwed", "true")
        .or(available).select("id");
      if (!taken.error && Array.isArray(taken.data)) mine = taken.data.length > 0;
    } catch {
      // A lost reply cannot establish that another worker claimed the alarm.
      mine = true;
    }
    if (!mine) continue;
    alarm({ id: row.id, notificationId: row.notification_id, userId: row.user_id, reason: row.error_message, outcome: "undelivered" }, `${RECEIPT_ALARM}; the pass that recorded it did not report it, a later pass does`);
    raised += 1;
    await clearOwedReceiptAlarm(db, row.id, metadata);
  }
  return raised;
}

/** One pass. Null when the attempts or the provider could not be read: nothing is marked, and a later pass asks again. */
export async function readDueReceipts(
  db: SupabaseClient, nowMs: number,
  alarm: (fields: Record<string, unknown>, message: string) => void = logger.error.bind(logger),
): Promise<ReceiptPassResult | null> {
  await reportOwedReceiptAlarms(db, nowMs, alarm).catch((err) => logger.warn({ err }, "push receipts: could not report owed alarms"));
  const due = await db.from("notification_delivery_attempts")
    .select("id, notification_id, user_id, created_at, metadata")
    .eq("channel", "push").eq("status", "sent")
    .lt("created_at", new Date(nowMs - RECEIPT_WAIT_MS).toISOString())
    .not("metadata->pushTicketIds", "is", null).is("metadata->>receiptsReadAt", null)
    .order("created_at", { ascending: true }).limit(RECEIPT_ATTEMPTS_PER_PASS);
  if (due.error || !Array.isArray(due.data)) { logger.warn({ err: due.error }, "push receipts: could not read the attempts whose receipts are due"); return null; }

  // Whole attempts only, up to the request's limit: an attempt is judged on all its tickets at once.
  const attempts: Array<Attempt & { tickets: string[] }> = [];
  let asked = 0;
  for (const row of due.data as Attempt[]) {
    const stored = row.metadata?.pushTicketIds;
    const tickets = Array.isArray(stored) ? [...new Set(stored.filter((t): t is string => typeof t === "string" && t.length > 0 && t.length <= 128))] : [];
    // An invalid ticket list cannot be retried safely. Retain the evidence,
    // mark the outcome unknown, and let subsequent pages make progress.
    if (!Array.isArray(stored) || !tickets.length || tickets.length > RECEIPT_IDS_PER_REQUEST ||
        stored.some(t => typeof t !== "string" || t.length === 0 || t.length > 128)) {
      const metadata = { ...row.metadata, receiptsReadAt: new Date(nowMs).toISOString(), receiptEvidenceInvalid: true };
      const invalid = await db.from("notification_delivery_attempts").update({ metadata })
        .eq("id", row.id).eq("status", "sent").is("metadata->>receiptsReadAt", null).select("id");
      if (invalid.error) logger.warn({ id: row.id }, "push receipts: could not record invalid ticket evidence");
      continue;
    }
    if (asked + tickets.length > RECEIPT_IDS_PER_REQUEST) break;
    asked += tickets.length;
    attempts.push({ ...row, tickets });
  }
  const result: ReceiptPassResult = { attempts: attempts.length, marked: 0, failed: 0, waiting: 0 };
  if (attempts.length === 0) return result;

  const expired = (attempt: Attempt) => nowMs - Date.parse(attempt.created_at) >= RECEIPT_WINDOW_MS;
  const ask = attempts.filter((a) => !expired(a)).flatMap((a) => a.tickets);
  const receipts = ask.length ? await fetchReceipts(ask) : {};
  if (receipts === null) return null;

  // The class of each notice, for the alarm of a lost safety alert. Unreadable: no alarm is raised blind; the attempt is still corrected.
  const noticeIds = [...new Set(attempts.map((a) => a.notification_id).filter((id): id is string => typeof id === "string"))];
  const safety = new Set<string>();
  let classUnknown = false;
  if (noticeIds.length > 0) {
    const notices = await db.from("notifications").select("id, category, event_type").in("id", noticeIds);
    // Review of 2026-12-22, B4: such an attempt used to be marked failed without its alarm, and no later pass saw it again.
    if (notices.error || !Array.isArray(notices.data)) { classUnknown = true; logger.warn({ err: notices.error }, "push receipts: could not read the notices of the attempts; an attempt that reached no device is left for a later pass, which can tell whether it owes an alarm"); }
    else for (const n of notices.data as Array<{ id: string; category?: string | null; event_type?: string | null }>) {
      if (retryClassFor({ category: n.category, eventType: n.event_type }) === "safety") safety.add(n.id);
    }
  }

  for (const attempt of attempts) {
    let ok = 0, missing = 0;
    const errors: Record<string, number> = {};
    for (const ticket of attempt.tickets) {
      const receipt = expired(attempt) ? undefined : receipts[ticket];
      if (!receipt || (receipt.status !== "ok" && receipt.status !== "error")) { missing += 1; continue; }
      if (receipt.status === "ok") { ok += 1; continue; }
      const raw = receipt.details?.error;
      const code = typeof raw === "string" && KNOWN_CODES.has(raw) ? raw : "unknown";
      errors[code] = (errors[code] ?? 0) + 1;
      // Wrong project credentials are the provider side's fault and stop every push: page (once per cause).
      const systemic = problemForTicketError(code);
      if (systemic) reportPushProviderProblem(systemic);
    }
    const failedCount = Object.values(errors).reduce((a, b) => a + b, 0);
    const age = nowMs - Date.parse(attempt.created_at);
    if (missing > 0 && failedCount === 0 && age < RECEIPT_GIVE_UP_MS) { result.waiting += 1; continue; }
    if (missing > 0 && ok === 0 && failedCount > 0 && age < RECEIPT_GIVE_UP_MS) { result.waiting += 1; continue; } // the missing one may still say ok

    const nobody = ok === 0 && failedCount > 0;
    if (nobody && classUnknown && attempt.notification_id !== null) { result.waiting += 1; continue; }
    const lostSafety = nobody && attempt.notification_id !== null && safety.has(attempt.notification_id);
    const codes = Object.entries(errors).map(([code, n]) => `${code} \u00d7 ${n}`).join(", ");
    const metadata = {
      ...(attempt.metadata ?? {}),
      receiptsReadAt: new Date(nowMs).toISOString(),
      ...(expired(attempt) ? { receiptWindowExpired: true } : {}),
      receipts: { ok, ...(failedCount ? { errors } : {}), ...(missing ? { missing } : {}) },
      // N2: the alarm is owed from the same write that records the loss. A process that stops after this write and
      // before the alarm leaves the mark, and a later pass reports it (reportOwedReceiptAlarms).
      ...(lostSafety ? { ...LOST_ALERT, alarmOwed: true } : {}),
    };
    // Only the pass whose write changes the row goes on: two workers reading the same attempt raise one alarm.
    const write = await db.from("notification_delivery_attempts")
      .update(nobody ? { status: "failed", error_message: `${RECEIPTS_ALL_FAILED} (${codes})`, metadata } : { metadata })
      .eq("id", attempt.id).eq("status", "sent").is("metadata->>receiptsReadAt", null).select("id");
    // No usable answer for a lost safety alert: the write may be stored, and its mark makes a later pass report it.
    if (write.error || !Array.isArray(write.data)) { logger.warn({ err: write.error, id: attempt.id }, "push receipts: could not record the receipts of an attempt; a later pass reads them again"); continue; }
    if (write.data.length === 0) continue;
    result.marked += 1;
    if (!nobody) {
      if (failedCount > 0) logger.warn({ id: attempt.id, ok, codes }, "push receipts: some devices did not get a push the provider had accepted");
      continue;
    }
    result.failed += 1;
    if (lostSafety) {
      alarm({ id: attempt.id, notificationId: attempt.notification_id, userId: attempt.user_id, reason: codes, outcome: "undelivered" }, RECEIPT_ALARM);
      await clearOwedReceiptAlarm(db, attempt.id, metadata);
    }
    else logger.warn({ id: attempt.id, notificationId: attempt.notification_id, codes }, "push receipts: a push the provider had accepted reached no device; its attempt is now failed");
  }
  return result;
}

/** The receipts by ticket id. Null when the provider did not give a usable answer. */
async function fetchReceipts(ids: string[]): Promise<Record<string, Receipt> | null> {
  // A test process never asks the provider: without a stand-in there is no request at all.
  if (!_testFetch && (process.env.NODE_ENV === "test" || process.env.NODE_TEST_CONTEXT !== undefined)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("push receipts: no answer in time")), RECEIPT_REQUEST_TIMEOUT_MS);
  try {
    const reply = await (_testFetch ?? fetch)(EXPO_RECEIPTS_URL, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }), signal: controller.signal,
    });
    if (!reply.ok) {
      logger.warn({ status: reply.status }, "push receipts: non-2xx response");
      // Refused credentials or a missing endpoint is the provider as a whole (decision J), here as at a send.
      // Not counted into the row of refused SEND requests: this is another endpoint.
      const systemic = problemForStatus(reply.status);
      if (systemic) reportPushProviderProblem(systemic);
      return null;
    }
    const json = await reply.json() as { data?: unknown };
    if (!json || typeof json.data !== "object" || json.data === null || Array.isArray(json.data)) { logger.warn("push receipts: the reply carried no receipts object"); return null; }
    return json.data as Record<string, Receipt>;
  } catch (err) {
    logger.warn({ err }, "push receipts: the request failed");
    return null;
  } finally { clearTimeout(timer); }
}
