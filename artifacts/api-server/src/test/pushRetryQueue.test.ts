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
import { providerWaitTooLong, _setTestRetryGate, _setTestPushStillWanted, SINGLE_ATTEMPT } from "../lib/pushRetryQueue.js";
import { _setTestRetryAudience as _allowRetryAudience } from "../lib/pushRetryQueue.js";
import { _resetPushSessionGate } from "../lib/pushSessionGate.js";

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
  /** D38-1: addresses of the recipient whose registering sign-in has ended (lib/pushSessionGate.ts). Omitted: none. */
  endedSessionAddresses?: () => string[];
  /** Answers for other tables a retry reads (message_thread_members, safe_return_sessions): the `data` of the reply. */
  tables?: Record<string, (query: { eq: Record<string, unknown>; gt: Record<string, unknown> }) => unknown>;
  /** How many of the next final writes (status sent or failed) are stored while their reply is lost. */
  loseFinalReplies?: number;
  alarmClearFault?: "reply" | "throw" | "drop";
  /** The same faults on the write that takes an owed alarm for a pass (the one before the alarm). */
  alarmTakeFault?: "reply" | "throw" | "drop";
  /** How many of the next final writes are lost before they are stored. */
  dropFinalWrites?: number;
  /** How many of the next plain reads of push_retry_queue (the read-back after a final write) fail. */
  failQueueReads?: number;
  /** The push switch cannot be read. */
  pushSwitchUnreadable?: boolean;
  /** Tables whose reads fail with this error. */
  tableErrors?: Record<string, { message: string }>;
  /** How many of the next put-back writes (status queued, under a claim) fail. */
  dropPutBacks?: number;
  /** How many of the next updates of notification_delivery_attempts fail (they stay recorded as calls). */
  dropAttemptWrites?: number;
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
    const notFilters = new Set<string>();
    const lteFilters: Record<string, unknown>   = {};
    const ltFilters:  Record<string, unknown>   = {};
    const gtFilters:  Record<string, unknown>   = {};
    let orFilter: string | null = null; void orFilter;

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
      not(col: string)                { notFilters.add(col); return b; },
      order()                         { return b; },
      is()                            { return b; },
      gt(col: string, val: unknown)   { gtFilters[col] = val; return b; },
      gte()                           { return b; },
      or(expr: string)                { orFilter = expr; return b; },
      limit()                         { return b; },
      lt(col: string, val: unknown)   { ltFilters[col]  = val; return b; },
      lte(col: string, val: unknown)  { lteFilters[col] = val; return b; },
      // maybeSingle() is used by isFlagEnabled for the feature_flags SELECT.
      maybeSingle() { return resolve(); },
      single() { return resolve(); },
      then(onF: (v: unknown) => unknown, onR: (e: unknown) => unknown) {
        return resolve().then(onF, onR);
      },
    };

    /** Apply all recorded filters (eq, lte, lt) to a row — used for SELECT and UPDATE+select. */
    function matchesFilters(r: Record<string, unknown>): boolean {
      for (const [k, v] of Object.entries(eqFilters)) {
        // A JSON text path, as the owed-alarm pass asks it: payload->>alarmOwed = 'true'.
        if (k.startsWith("payload->>")) { if (String((r.payload as Record<string, unknown> | undefined)?.[k.slice(10)]) !== v) return false; continue; }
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
        if (tableName === "notification_delivery_attempts" && (opts.dropAttemptWrites ?? 0) > 0) { opts.dropAttemptWrites!--; return { data: null, error: { message: "connection reset" } as never }; }

        // The claim step: UPDATE push_retry_queue … .eq("status","queued") .lte("next_retry_at",now) … .select()
        // Returns only queueRows that pass all filters (eq + lte + lt) so processItem() works on
        // the correct set — rows with a future next_retry_at are excluded.
        if (tableName === "push_retry_queue" && pendingUpdate.status === "queued" && "claim_nonce" in eqFilters && (opts.dropPutBacks ?? 0) > 0) {
          opts.dropPutBacks!--; updateCalls.pop(); return { data: null, error: { message: "connection reset" } as never };
        }
        if (tableName === "push_retry_queue" && hasSelect) {
          const final = pendingUpdate.status === "sent" || pendingUpdate.status === "failed";
          const taking = typeof (pendingUpdate.payload as { alarmTakenAt?: string } | undefined)?.alarmTakenAt === "string";
          const faultKey = taking ? "alarmTakeFault" : "alarmClearFault";
          const fault = eqFilters["payload->>alarmOwed"] === "true" && opts[faultKey];
          if (fault) delete opts[faultKey];
          if (fault === "drop") return { data: null, error: { message: "write not stored" } as never };
          if (final && (opts.dropFinalWrites ?? 0) > 0) { opts.dropFinalWrites!--; updateCalls.pop(); return { data: null, error: { message: "connection reset" } as never }; }
          // The pass that reports an owed alarm takes the row with `.or(alarmTakenAt is null, alarmTakenAt < two minutes ago)`:
          // this stand-in applies that condition, which the database applies in the same statement.
          const takenAt = (pendingUpdate.payload as { alarmTakenAt?: string } | undefined)?.alarmTakenAt;
          const free = (row: { payload?: unknown }): boolean => {
            const held = (row.payload as { alarmTakenAt?: string } | undefined)?.alarmTakenAt;
            return !takenAt || !held || Date.parse(held) < Date.parse(takenAt) - 2 * 60_000;
          };
          const matched = queueRows.filter(matchesFilters).filter(free);
          for (const row of matched) Object.assign(row, pendingUpdate);
          if (fault === "throw") throw new Error("connection lost after commit");
          if (fault === "reply") return { data: null, error: { message: "reply lost" } as never };
          if (final && (opts.loseFinalReplies ?? 0) > 0) { opts.loseFinalReplies!--; return { data: null, error: { message: "reply lost" } as never }; }
          return { data: matched, error: null };
        }
        return { data: null, error: null };
      }

      // The standard retry fixtures model a device that remains registered.
      // Revoked, reassigned and unreadable cases use the separate registry fixtures.
      // A safety retry asks for the recipient's addresses as they are now.
      // D38-1: the ended-session check reads the registrations that name a session. Without `endedSessionAddresses` there are none, as before this check existed.
      if (tableName === "notification_devices" && notFilters.has("auth_session_id")) {
        const at = "2026-12-22T10:00:00.000Z";
        return { data: (opts.endedSessionAddresses?.() ?? []).map((push_token, i) => ({ id: `ended-${i}`, user_id: (inFilters.user_id ?? [])[0], push_token, last_used_at: at, auth_session_id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, auth_session_at: at })), error: null };
      }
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
        if ((opts.failQueueReads ?? 0) > 0 && !("payload->>alarmOwed" in eqFilters) && eqFilters.status !== "queued" /* not the pass's own reads of due rows (review repair 6): the option stands for the read-backs after a final write */) { opts.failQueueReads!--; return { data: null, error: { message: "read timed out" } as never }; }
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
        return { data: { enabled: eqFilters.flag === "notification_shared_allowance_enabled" ? false : pushEnabled }, error: null }; // the shared allowance (4508) is off here; its own suites are notificationAllowancePolicy and db/notificationAllowance
      }
      if (opts.tableErrors?.[tableName]) return { data: null, error: opts.tableErrors[tableName] as never };
      if (opts.tables?.[tableName]) return { data: opts.tables[tableName]!({ eq: eqFilters, gt: gtFilters }) as never, error: null };
      return { data: [], error: null };
    }

    return b;
  }

  return {
    from: builder as unknown as (t: string) => ReturnType<typeof builder>,
    // Every session the ended-session check asks about has ended: the harness only hands it the ended registrations.
    rpc: async (name: string, args: { p_session_ids?: string[] }) => (name === "auth_sessions_ended" ? { data: args.p_session_ids ?? [], error: null } : { data: null, error: null }),
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
    /** All rows passed to insert(), keyed by table name. */
    get insertedRows() { return insertedRows; },
    /** Every update() call recorded in order, with patch, eq, and in filters. */
    get updateCalls()  { return updateCalls; },
    /** Every delete() call recorded in order, with eq and in filters. */
    get deleteCalls()  { return deleteCalls; },
  };
}

/**
 * Owner decision J (2026-12-18): an InvalidCredentials address is kept.
 * Fails when any update of profiles / rent_buddy_profiles or any delete on
 * notification_devices names the given address.
 */
function assertAddressKept(
  client: { updateCalls: UpdateCall[]; deleteCalls: DeleteCall[] },
  token: string,
  label: string,
): void {
  const names = (c: UpdateCall | DeleteCall) =>
    Object.values(c.inFilters).some((vals) => vals.includes(token)) ||
    Object.values(c.filters).includes(token);
  for (const table of ["profiles", "rent_buddy_profiles"]) {
    assert.ok(
      !client.updateCalls.some((c) => c.table === table && names(c)),
      `${table}.expo_push_token must NOT be cleared for ${label}`,
    );
  }
  assert.ok(
    !client.deleteCalls.some((c) => c.table === "notification_devices" && names(c)),
    `notification_devices row must NOT be deleted for ${label}`,
  );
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
 * the second is InvalidCredentials.  Mirrors expoPartialSuccessFetch()
 * but the refused address is InvalidCredentials, which is kept (owner decision J).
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

  // Before owner decision J (2026-12-18) this test pinned that InvalidCredentials clears the address.
  it("keeps InvalidCredentials tokens in all three tables and finalises as 'failed' (owner decision J)", async () => {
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

    // No address is cleared at all: the only one in the row is kept.
    assert.ok(
      !client.updateCalls.some((c) => c.table === "profiles" && c.patch.expo_push_token === null),
      "profiles.expo_push_token must NOT be cleared for InvalidCredentials token",
    );
    assert.ok(
      !client.deleteCalls.some((c) => c.table === "notification_devices"),
      "notification_devices row must NOT be deleted for InvalidCredentials token",
    );
    assert.ok(
      !client.updateCalls.some((c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null),
      "rent_buddy_profiles.expo_push_token must NOT be cleared for InvalidCredentials token",
    );
    assertAddressKept(client, PUSH_TOKEN, "the InvalidCredentials token");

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
      "last_error must name the specific error code and count",
    );
    assert.ok(
      !prqUpdates.some((c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID),
      "must NOT re-queue a row whose token reported InvalidCredentials",
    );
  });

  // Before owner decision J (2026-12-18) this test pinned that InvalidCredentials clears the address.
  it("records InvalidCredentials in last_error and keeps the address when it is reported on the final attempt (attempt_count=2) (owner decision J)", async () => {
    // attempt_count=2 means two prior failures; this run is attempt 3 — the final attempt.
    // Expo returns InvalidCredentials, which is non-retryable regardless of remaining attempts.
    // last_error on the finalised 'failed' row must name the code ("InvalidCredentials × 1"),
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

    // Must NOT be re-queued — the error is not retryable and max_attempts is reached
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
      "delivery_attempt error_message must match last_error ('InvalidCredentials × 1') on the InvalidCredentials final attempt",
    );

    // ── The address must be kept in all three tables ──────────────────────────
    // InvalidCredentials is the provider side's fault; the final attempt changes nothing about that.
    assert.ok(
      !client.updateCalls.some((c) => c.table === "profiles" && c.patch.expo_push_token === null),
      "profiles.expo_push_token must NOT be cleared for DEAD_TOKEN_IC on the final InvalidCredentials attempt",
    );
    assert.ok(
      !client.deleteCalls.some((c) => c.table === "notification_devices"),
      "notification_devices row must NOT be deleted for DEAD_TOKEN_IC on the final InvalidCredentials attempt",
    );
    assert.ok(
      !client.updateCalls.some((c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null),
      "rent_buddy_profiles.expo_push_token must NOT be cleared for DEAD_TOKEN_IC on the final InvalidCredentials attempt",
    );
    assertAddressKept(client, DEAD_TOKEN_IC, "DEAD_TOKEN_IC on the final InvalidCredentials attempt");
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

  // Before owner decision J (2026-12-18) this test pinned that the InvalidCredentials address is cleared too.
  it("names both DeviceNotRegistered and InvalidCredentials codes in last_error for a mixed-failure batch; clears only the DeviceNotRegistered token (owner decision J)", async () => {
    // Two tokens in the batch; Expo reports one DeviceNotRegistered (PUSH_TOKEN)
    // and one InvalidCredentials (DEAD_TOKEN).  Neither is retryable, but only
    // DeviceNotRegistered means a dead address. So: PUSH_TOKEN wiped from all three
    // tables, DEAD_TOKEN kept, row finalised 'failed', NOT re-queued,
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

    // ── Only the DeviceNotRegistered token is wiped from all three tables ─────

    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for the DeviceNotRegistered token only");
    assert.deepEqual(
      [...(profileUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [PUSH_TOKEN],
      "profiles update must target the DeviceNotRegistered token only; the InvalidCredentials address is kept",
    );

    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for the DeviceNotRegistered token only");
    assert.deepEqual(
      [...(deviceDelete.inFilters["push_token"] as string[])].sort(),
      [PUSH_TOKEN],
      "notification_devices delete must target the DeviceNotRegistered token only; the InvalidCredentials address is kept",
    );

    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for the DeviceNotRegistered token only");
    assert.deepEqual(
      [...(rentUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [PUSH_TOKEN],
      "rent_buddy_profiles update must target the DeviceNotRegistered token only; the InvalidCredentials address is kept",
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

    // Must NOT be re-queued — neither error is retryable
    assert.ok(
      !prqUpdates.some((c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID),
      "must NOT re-queue a row where no token's error is retryable (mixed error codes)",
    );

    // ── Delivery attempt must also be finalised as 'failed' ───────────────────
    const ndaUpdates = client.updateCalls.filter((c) => c.table === "notification_delivery_attempts");
    assert.ok(ndaUpdates.length > 0, "notification_delivery_attempts must be updated");
    const ndaUpdate = ndaUpdates[ndaUpdates.length - 1];
    assert.equal(ndaUpdate.patch.status, "failed",   "delivery_attempt status must be 'failed'");
    assert.equal(ndaUpdate.filters.id,   ATTEMPT_ID, "delivery_attempt update must target the correct id");
    // error_message must carry both codes — a regression in finalise() that
    // truncates or drops error_message would pass the last_error assertions above but fail here.
    assert.ok(
      (ndaUpdate.patch.error_message as string).includes("DeviceNotRegistered \u00d7 1"),
      `delivery_attempt error_message must include "DeviceNotRegistered × 1"; got: ${ndaUpdate.patch.error_message}`,
    );
    assert.ok(
      (ndaUpdate.patch.error_message as string).includes("InvalidCredentials \u00d7 1"),
      `delivery_attempt error_message must include "InvalidCredentials × 1"; got: ${ndaUpdate.patch.error_message}`,
    );

    // Owner decision J: the InvalidCredentials address is kept. No clearing call may name it.
    assertAddressKept(client, DEAD_TOKEN, "the InvalidCredentials token");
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

  // Before owner decision J (2026-12-18) this test pinned that the InvalidCredentials address is cleared too.
  it("names both DeviceNotRegistered and InvalidCredentials in last_error on the final attempt (attempt_count=2); clears only the DeviceNotRegistered token (owner decision J)", async () => {
    // attempt_count=2 means two prior failures; this run is attempt 3 — the final attempt.
    // Two tokens: one DeviceNotRegistered (DEAD_TOKEN), one InvalidCredentials (DEAD_TOKEN_IC).
    // Neither code is retryable, but only DeviceNotRegistered means a dead address, so:
    //   • DEAD_TOKEN wiped from all three storage tables; DEAD_TOKEN_IC kept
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

    // ── Only the DeviceNotRegistered token is wiped from all three tables ─────

    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for the DeviceNotRegistered token only on final attempt");
    assert.deepEqual(
      [...(profileUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [DEAD_TOKEN],
      "profiles update must target the DeviceNotRegistered token only; the InvalidCredentials address is kept",
    );

    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for the DeviceNotRegistered token only on final attempt");
    assert.deepEqual(
      [...(deviceDelete.inFilters["push_token"] as string[])].sort(),
      [DEAD_TOKEN],
      "notification_devices delete must target the DeviceNotRegistered token only; the InvalidCredentials address is kept",
    );

    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for the DeviceNotRegistered token only on final attempt");
    assert.deepEqual(
      [...(rentUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [DEAD_TOKEN],
      "rent_buddy_profiles update must target the DeviceNotRegistered token only; the InvalidCredentials address is kept",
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

    // Owner decision J: the InvalidCredentials address is kept. No clearing call may name it.
    assertAddressKept(client, DEAD_TOKEN_IC, "the InvalidCredentials token");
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

  // Before owner decision J (2026-12-18) this test pinned that the InvalidCredentials address is cleared too.
  it("accumulates three-token mixed batch (DeviceNotRegistered × 2 + InvalidCredentials × 1) into correct last_error on the final attempt; clears only the two DeviceNotRegistered tokens (owner decision J)", async () => {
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
    // Because no token was delivered and max_attempts is exhausted, the row must be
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

    // ── Only the two DeviceNotRegistered tokens are wiped from all three storage tables ──

    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for the two DeviceNotRegistered tokens only");
    assert.deepEqual(
      [...(profileUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [DEAD_TOKEN, LIVE_TOKEN_B].sort(),
      "profiles update must target the two DeviceNotRegistered tokens only; the InvalidCredentials address is kept",
    );

    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for the two DeviceNotRegistered tokens only");
    assert.deepEqual(
      [...(deviceDelete.inFilters["push_token"] as string[])].sort(),
      [DEAD_TOKEN, LIVE_TOKEN_B].sort(),
      "notification_devices delete must target the two DeviceNotRegistered tokens only; the InvalidCredentials address is kept",
    );

    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for the two DeviceNotRegistered tokens only");
    assert.deepEqual(
      [...(rentUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [DEAD_TOKEN, LIVE_TOKEN_B].sort(),
      "rent_buddy_profiles update must target the two DeviceNotRegistered tokens only; the InvalidCredentials address is kept",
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

    // Owner decision J: the InvalidCredentials address is kept. No clearing call may name it.
    assertAddressKept(client, DEAD_TOKEN_IC, "the InvalidCredentials token");
  });

  /**
   * Expo returns a 200 with three tickets: the first token delivers ('ok'),
   * the second is DeviceNotRegistered, and the third is InvalidCredentials.
   * result.sent > 0, so the queue row must finalise as 'sent' — not 'failed'.
   * The DeviceNotRegistered token must still be wiped from all three storage
   * tables; the InvalidCredentials address is kept (owner decision J).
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

  // Before owner decision J (2026-12-18) this test pinned that the InvalidCredentials address is cleared too.
  it("finalises as 'sent' — not 'failed' — when one token delivers, one is dead (DeviceNotRegistered) and one is kept (InvalidCredentials, owner decision J)", async () => {
    // Three tokens in the batch:
    //   PUSH_TOKEN    → "ok" (delivered)
    //   DEAD_TOKEN    → DeviceNotRegistered (permanently dead)
    //   DEAD_TOKEN_IC → InvalidCredentials  (refused, but the address is kept)
    //
    // Because result.sent > 0 the queue row must finalise as 'sent'.
    // The dead-token clearing path must still wipe DEAD_TOKEN from all three
    // storage tables before the 'sent' finalisation, and leave DEAD_TOKEN_IC alone.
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

    // ── Only the DeviceNotRegistered token is wiped from all three tables ─────

    // profiles.expo_push_token nulled via update().in([DEAD_TOKEN])
    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for the DeviceNotRegistered token only");
    assert.deepEqual(
      [...(profileUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [DEAD_TOKEN],
      "profiles update must target the DeviceNotRegistered token only — not the live one, not the kept InvalidCredentials one",
    );

    // notification_devices rows deleted via delete().in([DEAD_TOKEN])
    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for the DeviceNotRegistered token only");
    assert.deepEqual(
      [...(deviceDelete.inFilters["push_token"] as string[])].sort(),
      [DEAD_TOKEN],
      "notification_devices delete must target the DeviceNotRegistered token only — not the live one, not the kept InvalidCredentials one",
    );

    // rent_buddy_profiles.expo_push_token nulled via update().in([DEAD_TOKEN])
    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for the DeviceNotRegistered token only");
    assert.deepEqual(
      [...(rentUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [DEAD_TOKEN],
      "rent_buddy_profiles update must target the DeviceNotRegistered token only — not the live one, not the kept InvalidCredentials one",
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

    // Owner decision J: the InvalidCredentials address is kept. No clearing call may name it.
    assertAddressKept(client, DEAD_TOKEN_IC, "the InvalidCredentials token");
  });

  // Before owner decision J (2026-12-18) this test pinned that the InvalidCredentials address is cleared too.
  it("finalises as 'sent' on the FINAL allowed attempt when one token delivers, one is dead (DeviceNotRegistered) and one is kept (InvalidCredentials, owner decision J) (attempt_count=2)", async () => {
    // attempt_count=2 means two prior failures; this run is attempt 3 — the final attempt.
    // Three tokens: PUSH_TOKEN delivers ok, DEAD_TOKEN is DeviceNotRegistered,
    // DEAD_TOKEN_IC is InvalidCredentials.
    //
    // The critical path: newAttemptCount (3) === maxAttempts (3), so
    // `newAttemptCount < maxAttempts` is false — the row would fall through to
    // "failed" if result.sent > 0 were not checked first.
    // Assert: DEAD_TOKEN wiped, DEAD_TOKEN_IC kept; row → 'sent'; NOT 'failed'; NOT re-queued;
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

    // ── Only the DeviceNotRegistered token is wiped from all three tables ─────

    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for the DeviceNotRegistered token only on final attempt");
    assert.deepEqual(
      [...(profileUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [DEAD_TOKEN],
      "profiles update must target the DeviceNotRegistered token only — not the live one, not the kept InvalidCredentials one",
    );

    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for the DeviceNotRegistered token only on final attempt");
    assert.deepEqual(
      [...(deviceDelete.inFilters["push_token"] as string[])].sort(),
      [DEAD_TOKEN],
      "notification_devices delete must target the DeviceNotRegistered token only — not the live one, not the kept InvalidCredentials one",
    );

    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for the DeviceNotRegistered token only on final attempt");
    assert.deepEqual(
      [...(rentUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [DEAD_TOKEN],
      "rent_buddy_profiles update must target the DeviceNotRegistered token only — not the live one, not the kept InvalidCredentials one",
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

    // Owner decision J: the InvalidCredentials address is kept. No clearing call may name it.
    assertAddressKept(client, DEAD_TOKEN_IC, "the InvalidCredentials token");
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

  // Before owner decision J (2026-12-18) this test pinned that InvalidCredentials clears the address.
  it("finalises as 'sent' on the FINAL allowed attempt when one of two tokens delivers and the other is InvalidCredentials, whose address is kept (attempt_count=2) (owner decision J)", async () => {
    // attempt_count=2 means two prior failures; this run is attempt 3 — the final attempt.
    // Two tokens: PUSH_TOKEN delivers ok, DEAD_TOKEN_IC is InvalidCredentials.
    //
    // InvalidCredentials does not go through clearDeadTokens: the address is kept.
    // The critical assertion is that result.sent > 0 is checked first, so the row is
    // finalised as 'sent' — NOT 'failed' — even though newAttemptCount === maxAttempts.
    // Assert: DEAD_TOKEN_IC kept in all three tables; queue row → 'sent'; NOT 'failed';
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

    // ── DEAD_TOKEN_IC must be kept in all three tables ────────────────────────
    assert.ok(
      !client.updateCalls.some((c) => c.table === "profiles" && c.patch.expo_push_token === null),
      "profiles.expo_push_token must NOT be cleared for the InvalidCredentials token on final attempt",
    );
    assert.ok(
      !client.deleteCalls.some((c) => c.table === "notification_devices"),
      "notification_devices row must NOT be deleted for the InvalidCredentials token on final attempt",
    );
    assert.ok(
      !client.updateCalls.some((c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null),
      "rent_buddy_profiles.expo_push_token must NOT be cleared for the InvalidCredentials token on final attempt",
    );
    assertAddressKept(client, DEAD_TOKEN_IC, "the InvalidCredentials token on final attempt");
    assertAddressKept(client, PUSH_TOKEN, "the live token");

    // ── Queue row must be finalised as 'sent' — NOT 'failed', NOT re-queued ───

    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");

    const sentUpdate = prqUpdates.find((c) => c.patch.status === "sent");
    assert.ok(sentUpdate, "push_retry_queue must be finalised as 'sent' when at least one token delivered (two-token InvalidCredentials, final attempt)");
    assert.equal(sentUpdate.filters.id,          QUEUE_ROW_ID, "sent update must target the correct queue row");
    assert.equal(sentUpdate.patch.attempt_count, 3,            "attempt_count must be 3 (the final attempt)");

    // Must NOT be marked 'failed' — result.sent > 0 takes priority even on the final attempt
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(!failedUpdate, "must NOT mark the queue row 'failed' when partial delivery succeeded on the final attempt (InvalidCredentials token)");

    // Must NOT be re-queued — newAttemptCount === maxAttempts, so re-queue guard is false
    const requeued = prqUpdates.find(
      (c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID,
    );
    assert.ok(!requeued, "must NOT re-queue the row on the final attempt when partial delivery succeeded (InvalidCredentials token)");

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
 * Only the DeviceNotRegistered token goes into the single clearDeadTokens
 * call; the InvalidCredentials address is kept (owner decision J).
 * The two live tokens must not appear in any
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
  // Before owner decision J (2026-12-18) this test pinned that the InvalidCredentials address is cleared too.
  it("wipes only the DeviceNotRegistered token from all three tables; the InvalidCredentials address and both live tokens are untouched (owner decision J)", async () => {
    // Four tokens: PUSH_TOKEN and LIVE_TOKEN_B are live; DEAD_TOKEN is
    // DeviceNotRegistered, DEAD_TOKEN_IC is InvalidCredentials.
    // Expo delivers two ok tickets and two error tickets (one each code).
    // Only DEAD_TOKEN is a dead address; DEAD_TOKEN_IC is kept.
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

    // ── Dead-token cleanup must target exactly the DeviceNotRegistered token ──

    // profiles.expo_push_token nulled via update().in([DEAD_TOKEN])
    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for the DeviceNotRegistered token");
    const profileTokens = [...(profileUpdate.inFilters["expo_push_token"] as string[])].sort();
    assert.deepEqual(
      profileTokens,
      [DEAD_TOKEN],
      "profiles update must target exactly the DeviceNotRegistered token; the InvalidCredentials address is kept",
    );
    assert.ok(
      !profileTokens.includes(PUSH_TOKEN),
      "PUSH_TOKEN (live) must NOT appear in profiles dead-token cleanup",
    );
    assert.ok(
      !profileTokens.includes(LIVE_TOKEN_B),
      "LIVE_TOKEN_B (live) must NOT appear in profiles dead-token cleanup",
    );

    // notification_devices rows deleted via delete().in([DEAD_TOKEN])
    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for the DeviceNotRegistered token");
    const deviceTokens = [...(deviceDelete.inFilters["push_token"] as string[])].sort();
    assert.deepEqual(
      deviceTokens,
      [DEAD_TOKEN],
      "notification_devices delete must target exactly the DeviceNotRegistered token; the InvalidCredentials address is kept",
    );
    assert.ok(
      !deviceTokens.includes(PUSH_TOKEN),
      "PUSH_TOKEN (live) must NOT appear in notification_devices dead-token delete",
    );
    assert.ok(
      !deviceTokens.includes(LIVE_TOKEN_B),
      "LIVE_TOKEN_B (live) must NOT appear in notification_devices dead-token delete",
    );

    // rent_buddy_profiles.expo_push_token nulled via update().in([DEAD_TOKEN])
    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for the DeviceNotRegistered token");
    const rentTokens = [...(rentUpdate.inFilters["expo_push_token"] as string[])].sort();
    assert.deepEqual(
      rentTokens,
      [DEAD_TOKEN],
      "rent_buddy_profiles update must target exactly the DeviceNotRegistered token; the InvalidCredentials address is kept",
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
    // Verified indirectly: exactly one nulling update per table.
    // Two dead tokens in ONE call is covered by the "all-dead batch (every token
    // DeviceNotRegistered)" test above.
    const profileDeadUpdates = client.updateCalls.filter(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.equal(
      profileDeadUpdates.length,
      1,
      "clearDeadTokens must be called exactly once",
    );

    const deviceDeadDeletes = client.deleteCalls.filter((c) => c.table === "notification_devices");
    assert.equal(
      deviceDeadDeletes.length,
      1,
      "notification_devices delete must occur exactly once",
    );

    const rentDeadUpdates = client.updateCalls.filter(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.equal(
      rentDeadUpdates.length,
      1,
      "rent_buddy_profiles update must occur exactly once",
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

    // Owner decision J: the InvalidCredentials address is kept. No clearing call may name it.
    assertAddressKept(client, DEAD_TOKEN_IC, "the InvalidCredentials token");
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
 *   DEAD_TOKEN_IC → InvalidCredentials  (kept, owner decision J)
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
  // Before owner decision J (2026-12-18) this test pinned that the InvalidCredentials address is cleared too.
  it("produces 'DeviceNotRegistered × 2' and 'InvalidCredentials × 1' in last_error and wipes only the two DeviceNotRegistered tokens (owner decision J)", async () => {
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

    // ── Only the two DeviceNotRegistered tokens are wiped from all three tables ──

    const profileUpdate = client.updateCalls.find(
      (c) => c.table === "profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(profileUpdate, "profiles.expo_push_token must be nulled for the two DeviceNotRegistered tokens only");
    assert.deepEqual(
      [...(profileUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [PUSH_TOKEN, DEAD_TOKEN].sort(),
      "profiles update must target the two DeviceNotRegistered tokens only; the InvalidCredentials address is kept",
    );

    const deviceDelete = client.deleteCalls.find((c) => c.table === "notification_devices");
    assert.ok(deviceDelete, "notification_devices rows must be deleted for the two DeviceNotRegistered tokens only");
    assert.deepEqual(
      [...(deviceDelete.inFilters["push_token"] as string[])].sort(),
      [PUSH_TOKEN, DEAD_TOKEN].sort(),
      "notification_devices delete must target the two DeviceNotRegistered tokens only; the InvalidCredentials address is kept",
    );

    const rentUpdate = client.updateCalls.find(
      (c) => c.table === "rent_buddy_profiles" && c.patch.expo_push_token === null,
    );
    assert.ok(rentUpdate, "rent_buddy_profiles.expo_push_token must be nulled for the two DeviceNotRegistered tokens only");
    assert.deepEqual(
      [...(rentUpdate.inFilters["expo_push_token"] as string[])].sort(),
      [PUSH_TOKEN, DEAD_TOKEN].sort(),
      "rent_buddy_profiles update must target the two DeviceNotRegistered tokens only; the InvalidCredentials address is kept",
    );

    // ── Queue row must be finalised as 'failed' — never re-queued ─────────────
    const prqUpdates = client.updateCalls.filter((c) => c.table === "push_retry_queue");
    const failedUpdate = prqUpdates.find((c) => c.patch.status === "failed");
    assert.ok(failedUpdate, "push_retry_queue must be finalised as 'failed' when no token was delivered");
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

    // Must NOT be re-queued — neither error is retryable
    assert.ok(
      !prqUpdates.some((c) => c.patch.status === "queued" && c.filters.id === QUEUE_ROW_ID),
      "must NOT re-queue a row where no token's error is retryable",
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

    // Owner decision J: the InvalidCredentials address is kept. No clearing call may name it.
    assertAddressKept(client, DEAD_TOKEN_IC, "the InvalidCredentials token");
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

  for (const header of ["invalid", "899.5", "600, 600", "1000000000000000"]) {
    it(`Retry-After ${header} cannot be read as a wait: the push expires, it is not asked again after 15 s`, async () => {
      // Review of fce629af8: these counted as no wait, and the second request went out early.
      const client = makeFakeClient([row(1)]);
      _setTestFetch(async () => new Response("", { status: 429, headers: { "Retry-After": header } }));
      await new PushRetryQueue(client as never).processQueue();
      const own = client.updateCalls.filter((c) => c.table === "push_retry_queue" && c.filters.id === QUEUE_ROW_ID);
      assert.deepEqual([own.some((c) => c.patch.status === "queued"), own.at(-1)!.patch.status, own.at(-1)!.patch.last_error], [false, "failed", WAIT_TOO_LONG]);
    });
  }

  for (const [header, delay] of [["90", 90], ["1", 15]] as const) {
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
  // The last write that sets a state: a lost safety push is followed by one more write, which takes its owed-alarm mark off.
  const lastOwn = (client: ReturnType<typeof makeFakeClient>) => client.updateCalls.filter((c) => c.table === "push_retry_queue" && c.filters.id === QUEUE_ROW_ID && c.patch.status !== undefined).at(-1);
  afterEach(() => { _setTestSendPush(null); _setTestRetryAlarm(null); });

  it("the limit is 15 minutes", () => { assert.equal(MAX_PROVIDER_WAIT_MS, 15 * 60 * 1_000); });

  it("a first enqueue told to wait six hours stores no row at all; a row an earlier build stored with the mark is ended without sending", async () => {
    // Review of fce629af8: the row was stored marked and due at once, and a worker of an older
    // server, which does not know the mark, sent it five seconds later.
    const client = makeFakeClient([]);
    for (const retryAfterMs of [SIX_HOURS, MAX_PROVIDER_WAIT_MS + 1, Number.MAX_SAFE_INTEGER]) {
      assert.equal(await new PushRetryQueue(client as never).enqueue({
        notificationId: null, userId: USER_ID, tokens: [PUSH_TOKEN], payload: BASE_PAYLOAD, deliveryAttemptId: ATTEMPT_ID, retryAfterMs,
      }), true);
    }
    assert.deepEqual(client.insertedRows["push_retry_queue"] ?? [], []);
    assert.equal(providerWaitTooLong(SIX_HOURS, BASE_PAYLOAD, Date.now()), true);
    // The full fifteen minutes fit inside a notice's life. A push with nothing behind it lives
    // five minutes (decision E), so the same wait ends it.
    assert.equal(providerWaitTooLong(MAX_PROVIDER_WAIT_MS, BASE_PAYLOAD, Date.now(), { notificationId: NOTIF_ID }), false);
    assert.equal(providerWaitTooLong(MAX_PROVIDER_WAIT_MS, BASE_PAYLOAD, Date.now(), {}), true);
    assert.equal(providerWaitTooLong(undefined, BASE_PAYLOAD, Date.now()), false);

    let sends = 0;
    _setTestSendPush(async (tokens) => { sends++; return { sent: tokens.length, errors: [] }; });
    const worker = makeFakeClient([row({ payload: { ...BASE_PAYLOAD, waitTooLong: true } })]);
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

    // And a row an earlier build stored with the mark.
    const marked = makeFakeClient([row({ payload: { ...BASE_PAYLOAD, data: SAFE, waitTooLong: true } })]);
    await new PushRetryQueue(marked as never).processQueue();
    assert.deepEqual([lastOwn(marked)?.patch.last_error, alarms.length], [WAIT_TOO_LONG, 2]);

    // Review of fce629af8: the notice is looked at first. One the person has dismissed ends as
    // that decision, with no alarm; it used to raise the alarm for an alert nobody was waiting for.
    const dismissed = makeFakeClient([row({ notification_id: NOTIF_ID, payload: { ...BASE_PAYLOAD, data: SAFE, waitTooLong: true } })],
      { notice: { id: NOTIF_ID, user_id: USER_ID, dismissed_at: "2026-12-18T10:00:00.000Z", expires_at: null } });
    await new PushRetryQueue(dismissed as never).processQueue();
    assert.deepEqual([lastOwn(dismissed)?.patch.status, lastOwn(dismissed)?.patch.last_error, alarms.length], ["failed", "notice dismissed, expired or gone before the retry", 2]);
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
    for (const call of [{ payload: { ...BASE_PAYLOAD, data: { eventType: "call.incoming" } } }, { payload: BASE_PAYLOAD, eventType: "call.incoming" }]) {
      assert.equal(await new PushRetryQueue(stored as never).enqueue({ notificationId: NOTIF_ID, userId: USER_ID, tokens: [PUSH_TOKEN], deliveryAttemptId: null, ...call }), true);
    }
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
    // Release 9cf0f95f6: a Buddy safety alert travels as category `admin`, band P0_SAFETY. Its class
    // goes by the band, also when only the notice's own kind says so (the data sent to the phone does not).
    assert.equal(pushLifetimeMs({ ...BASE_PAYLOAD, data: { category: "admin" } } as never, true, "rent_buddy.safety_alert_open") / 60_000, 30);
    assert.equal(pushLifetimeMs({ ...BASE_PAYLOAD, data: { category: "admin", eventType: "rent_buddy.safety_alert_open" } } as never) / 60_000, 30);
    assert.equal(pushLifetimeMs({ ...BASE_PAYLOAD, data: { category: "admin" } } as never, true, "admin.broadcast") / 60_000, 15);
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
    const queue = new PushRetryQueue(client as never);
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    const about = { notificationId: NOTIF_ID, userId: USER_ID, tokens: [PUSH_TOKEN], payload: BASE_PAYLOAD, deliveryAttemptId: ATTEMPT_ID, retryAfterMs: 6 * 60_000 };
    // Five minutes old, asked to wait six more: inside the fifteen. Stored with its event time.
    assert.equal(await queue.enqueue({ ...about, eventAt: minutesAgo(5) }), true);
    const stored = client.insertedRows["push_retry_queue"]![0]!.payload as { eventAt?: string; waitTooLong?: boolean };
    assert.deepEqual([Date.parse(stored.eventAt!) < Date.now() - 4 * 60_000, stored.waitTooLong], [true, undefined]);
    // Ten minutes old, asked to wait six more: past the fifteen. Review of fce629af8: nothing is
    // stored for it (it used to be stored marked `waitTooLong` and due at once).
    assert.equal(await queue.enqueue({ ...about, eventAt: minutesAgo(10) }), true);
    assert.equal(client.insertedRows["push_retry_queue"]!.length, 1, "no second row");
    // The router asks the same question before it stores anything, with the same event time.
    assert.equal(providerWaitTooLong(6 * 60_000, BASE_PAYLOAD as never, Date.now(), { eventAt: minutesAgo(10), notificationId: NOTIF_ID }), true);
    assert.equal(providerWaitTooLong(6 * 60_000, BASE_PAYLOAD as never, Date.now(), { eventAt: minutesAgo(5), notificationId: NOTIF_ID }), false);
    assert.deepEqual([providerWaitTooLong(4 * 60_000, BASE_PAYLOAD as never, Date.now(), {}), providerWaitTooLong(6 * 60_000, BASE_PAYLOAD as never, Date.now(), {})], [false, true], "nothing behind it: five minutes");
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
    // `ttl` is not a marker: it is the provider's own expiry field, counted again at every retry (review repair 2).
    assert.deepEqual(Object.keys(seen).sort(), [...Object.keys(BASE_PAYLOAD), "ttl"].sort());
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
    // Each notice names its message; the conversation holds no newer safety message.
    const messages = (q: { eq: Record<string, unknown> }) => (q.eq.id ? { id: "m-1", created_at: "2026-12-18T10:00:00.000Z" } : []);
    const notice = (event_type: string) => ({ id: NOTIF_ID, user_id: USER_ID, event_type, source_type: THREAD_SAFETY_SOURCE, source_id: "thread-1", dismissed_at: null, expires_at: null, metadata: { causal_event_id: "MESSAGE:m-1" } });

    const help = life([], { fake: { notice: notice("telegraph.sos"), tables: { message_thread_members: () => row, messages } }, noticeId: NOTIF_ID });
    await help.run(60);
    assert.deepEqual([help.item.status, help.item.last_error, help.sends.length, help.alarms.length], ["failed", "recipient has archived the conversation", 0, 0]);

    const clear = life([], { fake: { notice: notice("telegraph.safety_all_clear"), tables: { message_thread_members: () => row, messages } }, noticeId: NOTIF_ID });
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

  // ── Worker-only mode (owner decision B): a stop reaches a pass that is already running ──
  it("B: a worker told to stop takes no row; a row it took before the stop goes back unsent, with no attempt counted", async () => {
    const queueWrites = (l: ReturnType<typeof life>) => l.db.updateCalls.filter((c) => c.table === "push_retry_queue").map((c) => c.patch as Record<string, unknown>);
    const never = life([], { data: ORDINARY });
    await new PushRetryQueue(never.db as never, () => true).processQueue();
    assert.equal(queueWrites(never).filter((p) => p.status === "processing").length, 0, "no claim");
    assert.equal(never.sends.length, 0);

    // The stop arrives between the claim and the send.
    let asked = 0;
    const late = life([], { data: ORDINARY });
    await new PushRetryQueue(late.db as never, () => ++asked > 1).processQueue();
    const writes = queueWrites(late);
    assert.equal(writes.filter((p) => p.status === "processing").length, 1, "the row was taken before the stop");
    assert.equal(late.sends.length, 0, "nothing is sent after the stop");
    assert.ok(writes.every((p) => p.attempt_count === undefined), "no attempt is counted");
    assert.equal(writes.at(-1)!.status, "queued", "the row goes back for the next worker");

    // Without a stop the same row is sent: the check itself changes nothing.
    const usual = life([], { data: ORDINARY });
    await new PushRetryQueue(usual.db as never, () => false).processQueue();
    assert.equal(usual.sends.length, 1);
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

  it("E: a push sent without a notice (no priority in its payload) is checked as an ordinary push; a withdrawal is not held back", async () => {
    // Review of fce629af8: such a push got 503, the person then switched push off, and the retry
    // was still sent. Eight product files send this way (lib/pushWithRetry.ts).
    const direct = life([], { data: { type: "event_updated" } });
    withPreferences(direct, { prefs: { push_enabled: false } });
    await direct.run(5);
    assert.deepEqual([direct.item.status, direct.item.last_error, direct.sends.length, direct.item.attempt_count], ["failed", PUSH_NOT_WANTED_NOW, 0, 1]);

    const wanted = life([], { data: { type: "event_updated" } });
    withPreferences(wanted, { prefs: { push_enabled: true } });
    await wanted.run(5);
    assert.deepEqual([wanted.item.status, wanted.sends.length], ["sent", 1]);

    // Preferences unreadable: an unread choice is not consent, so it waits without using an attempt.
    const unread = life([], { data: { type: "event_updated" } });
    withPreferences(unread, { unreadable: true });
    await unread.run(30);
    assert.deepEqual([unread.item.status, unread.sends.length, unread.item.attempt_count], ["queued", 0, 1]);

    // A safety push sent this way is urgent: it goes out whatever the preferences say, also unread.
    for (const o of [{ prefs: { push_enabled: false } }, { unreadable: true }]) {
      const alert = life([], { data: { category: "safety" } });
      withPreferences(alert, o);
      await alert.run(5);
      assert.deepEqual([alert.item.status, alert.sends.length], ["sent", 1], JSON.stringify(o));
    }

    // What the caller said the push is about is used: a muted category ends it.
    const about = life([], { data: { type: "trip_update" }, marks: { noticeCategory: "trip", noticePriority: "normal" } });
    withPreferences(about, { prefs: { push_enabled: true }, categories: [{ category: "trip", push_enabled: false, in_app_enabled: true }] });
    await about.run(5);
    assert.deepEqual([about.item.status, about.item.last_error, about.sends.length], ["failed", PUSH_NOT_WANTED_NOW, 0]);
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

  it("D38-1, review N47: a help alert whose only phone has an ended sign-in waits, and is sent once when the phone registers again", async () => {
    let ended = [PUSH_TOKEN];
    const alert = life([], { noticeId: NOTIF_ID, fake: { notice: STANDS, endedSessionAddresses: () => ended }, beforeTick: (tick) => { if (tick === 6) ended = []; } });
    _resetPushSessionGate();
    await alert.run(300);
    assert.deepEqual([alert.item.status, alert.sends.map((x) => x.tokens), alert.alarms.length], ["sent", [[PUSH_TOKEN]], 0]);
    assert.ok(alert.sends[0]!.at >= 30, `sent only after the new registration (at ${alert.sends[0]!.at} s)`);
  });

  it("D38-1, review N47: without a new registration it ends with one alarm when the alert is no longer useful, and nothing was sent", async () => {
    const alert = life([], { marks: { eventAt: before(29) }, noticeId: NOTIF_ID, fake: { notice: STANDS, endedSessionAddresses: () => [PUSH_TOKEN] } });
    _resetPushSessionGate();
    await alert.run(300);
    assert.deepEqual([alert.item.status, alert.item.last_error, alert.sends.length, alert.alarms.length], ["failed", "no current destination for this recipient", 0, 1]);
    // The control: the same alert with the sign-in alive is sent at once.
    const alive = life([], { marks: { eventAt: before(29) }, noticeId: NOTIF_ID, fake: { notice: STANDS } });
    await alive.run(300);
    assert.deepEqual([alive.item.status, alive.sends.length, alive.alarms.length], ["sent", 1, 0]);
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
    try {
      const cleared: string[][] = [];
      _setTestClearDeadTokens(async (_db, tokens) => { cleared.push([...tokens]); });
      const wrong = life([{ sent: 0, errors: [{ token: PUSH_TOKEN, error: "InvalidCredentials" }] }], { data: ORDINARY });
      await wrong.run(10);
      assert.deepEqual(cleared, [], "wrong project credentials are not the address's fault");
      const gone = life([{ sent: 0, errors: [{ token: PUSH_TOKEN, error: "DeviceNotRegistered" }] }], { data: ORDINARY });
      await gone.run(10);
      assert.deepEqual(cleared, [[PUSH_TOKEN]]);
    } finally { _setTestClearDeadTokens(null); }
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
    const seen: Array<{ either: string; ordered: unknown[] }> = [];
    const from = asked.db.from;
    (asked.db as { from: unknown }).from = (table: string) => {
      const b = from(table) as Record<string, (...a: unknown[]) => unknown>;
      if (table !== "push_retry_queue") return b;
      const rec = { ordered: [] as unknown[], either: "" };
      const inner = { or: b.or!, order: b.order!, update: b.update! };
      b.or = (expr: unknown) => { rec.either = String(expr); return inner.or(expr); };
      b.order = (...a: unknown[]) => { rec.ordered = a; seen.push(rec); return inner.order(...a); };
      return b;
    };
    await new PushRetryQueue(asked.db as never).processQueue();
    // The class the first dispatch stored, or (rows from before it was stored) the safety categories.
    assert.deepEqual(seen.map((x) => [x.either, x.ordered]), [["payload->>retryClass.eq.safety,payload->data->>category.in.(safety,safe_return)", ["created_at", { ascending: true }]]]);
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
  // ── Review of fce629af8 ────────────────────────────────────────────────────
  // Rule I can silence a safety alert, and six single changes to it broke no test.
  const SAFE_RETURN_NOTICE = { id: NOTIF_ID, user_id: USER_ID, source_type: SAFE_RETURN_SOURCE, source_id: "session-1", event_type: "safe_return.missed", dismissed_at: null, expires_at: null };
  const MISSED = { category: "safe_return", eventType: "safe_return.missed", priority: "urgent" };

  it("I: Safe Return — only a check-in or a cancellation ends the alert; missed, active, pending, a missing session and an unreadable one are sent", async () => {
    for (const [status, ends] of [["safe", true], ["cancelled", true], ["missed", false], ["active", false], ["pending", false], [undefined, false]] as const) {
      const run = life([], { fake: { notice: SAFE_RETURN_NOTICE, tables: { safe_return_sessions: () => (status ? { status } : null) } }, noticeId: NOTIF_ID, data: MISSED });
      await run.run(60);
      assert.deepEqual([run.item.status, run.item.last_error ?? null, run.sends.length, run.alarms.length],
        ends ? ["failed", "the traveller has checked in since", 0, 0] : ["sent", null, 1, 0], String(status));
    }
    const unread = life([], { fake: { notice: SAFE_RETURN_NOTICE, tableErrors: { safe_return_sessions: { message: "read timed out" } } }, noticeId: NOTIF_ID, data: MISSED });
    await unread.run(60);
    assert.deepEqual([unread.item.status, unread.sends.length], ["sent", 1], "a session that cannot be read never silences its alert");
  });

  // A conversation's safety messages as the database holds them, and the two reads the rule makes:
  // the notice's own message by id, then the conversation's newer safety rows.
  const THREAD = "thread-1";
  const signal = (id: string, kind: string, at: string, thread = THREAD) => ({
    id, thread_id: thread, sender_id: "someone", created_at: at, deleted_at: null, msg_type: "safety", subtype: kind,
    body: JSON.stringify({ kind: "SAFETY", envelopeVersion: "1", payload: { kind, label: kind } }),
  });
  const conversation = (rows: Array<ReturnType<typeof signal>>, o: { ownUnreadable?: boolean; laterUnreadable?: boolean } = {}) => {
    const asked: Array<Record<string, unknown>> = [];
    const messages = (q: { eq: Record<string, unknown>; gt: Record<string, unknown> }) => {
      asked.push({ ...q.eq, ...("created_at" in q.gt ? { after: q.gt.created_at } : {}) });
      if (q.eq.id) return o.ownUnreadable ? null : rows.find((r) => r.id === q.eq.id) ?? null;
      if (o.laterUnreadable) return null;
      return rows.filter((r) => r.thread_id === q.eq.thread_id && r.created_at > String(q.gt.created_at));
    };
    return { asked, tables: { message_thread_members: () => [{ user_id: USER_ID, archived_at: null }], messages } };
  };
  const threadNotice = (event_type: string, messageId: string | null) => ({
    id: NOTIF_ID, user_id: USER_ID, event_type, source_type: THREAD_SAFETY_SOURCE, source_id: THREAD, dismissed_at: null, expires_at: null,
    created_at: "2026-12-18T10:00:09.000Z", metadata: messageId ? { causal_event_id: `MESSAGE:${messageId}` } : {},
  });
  const HELP = { category: "safe_return", eventType: "telegraph.sos", priority: "urgent" };
  const CLEAR = { category: "safe_return", eventType: "telegraph.safety_all_clear", priority: "normal" };

  it("I: a help request ends only for an ALL CLEAR posted after its own message in the same conversation", async () => {
    const { ALL_CLEAR_SINCE } = await import("../lib/pushRetrySafety.js");
    const help = signal("help-1", "need_help", "2026-12-18T10:00:05.000Z");
    const outcome = async (rows: Array<ReturnType<typeof signal>>, o: Parameters<typeof conversation>[1] = {}, messageId: string | null = "help-1") => {
      const c = conversation(rows, o);
      const run = life([], { fake: { notice: threadNotice("telegraph.sos", messageId), tables: c.tables }, noticeId: NOTIF_ID, data: HELP });
      await run.run(60);
      return { end: [run.item.status, run.item.last_error ?? null, run.sends.length, run.alarms.length], asked: c.asked };
    };
    // Posted after: ended, without the alarm.
    const cleared = await outcome([help, signal("clear-2", "all_clear", "2026-12-18T10:00:20.000Z")]);
    assert.deepEqual(cleared.end, ["failed", ALL_CLEAR_SINCE, 0, 0]);
    assert.deepEqual(cleared.asked, [{ id: "help-1" }, { thread_id: THREAD, after: "2026-12-18T10:00:05.000Z" }], "its own message, then that conversation's newer rows");
    // An OLDER ALL CLEAR does not end a newer help request, whenever its notice was stored
    // (reproduced in the review: stored a second later, it silenced the new request).
    assert.deepEqual((await outcome([signal("clear-0", "all_clear", "2026-12-18T10:00:01.000Z"), help])).end, ["sent", null, 1, 0]);
    // Another conversation's ALL CLEAR, a later check-in and a later heads-up end nothing.
    assert.deepEqual((await outcome([help, signal("clear-x", "all_clear", "2026-12-18T10:00:20.000Z", "another-thread")])).end, ["sent", null, 1, 0]);
    assert.deepEqual((await outcome([help, signal("ok-2", "check_in", "2026-12-18T10:00:20.000Z"), signal("hu-2", "heads_up", "2026-12-18T10:00:21.000Z")])).end, ["sent", null, 1, 0]);
    // Whatever cannot be read: the help request is sent.
    const withClear = [help, signal("clear-2", "all_clear", "2026-12-18T10:00:20.000Z")];
    assert.deepEqual((await outcome(withClear, { laterUnreadable: true })).end, ["sent", null, 1, 0], "newer rows unreadable");
    assert.deepEqual((await outcome(withClear, { ownUnreadable: true })).end, ["sent", null, 1, 0], "its own message unreadable");
    assert.deepEqual((await outcome(withClear, {}, null)).end, ["sent", null, 1, 0], "the notice names no message");
    // With the rule off nothing ends.
    _setTestEndWhenNoLongerTrue(false);
    assert.deepEqual((await outcome(withClear)).end, ["sent", null, 1, 0]);
  });

  it("I: a waiting ALL CLEAR is not delivered after a newer help request; when the order cannot be read it waits and is not sent blind", async () => {
    // Reproduced in the review: the ALL CLEAR was held for 300 s, a new help request was
    // delivered meanwhile, and "posted ALL CLEAR" arrived last.
    const { HELP_REQUEST_SINCE } = await import("../lib/pushRetrySafety.js");
    const clear = signal("clear-1", "all_clear", "2026-12-18T10:00:05.000Z");
    const outcome = async (rows: Array<ReturnType<typeof signal> | Record<string, unknown>>, o: Parameters<typeof conversation>[1] = {}, messageId: string | null = "clear-1") => {
      const run = life([], { fake: { notice: threadNotice("telegraph.safety_all_clear", messageId), tables: conversation(rows as never, o).tables }, noticeId: NOTIF_ID, data: CLEAR });
      await run.run(60);
      return [run.item.status, run.item.last_error ?? null, run.sends.length, run.alarms.length, run.item.attempt_count];
    };
    assert.deepEqual(await outcome([clear]), ["sent", null, 1, 0, 2]);
    assert.deepEqual(await outcome([signal("help-0", "need_help", "2026-12-18T10:00:01.000Z"), clear]), ["sent", null, 1, 0, 2], "the request it answers is older");
    assert.deepEqual(await outcome([clear, signal("help-2", "need_help", "2026-12-18T10:00:30.000Z")]), ["failed", HELP_REQUEST_SINCE, 0, 0, 1]);
    // A "need help" sent as a quick state raises the same mode.
    const quick = { id: "quick-2", thread_id: THREAD, sender_id: "someone", created_at: "2026-12-18T10:00:30.000Z", deleted_at: null, msg_type: "coordination", subtype: "need_help",
      body: JSON.stringify({ kind: "COORDINATION", envelopeVersion: "1", payload: { state: "NEED_HELP" } }) };
    assert.equal((await outcome([clear, quick]))[1], HELP_REQUEST_SINCE);
    assert.deepEqual(await outcome([clear, signal("ok-2", "check_in", "2026-12-18T10:00:30.000Z")]), ["sent", null, 1, 0, 2], "a check-in raises nothing");
    for (const o of [{ laterUnreadable: true }, { ownUnreadable: true }]) {
      assert.deepEqual(await outcome([clear], o), ["queued", "could not check the notice, its audience or the device registry; nothing sent", 0, 0, 1], JSON.stringify(o));
    }
    assert.deepEqual((await outcome([clear], {}, null)).slice(0, 3), ["queued", "could not check the notice, its audience or the device registry; nothing sent", 0], "no message named: not sent blind");
  });

  it("an ordinary conversation notice is not retried to somebody who left or muted the conversation since; a safety-mode one ignores the mute", async () => {
    const { LEFT_CONVERSATION, MUTED_CONVERSATION, THREAD_MESSAGE_SOURCES } = await import("../lib/pushRetrySafety.js");
    const { MESSAGE_NOTIFICATION_SOURCE, SAFETY_MESSAGE_NOTIFICATION_SOURCE } = await import("../services/telegraph/messageNotifications.js");
    assert.ok(THREAD_MESSAGE_SOURCES.includes(MESSAGE_NOTIFICATION_SOURCE) && THREAD_MESSAGE_SOURCES.includes(SAFETY_MESSAGE_NOTIFICATION_SOURCE));
    const MESSAGE = { category: "message", eventType: "telegraph.message", priority: "normal" };
    const member = (over: Record<string, unknown> = {}) => [{ user_id: USER_ID, muted_at: null, notification_level: "all", muted_until: null, archived_at: null, ...over }];
    const outcome = async (rows: unknown, source = "thread", cause = "MESSAGE") => {
      const notice = { id: NOTIF_ID, user_id: USER_ID, event_type: "telegraph.message", category: "message", priority: "normal", source_type: source, source_id: THREAD, dismissed_at: null, expires_at: null, metadata: { cause } };
      const run = life([], { fake: { notice, tables: { message_thread_members: () => rows } }, noticeId: NOTIF_ID, data: MESSAGE });
      withPreferences(run, { prefs: { push_enabled: true } });
      await run.run(30);
      return [run.item.status, run.item.last_error ?? null, run.sends.length, run.item.attempt_count];
    };
    assert.deepEqual(await outcome(member()), ["sent", null, 1, 2]);
    assert.deepEqual(await outcome([]), ["failed", LEFT_CONVERSATION, 0, 1]);
    assert.deepEqual(await outcome(member({ muted_at: "2026-12-18T10:00:02.000Z", notification_level: "muted" })), ["failed", MUTED_CONVERSATION, 0, 1]);
    assert.deepEqual(await outcome(member({ muted_until: "2999-01-01T00:00:00.000Z" })), ["failed", MUTED_CONVERSATION, 0, 1], "muted for a while");
    assert.deepEqual(await outcome(member({ notification_level: "mentions" })), ["failed", MUTED_CONVERSATION, 0, 1], "mentions only");
    assert.deepEqual((await outcome(null)).slice(0, 3), ["queued", "could not check the notice, its audience or the device registry; nothing sent", 0], "an unreadable choice is not consent");
    // The requester's own messages while help is requested are filed under SAFETY: a mute does not stop them, leaving does.
    assert.deepEqual(await outcome(member({ muted_at: "2026-12-18T10:00:02.000Z", notification_level: "muted" }), "thread_safety", "SAFETY"), ["sent", null, 1, 2]);
    assert.deepEqual(await outcome([], "thread_safety", "SAFETY"), ["failed", LEFT_CONVERSATION, 0, 1]);
    // Any other notice is not asked about a conversation at all.
    assert.deepEqual(await outcome([], "trip", "MESSAGE"), ["sent", null, 1, 2]);
  });

  // The first dispatch's gate, read again (decision E). The stand-in serves the gate's own tables.
  function withGate(run: ReturnType<typeof life>, o: { quiet?: boolean; mutedTopics?: string[]; categoryBlocked?: boolean; blocks?: unknown; blocksError?: boolean; flagsError?: boolean } = {}) {
    const from = run.db.from;
    const reads: string[] = [];
    (run.db as { from: unknown }).from = (table: string) => {
      const answer = (data: unknown, error: unknown = null) => {
        const chain: Record<string, unknown> = {
          select: () => chain, eq: (col: string, v: unknown) => { if (col === "flag") flag = String(v); return chain; }, or: () => chain, in: () => chain, limit: () => chain, insert: () => { reads.push(`insert:${table}`); return chain; },
          maybeSingle: async () => resolved(), then: (ok: (v: unknown) => unknown) => Promise.resolve(resolved()).then(ok),
        };
        let flag = "";
        const resolved = () => (typeof data === "function" ? (data as (f: string) => unknown)(flag) : { data, error });
        return chain;
      };
      if (table === "compass_user_preferences") { reads.push(table); return answer({ compass_enabled: true, muted_topics: o.mutedTopics ?? [] }); }
      if (table === "notification_preferences") { reads.push(table); return answer({ push_enabled: true, timezone: "UTC", quiet_hours_enabled: o.quiet === true, quiet_start: "00:00", quiet_end: "23:59" }); }
      if (table === "notification_category_preferences") return answer([]);
      if (table === "compass_notification_decisions") return answer(null);
      if (table === "blocks") { reads.push(table); return answer(o.blocksError ? null : o.blocks ?? [], o.blocksError ? { message: "blocks unreadable" } : null); }
      if (table === "user_account_states") return answer([]);
      if (table === "feature_flags") {
        const real = from(table) as Record<string, (...a: unknown[]) => unknown>;
        return answer((flag: string) => flag.startsWith("COMPASS_")
          ? (reads.push(flag), o.flagsError ? { data: null, error: { message: "flags unreadable" } } : { data: { enabled: o.categoryBlocked === true }, error: null })
          : (real.select!() as Record<string, (...a: unknown[]) => unknown>).eq!("flag", flag) && { data: { enabled: flag !== "notification_shared_allowance_enabled" }, error: null });
      }
      return from(table);
    };
    return reads;
  }
  const routedNotice = (over: Record<string, unknown> = {}) => ({ id: NOTIF_ID, user_id: USER_ID, category: "admin", event_type: "admin.account_notice", priority: "urgent", source_type: null, source_id: null, dismissed_at: null, expires_at: null, metadata: {}, ...over });
  const ADMIN = { category: "admin", eventType: "admin.account_notice", priority: "urgent", notificationId: NOTIF_ID };

  it("E: the first dispatch's gate is asked again before a retry: quiet hours, a blocked sender, a category blocked for everyone; nothing is recorded", async () => {
    // Reproduced in the review: an admin notice is exempt from the preference filter, the first
    // dispatch suppressed it in quiet hours ("quiet_hours_active"), and the retry sent it.
    const { GATE_QUIET_NOW, GATE_SENDER_BLOCKED, GATE_REFUSES_NOW } = await import("../lib/pushRetrySafety.js");
    const outcome = async (gate: Parameters<typeof withGate>[1], data: Record<string, unknown> = ADMIN, notice = routedNotice()) => {
      const run = life([], { fake: { notice }, noticeId: NOTIF_ID, data });
      const reads = withGate(run, gate);
      await run.run(30);
      return { end: [run.item.status, run.item.last_error ?? null, run.sends.length, run.alarms.length, run.item.attempt_count], reads };
    };
    const open = await outcome({});
    assert.deepEqual(open.end, ["sent", null, 1, 0, 2]);
    assert.ok(open.reads.includes("compass_user_preferences"), "the gate did run");
    assert.ok(!open.reads.some((r) => r.startsWith("insert:")), "read-only: no decision record is written for a retry");
    assert.deepEqual((await outcome({ quiet: true })).end, ["failed", GATE_QUIET_NOW, 0, 0, 1]);
    assert.deepEqual((await outcome({ categoryBlocked: true })).end, ["failed", GATE_REFUSES_NOW, 0, 0, 1]);
    const SENDER = "dd000000-0009-0009-0009-000000000009";
    assert.deepEqual((await outcome({ blocks: [{ blocker_id: USER_ID }] }, { ...ADMIN, senderId: SENDER })).end, ["failed", GATE_SENDER_BLOCKED, 0, 0, 1]);
    // A block state that cannot be read: nothing is sent and no attempt is used.
    assert.deepEqual((await outcome({ blocksError: true }, { ...ADMIN, senderId: SENDER })).end.slice(0, 3), ["queued", "could not check the notice, its audience or the device registry; nothing sent", 0]);
    // The exemption is the first dispatch's own: a Safe Return alert is sent in quiet hours.
    const alert = await outcome({ quiet: true }, { ...MISSED, notificationId: NOTIF_ID }, routedNotice({ category: "safe_return", event_type: "safe_return.missed" }));
    assert.deepEqual(alert.end, ["sent", null, 1, 0, 2]);
    // The gate goes by the notice's own category and event, not by what metadata put in the data.
    const relabelled = await outcome({ quiet: true }, { ...ADMIN, category: "safe_return", eventType: "telegraph.sos" });
    assert.deepEqual(relabelled.end, ["failed", GATE_QUIET_NOW, 0, 0, 1]);
    const blockAsked = await outcome({ categoryBlocked: true }, { ...ADMIN, category: "best_video" });
    assert.deepEqual([blockAsked.end[1], blockAsked.reads.filter((r) => r.startsWith("COMPASS_"))], [GATE_REFUSES_NOW, ["COMPASS_ADMIN_SAFETY_BLOCK"]], "the block asked about is the notice's category");
    // A push that never went through the gate (no notice id in its data) is not put through it now.
    const direct = life([], { data: { type: "event_updated" } });
    const directReads = withGate(direct, { quiet: true });
    _setTestPushStillWanted(async () => true);
    await direct.run(30);
    _setTestPushStillWanted(null);
    assert.deepEqual([direct.item.status, direct.sends.length, directReads.includes("compass_user_preferences")], ["sent", 1, false]);
  });

  it("E: the preference check goes by the notice's own category and priority, not by the copies metadata can overwrite", async () => {
    // Reproduced in the review: metadata.category 'best_video' on a passport notice; the person
    // had muted passport, and the retry was still sent.
    const muted = { prefs: { push_enabled: true }, categories: [{ category: "passport", push_enabled: false, in_app_enabled: true }] };
    const data = { category: "best_video", eventType: "passport.featured", priority: "normal", notificationId: NOTIF_ID };
    const byNotice = life([], { fake: { notice: routedNotice({ category: "passport", event_type: "passport.featured", priority: "normal" }) }, noticeId: NOTIF_ID, data });
    withPreferences(byNotice, muted);
    _setTestRetryGate(async () => null);
    await byNotice.run(30);
    assert.deepEqual([byNotice.item.status, byNotice.item.last_error, byNotice.sends.length], ["failed", PUSH_NOT_WANTED_NOW, 0]);
    // The notice is gone from the row (deleted): what the router stored with the retry decides.
    const byMarks = life([], { data: { ...data, notificationId: undefined }, marks: { noticeCategory: "passport", noticePriority: "normal" } });
    withPreferences(byMarks, muted);
    await byMarks.run(30);
    assert.deepEqual([byMarks.item.status, byMarks.item.last_error, byMarks.sends.length], ["failed", PUSH_NOT_WANTED_NOW, 0]);
    // A producer cannot make an ordinary notice urgent through its metadata either.
    const loud = life([], { fake: { notice: routedNotice({ category: "passport", event_type: "passport.featured", priority: "normal" }) }, noticeId: NOTIF_ID, data: { ...data, category: "admin", priority: "urgent" } });
    withPreferences(loud, muted);
    await loud.run(30);
    _setTestRetryGate(null);
    assert.deepEqual([loud.item.status, loud.sends.length], ["failed", 0]);
  });

  it("E: a push about an event that was sent without a notice reads the event again before a retry", async () => {
    const { EVENT_NO_LONGER_STANDS } = await import("../lib/pushRetrySafety.js");
    const EVENT = "ee000000-0001-0001-0001-000000000001";
    const { OFFER_NO_LONGER_STANDS } = await import("../lib/pushRetrySafety.js");
    const HOUR = 3_600_000;
    // `offer`: the recipient's waitlist row. Default: an offer that still runs. null: no row. "none": a row without an offer.
    const HOST = "ee000000-0002-0002-0002-000000000002";
    let blocks: Record<string, string>[] | null = [], circle: string[] | null = null; // the host's blocks (null: unreadable); the members, when the event is for a circle
    const outcome = async (type: string, state: string | null, error = false, offer: number | null | "none" = HOUR, offerError = false) => {
      const asked: unknown[] = [];
      const offerAsked: unknown[] = [];
      const run = life([], { data: { type, eventId: EVENT }, marks: { body: "You have 24 hours to accept." }, fake: { tables: {
        events: (q) => { asked.push(q.eq.id); return state ? { state, id: EVENT, host_id: HOST, visibility: circle ? "circle" : "public", circle_id: circle ? HOST : null, trip_id: null } : null; },
        blocks: () => blocks, circle_memberships: () => (circle ?? []).map((other_id) => ({ user_id: HOST, other_id })),
        event_waitlist: (q) => { offerAsked.push([q.eq.event_id, q.eq.user_id]); return offer === null ? null : { offer_expires_at: offer === "none" ? null : new Date(Date.parse(QUEUED_AT) + offer).toISOString() }; },
      }, ...(error || offerError || !blocks ? { tableErrors: { [error ? "events" : offerError ? "event_waitlist" : "blocks"]: { message: "read timed out" } } } : {}) } });
      (outcome as { offerAsked?: unknown[] }).offerAsked = offerAsked;
      withPreferences(run, { prefs: { push_enabled: true } });
      await run.run(30);
      if (run.sends.length) assert.equal(run.sends[0].payload.body, type === "event_waitlist_offer"
        ? "You're next on the waitlist. Open the event to check the deadline and accept."
        : "You have 24 hours to accept.", "only the delayed offer loses its stale deadline");
      return [run.item.status, run.item.last_error ?? null, run.sends.length, run.item.attempt_count, asked[0] ?? null];
    };
    for (const type of ["event_updated", "review_prompt", "event_waitlist_offer"]) {
      assert.deepEqual(await outcome(type, "open"), ["sent", null, 1, 2, EVENT], type);
      assert.deepEqual(await outcome(type, "cancelled"), ["failed", EVENT_NO_LONGER_STANDS, 0, 1, EVENT], type);
      assert.deepEqual(await outcome(type, null), ["failed", EVENT_NO_LONGER_STANDS, 0, 1, EVENT], `${type}, event gone`);
    }
    assert.deepEqual(await outcome("event_cancelled", "cancelled"), ["sent", null, 1, 2, EVENT]);
    assert.deepEqual(await outcome("event_cancelled", "open"), ["failed", EVENT_NO_LONGER_STANDS, 0, 1, EVENT], "the cancellation was taken back");
    assert.deepEqual((await outcome("event_updated", "open", true)).slice(0, 3), ["queued", "could not check the notice, its audience or the device registry; nothing sent", 0]);
    assert.deepEqual(await outcome("something_else", "cancelled"), ["sent", null, 1, 2, null], "only the event pushes ask");
    // D33-3: the offer itself is read for "a spot opened up", for this recipient and event.
    assert.deepEqual(await outcome("event_waitlist_offer", "open", false, null), ["failed", OFFER_NO_LONGER_STANDS, 0, 1, EVENT], "accepted or left: no row");
    assert.deepEqual((outcome as { offerAsked?: unknown[] }).offerAsked, [[EVENT, USER_ID]]);
    assert.deepEqual(await outcome("event_waitlist_offer", "open", false, "none"), ["failed", OFFER_NO_LONGER_STANDS, 0, 1, EVENT], "back on the waitlist without an offer");
    assert.deepEqual(await outcome("event_waitlist_offer", "open", false, -HOUR), ["failed", OFFER_NO_LONGER_STANDS, 0, 1, EVENT], "run out");
    assert.deepEqual((await outcome("event_waitlist_offer", "open", false, HOUR, true)).slice(0, 3), ["queued", "could not check the notice, its audience or the device registry; nothing sent", 0], "unreadable: kept");
    await outcome("event_updated", "open");
    assert.deepEqual((outcome as { offerAsked?: unknown[] }).offerAsked, [], "the other event pushes do not ask for an offer");
    // a guest who is across a block with the host now, or out of the event's circle, is not told by a late retry either.
    const { GATE_SENDER_BLOCKED } = await import("../lib/pushRetrySafety.js");
    for (const [type, state] of [["event_updated", "open"], ["event_update", "open"], ["event_cancelled", "cancelled"], ["event_postponed", "draft"], ["event_review_prompt", "completed"], ["event_waitlist_offer", "open"], ["event_invite", "open"], ["event_request_decision", "open"]] as const) {
      assert.deepEqual(await outcome(type, state), ["sent", null, 1, 2, EVENT], `${type}, control`);
      for (const [blocker_id, blocked_id] of [[HOST, USER_ID], [USER_ID, HOST]] as const) {
        blocks = [{ blocker_id, blocked_id }];
        assert.deepEqual(await outcome(type, state), ["failed", GATE_SENDER_BLOCKED, 0, 1, EVENT], type);
      }
      blocks = null;
      assert.deepEqual((await outcome(type, state)).slice(0, 3), ["queued", "could not check the notice, its audience or the device registry; nothing sent", 0], `${type}, unreadable`);
      blocks = [];
      circle = [USER_ID];
      assert.equal((await outcome(type, state))[0], "sent", `${type}, in the circle`);
      circle = [];
      assert.deepEqual(await outcome(type, state), ["failed", GATE_SENDER_BLOCKED, 0, 1, EVENT], `${type}, out of the circle`);
      circle = null;
    }
    // D33-8: an offer can be accepted only while the event takes people.
    for (const state of ["full", "waitlist"]) assert.deepEqual(await outcome("event_waitlist_offer", state), ["sent", null, 1, 2, EVENT], state);
    for (const state of ["postponed", "completed", "draft"]) assert.deepEqual(await outcome("event_waitlist_offer", state), ["failed", EVENT_NO_LONGER_STANDS, 0, 1, EVENT], state);
    assert.deepEqual(await outcome("event_updated", "postponed"), ["sent", null, 1, 2, EVENT], "the other event pushes are as before");
    // D33-9: nor once the event has started.
    const { offerEventStands } = await import("../lib/pushRetrySafety.js");
    const at = Date.parse(QUEUED_AT);
    assert.deepEqual([
      offerEventStands({ state: "open", starts_at: null }, at), offerEventStands({ state: "open", starts_at: new Date(at + 60_000).toISOString() }, at),
      offerEventStands({ state: "open", starts_at: new Date(at - 60_000).toISOString() }, at), offerEventStands({ state: "open", starts_at: "not a time" }, at),
      offerEventStands({ state: "cancelled", starts_at: null }, at), offerEventStands({ state: "draft" }, at), offerEventStands({ state: "completed" }, at), offerEventStands(null, at),
    ], [true, true, false, false, false, false, false, false]);
    // D33-5: the offer push now names its category and event type; neither changes how long it lives.
    const { pushLifetimeMs } = await import("../lib/pushRetryQueue.js");
    const { OFFER_PUSH_ABOUT } = await import("../lib/eventOfferPush.js");
    const offer = { title: "A spot opened up!", body: "x", data: { type: "event_waitlist_offer", eventId: EVENT } };
    assert.equal(pushLifetimeMs({ ...offer, data: { ...offer.data, category: OFFER_PUSH_ABOUT.category } } as never, false, OFFER_PUSH_ABOUT.eventType), pushLifetimeMs(offer as never, false));
  });

  it("the safety class is decided in one place, from the band or the category, and the stored answer wins over the push's data", async () => {
    const { retryClassFor } = await import("../lib/push.js");
    const { TEMPLATES } = await import("../services/notifications/NotificationTemplateService.js");
    const { bandFor } = await import("../domain/telegraph/policies/attentionLadder.js");
    const p0 = TEMPLATES.filter((t) => bandFor(t.eventType) === "P0_SAFETY");
    assert.ok(p0.length >= 6, "the ladder's safety band is not empty");
    for (const t of p0) {
      assert.equal(retryClassFor({ category: t.category, eventType: t.eventType }), "safety", t.eventType);
      // Whatever category such an event is filed under: a Buddy safety alert to administrators is `admin`.
      assert.equal(retryClassFor({ category: "admin", eventType: t.eventType }), "safety", `${t.eventType} filed under admin`);
    }
    assert.equal(retryClassFor({ category: "admin", eventType: "admin.account_notice" }), "other");
    assert.equal(retryClassFor({ category: "booking", eventType: "rent_buddy.dispute_opened" }), "other");
    assert.equal(retryClassFor({ category: "trip", eventType: "layover.return.leave_now" }), "other", "layover warnings keep the ordinary rules");
    assert.equal(retryClassFor({ category: "safety", eventType: "anything" }), "safety");

    // Stored with the row by the first dispatch, from the notice's own fields.
    const client = makeFakeClient([]);
    await new PushRetryQueue(client as never).enqueue({
      notificationId: NOTIF_ID, userId: USER_ID, tokens: [PUSH_TOKEN], deliveryAttemptId: null,
      payload: { ...BASE_PAYLOAD, data: { category: "best_video", eventType: "flight_delay", priority: "low" } },
      category: "admin", eventType: p0[0]!.eventType, priority: "urgent",
    });
    const stored = client.insertedRows["push_retry_queue"]![0]!.payload as Record<string, unknown>;
    assert.deepEqual([stored.retryClass, stored.eventKind, stored.noticeCategory, stored.noticePriority], ["safety", p0[0]!.eventType, "admin", "urgent"]);
    assert.equal(pushRetryClass(stored as never), "safety");
    assert.equal(pushRetryClass({ ...BASE_PAYLOAD, data: { category: "safe_return" }, retryClass: "other" } as never), "other");
    assert.equal(pushRetryClass({ ...BASE_PAYLOAD, data: { category: "admin", eventType: p0[0]!.eventType } }), "safety", "a row stored before the class was: decided from its data");

    // Such a row gets the safety rules: sent again after a lost reply, and the alarm when it is lost.
    const again = life([LOST], { data: { category: "admin", eventType: "rent_buddy.safety_alert_open", priority: "urgent" }, marks: { retryClass: "safety" } });
    await again.run(600);
    assert.deepEqual([again.item.status, again.sends.length], ["sent", 2]);
    const refused = life([R403], { data: { category: "admin", eventType: "rent_buddy.safety_alert_open", priority: "urgent" }, marks: { retryClass: "safety" } });
    await refused.run(5);
    assert.deepEqual([refused.item.status, refused.alarms.length], ["failed", 1]);
    // None of the marks travels to the provider.
    assert.deepEqual(Object.keys(again.sends[0]!.payload).filter((k) => ["retryClass", "eventKind", "noticeCategory", "noticePriority", "alarmOwed"].includes(k)), []);
  });

  it("a lost safety push records that its alarm is owed in the final write itself, and a later pass reports what a dead worker left", async () => {
    // Reproduced in the review: the worker died between the final queue write and the attempt
    // write. The row was failed, the attempt pending for ever, and no alarm came.
    const lostNow = life([R403]);
    await lostNow.run(5);
    const final = lostNow.db.updateCalls.find((c) => c.table === "push_retry_queue" && c.patch.status === "failed")!;
    assert.equal((final.patch.payload as { alarmOwed?: boolean }).alarmOwed, true, "written with the end of the row, in one statement");
    const cleared = lostNow.db.updateCalls.filter((c) => c.table === "push_retry_queue" && c.filters["payload->>alarmOwed"] === "true");
    assert.deepEqual([lostNow.alarms.length, cleared.map((c) => [c.filters.status, (c.patch.payload as { alarmOwed?: boolean }).alarmOwed])], [1, [["failed", undefined]]], "raised once, and then the mark is taken off the final row");
    // Nothing else owes an alarm: a delivered push, a deliberate end, an ordinary push.
    const dismissed = life([], { fake: { notice: { id: NOTIF_ID, user_id: USER_ID, dismissed_at: "2026-12-18T10:00:00.000Z", expires_at: null } }, noticeId: NOTIF_ID });
    await dismissed.run(5);
    const ordinary = life([R403], { data: ORDINARY });
    await ordinary.run(5);
    for (const run of [dismissed, ordinary]) {
      assert.ok(!run.db.updateCalls.some((c) => c.table === "push_retry_queue" && (c.patch.payload as { alarmOwed?: boolean } | undefined)?.alarmOwed), "no mark");
    }

    // What the dead worker left: a final row with the mark, and its attempt still pending.
    const left = (updatedSecondsAgo: number, fake: FakeClientOpts = {}) => {
      const run = life([], { fake });
      Object.assign(run.item, {
        status: "failed", last_error: "push provider refused the request (HTTP 403)", attempt_count: 2, claim_nonce: "dead-worker",
        updated_at: new Date(Date.parse(QUEUED_AT) - updatedSecondsAgo * 1_000).toISOString(),
        payload: { ...(run.item.payload as object), alarmOwed: true },
      });
      return run;
    };
    const attempts = (run: ReturnType<typeof life>) => run.db.updateCalls.filter((c) => c.table === "notification_delivery_attempts" && c.filters.status === "pending").map((c) => [c.patch.status, c.patch.error_message, c.filters.status]);
    const found = left(120);
    await new PushRetryQueue(found.db as never).processQueue();
    assert.deepEqual([found.alarms.length, found.alarms[0]!.outcome, found.sends.length], [1, "undelivered", 0]);
    assert.match(found.alarmTexts[0]!, /ALARM .* a later pass does/);
    assert.deepEqual(attempts(found), [["failed", "push provider refused the request (HTTP 403)", "pending"]], "only an attempt that is still pending is written");
    // And a second write for an attempt the first dispatch stored with an interim text (its filter is checked against PostgreSQL in K7).
    assert.equal(found.db.updateCalls.filter((c) => c.table === "notification_delivery_attempts" && c.filters.status !== "pending").length, 1);
    assert.equal((found.item.payload as { alarmOwed?: boolean }).alarmOwed, undefined);
    // The attempt reads as a lost safety alert, as the one a living worker writes does (decision J's record).
    assert.deepEqual(found.db.updateCalls.filter((c) => c.table === "notification_delivery_attempts").map((c) => (c.patch.metadata as { operationalFailure?: boolean }).operationalFailure), [true, true]); // the pending write and the interim one
    await new PushRetryQueue(found.db as never).processQueue();
    assert.equal(found.alarms.length, 1, "reported once");

    // A reply can disappear after the clear commits. A failed write instead
    // leaves the mark in place for a later pass.
    for (const alarmClearFault of ["drop", "reply", "throw"] as const) {
      const replay = left(120, { alarmClearFault });
      const queue = new PushRetryQueue(replay.db as never);
      await queue.processQueue();
      // Independent tests of 2026-12-22, N1: the alarm is raised before the mark is taken off, so also when that write is not stored.
      assert.equal(replay.alarms.length, 1, alarmClearFault);
      // Not stored: the mark stays, and inside two minutes the row is still the first pass's. Stored: the mark is off.
      assert.equal((replay.item.payload as { alarmOwed?: boolean }).alarmOwed, alarmClearFault === "drop" ? true : undefined, alarmClearFault);
      await queue.processQueue();
      assert.deepEqual([replay.alarms.length, attempts(replay).length, replay.sends.length], [1, 1, 0], alarmClearFault);
    }
    // The write that takes the row for this pass, with the same faults: no usable answer raises the alarm (twice is the safe side).
    for (const alarmTakeFault of ["drop", "reply", "throw"] as const) {
      const replay = left(120, { alarmTakeFault });
      const queue = new PushRetryQueue(replay.db as never);
      await queue.processQueue();
      assert.deepEqual([replay.alarms.length, (replay.item.payload as { alarmOwed?: boolean }).alarmOwed], [1, undefined], alarmTakeFault);
      await queue.processQueue();
      assert.equal(replay.alarms.length, 1, alarmTakeFault);
    }

    // Inside the grace time the row belongs to a worker that is still finishing.
    const fresh = left(10);
    await new PushRetryQueue(fresh.db as never).processQueue();
    assert.equal(fresh.alarms.length, 0);
    // An alarm is not a send: it is reported with push switched off, and while the switch cannot be read.
    for (const fake of [{ pushEnabled: false }, { pushSwitchUnreadable: true }]) {
      const off = left(120, fake);
      await new PushRetryQueue(off.db as never).processQueue();
      assert.deepEqual([off.alarms.length, off.sends.length], [1, 0], JSON.stringify(fake));
    }
    // Two workers on one such row: one alarm.
    const shared = left(120);
    await Promise.all([new PushRetryQueue(shared.db as never).processQueue(), new PushRetryQueue(shared.db as never).processQueue()]);
    assert.equal(shared.alarms.length, 1);
    // A row whose outcome was unknown says so.
    const unknown = left(120);
    (unknown.item.payload as Record<string, unknown>).asked = true;
    await new PushRetryQueue(unknown.db as never).processQueue();
    assert.equal(unknown.alarms[0]!.outcome, "unknown");
  });

  it("a put-back write that fails is made once more, so the wait the provider asked for is kept", async () => {
    // Reproduced in the review: the provider asked for 600 s, the put-back failed once, stale
    // recovery made the row due, and the safety push was sent again after 131 s.
    const R429_WAIT = { sent: 0, errors: [], retryable: true, refusedStatus: 429, retryAfterMs: 600_000 };
    const kept = life([R429_WAIT], { fake: { dropPutBacks: 1 } });
    await kept.run(5);
    assert.deepEqual([kept.item.status, Date.parse(String(kept.item.next_retry_at)) - Date.parse(QUEUED_AT)], ["queued", 600_000]);
    // Both writes lost: the row stays claimed and stale recovery takes it (the wait is then lost; the README says so).
    const twice = life([R429_WAIT], { fake: { dropPutBacks: 2 } });
    await twice.run(5);
    assert.equal(twice.item.status, "processing");
  });

  it("an unreadable device registry uses no attempt for an ordinary push either; its lifetime ends the wait", async () => {
    // Reproduced in the review: two failed reads within 25 s ended an ordinary push as failed after one request.
    const state = { failing: true };
    const unreadable = (run: ReturnType<typeof life>) => {
      const from = run.db.from;
      (run.db as { from: unknown }).from = (table: string) => {
        if (!state.failing || (table !== "notification_devices" && table !== "profiles")) return from(table);
        const reply = { data: null, error: { message: "registry unreadable" }, count: null };
        const chain: Record<string, unknown> = { select: () => chain, in: () => chain, eq: () => chain, maybeSingle: async () => reply, then: (ok: (v: unknown) => unknown) => Promise.resolve(reply).then(ok) };
        return chain;
      };
      return run;
    };
    const run = unreadable(life([], { data: ORDINARY }));
    await run.run(120);
    assert.deepEqual([run.item.status, run.item.attempt_count, run.sends.length], ["queued", 1, 0]);
    state.failing = false;
    await run.run(600);
    assert.deepEqual([run.item.status, run.item.attempt_count, run.sends.length], ["sent", 2, 1]);
    // Unreadable for longer than the push is useful: ended as too old, not as "no destination".
    state.failing = true;
    const stale = unreadable(life([], { data: ORDINARY }));
    stale.item.created_at = new Date(Date.parse(QUEUED_AT) - 2 * 3_600_000).toISOString();
    await stale.run(5);
    assert.deepEqual([stale.item.status, stale.item.last_error, stale.sends.length], ["failed", "queued too long ago to be worth sending", 0]);
    void SINGLE_ATTEMPT;
  });

  it("a started claim left by a dead first dispatch is finished by the worker: sent when nothing was recorded, ended unsent when the outcome was", async () => {
    const { FIRST_DISPATCH_RECORDED } = await import("../lib/pushRetryQueue.js");
    const left = (recorded: unknown, fake: FakeClientOpts = {}, replies: unknown[] = []) => {
      const asked: Array<Record<string, unknown>> = [];
      const run = life(replies as never, { noticeId: NOTIF_ID, marks: { firstDispatch: true, asked: true, retryClass: "safety" },
        fake: { notice: { id: NOTIF_ID, user_id: USER_ID, dismissed_at: null, expires_at: null }, tables: { notification_delivery_attempts: (q) => { asked.push(q.eq); return recorded; } }, ...fake } });
      run.item.delivery_attempt_id = null; // a started claim has no attempt of its own
      return Object.assign(run, { asked });
    };
    const attemptInserts = (run: ReturnType<typeof life>) => (run.db.insertedRows["notification_delivery_attempts"] ?? []) as Array<Record<string, any>>;
    // Nothing recorded: the dispatch died before or during its request. Sent, and the record is written now.
    const none = left([]);
    await none.run(5);
    assert.deepEqual([none.item.status, none.sends.length, none.alarms.length], ["sent", 1, 0]);
    assert.deepEqual(none.asked[0], { notification_id: NOTIF_ID, channel: "push" });
    assert.deepEqual(attemptInserts(none).map((a) => [a.notification_id, a.user_id, a.channel, a.status, a.metadata.firstDispatchDied]), [[NOTIF_ID, USER_ID, "push", "sent", true]]);
    assert.ok(!("firstDispatch" in none.sends[0]!.payload), "the mark does not travel to the provider");
    // A pending attempt is the dead dispatch's own: it gets the result, and no second record is written.
    const pending = left([{ id: "attempt-of-the-dispatch", status: "pending" }]);
    await pending.run(5);
    assert.deepEqual([pending.item.status, pending.sends.length, attemptInserts(pending).length], ["sent", 1, 0]);
    assert.deepEqual(pending.db.updateCalls.filter((c) => c.table === "notification_delivery_attempts").map((c) => [c.filters.id, c.patch.status]), [["attempt-of-the-dispatch", "sent"]]);
    // An outcome was recorded: only the claim's removal was lost. Nothing is sent, and there is no alarm.
    for (const status of ["sent", "failed", "accepted_unconfirmed", "suppressed"]) {
      const done = left([{ id: "a", status }]);
      await done.run(5);
      assert.deepEqual([done.item.status, done.item.last_error, done.sends.length, done.alarms.length, attemptInserts(done).length, done.item.attempt_count],
        ["failed", FIRST_DISPATCH_RECORDED, 0, 0, 0, 1], status);
      assert.equal(done.db.updateCalls.filter((c) => c.table === "notification_delivery_attempts").length, 0, "the recorded attempt is left as it is");
    }
    // The record cannot be read: a safety push that may have reached nobody is sent.
    const unread = left(null, { tableErrors: { notification_delivery_attempts: { message: "read timed out" } } });
    await unread.run(5);
    assert.deepEqual([unread.item.status, unread.sends.length], ["sent", 1]);
    // A claim that is lost for good raises the alarm like any lost safety push, and records why.
    const lost = left([], {}, [R403]);
    await lost.run(5);
    assert.deepEqual([lost.item.status, lost.alarms.length, attemptInserts(lost).map((a) => a.status)], ["failed", 1, ["failed"]]);
    // A row without the mark never asks.
    const plain = life([], {});
    const from = plain.db.from; let read = 0;
    (plain.db as { from: unknown }).from = (t: string) => { if (t === "notification_delivery_attempts") read++; return from(t); };
    await plain.run(5);
    assert.deepEqual([plain.item.status, read > 0 && (plain.db.insertedRows["notification_delivery_attempts"] ?? []).length], ["sent", 0]);
  });

  it("startFirstDispatch stores a claimed row, endFirstDispatch removes it under its nonce, and enqueue turns it into the retry in one write", async () => {
    const { FIRST_DISPATCH_STARTED } = await import("../lib/pushRetryQueue.js");
    const client = makeFakeClient([]);
    const queue = new PushRetryQueue(client as never);
    const about = { notificationId: NOTIF_ID, userId: USER_ID, tokens: [PUSH_TOKEN], payload: { ...BASE_PAYLOAD, data: { category: "safe_return" } }, eventType: "safe_return.missed", category: "safe_return", priority: "urgent" };
    const started = await queue.startFirstDispatch(about);
    const row = client.insertedRows["push_retry_queue"]![0]! as Record<string, any>;
    assert.ok(started && /^[0-9a-f-]{36}$/.test(started.nonce));
    assert.deepEqual([row.status, row.claim_nonce, row.attempt_count, row.last_error, row.delivery_attempt_id, row.notification_id], ["processing", started!.nonce, 1, FIRST_DISPATCH_STARTED, null, NOTIF_ID]);
    assert.deepEqual([row.payload.firstDispatch, row.payload.asked, row.payload.retryClass, row.payload.eventKind, row.payload.noticeCategory], [true, true, "safety", "safe_return.missed", "safe_return"]);
    // Turned into the retry: one update under the claim, no second row.
    assert.equal(await queue.enqueue({ ...about, deliveryAttemptId: "attempt-1", started, lastError: "transient failure on initial attempt" }), true);
    assert.equal(client.insertedRows["push_retry_queue"]!.length, 1, "no second row");
    const turned = client.updateCalls.filter((c) => c.table === "push_retry_queue").at(-1)!;
    assert.deepEqual([turned.filters.id, turned.filters.claim_nonce, turned.filters.status, turned.patch.status, turned.patch.delivery_attempt_id], [started!.id, started!.nonce, "processing", "queued", "attempt-1"]);
    assert.deepEqual([(turned.patch.payload as any).firstDispatch, (turned.patch.payload as any).asked, (turned.patch.payload as any).retryClass], [undefined, undefined, "safety"]);
    // Removed under its nonce and only while it is still the dispatch's own.
    await queue.endFirstDispatch(started!);
    assert.deepEqual([client.deleteCalls.at(-1)!.table, client.deleteCalls.at(-1)!.filters], ["push_retry_queue", { id: started!.id, claim_nonce: started!.nonce, status: "processing" }]);
  });

  it("F: the second final write can be the one that shows the database has no such status; the row still ends as failed, never as sent", async () => {
    // Reproduced in the review on a database without 4400: the first final write failed for
    // another reason, the second was refused by the check, and the safety push was sent again.
    const run = life([NO_TICKET]);
    const from = run.db.from;
    const tried: string[] = [];
    (run.db as { from: unknown }).from = (table: string) => {
      const b = from(table) as Record<string, (...a: unknown[]) => unknown>;
      const update = b.update!;
      b.update = (patch: unknown) => {
        if (table !== "push_retry_queue" || (patch as { status?: string }).status !== ACCEPTED_UNCONFIRMED) return update(patch);
        tried.push(tried.length === 0 ? "connection reset" : "23514");
        const error = tried.length === 1 ? { message: "connection reset" } : { code: "23514", message: "violates check constraint" };
        const chain: Record<string, unknown> = { eq: () => chain, select: async () => ({ data: null, error }) };
        return chain;
      };
      return b;
    };
    await run.run(3_000);
    assert.deepEqual([tried, run.item.status, run.item.last_error, run.sends.length], [["connection reset", "23514"], "failed", NO_STATUS_YET, 1]);
    assert.deepEqual(attemptWrites(run.db).map((p) => p.status), [ACCEPTED_UNCONFIRMED]);
  });
});

// ── Review of 77eb62e79: the place on a Safe Return retry follows the first dispatch's rule ──
describe("safeReturnAlertWithoutPlace — who may still be sent the place", () => {
  const T = "aaaaaaaa-1111-4111-8111-111111111111", R = "bbbbbbbb-2222-4222-8222-222222222222", TRIP = "cccccccc-3333-4333-8333-333333333333", OWNER = "dddddddd-4444-4444-8444-444444444444";
  interface World { onlyRecord?: boolean; contact?: boolean; contactMethod?: string; circleOff?: boolean; trip?: boolean; travellerOnTrip?: boolean; recipientOnTrip?: boolean; blocked?: boolean; fail?: string; subgroup?: boolean; inSubgroup?: boolean; foreignGroup?: boolean; host?: boolean; noPlan?: boolean; item?: Record<string, unknown> }
  /** Answers the reads the function makes, table by table. `fail` makes one table answer an error. */
  function world(w: World) {
    const from = (table: string) => {
      const eq: Record<string, unknown> = {};
      const answer = (): { data: unknown; error: unknown; count?: number } => {
        if (w.fail === table) return { data: null, error: { message: "db down" } };
        if (table === "safe_return_sessions") return { data: { user_id: T, trip_id: w.trip ? TRIP : null, subgroup_id: w.subgroup ? "ffffffff-6666-4666-8666-666666666666" : null, plan_item_id: w.noPlan ? null : "plan-1", trusted_circle_enabled: !w.circleOff, timer_end_at: "2026-12-18T10:00:00.000Z" }, error: null };
        if (table === "blocks") { const data = w.blocked ? [{ id: "b1", blocker_id: T, blocked_id: R }] : []; return { data, count: data.length, error: null }; }
        if (table === "safe_return_contacts") return { data: w.contact && (w.contactMethod ?? "in_app") === eq.contact_method ? [{ id: "c1" }] : [], error: null };
        if (table === "trip_subgroups") return { data: w.foreignGroup ? null : { id: eq.id }, error: null };
        if (table === "trip_subgroup_members") return { data: w.inSubgroup ? [{ user_id: R }] : [], error: null };
        if (table === "trips") return { data: { owner_id: w.host ? R : OWNER }, error: null };
        if (table === "trip_members") {
          if (!("user_id" in eq)) return { data: [{ user_id: T, permissions: {} }, { user_id: R, permissions: w.onlyRecord ? { access: "retained_record_only" } : {} }], error: null }; const on = eq.user_id === T ? w.travellerOnTrip : w.recipientOnTrip;
          return { data: { role: "member", status: on ? "accepted" : "left" }, error: null };
        }
        if (table === "profiles") return { data: { name: "Tess", display_name: "Tess", handle: "tess" }, error: null };
        if (table === "feature_flags") return { data: { enabled: false }, error: null }; // nobody shares private places
        if (table === "hidden_gems") return { data: [], error: null };
        if (table === "trip_plan_items") return { data: { id: "plan-1", trip_id: TRIP, creator_id: T, source_type: "manual", source_id: null, location_name: "Hotel Sun", location_is_private: false, privacy_scope: "trip", ...w.item }, error: null };
        return { data: null, error: null };
      };
      const b: Record<string, unknown> = new Proxy({}, { get(_t, prop) {
        if (prop === "then") return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => { const a = answer(); return Promise.resolve(table === "trip_plan_items" && !a.error ? { ...a, data: [a.data] } : a).then(res, rej); };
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
    assert.equal(await place({ ...onTrip, recipientOnTrip: false }), "hidden", "the crew member left after the first dispatch"); assert.equal(await place({ ...onTrip, onlyRecord: true }), "hidden", "the crew member has only the record of the trip now"); assert.equal(await place({ ...onTrip, onlyRecord: true, host: true }), "hidden", "the host too");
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

  it("while the blocks cannot be read, only a trusted contact is told that there was a plan", async () => {
    const { safeReturnAlertWithoutPlace } = await import("../services/safeReturn/SafeReturnNotificationService.js");
    const says = async (w: World) => /they had a plan, but we could not check its place/.test((await safeReturnAlertWithoutPlace(world(w), "eeeeeeee-5555-4555-8555-555555555555", R))!.body);
    const onTrip = { trip: true, travellerOnTrip: true, recipientOnTrip: true };
    assert.equal(await says({ contact: true, fail: "blocks" }), true);
    assert.equal(await says({ contact: true, fail: "blocks", noPlan: true }), false, "there was none");
    assert.equal(await says({ contact: true, fail: "blocks", item: { location_name: null } }), false, "the plan has no place");
    assert.equal(await says({ contact: true, fail: "blocks", item: { creator_id: OWNER, location_is_private: true } }), false, "a crewmate's private place, as in the first alert");
    assert.equal(await says({ contact: true, blocked: true }), false, "blocked");
    assert.equal(await says({ ...onTrip, fail: "blocks" }), false, "the trip's crew are never told of a plan");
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
    assert.equal(await place({ ...onTrip, foreignGroup: true }), "kept", "a group of another trip: the whole crew was told");
    assert.equal(await place({ ...onTrip, foreignGroup: true, recipientOnTrip: false }), "hidden");
    assert.equal(await place({ ...onTrip, inSubgroup: true, fail: "trip_subgroups" }), "hidden");
  });
});

describe("PushRetryQueue.finalise() — the attempt's final write is made once more when it fails (RH7)", () => {
  const row = () => ({
    id: QUEUE_ROW_ID, user_id: USER_ID, notification_id: NOTIF_ID, tokens: [PUSH_TOKEN], payload: BASE_PAYLOAD, attempt_count: 1, max_attempts: 3,
    delivery_attempt_id: ATTEMPT_ID, status: "queued", next_retry_at: new Date(Date.now() - 1_000).toISOString(),
  });
  const attemptWrites = async (drop: number) => {
    const client = makeFakeClient([row()], { dropAttemptWrites: drop });
    _setTestFetch(expoOkFetch());
    await new PushRetryQueue(client as never).processQueue();
    return {
      attempts: client.updateCalls.filter((c) => c.table === "notification_delivery_attempts").map((c) => [c.filters.id, c.patch.status]),
      queueFinal: client.updateCalls.filter((c) => c.table === "push_retry_queue" && c.patch.status === "sent").length,
    };
  };
  it("no failure: one write; one failure: a second write of the same final state; two failures: it stops there, and the queue row stays final", async () => {
    assert.deepEqual(await attemptWrites(0), { attempts: [[ATTEMPT_ID, "sent"]], queueFinal: 1 });
    assert.deepEqual(await attemptWrites(1), { attempts: [[ATTEMPT_ID, "sent"], [ATTEMPT_ID, "sent"]], queueFinal: 1 });
    assert.deepEqual(await attemptWrites(2), { attempts: [[ATTEMPT_ID, "sent"], [ATTEMPT_ID, "sent"]], queueFinal: 1 });
  });
});
