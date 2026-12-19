/**
 * PushRetryQueue unit tests
 *
 * Verifies the retry-queue lifecycle without a live DB or real Expo API.
 * Uses the _setTestFetch hook from push.ts and a purpose-built in-memory
 * fake Supabase client that tracks every insert/update call.
 *
 * Coverage:
 *   1. enqueue() inserts a row with attempt_count=1 and next_retry_at ≈ now+5s
 *   2. enqueue() stores null fields when notificationId/deliveryAttemptId are null
 *   3. processQueue() marks queue row and delivery_attempt "sent" when Expo succeeds
 *   4. processQueue() marks queue row and delivery_attempt "failed" after exhausting all 3 attempts
 *   5. processQueue() re-queues with attempt_count+1 and next_retry_at ≈ now+15s when retry fails
 *
 * Run: node --import tsx/esm --test src/test/pushRetryQueue.test.ts
 */

import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";

import { _setTestRetryAlarm, _setTestResendWhenUnknown, SWITCH_UNREADABLE_TOO_LONG, TOO_OLD_UNCONFIRMED } from "../lib/pushRetryQueue.js";
import { THREAD_SAFETY_SOURCE, SAFE_RETURN_SOURCE, _setTestEndWhenNoLongerTrue } from "../lib/pushRetrySafety.js";
import { PushRetryQueue, MAX_PROVIDER_WAIT_MS, pushLifetimeMs, pushIsBacked, WAIT_TOO_LONG, ATTEMPTS_USED_UP, PUSH_NOT_WANTED_NOW, ACCEPTED_UNCONFIRMED, NO_STATUS_YET, PUSH_USEFUL_FOR_MS, OUTCOME_UNKNOWN, RESEND_WHEN_ACCEPTANCE_UNKNOWN, pushRetryClass, _setTestClearDeadTokens, _setTestNow, _setTestCleanupWarn, _setTestSendPush, _formatDeadTokenErrors } from "../lib/pushRetryQueue.js";
import { _setTestFetch, _setTestPushTimeoutMs } from "../lib/push.js";
import { _setTestRetryAudience as _allowRetryAudience } from "../lib/pushRetryQueue.js";

// These tests were written when InvalidCredentials deleted the address, and use it to drive the
// cleanup machinery. Owner decision J (2026-12-18) keeps the address; the cases at the end of
// this file that say so run with the setting as shipped.
import { _setTestKeepAddressOnInvalidCredentials as _keepOnInvalid, _setTestKeepAddressOnInvalidCredentials } from "../lib/push.js";
import { before as _beforeAll, after as _afterAll } from "node:test";
_beforeAll(() => _keepOnInvalid(false));
_afterAll(() => _keepOnInvalid(null));
// The fakes in this file do not model accounts, blocks or trips. The retry's audience check is
// exercised with the real readers in notificationCutover.db.test.ts (S8) and by name below.
_allowRetryAudience(async () => true);

// ── Constants ──────────────────────────────────────────────────────────────────

const USER_ID      = "cc000000-0001-0001-0001-000000000001";
const QUEUE_ROW_ID = "cc000000-0002-0002-0002-000000000002";
const NOTIF_ID     = "cc000000-0003-0003-0003-000000000003";
const ATTEMPT_ID   = "cc000000-0004-0004-0004-000000000004";
const PUSH_TOKEN    = "ExponentPushToken[retryQueueTest01]";
const LIVE_TOKEN_B  = "ExponentPushToken[retryQueueTest02]";
const DEAD_TOKEN    = "ExponentPushToken[retryQueueTestDead]";
const DEAD_TOKEN_IC = "ExponentPushToken[retryQueueTestDeadIC]";

const BASE_PAYLOAD = { title: "Retry Test", body: "Push retry queue unit test" };

// ── Fake Supabase client ───────────────────────────────────────────────────────
//
// Supports the exact query patterns used by PushRetryQueue:
//
//   INSERT  — enqueue()
//   UPDATE … .eq("status","processing") .lt()  .select("id") — recoverStaleProcessing()
//   UPDATE … .eq("status","queued")     .lte() .select()     — claim (returns queueRows)
//   UPDATE … .eq("id", id)                                   — finalise() / re-queue
//
// The claim step is the only UPDATE+select() on push_retry_queue. It returns
// queueRows filtered by the eq("status","queued") filter. stale-recovery's
// eq("status","processing") naturally yields [] because test rows start as "queued".

interface UpdateCall {
  table:     string;
  patch:     Record<string, unknown>;
  filters:   Record<string, unknown>;
  inFilters: Record<string, unknown[]>;
  ltFilters: Record<string, unknown>;
}

interface DeleteCall {
  table:    string;
  filters:  Record<string, unknown>;
  inFilters: Record<string, unknown[]>;
}

interface FakeClientOpts {
  /** push_notifications_enabled flag value returned by the feature_flags table (default: true) */
  pushEnabled?: boolean;
  /** The notifications row a retry reads before sending. Omitted: the table answers as any unmodelled table does. */
  notice?: Record<string, unknown> | null;
  /** Make the notifications read fail. */
  noticeError?: { message: string };
  /** What the recipient's device rows hold now (a safety retry reads them). Omitted: the addresses queued for that person. */
  currentAddresses?: () => string[] | { message: string };
  /** Answers for other tables a retry reads (message_thread_members, safe_return_sessions): the `data` of the reply. */
  tables?: Record<string, () => unknown>;
  /** How many of the next final writes (status sent or failed) are stored while their reply is lost. */
  loseFinalReplies?: number;
  /** How many of the next final writes are lost before they are stored. */
  dropFinalWrites?: number;
  /** How many of the next plain reads of push_retry_queue (the read-back after a final write) fail. */
  failQueueReads?: number;
  /** The push switch cannot be read. */
  pushSwitchUnreadable?: boolean;
}

function makeFakeClient(queueRows: Record<string, unknown>[] = [], opts: FakeClientOpts = {}) {
  const { pushEnabled = true } = opts;
  const insertedRows: Record<string, Record<string, unknown>[]> = {};
  const updateCalls:  UpdateCall[] = [];
  const deleteCalls:  DeleteCall[] = [];

  function builder(tableName: string) {
    let pendingInsert: unknown = null;
    let pendingUpdate: Record<string, unknown> | null = null;
    let isDelete      = false;
    let hasSelect     = false;
    const eqFilters:  Record<string, unknown>   = {};
    const inFilters:  Record<string, unknown[]>  = {};
    const lteFilters: Record<string, unknown>   = {};
    const ltFilters:  Record<string, unknown>   = {};

    const b: Record<string, unknown> = {
      select(_cols?: string)          { hasSelect = true; return b; },
      insert(row: unknown)            {
        pendingInsert = row;
        (insertedRows[tableName] ??= []).push(
          ...(Array.isArray(row) ? row : [row as Record<string, unknown>])
        );
        return b;
      },
      update(patch: Record<string, unknown>) { pendingUpdate = patch; return b; },
      delete()                        { isDelete = true; return b; },
      eq(col: string, val: unknown)   { eqFilters[col] = val; return b; },
      in(col: string, vals: unknown[]) { inFilters[col] = vals; return b; },
      neq()                           { return b; },
      order()                         { return b; },
      is()                            { return b; },
      gt()                            { return b; },
      limit()                         { return b; },
      lt(col: string, val: unknown)   { ltFilters[col]  = val; return b; },
      lte(col: string, val: unknown)  { lteFilters[col] = val; return b; },
      // maybeSingle() is used by isFlagEnabled for the feature_flags SELECT.
      maybeSingle() { return resolve(); },
      then(onF: (v: unknown) => unknown, onR: (e: unknown) => unknown) {
        return resolve().then(onF, onR);
      },
    };

    /** Apply all recorded filters (eq, lte, lt) to a row — used for SELECT and UPDATE+select. */
    function matchesFilters(r: Record<string, unknown>): boolean {
      for (const [k, v] of Object.entries(eqFilters)) {
        if (r[k] !== v) return false;
      }
      for (const [k, v] of Object.entries(lteFilters)) {
        // ISO timestamp strings compare correctly with JS string ordering.
        if (!((r[k] as string) <= (v as string))) return false;
      }
      for (const [k, v] of Object.entries(ltFilters)) {
        if (!((r[k] as string) < (v as string))) return false;
      }
      return true;
    }

    async function resolve(): Promise<{ data: unknown; error: null; count?: number }> {
      // INSERT
      if (pendingInsert !== null) {
        const row = Array.isArray(pendingInsert) ? pendingInsert[0] : pendingInsert;
        return { data: { id: `${tableName}-new`, ...(row as object) }, error: null };
      }

      // DELETE
      if (isDelete) {
        deleteCalls.push({ table: tableName, filters: { ...eqFilters }, inFilters: { ...inFilters } });
        return { data: null, error: null };
      }

      // UPDATE
      if (pendingUpdate !== null) {
        updateCalls.push({
          table:     tableName,
          patch:     pendingUpdate,
          filters:   { ...eqFilters },
          inFilters: { ...inFilters },
          ltFilters: { ...ltFilters },
        });

        // The claim step: UPDATE push_retry_queue … .eq("status","queued") .lte("next_retry_at",now) … .select()
        // Returns only queueRows that pass all filters (eq + lte + lt) so processItem() works on
        // the correct set — rows with a future next_retry_at are excluded.
        if (tableName === "push_retry_queue" && hasSelect) {
          const final = pendingUpdate.status === "sent" || pendingUpdate.status === "failed";
          if (final && (opts.dropFinalWrites ?? 0) > 0) { opts.dropFinalWrites!--; updateCalls.pop(); return { data: null, error: { message: "connection reset" } as never }; }
          const matched = queueRows.filter(matchesFilters);
          for (const row of matched) Object.assign(row, pendingUpdate);
          if (final && (opts.loseFinalReplies ?? 0) > 0) { opts.loseFinalReplies!--; return { data: null, error: { message: "reply lost" } as never }; }
          return { data: matched, error: null };
        }
        return { data: null, error: null };
      }

      // The standard retry fixtures model a device that remains registered.
      // Revoked, reassigned and unreadable cases use the separate registry fixtures.
      // A safety retry asks for the recipient's addresses as they are now.
      if (tableName === "notification_devices" && typeof eqFilters.user_id === "string") {
        const now = opts.currentAddresses?.()
          ?? queueRows.filter((r) => r.user_id === eqFilters.user_id).flatMap((r) => r.tokens as string[]);
        if (!Array.isArray(now)) return { data: null, error: now as never };
        return { data: [...new Set(now)].map((push_token) => ({ push_token })), error: null };
      }
      if (tableName === "profiles" && typeof eqFilters.id === "string") return { data: null, error: null };
      if (tableName === "notification_devices" || tableName === "profiles") {
        const tokens = new Map<string, unknown>();
        for (const row of queueRows) {
          const held = opts.currentAddresses?.();
          for (const token of [...(row.tokens as string[]), ...(Array.isArray(held) ? held : [])]) {
            if (inFilters.push_token?.includes(token)) tokens.set(token, row.user_id);
          }
        }
        const data = [...tokens].map(([push_token, user_id]) => ({ push_token, user_id }));
        return { data, count: data.length, error: null };
      }
      // SELECT (no pending mutation)
      if (tableName === "push_retry_queue") {
        if ((opts.failQueueReads ?? 0) > 0) { opts.failQueueReads!--; return { data: null, error: { message: "read timed out" } as never }; }
        const matched = queueRows.filter(matchesFilters);
          for (const row of matched) Object.assign(row, pendingUpdate);
        return { data: matched, error: null };
      }
      if (tableName === "notifications" && ("notice" in opts || opts.noticeError)) {
        return { data: opts.notice ?? null, error: (opts.noticeError ?? null) as null };
      }
      // feature_flags: isFlagEnabled reads push_notifications_enabled here.
      if (tableName === "feature_flags") {
        if (opts.pushSwitchUnreadable) return { data: null, error: { message: "flags unreadable" } as never };
        return { data: { enabled: pushEnabled }, error: null };
      }
      if (opts.tables?.[tableName]) return { data: opts.tables[tableName]!() as never, error: null };
      return { data: [], error: null };
    }

    return b;
  }

  return {
    from: builder as unknown as (t: string) => ReturnType<typeof builder>,
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
    /** All rows passed to insert(), keyed by table name. */
    get insertedRows() { return insertedRows; },
    /** Every update() call recorded in order, with patch, eq, and in filters. */
    get updateCalls()  { return updateCalls; },
    /** Every delete() call recorded in order, with eq and in filters. */
    get deleteCalls()  { return deleteCalls; },
  };
}

// ── Fetch mock helpers ─────────────────────────────────────────────────────────

/** Expo push API returns 200 with a single "ok" ticket. */
function expoOkFetch(): typeof fetch {
  return async () =>
    new Response(
      JSON.stringify({ data: [{ status: "ok", id: "rcpt-ok" }] }),
      { status: 200 },
    ) as unknown as Response;
}

/** Expo push API returns 503 → retryable: true. */
function expo503Fetch(): typeof fetch {
  return async () =>
    new Response("Service Unavailable", { status: 503 }) as unknown as Response;
}

afterEach(() => {
  _setTestFetch(null);
  _setTestSendPush(null);
  _setTestClearDeadTokens(null);
  _setTestCleanupWarn(null);
});

// ─────────────────────────────────────────────────────────────────────────────
// 1 & 2 — enqueue()
// ─────────────────────────────────────────────────────────────────────────────

describe("PushRetryQueue.enqueue()", () => {
  it("inserts a row with attempt_count=1, status=queued, and next_retry_at ≈ now+5s", async () => {
    const client = makeFakeClient();
    const queue  = new PushRetryQueue(client as never);

    const before = Date.now();
    await queue.enqueue({
      notificationId:    NOTIF_ID,
      userId:            USER_ID,
      tokens:            [PUSH_TOKEN],
      payload:           BASE_PAYLOAD,
      deliveryAttemptId: ATTEMPT_ID,
      lastError:         "initial push failed",
    });
    const after = Date.now();

    const rows = client.insertedRows["push_retry_queue"] ?? [];
    assert.equal(rows.length, 1, "exactly one row inserted");

    const row = rows[0];
    assert.equal(row.attempt_count,        1,        "attempt_count must be 1");
    assert.equal(row.max_attempts,         3,        "max_attempts must be 3");
    assert.equal(row.status,               "queued", "status must be queued");
    assert.equal(row.user_id,              USER_ID);
    assert.equal(row.notification_id,      NOTIF_ID);
    assert.equal(row.delivery_attempt_id,  ATTEMPT_ID);
    assert.equal(row.last_error,           "initial push failed");
    assert.deepEqual(row.tokens,           [PUSH_TOKEN]);

    // next_retry_at should be ≈ now + 5 seconds
    const nextMs    = new Date(row.next_retry_at as string).getTime();
    const expectMin = before + 4_800;  // 5s − 200ms tolerance
    const expectMax = after  + 5_300;  // 5s + 300ms tolerance
    assert.ok(
      nextMs >= expectMin && nextMs <= expectMax,
      `next_retry_at ${row.next_retry_at} must be ≈ now+5s (window ${expectMin}–${expectMax})`,
    );
  });

  it("stores null last_error and null FK fields when not provided", async () => {
    const client = makeFakeClient();
    const queue  = new PushRetryQueue(client as never);

    await queue.enqueue({
      notificationId:    null,
      userId:            USER_ID,
      tokens:            [PUSH_TOKEN],
      payload:           BASE_PAYLOAD,
      deliveryAttemptId: null,
      // lastError omitted
    });

    const row = (client.insertedRows["push_retry_queue"] ?? [])[0];
    assert.ok(row,                                     "row must be inserted");
    assert.equal(row.last_error,           null,       "last_error must be null when omitted");
    assert.equal(row.notification_id,      null,       "notification_id must be null");
    assert.equal(row.delivery_attempt_id,  null,       "delivery_attempt_id must be null");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3 — processQueue() succeeds on retry
// ─────────────────────────────────────────────────────────────────────────────

describe("PushRetryQueue.processQueue() — success on retry", () => {
  it("marks queue row and delivery_attempt as 'sent' when Expo accepts the push", async () => {
    // Row represents attempt 1 having already failed; this processQueue() run is attempt 2.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoOkFetch());
    await queue.processQueue();

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    // finalise() marks the queue row "sent"
    const sentUpdate = prqUpdates.find((c) => c.patch.status === "sent");
    assert.ok(sentUpdate,                               "push_retry_queue must be updated to 'sent'");
    assert.equal(sentUpdate.filters.id,  QUEUE_ROW_ID, "update must target the correct row by id");
    assert.equal(sentUpdate.patch.attempt_count, 2,    "attempt_count must be 2 (the retry attempt)");

    // finalise() also marks the delivery_attempt "sent"
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0,                   "notification_delivery_attempts must be updated");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "sent",        "delivery_attempt status must be 'sent'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID,    "delivery_attempt update must target correct id");
    assert.deepEqual(
      ndaUpdate.patch.metadata,
      { retryAttempts: 2, pushTicketAccepted: true, pushTicketIds: ["rcpt-ok"] },
      "metadata.retryAttempts must be 2 for a mid-sequence success on attempt 2 (not 1 from a pre-increment bug)",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3b — processQueue() skips delivery when push_notifications_enabled is false
// ─────────────────────────────────────────────────────────────────────────────

describe("PushRetryQueue.processQueue() — push kill-switch", () => {
  it("leaves queued rows untouched when push_notifications_enabled is false", async () => {
    // A row sitting in the queue, ready to retry.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    // Build a fake client where the feature_flags table says push is disabled.
    const client = makeFakeClient([queueRow], { pushEnabled: false });
    const queue  = new PushRetryQueue(client as never);

    // Track whether Expo was called.
    let sendPushCalled = false;
    _setTestSendPush(async () => {
      sendPushCalled = true;
      return { sent: 1, errors: [], retryable: false };
    });

    await queue.processQueue();

    // Expo must not be called — delivery is suppressed by the kill switch.
    assert.equal(sendPushCalled, false, "Expo push must not be called when flag is false");

    // The queue row must NOT have been claimed (status flipped to 'processing').
    const claimUpdates = client.updateCalls.filter(
      (c) => c.table === "push_retry_queue" && c.patch.status === "processing",
    );
    assert.equal(claimUpdates.length, 0, "queue row must not be claimed while push is disabled");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4 — processQueue() exhausts all 3 attempts
// ─────────────────────────────────────────────────────────────────────────────

describe("PushRetryQueue.processQueue() — exhaust all attempts", () => {
  it("marks queue row and delivery_attempt 'failed' after attempt 3 with retryable error", async () => {
    // attempt_count=2 means attempts 1+2 already failed; this run is the 3rd and final attempt.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       2,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expo503Fetch());   // Expo 5xx → retryable: true
    await queue.processQueue();

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    // finalise() must mark the row "failed"
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate,                                "push_retry_queue must be updated to 'failed'");
    assert.equal(failedUpdate.filters.id,   QUEUE_ROW_ID, "update must target the correct row by id");
    assert.equal(failedUpdate.patch.attempt_count, 3,     "attempt_count must be 3 (final attempt)");

    // Must NOT re-queue (only finalise, not re-queue)
    // Use filters.id to distinguish from recoverStaleProcessing's patch.status="queued"
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID
    );
    assert.ok(!requeued, "must NOT re-queue the row after exhausting max_attempts");

    // Delivery attempt must also be marked failed
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0,                      "notification_delivery_attempts must be updated");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "failed",         "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID,       "delivery_attempt update must target correct id");
    // error_message must mirror last_error — a regression in finalise() would leave it null
    assert.equal(
      ndaUpdate.patch.error_message,
      "failed after 3 attempts",
      "delivery_attempt error_message must match the queue row last_error ('failed after 3 attempts')",
    );
    // metadata.retryAttempts must be 3 — the exhaustion path must write the same count as the partial-success path
    assert.deepEqual(
      ndaUpdate.patch.metadata,
      { retryAttempts: 3 },
      "delivery_attempt metadata must record retryAttempts: 3 when all attempts are exhausted",
    );
  });

  it("delivery_attempt error_message matches last_error on queue row when retryable exhaustion ends the final attempt", async () => {
    // Focused regression guard: both the queue row (last_error) and the
    // delivery-attempt row (error_message) must carry exactly the same string
    // when retryable exhaustion finalises the last attempt.  A bug in finalise()
    // could write one without the other, or write different values.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       2,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expo503Fetch());   // Expo 5xx → retryable: true
    await queue.processQueue();

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");

    // Locate the finalise() update on the queue row
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed'");

    // Locate the finalise() update on the delivery-attempt row
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status,  "failed",  "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,    ATTEMPT_ID, "delivery_attempt update must target the correct id");

    // The two error values must be identical — not just individually non-null
    const queueLastError     = failedUpdate.patch.last_error;
    const attemptErrorMsg    = ndaUpdate.patch.error_message;
    assert.equal(queueLastError,  "failed after 3 attempts", "queue last_error must be 'failed after 3 attempts'");
    assert.equal(attemptErrorMsg, queueLastError,             "delivery_attempt error_message must match queue last_error exactly");
    // metadata.retryAttempts must be 3 — the exhaustion path must write the same count as the partial-success path
    assert.deepEqual(
      ndaUpdate.patch.metadata,
      { retryAttempts: 3 },
      "delivery_attempt metadata must record retryAttempts: 3 when all attempts are exhausted",
    );
  });

  it("sets last_error to 'failed after 3 attempts' when attempt_count=2 and Expo returns 503 (retryable)", async () => {
    // attempt_count=2 means attempts 1 and 2 already failed; this run is the 3rd and final attempt.
    // Expo returns 503 (retryable: true).  Because max_attempts is exhausted, the row must be
    // finalised as 'failed' with last_error === "failed after 3 attempts" — not empty, not the
    // generic "non-retryable error" message, and not left as the prior re-queue error.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       2,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expo503Fetch());   // Expo 5xx → retryable: true
    await queue.processQueue();

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    // The finalise() call must mark the row 'failed'
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed' when retryable error exhausts all attempts");
    assert.equal(failedUpdate.filters.id,      QUEUE_ROW_ID, "failed update must target the correct queue row");
    assert.equal(failedUpdate.patch.attempt_count, 3,        "attempt_count must be 3 (the final attempt number)");

    // last_error must be exactly the retryable-exhaustion message
    assert.equal(
      failedUpdate.patch.last_error,
      "failed after 3 attempts",
      "last_error must be 'failed after 3 attempts' when a retryable error exhausts all retries",
    );

    // Must NOT re-queue — max_attempts reached
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(!requeued, "must NOT re-queue the row after all attempts are exhausted");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5 — processQueue() re-queues with exponential delay
// ─────────────────────────────────────────────────────────────────────────────

describe("PushRetryQueue.processQueue() — re-queue with exponential delay", () => {
  it("re-queues with attempt_count=2 and next_retry_at ≈ now+15s on second retryable failure", async () => {
    // attempt_count=1 means attempt 1 already failed; this run is attempt 2 (still has attempt 3 left).
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    const before = Date.now();
    _setTestFetch(expo503Fetch());   // Expo 5xx → retryable: true
    await queue.processQueue();
    const after = Date.now();

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    // Must re-queue — identified by filters.id=QUEUE_ROW_ID to distinguish from
    // recoverStaleProcessing's patch.status="queued" (which uses filters.status="processing")
    const requeuedUpdate = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID
    );
    assert.ok(requeuedUpdate,                                        "must re-queue the row on retryable failure with remaining attempts");
    assert.equal(requeuedUpdate.patch.attempt_count, 2,              "attempt_count must increment to 2");
    assert.equal(requeuedUpdate.patch.last_error,    "retryable failure");

    // next_retry_at should be ≈ now + 15s (RETRY_DELAYS_SECONDS[1])
    const nextMs    = new Date(requeuedUpdate.patch.next_retry_at as string).getTime();
    const expectMin = before + 14_700; // 15s − 300ms tolerance
    const expectMax = after  + 15_500; // 15s + 500ms tolerance
    assert.ok(
      nextMs >= expectMin && nextMs <= expectMax,
      `next_retry_at must be ≈ now+15s; got ${requeuedUpdate.patch.next_retry_at} (window ${expectMin}–${expectMax})`,
    );

    // Must NOT mark as failed
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(!failedUpdate, "must NOT mark as failed when attempts remain");

    // Must NOT update notification_delivery_attempts — only finalise() does that
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.equal(ndaUpdates.length, 0, "must NOT update delivery_attempt on re-queue (only on final resolution)");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6 — Dead-token clearing during retries
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Expo returns a 200 with per-token error tickets for dead tokens.
 * DeviceNotRegistered and InvalidCredentials both mean the token is
 * permanently invalid and must be wiped from the three storage tables.
 */
function expoDeadTokenFetch(errorCode: "DeviceNotRegistered" | "InvalidCredentials"): typeof fetch {
  return async () =>
    new Response(
      JSON.stringify({
        data: [{
          status:  "error",
          message: `The push notification service reported that the push token is invalid: ${errorCode}`,
          details: { error: errorCode },
        }],
      }),
      { status: 200 },
    ) as unknown as Response;
}

/**
 * Expo returns a 200 with two tickets: the first token delivered ('ok'),
 * the second is DeviceNotRegistered (dead).  Used to exercise the partial-
 * success path where dead-token cleanup must still run even though sent > 0.
 */
function expoPartialSuccessFetch(): typeof fetch {
  return async () =>
    new Response(
      JSON.stringify({
        data: [
          { status: "ok", id: "rcpt-partial-ok" },
          {
            status:  "error",
            message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
            details: { error: "DeviceNotRegistered" },
          },
        ],
      }),
      { status: 200 },
    ) as unknown as Response;
}

/**
 * Expo returns a 200 with two tickets: the first token delivered ('ok'),
 * the second is InvalidCredentials (dead).  Mirrors expoPartialSuccessFetch()
 * but uses InvalidCredentials as the dead-token error code.
 */
function expoPartialSuccessICFetch(): typeof fetch {
  return async () =>
    new Response(
      JSON.stringify({
        data: [
          { status: "ok", id: "rcpt-partial-ok-ic" },
          {
            status:  "error",
            message: "The push notification service reported that the push token is invalid: InvalidCredentials",
            details: { error: "InvalidCredentials" },
          },
        ],
      }),
      { status: 200 },
    ) as unknown as Response;
}

describe("PushRetryQueue.processQueue() — dead-token clearing on retry", () => {
  it("clears DeviceNotRegistered tokens from all three tables and finalises the queue row as 'failed'", async () => {
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoDeadTokenFetch("DeviceNotRegistered"));
    await queue.processQueue();

    // profiles — nulled out via update().in()
    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for dead token");
    assert.deepEqual(
      profileUpdate.inFilters["expo_push_token"],
      [PUSH_TOKEN],
      "profiles update must target the dead token",
    );

    // notification_devices — row deleted via delete().in()
    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices row must be deleted for dead token");
    assert.deepEqual(
      deviceDelete.inFilters["push_token"],
      [PUSH_TOKEN],
      "notification_devices delete must target the dead token",
    );

    // rent_buddy_profiles — nulled out via update().in()
    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for dead token");
    assert.deepEqual(
      rentUpdate.inFilters["expo_push_token"],
      [PUSH_TOKEN],
      "rent_buddy_profiles update must target the dead token",
    );

    // Queue row must be finalised as 'failed' (non-retryable — not re-queued)
    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed'");
    assert.equal(failedUpdate.filters.id, QUEUE_ROW_ID, "failed update must target the correct row");
    assert.equal(
      failedUpdate.patch.last_error,
      "DeviceNotRegistered \u00d7 1",
      "last_error must name the specific dead-token error code and count",
    );

    // Must NOT re-queue — token is dead, retrying would be wasteful
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(!requeued, "must NOT re-queue a row whose token is permanently dead");
  });

  it("records DeviceNotRegistered in last_error when dead token is found on the final attempt (attempt_count=2)", async () => {
    // attempt_count=2 means two prior failures; this run is attempt 3 — the final attempt.
    // Expo returns DeviceNotRegistered, which is non-retryable regardless of remaining attempts.
    // last_error on the finalised 'failed' row must name the dead-token code, not be empty.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       2,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoDeadTokenFetch("DeviceNotRegistered"));
    await queue.processQueue();

    // ── Dead-token cleanup must run even on the final attempt ─────────────────

    // profiles.expo_push_token nulled via update().in([PUSH_TOKEN])
    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for dead token on final attempt");
    assert.deepEqual(
      profileUpdate.inFilters["expo_push_token"],
      [PUSH_TOKEN],
      "profiles update must target the dead token",
    );

    // notification_devices row deleted via delete().in([PUSH_TOKEN])
    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices row must be deleted for dead token on final attempt");
    assert.deepEqual(
      deviceDelete.inFilters["push_token"],
      [PUSH_TOKEN],
      "notification_devices delete must target the dead token",
    );

    // rent_buddy_profiles.expo_push_token nulled via update().in([PUSH_TOKEN])
    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for dead token on final attempt");
    assert.deepEqual(
      rentUpdate.inFilters["expo_push_token"],
      [PUSH_TOKEN],
      "rent_buddy_profiles update must target the dead token",
    );

    // ── Queue row must be finalised as 'failed' with last_error naming the code ─

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed' on final attempt with dead token");
    assert.equal(failedUpdate.filters.id, QUEUE_ROW_ID, "failed update must target the correct queue row");
    assert.equal(failedUpdate.patch.attempt_count, 3, "attempt_count must be 3 (the final attempt)");

    // last_error must be non-empty and name the dead-token error code
    const lastError = failedUpdate.patch.last_error as string;
    assert.ok(lastError && lastError.length > 0, "last_error must be non-empty when a dead token is found");
    assert.ok(
      lastError.includes("DeviceNotRegistered"),
      `last_error must name the dead-token error code; got: ${lastError}`,
    );
    assert.equal(
      lastError,
      "DeviceNotRegistered \u00d7 1",
      "last_error must be exactly 'DeviceNotRegistered × 1'",
    );

    // Must NOT be re-queued — token is dead and max_attempts reached
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(!requeued, "must NOT re-queue when the token is dead and max_attempts is reached");

    // ── Delivery attempt must also be finalised as 'failed' ───────────────────
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated on final-attempt dead token");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
    // error_message must mirror last_error — a regression in finalise() would leave it null
    assert.equal(
      ndaUpdate.patch.error_message,
      "DeviceNotRegistered \u00d7 1",
      "delivery_attempt error_message must match last_error ('DeviceNotRegistered × 1') on dead-token final attempt",
    );
  });

  it("clears InvalidCredentials tokens from all three tables and finalises as 'failed'", async () => {
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoDeadTokenFetch("InvalidCredentials"));
    await queue.processQueue();

    // All three tables must have been cleaned up
    assert.ok(
      client.updateCalls.some((c) => c.table === "profiles" && c.patch.expo_push_token === null),
      "profiles.expo_push_token must be cleared for InvalidCredentials token",
    );
    assert.ok(
      client.deleteCalls.some((c) => c.table === "notification_devices"),
      "notification_devices row must be deleted for InvalidCredentials token",
    );
    assert.ok(
      client.updateCalls.some((c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null),
      "rent_buddy_profiles.expo_push_token must be cleared for InvalidCredentials token",
    );

    // Row must be finalised as failed, never re-queued
    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");
    const failedUpdateIC = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(
      failedUpdateIC,
      "push_retry_queue must be finalised as 'failed' for InvalidCredentials",
    );
    assert.equal(
      failedUpdateIC.patch.last_error,
      "InvalidCredentials \u00d7 1",
      "last_error must name the specific dead-token error code and count",
    );
    assert.ok(
      !prqUpdates.some((c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID),
      "must NOT re-queue a row whose token reported InvalidCredentials",
    );
  });

  it("records InvalidCredentials in last_error when dead token is found on the final attempt (attempt_count=2)", async () => {
    // attempt_count=2 means two prior failures; this run is attempt 3 — the final attempt.
    // Expo returns InvalidCredentials, which is non-retryable regardless of remaining attempts.
    // last_error on the finalised 'failed' row must name the dead-token code ("InvalidCredentials × 1"),
    // not be empty or swallowed.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [DEAD_TOKEN_IC],
      payload:             BASE_PAYLOAD,
      attempt_count:       2,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoDeadTokenFetch("InvalidCredentials"));
    await queue.processQueue();

    // ── Queue row must be finalised as 'failed' with last_error naming the code ─

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed' on final attempt with InvalidCredentials");
    assert.equal(failedUpdate.filters.id,      QUEUE_ROW_ID, "failed update must target the correct queue row");
    assert.equal(failedUpdate.patch.attempt_count, 3,        "attempt_count must be 3 (the final attempt)");

    // last_error must be exactly "InvalidCredentials × 1" — not empty, not swallowed
    assert.equal(
      failedUpdate.patch.last_error,
      "InvalidCredentials \u00d7 1",
      "last_error must be 'InvalidCredentials × 1' when InvalidCredentials token is found on the final attempt",
    );

    // Must NOT be re-queued — token is permanently dead and max_attempts reached
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(!requeued, "must NOT re-queue when the token is InvalidCredentials and max_attempts is reached");

    // ── Delivery attempt must also be finalised as 'failed' ───────────────────
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated on final-attempt InvalidCredentials");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
    // error_message must mirror last_error — a regression in finalise() would leave it null
    assert.equal(
      ndaUpdate.patch.error_message,
      "InvalidCredentials \u00d7 1",
      "delivery_attempt error_message must match last_error ('InvalidCredentials × 1') on dead-token final attempt",
    );

    // ── Dead-token cleanup must have run for all three tables ─────────────────
    // clearDeadTokens is gated only on deadTokens.length > 0, not attempt count.
    // Verify it fired even though this was the final (exhausted) attempt.
    assert.ok(
      client.updateCalls.some(
        (c) => c.table === "profiles" &&
               c.patch.expo_push_token === null &&
               Array.isArray(c.inFilters["expo_push_token"]) &&
               (c.inFilters["expo_push_token"] as string[]).includes(DEAD_TOKEN_IC),
      ),
      "profiles.expo_push_token must be nulled for DEAD_TOKEN_IC on the final InvalidCredentials attempt",
    );
    assert.ok(
      client.deleteCalls.some(
        (c) => c.table === "notification_devices" &&
               Array.isArray(c.inFilters["push_token"]) &&
               (c.inFilters["push_token"] as string[]).includes(DEAD_TOKEN_IC),
      ),
      "notification_devices row must be deleted for DEAD_TOKEN_IC on the final InvalidCredentials attempt",
    );
    assert.ok(
      client.updateCalls.some(
        (c) => c.table === "rent_buddy_profiles" &&
               c.patch.expo_push_token === null &&
               Array.isArray(c.inFilters["expo_push_token"]) &&
               (c.inFilters["expo_push_token"] as string[]).includes(DEAD_TOKEN_IC),
      ),
      "rent_buddy_profiles.expo_push_token must be nulled for DEAD_TOKEN_IC on the final InvalidCredentials attempt",
    );
  });

  /**
   * Expo returns a 200 with two error tickets: the first token is
   * DeviceNotRegistered and the second is InvalidCredentials.  This exercises
   * the grouping logic that must name BOTH codes (with counts) in last_error.
   */
  function expoMixedDeadTokenFetch(): typeof fetch {
    return async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              status:  "error",
              message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
              details: { error: "DeviceNotRegistered" },
            },
            {
              status:  "error",
              message: "The push notification service reported that the push token is invalid: InvalidCredentials",
              details: { error: "InvalidCredentials" },
            },
          ],
        }),
        { status: 200 },
      ) as unknown as Response;
  }

  it("names both DeviceNotRegistered and InvalidCredentials codes in last_error for a mixed-failure batch", async () => {
    // Two tokens in the batch; Expo reports one DeviceNotRegistered (PUSH_TOKEN)
    // and one InvalidCredentials (DEAD_TOKEN).  Both are non-retryable dead tokens,
    // so: both wiped from all three tables, row finalised 'failed', NOT re-queued,
    // and last_error must contain both codes with their counts.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, DEAD_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoMixedDeadTokenFetch());
    await queue.processQueue();

    // ── Both tokens must be wiped from all three tables ───────────────────────

    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for both dead tokens");
    assert.deepEqual(
      [...(profileUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [PUSH_TOKEN, DEAD_TOKEN].sort(),
      "profiles update must target both dead tokens",
    );

    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for both dead tokens");
    assert.deepEqual(
      [...(deviceDelete.inFilters["push_token"] as string[])].sort(),
      [PUSH_TOKEN, DEAD_TOKEN].sort(),
      "notification_devices delete must target both dead tokens",
    );

    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for both dead tokens");
    assert.deepEqual(
      [...(rentUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [PUSH_TOKEN, DEAD_TOKEN].sort(),
      "rent_buddy_profiles update must target both dead tokens",
    );

    // ── Queue row must be finalised as 'failed' — never re-queued ─────────────
    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed' for mixed dead-token batch");
    assert.equal(failedUpdate.filters.id, QUEUE_ROW_ID, "failed update must target the correct queue row");

    // last_error must name both codes with their respective counts.
    // The grouping preserves insertion order: DeviceNotRegistered first, then InvalidCredentials.
    const lastError = failedUpdate.patch.last_error as string;
    assert.ok(
      lastError.includes("DeviceNotRegistered \u00d7 1"),
      `last_error must include "DeviceNotRegistered × 1"; got: ${lastError}`,
    );
    assert.ok(
      lastError.includes("InvalidCredentials \u00d7 1"),
      `last_error must include "InvalidCredentials × 1"; got: ${lastError}`,
    );

    // Must NOT be re-queued — all tokens are permanently dead
    assert.ok(
      !prqUpdates.some((c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID),
      "must NOT re-queue a row where all tokens are permanently dead (mixed error codes)",
    );

    // ── Delivery attempt must also be finalised as 'failed' ───────────────────
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
    // error_message must carry both dead-token codes — a regression in finalise() that
    // truncates or drops error_message would pass the last_error assertions above but fail here.
    assert.ok(
      (ndaUpdate.patch.error_message as string).includes("DeviceNotRegistered \u00d7 1"),
      `delivery_attempt error_message must include "DeviceNotRegistered × 1"; got: ${ndaUpdate.patch.error_message}`,
    );
    assert.ok(
      (ndaUpdate.patch.error_message as string).includes("InvalidCredentials \u00d7 1"),
      `delivery_attempt error_message must include "InvalidCredentials × 1"; got: ${ndaUpdate.patch.error_message}`,
    );
  });

  it("mirrors both dead-token codes in delivery_attempt error_message on a non-final attempt (attempt_count=1)", async () => {
    // attempt_count=1 means this is the second attempt (newAttemptCount=2) — a re-queue would
    // still be possible by attempt count alone.  But dead tokens are non-retryable regardless,
    // so the row is finalised immediately.  This test confirms that finalise() copies last_error
    // into notification_delivery_attempts.error_message even in this mixed-code, non-final case.
    // A regression in finalise() would leave error_message null and silently hide both codes.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [DEAD_TOKEN, DEAD_TOKEN_IC],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoMixedDeadTokenFetch());
    await queue.processQueue();

    // ── Queue row must be finalised as 'failed' — never re-queued ─────────────
    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed' for mixed dead-token batch at attempt_count=1");
    assert.equal(failedUpdate.filters.id, QUEUE_ROW_ID, "failed update must target the correct queue row");

    // last_error must name both codes
    const lastError = failedUpdate.patch.last_error as string;
    assert.ok(
      lastError && lastError.includes("DeviceNotRegistered \u00d7 1"),
      `last_error must include "DeviceNotRegistered × 1"; got: ${lastError}`,
    );
    assert.ok(
      lastError.includes("InvalidCredentials \u00d7 1"),
      `last_error must include "InvalidCredentials × 1"; got: ${lastError}`,
    );

    // Must NOT be re-queued — dead tokens are non-retryable regardless of remaining attempts
    assert.ok(
      !prqUpdates.some((c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID),
      "must NOT re-queue a row where all tokens are permanently dead (mixed error codes, non-final attempt)",
    );

    // ── Delivery attempt error_message must mirror last_error ─────────────────
    // This is the core regression guard: finalise() must copy last_error into error_message.
    // If it does not, error_message will be null and both codes will be silently lost.
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated for mixed dead-token batch");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
    const ndaErrorMsg = ndaUpdate.patch.error_message as string;
    assert.ok(
      ndaErrorMsg && ndaErrorMsg.includes("DeviceNotRegistered \u00d7 1"),
      `delivery_attempt error_message must include "DeviceNotRegistered × 1"; got: ${ndaErrorMsg}`,
    );
    assert.ok(
      ndaErrorMsg.includes("InvalidCredentials \u00d7 1"),
      `delivery_attempt error_message must include "InvalidCredentials × 1"; got: ${ndaErrorMsg}`,
    );
  });

  it("names both DeviceNotRegistered and InvalidCredentials in last_error on the final attempt (attempt_count=2)", async () => {
    // attempt_count=2 means two prior failures; this run is attempt 3 — the final attempt.
    // Two tokens: one DeviceNotRegistered (DEAD_TOKEN), one InvalidCredentials (DEAD_TOKEN_IC).
    // Both are non-retryable dead-token codes, so:
    //   • both wiped from all three storage tables
    //   • queue row finalised as 'failed' (not re-queued)
    //   • last_error must contain BOTH "DeviceNotRegistered × 1" and "InvalidCredentials × 1"
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [DEAD_TOKEN, DEAD_TOKEN_IC],
      payload:             BASE_PAYLOAD,
      attempt_count:       2,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoMixedDeadTokenFetch());
    await queue.processQueue();

    // ── Both tokens must be wiped from all three tables ───────────────────────

    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for both dead tokens on final attempt");
    assert.deepEqual(
      [...(profileUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [DEAD_TOKEN, DEAD_TOKEN_IC].sort(),
      "profiles update must target both dead tokens",
    );

    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for both dead tokens on final attempt");
    assert.deepEqual(
      [...(deviceDelete.inFilters["push_token"] as string[])].sort(),
      [DEAD_TOKEN, DEAD_TOKEN_IC].sort(),
      "notification_devices delete must target both dead tokens",
    );

    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for both dead tokens on final attempt");
    assert.deepEqual(
      [...(rentUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [DEAD_TOKEN, DEAD_TOKEN_IC].sort(),
      "rent_buddy_profiles update must target both dead tokens",
    );

    // ── Queue row must be finalised as 'failed' — NOT re-queued ──────────────

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed' on final attempt with mixed dead tokens");
    assert.equal(failedUpdate.filters.id,      QUEUE_ROW_ID, "failed update must target the correct queue row");
    assert.equal(failedUpdate.patch.attempt_count, 3,        "attempt_count must be 3 (the final attempt)");

    // last_error must name BOTH codes with their respective counts.
    const lastError = failedUpdate.patch.last_error as string;
    assert.ok(
      lastError && lastError.length > 0,
      "last_error must be non-empty on final attempt with mixed dead tokens",
    );
    assert.ok(
      lastError.includes("DeviceNotRegistered \u00d7 1"),
      `last_error must include "DeviceNotRegistered × 1"; got: ${lastError}`,
    );
    assert.ok(
      lastError.includes("InvalidCredentials \u00d7 1"),
      `last_error must include "InvalidCredentials × 1"; got: ${lastError}`,
    );

    // Must NOT be re-queued — max_attempts reached and all tokens are permanently dead
    assert.ok(
      !prqUpdates.some((c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID),
      "must NOT re-queue on final attempt when all tokens are permanently dead (mixed error codes)",
    );

    // ── Delivery attempt must also be finalised as 'failed' ───────────────────
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated on final mixed dead-token attempt");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
    // error_message must mirror last_error — both codes must appear there too
    const ndaErrorMsg = ndaUpdate.patch.error_message as string;
    assert.ok(
      ndaErrorMsg && ndaErrorMsg.includes("DeviceNotRegistered \u00d7 1"),
      `delivery_attempt error_message must include "DeviceNotRegistered × 1"; got: ${ndaErrorMsg}`,
    );
    assert.ok(
      ndaErrorMsg.includes("InvalidCredentials \u00d7 1"),
      `delivery_attempt error_message must include "InvalidCredentials × 1"; got: ${ndaErrorMsg}`,
    );
  });

  /**
   * Expo returns a 200 with two tickets, both DeviceNotRegistered.
   * The reduce accumulator must aggregate them into a single count of 2,
   * producing "DeviceNotRegistered × 2" — not "DeviceNotRegistered × 1, DeviceNotRegistered × 1".
   */
  function expoDualSameDeadTokenFetch(): typeof fetch {
    return async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              status:  "error",
              message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
              details: { error: "DeviceNotRegistered" },
            },
            {
              status:  "error",
              message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
              details: { error: "DeviceNotRegistered" },
            },
          ],
        }),
        { status: 200 },
      ) as unknown as Response;
  }

  it("aggregates two DeviceNotRegistered tickets into 'DeviceNotRegistered × 2' — not × 1 twice", async () => {
    // Two tokens in the batch; Expo reports DeviceNotRegistered for BOTH.
    // The reduce accumulator must merge them into a single entry with count 2,
    // so last_error is exactly "DeviceNotRegistered × 2".
    // This exercises the same-code-multiple-occurrences path in the lastErr formatter.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, LIVE_TOKEN_B],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoDualSameDeadTokenFetch());
    await queue.processQueue();

    // ── Queue row must be finalised as 'failed' with the aggregated count ─────
    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed' when all tokens are dead");
    assert.equal(failedUpdate.filters.id, QUEUE_ROW_ID, "failed update must target the correct queue row");

    // The critical assertion: two occurrences of the same code must be merged into × 2
    assert.equal(
      failedUpdate.patch.last_error,
      "DeviceNotRegistered \u00d7 2",
      "last_error must be 'DeviceNotRegistered × 2' when two tokens share the same dead-token code",
    );

    // Must NOT be re-queued — dead tokens are non-retryable regardless of remaining attempts
    assert.ok(
      !prqUpdates.some((c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID),
      "must NOT re-queue a row where all tokens are permanently dead (same error code)",
    );

    // ── Delivery attempt must also be finalised as 'failed' with the same message ─
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
    assert.equal(
      ndaUpdate.patch.error_message,
      "DeviceNotRegistered \u00d7 2",
      "delivery_attempt error_message must mirror last_error ('DeviceNotRegistered × 2')",
    );
  });

  /**
   * Expo returns a 200 with three error tickets: two DeviceNotRegistered and
   * one InvalidCredentials.  This exercises the reduce accumulator for a
   * three-token, two-distinct-code batch where one code has count > 1.
   * Expected last_error: "DeviceNotRegistered × 2, InvalidCredentials × 1".
   */
  function expoThreeTokenMixedFetch(): typeof fetch {
    return async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              status:  "error",
              message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
              details: { error: "DeviceNotRegistered" },
            },
            {
              status:  "error",
              message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
              details: { error: "DeviceNotRegistered" },
            },
            {
              status:  "error",
              message: "The push notification service reported that the push token is invalid: InvalidCredentials",
              details: { error: "InvalidCredentials" },
            },
          ],
        }),
        { status: 200 },
      ) as unknown as Response;
  }

  it("accumulates three-token mixed batch (DeviceNotRegistered × 2 + InvalidCredentials × 1) into correct last_error on the final attempt", async () => {
    // attempt_count=2 means two prior failures; this run is attempt 3 — the final attempt.
    // Three tokens: DEAD_TOKEN → DeviceNotRegistered, LIVE_TOKEN_B → DeviceNotRegistered,
    // DEAD_TOKEN_IC → InvalidCredentials.
    //
    // The reduce accumulator must:
    //   • merge the two DNR tickets into a single "DeviceNotRegistered × 2" entry
    //   • include "InvalidCredentials × 1" for the third token
    //   • produce last_error = "DeviceNotRegistered × 2, InvalidCredentials × 1"
    //     (insertion order preserved by the accumulator)
    //
    // Because all tokens are dead and max_attempts is exhausted, the row must be
    // finalised as 'failed' — never re-queued.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [DEAD_TOKEN, LIVE_TOKEN_B, DEAD_TOKEN_IC],
      payload:             BASE_PAYLOAD,
      attempt_count:       2,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoThreeTokenMixedFetch());
    await queue.processQueue();

    // ── All three dead tokens must be wiped from all three storage tables ──────

    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for all three dead tokens");
    assert.deepEqual(
      [...(profileUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [DEAD_TOKEN, LIVE_TOKEN_B, DEAD_TOKEN_IC].sort(),
      "profiles update must target all three dead tokens",
    );

    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for all three dead tokens");
    assert.deepEqual(
      [...(deviceDelete.inFilters["push_token"] as string[])].sort(),
      [DEAD_TOKEN, LIVE_TOKEN_B, DEAD_TOKEN_IC].sort(),
      "notification_devices delete must target all three dead tokens",
    );

    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for all three dead tokens");
    assert.deepEqual(
      [...(rentUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [DEAD_TOKEN, LIVE_TOKEN_B, DEAD_TOKEN_IC].sort(),
      "rent_buddy_profiles update must target all three dead tokens",
    );

    // ── Queue row must be finalised as 'failed' — never re-queued ─────────────

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed' for three-token mixed dead batch");
    assert.equal(failedUpdate.filters.id,      QUEUE_ROW_ID, "failed update must target the correct queue row");
    assert.equal(failedUpdate.patch.attempt_count, 3,        "attempt_count must be 3 (the final attempt)");

    // The critical assertion: the reduce accumulator must aggregate two DNR tickets
    // into × 2 and keep IC at × 1, separated by ", " in insertion order.
    const lastError = failedUpdate.patch.last_error as string;
    assert.ok(
      lastError && lastError.length > 0,
      "last_error must be non-empty for three-token mixed dead-token batch",
    );
    assert.ok(
      lastError.includes("DeviceNotRegistered \u00d7 2"),
      `last_error must include "DeviceNotRegistered × 2" (two tokens with that code); got: ${lastError}`,
    );
    assert.ok(
      lastError.includes("InvalidCredentials \u00d7 1"),
      `last_error must include "InvalidCredentials × 1"; got: ${lastError}`,
    );
    // The two entries must be joined by ", " — not duplicated or split differently
    assert.equal(
      lastError,
      "DeviceNotRegistered \u00d7 2, InvalidCredentials \u00d7 1",
      "last_error must be exactly 'DeviceNotRegistered × 2, InvalidCredentials × 1'",
    );

    // Must NOT be re-queued — max_attempts reached and all tokens are permanently dead
    assert.ok(
      !prqUpdates.some((c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID),
      "must NOT re-queue on the final attempt when all three tokens are permanently dead",
    );

    // ── Delivery attempt must also be finalised as 'failed' with mirrored message ─

    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated for three-token dead-token batch");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
    // error_message must mirror last_error — both codes and their counts must appear
    assert.equal(
      ndaUpdate.patch.error_message,
      "DeviceNotRegistered \u00d7 2, InvalidCredentials \u00d7 1",
      "delivery_attempt error_message must mirror last_error exactly for three-token mixed batch",
    );
    assert.deepEqual(
      ndaUpdate.patch.metadata,
      { retryAttempts: 3 },
      "delivery_attempt metadata must record retryAttempts: 3 on the final attempt",
    );
  });

  /**
   * Expo returns a 200 with three tickets: the first token delivers ('ok'),
   * the second is DeviceNotRegistered, and the third is InvalidCredentials.
   * result.sent > 0, so the queue row must finalise as 'sent' — not 'failed'.
   * Both dead tokens must still be wiped from all three storage tables.
   */
  function expoMixedPartialSuccessFetch(): typeof fetch {
    return async () =>
      new Response(
        JSON.stringify({
          data: [
            { status: "ok", id: "rcpt-mixed-partial-ok" },
            {
              status:  "error",
              message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
              details: { error: "DeviceNotRegistered" },
            },
            {
              status:  "error",
              message: "The push notification service reported that the push token is invalid: InvalidCredentials",
              details: { error: "InvalidCredentials" },
            },
          ],
        }),
        { status: 200 },
      ) as unknown as Response;
  }

  it("finalises as 'sent' — not 'failed' — when one token delivers and two others are dead (DeviceNotRegistered + InvalidCredentials)", async () => {
    // Three tokens in the batch:
    //   PUSH_TOKEN    → "ok" (delivered)
    //   DEAD_TOKEN    → DeviceNotRegistered (permanently dead)
    //   DEAD_TOKEN_IC → InvalidCredentials  (permanently dead)
    //
    // Because result.sent > 0 the queue row must finalise as 'sent'.
    // The dead-token clearing path must still wipe both dead tokens from
    // all three storage tables before the 'sent' finalisation.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, DEAD_TOKEN, DEAD_TOKEN_IC],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoMixedPartialSuccessFetch());
    await queue.processQueue();

    // ── Both dead tokens must be wiped from all three tables ──────────────────

    // profiles.expo_push_token nulled via update().in([DEAD_TOKEN, DEAD_TOKEN_IC])
    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for both dead tokens");
    assert.deepEqual(
      [...(profileUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [DEAD_TOKEN, DEAD_TOKEN_IC].sort(),
      "profiles update must target both dead tokens — not the live one",
    );

    // notification_devices rows deleted via delete().in([DEAD_TOKEN, DEAD_TOKEN_IC])
    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for both dead tokens");
    assert.deepEqual(
      [...(deviceDelete.inFilters["push_token"] as string[])].sort(),
      [DEAD_TOKEN, DEAD_TOKEN_IC].sort(),
      "notification_devices delete must target both dead tokens — not the live one",
    );

    // rent_buddy_profiles.expo_push_token nulled via update().in([DEAD_TOKEN, DEAD_TOKEN_IC])
    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for both dead tokens");
    assert.deepEqual(
      [...(rentUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [DEAD_TOKEN, DEAD_TOKEN_IC].sort(),
      "rent_buddy_profiles update must target both dead tokens — not the live one",
    );

    // ── Queue row must be finalised as 'sent', not 'failed' ───────────────────
    // sent > 0 (PUSH_TOKEN delivered ok) takes priority over the dead-token errors.

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    const sentUpdate = prqUpdates.find((c) => c.patch.status === "sent");
    assert.ok(sentUpdate, "push_retry_queue must be finalised as 'sent' when at least one token delivered");
    assert.equal(sentUpdate.filters.id, QUEUE_ROW_ID, "sent update must target the correct queue row");
    assert.equal(sentUpdate.patch.attempt_count, 2, "attempt_count must be 2 (the retry attempt)");

    // Must NOT be marked 'failed' — dead-token grouping logic must not override 'sent'
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(!failedUpdate, "must NOT mark the queue row 'failed' when partial delivery succeeded");

    // Must NOT be re-queued — partial success is a terminal outcome
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(!requeued, "must NOT re-queue the row when partial delivery succeeded");

    // ── Delivery attempt must also be marked 'sent' ───────────────────────────
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "sent",    "delivery_attempt status must be 'sent'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
  });

  it("finalises as 'sent' on the FINAL allowed attempt when one token delivers and two others are dead (attempt_count=2)", async () => {
    // attempt_count=2 means two prior failures; this run is attempt 3 — the final attempt.
    // Three tokens: PUSH_TOKEN delivers ok, DEAD_TOKEN is DeviceNotRegistered,
    // DEAD_TOKEN_IC is InvalidCredentials.
    //
    // The critical path: newAttemptCount (3) === maxAttempts (3), so
    // `newAttemptCount < maxAttempts` is false — the row would fall through to
    // "failed" if result.sent > 0 were not checked first.
    // Assert: both dead tokens wiped; row → 'sent'; NOT 'failed'; NOT re-queued;
    //         delivery_attempt → 'sent'; attempt_count === 3.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, DEAD_TOKEN, DEAD_TOKEN_IC],
      payload:             BASE_PAYLOAD,
      attempt_count:       2,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoMixedPartialSuccessFetch());
    await queue.processQueue();

    // ── Both dead tokens must be wiped from all three tables ──────────────────

    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for both dead tokens on final attempt");
    assert.deepEqual(
      [...(profileUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [DEAD_TOKEN, DEAD_TOKEN_IC].sort(),
      "profiles update must target both dead tokens — not the live one",
    );

    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for both dead tokens on final attempt");
    assert.deepEqual(
      [...(deviceDelete.inFilters["push_token"] as string[])].sort(),
      [DEAD_TOKEN, DEAD_TOKEN_IC].sort(),
      "notification_devices delete must target both dead tokens — not the live one",
    );

    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for both dead tokens on final attempt");
    assert.deepEqual(
      [...(rentUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [DEAD_TOKEN, DEAD_TOKEN_IC].sort(),
      "rent_buddy_profiles update must target both dead tokens — not the live one",
    );

    // ── Queue row must be finalised as 'sent' — NOT 'failed', NOT re-queued ───

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    const sentUpdate = prqUpdates.find((c) => c.patch.status === "sent");
    assert.ok(sentUpdate, "push_retry_queue must be finalised as 'sent' when at least one token delivered (final attempt)");
    assert.equal(sentUpdate.filters.id,      QUEUE_ROW_ID, "sent update must target the correct queue row");
    assert.equal(sentUpdate.patch.attempt_count, 3,        "attempt_count must be 3 (the final attempt)");

    // Must NOT be marked 'failed' — result.sent > 0 takes priority even on the final attempt
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(!failedUpdate, "must NOT mark the queue row 'failed' when partial delivery succeeded on the final attempt");

    // Must NOT be re-queued — newAttemptCount === maxAttempts, so re-queue guard is false
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(!requeued, "must NOT re-queue the row on the final attempt when partial delivery succeeded");

    // ── Delivery attempt must also be marked 'sent' ───────────────────────────
    const ndaUpdates2 = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates2.length > 0, "notification_delivery_attempts must be updated on final-attempt partial success");
    const ndaUpdate2 = ndaUpdates2[ndaUpdates2.length - 1];
    assert.equal(ndaUpdate2.patch.status, "sent",    "delivery_attempt status must be 'sent' on final-attempt partial success");
    assert.equal(ndaUpdate2.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
  });

  it("finalises as 'sent' on the FINAL allowed attempt when one of two tokens delivers and the other is dead (attempt_count=2)", async () => {
    // attempt_count=2 means two prior failures; this run is attempt 3 — the final attempt.
    // Two tokens: PUSH_TOKEN delivers ok, DEAD_TOKEN is DeviceNotRegistered.
    //
    // This is the simpler two-token partial-success case. The critical path:
    // newAttemptCount (3) === maxAttempts (3), so `newAttemptCount < maxAttempts`
    // is false — the row would fall through to 'failed' if result.sent > 0 were
    // not checked first.
    // Assert: DEAD_TOKEN wiped from all three tables; row → 'sent'; NOT 'failed';
    //         NOT re-queued; delivery_attempt → 'sent'; attempt_count === 3.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, DEAD_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       2,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    // expoPartialSuccessFetch(): ticket[0] = ok (PUSH_TOKEN), ticket[1] = DeviceNotRegistered (DEAD_TOKEN)
    _setTestFetch(expoPartialSuccessFetch());
    await queue.processQueue();

    // ── DEAD_TOKEN must be wiped from all three tables ────────────────────────

    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for the dead token on final attempt");
    assert.deepEqual(
      profileUpdate.inFilters["expo_push_token"],
      [DEAD_TOKEN],
      "profiles update must target only the dead token — not the live one",
    );

    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for the dead token on final attempt");
    assert.deepEqual(
      deviceDelete.inFilters["push_token"],
      [DEAD_TOKEN],
      "notification_devices delete must target only the dead token — not the live one",
    );

    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for the dead token on final attempt");
    assert.deepEqual(
      rentUpdate.inFilters["expo_push_token"],
      [DEAD_TOKEN],
      "rent_buddy_profiles update must target only the dead token — not the live one",
    );

    // ── Queue row must be finalised as 'sent' — NOT 'failed', NOT re-queued ───

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    const sentUpdate = prqUpdates.find((c) => c.patch.status === "sent");
    assert.ok(sentUpdate, "push_retry_queue must be finalised as 'sent' when at least one token delivered (two-token, final attempt)");
    assert.equal(sentUpdate.filters.id,        QUEUE_ROW_ID, "sent update must target the correct queue row");
    assert.equal(sentUpdate.patch.attempt_count, 3,          "attempt_count must be 3 (the final attempt)");

    // Must NOT be marked 'failed' — result.sent > 0 takes priority even on the final attempt
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(!failedUpdate, "must NOT mark the queue row 'failed' when partial delivery succeeded on the final attempt");

    // Must NOT be re-queued — newAttemptCount === maxAttempts, so re-queue guard is false
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(!requeued, "must NOT re-queue the row on the final attempt when partial delivery succeeded");

    // ── Delivery attempt must also be marked 'sent' ───────────────────────────
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated on final-attempt two-token partial success");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "sent",     "delivery_attempt status must be 'sent' on final-attempt partial success");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
  });

  it("finalises as 'sent' on the FINAL allowed attempt when one of two tokens delivers and the other is InvalidCredentials (attempt_count=2)", async () => {
    // attempt_count=2 means two prior failures; this run is attempt 3 — the final attempt.
    // Two tokens: PUSH_TOKEN delivers ok, DEAD_TOKEN_IC is InvalidCredentials.
    //
    // InvalidCredentials goes through the same clearDeadTokens path as DeviceNotRegistered.
    // The critical assertion is that result.sent > 0 is checked first, so the row is
    // finalised as 'sent' — NOT 'failed' — even though newAttemptCount === maxAttempts.
    // Assert: DEAD_TOKEN_IC wiped from all three tables; queue row → 'sent'; NOT 'failed';
    //         NOT re-queued; delivery_attempt → 'sent'; attempt_count === 3.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, DEAD_TOKEN_IC],
      payload:             BASE_PAYLOAD,
      attempt_count:       2,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    // ticket[0] = ok (PUSH_TOKEN), ticket[1] = InvalidCredentials (DEAD_TOKEN_IC)
    _setTestFetch(expoPartialSuccessICFetch());
    await queue.processQueue();

    // ── DEAD_TOKEN_IC must be wiped from all three tables ─────────────────────

    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for the InvalidCredentials dead token on final attempt");
    assert.deepEqual(
      profileUpdate.inFilters["expo_push_token"],
      [DEAD_TOKEN_IC],
      "profiles update must target only the dead token — not the live one",
    );

    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for the InvalidCredentials dead token on final attempt");
    assert.deepEqual(
      deviceDelete.inFilters["push_token"],
      [DEAD_TOKEN_IC],
      "notification_devices delete must target only the dead token — not the live one",
    );

    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for the InvalidCredentials dead token on final attempt");
    assert.deepEqual(
      rentUpdate.inFilters["expo_push_token"],
      [DEAD_TOKEN_IC],
      "rent_buddy_profiles update must target only the dead token — not the live one",
    );

    // ── Queue row must be finalised as 'sent' — NOT 'failed', NOT re-queued ───

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    const sentUpdate = prqUpdates.find((c) => c.patch.status === "sent");
    assert.ok(sentUpdate, "push_retry_queue must be finalised as 'sent' when at least one token delivered (two-token InvalidCredentials, final attempt)");
    assert.equal(sentUpdate.filters.id,          QUEUE_ROW_ID, "sent update must target the correct queue row");
    assert.equal(sentUpdate.patch.attempt_count, 3,            "attempt_count must be 3 (the final attempt)");

    // Must NOT be marked 'failed' — result.sent > 0 takes priority even on the final attempt
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(!failedUpdate, "must NOT mark the queue row 'failed' when partial delivery succeeded on the final attempt (InvalidCredentials dead token)");

    // Must NOT be re-queued — newAttemptCount === maxAttempts, so re-queue guard is false
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(!requeued, "must NOT re-queue the row on the final attempt when partial delivery succeeded (InvalidCredentials dead token)");

    // ── Delivery attempt must also be marked 'sent' ───────────────────────────
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated on final-attempt two-token InvalidCredentials partial success");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "sent",     "delivery_attempt status must be 'sent' on final-attempt InvalidCredentials partial success");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7 — Partial-success: one token delivers, one is dead
// ─────────────────────────────────────────────────────────────────────────────

describe("PushRetryQueue.processQueue() — partial success (one ok, one dead)", () => {
  it("clears the dead token from all three tables and finalises the queue row as 'sent'", async () => {
    // The batch has two tokens. PUSH_TOKEN delivers; DEAD_TOKEN is DeviceNotRegistered.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, DEAD_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    // Expo: first ticket ok (PUSH_TOKEN), second ticket DeviceNotRegistered (DEAD_TOKEN)
    _setTestFetch(expoPartialSuccessFetch());
    await queue.processQueue();

    // ── Dead-token cleanup must have run for DEAD_TOKEN only ──────────────────

    // profiles.expo_push_token nulled via update().in([DEAD_TOKEN])
    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for the dead token");
    assert.deepEqual(
      profileUpdate.inFilters["expo_push_token"],
      [DEAD_TOKEN],
      "profiles update must target only the dead token, not the live one",
    );

    // notification_devices row deleted via delete().in([DEAD_TOKEN])
    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices row must be deleted for the dead token");
    assert.deepEqual(
      deviceDelete.inFilters["push_token"],
      [DEAD_TOKEN],
      "notification_devices delete must target only the dead token",
    );

    // rent_buddy_profiles.expo_push_token nulled via update().in([DEAD_TOKEN])
    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for the dead token");
    assert.deepEqual(
      rentUpdate.inFilters["expo_push_token"],
      [DEAD_TOKEN],
      "rent_buddy_profiles update must target only the dead token",
    );

    // ── Queue row must be finalised as 'sent', not 'failed' ───────────────────
    // sent > 0 (PUSH_TOKEN delivered) overrides the dead-token error.

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");
    const sentUpdate = prqUpdates.find((c) => c.patch.status === "sent");
    assert.ok(sentUpdate, "push_retry_queue must be finalised as 'sent' when at least one token delivered");
    assert.equal(sentUpdate.filters.id, QUEUE_ROW_ID, "sent update must target the correct queue row");

    // Must NOT be marked failed or re-queued
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(!failedUpdate, "must NOT mark the queue row 'failed' when partial delivery succeeded");

    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(!requeued, "must NOT re-queue the row when partial delivery succeeded");

    // ── Delivery attempt must also be marked 'sent' ───────────────────────────
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "sent",   "delivery_attempt status must be 'sent'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 8 — Partial-success on the FINAL attempt: must not re-queue
// ─────────────────────────────────────────────────────────────────────────────

describe("PushRetryQueue.processQueue() — partial success on final attempt", () => {
  it("clears dead token, finalises as 'sent', and does NOT re-queue when attempt_count=2 (final)", async () => {
    // attempt_count=2 means two prior failures; this run is attempt 3 (= max_attempts).
    // Expo returns one ok (PUSH_TOKEN) and one DeviceNotRegistered (DEAD_TOKEN).
    // Expected: dead-token cleanup runs, queue row → 'sent', NOT re-queued.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, DEAD_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       2,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    // Expo: first ticket ok (PUSH_TOKEN), second ticket DeviceNotRegistered (DEAD_TOKEN)
    _setTestFetch(expoPartialSuccessFetch());
    await queue.processQueue();

    // ── Dead-token cleanup must run for DEAD_TOKEN ────────────────────────────

    // profiles.expo_push_token nulled via update().in([DEAD_TOKEN])
    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for the dead token on final attempt");
    assert.deepEqual(
      profileUpdate.inFilters["expo_push_token"],
      [DEAD_TOKEN],
      "profiles update must target only the dead token",
    );

    // notification_devices row deleted via delete().in([DEAD_TOKEN])
    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices row must be deleted for the dead token on final attempt");
    assert.deepEqual(
      deviceDelete.inFilters["push_token"],
      [DEAD_TOKEN],
      "notification_devices delete must target only the dead token",
    );

    // rent_buddy_profiles.expo_push_token nulled via update().in([DEAD_TOKEN])
    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for the dead token on final attempt");
    assert.deepEqual(
      rentUpdate.inFilters["expo_push_token"],
      [DEAD_TOKEN],
      "rent_buddy_profiles update must target only the dead token",
    );

    // ── Queue row must be finalised as 'sent' (partial delivery counts) ───────

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    const sentUpdate = prqUpdates.find((c) => c.patch.status === "sent");
    assert.ok(sentUpdate, "push_retry_queue must be finalised as 'sent' when at least one token delivered on final attempt");
    assert.equal(sentUpdate.filters.id,      QUEUE_ROW_ID, "sent update must target the correct queue row");
    assert.equal(sentUpdate.patch.attempt_count, 3,        "attempt_count must be 3 (the final attempt)");

    // Must NOT be marked failed
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(!failedUpdate, "must NOT mark the queue row 'failed' when partial delivery succeeded on final attempt");

    // ── MUST NOT re-queue — this was the last allowed attempt ─────────────────
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(!requeued, "must NOT re-queue the row after the final attempt, even for partial success");

    // ── Delivery attempt must also be marked 'sent' ───────────────────────────
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated on final-attempt partial success");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "sent",    "delivery_attempt status must be 'sent'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
    assert.deepEqual(
      ndaUpdate.patch.metadata,
      { retryAttempts: 3, pushTicketAccepted: true, pushTicketIds: ["rcpt-partial-ok"] },
      "delivery_attempt metadata.retryAttempts must be 3 (the post-increment attempt count) — not the pre-increment value 2",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 9 — All-dead batch: every token returns DeviceNotRegistered
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Expo returns a 200 with two error tickets, one per token — both are
 * DeviceNotRegistered.  This exercises the all-dead path where result.sent===0
 * and every ticket is a permanent failure.
 */
function expoAllDeadFetch(): typeof fetch {
  return async () =>
    new Response(
      JSON.stringify({
        data: [
          {
            status:  "error",
            message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
            details: { error: "DeviceNotRegistered" },
          },
          {
            status:  "error",
            message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
            details: { error: "DeviceNotRegistered" },
          },
        ],
      }),
      { status: 200 },
    ) as unknown as Response;
}

describe("PushRetryQueue.processQueue() — all-dead batch (every token DeviceNotRegistered)", () => {
  it("wipes both dead tokens from all three tables and finalises the queue row as 'failed'", async () => {
    // Queue row carries two tokens; Expo will report DeviceNotRegistered for both.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, DEAD_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoAllDeadFetch());
    await queue.processQueue();

    // ── Both tokens must be wiped from all three tables ───────────────────────

    // profiles.expo_push_token nulled via update().in([PUSH_TOKEN, DEAD_TOKEN])
    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for dead tokens");
    assert.deepEqual(
      [...(profileUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [PUSH_TOKEN, DEAD_TOKEN].sort(),
      "profiles update must target both dead tokens",
    );

    // notification_devices rows deleted via delete().in([PUSH_TOKEN, DEAD_TOKEN])
    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for dead tokens");
    assert.deepEqual(
      [...(deviceDelete.inFilters["push_token"] as string[])].sort(),
      [PUSH_TOKEN, DEAD_TOKEN].sort(),
      "notification_devices delete must target both dead tokens",
    );

    // rent_buddy_profiles.expo_push_token nulled via update().in([PUSH_TOKEN, DEAD_TOKEN])
    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for dead tokens");
    assert.deepEqual(
      [...(rentUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [PUSH_TOKEN, DEAD_TOKEN].sort(),
      "rent_buddy_profiles update must target both dead tokens",
    );

    // ── Queue row must be finalised as 'failed' — never re-queued ─────────────
    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed' when all tokens are dead");
    assert.equal(failedUpdate.filters.id, QUEUE_ROW_ID, "failed update must target the correct queue row");
    assert.equal(
      failedUpdate.patch.last_error,
      "DeviceNotRegistered \u00d7 2",
      "last_error must name the error code and total count of dead tokens",
    );

    // Must NOT be re-queued — dead tokens are permanent, retrying is wasteful
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(!requeued, "must NOT re-queue a row where every token is permanently dead");

    // ── Delivery attempt must also be finalised as 'failed' ───────────────────
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 10 — Stale 'processing' recovery: attempt_count must not change
// ─────────────────────────────────────────────────────────────────────────────

describe("PushRetryQueue.recoverStaleProcessing() — stale row reset", () => {
  it("resets a stale 'processing' row to 'queued' without touching attempt_count", async () => {
    // No queued rows to process — we only want to exercise recoverStaleProcessing().
    // The fake client has no rows to claim so processQueue() returns early after recovery.
    const client = makeFakeClient([]);
    const queue  = new PushRetryQueue(client as never);

    const before = Date.now();
    await queue.processQueue();
    const after = Date.now();

    // recoverStaleProcessing() issues an UPDATE … .eq("status","processing")
    // The fake client records every update call regardless of whether real rows matched.
    const recoveryUpdate = client.updateCalls.find(
      (c) => c.table === "push_retry_queue" && c.filters["status"] === "processing",
    );
    assert.ok(
      recoveryUpdate,
      "recoverStaleProcessing must issue an UPDATE on push_retry_queue with eq('status','processing')",
    );

    // The patch must flip status back to 'queued'
    assert.equal(
      recoveryUpdate.patch.status,
      "queued",
      "recovery patch must set status='queued'",
    );

    // next_retry_at must be ≈ now so the row is picked up immediately on the next tick
    const nextMs    = new Date(recoveryUpdate.patch.next_retry_at as string).getTime();
    const expectMin = before - 100;  // tiny clock-skew tolerance
    const expectMax = after  + 500;  // generous upper bound
    assert.ok(
      nextMs >= expectMin && nextMs <= expectMax,
      `next_retry_at must be ≈ now for crash recovery; got ${recoveryUpdate.patch.next_retry_at} (window ${expectMin}–${expectMax})`,
    );

    // attempt_count must NOT be present in the patch — stale recovery must never
    // consume a retry attempt; incrementing here would exhaust the budget one attempt early.
    assert.equal(
      recoveryUpdate.patch["attempt_count"],
      undefined,
      "recovery patch must NOT include attempt_count — stale row reset must not consume a retry attempt",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 10b — Stale 'processing' recovery: within-threshold row must NOT be reset
// ─────────────────────────────────────────────────────────────────────────────

describe("PushRetryQueue.recoverStaleProcessing() — within-threshold row left alone", () => {
  it("applies lt('updated_at', staleThreshold) with a cutoff ≈ now − 2 min, leaving a 30-second-old row untouched", async () => {
    // We only want to verify the cutoff timestamp passed to .lt(); no queued
    // rows are needed because we are not testing the claim/process path.
    const client = makeFakeClient([]);
    const queue  = new PushRetryQueue(client as never);

    const before = Date.now();
    await queue.processQueue();
    const after  = Date.now();

    // recoverStaleProcessing() must issue an UPDATE with eq("status","processing")
    const recoveryUpdate = client.updateCalls.find(
      (c) => c.table === "push_retry_queue" && c.filters["status"] === "processing",
    );
    assert.ok(
      recoveryUpdate,
      "recoverStaleProcessing must issue an UPDATE on push_retry_queue filtered by status='processing'",
    );

    // The lt("updated_at", staleThreshold) filter must be present and carry
    // a cutoff of approximately now − 2 minutes (STALE_PROCESSING_THRESHOLD_MS).
    const cutoffRaw = recoveryUpdate.ltFilters["updated_at"];
    assert.ok(
      cutoffRaw !== undefined,
      "recoverStaleProcessing must pass an lt('updated_at', ...) filter so fresh rows are excluded",
    );

    const cutoffMs = new Date(cutoffRaw as string).getTime();

    // The cutoff must be ≈ (now − 2 min).  Allow ±500 ms clock slop.
    const THRESHOLD_MS = 2 * 60 * 1_000;
    const expectedMin  = before - THRESHOLD_MS - 500;
    const expectedMax  = after  - THRESHOLD_MS + 500;

    assert.ok(
      cutoffMs >= expectedMin && cutoffMs <= expectedMax,
      `lt cutoff must be ≈ now−2min; got ${cutoffRaw} ` +
      `(expected range ${new Date(expectedMin).toISOString()}–${new Date(expectedMax).toISOString()})`,
    );

    // Demonstrate what the filter means: a row updated only 30 seconds ago
    // has updated_at > cutoff, so lt("updated_at", cutoff) would NOT match it.
    const thirtySecondsAgoMs = Date.now() - 30_000;
    assert.ok(
      thirtySecondsAgoMs > cutoffMs,
      "a row updated 30 seconds ago must be newer than the stale cutoff — lt() would not match it",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 10c — recoverStaleProcessing: next_retry_at must be <= now, never in the future
// ─────────────────────────────────────────────────────────────────────────────

describe("PushRetryQueue.recoverStaleProcessing() — next_retry_at is not in the future", () => {
  it("sets next_retry_at to now (not a future time) so the recovered row is claimed on the very next tick", async () => {
    // Seed a row that has been stuck in 'processing' for 5 minutes — well past
    // the 2-minute stale threshold — so recoverStaleProcessing() would genuinely
    // match it if the fake client's lt() filter were applied.
    const staleRow = {
      id:           QUEUE_ROW_ID,
      user_id:      USER_ID,
      notification_id: NOTIF_ID,
      tokens:       [PUSH_TOKEN],
      payload:      BASE_PAYLOAD,
      attempt_count: 1,
      max_attempts:  3,
      delivery_attempt_id: ATTEMPT_ID,
      status:       "processing",
      updated_at:   new Date(Date.now() - 5 * 60 * 1_000).toISOString(), // 5 min ago
      next_retry_at: new Date(Date.now() - 5 * 60 * 1_000).toISOString(),
    };

    const client = makeFakeClient([staleRow]);
    const queue  = new PushRetryQueue(client as never);

    const before = Date.now();
    // Call recoverStaleProcessing() directly — not via processQueue() — so the
    // assertion is unambiguous and isolated from the claim/process path.
    await (queue as unknown as { recoverStaleProcessing(): Promise<void> }).recoverStaleProcessing();
    const after = Date.now();

    // The recovery UPDATE must target push_retry_queue with eq("status","processing")
    const recoveryUpdate = client.updateCalls.find(
      (c) => c.table === "push_retry_queue" && c.filters["status"] === "processing",
    );
    assert.ok(
      recoveryUpdate,
      "recoverStaleProcessing must issue an UPDATE on push_retry_queue with eq('status','processing')",
    );

    // next_retry_at must be present in the patch
    assert.ok(
      recoveryUpdate.patch.next_retry_at !== undefined,
      "recovery patch must include next_retry_at",
    );

    const nextRetryMs = new Date(recoveryUpdate.patch.next_retry_at as string).getTime();

    // The critical assertion: next_retry_at must be <= now (i.e. in the past or
    // current instant), never a future timestamp that would silently delay the row.
    assert.ok(
      nextRetryMs <= after,
      `next_retry_at must be <= now so the row is claimed immediately on the next tick; ` +
      `got ${recoveryUpdate.patch.next_retry_at} which is ${nextRetryMs - after} ms in the future`,
    );

    // Also confirm it is not absurdly old — must be within the test window
    assert.ok(
      nextRetryMs >= before - 100,
      `next_retry_at must be approximately now (within the test window); ` +
      `got ${recoveryUpdate.patch.next_retry_at}`,
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 10d — Stale 'processing' recovery: both timestamps derived from the same clock
// ─────────────────────────────────────────────────────────────────────────────

describe("PushRetryQueue.recoverStaleProcessing() — clock consistency", () => {
  it("derives both the staleThreshold cutoff and next_retry_at from a single Date.now() value", async () => {
    // Freeze Date.now() to a fixed value so any drift between two separate
    // Date.now() calls inside recoverStaleProcessing() would be visible.
    const FIXED_NOW_MS   = 1_700_000_000_000; // arbitrary fixed epoch ms
    const THRESHOLD_MS   = 2 * 60 * 1_000;   // must match STALE_PROCESSING_THRESHOLD_MS
    const originalDateNow = Date.now;
    Date.now = () => FIXED_NOW_MS;

    try {
      const client = makeFakeClient([]);
      const queue  = new PushRetryQueue(client as never);

      await queue.processQueue();

      const recoveryUpdate = client.updateCalls.find(
        (c) => c.table === "push_retry_queue" && c.filters["status"] === "processing",
      );
      assert.ok(
        recoveryUpdate,
        "recoverStaleProcessing must issue an UPDATE on push_retry_queue with eq('status','processing')",
      );

      // staleThreshold must be exactly fixedNow − THRESHOLD_MS
      const cutoffRaw = recoveryUpdate.ltFilters["updated_at"];
      assert.ok(cutoffRaw !== undefined, "lt('updated_at', ...) filter must be present");
      const cutoffMs = new Date(cutoffRaw as string).getTime();
      assert.equal(
        cutoffMs,
        FIXED_NOW_MS - THRESHOLD_MS,
        `lt cutoff must be exactly fixedNow − THRESHOLD_MS (${FIXED_NOW_MS - THRESHOLD_MS}), got ${cutoffMs}`,
      );

      // next_retry_at must be exactly fixedNow (same clock read, no drift)
      const nextRetryRaw = recoveryUpdate.patch.next_retry_at;
      assert.ok(nextRetryRaw !== undefined, "patch must include next_retry_at");
      const nextRetryMs = new Date(nextRetryRaw as string).getTime();
      assert.equal(
        nextRetryMs,
        FIXED_NOW_MS,
        `next_retry_at must be exactly fixedNow (${FIXED_NOW_MS}), got ${nextRetryMs}`,
      );
    } finally {
      Date.now = originalDateNow;
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 11 — Surgical precision: three-token batch, only one dead
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Expo returns a 200 with three tickets: PUSH_TOKEN ok, LIVE_TOKEN_B ok,
 * DEAD_TOKEN DeviceNotRegistered.  Verifies clearDeadTokens targets exactly
 * the dead token — the two live tokens must not appear in any cleanup call.
 */
function expoTwoOkOneDeadFetch(): typeof fetch {
  return async () =>
    new Response(
      JSON.stringify({
        data: [
          { status: "ok", id: "rcpt-ok-1" },
          { status: "ok", id: "rcpt-ok-2" },
          {
            status:  "error",
            message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
            details: { error: "DeviceNotRegistered" },
          },
        ],
      }),
      { status: 200 },
    ) as unknown as Response;
}

describe("PushRetryQueue.processQueue() — three-token batch, only the dead token wiped", () => {
  it("clears only the dead token and leaves both live tokens untouched in all three tables", async () => {
    // Queue row carries three tokens; Expo will deliver two and report one dead.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, LIVE_TOKEN_B, DEAD_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoTwoOkOneDeadFetch());
    await queue.processQueue();

    // ── Dead-token cleanup must target exactly DEAD_TOKEN ─────────────────────

    // profiles.expo_push_token nulled via update().in([DEAD_TOKEN])
    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for the dead token");
    assert.deepEqual(
      profileUpdate.inFilters["expo_push_token"],
      [DEAD_TOKEN],
      "profiles update must target only DEAD_TOKEN — not PUSH_TOKEN or LIVE_TOKEN_B",
    );
    assert.ok(
      !(profileUpdate.inFilters["expo_push_token"] as string[]).includes(PUSH_TOKEN),
      "PUSH_TOKEN must NOT appear in the profiles dead-token cleanup",
    );
    assert.ok(
      !(profileUpdate.inFilters["expo_push_token"] as string[]).includes(LIVE_TOKEN_B),
      "LIVE_TOKEN_B must NOT appear in the profiles dead-token cleanup",
    );

    // notification_devices row deleted via delete().in([DEAD_TOKEN])
    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices row must be deleted for the dead token");
    assert.deepEqual(
      deviceDelete.inFilters["push_token"],
      [DEAD_TOKEN],
      "notification_devices delete must target only DEAD_TOKEN",
    );
    assert.ok(
      !(deviceDelete.inFilters["push_token"] as string[]).includes(PUSH_TOKEN),
      "PUSH_TOKEN must NOT appear in the notification_devices dead-token delete",
    );
    assert.ok(
      !(deviceDelete.inFilters["push_token"] as string[]).includes(LIVE_TOKEN_B),
      "LIVE_TOKEN_B must NOT appear in the notification_devices dead-token delete",
    );

    // rent_buddy_profiles.expo_push_token nulled via update().in([DEAD_TOKEN])
    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for the dead token");
    assert.deepEqual(
      rentUpdate.inFilters["expo_push_token"],
      [DEAD_TOKEN],
      "rent_buddy_profiles update must target only DEAD_TOKEN",
    );
    assert.ok(
      !(rentUpdate.inFilters["expo_push_token"] as string[]).includes(PUSH_TOKEN),
      "PUSH_TOKEN must NOT appear in the rent_buddy_profiles dead-token cleanup",
    );
    assert.ok(
      !(rentUpdate.inFilters["expo_push_token"] as string[]).includes(LIVE_TOKEN_B),
      "LIVE_TOKEN_B must NOT appear in the rent_buddy_profiles dead-token cleanup",
    );

    // ── Queue row must be finalised as 'sent' (two tokens delivered) ──────────
    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");
    const sentUpdate = prqUpdates.find((c) => c.patch.status === "sent");
    assert.ok(sentUpdate, "push_retry_queue must be finalised as 'sent' when two of three tokens delivered");
    assert.equal(sentUpdate.filters.id, QUEUE_ROW_ID, "sent update must target the correct queue row");

    // Must NOT be marked failed or re-queued
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(!failedUpdate, "must NOT mark the queue row 'failed' when two tokens delivered successfully");

    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(!requeued, "must NOT re-queue the row when partial delivery succeeded");

    // ── Delivery attempt must also be marked 'sent' ───────────────────────────
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "sent",    "delivery_attempt status must be 'sent'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 12 — Mixed four-token batch: two live, one DeviceNotRegistered, one InvalidCredentials
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Expo returns a 200 with four tickets:
 *   PUSH_TOKEN    → ok
 *   LIVE_TOKEN_B  → ok
 *   DEAD_TOKEN    → DeviceNotRegistered
 *   DEAD_TOKEN_IC → InvalidCredentials
 *
 * Both dead-token error codes must be collected into a single
 * clearDeadTokens call. The two live tokens must not appear in any
 * in-filter across profiles / notification_devices / rent_buddy_profiles.
 */
function expoTwoOkTwoDeadMixedFetch(): typeof fetch {
  return async () =>
    new Response(
      JSON.stringify({
        data: [
          { status: "ok", id: "rcpt-ok-1" },
          { status: "ok", id: "rcpt-ok-2" },
          {
            status:  "error",
            message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
            details: { error: "DeviceNotRegistered" },
          },
          {
            status:  "error",
            message: "The push notification service reported that the push token is invalid: InvalidCredentials",
            details: { error: "InvalidCredentials" },
          },
        ],
      }),
      { status: 200 },
    ) as unknown as Response;
}

describe("PushRetryQueue.processQueue() — mixed four-token batch (two live, one DeviceNotRegistered, one InvalidCredentials)", () => {
  it("wipes only the two dead tokens from all three tables and leaves both live tokens untouched", async () => {
    // Four tokens: PUSH_TOKEN and LIVE_TOKEN_B are live; DEAD_TOKEN is
    // DeviceNotRegistered, DEAD_TOKEN_IC is InvalidCredentials.
    // Expo delivers two ok tickets and two error tickets (one each code).
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, LIVE_TOKEN_B, DEAD_TOKEN, DEAD_TOKEN_IC],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoTwoOkTwoDeadMixedFetch());
    await queue.processQueue();

    // ── Dead-token cleanup must target exactly the two dead tokens ────────────

    // profiles.expo_push_token nulled via update().in([DEAD_TOKEN, DEAD_TOKEN_IC])
    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for dead tokens");
    const profileTokens = [...(profileUpdate.inFilters["expo_push_token"] as string[])].sort();
    assert.deepEqual(
      profileTokens,
      [DEAD_TOKEN, DEAD_TOKEN_IC].sort(),
      "profiles update must target exactly the two dead tokens",
    );
    assert.ok(
      !profileTokens.includes(PUSH_TOKEN),
      "PUSH_TOKEN (live) must NOT appear in profiles dead-token cleanup",
    );
    assert.ok(
      !profileTokens.includes(LIVE_TOKEN_B),
      "LIVE_TOKEN_B (live) must NOT appear in profiles dead-token cleanup",
    );

    // notification_devices rows deleted via delete().in([DEAD_TOKEN, DEAD_TOKEN_IC])
    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for dead tokens");
    const deviceTokens = [...(deviceDelete.inFilters["push_token"] as string[])].sort();
    assert.deepEqual(
      deviceTokens,
      [DEAD_TOKEN, DEAD_TOKEN_IC].sort(),
      "notification_devices delete must target exactly the two dead tokens",
    );
    assert.ok(
      !deviceTokens.includes(PUSH_TOKEN),
      "PUSH_TOKEN (live) must NOT appear in notification_devices dead-token delete",
    );
    assert.ok(
      !deviceTokens.includes(LIVE_TOKEN_B),
      "LIVE_TOKEN_B (live) must NOT appear in notification_devices dead-token delete",
    );

    // rent_buddy_profiles.expo_push_token nulled via update().in([DEAD_TOKEN, DEAD_TOKEN_IC])
    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for dead tokens");
    const rentTokens = [...(rentUpdate.inFilters["expo_push_token"] as string[])].sort();
    assert.deepEqual(
      rentTokens,
      [DEAD_TOKEN, DEAD_TOKEN_IC].sort(),
      "rent_buddy_profiles update must target exactly the two dead tokens",
    );
    assert.ok(
      !rentTokens.includes(PUSH_TOKEN),
      "PUSH_TOKEN (live) must NOT appear in rent_buddy_profiles dead-token cleanup",
    );
    assert.ok(
      !rentTokens.includes(LIVE_TOKEN_B),
      "LIVE_TOKEN_B (live) must NOT appear in rent_buddy_profiles dead-token cleanup",
    );

    // ── clearDeadTokens must have been called exactly once (one batch) ────────
    // Verified indirectly: exactly one nulling update per table means both dead
    // tokens were passed in a single clearDeadTokens call, not two separate ones.
    const profileDeadUpdates = client.updateCalls.filter(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.equal(
      profileDeadUpdates.length,
      1,
      "clearDeadTokens must be called exactly once — both dead tokens in a single batch",
    );

    const deviceDeadDeletes = client.deleteCalls.filter((c) => c.table === "notification_devices");
    assert.equal(
      deviceDeadDeletes.length,
      1,
      "notification_devices delete must occur exactly once — both dead tokens in a single batch",
    );

    const rentDeadUpdates = client.updateCalls.filter(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.equal(
      rentDeadUpdates.length,
      1,
      "rent_buddy_profiles update must occur exactly once — both dead tokens in a single batch",
    );

    // ── Queue row must be finalised as 'sent' (two tokens delivered) ──────────
    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");
    const sentUpdate = prqUpdates.find((c) => c.patch.status === "sent");
    assert.ok(sentUpdate, "push_retry_queue must be finalised as 'sent' when two of four tokens delivered");
    assert.equal(sentUpdate.filters.id, QUEUE_ROW_ID, "sent update must target the correct queue row");

    // Must NOT be marked failed or re-queued
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(!failedUpdate, "must NOT mark the queue row 'failed' when two tokens delivered successfully");

    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(!requeued, "must NOT re-queue the row when partial delivery succeeded");

    // ── Delivery attempt must also be marked 'sent' ───────────────────────────
    const ndaUpdates2 = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates2.length > 0, "notification_delivery_attempts must be updated");
    const ndaUpdate2 = ndaUpdates2[ndaUpdates2.length - 1];
    assert.equal(ndaUpdate2.patch.status, "sent",    "delivery_attempt status must be 'sent'");
    assert.equal(ndaUpdate2.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 12b — Three tokens, all sharing the SAME error code
// ─────────────────────────────────────────────────────────────────────────────

const DEAD_TOKEN_2 = "ExponentPushToken[retryQueueTestDead2]";
const DEAD_TOKEN_3 = "ExponentPushToken[retryQueueTestDead3]";

/**
 * Expo returns a 200 with three error tickets, ALL DeviceNotRegistered.
 * The grouping reduce must accumulate to a single "DeviceNotRegistered × 3"
 * entry — not three separate "× 1" entries.
 */
function expoAllSameErrorCodeFetch(): typeof fetch {
  return async () =>
    new Response(
      JSON.stringify({
        data: [
          {
            status:  "error",
            message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
            details: { error: "DeviceNotRegistered" },
          },
          {
            status:  "error",
            message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
            details: { error: "DeviceNotRegistered" },
          },
          {
            status:  "error",
            message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
            details: { error: "DeviceNotRegistered" },
          },
        ],
      }),
      { status: 200 },
    ) as unknown as Response;
}

describe("PushRetryQueue.processQueue() — three tokens, all same error code", () => {
  it("produces a single 'DeviceNotRegistered × 3' entry — not three separate '× 1' entries", async () => {
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, DEAD_TOKEN_2, DEAD_TOKEN_3],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoAllSameErrorCodeFetch());
    await queue.processQueue();

    const prqUpdates   = client.updateCalls.filter((c) => c.table === "push_retry_queue");
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed' for an all-dead 3-token batch");

    const lastError = failedUpdate.patch.last_error as string;
    assert.ok(
      lastError.includes("DeviceNotRegistered \u00d7 3"),
      `last_error must contain a single "DeviceNotRegistered × 3" entry; got: ${lastError}`,
    );
    // Guard against the reduce resetting per-item instead of accumulating —
    // that bug would surface as three separate "× 1" segments.
    assert.equal(
      (lastError.match(/DeviceNotRegistered/g) ?? []).length,
      1,
      `"DeviceNotRegistered" must appear exactly once (as a single grouped "× 3" entry), not three separate entries; got: ${lastError}`,
    );
    assert.ok(
      !lastError.includes("DeviceNotRegistered \u00d7 1"),
      `last_error must NOT contain "DeviceNotRegistered × 1" segments; got: ${lastError}`,
    );

    const ndaUpdates  = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    const ndaUpdate   = ndaUpdates[ndaUpdates.length - 1];
    const ndaErrorMsg = ndaUpdate.patch.error_message as string;
    assert.ok(
      ndaErrorMsg && ndaErrorMsg.includes("DeviceNotRegistered \u00d7 3"),
      `delivery_attempt error_message must also contain the single grouped "DeviceNotRegistered × 3" entry; got: ${ndaErrorMsg}`,
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 13 — Duplicate error code: 2× DeviceNotRegistered + 1× InvalidCredentials
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Expo returns a 200 with three error tickets:
 *   PUSH_TOKEN    → DeviceNotRegistered (dead)
 *   DEAD_TOKEN    → DeviceNotRegistered (dead)
 *   DEAD_TOKEN_IC → InvalidCredentials  (dead)
 *
 * The grouping reduce must accumulate the repeated DeviceNotRegistered code
 * to produce "DeviceNotRegistered × 2" — not "DeviceNotRegistered × 1" twice.
 */
function expoDuplicateErrorCodeFetch(): typeof fetch {
  return async () =>
    new Response(
      JSON.stringify({
        data: [
          {
            status:  "error",
            message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
            details: { error: "DeviceNotRegistered" },
          },
          {
            status:  "error",
            message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
            details: { error: "DeviceNotRegistered" },
          },
          {
            status:  "error",
            message: "The push notification service reported that the push token is invalid: InvalidCredentials",
            details: { error: "InvalidCredentials" },
          },
        ],
      }),
      { status: 200 },
    ) as unknown as Response;
}

describe("PushRetryQueue.processQueue() — duplicate error code (2× DeviceNotRegistered + 1× InvalidCredentials)", () => {
  it("produces 'DeviceNotRegistered × 2' and 'InvalidCredentials × 1' in last_error and wipes all three tokens", async () => {
    // Three tokens; Expo reports DeviceNotRegistered for the first two and
    // InvalidCredentials for the third.  The reduce accumulator must count the
    // repeated DeviceNotRegistered as 2 rather than resetting to 1 on each entry.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, DEAD_TOKEN, DEAD_TOKEN_IC],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoDuplicateErrorCodeFetch());
    await queue.processQueue();

    // ── All three tokens must be wiped from all three tables ──────────────────

    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for all three dead tokens");
    assert.deepEqual(
      [...(profileUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [PUSH_TOKEN, DEAD_TOKEN, DEAD_TOKEN_IC].sort(),
      "profiles update must target all three dead tokens",
    );

    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for all three dead tokens");
    assert.deepEqual(
      [...(deviceDelete.inFilters["push_token"] as string[])].sort(),
      [PUSH_TOKEN, DEAD_TOKEN, DEAD_TOKEN_IC].sort(),
      "notification_devices delete must target all three dead tokens",
    );

    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for all three dead tokens");
    assert.deepEqual(
      [...(rentUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [PUSH_TOKEN, DEAD_TOKEN, DEAD_TOKEN_IC].sort(),
      "rent_buddy_profiles update must target all three dead tokens",
    );

    // ── Queue row must be finalised as 'failed' — never re-queued ─────────────
    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed' for all-dead batch");
    assert.equal(failedUpdate.filters.id, QUEUE_ROW_ID, "failed update must target the correct queue row");

    // last_error must reflect the accumulated counts:
    //   DeviceNotRegistered appears twice → "DeviceNotRegistered × 2"
    //   InvalidCredentials appears once  → "InvalidCredentials × 1"
    const lastError = failedUpdate.patch.last_error as string;
    assert.ok(
      lastError.includes("DeviceNotRegistered \u00d7 2"),
      `last_error must contain "DeviceNotRegistered × 2" to prove the accumulator counted correctly; got: ${lastError}`,
    );
    assert.ok(
      lastError.includes("InvalidCredentials \u00d7 1"),
      `last_error must contain "InvalidCredentials × 1"; got: ${lastError}`,
    );
    // Must NOT contain a stale "DeviceNotRegistered × 1" (which would indicate the
    // accumulator reset instead of incrementing on the second occurrence)
    assert.ok(
      !lastError.includes("DeviceNotRegistered \u00d7 1"),
      `last_error must NOT contain "DeviceNotRegistered × 1" — the count must be accumulated to 2; got: ${lastError}`,
    );

    // Must NOT be re-queued — dead tokens are permanently invalid
    assert.ok(
      !prqUpdates.some((c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID),
      "must NOT re-queue a row where all tokens are permanently dead",
    );

    // ── Delivery attempt must also be finalised as 'failed' ───────────────────
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
    // error_message must mirror last_error — both the aggregated count and the second code
    // must appear in the delivery attempt so operators see the same detail as the queue row.
    const ndaErrorMsg = ndaUpdate.patch.error_message as string;
    assert.ok(
      ndaErrorMsg && ndaErrorMsg.includes("DeviceNotRegistered \u00d7 2"),
      `delivery_attempt error_message must include "DeviceNotRegistered × 2"; got: ${ndaErrorMsg}`,
    );
    assert.ok(
      ndaErrorMsg.includes("InvalidCredentials \u00d7 1"),
      `delivery_attempt error_message must include "InvalidCredentials × 1"; got: ${ndaErrorMsg}`,
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 14 — Mixed dead-token codes on the FINAL attempt produce two distinct entries
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Two tokens with different dead-token codes on the FINAL attempt
 * (attempt_count=2, max_attempts=3).
 *
 * The reduce block that builds last_error must accumulate each code separately:
 *   DEAD_TOKEN    → DeviceNotRegistered × 1
 *   DEAD_TOKEN_IC → InvalidCredentials  × 1
 *
 * A regression that resets the accumulator between tokens on the last attempt
 * would collapse both into a single entry or drop one code entirely.
 */
function expoTwoDeadTokensMixedFinalFetch(): typeof fetch {
  return async () =>
    new Response(
      JSON.stringify({
        data: [
          {
            status:  "error",
            message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
            details: { error: "DeviceNotRegistered" },
          },
          {
            status:  "error",
            message: "The push notification service reported that the push token is invalid: InvalidCredentials",
            details: { error: "InvalidCredentials" },
          },
        ],
      }),
      { status: 200 },
    ) as unknown as Response;
}

describe("PushRetryQueue.processQueue() — mixed dead-token codes on the final attempt (attempt_count=2)", () => {
  it("produces 'DeviceNotRegistered × 1, InvalidCredentials × 1' in last_error — not merged or dropped", async () => {
    // attempt_count=2, max_attempts=3 → this is the final (3rd) attempt.
    // Two tokens: DEAD_TOKEN → DeviceNotRegistered, DEAD_TOKEN_IC → InvalidCredentials.
    // The reduce accumulator must produce two distinct entries with count 1 each.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [DEAD_TOKEN, DEAD_TOKEN_IC],
      payload:             BASE_PAYLOAD,
      attempt_count:       2,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoTwoDeadTokensMixedFinalFetch());
    await queue.processQueue();

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    // Must be finalised as 'failed' — final attempt, both tokens permanently dead
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed' on the final attempt");
    assert.equal(failedUpdate.filters.id,       QUEUE_ROW_ID, "failed update must target the correct queue row");
    assert.equal(failedUpdate.patch.attempt_count, 3,          "attempt_count must be 3 (the final attempt)");

    // last_error must contain one entry per error code — each with count 1
    const lastError = failedUpdate.patch.last_error as string;
    assert.ok(
      lastError.includes("DeviceNotRegistered \u00d7 1"),
      `last_error must contain "DeviceNotRegistered × 1"; got: ${lastError}`,
    );
    assert.ok(
      lastError.includes("InvalidCredentials \u00d7 1"),
      `last_error must contain "InvalidCredentials × 1"; got: ${lastError}`,
    );

    // Must NOT be re-queued on the final attempt
    assert.ok(
      !prqUpdates.some((c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID),
      "must NOT re-queue after the final attempt",
    );

    // Delivery attempt must also be finalised as 'failed' with the same last_error
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated on final failure");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
    assert.equal(
      ndaUpdate.patch.error_message,
      lastError,
      "delivery_attempt error_message must mirror push_retry_queue last_error",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 15 — Two same-code dead tokens on the FINAL attempt aggregate to × 2
// ─────────────────────────────────────────────────────────────────────────────

describe("PushRetryQueue.processQueue() — two same-code dead tokens on the final attempt (attempt_count=2)", () => {
  it("finalises as 'failed' with last_error === 'DeviceNotRegistered × 2' — not × 1 twice", async () => {
    // attempt_count=2, max_attempts=3 → this is the final (3rd) attempt.
    // Both tokens return DeviceNotRegistered.  The reduce accumulator in the
    // lastErr formatter must merge the two occurrences into a single count of 2
    // ("DeviceNotRegistered × 2") rather than producing two separate × 1 entries.
    //
    // A regression here would produce "DeviceNotRegistered × 1, DeviceNotRegistered × 1"
    // or only count the first token ("DeviceNotRegistered × 1").
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [DEAD_TOKEN, LIVE_TOKEN_B],
      payload:             BASE_PAYLOAD,
      attempt_count:       2,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    // Both tokens report DeviceNotRegistered — same error code on both tickets
    _setTestFetch(async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              status:  "error",
              message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
              details: { error: "DeviceNotRegistered" },
            },
            {
              status:  "error",
              message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
              details: { error: "DeviceNotRegistered" },
            },
          ],
        }),
        { status: 200 },
      ) as unknown as Response,
    );

    await queue.processQueue();

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    // ── Must be finalised as 'failed' ────────────────────────────────────────
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed' when all tokens are dead on the final attempt");
    assert.equal(failedUpdate.filters.id,       QUEUE_ROW_ID, "failed update must target the correct queue row");
    assert.equal(failedUpdate.patch.attempt_count, 3,          "attempt_count must be 3 (the final attempt)");

    // ── The critical assertion: two same-code occurrences must be aggregated ─
    assert.equal(
      failedUpdate.patch.last_error,
      "DeviceNotRegistered \u00d7 2",
      "last_error must be 'DeviceNotRegistered × 2' — two tokens with the same dead-token code must be counted as × 2, not × 1 twice",
    );

    // ── Must NOT be re-queued ─────────────────────────────────────────────────
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(!requeued, "must NOT re-queue the row after exhausting max_attempts");

    // ── Delivery attempt must mirror the queue row's last_error ───────────────
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated on final failure");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
    assert.equal(
      ndaUpdate.patch.error_message,
      "DeviceNotRegistered \u00d7 2",
      "delivery_attempt error_message must mirror last_error ('DeviceNotRegistered × 2')",
    );
  });

  it("last_error is still 'DeviceNotRegistered × 2' when one cleanup step fails — partial cleanup failure must not suppress the count", async () => {
    // Scenario: two tokens both return DeviceNotRegistered on the final attempt.
    // clearDeadTokens is mocked to throw (simulating e.g. the notification_devices
    // DELETE failing with a transient DB error).  The inner isolated try/catch in
    // processItem must absorb the throw; the deadErrors array is already built from
    // the Expo response and must still drive lastErr — the cleanup outcome is
    // irrelevant to what gets written to last_error.
    //
    // A regression here would either:
    //   (a) let the cleanup throw escape into the outer catch → re-queue (wrong status), or
    //   (b) overwrite / suppress last_error with the cleanup error message.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [DEAD_TOKEN, LIVE_TOKEN_B],
      payload:             BASE_PAYLOAD,
      attempt_count:       2,         // final attempt (2+1 = 3 = max_attempts)
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    // Both tokens report DeviceNotRegistered — same error code on both tickets
    _setTestFetch(async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              status:  "error",
              message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
              details: { error: "DeviceNotRegistered" },
            },
            {
              status:  "error",
              message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
              details: { error: "DeviceNotRegistered" },
            },
          ],
        }),
        { status: 200 },
      ) as unknown as Response,
    );

    // Simulate a partial cleanup failure — e.g. the notification_devices DELETE errors.
    // The real clearDeadTokens swallows per-table errors; here we throw from the whole
    // function to exercise the inner catch in processItem.
    _setTestClearDeadTokens(async (_db, _tokens) => {
      throw new Error("simulated notification_devices DELETE failure during dead-token cleanup");
    });

    await queue.processQueue();

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    // ── Must be finalised as 'failed' — cleanup failure must not change the outcome ─
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(
      failedUpdate,
      "push_retry_queue must be finalised as 'failed' even when clearDeadTokens throws",
    );
    assert.equal(failedUpdate.filters.id,       QUEUE_ROW_ID, "failed update must target the correct queue row");
    assert.equal(failedUpdate.patch.attempt_count, 3,          "attempt_count must be 3 (the final attempt)");

    // ── The critical assertion: cleanup failure must NOT suppress or corrupt last_error ─
    assert.equal(
      failedUpdate.patch.last_error,
      "DeviceNotRegistered \u00d7 2",
      "last_error must still be 'DeviceNotRegistered × 2' even when clearDeadTokens throws — partial cleanup failure must not suppress the count",
    );

    // ── Must NOT be re-queued — cleanup throw must stay inside the inner catch ─
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(
      !requeued,
      "must NOT re-queue the row — cleanup throw must be absorbed by the inner catch, not escape to the outer catch",
    );

    // ── Delivery attempt must mirror the (unaffected) last_error ─────────────
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must still be updated on final failure");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
    assert.equal(
      ndaUpdate.patch.error_message,
      "DeviceNotRegistered \u00d7 2",
      "delivery_attempt error_message must mirror last_error ('DeviceNotRegistered × 2') — cleanup failure must not suppress it",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 16 — Transient 5xx during retry must not touch rent_buddy_profiles
// ─────────────────────────────────────────────────────────────────────────────

/**
 * When Expo returns a transient 5xx (retryable: true) during a retry attempt,
 * the row should be re-queued — identical to the initial-send path.  No token
 * is permanently dead, so rent_buddy_profiles must NOT be updated.
 *
 * This mirrors the transient-failure guard already confirmed for the
 * NotificationRouter initial-send path (notificationRouterCredentials.test.ts)
 * and verifies the retry branch obeys the same rule.
 */
describe("PushRetryQueue.processQueue() — transient 5xx must not touch rent_buddy_profiles", () => {
  it("does not null rent_buddy_profiles.expo_push_token on a transient 5xx during retry", async () => {
    // attempt_count=1 means this is the second attempt — attempts remain, so the
    // row will be re-queued rather than finalised as failed.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expo503Fetch());   // Expo 5xx → retryable: true
    await queue.processQueue();

    // rent_buddy_profiles must NOT be touched — the token is not permanently dead
    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(
      !rentUpdate,
      "transient 5xx during retry must NOT null rent_buddy_profiles.expo_push_token",
    );

    // Confirm the row was re-queued (not silently dropped or finalised)
    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");
    const requeuedUpdate = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(requeuedUpdate, "row must be re-queued on transient 5xx when attempts remain");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 15 — Recovered row (next_retry_at = just past due) is claimed in the same
//       processQueue() call; a not-yet-due row is excluded
// ─────────────────────────────────────────────────────────────────────────────

/**
 * recoverStaleProcessing() resets a stale 'processing' row back to 'queued'
 * with next_retry_at = now.  The subsequent claim step inside the same
 * processQueue() call uses .lte("next_retry_at", now).  This test confirms:
 *
 *   A) A row whose next_retry_at is 1 ms in the past IS claimed and processed.
 *   B) A control row whose next_retry_at is 60 s in the future is NOT claimed.
 *
 * The fake client's lte() filter is now enforced during UPDATE+select matching
 * (ISO string ordering is identical to timestamp ordering), so the test
 * genuinely validates the filter — not just that any queued row runs.
 *
 * Both rows start as status='queued', simulating what recoverStaleProcessing()
 * would produce after resetting a stale 'processing' row.
 */

const FUTURE_ROW_ID = "cc000000-ffff-ffff-ffff-000000000099";

describe("PushRetryQueue.processQueue() — recovered row (next_retry_at just past due) is claimed; not-yet-due row is skipped", () => {
  it("picks up a row 1 ms past due and leaves a row 60 s in the future untouched", async () => {
    // Row A — simulates what recoverStaleProcessing() produces: next_retry_at = just now.
    const pastDueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1).toISOString(), // 1 ms in the past
    };

    // Row B — control: next_retry_at is well in the future; must NOT be claimed.
    const futureRow = {
      id:                  FUTURE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [LIVE_TOKEN_B],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: null,
      status:              "queued",
      next_retry_at:       new Date(Date.now() + 60_000).toISOString(), // 60 s in the future
    };

    const client = makeFakeClient([pastDueRow, futureRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoOkFetch()); // Expo returns success for any token
    await queue.processQueue();

    // ── Row A must be finalised as 'sent' ────────────────────────────────────
    const finaliseCall = client.updateCalls.find(
      (c) =>
        c.table === "push_retry_queue" &&
        c.patch.status === "sent" &&
        c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(
      finaliseCall,
      "past-due row must be finalised as 'sent' — lte filter must include a next_retry_at 1 ms in the past",
    );

    // ── Row B must never be touched (not claimed, not finalised) ─────────────
    const futureRowTouched = client.updateCalls.some(
      (c) => c.table === "push_retry_queue" && c.filters.id === FUTURE_ROW_ID,
    );
    assert.ok(
      !futureRowTouched,
      "not-yet-due row (next_retry_at 60 s in the future) must NOT be claimed or modified",
    );

    // ── Delivery attempt for Row A must also be updated to 'sent' ────────────
    const ndaUpdate = client.updateCalls.find(
      (c) =>
        c.table === "notification_delivery_attempts" &&
        c.patch.status === "sent" &&
        c.filters.id === ATTEMPT_ID,
    );
    assert.ok(
      ndaUpdate,
      "notification_delivery_attempts must be updated to 'sent' after the recovered row succeeds",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 13b — exact-boundary claim: next_retry_at === now (same millisecond)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The claim filter in processQueue() is `.lte("next_retry_at", now)`.
 * The most fragile boundary is when next_retry_at equals the exact ISO string
 * that processQueue() uses for 'now' — i.e. the same millisecond.
 *
 * If lte() were ever tightened to strict-less-than, or if Supabase used a
 * slightly different timestamp comparison, this exact-equality row would be
 * silently dropped.  This test seeds next_retry_at to new Date().toISOString()
 * (current millisecond) and confirms processQueue() claims and processes it.
 */
describe("PushRetryQueue.processQueue() — exact-boundary claim: next_retry_at === now", () => {
  afterEach(() => {
    // Restore the real clock after each test in this suite.
    _setTestNow(null);
  });

  it("picks up a row whose next_retry_at equals the exact 'now' string used by the claim filter (lte is inclusive on the boundary)", async () => {
    // Pin a fixed ISO timestamp so that:
    //   - next_retry_at is set to EXACTLY this string (the boundary case), and
    //   - processQueue()'s own 'now' is also this string (via the _setTestNow seam).
    // Without the seam, processQueue() would compute a slightly later timestamp,
    // making next_retry_at < now and never truly testing the equal-timestamp path.
    // With the seam, both values are identical, so lte("next_retry_at", now) is
    // satisfied only because lte is inclusive — strict-less-than would miss it.
    const pinnedNow = "2026-01-15T12:00:00.000Z";
    _setTestNow(() => pinnedNow);

    const boundaryRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       pinnedNow, // identical to 'now' — the exact boundary
    };

    const client = makeFakeClient([boundaryRow]);
    const queue  = new PushRetryQueue(client as never);

    _setTestFetch(expoOkFetch()); // Expo returns success
    await queue.processQueue();

    // The row must have been claimed — next_retry_at === now is within the lte
    // filter (inclusive boundary), so the claim step must transition it to
    // 'processing' and processItem must finalise it as 'sent'.
    const finaliseCall = client.updateCalls.find(
      (c) =>
        c.table        === "push_retry_queue" &&
        c.patch.status === "sent"             &&
        c.filters.id   === QUEUE_ROW_ID,
    );
    assert.ok(
      finaliseCall,
      "boundary row (next_retry_at === now, same ISO string) must be claimed and finalised as 'sent' — lte filter must be inclusive",
    );

    // Delivery attempt must also be updated to 'sent'
    const ndaUpdate = client.updateCalls.find(
      (c) =>
        c.table        === "notification_delivery_attempts" &&
        c.patch.status === "sent"                          &&
        c.filters.id   === ATTEMPT_ID,
    );
    assert.ok(
      ndaUpdate,
      "notification_delivery_attempts must be updated to 'sent' when the boundary row succeeds",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 14 — clearDeadTokens throws during partial success
// ─────────────────────────────────────────────────────────────────────────────

describe("PushRetryQueue.processQueue() — clearDeadTokens throws during partial success", () => {
  it("still finalises as 'sent' — not re-queued — when clearDeadTokens throws and result.sent > 0", async () => {
    // Scenario: Expo delivers to PUSH_TOKEN (ok) but reports DEAD_TOKEN as
    // DeviceNotRegistered.  clearDeadTokens is mocked to throw a transient DB
    // error.  Because result.sent > 0 the queue row must STILL finalise as
    // 'sent' — it must NOT be re-queued or marked 'failed' just because the
    // dead-token cleanup blew up.
    //
    // This guards the bug where clearDeadTokens was awaited inside the outer
    // try/catch in processItem: a throw there previously caused the catch block
    // to run, re-queuing an already-delivered notification.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, DEAD_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    // Expo: first ticket ok (PUSH_TOKEN), second ticket DeviceNotRegistered (DEAD_TOKEN)
    _setTestFetch(expoPartialSuccessFetch());

    // clearDeadTokens mock that throws a transient DB error
    _setTestClearDeadTokens(async (_db, _tokens) => {
      throw new Error("transient DB error during dead-token cleanup");
    });

    await queue.processQueue();

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    // Must be finalised as 'sent' — the successful delivery took place; the
    // dead-token cleanup failure must not override the outcome.
    const sentUpdate = prqUpdates.find((c) => c.patch.status === "sent");
    assert.ok(
      sentUpdate,
      "push_retry_queue must be finalised as 'sent' even when clearDeadTokens throws",
    );
    assert.equal(sentUpdate.filters.id,      QUEUE_ROW_ID, "sent update must target the correct queue row");
    assert.equal(sentUpdate.patch.attempt_count, 2,        "attempt_count must be 2 (the retry attempt)");

    // Must NOT be re-queued — a cleanup error is not a delivery failure
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(
      !requeued,
      "must NOT re-queue the row when clearDeadTokens throws but result.sent > 0",
    );

    // Must NOT be marked failed
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(
      !failedUpdate,
      "must NOT mark the row 'failed' when clearDeadTokens throws but partial delivery succeeded",
    );

    // Delivery attempt must also be marked 'sent'
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "sent",    "delivery_attempt status must be 'sent'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
  });

  it("still finalises as 'sent' on the FINAL attempt — not re-queued — when clearDeadTokens throws and result.sent > 0", async () => {
    // Scenario: attempt_count=2, max_attempts=3 — this is the FINAL attempt (attempt 3).
    // Expo delivers to PUSH_TOKEN (ok) but reports DEAD_TOKEN as DeviceNotRegistered.
    // clearDeadTokens is mocked to throw.  Because result.sent > 0 the queue row must
    // STILL finalise as 'sent' — it must NOT be re-queued or marked 'failed'.
    //
    // The exhausted-attempts branch runs slightly different logic from the mid-sequence
    // path (newAttemptCount >= maxAttempts), so isolation must be confirmed here too.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, DEAD_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       2,        // final attempt: newAttemptCount will be 3 === maxAttempts
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    // Expo: first ticket ok (PUSH_TOKEN), second ticket DeviceNotRegistered (DEAD_TOKEN)
    _setTestFetch(expoPartialSuccessFetch());

    // clearDeadTokens mock that throws a transient DB error
    _setTestClearDeadTokens(async (_db, _tokens) => {
      throw new Error("transient DB error during dead-token cleanup — final attempt");
    });

    await queue.processQueue();

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    // Must be finalised as 'sent' — delivery succeeded; cleanup failure must not override it
    const sentUpdate = prqUpdates.find((c) => c.patch.status === "sent");
    assert.ok(
      sentUpdate,
      "push_retry_queue must be finalised as 'sent' on the final attempt even when clearDeadTokens throws",
    );
    assert.equal(sentUpdate.filters.id,          QUEUE_ROW_ID, "sent update must target the correct queue row");
    assert.equal(sentUpdate.patch.attempt_count, 3,            "attempt_count must be 3 (the final attempt)");

    // Must NOT be re-queued — no attempts remain and delivery succeeded
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(
      !requeued,
      "must NOT re-queue the row on the final attempt when clearDeadTokens throws but result.sent > 0",
    );

    // Must NOT be marked failed
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(
      !failedUpdate,
      "must NOT mark the row 'failed' when clearDeadTokens throws but partial delivery succeeded on the final attempt",
    );

    // Delivery attempt must also be marked 'sent'
    const ndaUpdates2 = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates2.length > 0, "notification_delivery_attempts must be updated");
    const ndaUpdate2 = ndaUpdates2[ndaUpdates2.length - 1];
    assert.equal(ndaUpdate2.patch.status, "sent",    "delivery_attempt status must be 'sent'");
    assert.equal(ndaUpdate2.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
  });

  it("mid-sequence all-dead-token attempt finalises as 'failed' — not re-queued — when clearDeadTokens throws", async () => {
    // attempt_count=1, max_attempts=3 → mid-sequence (attempt 2 would be possible for retryable errors).
    // BUT all tokens are DeviceNotRegistered, which is non-retryable regardless of remaining attempts.
    // clearDeadTokens is configured to throw to confirm the isolated try/catch swallows the error
    // and does NOT cause the item to fall into the outer catch block's re-queue path.
    //
    // Expected outcome:
    //   - push_retry_queue row → 'failed' (non-retryable dead tokens are never re-queued)
    //   - Must NOT be re-queued (status='queued' with filters.id=QUEUE_ROW_ID absent)
    //   - notification_delivery_attempts → 'failed' with error_message = "DeviceNotRegistered × 1"
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,        // mid-sequence: attempt 2 is still possible for retryable errors
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    // All tokens are DeviceNotRegistered → non-retryable, result.sent === 0
    _setTestFetch(expoDeadTokenFetch("DeviceNotRegistered"));

    // clearDeadTokens throws — must be swallowed by the inner isolated try/catch,
    // NOT surface into the outer catch that triggers re-queue logic
    _setTestClearDeadTokens(async (_db, _tokens) => {
      throw new Error("transient DB error during dead-token cleanup — mid-sequence all-dead");
    });

    await queue.processQueue();

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    // Must be finalised as 'failed' — DeviceNotRegistered is non-retryable; cleanup error must not change this
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(
      failedUpdate,
      "push_retry_queue must be finalised as 'failed' when all tokens are DeviceNotRegistered, even when clearDeadTokens throws",
    );
    assert.equal(failedUpdate.filters.id, QUEUE_ROW_ID, "failed update must target the correct queue row");
    assert.equal(failedUpdate.patch.attempt_count, 2,   "attempt_count must be 2 (the mid-sequence attempt number)");
    assert.equal(
      failedUpdate.patch.last_error,
      "DeviceNotRegistered \u00d7 1",
      "last_error must name the dead-token error code and count",
    );

    // Must NOT be re-queued — the cleanup throw must stay inside the inner catch
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(
      !requeued,
      "must NOT re-queue a mid-sequence row whose only token is DeviceNotRegistered — even when clearDeadTokens throws",
    );

    // Delivery attempt must also be finalised as 'failed' with the dead-token error
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated on non-retryable dead-token failure");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
    assert.equal(
      ndaUpdate.patch.error_message,
      "DeviceNotRegistered \u00d7 1",
      "delivery_attempt error_message must mirror last_error ('DeviceNotRegistered × 1')",
    );
  });

  it("final-attempt all-dead-token still marks 'failed' when clearDeadTokens throws — not re-queued or silently lost", async () => {
    // attempt_count=2, max_attempts=3 → this run is the 3rd and final attempt.
    // Both tokens return DeviceNotRegistered (result.sent === 0, result.retryable === false).
    // clearDeadTokens is configured to throw to confirm the inner isolated try/catch swallows
    // the error and the row is still finalised as 'failed' — not re-queued, not silently dropped.
    //
    // Expected outcome:
    //   - push_retry_queue row → 'failed' (max_attempts exhausted; cleanup throw must not re-queue)
    //   - attempt_count = 3 (the final attempt number)
    //   - Must NOT be re-queued (no status='queued' update targeting QUEUE_ROW_ID)
    //   - notification_delivery_attempts → 'failed' with error_message = "DeviceNotRegistered × 2"
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [DEAD_TOKEN, PUSH_TOKEN],   // both will produce DeviceNotRegistered
      payload:             BASE_PAYLOAD,
      attempt_count:       2,        // final attempt: newAttemptCount will be 3 = max_attempts
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    // Both tokens return DeviceNotRegistered → result.sent === 0, result.retryable === false
    _setTestFetch(async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              status:  "error",
              message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
              details: { error: "DeviceNotRegistered" },
            },
            {
              status:  "error",
              message: "The push notification service reported that the push token is invalid: DeviceNotRegistered",
              details: { error: "DeviceNotRegistered" },
            },
          ],
        }),
        { status: 200 },
      ) as unknown as Response,
    );

    // clearDeadTokens throws — must be swallowed by the inner isolated try/catch,
    // NOT surface into the outer catch that triggers re-queue / finalise-as-failed with String(err)
    _setTestClearDeadTokens(async (_db, _tokens) => {
      throw new Error("transient DB error during dead-token cleanup — final all-dead attempt");
    });

    await queue.processQueue();

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    // Must be finalised as 'failed' — all attempts exhausted; cleanup throw must not change this
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(
      failedUpdate,
      "push_retry_queue must be finalised as 'failed' on the final all-dead-token attempt even when clearDeadTokens throws",
    );
    assert.equal(failedUpdate.filters.id, QUEUE_ROW_ID, "failed update must target the correct queue row");
    assert.equal(failedUpdate.patch.attempt_count, 3,   "attempt_count must be 3 (the final attempt number)");
    assert.equal(
      failedUpdate.patch.last_error,
      "DeviceNotRegistered \u00d7 2",
      "last_error must name the dead-token error code and count for both tokens",
    );

    // Must NOT be re-queued — cleanup throw must stay inside the inner catch
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(
      !requeued,
      "must NOT re-queue the row when all attempts are exhausted — even when clearDeadTokens throws",
    );

    // Delivery attempt must also be finalised as 'failed' with the dead-token error
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated on final all-dead-token failure");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
    assert.equal(
      ndaUpdate.patch.error_message,
      "DeviceNotRegistered \u00d7 2",
      "delivery_attempt error_message must mirror last_error ('DeviceNotRegistered × 2')",
    );
  });

  it("final-attempt single-dead-token stays 'failed' (attempt_count=3, last_error='DeviceNotRegistered × 1') when clearDeadTokens throws", async () => {
    // attempt_count=2, max_attempts=3 → this run is the 3rd and final attempt.
    // One token returns DeviceNotRegistered (result.sent === 0, result.retryable === false).
    // clearDeadTokens throws — confirms the isolated inner try/catch swallows the error so the
    // outer catch's else-branch (finalise as 'failed') is NOT needed to save the row.
    // The row must be finalised by the normal exhausted-attempts path, not the catch path.
    //
    // Expected outcome:
    //   - push_retry_queue → 'failed', attempt_count=3, last_error='DeviceNotRegistered × 1'
    //   - notification_delivery_attempts → 'failed', error_message='DeviceNotRegistered × 1'
    //   - NOT re-queued (no status='queued' update targeting QUEUE_ROW_ID)
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN],   // single token; will produce DeviceNotRegistered
      payload:             BASE_PAYLOAD,
      attempt_count:       2,              // final attempt: newAttemptCount will be 3 = max_attempts
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    // Single token returns DeviceNotRegistered → result.sent === 0, result.retryable === false
    _setTestFetch(expoDeadTokenFetch("DeviceNotRegistered"));

    // clearDeadTokens throws — must be swallowed by the inner isolated try/catch,
    // NOT surface into the outer catch (which would set last_error to the Error message string)
    _setTestClearDeadTokens(async (_db, _tokens) => {
      throw new Error("transient DB error during dead-token cleanup — final single-dead attempt");
    });

    await queue.processQueue();

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    // Must be finalised as 'failed' via the exhausted-attempts path
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(
      failedUpdate,
      "push_retry_queue must be finalised as 'failed' on the final single-dead-token attempt even when clearDeadTokens throws",
    );
    assert.equal(failedUpdate.filters.id,      QUEUE_ROW_ID, "failed update must target the correct queue row");
    assert.equal(failedUpdate.patch.attempt_count, 3,        "attempt_count must be 3 (the final attempt number)");
    assert.equal(
      failedUpdate.patch.last_error,
      "DeviceNotRegistered \u00d7 1",
      "last_error must name the dead-token error code and count ('DeviceNotRegistered × 1')",
    );

    // Must NOT be re-queued — cleanup throw must stay inside the inner catch
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(
      !requeued,
      "must NOT re-queue the row on the final attempt — even when clearDeadTokens throws",
    );

    // Delivery attempt must also be finalised as 'failed' with the dead-token error
    const ndaUpdates2 = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates2.length > 0, "notification_delivery_attempts must be updated on final single-dead-token failure");
    const ndaUpdate2 = ndaUpdates2[ndaUpdates2.length - 1];
    assert.equal(ndaUpdate2.patch.status, "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate2.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
    assert.equal(
      ndaUpdate2.patch.error_message,
      "DeviceNotRegistered \u00d7 1",
      "delivery_attempt error_message must mirror last_error ('DeviceNotRegistered × 1')",
    );
  });
});


// ─────────────────────────────────────────────────────────────────────────────
// 17 — clearDeadTokens throws on the retry path: warn log fires
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// 18 — mid-sequence mixed-batch (dead token + 503 retryable): re-queues
// ─────────────────────────────────────────────────────────────────────────────

describe("PushRetryQueue.processQueue() — mid-sequence mixed batch (dead + retryable 503): re-queues", () => {
  it("re-queues with attempt_count=2 and does NOT update notification_delivery_attempts when a batch has a dead token and the Expo call returns 503 at mid-sequence", async () => {
    // Scenario: the queue row contains two tokens — PUSH_TOKEN (live) and DEAD_TOKEN
    // (DeviceNotRegistered from a prior run).  On this attempt, Expo returns 503
    // (retryable HTTP error), so result = { sent: 0, errors: [], retryable: true }.
    // attempt_count=1, max_attempts=3 → mid-sequence (one retry remains after this).
    //
    // The presence of a dead token in the tokens list must NOT prevent re-queuing:
    // the retryable flag drives the branch, not the token composition.
    //
    // Asserts:
    //   • push_retry_queue row is re-queued (status="queued") with attempt_count=2
    //   • notification_delivery_attempts is NOT updated (re-queue path skips finalise)
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, DEAD_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    // 503 → { sent: 0, errors: [], retryable: true }
    _setTestFetch(expo503Fetch());
    await queue.processQueue();

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    // ── Must re-queue — retryable=true and mid-sequence ───────────────────────
    const requeuedUpdate = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(
      requeuedUpdate,
      "push_retry_queue must be re-queued (status='queued') at mid-sequence with retryable error",
    );
    assert.equal(
      requeuedUpdate.patch.attempt_count,
      2,
      "attempt_count must increment to 2 on re-queue",
    );

    // ── Must NOT finalise as 'failed' ─────────────────────────────────────────
    const failedUpdate = prqUpdates.find(
      (c) => c.patch.status === "failed" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(
      !failedUpdate,
      "push_retry_queue must NOT be finalised as 'failed' at mid-sequence with retryable error",
    );

    // ── notification_delivery_attempts must NOT be updated ────────────────────
    // finalise() is only called on terminal outcomes (sent/failed); the re-queue
    // path returns early without touching notification_delivery_attempts.
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.equal(
      ndaUpdates.length,
      0,
      "notification_delivery_attempts must NOT be updated on the re-queue path (only finalise() touches it)",
    );
  });
});



describe("PushRetryQueue.processQueue() — clearDeadTokens throws on retry: warn log fires", () => {
  it("emits a warn log with deadCount and the error when clearDeadTokens throws during a retry, and still finalises as 'sent'", async () => {
    // Scenario: attempt_count=1 (retry 2 of 3).  Expo delivers to PUSH_TOKEN
    // but reports DEAD_TOKEN as DeviceNotRegistered.  clearDeadTokens is mocked
    // to throw.  The warn log in the isolated inner catch must fire with the
    // dead-token count and the thrown error.  The delivery outcome (sent) must
    // be unaffected by the cleanup failure.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN, DEAD_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    // Expo: PUSH_TOKEN ok, DEAD_TOKEN DeviceNotRegistered
    _setTestFetch(expoPartialSuccessFetch());

    // Track warn calls captured from the cleanup catch
    const warnCalls: Array<{ obj: object; msg: string }> = [];
    _setTestCleanupWarn((obj, msg) => {
      warnCalls.push({ obj, msg });
    });

    const cleanupError = new Error("simulated DB timeout during dead-token cleanup on retry");
    _setTestClearDeadTokens(async (_db, _tokens) => {
      throw cleanupError;
    });

    await queue.processQueue();

    // ── Warn must have fired exactly once ─────────────────────────────────────
    assert.equal(warnCalls.length, 1, "warn must be called exactly once when clearDeadTokens throws");

    const { obj, msg } = warnCalls[0];

    // Message must be the cleanup-warn string
    assert.equal(
      msg,
      "push retry: dead-token cleanup threw — delivery outcome unchanged",
      "warn message must be 'push retry: dead-token cleanup threw — delivery outcome unchanged'",
    );

    // obj must carry the thrown error
    assert.equal(
      (obj as Record<string, unknown>).err,
      cleanupError,
      "warn obj.err must be the thrown Error instance",
    );

    // obj must carry the dead-token count (1 dead token in this scenario)
    assert.equal(
      (obj as Record<string, unknown>).deadCount,
      1,
      "warn obj.deadCount must equal the number of dead tokens (1)",
    );

    // ── Delivery outcome must be 'sent' — cleanup failure must not change it ──
    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    const sentUpdate = prqUpdates.find((c) => c.patch.status === "sent");
    assert.ok(
      sentUpdate,
      "push_retry_queue must still be finalised as 'sent' when clearDeadTokens throws",
    );
    assert.equal(sentUpdate.filters.id,       QUEUE_ROW_ID, "sent update must target the correct queue row");
    assert.equal(sentUpdate.patch.attempt_count, 2,          "attempt_count must be 2 (this retry attempt)");

    // Must NOT be re-queued
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(
      !requeued,
      "must NOT re-queue the row when clearDeadTokens throws but result.sent > 0",
    );

    // Delivery attempt must also be 'sent'
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "sent",    "delivery_attempt status must be 'sent'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// catch-block finalise() — unexpected exception on the final attempt
//
// When sendPushNotification throws an unexpected error (not a 503 or dead-token
// ticket) and attempt_count has reached max_attempts, the catch block calls
// finalise() with String(err) as the error message.  This test confirms that
// error_message is mirrored to notification_delivery_attempts — a regression
// that nulled it only in this path would be invisible to the existing tests.
// ─────────────────────────────────────────────────────────────────────────────

describe("PushRetryQueue.processQueue() — unexpected exception on final attempt", () => {
  it("mirrors error_message to delivery_attempt when finalise() is called from the catch block", async () => {
    // attempt_count=2 means attempts 1+2 already failed; this run is the 3rd
    // and final attempt.  sendPushNotification throws an unexpected error,
    // so the catch block runs and calls finalise() with String(err).
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       2,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    const boom = new Error("unexpected network collapse");
    _setTestSendPush(async () => { throw boom; });
    await queue.processQueue();

    // The catch block must call finalise("failed", …, String(err))
    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed' when an unexpected error exhausts all attempts");
    assert.equal(failedUpdate.filters.id,      QUEUE_ROW_ID, "failed update must target the correct queue row");
    assert.equal(failedUpdate.patch.attempt_count, 3,        "attempt_count must be 3 (the final attempt)");
    assert.equal(
      failedUpdate.patch.last_error,
      String(boom),
      "push_retry_queue last_error must be String(err) from the catch block",
    );

    // finalise() must also mirror the error to notification_delivery_attempts
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status,  "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,    ATTEMPT_ID, "delivery_attempt update must target the correct id");
    // error_message must mirror last_error — a regression in finalise() would leave it null
    assert.equal(
      ndaUpdate.patch.error_message,
      String(boom),
      "delivery_attempt error_message must match String(err) from the catch block — not null",
    );
    assert.deepEqual(
      ndaUpdate.patch.metadata,
      { retryAttempts: 3 },
      "delivery_attempt metadata must record retryAttempts: 3 when the catch block finalises on the last attempt",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// catch-block re-queue — unexpected exception on a NON-final attempt
//
// When sendPushNotification throws an unexpected error and attempts remain
// (newAttemptCount < maxAttempts), the catch block must re-queue the row with
// status='queued', the incremented attempt_count, and last_error = String(err).
// A regression that nulled last_error only on this path, or silently swallowed
// the error without re-queuing, would be invisible to the other tests.
// ─────────────────────────────────────────────────────────────────────────────

describe("PushRetryQueue.processQueue() — unexpected exception on non-final attempt", () => {
  it("re-queues with attempt_count=2 and last_error=String(err) — not finalised as 'failed'", async () => {
    // attempt_count=1 means attempt 1 already failed; this run is attempt 2,
    // so newAttemptCount=2 < maxAttempts=3 and the catch block must re-queue.
    const queueRow = {
      id:                  QUEUE_ROW_ID,
      user_id:             USER_ID,
      notification_id:     NOTIF_ID,
      tokens:              [PUSH_TOKEN],
      payload:             BASE_PAYLOAD,
      attempt_count:       1,
      max_attempts:        3,
      delivery_attempt_id: ATTEMPT_ID,
      status:              "queued",
      next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
    };

    const client = makeFakeClient([queueRow]);
    const queue  = new PushRetryQueue(client as never);

    const boom = new Error("unexpected socket teardown");
    _setTestSendPush(async () => { throw boom; });
    await queue.processQueue();

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    // Must re-queue — identified by filters.id=QUEUE_ROW_ID to distinguish from
    // recoverStaleProcessing's patch.status="queued" (filters.status="processing")
    const requeuedUpdate = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(requeuedUpdate, "must re-queue the row when an unexpected error is thrown with attempts remaining — not silently drop it");
    assert.equal(requeuedUpdate.patch.attempt_count, 2, "attempt_count must be incremented to 2");
    assert.equal(
      requeuedUpdate.patch.last_error,
      String(boom),
      "re-queued row's last_error must equal String(err) — not null and not a generic message",
    );

    // Must NOT finalise — no 'failed' update targeting the row by id
    const failedUpdate = prqUpdates.find(
      (c) => c.patch.status === "failed" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(!failedUpdate, "must NOT finalise the row as 'failed' when attempts remain");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// _formatDeadTokenErrors — direct unit tests of the lastErr string formatter
//
// These tests exercise the extracted formatter function in isolation so that
// special characters in error codes (commas, backslashes, Unicode outside the
// BMP) cannot silently corrupt or truncate the last_error DB column value.
// ─────────────────────────────────────────────────────────────────────────────

describe("_formatDeadTokenErrors() — last_error string format stability", () => {
  it("formats a single code as '<code> × <count>'", () => {
    const result = _formatDeadTokenErrors([
      { error: "DeviceNotRegistered" },
    ]);
    assert.equal(result, "DeviceNotRegistered \u00d7 1");
  });

  it("formats two entries of the same code with the correct count", () => {
    const result = _formatDeadTokenErrors([
      { error: "DeviceNotRegistered" },
      { error: "DeviceNotRegistered" },
    ]);
    assert.equal(result, "DeviceNotRegistered \u00d7 2");
  });

  it("formats two distinct codes joined with ', '", () => {
    const result = _formatDeadTokenErrors([
      { error: "DeviceNotRegistered" },
      { error: "InvalidCredentials" },
    ]);
    // Object.entries order follows insertion order, which matches reduce order
    assert.equal(result, "DeviceNotRegistered \u00d7 1, InvalidCredentials \u00d7 1");
  });

  it("passes a comma inside an error code through verbatim — not split or escaped", () => {
    // An error code that itself contains a comma must not be treated as a
    // separator.  The output should contain the raw code unchanged.
    const result = _formatDeadTokenErrors([
      { error: "Token,Invalid" },
    ]);
    assert.equal(
      result,
      "Token,Invalid \u00d7 1",
      "comma inside the error code must appear verbatim in the formatted string",
    );
  });

  it("passes a backslash inside an error code through verbatim — not escape-processed", () => {
    const result = _formatDeadTokenErrors([
      { error: "Token\\Error" },
    ]);
    assert.equal(
      result,
      "Token\\Error \u00d7 1",
      "backslash inside the error code must appear verbatim in the formatted string",
    );
  });

  it("passes a Unicode character outside the BMP through verbatim — not truncated", () => {
    // U+1F600 GRINNING FACE is a surrogate pair in UTF-16 (2 code units).
    // If the DB column or string join truncates at code-unit boundaries the
    // character would be corrupted.  The formatter must preserve it intact.
    const highUnicode = "\u{1F600}"; // 😀
    const result = _formatDeadTokenErrors([
      { error: `Error${highUnicode}Code` },
    ]);
    assert.equal(
      result,
      `Error${highUnicode}Code \u00d7 1`,
      "Unicode characters outside the BMP must survive the formatter unchanged",
    );
  });

  it("correctly counts a mixed batch of codes containing special characters", () => {
    // Two entries of a comma-containing code and one of a backslash code
    const result = _formatDeadTokenErrors([
      { error: "Token,Invalid" },
      { error: "Token,Invalid" },
      { error: "Token\\Error" },
    ]);
    assert.equal(
      result,
      "Token,Invalid \u00d7 2, Token\\Error \u00d7 1",
      "counts must be accurate and codes must be verbatim even with special characters",
    );
  });

  it("uses the × separator (U+00D7 MULTIPLICATION SIGN) — not the letter x or ASCII *", () => {
    const result = _formatDeadTokenErrors([{ error: "DeviceNotRegistered" }]);
    // The separator must be the specific Unicode multiplication sign used in
    // the production formatter — a future refactor changing it to 'x' or '*'
    // would break log readability and DB parsing expectations.
    assert.ok(
      result.includes("\u00d7"),
      `expected U+00D7 (×) in "${result}"`,
    );
    assert.ok(
      !result.includes(" x "),
      "must not use the letter x as separator",
    );
  });

  it("formats three distinct codes correctly — reduce accumulator handles ≥3 keys", () => {
    // This guards the three-code path through the reduce block.  The
    // existing tests stop at two distinct codes; a bug that only fires
    // when the accumulator holds three or more keys (e.g. a short-circuit
    // in Object.entries ordering or an off-by-one in the join) would go
    // undetected without this case.
    //
    // "MessageRateExceeded" is a plausible third dead-token error code that
    // could be added to the filter in the future.  The formatter itself is
    // code-agnostic — it accepts any { error: string }[] — so the test is
    // valid regardless of whether the code is currently in the filter.
    //
    // This is the same formatter that produces both last_error on the
    // push_retry_queue row and error_message on the delivery_attempt row
    // when processItem() exhausts all attempts on the final attempt
    // (attempt_count=2 → newAttemptCount=3 = max_attempts).
    const result = _formatDeadTokenErrors([
      { error: "DeviceNotRegistered" },
      { error: "InvalidCredentials" },
      { error: "MessageRateExceeded" },
    ]);

    // All three codes must appear in the output, each with count 1
    assert.ok(
      result.includes("DeviceNotRegistered \u00d7 1"),
      `expected "DeviceNotRegistered × 1" in "${result}"`,
    );
    assert.ok(
      result.includes("InvalidCredentials \u00d7 1"),
      `expected "InvalidCredentials × 1" in "${result}"`,
    );
    assert.ok(
      result.includes("MessageRateExceeded \u00d7 1"),
      `expected "MessageRateExceeded × 1" in "${result}"`,
    );

    // The three segments must be joined with ", " (two chars: comma + space)
    const segments = result.split(", ");
    assert.equal(
      segments.length,
      3,
      `expected 3 comma-separated segments in "${result}"`,
    );

    // Each segment must be "<code> × <count>" — no extra whitespace or chars
    for (const seg of segments) {
      assert.ok(
        /^.+ \u00d7 \d+$/.test(seg),
        `segment "${seg}" must match "<code> × <count>"`,
      );
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// A retry the provider refused outright
//
// HTTP 429 declines the request for now: nothing was accepted, so the row is
// re-queued like any other transient failure. Any other 4xx would be refused
// again and reached nobody, so the row and its delivery attempt end as failed.
// Before this, such a retry was finalised as 'sent'.
// ─────────────────────────────────────────────────────────────────────────────
describe("PushRetryQueue.processQueue() — a retry the provider refused", () => {
  const row = (attemptCount: number) => ({
    id:                  QUEUE_ROW_ID,
    user_id:             USER_ID,
    notification_id:     NOTIF_ID,
    tokens:              [PUSH_TOKEN],
    payload:             BASE_PAYLOAD,
    attempt_count:       attemptCount,
    max_attempts:        3,
    delivery_attempt_id: ATTEMPT_ID,
    status:              "queued",
    next_retry_at:       new Date(Date.now() - 1_000).toISOString(),
  });
  const refuse = (status: number): typeof fetch => async () => new Response("refused", { status }) as unknown as Response;

  for (const [header, delay] of [["90", 90], ["1", 15], ["invalid", 15]] as const) {
    it(`respects Retry-After ${header} without shortening retry 2`, async () => {
      const client = makeFakeClient([row(1)]);
      _setTestFetch(async () => new Response("", { status: 429, headers: { "Retry-After": header } }));
      await new PushRetryQueue(client as never).processQueue();
      const update = client.updateCalls.find(c => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID)!;
      assert.equal(Date.parse(String(update.patch.next_retry_at)) - Date.parse(String(update.patch.updated_at)), delay * 1000);
    });
  }

  it("HTTP 429 with attempts left re-queues the row and leaves the delivery attempt alone", async () => {
    const client = makeFakeClient([row(1)]);
    _setTestFetch(refuse(429));
    await new PushRetryQueue(client as never).processQueue();

    const requeued = client.updateCalls.find(
      (c) => c.table === "push_retry_queue" && c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID);
    assert.ok(requeued, "a rate-limited retry must be queued again");
    assert.equal(requeued.patch.attempt_count, 2);
    assert.equal(client.updateCalls.filter((c) => c.table === "notification_delivery_attempts").length, 0);
  });

  it("HTTP 429 on the last attempt ends as failed, never sent", async () => {
    const client = makeFakeClient([row(2)]);
    _setTestFetch(refuse(429));
    await new PushRetryQueue(client as never).processQueue();

    const attempt = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts").at(-1);
    assert.equal(attempt?.patch.status, "failed");
    assert.equal(attempt?.patch.error_message, "failed after 3 attempts");
  });

  it("HTTP 400 ends the row and its delivery attempt as failed at once, with the status", async () => {
    const client = makeFakeClient([row(1)]);
    _setTestFetch(refuse(400));
    await new PushRetryQueue(client as never).processQueue();

    const queueUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue" && c.filters.id === QUEUE_ROW_ID);
    assert.ok(!queueUpdates.some((c) => c.patch.status === "queued"), "must not be queued again");
    assert.ok(!queueUpdates.some((c) => c.patch.status === "sent"), "must not be finalised as sent");
    assert.equal(queueUpdates.at(-1)?.patch.status, "failed");
    assert.equal(queueUpdates.at(-1)?.patch.last_error, "push provider refused the request (HTTP 400)");

    const attempt = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts").at(-1);
    assert.equal(attempt?.patch.status, "failed");
    assert.equal(attempt?.patch.error_message, "push provider refused the request (HTTP 400)");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// A provider that answers late, asks for a long wait, or outlives the notice
//
// Review of the release candidate (2026-12-18) found three ways a queued push
// could go wrong after the claim nonce arrived:
//   - a reply slower than the two-minute stale-claim threshold was discarded
//     by the nonce, the attempt was never counted, and the push was sent again
//     on every recovery without end;
//   - Retry-After had no upper limit, so one header could hold a push for hours;
//   - a retry was sent even when its notice had been dismissed, had expired or
//     had been deleted in the meantime.
// ─────────────────────────────────────────────────────────────────────────────
describe("PushRetryQueue — a provider that never answers", () => {
  const row = (attemptCount: number) => ({
    id: QUEUE_ROW_ID, user_id: USER_ID, notification_id: NOTIF_ID, tokens: [PUSH_TOKEN], payload: BASE_PAYLOAD,
    attempt_count: attemptCount, max_attempts: 3, delivery_attempt_id: ATTEMPT_ID, status: "queued",
    next_retry_at: new Date(Date.now() - 1_000).toISOString(),
  });
  const silent: typeof fetch = () => new Promise<Response>(() => { /* never answers, ignores the abort signal */ });
  afterEach(() => { _setTestPushTimeoutMs(null); });

  it("ordinary push: gives up on the request and ends as outcome unknown, with no second send (owner decision G)", async () => {
    _setTestPushTimeoutMs(25);
    _setTestFetch(silent);
    const client = makeFakeClient([row(1)]);
    await new PushRetryQueue(client as never).processQueue();
    const own = client.updateCalls.filter((c) => c.table === "push_retry_queue" && c.filters.id === QUEUE_ROW_ID);
    assert.equal(own.some((c) => c.patch.status === "queued"), false, "not queued again: the provider may have taken it");
    assert.deepEqual([own.at(-1)?.patch.status, own.at(-1)?.patch.last_error], ["failed", OUTCOME_UNKNOWN]);
  });

  it("safety push: gives up on the request, counts the attempt and queues the row again under its own claim", async () => {
    _setTestPushTimeoutMs(25);
    _setTestFetch(silent);
    const client = makeFakeClient([{ ...row(1), payload: { ...BASE_PAYLOAD, data: { category: "safe_return", eventType: "safe_return.missed", priority: "urgent" } } }], { notice: { id: NOTIF_ID, user_id: USER_ID, dismissed_at: null, expires_at: null } });
    const started = Date.now();
    await new PushRetryQueue(client as never).processQueue();
    assert.ok(Date.now() - started < 5_000, "the worker must not wait for a reply that never comes");

    const requeued = client.updateCalls.find(
      (c) => c.table === "push_retry_queue" && c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID);
    assert.ok(requeued, "the row is queued again by the worker that still holds its claim");
    assert.equal(requeued.patch.attempt_count, 2, "the attempt is counted, so the retries are bounded");
    assert.ok(requeued.filters.claim_nonce, "written under the claim, not by a later recovery");
  });

  it("ends as failed on the last attempt instead of being sent again", async () => {
    _setTestPushTimeoutMs(25);
    _setTestFetch(silent);
    const client = makeFakeClient([row(2)]);
    await new PushRetryQueue(client as never).processQueue();

    const last = client.updateCalls.filter((c) => c.table === "push_retry_queue" && c.filters.id === QUEUE_ROW_ID).at(-1);
    assert.equal(last?.patch.status, "failed");
    assert.equal(last?.patch.last_error, OUTCOME_UNKNOWN, "no reply ever came, so whether the provider took it is not known");
    const attempt = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts").at(-1);
    assert.equal((attempt?.patch.metadata as { pushOutcome?: string }).pushOutcome, "unknown");
  });
});

// Owner decision D (2026-12-18). Until then a wait longer than the limit was cut to it (five
// minutes) and the provider asked again early; these cases pinned that. Now a wait up to 15
// minutes inside the push's useful time is kept, and anything longer expires the push.
describe("PushRetryQueue — the provider's Retry-After: kept up to 15 minutes, otherwise the push expires", () => {
  const SIX_HOURS = 21_600_000;
  const SAFE = { category: "safe_return", eventType: "safe_return.missed", priority: "urgent" };
  const row = (extra: Record<string, unknown> = {}) => ({
    id: QUEUE_ROW_ID, user_id: USER_ID, notification_id: null, tokens: [PUSH_TOKEN], payload: BASE_PAYLOAD,
    attempt_count: 1, max_attempts: 3, delivery_attempt_id: ATTEMPT_ID, status: "queued",
    created_at: new Date(Date.now() - 1_000).toISOString(), next_retry_at: new Date(Date.now() - 1_000).toISOString(), ...extra,
  });
  const waitOf = (iso: unknown, from: number) => new Date(iso as string).getTime() - from;
  const lastOwn = (client: ReturnType<typeof makeFakeClient>) => client.updateCalls.filter((c) => c.table === "push_retry_queue" && c.filters.id === QUEUE_ROW_ID).at(-1);
  afterEach(() => { _setTestSendPush(null); _setTestRetryAlarm(null); });

  it("the limit is 15 minutes", () => { assert.equal(MAX_PROVIDER_WAIT_MS, 15 * 60 * 1_000); });

  it("a first enqueue told to wait six hours is stored marked and due at once, and the worker ends it without sending", async () => {
    const client = makeFakeClient([]);
    const before = Date.now();
    await new PushRetryQueue(client as never).enqueue({
      notificationId: null, userId: USER_ID, tokens: [PUSH_TOKEN], payload: BASE_PAYLOAD, deliveryAttemptId: ATTEMPT_ID, retryAfterMs: SIX_HOURS,
    });
    const stored = client.insertedRows["push_retry_queue"]![0]!;
    assert.ok(waitOf(stored.next_retry_at, before) <= 7_000, "not held for the limit and then asked again early");
    assert.equal((stored.payload as { waitTooLong?: boolean }).waitTooLong, true);

    let sends = 0;
    _setTestSendPush(async (tokens) => { sends++; return { sent: tokens.length, errors: [] }; });
    const worker = makeFakeClient([row({ payload: stored.payload })]);
    await new PushRetryQueue(worker as never).processQueue();
    assert.deepEqual([sends, lastOwn(worker)?.patch.status, lastOwn(worker)?.patch.last_error], [0, "failed", WAIT_TOO_LONG]);
    assert.deepEqual(worker.updateCalls.filter((c) => c.table === "notification_delivery_attempts").map((c) => c.patch.status), ["failed"]);
  });

  it("a wait inside the limit is kept as the provider gave it: two minutes, and twelve minutes (inside the 15-minute lifetime)", async () => {
    for (const ms of [120_000, 720_000]) {
      const client = makeFakeClient([]);
      const before = Date.now();
      await new PushRetryQueue(client as never).enqueue({
        notificationId: NOTIF_ID, userId: USER_ID, tokens: [PUSH_TOKEN], payload: BASE_PAYLOAD, deliveryAttemptId: null, retryAfterMs: ms,
      });
      const stored = client.insertedRows["push_retry_queue"]![0]!;
      const wait = waitOf(stored.next_retry_at, before);
      assert.ok(wait >= ms && wait <= ms + 2_000, `waited ${wait} ms for ${ms}`);
      assert.equal((stored.payload as { waitTooLong?: boolean }).waitTooLong, undefined);
    }
  });

  it("a second refusal with a six-hour wait expires the push; it is not asked again at the limit", async () => {
    _setTestSendPush(async () => ({ sent: 0, errors: [], retryable: true, refusedStatus: 429, retryAfterMs: SIX_HOURS }));
    const client = makeFakeClient([row()]);
    await new PushRetryQueue(client as never).processQueue();
    assert.deepEqual([lastOwn(client)?.patch.status, lastOwn(client)?.patch.last_error, lastOwn(client)?.patch.attempt_count], ["failed", WAIT_TOO_LONG, 2]);
  });

  it("a wait inside the limit but past what is left of the useful time expires the push too", async () => {
    // No notice behind it, so five minutes of useful time; queued three minutes ago; the provider asks for four more.
    _setTestSendPush(async () => ({ sent: 0, errors: [], retryable: true, refusedStatus: 429, retryAfterMs: 240_000 }));
    const late = makeFakeClient([row({ created_at: new Date(Date.now() - 3 * 60_000).toISOString() })]);
    await new PushRetryQueue(late as never).processQueue();
    assert.deepEqual([lastOwn(late)?.patch.status, lastOwn(late)?.patch.last_error], ["failed", WAIT_TOO_LONG]);
    // The same wait with time to spare is kept.
    const early = makeFakeClient([row()]);
    const before = Date.now();
    await new PushRetryQueue(early as never).processQueue();
    const wait = waitOf(lastOwn(early)?.patch.next_retry_at, before);
    assert.deepEqual([lastOwn(early)?.patch.status, wait >= 240_000 && wait <= 242_000], ["queued", true]);
  });

  it("for a safety push an expiry raises the alarm: it never ends in silence", async () => {
    const alarms: Array<Record<string, unknown>> = [];
    _setTestRetryAlarm((fields) => { alarms.push(fields); });
    _setTestSendPush(async () => ({ sent: 0, errors: [], retryable: true, refusedStatus: 429, retryAfterMs: SIX_HOURS }));
    const client = makeFakeClient([row({ payload: { ...BASE_PAYLOAD, data: SAFE } })]);
    await new PushRetryQueue(client as never).processQueue();
    assert.deepEqual([lastOwn(client)?.patch.status, lastOwn(client)?.patch.last_error, alarms.length, alarms[0]?.reason], ["failed", WAIT_TOO_LONG, 1, WAIT_TOO_LONG]);

    // And the row marked at the first dispatch.
    const marked = makeFakeClient([row({ payload: { ...BASE_PAYLOAD, data: SAFE, waitTooLong: true } })]);
    await new PushRetryQueue(marked as never).processQueue();
    assert.deepEqual([lastOwn(marked)?.patch.last_error, alarms.length], [WAIT_TOO_LONG, 2]);
  });
});

describe("PushRetryQueue — a retry is sent only while its notice is still current", () => {
  const row = (notificationId: string | null = NOTIF_ID) => ({
    id: QUEUE_ROW_ID, user_id: USER_ID, notification_id: notificationId, tokens: [PUSH_TOKEN], payload: BASE_PAYLOAD,
    attempt_count: 1, max_attempts: 3, delivery_attempt_id: ATTEMPT_ID, status: "queued",
    next_retry_at: new Date(Date.now() - 1_000).toISOString(),
  });
  async function run(opts: FakeClientOpts, queueRow = row()) {
    let sends = 0;
    _setTestSendPush(async (tokens) => { sends++; return { sent: tokens.length, errors: [] }; });
    const client = makeFakeClient([queueRow], opts);
    await new PushRetryQueue(client as never).processQueue();
    const last = client.updateCalls.filter((c) => c.table === "push_retry_queue" && c.filters.id === QUEUE_ROW_ID).at(-1);
    const attempt = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts").at(-1);
    return { sends, last, attempt };
  }
  const STOPPED = "notice dismissed, expired or gone before the retry";

  for (const [name, notice] of [
    ["dismissed", { id: NOTIF_ID, dismissed_at: new Date(Date.now() - 60_000).toISOString(), expires_at: null }],
    ["expired",   { id: NOTIF_ID, dismissed_at: null, expires_at: new Date(Date.now() - 60_000).toISOString() }],
    ["deleted",   null],
  ] as const) {
    it(`a ${name} notice ends the retry as failed and sends nothing`, async () => {
      const r = await run({ notice });
      assert.equal(r.sends, 0);
      assert.deepEqual([r.last?.patch.status, r.last?.patch.last_error], ["failed", STOPPED]);
      assert.deepEqual([r.attempt?.patch.status, r.attempt?.patch.error_message], ["failed", STOPPED]);
    });
  }

  it("a notice that is open and not yet expired is sent", async () => {
    const r = await run({ notice: { id: NOTIF_ID, dismissed_at: null, expires_at: new Date(Date.now() + 3_600_000).toISOString() } });
    assert.equal(r.sends, 1);
    assert.equal(r.last?.patch.status, "sent");
  });

  it("a notice that cannot be read is not sent blind: the row waits, and no attempt is used up", async () => {
    const r = await run({ noticeError: { message: "connection reset" } });
    assert.equal(r.sends, 0);
    assert.deepEqual([r.last?.patch.status, "attempt_count" in (r.last?.patch ?? {})], ["queued", false]);
  });

  it("a push with no notice (a call, a direct alert) is sent without that check", async () => {
    const r = await run({ notice: null }, row(null));
    assert.equal(r.sends, 1);
    assert.equal(r.last?.patch.status, "sent");
  });
});

describe("PushRetryQueue — a deleted notice is still recognised through the payload", () => {
  // Deleting a notice sets push_retry_queue.notification_id to NULL. The router
  // puts the same id in the push payload, and the retry reads it from there.
  const row = (data: Record<string, unknown>) => ({
    id: QUEUE_ROW_ID, user_id: USER_ID, notification_id: null, tokens: [PUSH_TOKEN], payload: { ...BASE_PAYLOAD, data },
    attempt_count: 1, max_attempts: 3, delivery_attempt_id: null, status: "queued",
    next_retry_at: new Date(Date.now() - 1_000).toISOString(),
  });
  async function sends(data: Record<string, unknown>): Promise<number> {
    let count = 0;
    _setTestSendPush(async (tokens) => { count++; return { sent: tokens.length, errors: [] }; });
    await new PushRetryQueue(makeFakeClient([row(data)], { notice: null }) as never).processQueue();
    return count;
  }

  it("a row whose notice id survives only in the payload is not sent once that notice is gone", async () => {
    assert.equal(await sends({ notificationId: NOTIF_ID }), 0);
  });

  it("a payload value that is not a notice id is never used as one", async () => {
    assert.equal(await sends({ notificationId: "not-a-uuid" }), 1);
    assert.equal(await sends({ callId: NOTIF_ID }), 1);
  });
});

describe("PushRetryQueue — a retry asks again who may receive it, and how old it is", () => {
  const QUEUED_AT = "2026-12-18T10:00:00.000Z";
  const at = (seconds: number) => new Date(Date.parse(QUEUED_AT) + seconds * 1_000).toISOString();
  const row = (data: Record<string, unknown>, notificationId: string | null = NOTIF_ID) => ({
    id: QUEUE_ROW_ID, user_id: USER_ID, notification_id: notificationId, tokens: [PUSH_TOKEN], payload: { ...BASE_PAYLOAD, data },
    attempt_count: 1, max_attempts: 3, delivery_attempt_id: null, status: "queued", created_at: QUEUED_AT, next_retry_at: QUEUED_AT,
  });
  const NOTICE = { id: NOTIF_ID, user_id: USER_ID, actor_id: null, source_type: null, source_id: null, dismissed_at: null, expires_at: null };
  async function run(item: ReturnType<typeof row>, now: string) {
    let sends = 0;
    _setTestNow(() => now);
    _setTestSendPush(async (tokens) => { sends++; return { sent: tokens.length, errors: [] }; });
    const db = makeFakeClient([item], { notice: NOTICE });
    await new PushRetryQueue(db as never).processQueue();
    const last = db.updateCalls.filter((c) => c.table === "push_retry_queue" && c.filters.id === QUEUE_ROW_ID).at(-1);
    return { sends, status: last?.patch.status, error: last?.patch.last_error };
  }
  afterEach(() => { _allowRetryAudience(async () => true); _setTestNow(null); _setTestSendPush(null); });

  it("a recipient who may no longer receive the notice is not sent it", async () => {
    _allowRetryAudience(async () => false);
    assert.deepEqual(await run(row({}), at(5)), { sends: 0, status: "failed", error: "recipient may no longer receive this notice" });
  });

  it("an audience that cannot be read is not sent blind: the row waits", async () => {
    _allowRetryAudience(async () => { throw new Error("audience unreadable"); });
    const out = await run(row({}), at(5));
    assert.deepEqual([out.sends, out.status], [0, "queued"]);
  });

  // Owner decision E (2026-12-18). The second half pinned one hour for every other push.
  it("an incoming-call push is ended once it is older than its ring (45 s); an ordinary push after 15 minutes; one with no notice behind it after 5", async () => {
    assert.deepEqual(PUSH_USEFUL_FOR_MS, {
      "call.incoming": 45_000, layover_return: 600_000,
      "circle.need_help_host_alert": 900_000, "needs_help_triggered": 900_000, "telegraph.safety_all_clear": 900_000, "safe_return.cleared": 900_000,
      "safe_return.missed": 1_800_000, safety: 1_800_000, unbacked: 300_000, default: 900_000,
    });
    const TOO_OLD = "queued too long ago to be worth sending";
    // Review of 352c344f1: a call is a single attempt. It is no longer queued; a row found queued
    // (from before) is ended unsent, inside its 45 seconds as well as after them.
    const ONE_ATTEMPT = "an incoming call is a single attempt: it is not sent again";
    assert.deepEqual(await run(row({ eventType: "call.incoming" }), at(46)), { sends: 0, status: "failed", error: ONE_ATTEMPT });
    assert.deepEqual(await run(row({ eventType: "call.incoming" }), at(4)), { sends: 0, status: "failed", error: ONE_ATTEMPT });
    const stored = makeFakeClient([]);
    assert.equal(await new PushRetryQueue(stored as never).enqueue({
      notificationId: NOTIF_ID, userId: USER_ID, tokens: [PUSH_TOKEN], payload: { ...BASE_PAYLOAD, data: { eventType: "call.incoming" } }, deliveryAttemptId: ATTEMPT_ID,
    }), true);
    assert.equal((stored.insertedRows["push_retry_queue"] ?? []).length, 0, "a call is never queued");
    assert.equal((await run(row({ eventType: "trip.updated" }), at(899))).sends, 1);
    assert.deepEqual(await run(row({ eventType: "trip.updated" }), at(901)), { sends: 0, status: "failed", error: TOO_OLD });
    assert.equal((await run(row({}, null), at(299))).sends, 1);
    assert.deepEqual(await run(row({}, null), at(301)), { sends: 0, status: "failed", error: TOO_OLD }, "a push with no notice behind it has five minutes");
  });

  it("E: each kind has its own lifetime, and an event type cannot claim a class's", () => {
    const of = (data: Record<string, unknown>, backed = true) => pushLifetimeMs({ ...BASE_PAYLOAD, data } as never, backed) / 60_000;
    assert.deepEqual([
      of({ eventType: "circle.need_help_host_alert", category: "safety" }), of({ eventType: "safe_return.missed", category: "safe_return" }),
      of({ eventType: "telegraph.sos", category: "safety" }), of({ eventType: "telegraph.safety_all_clear", category: "safety" }),
      of({ eventType: "layover.return.leave_now" }), of({ eventType: "trip.updated" }), of({ eventType: "trip.updated" }, false),
      of({ eventType: "safety" }), of({ eventType: "unbacked" }), of({ eventType: "default" }, false), of({ eventType: "call.incoming" }, false) * 60,
      of({ eventType: "layover.return.start_heading_back" }), of({ eventType: "layover.return.get_help" }), of({ eventType: "layover_return" }),
    ], [15, 30, 30, 15, 10, 15, 5, 15, 15, 5, 45, 10, 10, 15]);
  });

  // Review of 352c344f1: a producer's metadata.eventType overwrites data.eventType ("leave now" travels as
  // 'flight_delay'), so the lifetime is read from the notice's own event type, stored beside the event time.
  it("E: the lifetime follows the notice's own event type, not the one in the data sent to the phone", () => {
    const stored = { ...BASE_PAYLOAD, data: { eventType: "flight_delay", category: "airport" }, eventKind: "layover.return.leave_now" };
    assert.equal(pushLifetimeMs(stored as never) / 60_000, 10, "stored by the router at queueing");
    assert.equal(pushLifetimeMs({ ...BASE_PAYLOAD, data: { eventType: "flight_delay" } } as never, true, "layover.return.get_help") / 60_000, 10, "an older row: from the notice the worker read");
    assert.equal(pushLifetimeMs({ ...BASE_PAYLOAD, data: { eventType: "flight_delay" } } as never) / 60_000, 15, "nothing else known: the data's");
  });

  it("E: a push that names an event or a trip has something behind it (15 minutes); one that names nothing has 5", () => {
    assert.deepEqual([
      pushIsBacked(null, { ...BASE_PAYLOAD, data: { eventId: "e1", type: "event_cancelled" } } as never),
      pushIsBacked(null, { ...BASE_PAYLOAD, data: { tripId: "t1", type: "trip_invite_received" } } as never),
      pushIsBacked(null, { ...BASE_PAYLOAD, data: { type: "memory_tag" } } as never), pushIsBacked(null, BASE_PAYLOAD as never), pushIsBacked(NOTIF_ID, BASE_PAYLOAD as never),
    ], [true, true, false, false, true]);
  });

  it("E: an event time in the future does not lengthen the life: it counts from the queueing at the latest", async () => {
    const ahead = new Date(Date.parse(QUEUED_AT) + 24 * 3_600_000).toISOString();
    const stored = () => ({ ...row({ eventType: "trip.updated" }), payload: { ...BASE_PAYLOAD, data: { eventType: "trip.updated" }, eventAt: ahead } });
    assert.equal((await run(stored() as never, at(899))).sends, 1);
    assert.deepEqual(await run(stored() as never, at(901)), { sends: 0, status: "failed", error: "queued too long ago to be worth sending" });
  });

  it("E: the lifetime counts from the original event, and a retry never extends it", async () => {
    // The event was 14 minutes before the retry row was queued (a first dispatch that was recovered late).
    const eventAt = new Date(Date.parse(QUEUED_AT) - 14 * 60_000).toISOString();
    const stored = () => ({ ...row({ eventType: "trip.updated" }), payload: { ...BASE_PAYLOAD, data: { eventType: "trip.updated" }, eventAt } });
    assert.equal((await run(stored() as never, at(59))).sends, 1, "14 minutes 59 seconds after the event");
    assert.deepEqual(await run(stored() as never, at(61)), { sends: 0, status: "failed", error: "queued too long ago to be worth sending" }, "one minute into the retry row's life, 15 after the event");
    // The stored time never reaches the provider.
    let sent: Record<string, unknown> | null = null;
    _setTestSendPush(async (tokens, payload) => { sent = payload as never; return { sent: tokens.length, errors: [] }; });
    const db = makeFakeClient([stored()], { notice: NOTICE });
    _setTestNow(() => at(30));
    await new PushRetryQueue(db as never).processQueue();
    assert.equal(sent !== null && !("eventAt" in sent), true);
  });

  it("E: enqueue stores the event time, and a provider wait is measured against the lifetime from it", async () => {
    const client = makeFakeClient([]);
    const eventAt = new Date(Date.now() - 10 * 60_000).toISOString();
    await new PushRetryQueue(client as never).enqueue({
      notificationId: NOTIF_ID, userId: USER_ID, tokens: [PUSH_TOKEN], payload: BASE_PAYLOAD, deliveryAttemptId: ATTEMPT_ID, retryAfterMs: 6 * 60_000, eventAt,
    });
    const stored = client.insertedRows["push_retry_queue"]![0]!.payload as { eventAt?: string; waitTooLong?: boolean };
    assert.deepEqual([stored.eventAt, stored.waitTooLong], [eventAt, true], "ten minutes old, asked to wait six more: past the fifteen");
  });
});

describe("PushRetryQueue — a worker that dies after every send", () => {
  // Owner decision C (2026-12-18). This block pinned the rule of a900e8562: stale-claim recovery did not count an
  // attempt, so only the useful time ended the repeats, and "any other push" was sent again 29 times in its hour.
  // Each send is now counted in the row before the provider is asked, so a death after the count uses the attempt up.
  // Each round models one death: the worker wrote the count and the mark, asked the provider and died before writing
  // the result; the row was left 'processing', is recovered after the stale threshold and claimed again.
  const QUEUED_AT = "2026-12-18T10:00:00.000Z";
  const STALE_MS = 2 * 60 * 1_000;
  async function sendsUntilEnded(eventType: string): Promise<{ sends: number; error: unknown }> {
    let sends = 0;
    _setTestSendPush(async () => { sends++; return new Promise<never>(() => {}); });
    const item: Record<string, unknown> = {
      id: QUEUE_ROW_ID, user_id: USER_ID, notification_id: null, tokens: [PUSH_TOKEN], payload: { ...BASE_PAYLOAD, data: { eventType } },
      attempt_count: 1, max_attempts: 3, delivery_attempt_id: null, status: "queued", created_at: QUEUED_AT, next_retry_at: QUEUED_AT,
    };
    for (let round = 1; round <= 200; round++) {
      const now = new Date(Date.parse(QUEUED_AT) + round * (STALE_MS + 1_000)).toISOString();
      _setTestNow(() => now);
      const db = makeFakeClient([{ ...item }], { notice: null });
      // The dead worker never returns: give the pass the time to reach the provider or to end the row.
      void new PushRetryQueue(db as never).processQueue();
      await new Promise((r) => setTimeout(r, 25));
      const own = db.updateCalls.filter((c) => c.table === "push_retry_queue" && c.filters.id === QUEUE_ROW_ID && c.filters.status === "processing");
      for (const call of own) Object.assign(item, call.patch);
      if (item.status === "failed" || item.status === "sent") return { sends, error: item.last_error };
      // What stale recovery hands back: queued and due, everything else as the dead worker left it.
      Object.assign(item, { status: "queued", next_retry_at: now });
    }
    return { sends, error: "never ended" };
  }
  afterEach(() => { _setTestNow(null); _setTestSendPush(null); _setTestResendWhenUnknown(null); });

  it("an incoming call is never sent again: the first recovery is already past its minute", async () => {
    assert.equal((await sendsUntilEnded("call.incoming")).sends, 0);
  });

  it("any other push is sent once more and then ended as unknown: the death used the attempt up (was 29 repeats)", async () => {
    assert.deepEqual(await sendsUntilEnded("trip.updated"), { sends: 1, error: OUTCOME_UNKNOWN });
  });

  it("even with resending after an unknown outcome allowed, the counted attempts stop it at three sends in all", async () => {
    _setTestResendWhenUnknown({ safety: true, other: true });
    assert.deepEqual(await sendsUntilEnded("trip.updated"), { sends: 2, error: ATTEMPTS_USED_UP });
  });
});

describe("PushRetryQueue — a retry that waited while push was switched off", () => {
  // The queue is paused, not emptied, while push_notifications_enabled is false. When push comes back the
  // row is claimed like any other, so everything a claim checks is checked then, however long it waited.
  const QUEUED_AT = "2026-12-16T10:00:00.000Z";
  const NOTICE = { id: NOTIF_ID, user_id: USER_ID, actor_id: null, source_type: null, source_id: null, dismissed_at: null, expires_at: null };
  const row = (eventType: string) => ({
    id: QUEUE_ROW_ID, user_id: USER_ID, notification_id: NOTIF_ID, tokens: [PUSH_TOKEN], payload: { ...BASE_PAYLOAD, data: { eventType } },
    attempt_count: 1, max_attempts: 3, delivery_attempt_id: null, status: "queued", created_at: QUEUED_AT, next_retry_at: QUEUED_AT,
  });
  async function tick(pushEnabled: boolean, now: string, eventType = "trip.updated") {
    let sends = 0;
    _setTestNow(() => now);
    _setTestSendPush(async (tokens) => { sends++; return { sent: tokens.length, errors: [] }; });
    const db = makeFakeClient([row(eventType)], { pushEnabled, notice: NOTICE });
    await new PushRetryQueue(db as never).processQueue();
    const last = db.updateCalls.filter((c) => c.table === "push_retry_queue" && c.filters.id === QUEUE_ROW_ID).at(-1);
    return { sends, status: last?.patch.status, error: last?.patch.last_error };
  }
  afterEach(() => { _allowRetryAudience(async () => true); _setTestNow(null); _setTestSendPush(null); });
  const TWO_DAYS_LATER = "2026-12-18T10:00:00.000Z";
  const SOON = "2026-12-16T10:00:30.000Z";

  it("while push is off the row is neither sent nor ended", async () => {
    assert.deepEqual(await tick(false, TWO_DAYS_LATER), { sends: 0, status: undefined, error: undefined });
  });

  it("push back on after two days: an incoming call is ended as too old, not sent", async () => {
    // Since the review of 352c344f1 a call found queued is ended as a single attempt, whatever its age.
    assert.deepEqual(await tick(true, TWO_DAYS_LATER, "call.incoming"),
      { sends: 0, status: "failed", error: "an incoming call is a single attempt: it is not sent again" });
  });

  it("push back on inside the useful time: the audience is asked again, and a block made meanwhile stops the push", async () => {
    let asked = 0;
    _allowRetryAudience(async () => { asked++; return false; });
    assert.deepEqual(await tick(true, SOON), { sends: 0, status: "failed", error: "recipient may no longer receive this notice" });
    assert.equal(asked, 1);
  });

  it("push back on inside the useful time with nothing changed: sent", async () => {
    assert.equal((await tick(true, SOON)).sends, 1);
  });
});

describe("PushRetryQueue — a safety push is not lost to a provider outage", () => {
  // One row lives through the whole outage: the fake applies the worker's own updates to it.
  const QUEUED_AT = "2026-12-18T10:00:00.000Z";
  const SAFETY = { category: "safe_return", eventType: "safe_return.trusted_circle_alert", priority: "urgent" };
  const OTHER = { category: "trips", eventType: "trip.updated", priority: "normal" };
  function outage(data: Record<string, unknown>, providerBackAfterSeconds: number, reply: () => Record<string, unknown>, marks: Record<string, unknown> = {}) {
    const item: Record<string, unknown> = {
      id: QUEUE_ROW_ID, user_id: USER_ID, notification_id: null, tokens: [PUSH_TOKEN], payload: { ...BASE_PAYLOAD, data, ...marks },
      attempt_count: 1, max_attempts: 3, delivery_attempt_id: null, status: "queued", created_at: QUEUED_AT, next_retry_at: QUEUED_AT,
    };
    const db = makeFakeClient([item]);
    const sendsAt: number[] = [];
    let clock = Date.parse(QUEUED_AT);
    _setTestNow(() => new Date(clock).toISOString());
    _setTestSendPush(async (tokens) => {
      const elapsed = (clock - Date.parse(QUEUED_AT)) / 1_000;
      sendsAt.push(elapsed);
      return elapsed >= providerBackAfterSeconds ? { sent: tokens.length, errors: [] } : reply() as never;
    });
    return {
      item, sendsAt,
      async run(forSeconds: number) {
        const queue = new PushRetryQueue(db as never);
        let applied = 0;
        for (let s = 0; s <= forSeconds && item.status === "queued"; s += 5) {
          clock = Date.parse(QUEUED_AT) + s * 1_000;
          await queue.processQueue();
          // The double records a worker's later updates without applying them. Apply the ones it
          // wrote to this row under its claim, as the database would.
          for (const call of db.updateCalls.slice(applied)) {
            if (call.table === "push_retry_queue" && call.filters.id === QUEUE_ROW_ID && call.filters.claim_nonce === item.claim_nonce) Object.assign(item, call.patch);
          }
          applied = db.updateCalls.length;
        }
      },
    };
  }
  const refused503 = () => ({ sent: 0, errors: [], retryable: true, refusedStatus: 503 });
  const noReply = () => ({ sent: 0, errors: [], retryable: true, outcomeUnknown: true });
  afterEach(() => { _setTestNow(null); _setTestSendPush(null); });

  it("the classes: the safety and safe_return categories are safety; urgent priority alone is not", () => {
    assert.equal(pushRetryClass({ ...BASE_PAYLOAD, data: SAFETY } as never), "safety");
    assert.equal(pushRetryClass({ ...BASE_PAYLOAD, data: { category: "safety", priority: "normal" } } as never), "safety");
    for (const category of ["admin", "rent_buddy", "airport"]) {
      assert.equal(pushRetryClass({ ...BASE_PAYLOAD, data: { category, priority: "urgent" } } as never), "other", `urgent ${category} is not a safety push`);
    }
    assert.equal(pushRetryClass({ ...BASE_PAYLOAD, data: OTHER } as never), "other");
    assert.equal(pushRetryClass(BASE_PAYLOAD as never), "other");
  });

  it("a five-minute 503 outage: the safety alert is delivered when the provider is back", async () => {
    const o = outage(SAFETY, 300, refused503);
    await o.run(900);
    assert.equal(o.item.status, "sent");
    assert.ok(o.sendsAt.length > 3, `asked ${o.sendsAt.length} times: more than three attempts`);
    assert.ok(o.sendsAt.at(-1)! >= 300 && o.sendsAt.at(-1)! <= 600, `delivered ${o.sendsAt.at(-1)} s after queueing`);
    const gaps = o.sendsAt.slice(1).map((t, i) => t - o.sendsAt[i]!);
    assert.deepEqual(gaps, [...gaps].sort((a, b) => a - b), `the waits grow: ${gaps.join(", ")}`);
  });

  it("the same outage for an ordinary push: three attempts, then failed (unchanged)", async () => {
    const o = outage(OTHER, 300, refused503);
    await o.run(900);
    assert.deepEqual([o.item.status, o.item.last_error, o.sendsAt.length], ["failed", "failed after 3 attempts", 2]);
  });

  // Owner decision E (2026-12-18): a safety alert lives 30 minutes from its event (was one hour from the queueing).
  it("a provider that never comes back: the safety alert ends when its 30 minutes are over, with an alarm", async () => {
    const alarms: string[] = [];
    _setTestRetryAlarm((_fields, message) => { alarms.push(message); });
    try {
      const o = outage(SAFETY, Infinity, refused503);
      await o.run(2_200); // the last wait is five minutes, so the claim that ends it can come that long after the 30 minutes
      assert.deepEqual([o.item.status, o.item.last_error], ["failed", "queued too long ago to be worth sending"]);
      assert.ok(o.sendsAt.length >= 6 && o.sendsAt.length <= 14, `asked ${o.sendsAt.length} times in the 30 minutes`);
      assert.ok(o.sendsAt.at(-1)! <= 1_800);
      assert.ok(alarms.some((m) => m.includes("ALARM") && m.includes("safety push")), alarms.join(" | "));
    } finally { _setTestRetryAlarm(null); }
  });

  it("no reply at all (the push may have been accepted): still three attempts, and the end state says unknown", async () => {
    assert.deepEqual(RESEND_WHEN_ACCEPTANCE_UNKNOWN, { safety: true, other: false }, "owner decision G, 2026-12-18: yes for safety, no for ordinary pushes");
    // As enqueue() writes it when the first dispatch got no reply.
    const o = outage(SAFETY, Infinity, noReply, { outcomeUnknown: true, lostReplies: 1 });
    await o.run(900);
    assert.deepEqual([o.item.status, o.item.last_error, o.sendsAt.length], ["failed", OUTCOME_UNKNOWN, 2]);
  });
});

describe("PushRetryQueue — a retry is not stricter than the first dispatch for a safety push", () => {
  const NOTICE = { id: NOTIF_ID, user_id: USER_ID, actor_id: null, source_type: null, source_id: null, created_at: null, dismissed_at: null, expires_at: null };
  async function run(payloadExtra: Record<string, unknown>, data: Record<string, unknown>, allowed = false) {
    let asked = 0, sends = 0;
    const parts: unknown[] = [];
    _allowRetryAudience(async (_db, _notice, p) => { asked++; parts.push(p); return allowed; });
    _setTestSendPush(async (tokens) => { sends++; return { sent: tokens.length, errors: [] }; });
    const db = makeFakeClient([{
      id: QUEUE_ROW_ID, user_id: USER_ID, notification_id: NOTIF_ID, tokens: [PUSH_TOKEN], payload: { ...BASE_PAYLOAD, data, ...payloadExtra },
      attempt_count: 1, max_attempts: 3, delivery_attempt_id: null, status: "queued", next_retry_at: new Date(Date.now() - 1_000).toISOString(),
    }], { notice: NOTICE });
    await new PushRetryQueue(db as never).processQueue();
    return { asked, sends, parts };
  }
  afterEach(() => { _allowRetryAudience(async () => true); _setTestSendPush(null); });
  const SAFETY = { category: "safe_return", eventType: "safe_return.trusted_circle_alert", priority: "urgent" };

  it("a safety alert routed directly asks blocks and trip membership again, and leaves out only the account state", async () => {
    assert.deepEqual(await run({}, SAFETY, true), { asked: 1, sends: 1, parts: [{ account: false }] });
  });

  it("a safety alert routed directly is not sent to somebody the block check refuses", async () => {
    assert.deepEqual(await run({}, SAFETY, false), { asked: 1, sends: 0, parts: [{ account: false }] });
  });

  it("a safety notice whose first dispatch did ask the audience asks all of it again", async () => {
    assert.deepEqual(await run({ audienceChecked: true }, SAFETY), { asked: 1, sends: 0, parts: [{ account: true }] });
  });

  it("an ordinary push asks the audience on every retry", async () => {
    assert.deepEqual(await run({}, { category: "trips", eventType: "trip.updated", priority: "normal" }), { asked: 1, sends: 0, parts: [{ account: true }] });
  });

  it("the markers stored with the retry are not sent to the provider", async () => {
    let seen: Record<string, unknown> = {};
    _setTestSendPush(async (tokens, payload) => { seen = payload as never; return { sent: tokens.length, errors: [] }; });
    const db = makeFakeClient([{
      id: QUEUE_ROW_ID, user_id: USER_ID, notification_id: null, tokens: [PUSH_TOKEN], payload: { ...BASE_PAYLOAD, audienceChecked: true, lostReplies: 1, accepted: [] },
      attempt_count: 1, max_attempts: 3, delivery_attempt_id: null, status: "queued", next_retry_at: new Date(Date.now() - 1_000).toISOString(),
    }]);
    // (Since owner decision G an ordinary push marked outcomeUnknown is not sent at all, so that
    // marker is left out here; the claim renewal adds `asked`, which must not be sent either.)
    await new PushRetryQueue(db as never).processQueue();
    assert.deepEqual(Object.keys(seen).sort(), Object.keys(BASE_PAYLOAD).sort());
  });
});

describe("PushRetryQueue — claim held, and only refused addresses go again", () => {
  const SECOND = "ExponentPushToken[second-device-xxxxxxxxxxxx]";
  afterEach(() => { _allowRetryAudience(async () => true); _setTestSendPush(null); });

  it("a worker that lost its claim while checking sends nothing and writes nothing", async () => {
    let sends = 0;
    const item: Record<string, unknown> = {
      id: QUEUE_ROW_ID, user_id: USER_ID, notification_id: NOTIF_ID, tokens: [PUSH_TOKEN], payload: BASE_PAYLOAD,
      attempt_count: 1, max_attempts: 3, delivery_attempt_id: null, status: "queued", next_retry_at: new Date(Date.now() - 1_000).toISOString(),
    };
    // Another worker recovers the row and claims it while this one is still reading the audience.
    _allowRetryAudience(async () => { item.claim_nonce = "another-worker"; return true; });
    _setTestSendPush(async (tokens) => { sends++; return { sent: tokens.length, errors: [] }; });
    const db = makeFakeClient([item], { notice: { id: NOTIF_ID, user_id: USER_ID, dismissed_at: null, expires_at: null } });
    await new PushRetryQueue(db as never).processQueue();
    assert.equal(sends, 0);
    const own = db.updateCalls.filter((c) => c.table === "push_retry_queue" && c.filters.id === QUEUE_ROW_ID);
    assert.deepEqual(own.map((c) => Object.keys(c.patch)), [["updated_at", "attempt_count", "payload"]], "only the refused claim renewal: no completion and no requeue");
  });

  it("when the provider took one address and rate-limited the other, only the other is queued again", async () => {
    const item: Record<string, unknown> = {
      id: QUEUE_ROW_ID, user_id: USER_ID, notification_id: null, tokens: [PUSH_TOKEN, SECOND], payload: BASE_PAYLOAD,
      attempt_count: 1, max_attempts: 3, delivery_attempt_id: null, status: "queued", next_retry_at: new Date(Date.now() - 1_000).toISOString(),
    };
    _setTestSendPush(async () => ({ sent: 1, errors: [{ token: SECOND, error: "MessageRateExceeded" }], retryable: true, retryTokens: [SECOND] }));
    const db = makeFakeClient([item]);
    await new PushRetryQueue(db as never).processQueue();
    const last = db.updateCalls.filter((c) => c.table === "push_retry_queue" && c.filters.id === QUEUE_ROW_ID).at(-1);
    assert.deepEqual([last?.patch.status, last?.patch.tokens], ["queued", [SECOND]]);
  });
});

// ── Review of ca083d7d5 ──────────────────────────────────────────────────────
describe("PushRetryQueue — safety retries through mixed failures", () => {
  const QUEUED_AT = "2026-12-18T10:00:00.000Z";
  const SAFETY = { category: "safe_return", eventType: "telegraph.sos", priority: "urgent" };
  const R503 = { sent: 0, errors: [], retryable: true, refusedStatus: 503 };
  const R502 = { sent: 0, errors: [], retryable: true, refusedStatus: 502, acceptancePossible: true };
  const LOST = { sent: 0, errors: [], retryable: true, outcomeUnknown: true };
  const NO_CONNECTION = { sent: 0, errors: [], retryable: true };
  const R403 = { sent: 0, errors: [], refusedStatus: 403 };
  type Reply = Record<string, unknown> | ((tokens: string[]) => Record<string, unknown>);

  /** One queued row lived through a script of provider replies; a reply past the script is an acceptance. */
  function life(replies: Reply[], o: { data?: Record<string, unknown>; marks?: Record<string, unknown>; fake?: FakeClientOpts; noticeId?: string | null; beforeTick?: (tick: number) => void } = {}) {
    const fake: FakeClientOpts = o.fake ?? {};
    const item: Record<string, unknown> = {
      id: QUEUE_ROW_ID, user_id: USER_ID, notification_id: o.noticeId ?? null, tokens: [PUSH_TOKEN],
      payload: { ...BASE_PAYLOAD, data: o.data ?? SAFETY, ...(o.marks ?? {}) },
      attempt_count: 1, max_attempts: 3, delivery_attempt_id: ATTEMPT_ID, status: "queued", created_at: QUEUED_AT, next_retry_at: QUEUED_AT,
    };
    const db = makeFakeClient([item], fake);
    const sends: Array<{ at: number; tokens: string[]; payload: Record<string, unknown> }> = [];
    const alarms: Array<Record<string, unknown>> = [];
    const alarmTexts: string[] = [];
    let clock = Date.parse(QUEUED_AT);
    _setTestNow(() => new Date(clock).toISOString());
    _setTestRetryAlarm((fields, message) => { alarms.push(fields); alarmTexts.push(String(message)); });
    _setTestSendPush(async (tokens, payload) => {
      sends.push({ at: (clock - Date.parse(QUEUED_AT)) / 1_000, tokens: [...tokens], payload: payload as never });
      const reply = replies[sends.length - 1] ?? { sent: tokens.length, errors: [] };
      return (typeof reply === "function" ? reply([...tokens]) : reply) as never;
    });
    return {
      item, sends, alarms, alarmTexts, db, fake,
      async run(forSeconds: number) {
        const queue = new PushRetryQueue(db as never);
        let applied = 0;
        for (let s = 0, tick = 0; s <= forSeconds && item.status === "queued"; s += 5, tick++) {
          clock = Date.parse(QUEUED_AT) + s * 1_000;
          o.beforeTick?.(tick);
          await queue.processQueue();
          for (const call of db.updateCalls.slice(applied)) {
            if (call.table === "push_retry_queue" && call.filters.id === QUEUE_ROW_ID && call.filters.claim_nonce === item.claim_nonce) Object.assign(item, call.patch);
          }
          applied = db.updateCalls.length;
        }
      },
    };
  }
  afterEach(() => { _setTestNow(null); _setTestSendPush(null); _setTestRetryAlarm(null); _setTestResendWhenUnknown(null); _setTestEndWhenNoLongerTrue(null); _allowRetryAudience(async () => true); });

  it("503, 503, one lost reply, then a healthy provider: delivered, with no alarm", async () => {
    // The first dispatch was the first 503. The script is what the retries get.
    const l = life([R503, LOST]);
    await l.run(600);
    assert.deepEqual([l.item.status, l.sends.length, l.alarms.length], ["sent", 3, 0]);
  });

  it("refused connections, a 503, a failed notice read and a lost reply in one outage: delivered", async () => {
    const fake: FakeClientOpts = { notice: { id: NOTIF_ID, user_id: USER_ID, dismissed_at: null, expires_at: null } };
    const l = life([NO_CONNECTION, R503, NO_CONNECTION, LOST, R503], {
      fake, noticeId: NOTIF_ID,
      beforeTick: (tick) => { if (tick === 3) fake.noticeError = { message: "connection reset" }; else delete fake.noticeError; },
    });
    await l.run(1_800);
    assert.deepEqual([l.item.status, l.sends.length, l.alarms.length], ["sent", 6, 0]);
    assert.equal((l.item.payload as { lostReplies?: number }).lostReplies, 1, "the one lost reply is counted apart from the refusals");
  });

  it("lost replies keep their own limit: three with refusals between them end as unknown, with one alarm", async () => {
    const l = life([LOST, R503, LOST, R503, LOST]);
    await l.run(1_800);
    assert.deepEqual([l.item.status, l.item.last_error, l.sends.length], ["failed", OUTCOME_UNKNOWN, 5]);
    assert.equal(l.alarms.length, 1);
    assert.equal(l.alarms[0]!.outcome, "unknown");
  });

  it("an unreadable device registry uses no attempt of a safety push", async () => {
    let down = true;
    const l = life([], { fake: { currentAddresses: () => (down ? { message: "registry down" } : [PUSH_TOKEN]) }, beforeTick: (tick) => { down = tick < 20; } });
    await l.run(600);
    assert.deepEqual([l.item.status, l.sends.length, l.item.attempt_count], ["sent", 1, 2], "100 seconds of failed reads, then one send, counted as the second attempt");
  });

  it("a check that can never be read ends at the useful time with an alarm, instead of looping for ever", async () => {
    const l = life([], { fake: { noticeError: { message: "permission denied" } }, noticeId: NOTIF_ID });
    await l.run(4_000);
    assert.deepEqual([l.item.status, l.item.last_error, l.sends.length], ["failed", "queued too long ago to be worth sending", 0]);
    assert.equal(l.alarms.length, 1);
  });

  it("every undelivered end of a safety push raises exactly one alarm: a 4xx, no destination, lost replies", async () => {
    const refused = life([R403]);
    await refused.run(60);
    assert.deepEqual([refused.item.status, refused.alarms.length, refused.alarms[0]?.reason], ["failed", 1, "push provider refused the request (HTTP 403)"]);

    // No address for the whole useful hour (it waits for one first: see the round-four cases below).
    const nowhere = life([], { fake: { currentAddresses: () => [] } });
    await nowhere.run(4_000);
    assert.deepEqual([nowhere.item.status, nowhere.alarms.length, nowhere.alarms[0]?.reason], ["failed", 1, "no current destination for this recipient"]);

    const lost = life([LOST, LOST], { marks: { outcomeUnknown: true, lostReplies: 1 } });
    await lost.run(600);
    assert.deepEqual([lost.item.status, lost.alarms.length, lost.alarms[0]?.outcome], ["failed", 1, "unknown"]);
  });

  it("no alarm for an ordinary push, for a deliberate end, or from a worker whose final write was not confirmed", async () => {
    const ordinary = life([R403], { data: { category: "trips", eventType: "trip.updated", priority: "urgent" } });
    await ordinary.run(60);
    assert.deepEqual([ordinary.item.status, ordinary.alarms.length], ["failed", 0]);

    const dismissed = life([], { fake: { notice: { id: NOTIF_ID, user_id: USER_ID, dismissed_at: QUEUED_AT, expires_at: null } }, noticeId: NOTIF_ID });
    await dismissed.run(60);
    assert.deepEqual([dismissed.item.status, dismissed.alarms.length], ["failed", 0]);

    // Another worker takes the row while this one is at the provider: its final write matches nothing.
    const superseded = life([(_tokens) => { superseded.item.claim_nonce = "another-worker"; return R403; }]);
    await superseded.run(5);
    assert.equal(superseded.alarms.length, 0, "the worker that holds the row raises the alarm, once");
  });

  it("a phone that registered a new address since the first attempt is reached by the retry", async () => {
    const FRESH = "ExponentPushToken[fresh-address-xxxxxxxxxxxx]";
    const l = life([], { fake: { currentAddresses: () => [FRESH] } });
    await l.run(60);
    assert.deepEqual([l.item.status, l.sends.map((x) => x.tokens)], ["sent", [[FRESH]]]);
  });

  it("an address the provider already accepted is left out of later attempts", async () => {
    const SECOND = "ExponentPushToken[second-device-xxxxxxxxxxxx]";
    const l = life([() => ({ sent: 1, errors: [], retryable: true, retryTokens: [SECOND] })], { fake: { currentAddresses: () => [PUSH_TOKEN, SECOND] } });
    await l.run(600);
    assert.deepEqual([l.item.status, l.sends.map((x) => x.tokens)], ["sent", [[PUSH_TOKEN, SECOND], [SECOND]]]);
  });

  it("the claim is renewed by a guarded write directly before the provider request", async () => {
    const l = life([]);
    await l.run(5);
    const writes = l.db.updateCalls.filter((c) => c.table === "push_retry_queue" && c.filters.id === QUEUE_ROW_ID);
    assert.deepEqual(Object.keys(writes[0]!.patch), ["updated_at", "attempt_count", "payload"]);
    assert.deepEqual([writes[0]!.filters.status, typeof writes[0]!.filters.claim_nonce], ["processing", "string"]);
    assert.equal(writes.at(-1)!.patch.status, "sent");
  });

  it("a help request is not retried to somebody who has left the conversation; a member still gets it", async () => {
    const { SAFETY_NOTIFICATION_SOURCE } = await import("../services/telegraph/safetyNotifications.js");
    assert.equal(THREAD_SAFETY_SOURCE, SAFETY_NOTIFICATION_SOURCE);
    const notice = { id: NOTIF_ID, user_id: USER_ID, source_type: THREAD_SAFETY_SOURCE, source_id: "thread-1", dismissed_at: null, expires_at: null };
    const left = life([], { fake: { notice, tables: { message_thread_members: () => [] } }, noticeId: NOTIF_ID });
    await left.run(60);
    assert.deepEqual([left.item.status, left.item.last_error, left.sends.length, left.alarms.length], ["failed", "recipient has left the conversation", 0, 0]);
    const member = life([], { fake: { notice, tables: { message_thread_members: () => [{ user_id: USER_ID }] } }, noticeId: NOTIF_ID });
    await member.run(60);
    assert.deepEqual([member.item.status, member.sends.length], ["sent", 1]);
  });

  it("a help request is not retried to a member who archived the conversation since; the ALL CLEAR still is, and an unreadable roster sends nothing", async () => {
    const { SAFETY_ALERT_EVENT } = await import("../services/telegraph/safetyNotifications.js");
    const { THREAD_HELP_REQUEST_EVENT } = await import("../lib/pushRetrySafety.js");
    assert.equal(THREAD_HELP_REQUEST_EVENT, SAFETY_ALERT_EVENT);
    const row = [{ user_id: USER_ID, archived_at: "2026-12-18T10:00:01.000Z" }];
    const notice = (event_type: string) => ({ id: NOTIF_ID, user_id: USER_ID, event_type, source_type: THREAD_SAFETY_SOURCE, source_id: "thread-1", dismissed_at: null, expires_at: null });

    const help = life([], { fake: { notice: notice("telegraph.sos"), tables: { message_thread_members: () => row } }, noticeId: NOTIF_ID });
    await help.run(60);
    assert.deepEqual([help.item.status, help.item.last_error, help.sends.length, help.alarms.length], ["failed", "recipient has archived the conversation", 0, 0]);

    const clear = life([], { fake: { notice: notice("telegraph.safety_all_clear"), tables: { message_thread_members: () => row } }, noticeId: NOTIF_ID });
    await clear.run(60);
    assert.deepEqual([clear.item.status, clear.sends.length], ["sent", 1], "someone who archived after the alert still learns it is over");

    // Not a row list: the roster could not be read. Nothing is sent and no attempt is used.
    const unread = life([], { fake: { notice: notice("telegraph.sos"), tables: { message_thread_members: () => null } }, noticeId: NOTIF_ID });
    await unread.run(30);
    assert.deepEqual([unread.item.status, unread.item.attempt_count, unread.sends.length], ["queued", 1, 0]);
  });

  it("an error after the provider was asked is a lost reply for a safety push: counted with them, held to their limit, never a refusal", async () => {
    const thrown = () => { throw new Error("socket hang up"); };
    const once = life([thrown as never]);
    await once.run(600);
    assert.deepEqual([once.item.status, once.sends.length, once.alarms.length], ["sent", 2, 0]);

    // With refusals between them: three lost replies end it as unknown. Counted as refusals it would go on for the hour.
    const l = life([thrown as never, R503, LOST, R503, thrown as never]);
    await l.run(1_800);
    assert.deepEqual([l.item.status, l.item.last_error, l.sends.length], ["failed", OUTCOME_UNKNOWN, 5]);
    assert.deepEqual([(l.item.payload as { lostReplies?: number }).lostReplies, l.alarms.length, l.alarms[0]?.outcome], [2, 1, "unknown"]);

    _setTestResendWhenUnknown({ safety: false, other: true });
    const stopped = life([thrown as never]);
    await stopped.run(600);
    assert.deepEqual([stopped.item.status, stopped.item.last_error, stopped.sends.length], ["failed", OUTCOME_UNKNOWN, 1]);
  });

  // ── Review of 77eb62e79 ────────────────────────────────────────────────────
  it("a safety push with no usable address waits for one without using an attempt, and is sent when a phone registers", async () => {
    let addresses: string[] = [];
    const l = life([], { fake: { currentAddresses: () => addresses }, beforeTick: (tick) => { if (tick === 30) addresses = [PUSH_TOKEN]; } });
    await l.run(600);
    assert.deepEqual([l.item.status, l.sends.length, l.item.attempt_count, l.alarms.length], ["sent", 1, 2, 0]);
    assert.ok(l.sends[0]!.at >= 150, `sent only once the address existed (at ${l.sends[0]!.at}s)`);

    // An ordinary push does not wait: it ends at once, as before.
    const ordinary = life([], { data: { category: "trips", eventType: "trip.updated", priority: "normal" } });
    ordinary.item.tokens = [];
    await ordinary.run(60);
    assert.deepEqual([ordinary.item.status, ordinary.item.last_error], ["failed", "no current destination for this recipient"]);
  });

  it("addresses the provider client would not send to are no destination: never recorded as sent", async () => {
    const ordinary = life([], { data: { category: "trips", eventType: "trip.updated", priority: "normal" } });
    ordinary.item.tokens = ["fcm:not-an-expo-address"];
    await ordinary.run(60);
    assert.deepEqual([ordinary.item.status, ordinary.item.last_error, ordinary.sends.length], ["failed", "no current destination for this recipient", 0]);

    const safety = life([], { fake: { currentAddresses: () => ["fcm:not-an-expo-address"] } });
    await safety.run(4_000);
    assert.deepEqual([safety.item.status, safety.item.last_error, safety.sends.length, safety.alarms.length], ["failed", "no current destination for this recipient", 0, 1]);
  });

  it("addresses accepted on the first dispatch are stored by enqueue and left out by the safety retry", async () => {
    const SECOND = "ExponentPushToken[second-device-xxxxxxxxxxxx]";
    const db = makeFakeClient([]);
    await new PushRetryQueue(db as never).enqueue({ notificationId: null, userId: USER_ID, tokens: [SECOND], payload: { ...BASE_PAYLOAD, data: SAFETY } as never, deliveryAttemptId: null, accepted: [PUSH_TOKEN] });
    assert.deepEqual((db.insertedRows["push_retry_queue"]![0]!.payload as { accepted?: string[] }).accepted, [PUSH_TOKEN]);

    const l = life([], { marks: { accepted: [PUSH_TOKEN] }, fake: { currentAddresses: () => [PUSH_TOKEN, SECOND] } });
    await l.run(60);
    assert.deepEqual([l.item.status, l.sends.map((x) => x.tokens)], ["sent", [[SECOND]]], "the phone that already has the alert is not sent it again");
  });

  it("a final write that was stored although its reply was lost still completes: attempt updated, alarm raised", async () => {
    const attempt = (l: ReturnType<typeof life>) => l.db.updateCalls.filter((c) => c.table === "notification_delivery_attempts").map((c) => c.patch.status);

    const refused = life([R403], { fake: { loseFinalReplies: 1 } });
    await refused.run(5);
    assert.deepEqual([refused.item.status, refused.alarms.length, attempt(refused)], ["failed", 1, ["failed"]], "the alert was lost; saying nothing was the defect");

    const sent = life([], { fake: { loseFinalReplies: 1 } });
    await sent.run(5);
    assert.deepEqual([sent.item.status, attempt(sent)], ["sent", ["sent"]], "the attempt does not stay pending");

    // The write itself was lost: the row is still this worker's, so it is written once more.
    const dropped = life([R403], { fake: { dropFinalWrites: 1 } });
    await dropped.run(5);
    assert.deepEqual([dropped.item.status, dropped.alarms.length, attempt(dropped)], ["failed", 1, ["failed"]]);

    // Another worker holds the row: this one confirms nothing and raises nothing.
    const superseded = life([() => { superseded.item.claim_nonce = "another-worker"; return R403; }], { fake: { loseFinalReplies: 1 } });
    await superseded.run(5);
    assert.deepEqual([superseded.alarms.length, attempt(superseded)], [0, []]);
  });

  // ── Review of e52e6e9b9 ────────────────────────────────────────────────────
  it("a final write that can be neither confirmed nor read back raises one alarm that says so", async () => {
    // Stored, reply lost, and both read-backs fail: the row is final and nothing reports it later.
    const blind = life([R403], { fake: { loseFinalReplies: 1, failQueueReads: 2 } });
    await blind.run(5);
    assert.deepEqual([blind.item.status, blind.alarms.length], ["failed", 1]);
    assert.match(blind.alarmTexts[0]!, /ALARM .* could not be confirmed in the queue/);

    // One failed read-back is read again: confirmed, the usual alarm, the attempt updated.
    const once = life([R403], { fake: { loseFinalReplies: 1, failQueueReads: 1 } });
    await once.run(5);
    assert.deepEqual([once.item.status, once.alarms.length], ["failed", 1]);
    assert.doesNotMatch(once.alarmTexts[0]!, /could not be confirmed/);
    assert.deepEqual(once.db.updateCalls.filter((c) => c.table === "notification_delivery_attempts").map((c) => c.patch.status), ["failed"]);

    // A delivered push whose "sent" write cannot be confirmed is not a lost alert: no alarm.
    const delivered = life([], { fake: { loseFinalReplies: 1, failQueueReads: 2 } });
    await delivered.run(5);
    assert.deepEqual([delivered.sends.length, delivered.alarms.length], [1, 0]);
  });

  it("push switch unreadable: queued rows are left untouched, and only a safety push past its useful time is ended, with an alarm", async () => {
    // Review of 7ef9e4962: every due row was claimed and put back for 15 s, so one failed read
    // of the switch delayed a retry and, for a call, could outlast it.
    const touched = (l: ReturnType<typeof life>) => l.db.updateCalls.filter((c) => c.table === "push_retry_queue" && c.filters.id === QUEUE_ROW_ID).length;
    const young = life([], { fake: { pushSwitchUnreadable: true } });
    await young.run(60);
    assert.deepEqual([young.item.status, young.sends.length, young.item.attempt_count, young.item.next_retry_at, young.item.last_error, touched(young), young.alarms.length],
      ["queued", 0, 1, QUEUED_AT, undefined, 0, 0]);

    const whole = life([], { fake: { pushSwitchUnreadable: true } });
    await whole.run(4_000);
    assert.deepEqual([whole.item.status, whole.sends.length, whole.item.last_error, whole.alarms.length],
      ["failed", 0, SWITCH_UNREADABLE_TOO_LONG, 1]);
    assert.equal(SWITCH_UNREADABLE_TOO_LONG, "too old; the push switch could not be read at the end");

    // One unreadable pass costs no time: the push goes out on the next pass, 5 s later, not 15 s later.
    const fake: FakeClientOpts = { pushSwitchUnreadable: true };
    const back = life([], { fake, beforeTick: (tick) => { fake.pushSwitchUnreadable = tick === 0; } });
    await back.run(600);
    assert.deepEqual([back.item.status, back.sends.map((x) => x.at), back.item.attempt_count, back.alarms.length], ["sent", [5], 2, 0]);

    // An ordinary push is left alone too, and is never ended by this.
    const ordinary = life([], { data: { category: "trips", eventType: "trip.updated", priority: "normal" }, fake: { pushSwitchUnreadable: true } });
    await ordinary.run(4_000);
    assert.deepEqual([ordinary.item.status, ordinary.sends.length, touched(ordinary), ordinary.alarms.length], ["queued", 0, 0, 0]);

    // Past its useful time with a dismissed notice: ended as that decision, no alarm.
    const dismissed = life([], { noticeId: NOTIF_ID, fake: { pushSwitchUnreadable: true, notice: { id: NOTIF_ID, user_id: USER_ID, dismissed_at: QUEUED_AT, expires_at: null } } });
    await dismissed.run(4_000);
    assert.deepEqual([dismissed.item.status, dismissed.item.last_error, dismissed.alarms.length], ["failed", "notice dismissed, expired or gone before the retry", 0]);

    // A switch that is really off touches nothing, as before.
    const off = life([], { fake: { pushEnabled: false } });
    await off.run(60);
    assert.deepEqual([off.item.status, off.db.updateCalls.length, off.alarms.length], ["queued", 0, 0]);
  });

  // ── Owner decision C (2026-12-18), with G ─────────────────────────────────
  const ORDINARY = { category: "trips", eventType: "trip.updated", priority: "normal" };
  const CALL = { category: "calls", eventType: "call.incoming", priority: "urgent" };

  it("C: the send is counted in the row before the provider is asked", async () => {
    const order: string[] = [];
    const counted = life([(tokens) => { order.push("provider asked"); return { sent: tokens.length, errors: [] }; }], { data: ORDINARY });
    const from = counted.db.from;
    (counted.db as { from: unknown }).from = (table: string) => {
      const b = from(table) as Record<string, (...a: unknown[]) => unknown>;
      const update = b.update!;
      b.update = (patch: unknown) => { if (table === "push_retry_queue" && (patch as { attempt_count?: number }).attempt_count === 2 && (patch as { payload?: { asked?: boolean } }).payload?.asked) order.push("attempt 2 counted"); return update(patch); };
      return b;
    };
    await counted.run(5);
    assert.deepEqual(order, ["attempt 2 counted", "provider asked"]);
    assert.deepEqual([counted.item.status, counted.item.attempt_count], ["sent", 2]);
  });

  it("C with G: a worker that died after counting used the attempt up; an ordinary push is not sent again, a safety push is", async () => {
    // What stale recovery hands back: queued again, the count and the mark as the dead worker wrote them.
    const ordinary = life([], { data: ORDINARY, marks: { asked: true } });
    ordinary.item.attempt_count = 2;
    await ordinary.run(600);
    assert.deepEqual([ordinary.item.status, ordinary.item.last_error, ordinary.sends.length, ordinary.item.attempt_count], ["failed", OUTCOME_UNKNOWN, 0, 2]);
    assert.deepEqual(ordinary.db.updateCalls.filter((c) => c.table === "notification_delivery_attempts").map((c) => (c.patch.metadata as { pushOutcome?: string }).pushOutcome), ["unknown"]);

    const safety = life([], { marks: { asked: true } });
    safety.item.attempt_count = 2;
    await safety.run(600);
    assert.deepEqual([safety.item.status, safety.sends.length], ["sent", 1]);
  });

  it("C: a row that was claimed but never counted is not lost: it is sent on the next claim", async () => {
    // The worker died between the claim and the count: no mark, the count unchanged.
    const uncounted = life([], { data: ORDINARY });
    Object.assign(uncounted.item, { claim_nonce: "dead-worker" });
    await uncounted.run(5);
    assert.deepEqual([uncounted.item.status, uncounted.sends.length, uncounted.item.attempt_count], ["sent", 1, 2]);
  });

  it("C: an ordinary push whose three attempts are counted is ended without another send", async () => {
    const used = life([], { data: ORDINARY });
    used.item.attempt_count = 3;
    await used.run(600);
    assert.deepEqual([used.item.status, used.item.last_error, used.sends.length], ["failed", ATTEMPTS_USED_UP, 0]);
  });

  it("C: an ordinary push the provider keeps refusing is asked twice more after its first dispatch, three sends in all, never more", async () => {
    const refused = life([R503, R503, R503, R503, R503], { data: ORDINARY });
    await refused.run(3_000);
    assert.deepEqual([refused.item.status, refused.sends.length, refused.item.attempt_count], ["failed", 2, 3]);
  });

  it("an incoming call is one attempt everywhere: a call row that comes back counted or marked is never sent", async () => {
    for (const marks of [{ asked: true }, {}]) {
      const call = life([], { data: CALL, marks });
      // Queued a minute ago: past the 45 seconds a call rings.
      call.item.created_at = new Date(Date.parse(QUEUED_AT) - 60_000).toISOString();
      await call.run(600);
      assert.deepEqual([call.item.status, call.sends.length], ["failed", 0], JSON.stringify(marks));
    }
    // Inside its 45 seconds, a call that was already asked about once is not asked about again.
    const again = life([], { data: CALL, marks: { asked: true } });
    await again.run(40);
    assert.deepEqual([again.item.status, again.item.last_error, again.sends.length], ["failed", OUTCOME_UNKNOWN, 0]);
  });

  // ── Owner decision F (2026-12-18) ─────────────────────────────────────────
  const NO_TICKET = { sent: 1, errors: [], unconfirmed: true, ticketsMissing: 1 };
  const attemptWrites = (db: ReturnType<typeof makeFakeClient>) => db.updateCalls.filter((c) => c.table === "notification_delivery_attempts").map((c) => c.patch);

  it("F: success without a ticket ends the row and its attempt as accepted_unconfirmed: not sent, not sent again, for both classes", async () => {
    for (const data of [ORDINARY, SAFETY]) {
      const quiet = life([NO_TICKET], { data });
      await quiet.run(3_000);
      assert.deepEqual([quiet.item.status, quiet.item.last_error, quiet.sends.length, quiet.alarms.length], [ACCEPTED_UNCONFIRMED, null, 1, 0], JSON.stringify(data));
      assert.deepEqual(attemptWrites(quiet.db), [{ status: ACCEPTED_UNCONFIRMED, error_message: null, metadata: { retryAttempts: 2, ticketsMissing: 1 } }]);
    }
  });

  it("F: a reply that carried its ticket still ends as sent, with the ticket as evidence", async () => {
    const ok = life([{ sent: 1, errors: [], ticketIds: ["t-1"] }], { data: ORDINARY });
    await ok.run(5);
    assert.equal(ok.item.status, "sent");
    assert.deepEqual(attemptWrites(ok.db).map((p) => [p.status, (p.metadata as { pushTicketAccepted?: boolean }).pushTicketAccepted]), [["sent", true]]);
  });

  it("F: a database without migration 4400 refuses the status; the row ends as failed with the reason, never as sent, and the attempt still says accepted_unconfirmed", async () => {
    const before = life([NO_TICKET], { data: ORDINARY });
    const from = before.db.from;
    const refused: unknown[] = [];
    (before.db as { from: unknown }).from = (table: string) => {
      const b = from(table) as Record<string, (...a: unknown[]) => unknown>;
      const update = b.update!;
      b.update = (patch: unknown) => {
        if (table !== "push_retry_queue" || (patch as { status?: string }).status !== ACCEPTED_UNCONFIRMED) return update(patch);
        refused.push(patch);
        const chain: Record<string, unknown> = { eq: () => chain, select: async () => ({ data: null, error: { code: "23514", message: "violates check constraint" } }) };
        return chain;
      };
      return b;
    };
    await before.run(3_000);
    assert.deepEqual([refused.length, before.item.status, before.item.last_error, before.sends.length], [1, "failed", NO_STATUS_YET, 1]);
    assert.deepEqual(attemptWrites(before.db).map((p) => [p.status, p.error_message]), [[ACCEPTED_UNCONFIRMED, NO_STATUS_YET]]);
  });

  // ── Owner decision E (2026-12-18), the part that needs no table ───────────
  // Preferences and quiet hours are read again before every retry, through the first dispatch's own filter.
  const ROUTED = { ...ORDINARY, notificationId: "n-1" };
  const ALL_DAY = { quiet_hours_enabled: true, quiet_start: "00:00", quiet_end: "00:00", timezone: "UTC" };
  function withPreferences(run: ReturnType<typeof life>, o: { prefs?: Record<string, unknown> | null; categories?: Array<Record<string, unknown>>; unreadable?: boolean }) {
    const from = run.db.from;
    const reads: string[] = [];
    (run.db as { from: unknown }).from = (table: string) => {
      if (table !== "notification_preferences" && table !== "notification_category_preferences") return from(table);
      reads.push(table);
      const error = o.unreadable ? { message: "preferences unreadable" } : null;
      const list = { data: error ? null : o.categories ?? [], error };
      const chain: Record<string, unknown> = {
        select: () => chain, eq: () => chain,
        maybeSingle: async () => ({ data: error ? null : o.prefs ?? null, error }),
        then: (ok: (v: unknown) => unknown) => Promise.resolve(list).then(ok),
      };
      return chain;
    };
    return reads;
  }

  it("E: a retry is not sent when the recipient has since turned push off, muted the category, or it is their quiet time; no alarm", async () => {
    for (const [name, o] of [
      ["push off", { prefs: { push_enabled: false } }],
      ["category muted", { prefs: {}, categories: [{ category: "trips", push_enabled: false, in_app_enabled: true }] }],
      ["quiet hours", { prefs: ALL_DAY }],
    ] as const) {
      const run = life([], { data: ROUTED });
      withPreferences(run, o as never);
      await run.run(600);
      assert.deepEqual([run.item.status, run.item.last_error, run.sends.length, run.item.attempt_count, run.alarms.length], ["failed", PUSH_NOT_WANTED_NOW, 0, 1, 0], name);
    }
  });

  it("E: with nothing against it the retry is sent; a mute of another category does not stop it", async () => {
    const run = life([], { data: ROUTED });
    const reads = withPreferences(run, { prefs: { push_enabled: true }, categories: [{ category: "social", push_enabled: false, in_app_enabled: true }] });
    await run.run(5);
    assert.deepEqual([run.item.status, run.sends.length, reads], ["sent", 1, ["notification_preferences", "notification_category_preferences"]]);
  });

  it("E: the safety exemption is the first dispatch's: an urgent notice is sent with push off and in quiet hours, unless the recipient switched the exemption off", async () => {
    const urgent = life([], { data: { ...ROUTED, category: "safe_return", eventType: "safe_return.missed", priority: "urgent" } });
    withPreferences(urgent, { prefs: { push_enabled: false, ...ALL_DAY } });
    await urgent.run(5);
    assert.deepEqual([urgent.item.status, urgent.sends.length], ["sent", 1]);

    const optedOut = life([], { data: { ...ROUTED, priority: "urgent" } });
    withPreferences(optedOut, { prefs: { push_enabled: false, safety_override: false } });
    await optedOut.run(5);
    assert.deepEqual([optedOut.item.status, optedOut.item.last_error, optedOut.sends.length], ["failed", PUSH_NOT_WANTED_NOW, 0]);
  });

  it("E: preferences that cannot be read are not consent: an ordinary retry waits without using an attempt; an exempt one is sent", async () => {
    const waits = life([], { data: ROUTED });
    withPreferences(waits, { unreadable: true });
    await waits.run(60);
    assert.deepEqual([waits.item.status, waits.sends.length, waits.item.attempt_count], ["queued", 0, 1]);

    const urgent = life([], { data: { ...ROUTED, priority: "urgent" } });
    withPreferences(urgent, { unreadable: true });
    await urgent.run(5);
    assert.deepEqual([urgent.item.status, urgent.sends.length], ["sent", 1]);
  });

  it("E: a push the first dispatch never put through the preference filter (no priority in its payload) is not checked here either", async () => {
    const call = life([], { data: { ...ORDINARY, priority: undefined } }); // was a call; a queued call is no longer sent at all
    const reads = withPreferences(call, { prefs: { push_enabled: false } });
    await call.run(5);
    assert.deepEqual([call.item.status, call.sends.length, reads], ["sent", 1, []]);
  });

  it("E: a safety alert that expires with no address having accepted it leaves an operational failure record and the alarm; a deliberate end and an ordinary push leave none", async () => {
    const lost = life(Array.from({ length: 40 }, () => R503));
    await lost.run(2_200);
    assert.deepEqual([lost.item.status, lost.item.last_error, lost.alarms.length], ["failed", "queued too long ago to be worth sending", 1]);
    const record = attemptWrites(lost.db).at(-1)!.metadata as { operationalFailure?: boolean; fallbackChannel?: string };
    assert.deepEqual([record.operationalFailure, record.fallbackChannel], [true, "none: no fallback channel is configured"], "decision J: no fallback exists, and the record says so");

    const ordinary = life([R503, R503, R503], { data: ORDINARY });
    await ordinary.run(1_000);
    assert.deepEqual([ordinary.item.status, (attemptWrites(ordinary.db).at(-1)!.metadata as { operationalFailure?: boolean }).operationalFailure, ordinary.alarms.length], ["failed", undefined, 0]);
  });

  // ── Review of 352c344f1: protections that no test held ─────────────────────
  const STANDS = { id: NOTIF_ID, user_id: USER_ID, dismissed_at: null, expires_at: null };
  const before = (minutes: number) => new Date(Date.parse(QUEUED_AT) - minutes * 60_000).toISOString();

  it("E: a row with no stored event time is timed from its notice's created_at, not from its own", async () => {
    const old = life([], { data: ORDINARY, noticeId: NOTIF_ID, fake: { notice: { ...STANDS, event_type: "trip.updated", created_at: before(14) } } });
    old.item.next_retry_at = new Date(Date.parse(QUEUED_AT) + 90_000).toISOString();
    await old.run(120);
    assert.deepEqual([old.item.status, old.item.last_error, old.sends.length], ["failed", "queued too long ago to be worth sending", 0]);
    // Control: the same row with a notice made when the row was queued is sent.
    const fresh = life([], { data: ORDINARY, noticeId: NOTIF_ID, fake: { notice: { ...STANDS, event_type: "trip.updated", created_at: QUEUED_AT } } });
    fresh.item.next_retry_at = new Date(Date.parse(QUEUED_AT) + 90_000).toISOString();
    await fresh.run(120);
    assert.deepEqual([fresh.item.status, fresh.sends.length], ["sent", 1]);
  });

  it("E: an older row's lifetime is read from the notice's event type when the data names another", async () => {
    const warning = life([], { data: { category: "airport", eventType: "flight_delay", priority: "urgent" }, noticeId: NOTIF_ID, fake: { notice: { ...STANDS, event_type: "layover.return.leave_now", created_at: QUEUED_AT } } });
    warning.item.next_retry_at = new Date(Date.parse(QUEUED_AT) + 11 * 60_000).toISOString();
    await warning.run(12 * 60);
    assert.deepEqual([warning.item.status, warning.item.last_error, warning.sends.length], ["failed", "queued too long ago to be worth sending", 0], "eleven minutes after a ten-minute warning");
  });

  it("E: a safety alert with no address waits only until the EVENT's lifetime is over, not the queue row's", async () => {
    const waiting = life([], { marks: { eventAt: before(29) }, noticeId: NOTIF_ID, fake: { currentAddresses: () => [], notice: STANDS } });
    await waiting.run(300);
    assert.deepEqual([waiting.item.status, waiting.item.last_error, waiting.alarms.length], ["failed", "no current destination for this recipient", 1], "29 minutes old when queued: over inside five more");
  });

  it("E: the pass that ends overdue safety rows while the switch is unreadable counts from the event too", async () => {
    const overdue = life([], { marks: { eventAt: before(120) }, fake: { pushSwitchUnreadable: true } });
    await new PushRetryQueue(overdue.db as never).processQueue();
    for (const call of overdue.db.updateCalls) if (call.table === "push_retry_queue" && call.filters.id === QUEUE_ROW_ID) Object.assign(overdue.item, call.patch);
    assert.deepEqual([overdue.item.status, overdue.item.last_error, overdue.alarms.length, overdue.sends.length], ["failed", SWITCH_UNREADABLE_TOO_LONG, 1, 0]);
  });

  it("E: no operational failure record when an address had accepted the alert, nor on a deliberate end", async () => {
    const reached = life(Array.from({ length: 40 }, () => R503), { marks: { accepted: ["ExponentPushToken[otherPhone]"] } });
    await reached.run(2_200);
    const last = (l: ReturnType<typeof life>) => attemptWrites(l.db).at(-1)!.metadata as { operationalFailure?: boolean; fallbackChannel?: string };
    assert.deepEqual([reached.item.status, last(reached).operationalFailure, last(reached).fallbackChannel], ["failed", undefined, undefined]);

    const dismissed = life([], { noticeId: NOTIF_ID, fake: { notice: { ...STANDS, dismissed_at: QUEUED_AT } } });
    await dismissed.run(60);
    assert.deepEqual([dismissed.item.status, dismissed.item.last_error, last(dismissed).operationalFailure, dismissed.alarms.length],
      ["failed", "notice dismissed, expired or gone before the retry", undefined, 0]);
  });

  it("J: InvalidCredentials keeps the address (the setting as shipped); DeviceNotRegistered still clears it", async () => {
    _setTestKeepAddressOnInvalidCredentials(null);
    try {
      const cleared: string[][] = [];
      _setTestClearDeadTokens(async (_db, tokens) => { cleared.push([...tokens]); });
      const wrong = life([{ sent: 0, errors: [{ token: PUSH_TOKEN, error: "InvalidCredentials" }] }], { data: ORDINARY });
      await wrong.run(10);
      assert.deepEqual(cleared, [], "wrong project credentials are not the address's fault");
      const gone = life([{ sent: 0, errors: [{ token: PUSH_TOKEN, error: "DeviceNotRegistered" }] }], { data: ORDINARY });
      await gone.run(10);
      assert.deepEqual(cleared, [[PUSH_TOKEN]]);
    } finally { _setTestKeepAddressOnInvalidCredentials(false); _setTestClearDeadTokens(null); }
  });

  // ── Review of 42928f715 ────────────────────────────────────────────────────
  it("switch unreadable: a safety row stranded in processing is recovered and, when overdue, ended with its alarm on that pass", async () => {
    const stranded = life([], { fake: { pushSwitchUnreadable: true } });
    // A worker died holding it two hours ago; the useful time (one hour) is over.
    Object.assign(stranded.item, { status: "processing", claim_nonce: "dead-worker", updated_at: new Date(Date.parse(QUEUED_AT) - 2 * 3_600_000).toISOString(), created_at: new Date(Date.parse(QUEUED_AT) - 2 * 3_600_000).toISOString() });
    await new PushRetryQueue(stranded.db as never).processQueue();
    assert.deepEqual([stranded.item.status, stranded.item.last_error, stranded.alarms.length, stranded.sends.length], ["failed", SWITCH_UNREADABLE_TOO_LONG, 1, 0]);
  });

  it("switch unreadable: the due rows are asked for by safety category, oldest first", async () => {
    const asked = life([], { fake: { pushSwitchUnreadable: true } });
    const seen: Array<{ inFilters: Record<string, unknown[]>; ordered: unknown[] }> = [];
    const from = asked.db.from;
    (asked.db as { from: unknown }).from = (table: string) => {
      const b = from(table) as Record<string, (...a: unknown[]) => unknown>;
      if (table !== "push_retry_queue") return b;
      const rec = { inFilters: {} as Record<string, unknown[]>, ordered: [] as unknown[] };
      const inner = { in: b.in!, order: b.order!, update: b.update! };
      b.in = (col: unknown, vals: unknown) => { rec.inFilters[String(col)] = vals as unknown[]; return inner.in(col, vals); };
      b.order = (...a: unknown[]) => { rec.ordered = a; seen.push(rec); return inner.order(...a); };
      return b;
    };
    await new PushRetryQueue(asked.db as never).processQueue();
    assert.deepEqual(seen.map((x) => [x.inFilters["payload->data->>category"], x.ordered]), [[["safety", "safe_return"], ["created_at", { ascending: true }]]]);
  });

  it("switch unreadable: two workers on one overdue safety row end it once, with one alarm", async () => {
    const shared = life([], { fake: { pushSwitchUnreadable: true } });
    shared.item.created_at = new Date(Date.parse(QUEUED_AT) - 2 * 3_600_000).toISOString();
    await Promise.all([new PushRetryQueue(shared.db as never).processQueue(), new PushRetryQueue(shared.db as never).processQueue()]);
    const claims = shared.db.updateCalls.filter((c) => c.table === "push_retry_queue" && c.patch.status === "processing" && c.filters.id === QUEUE_ROW_ID);
    assert.deepEqual(claims.map((c) => c.filters.status), ["queued", "queued"], "each claim is conditional on the row still being queued");
    assert.deepEqual([shared.item.status, shared.alarms.length], ["failed", 1]);
    assert.equal(shared.db.updateCalls.filter((c) => c.table === "notification_delivery_attempts").length, 1, "one worker wrote the attempt");
  });

  it("a final write that fails while the row is read back still in processing raises no alarm; recovery finishes it", async () => {
    // Review of 7ef9e4962: this raised "undelivered", and two minutes later the row was taken
    // again and delivered: one alarm and one delivery for the same push.
    const stuck = life([R403], { fake: { dropFinalWrites: 2 } });
    await stuck.run(5);
    assert.deepEqual([stuck.item.status, stuck.alarms.length, stuck.sends.length], ["processing", 0, 1]);
    // What stale recovery does two minutes later.
    Object.assign(stuck.item, { status: "queued", next_retry_at: QUEUED_AT });
    await stuck.run(5);
    assert.deepEqual([stuck.item.status, stuck.alarms.length, stuck.sends.length], ["sent", 0, 2]);

    // Positive control: one dropped write is written again and confirmed, with its alarm.
    const once = life([R403], { fake: { dropFinalWrites: 1 } });
    await once.run(5);
    assert.deepEqual([once.item.status, once.alarms.length], ["failed", 1]);
  });

  it("any failed end of a row that still carries the asked mark is recorded as outcome unknown", async () => {
    // Review of 7ef9e4962: only the too-old end looked at the mark.
    const refused = life([R403], { marks: { asked: true } });
    await refused.run(5);
    assert.deepEqual([refused.item.status, refused.alarms.length, refused.alarms[0]!.outcome], ["failed", 1, "unknown"]);
    assert.deepEqual(refused.db.updateCalls.filter((c) => c.table === "notification_delivery_attempts").map((c) => (c.patch.metadata as { pushOutcome?: string }).pushOutcome), ["unknown"]);
    const plain = life([R403]);
    await plain.run(5);
    assert.equal(plain.alarms[0]!.outcome, "undelivered");
  });

  it("no address and a notice that is dismissed, or a recipient who may no longer get it: ended as that decision, at once, with no alarm", async () => {
    const dismissed = life([], { noticeId: NOTIF_ID, fake: { currentAddresses: () => [], notice: { id: NOTIF_ID, user_id: USER_ID, dismissed_at: QUEUED_AT, expires_at: null } } });
    await dismissed.run(4_000);
    const waited = (l: ReturnType<typeof life>) => l.db.updateCalls.filter((c) => c.table === "push_retry_queue" && c.patch.status === "queued" && "last_error" in c.patch).length;
    assert.deepEqual([dismissed.item.status, dismissed.item.last_error, dismissed.alarms.length, waited(dismissed)],
      ["failed", "notice dismissed, expired or gone before the retry", 0, 0]);

    _allowRetryAudience(async () => false);
    const blocked = life([], { noticeId: NOTIF_ID, fake: { currentAddresses: () => [], notice: { id: NOTIF_ID, user_id: USER_ID, dismissed_at: null, expires_at: null } } });
    await blocked.run(4_000);
    assert.deepEqual([blocked.item.status, blocked.item.last_error, blocked.alarms.length], ["failed", "recipient may no longer receive this notice", 0]);

    // Positive control: a notice that still stands waits for an address and alarms at the end.
    _allowRetryAudience(async () => true);
    const stands = life([], { noticeId: NOTIF_ID, fake: { currentAddresses: () => [], notice: { id: NOTIF_ID, user_id: USER_ID, dismissed_at: null, expires_at: null } } });
    await stands.run(4_000);
    assert.deepEqual([stands.item.status, stands.item.last_error, stands.alarms.length], ["failed", "no current destination for this recipient", 1]);
  });

  it("a push whose provider request was never written off is not called undelivered when its useful time ends", async () => {
    // The mark is written with the claim renewal, directly before the provider is asked…
    const marked = life([R503]);
    await marked.run(5);
    const renewal = marked.db.updateCalls.find((c) => c.table === "push_retry_queue" && Object.keys(c.patch).join() === "updated_at,attempt_count,payload")!;
    assert.equal((renewal.patch.payload as { asked?: boolean }).asked, true);
    // …and is gone once that attempt's answer is written.
    assert.equal((marked.item.payload as { asked?: boolean }).asked, undefined);

    // A row that still carries it at the end of its useful time: an earlier attempt asked the
    // provider and no result was ever recorded (the "sent" write kept failing, or the worker died).
    const unknown = life([], { marks: { asked: true }, fake: { pushSwitchUnreadable: true }, beforeTick: () => {} });
    unknown.fake.pushSwitchUnreadable = false;
    unknown.item.created_at = new Date(Date.parse(QUEUED_AT) - 2 * 3_600_000).toISOString();
    await unknown.run(5);
    assert.deepEqual([unknown.item.status, unknown.item.last_error, unknown.sends.length], ["failed", TOO_OLD_UNCONFIRMED, 0]);
    assert.deepEqual([unknown.alarms.length, unknown.alarms[0]!.outcome], [1, "unknown"]);
    assert.match(TOO_OLD_UNCONFIRMED, /an earlier attempt may have asked the provider/);
    assert.deepEqual(unknown.db.updateCalls.filter((c) => c.table === "notification_delivery_attempts").map((c) => (c.patch.metadata as { pushOutcome?: string }).pushOutcome), ["unknown"]);

    // Without the mark the same row ends as before: undelivered.
    const never = life([]);
    never.item.created_at = new Date(Date.parse(QUEUED_AT) - 2 * 3_600_000).toISOString();
    await never.run(5);
    assert.deepEqual([never.item.last_error, never.alarms[0]!.outcome], ["queued too long ago to be worth sending", "undelivered"]);
  });

  it("500, 502 and 504 are their own class: resent like a refusal today, and stopped at once when the setting says do not resend", async () => {
    const today = life([R502, R502, R502, R502]);
    await today.run(1_800);
    assert.deepEqual([today.item.status, today.sends.length], ["sent", 5], "as shipped: an outage of 502s does not lose the alert");

    _setTestResendWhenUnknown({ safety: false, other: true });
    const stopped = life([R502]);
    await stopped.run(600);
    assert.deepEqual([stopped.item.status, stopped.item.last_error, stopped.sends.length], ["failed", OUTCOME_UNKNOWN, 1], "one request, then no more");
    assert.equal(stopped.alarms.length, 1);

    const first = life([], { marks: { outcomeUnknown: true } });
    await first.run(600);
    assert.deepEqual([first.item.status, first.sends.length], ["failed", 0], "a 502 on the first dispatch is not sent again either");

    const refusal = life([R503, R503, R503, R503]);
    await refusal.run(1_800);
    assert.deepEqual([refusal.item.status, refusal.sends.length], ["sent", 5], "429, 503 and a missing connection are not covered by the setting");
  });

  it("urgent priority alone no longer makes a push safety: a booking dispute keeps the three-attempt limit", async () => {
    const l = life([R503, R503, R503], { data: { category: "rent_buddy", eventType: "rent_buddy.dispute_opened", priority: "urgent" } });
    await l.run(1_800);
    assert.deepEqual([l.item.status, l.item.last_error, l.sends.length, l.alarms.length], ["failed", "failed after 3 attempts", 2, 0]);
  });

  it("layover leave-now and get-help end after ten minutes (provisional), not an hour", async () => {
    for (const eventType of ["layover.return.leave_now", "layover.return.get_help"]) {
      assert.equal(pushLifetimeMs({ title: "", body: "", data: { eventType } }), 600_000);
      const l = life([], { data: { category: "airport", eventType, priority: "urgent" } });
      l.item.next_retry_at = new Date(Date.parse(QUEUED_AT) + 660_000).toISOString();
      await l.run(700);
      assert.deepEqual([l.item.status, l.item.last_error, l.sends.length], ["failed", "queued too long ago to be worth sending", 0], eventType);
    }
  });

  it("an alert that is no longer true is not sent (owner decision I); with the setting off it was, and an unreadable state still sends", async () => {
    const notice = { id: NOTIF_ID, user_id: USER_ID, source_type: SAFE_RETURN_SOURCE, source_id: "session-1", event_type: "safe_return.missed", dismissed_at: null, expires_at: null };
    const session = { status: "safe" as string | undefined };
    const fake = (): FakeClientOpts => ({ notice, tables: { safe_return_sessions: () => (session.status ? { status: session.status } : null) } });
    const data = { category: "safe_return", eventType: "safe_return.missed", priority: "urgent" };

    _setTestEndWhenNoLongerTrue(false);
    const before = life([], { fake: fake(), noticeId: NOTIF_ID, data });
    await before.run(60);
    assert.deepEqual([before.item.status, before.sends.length], ["sent", 1], "before the decision: sent although the traveller has checked in");

    _setTestEndWhenNoLongerTrue(null); // as shipped since owner decision I, 2026-12-18
    const ended = life([], { fake: fake(), noticeId: NOTIF_ID, data });
    await ended.run(60);
    assert.deepEqual([ended.item.status, ended.item.last_error, ended.sends.length, ended.alarms.length], ["failed", "the traveller has checked in since", 0, 0]);

    session.status = undefined;
    const unreadable = life([], { fake: fake(), noticeId: NOTIF_ID, data });
    await unreadable.run(60);
    assert.deepEqual([unreadable.item.status, unreadable.sends.length], ["sent", 1]);
  });
});

// ── Review of 77eb62e79: the place on a Safe Return retry follows the first dispatch's rule ──
describe("safeReturnAlertWithoutPlace — who may still be sent the place", () => {
  const T = "aaaaaaaa-1111-4111-8111-111111111111", R = "bbbbbbbb-2222-4222-8222-222222222222", TRIP = "cccccccc-3333-4333-8333-333333333333", OWNER = "dddddddd-4444-4444-8444-444444444444";
  interface World { contact?: boolean; contactMethod?: string; circleOff?: boolean; trip?: boolean; travellerOnTrip?: boolean; recipientOnTrip?: boolean; blocked?: boolean; fail?: string; subgroup?: boolean; inSubgroup?: boolean; host?: boolean }
  /** Answers the reads the function makes, table by table. `fail` makes one table answer an error. */
  function world(w: World) {
    const from = (table: string) => {
      const eq: Record<string, unknown> = {};
      const answer = (): { data: unknown; error: unknown; count?: number } => {
        if (w.fail === table) return { data: null, error: { message: "db down" } };
        if (table === "safe_return_sessions") return { data: { user_id: T, trip_id: w.trip ? TRIP : null, subgroup_id: w.subgroup ? "ffffffff-6666-4666-8666-666666666666" : null, trusted_circle_enabled: !w.circleOff, timer_end_at: "2026-12-18T10:00:00.000Z" }, error: null };
        if (table === "blocks") { const data = w.blocked ? [{ id: "b1", blocker_id: T, blocked_id: R }] : []; return { data, count: data.length, error: null }; }
        if (table === "safe_return_contacts") return { data: w.contact && (w.contactMethod ?? "in_app") === eq.contact_method ? [{ id: "c1" }] : [], error: null };
        if (table === "trip_subgroup_members") return { data: w.inSubgroup ? [{ user_id: R }] : [], error: null };
        if (table === "trips") return { data: { owner_id: w.host ? R : OWNER }, error: null };
        if (table === "trip_members") {
          const on = eq.user_id === T ? w.travellerOnTrip : w.recipientOnTrip;
          return { data: { role: "member", status: on ? "accepted" : "left" }, error: null };
        }
        if (table === "profiles") return { data: { name: "Tess", display_name: "Tess", handle: "tess" }, error: null };
        return { data: null, error: null };
      };
      const b: Record<string, unknown> = new Proxy({}, { get(_t, prop) {
        if (prop === "then") return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(answer()).then(res, rej);
        if (prop === "maybeSingle" || prop === "single") return () => Promise.resolve(answer());
        if (prop === "eq") return (col: string, val: unknown) => { eq[col] = val; return b; };
        return () => b;
      } });
      return b;
    };
    return { from } as never;
  }
  const place = async (w: World): Promise<"kept" | "hidden"> => {
    const { safeReturnAlertWithoutPlace } = await import("../services/safeReturn/SafeReturnNotificationService.js");
    const text = await safeReturnAlertWithoutPlace(world(w), "eeeeeeee-5555-4555-8555-555555555555", R);
    if (text) assert.match(text.body, /an unknown area/);
    return text ? "hidden" : "kept";
  };

  it("a trusted-circle contact keeps the place unless there is a block; the trip is not asked", async () => {
    assert.equal(await place({ contact: true }), "kept");
    assert.equal(await place({ contact: true, blocked: true }), "hidden");
    assert.equal(await place({ contact: true, trip: true, travellerOnTrip: false, recipientOnTrip: false }), "kept");
  });

  it("a host or crew member keeps the place only while the traveller and they are both still on the trip", async () => {
    const onTrip = { trip: true, travellerOnTrip: true, recipientOnTrip: true };
    assert.equal(await place(onTrip), "kept");
    assert.equal(await place({ ...onTrip, travellerOnTrip: false }), "hidden", "the traveller left after the first dispatch");
    assert.equal(await place({ ...onTrip, recipientOnTrip: false }), "hidden", "the crew member left after the first dispatch");
    assert.equal(await place({ ...onTrip, blocked: true }), "hidden");
    assert.equal(await place({ trip: false }), "hidden", "neither a contact nor a trip: no rule lets the place through");
  });

  it("any read that fails hides the place; the alert text is still produced", async () => {
    const onTrip = { trip: true, travellerOnTrip: true, recipientOnTrip: true };
    for (const fail of ["safe_return_sessions", "blocks", "safe_return_contacts", "trips", "trip_members"]) {
      assert.equal(await place({ ...onTrip, fail }), "hidden", fail);
    }
    assert.equal(await place({ ...onTrip, subgroup: true, inSubgroup: true, fail: "trip_subgroup_members" }), "hidden");
  });

  // Review of e52e6e9b9: the contact rule and the subgroup rule of the first dispatch.
  it("a listed contact is held to the contact rule only when the circle is on for the session and the contact is in-app", async () => {
    assert.equal(await place({ contact: true }), "kept");
    assert.equal(await place({ contact: true, circleOff: true }), "hidden", "notifyTrustedCircle alerts nobody with the circle off");
    assert.equal(await place({ contact: true, contactMethod: "sms" }), "hidden", "only in-app contacts are alerted");
    // Such a person can still have been told as crew: then the trip rule decides.
    assert.equal(await place({ contact: true, circleOff: true, trip: true, travellerOnTrip: true, recipientOnTrip: true }), "kept");
  });

  it("a session attached to a subgroup: only its current members, and the trip's host, keep the place", async () => {
    const onTrip = { trip: true, travellerOnTrip: true, recipientOnTrip: true, subgroup: true };
    assert.equal(await place({ ...onTrip, inSubgroup: true }), "kept");
    assert.equal(await place({ ...onTrip, inSubgroup: false }), "hidden", "left the subgroup since, or was never in it");
    assert.equal(await place({ ...onTrip, inSubgroup: false, host: true }), "kept", "the host is alerted whatever the subgroup");
    assert.equal(await place({ ...onTrip, inSubgroup: true, recipientOnTrip: false }), "hidden");
  });
});
