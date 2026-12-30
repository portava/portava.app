/**
 * Push notification delivery pipeline tests
 *
 * Verifies the full token-registration → dispatch loop without a live DB or
 * real Expo API.  Uses the node:test + fake-client pattern established in the
 * rest of this test suite.
 *
 * Coverage:
 *   1. sendPushNotification — token format filtering (non-Expo tokens dropped)
 *   2. sendPushNotification — Expo API request shape (messages array format)
 *   3. sendPushNotification — per-token error parsing (DeviceNotRegistered)
 *   4. sendPushNotification — HTTP error from Expo API is handled gracefully
 *   5. sendPushNotification — network error is handled gracefully
 *   6. sendPushNotification — mixed ok/error tickets counted correctly
 *   7. POST /api/me/devices — token upserted into notification_devices
 *   8. POST /api/me/devices — rejects token shorter than 10 chars
 *   9. POST /api/me/devices — rejects unknown platform value
 *  10. DELETE /api/me/devices/:id — token removal
 *  11. NotificationRouter.route — sendPushNotification called with tokens from DB
 *  12. NotificationRouter.route — falls back to profiles.expo_push_token when no device rows
 *  13. NotificationRouter.route — suppresses push when no tokens exist (logs suppressed)
 *  14. NotificationRouter.route — call.incoming push uses priority "high" (background wake)
 *  15. NotificationRouter.route — non-call pushes do NOT set priority "high"
 *
 * Run: node --import tsx/esm --test src/test/pushDelivery.test.ts
 */
import { describe, it, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { sendPushNotification, pushEvidence, _setTestFetch, _setTestPushTimeoutMs, PUSH_REQUEST_TIMEOUT_MS, RETRY_AFTER_UNREADABLE_MS } from "../lib/push.js";
import { RETRY_RATE_LIMITED_SAFETY_PUSH, _setTestRetryRateLimited } from "../lib/push.js";
import { PAGE_AGAIN_AFTER_MS, PAGER_RETRY_AFTER_MS, reportPushProviderProblem, setPushProviderPager, _resetPushProviderAlarm, type PushProviderPage } from "../lib/pushProviderAlarm.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { NotificationRouter } from "../services/notifications/NotificationRouter.js";
import notificationsRouter from "../routes/notifications.js";
import { awaitLoggerTransportReady } from "./helpers/loggerTransportReady.js";


// ── Constants ──────────────────────────────────────────────────────────────────

const FAKE_TOKEN   = "pushtest-user-token";
const USER_ID      = "aa000000-0001-0001-0001-000000000001";
const OTHER_ID     = "aa000000-0002-0002-0002-000000000002";
const DEVICE_ID    = "aa000000-0003-0003-0003-000000000003";
const NOTIF_ID     = "aa000000-0004-0004-0004-000000000004";
const PUSH_TOKEN   = "ExponentPushToken[deviceAbc123]";
const LEGACY_TOKEN = "ExponentPushToken[legacyProfile1]";

// ── HTTP helper ────────────────────────────────────────────────────────────────

let server: http.Server;
let base: string;

function req(
  method: string,
  path: string,
  body?: unknown,
  token: string = FAKE_TOKEN,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const url     = new URL(path, base);
    const payload = body ? JSON.stringify(body) : undefined;
    const r = http.request(
      {
        hostname: url.hostname,
        port:     Number(url.port),
        path:     url.pathname + url.search,
        method,
        headers: {
          "content-type":  "application/json",
          "authorization": `Bearer ${token}`,
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let parsed: any;
          try { parsed = JSON.parse(raw); } catch { parsed = raw; }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    r.on("error", reject);
    if (payload) r.write(payload);
    r.end();
  });
}

// ── Fake client factory ────────────────────────────────────────────────────────

interface FakeState {
  profiles?: Array<{ id: string; role?: string; expo_push_token?: string | null }>;
  notifications?: Array<Record<string, any>>;
  notificationDevices?: Array<Record<string, any>>;
  notificationPreferences?: Array<Record<string, any>>;
  notificationCategoryPreferences?: Array<Record<string, any>>;
  notificationDeliveryAttempts?: Array<Record<string, any>>;
  locationPreferences?: Array<Record<string, any>>;
  featureFlags?: Record<string, boolean>;
}

function makeFakeClient(state: FakeState = {}) {
  const inserted:      Record<string, any[]> = {};
  const deleted:       Record<string, any[]> = {};
  const updatePatches: Record<string, any[]> = {};

  function getRows(table: string): any[] {
    if (table === "profiles")                           return state.profiles ?? [];
    if (table === "notifications")                      return state.notifications ?? [];
    if (table === "notification_devices")               return state.notificationDevices ?? [];
    if (table === "notification_preferences")           return state.notificationPreferences ?? [];
    if (table === "notification_category_preferences")  return state.notificationCategoryPreferences ?? [];
    if (table === "notification_delivery_attempts")     return state.notificationDeliveryAttempts ?? [];
    if (table === "location_preferences")               return state.locationPreferences ?? [];
    if (table === "feature_flags")
      return Object.entries(state.featureFlags ?? {}).map(([flag, enabled]) => ({ flag, enabled }));
    return [];
  }

  function builder(table: string) {
    const rows = getRows(table);
    let pendingInsert: any = null;
    let pendingUpdate: any = null;
    let pendingDelete        = false;
    let claimTurned          = false;
    const filters: Array<(r: any) => boolean> = [];
    let countMode = false;

    const b: any = {
      select(_cols?: string, opts?: any) {
        if (opts?.count === "exact") countMode = true;
        return b;
      },
      insert(row: any) {
        pendingInsert = row;
        // A first dispatch's started claim (status processing) is not a queued retry: it is kept apart.
        const key = table === "push_retry_queue" && row?.status === "processing" ? "push_retry_queue:started" : table;
        if (!inserted[key]) inserted[key] = [];
        if (Array.isArray(row)) inserted[key].push(...row);
        else inserted[key].push(row);
        return b;
      },
      update(patch: any) {
        pendingUpdate = patch;
        // The started claim turned into the retry, in one write: that is the queued retry.
        if (table === "push_retry_queue" && patch?.status === "queued") { (inserted[table] ??= []).push(patch); claimTurned = true; }
        if (!updatePatches[table]) updatePatches[table] = [];
        updatePatches[table].push(patch);
        return b;
      },
      upsert(row: any, _opts?: any) { pendingInsert = row; return b; },
      delete() { pendingDelete = true; return b; },
      eq(col: string, val: any)    { filters.push((r) => r[col] === val); return b; },
      neq(col: string, val: any)   { filters.push((r) => r[col] !== val); return b; }, lte(col: string, val: any) { filters.push((r) => r[col] == null || r[col] <= val); return b; },
      in(col: string, vals: any[]) { filters.push((r) => vals.includes(r[col])); return b; },
      is(col: string, val: any)    { filters.push((r) => val === null ? r[col] == null : r[col] === val); return b; },
      gt()    { return b; },
      lt()    { return b; },
      or()    { return b; },
      ilike() { return b; },
      order() { return b; },
      limit() { return b; },
      range() { return b; },
      head()  { return b; },
      maybeSingle() { return resolveOne(); },
      single()      { return resolveOne(); },
      then(onF: any, onR: any) { return resolveList().then(onF, onR); },
    };

    function getFiltered() { return rows.filter((r) => filters.every((f) => f(r))); }

    async function resolveOne() {
      if (pendingInsert) {
        const row = Array.isArray(pendingInsert) ? pendingInsert[0] : pendingInsert;
        return { data: { id: `${table}-new`, ...row }, error: null };
      }
      if (pendingUpdate) {
        const matched = getFiltered();
        return { data: matched[0] ? { ...matched[0], ...pendingUpdate } : null, error: null };
      }
      return { data: getFiltered()[0] ?? null, error: null };
    }

    async function resolveList() {
      if (pendingInsert) {
        const row = Array.isArray(pendingInsert) ? pendingInsert[0] : pendingInsert;
        return { data: { id: `${table}-new`, ...row }, error: null, count: null };
      }
      if (pendingUpdate) {
        return { data: claimTurned || (table === "push_retry_queue" && pendingUpdate?.payload?.asked === true) ? [{ id: "push_retry_queue-new" }] : getFiltered(), error: null, count: null }; // the early claim a dispatch holds exists: its upgrade answers with it
      }
      if (pendingDelete) {
        if (table === "push_retry_queue") (deleted["push_retry_queue:started"] ??= []).push({});
        const matched = getFiltered();
        if (!deleted[table]) deleted[table] = [];
        deleted[table].push(...matched);
        return { data: matched, error: null, count: null };
      }
      const matched = getFiltered();
      if (countMode) return { data: matched, count: matched.length, error: null };
      return { data: matched, error: null, count: null };
    }

    return b;
  }

  const client: any = {
    from: builder,
    auth: {
      getUser: async (token: string) => {
        if (token === FAKE_TOKEN) return { data: { user: { id: USER_ID } }, error: null };
        return { data: { user: null }, error: { message: "invalid" } };
      },
    },
    __inserted:      inserted,
    __deleted:       deleted,
    __updatePatches: updatePatches,
  };
  return client;
}

// ── Shared server setup for route tests ───────────────────────────────────────

before(async () => {
  await awaitLoggerTransportReady();
  const state: FakeState = {
    profiles: [
      { id: USER_ID, role: "user", expo_push_token: LEGACY_TOKEN },
    ],
    notifications: [],
    notificationDevices: [
      { id: DEVICE_ID, user_id: USER_ID, push_token: PUSH_TOKEN, platform: "expo" },
    ],
    notificationPreferences: [
      {
        user_id: USER_ID, push_enabled: true, email_enabled: false,
        in_app_enabled: true, digests_enabled: false, safety_override: true,
        quiet_hours_enabled: false, quiet_start: "22:00", quiet_end: "08:00",
        message_previews: true, location_previews: false,
      },
    ],
    notificationCategoryPreferences: [],
    notificationDeliveryAttempts: [],
    locationPreferences: [],
    featureFlags: {
      notifications_enabled:      true,
      push_notifications_enabled: true,
    },
  };

  const client = makeFakeClient(state);
  _setTestClient(client, true);
  _setTestServiceClient(client);

  const app = express();
  app.use(express.json());
  app.use((r: any, _res: any, next: any) => {
    r.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use("/api", notificationsRouter);

  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});

after(() => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())));

// Always clean up the test fetch slot after each test that sets it
afterEach(() => _setTestFetch(null));

// ─────────────────────────────────────────────────────────────────────────────
// 1. sendPushNotification — non-Expo tokens are silently dropped
// ─────────────────────────────────────────────────────────────────────────────
describe("sendPushNotification — token format filtering", () => {
  it("drops non-Expo tokens and returns sent=0", async () => {
    let fetchCalled = false;
    _setTestFetch(async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });

    const result = await sendPushNotification(
      ["fcm://invalid-token", null, undefined, "apns://also-invalid"],
      { title: "Test", body: "Hello" },
    );

    assert.equal(fetchCalled, false, "fetch must not be called when no valid Expo tokens");
    assert.equal(result.sent, 0);
    assert.deepEqual(result.errors, []);
  });

  it("accepts only ExponentPushToken[...] format", async () => {
    const captured: any[] = [];
    _setTestFetch(async (_url, init) => {
      captured.push(JSON.parse((init?.body as string) ?? "null"));
      return new Response(JSON.stringify({ data: [{ status: "ok", id: "receipt-1" }] }), { status: 200 });
    });

    const result = await sendPushNotification(
      ["ExponentPushToken[valid1]", "invalid-token", null],
      { title: "T", body: "B" },
    );

    assert.equal(captured.length, 1, "fetch must be called once");
    const messages = captured[0] as any[];
    assert.equal(messages.length, 1, "only 1 valid token should be in the request");
    assert.equal(messages[0].to, "ExponentPushToken[valid1]");
    assert.equal(result.sent, 1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. sendPushNotification — Expo API request shape
// ─────────────────────────────────────────────────────────────────────────────
describe("sendPushNotification — Expo API request shape", () => {
  it("sends correct message format to Expo Push API", async () => {
    let capturedBody: any = null;
    _setTestFetch(async (_url, init) => {
      capturedBody = JSON.parse((init?.body as string) ?? "null");
      return new Response(
        JSON.stringify({ data: [{ status: "ok", id: "abc" }, { status: "ok", id: "def" }] }),
        { status: 200 },
      );
    });

    await sendPushNotification(
      ["ExponentPushToken[device1]", "ExponentPushToken[device2]"],
      { title: "Trip invite", body: "Alice accepted your invite", data: { tripId: "trip-123" } },
    );

    assert.ok(Array.isArray(capturedBody), "body must be an array of messages");
    assert.equal(capturedBody.length, 2, "one message per valid token");
    const msg = capturedBody[0];
    assert.equal(msg.to, "ExponentPushToken[device1]");
    assert.equal(msg.title, "Trip invite");
    assert.equal(msg.body, "Alice accepted your invite");
    assert.equal(msg.sound, "default");
    assert.deepEqual(msg.data, { tripId: "trip-123" });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. sendPushNotification — per-token DeviceNotRegistered error
// ─────────────────────────────────────────────────────────────────────────────
describe("sendPushNotification — per-token error parsing", () => {
  it("parses DeviceNotRegistered errors from the Expo response body", async () => {
    _setTestFetch(async () => {
      return new Response(
        JSON.stringify({
          data: [
            { status: "ok", id: "receipt-ok" },
            {
              status: "error",
              message: "The device cannot receive push notifications",
              details: { error: "DeviceNotRegistered" },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const result = await sendPushNotification(
      ["ExponentPushToken[good]", "ExponentPushToken[stale]"],
      { title: "T", body: "B" },
    );

    assert.equal(result.sent, 1, "one token delivered successfully");
    assert.equal(result.errors.length, 1, "one per-token error");
    assert.equal(result.errors[0].token, "ExponentPushToken[stale]");
    assert.equal(result.errors[0].error, "DeviceNotRegistered");
  });

  it("treats all tokens as sent when response body is unparseable JSON", async () => {
    _setTestFetch(async () => new Response("not-json", { status: 200 }));

    const result = await sendPushNotification(
      ["ExponentPushToken[t1]"],
      { title: "T", body: "B" },
    );

    assert.equal(result.errors.length, 0, "no per-token errors when body parse fails");
    assert.equal(result.sent, 1, "token count used as fallback sent count");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. sendPushNotification — HTTP error response
// ─────────────────────────────────────────────────────────────────────────────
describe("sendPushNotification — HTTP error handling", () => {
  it("returns sent=0 on non-2xx HTTP status", async () => {
    _setTestFetch(async () => new Response("Service Unavailable", { status: 503 }));

    const result = await sendPushNotification(
      ["ExponentPushToken[tok]"],
      { title: "T", body: "B" },
    );

    assert.equal(result.sent, 0);
    assert.deepEqual(result.errors, []);
  });
});

// Owner decision J (2026-12-18): a failure of the provider as a whole is paged; one bad address is not.
describe("sendPushNotification — a systemic provider failure is paged, once per cause", () => {
  const pages: PushProviderPage[] = [];
  let clock = 0;
  const send = () => sendPushNotification(["ExponentPushToken[tok]"], { title: "T", body: "B" });
  const answer = (status: number) => _setTestFetch(async () => new Response("x", { status }));
  const ticket = (error: string) => _setTestFetch(async () => new Response(JSON.stringify({ data: [{ status: "error", message: "m", details: { error } }] }), { status: 200 }));
  const fresh = () => { pages.length = 0; clock = 1_000_000; _resetPushProviderAlarm(() => clock); setPushProviderPager((p) => { pages.push(p); }); };
  after(() => _resetPushProviderAlarm());

  it("401 and 403 page at once; 404 on the endpoint pages; 400, 429 and 503 do not", async () => {
    fresh();
    for (const status of [401, 403, 404, 400, 429, 503]) { answer(status); await send(); }
    assert.deepEqual(pages.map((p) => p.key), ["credentials_refused:401", "credentials_refused:403", "endpoint_missing:404"]);
  });

  it("an address the provider no longer knows concerns that address alone: nobody is paged", async () => {
    fresh();
    ticket("DeviceNotRegistered");
    const r = await send();
    assert.deepEqual([r.errors.map((e) => e.error), pages.length], [["DeviceNotRegistered"], 0]);
  });

  it("wrong project credentials reported for an address are paged", async () => {
    fresh();
    ticket("InvalidCredentials"); await send();
    ticket("MismatchSenderId"); await send();
    assert.deepEqual(pages.map((p) => p.key), ["project_credentials:InvalidCredentials", "project_credentials:MismatchSenderId"]);
  });

  it("the same cause is paged once per window; the next page says how many were held back", async () => {
    fresh();
    answer(401);
    for (let i = 0; i < 5; i++) await send();
    assert.equal(pages.length, 1);
    clock += PAGE_AGAIN_AFTER_MS - 1; await send();
    assert.equal(pages.length, 1);
    clock += 1; await send();
    assert.deepEqual([pages.length, pages[1]!.suppressedSince], [2, 5]);
  });

  // Review of 352c344f1 (low).
  it("a page the pager did not take does not start the silence: it is tried again after a minute", async () => {
    fresh();
    let calls = 0;
    setPushProviderPager(() => { calls++; throw new Error("pager down"); });
    answer(401);
    for (let i = 0; i < 50; i++) await send();
    assert.equal(calls, 1, "inside the first minute: one try");
    clock += PAGER_RETRY_AFTER_MS; await send();
    assert.equal(calls, 2);
    setPushProviderPager(async () => { calls++; throw new Error("pager down"); });
    clock += PAGER_RETRY_AFTER_MS; await send();
    await new Promise((r) => setImmediate(r));
    clock += PAGER_RETRY_AFTER_MS; await send();
    assert.equal(calls, 4, "a pager that rejects is tried again too");
  });

  it("whole requests refused as wrong (400, 407, 410) three times in a row are paged; an accepted request between ends the row", async () => {
    fresh();
    answer(400); await send(); await send();
    assert.equal(pages.length, 0);
    await send();
    assert.deepEqual(pages.map((p) => p.key), ["requests_refused:400"]);
    fresh();
    answer(410); await send(); await send();
    _setTestFetch(async () => new Response(JSON.stringify({ data: [{ status: "ok", id: "t" }] }), { status: 200 }));
    await send();
    answer(410); await send(); await send();
    assert.equal(pages.length, 0, "two, an accepted request, two");
    answer(429); for (let i = 0; i < 5; i++) await send();
    assert.equal(pages.length, 0, "a 429 is a wait, not a wrong request");
  });

  it("a 200 with a request-level error and no tickets is paged by its code", async () => {
    fresh();
    _setTestFetch(async () => new Response(JSON.stringify({ errors: [{ code: "UNAUTHORIZED", message: "secret text that must not travel" }] }), { status: 200 }));
    await send();
    assert.deepEqual(pages.map((p) => [p.key, JSON.stringify(p).includes("secret text")]), [["request_errors:UNAUTHORIZED", false]]);
  });

  it("with no pager plugged in, or one that throws or rejects, the send still answers as before", async () => {
    fresh();
    answer(401);
    setPushProviderPager(null);
    assert.deepEqual([(await send()).refusedStatus, reportPushProviderProblem({ kind: "endpoint_missing", status: 404 })], [401, true]);
    setPushProviderPager(() => { throw new Error("pager down"); });
    answer(403);
    assert.equal((await send()).refusedStatus, 403);
    clock += PAGE_AGAIN_AFTER_MS;
    setPushProviderPager(async () => { throw new Error("pager down"); });
    assert.equal((await send()).refusedStatus, 403);
    await new Promise((r) => setImmediate(r));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. sendPushNotification — network error
// ─────────────────────────────────────────────────────────────────────────────
describe("sendPushNotification — network error handling", () => {
  it("returns sent=0 on fetch rejection (network error)", async () => {
    _setTestFetch(async () => { throw new Error("ECONNREFUSED"); });

    const result = await sendPushNotification(
      ["ExponentPushToken[tok]"],
      { title: "T", body: "B" },
    );

    assert.equal(result.sent, 0);
    assert.deepEqual(result.errors, []);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. sendPushNotification — mixed ok/error tickets
// ─────────────────────────────────────────────────────────────────────────────
describe("sendPushNotification — mixed ok/error tickets", () => {
  it("correctly counts sent and errors when tickets are mixed", async () => {
    _setTestFetch(async () => {
      return new Response(
        JSON.stringify({
          data: [
            { status: "ok",    id: "r1" },
            { status: "ok",    id: "r2" },
            { status: "error", message: "Invalid token", details: { error: "InvalidCredentials" } },
            { status: "ok",    id: "r3" },
          ],
        }),
        { status: 200 },
      );
    });

    const result = await sendPushNotification(
      [
        "ExponentPushToken[t1]",
        "ExponentPushToken[t2]",
        "ExponentPushToken[t3]",
        "ExponentPushToken[t4]",
      ],
      { title: "T", body: "B" },
    );

    assert.equal(result.sent, 3);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0].error, "InvalidCredentials");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7–9. POST /api/me/devices — device registration
// ─────────────────────────────────────────────────────────────────────────────
describe("POST /api/me/devices — device registration", () => {
  it("returns 201 with deviceId and saves token", async () => {
    const r = await req("POST", "/api/me/devices", {
      pushToken: "ExponentPushToken[newdeviceXYZ]",
      platform:  "expo",
    });
    assert.equal(r.status, 201, `Expected 201, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.ok, true);
    assert.ok(r.body.deviceId, "should return a deviceId");
  });

  it("accepts optional label field", async () => {
    const r = await req("POST", "/api/me/devices", {
      pushToken: "ExponentPushToken[labelledDevice]",
      platform:  "expo",
      label:     "iPhone 15",
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.ok, true);
  });

  it("rejects push token shorter than 10 characters (400)", async () => {
    const r = await req("POST", "/api/me/devices", { pushToken: "abc" });
    assert.equal(r.status, 400);
  });

  it("rejects unknown platform value (400)", async () => {
    const r = await req("POST", "/api/me/devices", {
      pushToken: "ExponentPushToken[validtok]",
      platform:  "gcm",
    });
    assert.equal(r.status, 400);
  });

  it("returns 401 for unauthenticated request", async () => {
    const r = await req(
      "POST", "/api/me/devices",
      { pushToken: "ExponentPushToken[tok]" },
      "bad-token",
    );
    assert.equal(r.status, 401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 10. DELETE /api/me/devices/:id — token removal
// ─────────────────────────────────────────────────────────────────────────────
describe("DELETE /api/me/devices/:id — token removal", () => {
  it("returns 200 ok for device deletion", async () => {
    const r = await req("DELETE", `/api/me/devices/${DEVICE_ID}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Helper: build a minimal notification row for router tests
// ─────────────────────────────────────────────────────────────────────────────
function makeNotification(overrides: Record<string, any> = {}) {
  return {
    id:          NOTIF_ID,
    userId:      USER_ID,
    category:    "trips",
    eventType:   "trip.invite_accepted",
    priority:    "important",
    title:       "Alice accepted your invite",
    body:        "Alice is now part of Thailand Adventure",
    actionUrl:   "/trip/trip-123",
    metadata:    {},
    read_at:     null,
    dismissed_at: null,
    expires_at:  null,
    created_at:  new Date().toISOString(),
    privacy_level: "standard",
    source_type: "trip",
    source_id:   "trip-123",
    actor_id:    OTHER_ID,
    image_url:   null,
    ...overrides,
  };
}

function basePrefs() {
  return [{
    user_id: USER_ID, push_enabled: true, email_enabled: false,
    in_app_enabled: true, digests_enabled: false, safety_override: true,
    quiet_hours_enabled: false, quiet_start: "22:00", quiet_end: "08:00",
    message_previews: true, location_previews: false,
  }];
}

// ─────────────────────────────────────────────────────────────────────────────
// 11. NotificationRouter — dispatches push to notification_devices tokens
// ─────────────────────────────────────────────────────────────────────────────
describe("NotificationRouter — push dispatch end-to-end", () => {
  it("calls Expo API with tokens from notification_devices", async () => {
    const capturedTokens: string[] = [];
    let expoCallCount = 0;

    _setTestFetch(async (_url, init) => {
      expoCallCount++;
      const messages = JSON.parse((init?.body as string) ?? "null") as any[];
      capturedTokens.push(...messages.map((m: any) => m.to as string));
      return new Response(
        JSON.stringify({ data: messages.map(() => ({ status: "ok", id: "r" })) }),
        { status: 200 },
      );
    });

    const state: FakeState = {
      profiles: [{ id: USER_ID, role: "user", expo_push_token: null }],
      notificationDevices: [
        { id: "dev-a", user_id: USER_ID, push_token: "ExponentPushToken[devA]", platform: "expo" },
        { id: "dev-b", user_id: USER_ID, push_token: "ExponentPushToken[devB]", platform: "expo" },
      ],
      notificationPreferences: basePrefs(),
      notificationCategoryPreferences: [],
      notificationDeliveryAttempts: [],
      locationPreferences: [],
      featureFlags: { notifications_enabled: true, push_notifications_enabled: true },
    };
    const client = makeFakeClient(state);

    const router = new NotificationRouter(client);
    await router.route(makeNotification() as any);

    assert.equal(expoCallCount, 1, "Expo API should be called exactly once");
    assert.ok(capturedTokens.includes("ExponentPushToken[devA]"), "devA token must be sent");
    assert.ok(capturedTokens.includes("ExponentPushToken[devB]"), "devB token must be sent");
    assert.equal(capturedTokens.length, 2, "exactly two device tokens sent");
  });

  it("falls back to profiles.expo_push_token when notification_devices is empty", async () => {
    const capturedTokens: string[] = [];

    _setTestFetch(async (_url, init) => {
      const messages = JSON.parse((init?.body as string) ?? "null") as any[];
      capturedTokens.push(...messages.map((m: any) => m.to as string));
      return new Response(JSON.stringify({ data: [{ status: "ok", id: "r" }] }), { status: 200 });
    });

    const state: FakeState = {
      profiles: [{ id: USER_ID, role: "user", expo_push_token: LEGACY_TOKEN }],
      notificationDevices: [], // empty — must fall back to profile column
      notificationPreferences: basePrefs(),
      notificationCategoryPreferences: [],
      notificationDeliveryAttempts: [],
      locationPreferences: [],
      featureFlags: { notifications_enabled: true, push_notifications_enabled: true },
    };
    const client = makeFakeClient(state);

    const router = new NotificationRouter(client);
    await router.route(makeNotification() as any);

    assert.ok(
      capturedTokens.includes(LEGACY_TOKEN),
      "legacy profiles.expo_push_token must be used as fallback",
    );
  });

  it("logs suppressed delivery attempt when user has no push tokens at all", async () => {
    let fetchCalled = false;
    _setTestFetch(async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });

    const state: FakeState = {
      profiles: [{ id: USER_ID, role: "user", expo_push_token: null }],
      notificationDevices: [], // no tokens at all
      notificationPreferences: basePrefs(),
      notificationCategoryPreferences: [],
      notificationDeliveryAttempts: [],
      locationPreferences: [],
      featureFlags: { notifications_enabled: true, push_notifications_enabled: true },
    };
    const client = makeFakeClient(state);

    const router = new NotificationRouter(client);
    await router.route(makeNotification() as any);

    assert.equal(fetchCalled, false, "Expo API must not be called when no tokens exist");

    const attempts = client.__inserted["notification_delivery_attempts"] ?? [];
    const pushAttempt = attempts.find((a: any) => a.channel === "push");
    assert.ok(pushAttempt, "a push delivery attempt must be logged");
    assert.equal(pushAttempt.status, "suppressed");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 14. NotificationRouter — DeviceNotRegistered removes token from notification_devices
// ─────────────────────────────────────────────────────────────────────────────
describe("NotificationRouter — stale token cleanup on DeviceNotRegistered", () => {
  it("deletes the stale device row from notification_devices", async () => {
    const STALE_TOKEN = "ExponentPushToken[staleDevice]";
    const GOOD_TOKEN  = "ExponentPushToken[goodDevice]";

    _setTestFetch(async (_url, init) => {
      const messages = JSON.parse((init?.body as string) ?? "null") as any[];
      return new Response(
        JSON.stringify({
          data: messages.map((m: any) =>
            m.to === STALE_TOKEN
              ? { status: "error", message: "Not registered", details: { error: "DeviceNotRegistered" } }
              : { status: "ok", id: "receipt-good" },
          ),
        }),
        { status: 200 },
      );
    });

    const state: FakeState = {
      profiles: [{ id: USER_ID, role: "user", expo_push_token: null }],
      notificationDevices: [
        { id: "dev-good",  user_id: USER_ID, push_token: GOOD_TOKEN,  platform: "expo" },
        { id: "dev-stale", user_id: USER_ID, push_token: STALE_TOKEN, platform: "expo" },
      ],
      notificationPreferences: basePrefs(),
      notificationCategoryPreferences: [],
      notificationDeliveryAttempts: [],
      locationPreferences: [],
      featureFlags: { notifications_enabled: true, push_notifications_enabled: true },
    };
    const client = makeFakeClient(state);

    const router = new NotificationRouter(client);
    await router.route(makeNotification() as any);

    const deletedDevices = client.__deleted["notification_devices"] ?? [];
    const staleDeleted = deletedDevices.some((d: any) => d.push_token === STALE_TOKEN);
    assert.ok(staleDeleted, "the stale device row must be removed from notification_devices");

    const goodDeleted = deletedDevices.some((d: any) => d.push_token === GOOD_TOKEN);
    assert.equal(goodDeleted, false, "the healthy device must not be deleted");
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 15. NotificationRouter — DeviceNotRegistered also clears profiles.expo_push_token
  // ─────────────────────────────────────────────────────────────────────────
  it("clears profiles.expo_push_token when the legacy token is the stale one", async () => {
    const STALE_LEGACY = "ExponentPushToken[legacyStale]";

    _setTestFetch(async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              status: "error",
              message: "Not registered",
              details: { error: "DeviceNotRegistered" },
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const state: FakeState = {
      profiles: [{ id: USER_ID, role: "user", expo_push_token: STALE_LEGACY }],
      notificationDevices: [], // no device rows — legacy path
      notificationPreferences: basePrefs(),
      notificationCategoryPreferences: [],
      notificationDeliveryAttempts: [],
      locationPreferences: [],
      featureFlags: { notifications_enabled: true, push_notifications_enabled: true },
    };
    const client = makeFakeClient(state);

    const router = new NotificationRouter(client);
    await router.route(makeNotification() as any);

    const profilePatches = client.__updatePatches["profiles"] ?? [];
    const clearedLegacy = profilePatches.some(
      (p: any) => "expo_push_token" in p && p.expo_push_token === null,
    );
    assert.ok(clearedLegacy, "profiles.expo_push_token must be set to null for the stale legacy token");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 16. NotificationRouter — InvalidCredentials keeps the token (unlike DeviceNotRegistered)
// ─────────────────────────────────────────────────────────────────────────────
describe("NotificationRouter — no stale token cleanup on InvalidCredentials", () => {
  // Before owner decision J (2026-12-18) this test pinned that InvalidCredentials deletes the address.
  it("keeps the token in notification_devices on InvalidCredentials (owner decision J)", async () => {
    const INVALID_TOKEN = "ExponentPushToken[invalidCreds]";
    const GOOD_TOKEN    = "ExponentPushToken[goodDevice2]";

    _setTestFetch(async (_url, init) => {
      const messages = JSON.parse((init?.body as string) ?? "null") as any[];
      return new Response(
        JSON.stringify({
          data: messages.map((m: any) =>
            m.to === INVALID_TOKEN
              ? { status: "error", message: "Invalid credentials", details: { error: "InvalidCredentials" } }
              : { status: "ok", id: "receipt-good" },
          ),
        }),
        { status: 200 },
      );
    });

    const state: FakeState = {
      // The address is also the legacy one, so a wrong clearing of profiles would show.
      profiles: [{ id: USER_ID, role: "user", expo_push_token: INVALID_TOKEN }],
      notificationDevices: [
        { id: "dev-good2",   user_id: USER_ID, push_token: GOOD_TOKEN,    platform: "expo" },
        { id: "dev-invalid", user_id: USER_ID, push_token: INVALID_TOKEN, platform: "expo" },
      ],
      notificationPreferences: basePrefs(),
      notificationCategoryPreferences: [],
      notificationDeliveryAttempts: [],
      locationPreferences: [],
      featureFlags: { notifications_enabled: true, push_notifications_enabled: true },
    };
    const client = makeFakeClient(state);

    const router = new NotificationRouter(client);
    await router.route(makeNotification() as any);

    const deletedDevices = client.__deleted["notification_devices"] ?? [];
    assert.equal(
      deletedDevices.some((d: any) => d.push_token === INVALID_TOKEN),
      false,
      "the InvalidCredentials token must NOT be removed from notification_devices",
    );
    assert.equal(
      (client.__updatePatches["profiles"] ?? []).some((p: any) => "expo_push_token" in p && p.expo_push_token === null),
      false,
      "profiles.expo_push_token must NOT be set to null for the InvalidCredentials token",
    );
    assert.equal(
      (client.__updatePatches["rent_buddy_profiles"] ?? []).some((p: any) => "expo_push_token" in p && p.expo_push_token === null),
      false,
      "rent_buddy_profiles.expo_push_token must NOT be set to null for the InvalidCredentials token",
    );
    assert.equal(
      deletedDevices.some((d: any) => d.push_token === GOOD_TOKEN),
      false,
      "the healthy token must not be deleted",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 17. NotificationRouter — MessageRateExceeded does NOT delete the token
// ─────────────────────────────────────────────────────────────────────────────
describe("NotificationRouter — token preserved on MessageRateExceeded", () => {
  it("does not delete the token from notification_devices on MessageRateExceeded", async () => {
    const RATE_TOKEN = "ExponentPushToken[rateLimited]";

    _setTestFetch(async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              status: "error",
              message: "Too many messages sent to this device",
              details: { error: "MessageRateExceeded" },
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const state: FakeState = {
      profiles: [{ id: USER_ID, role: "user", expo_push_token: null }],
      notificationDevices: [
        { id: "dev-rate", user_id: USER_ID, push_token: RATE_TOKEN, platform: "expo" },
      ],
      notificationPreferences: basePrefs(),
      notificationCategoryPreferences: [],
      notificationDeliveryAttempts: [],
      locationPreferences: [],
      featureFlags: { notifications_enabled: true, push_notifications_enabled: true },
    };
    const client = makeFakeClient(state);

    const router = new NotificationRouter(client);
    await router.route(makeNotification() as any);

    const deletedDevices = client.__deleted["notification_devices"] ?? [];
    assert.equal(
      deletedDevices.some((d: any) => d.push_token === RATE_TOKEN),
      false,
      "a rate-limited token must not be deleted — the device is still valid",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// A platform can have multiple active installations on one account.
describe("POST /api/me/devices — independent installations", () => {
  let cleanupSrv: http.Server;
  let cleanupBase: string;
  let cleanupClient: ReturnType<typeof makeFakeClient>;

  const OLD_TOKEN_A = "ExponentPushToken[installOne111abc]";
  const OLD_TOKEN_B = "ExponentPushToken[installTwo222abc]";
  const NEW_EXPO    = "ExponentPushToken[freshInstall333abc]";

  before(async () => {
    const state: FakeState = {
      profiles: [{ id: USER_ID, role: "user", expo_push_token: OLD_TOKEN_A }],
      notificationDevices: [
        { id: "stale-a", user_id: USER_ID, push_token: OLD_TOKEN_A, platform: "expo" },
        { id: "stale-b", user_id: USER_ID, push_token: OLD_TOKEN_B, platform: "expo" },
      ],
      notificationPreferences:         [],
      notificationCategoryPreferences: [],
      notificationDeliveryAttempts:    [],
      locationPreferences:             [],
      featureFlags: { notifications_enabled: true, push_notifications_enabled: true },
    };

    cleanupClient = makeFakeClient(state);
    _setTestClient(cleanupClient, true);
    _setTestServiceClient(cleanupClient);

    const app = express();
    app.use(express.json());
    app.use((r: any, _res: any, next: any) => {
      r.log = { error: () => {}, info: () => {}, warn: () => {} };
      next();
    });
    app.use("/api", notificationsRouter);

    cleanupSrv = http.createServer(app);
    await new Promise<void>((resolve) => cleanupSrv.listen(0, "127.0.0.1", resolve));
    const addr = cleanupSrv.address() as { port: number };
    cleanupBase = `http://127.0.0.1:${addr.port}`;
  });

  after(() => new Promise<void>((resolve, reject) => cleanupSrv.close(err => err ? reject(err) : resolve())));

  function reqTo(
    method: string,
    path: string,
    body?: unknown,
    token: string = FAKE_TOKEN,
  ): Promise<{ status: number; body: any }> {
    return new Promise((resolve, reject) => {
      const url     = new URL(path, cleanupBase);
      const payload = body ? JSON.stringify(body) : undefined;
      const r = http.request(
        {
          hostname: url.hostname,
          port:     Number(url.port),
          path:     url.pathname + url.search,
          method,
          headers: {
            "content-type":  "application/json",
            "authorization": `Bearer ${token}`,
          },
        },
        (res) => {
          let raw = "";
          res.on("data", (c) => (raw += c));
          res.on("end", () => {
            let parsed: any;
            try { parsed = JSON.parse(raw); } catch { parsed = raw; }
            resolve({ status: res.statusCode ?? 0, body: parsed });
          });
        },
      );
      r.on("error", reject);
      if (payload) r.write(payload);
      r.end();
    });
  }

  it("keeps other installations when a new Expo token is registered", async () => {
    const r = await reqTo("POST", "/api/me/devices", { pushToken: NEW_EXPO, platform: "expo" });
    assert.equal(r.status, 201, `Expected 201, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert.ok(r.body.deviceId, "should return a deviceId");

    const deleted      = cleanupClient.__deleted["notification_devices"] ?? [];
    const deletedTokens: string[] = deleted.map((d: any) => d.push_token);

    assert.ok(!deletedTokens.includes(OLD_TOKEN_A), "first phone stays registered");
    assert.ok(!deletedTokens.includes(OLD_TOKEN_B), "second phone stays registered");
    assert.ok(!deletedTokens.includes(NEW_EXPO),   "the newly registered token must not be deleted");
  });

  it("does not delete tokens belonging to a different platform", async () => {
    const EXISTING_FCM  = "ExponentPushToken[fcmDeviceExisting]";
    const EXISTING_EXPO = "ExponentPushToken[expoDeviceExisting]";
    const NEW_FCM       = "ExponentPushToken[fcmDeviceNew555]";

    const state2: FakeState = {
      profiles: [{ id: USER_ID, role: "user", expo_push_token: null }],
      notificationDevices: [
        { id: "cross-expo", user_id: USER_ID, push_token: EXISTING_EXPO, platform: "expo" },
        { id: "cross-fcm",  user_id: USER_ID, push_token: EXISTING_FCM,  platform: "fcm" },
      ],
      notificationPreferences:         [],
      notificationCategoryPreferences: [],
      notificationDeliveryAttempts:    [],
      locationPreferences:             [],
      featureFlags: { notifications_enabled: true, push_notifications_enabled: true },
    };

    const crossClient = makeFakeClient(state2);
    _setTestClient(crossClient, true);
    _setTestServiceClient(crossClient);

    const r = await reqTo("POST", "/api/me/devices", { pushToken: NEW_FCM, platform: "fcm" });
    assert.equal(r.status, 201, `Expected 201, got ${r.status}: ${JSON.stringify(r.body)}`);

    const deleted      = crossClient.__deleted["notification_devices"] ?? [];
    const deletedTokens: string[] = deleted.map((d: any) => d.push_token);

    assert.ok(!deletedTokens.includes(EXISTING_FCM), "other FCM installation stays registered");
    assert.ok(!deletedTokens.includes(EXISTING_EXPO), "expo token on a different platform must NOT be deleted");
    assert.ok(!deletedTokens.includes(NEW_FCM),       "the newly registered FCM token must not be deleted");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 14. NotificationRouter — call.incoming push carries priority "high"
//
// Without priority:"high", Android/FCM delivers the message at normal priority
// and will not wake a backgrounded device.  APNs also uses priority 10
// (immediate) only when the push carries a sound + high priority; omitting it
// falls back to priority 5 (opportunistic).  This test proves the HTTP body
// that reaches the Expo Push API always includes priority:"high" for incoming
// calls so backgrounded devices actually ring.
// ─────────────────────────────────────────────────────────────────────────────
describe("NotificationRouter — call.incoming push priority", () => {
  it("outgoing Expo HTTP body carries priority:\"high\" for call.incoming", async () => {
    const capturedMessages: any[] = [];

    _setTestFetch(async (_url, init) => {
      const body = JSON.parse((init?.body as string) ?? "null") as any[];
      capturedMessages.push(...body);
      return new Response(
        JSON.stringify({ data: body.map(() => ({ status: "ok", id: "r" })) }),
        { status: 200 },
      );
    });

    const state: FakeState = {
      profiles: [{ id: USER_ID, role: "user", expo_push_token: null }],
      notificationDevices: [
        { id: "dev-call", user_id: USER_ID, push_token: "ExponentPushToken[callDevice]", platform: "expo" },
      ],
      notificationPreferences: basePrefs(),
      notificationCategoryPreferences: [],
      notificationDeliveryAttempts: [],
      locationPreferences: [],
      featureFlags: { notifications_enabled: true, push_notifications_enabled: true },
    };
    const client = makeFakeClient(state);

    const router = new NotificationRouter(client);
    await router.route(
      makeNotification({
        eventType: "call.incoming",
        category: "telegraph",
        priority: "important",
        title: "@bob is calling you",
        body: "Incoming call",
      }) as any,
    );

    assert.equal(capturedMessages.length, 1, "exactly one push message sent");
    assert.equal(
      capturedMessages[0].priority,
      "high",
      "call.incoming push must carry priority:\"high\" so FCM wakes a backgrounded device",
    );
    assert.equal(
      capturedMessages[0].channelId,
      "incoming_calls_v2",
      "call.incoming push must carry channelId:\"incoming_calls_v2\" (the app's MAX-importance call channel; the old id is stuck at DEFAULT on existing installs) so Android delivers it as a heads-up overlay",
    );
    assert.equal(capturedMessages[0].sound, "default", "sound must be set for audible ring");
    assert.equal(capturedMessages[0].to, "ExponentPushToken[callDevice]");
  });

  it("non-call pushes do NOT carry priority:\"high\" in the Expo HTTP body", async () => {
    const capturedMessages: any[] = [];

    _setTestFetch(async (_url, init) => {
      const body = JSON.parse((init?.body as string) ?? "null") as any[];
      capturedMessages.push(...body);
      return new Response(
        JSON.stringify({ data: body.map(() => ({ status: "ok", id: "r" })) }),
        { status: 200 },
      );
    });

    const state: FakeState = {
      profiles: [{ id: USER_ID, role: "user", expo_push_token: null }],
      notificationDevices: [
        { id: "dev-trip", user_id: USER_ID, push_token: "ExponentPushToken[tripDevice]", platform: "expo" },
      ],
      notificationPreferences: basePrefs(),
      notificationCategoryPreferences: [],
      notificationDeliveryAttempts: [],
      locationPreferences: [],
      featureFlags: { notifications_enabled: true, push_notifications_enabled: true },
    };
    const client = makeFakeClient(state);

    const router = new NotificationRouter(client);
    // trip.invite_accepted is "important" priority in the template but is NOT
    // an incoming call — it must NOT get priority:"high" in the push payload.
    await router.route(makeNotification() as any); // default: trip.invite_accepted

    assert.equal(capturedMessages.length, 1, "exactly one push message sent");
    assert.notEqual(
      capturedMessages[0].priority,
      "high",
      "non-call notifications must not consume FCM high-priority quota",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// A request the provider refused outright
//
// Expo answering the whole request with a non-2xx status accepted none of its
// messages. 429 declines the request for now, so it is retried through the
// queue; any other 4xx would be refused again, so it is recorded as failed.
// Neither may ever be recorded as sent.
// ─────────────────────────────────────────────────────────────────────────────
describe("sendPushNotification — a request the provider refused", () => {
  for (const [status, retryable] of [[429, true], [400, false], [413, false], [503, true]] as const) {
    it(`HTTP ${status} reports nothing sent, refusedStatus ${status}, retryable ${retryable}`, async () => {
      _setTestFetch(async () => new Response("refused", { status }));
      const result = await sendPushNotification(["ExponentPushToken[tok]"], { title: "T", body: "B" });
      assert.deepEqual(result, { sent: 0, errors: [], retryable, refusedStatus: status });
    });
  }

  for (const [value, wait] of [
    ["90", 90000], ["Fri, 18 Dec 2026 10:02:00 GMT", 120000],
    ["Fri, 18 Dec 2026 09:59:00 GMT", undefined], ["-1", undefined],
    ["", undefined],
    // A wait that was sent and cannot be read as a time, or is too large to be one, is longer
    // than every limit (the push expires): it used to count as no wait, and the retry went out
    // after five seconds, earlier than the provider may have said.
    ["1.5", RETRY_AFTER_UNREADABLE_MS], ["899.5", RETRY_AFTER_UNREADABLE_MS], ["600, 600", RETRY_AFTER_UNREADABLE_MS],
    ["999999999999999999", RETRY_AFTER_UNREADABLE_MS], ["1000000000000000", RETRY_AFTER_UNREADABLE_MS],
    ["1000000000000000000000000000000", RETRY_AFTER_UNREADABLE_MS], ["Friday, 18-Dec-26 10:02:00 GMT", RETRY_AFTER_UNREADABLE_MS],
  ] as const) {
    it(`parses Retry-After ${value} on a transient refusal`, async () => {
      _setTestFetch(async () => new Response("", { status: 503, headers: {
        "Retry-After": value, Date: "Fri, 18 Dec 2026 10:00:00 GMT",
      } }));
      const result = await sendPushNotification(["ExponentPushToken[tok]"], { title: "T", body: "B" });
      assert.equal(result.retryAfterMs, wait);
      assert.equal(result.retryable, true);
    });
  }

  it("an accepted request carries no refusedStatus", async () => {
    _setTestFetch(async () => new Response(JSON.stringify({ data: [{ status: "ok", id: "r" }] }), { status: 200 }));
    const result = await sendPushNotification(["ExponentPushToken[tok]"], { title: "T", body: "B" });
    assert.deepEqual(result, { sent: 1, errors: [], ticketIds: ["r"] });
  });
});

describe("NotificationRouter — a push that reached nobody is never recorded as sent", () => {
  function refusedState(): FakeState {
    return {
      profiles: [{ id: USER_ID, role: "user", expo_push_token: null }],
      notificationDevices: [{ id: "dev-a", user_id: USER_ID, push_token: "ExponentPushToken[devA]", platform: "expo" }],
      notificationPreferences: basePrefs(),
      notificationCategoryPreferences: [],
      notificationDeliveryAttempts: [],
      locationPreferences: [],
      featureFlags: { notifications_enabled: true, push_notifications_enabled: true },
    };
  }
  const pushAttempts = (client: ReturnType<typeof makeFakeClient>) =>
    ((client.__inserted["notification_delivery_attempts"] ?? []) as any[]).filter((a) => a.channel === "push");

  it("HTTP 429 leaves a pending attempt and one retry row", async () => {
    _setTestFetch(async () => new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "75" } }));
    const before = Date.now();
    const client = makeFakeClient(refusedState());
    await new NotificationRouter(client).route(makeNotification() as any);

    assert.deepEqual(pushAttempts(client).map((a) => a.status), ["pending"]);
    const retries = (client.__inserted["push_retry_queue"] ?? []) as any[];
    assert.equal(retries.length, 1, "the rate-limited push must be handed to the existing retry queue");
    assert.deepEqual(retries[0].tokens, ["ExponentPushToken[devA]"]);
    assert.ok(Date.parse(retries[0].next_retry_at) >= before + 75000);
  });

  it("HTTP 400 is recorded as failed, with the status, and is not retried", async () => {
    _setTestFetch(async () => new Response("Bad Request", { status: 400 }));
    const client = makeFakeClient(refusedState());
    await new NotificationRouter(client).route(makeNotification() as any);

    const attempts = pushAttempts(client);
    assert.deepEqual(attempts.map((a) => a.status), ["failed"]);
    assert.equal(attempts[0].error_message, "push provider refused the request (HTTP 400)");
    assert.equal((client.__inserted["push_retry_queue"] ?? []).length, 0, "a request that would be refused again is not queued");
  });

  it("a request in which every address was rejected is recorded as failed, in words the token sweeper does not match", async () => {
    _setTestFetch(async (_url, init) => {
      const messages = JSON.parse((init?.body as string) ?? "[]") as unknown[];
      return new Response(JSON.stringify({
        data: messages.map(() => ({ status: "error", message: "Not registered", details: { error: "DeviceNotRegistered" } })),
      }), { status: 200 });
    });
    const client = makeFakeClient(refusedState());
    await new NotificationRouter(client).route(makeNotification() as any);

    const attempts = pushAttempts(client);
    assert.deepEqual(attempts.map((a) => a.status), ["failed"]);
    // ZombieTokenSweeper removes every device of a user with repeated failed
    // attempts that name DeviceNotRegistered. This row must not feed it.
    assert.doesNotMatch(String(attempts[0].error_message), /DeviceNotRegistered/i);
  });

  it("a request with one address accepted is still recorded as sent", async () => {
    _setTestFetch(async () => new Response(JSON.stringify({ data: [{ status: "ok", id: "r" }] }), { status: 200 }));
    const client = makeFakeClient(refusedState());
    await new NotificationRouter(client).route(makeNotification() as any);
    assert.deepEqual(pushAttempts(client).map((a) => a.status), ["sent"]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// A provider that does not answer in time
//
// The retry worker reclaims a claim after two minutes. A request allowed to
// run longer than that is answered into a claim that no longer exists, so the
// push client gives up first and reports an ordinary retryable failure.
// ─────────────────────────────────────────────────────────────────────────────
describe("sendPushNotification — a provider that does not answer in time", () => {
  afterEach(() => { _setTestPushTimeoutMs(null); });

  it("the limit is far below the retry worker's two-minute stale-claim threshold", () => {
    assert.ok(PUSH_REQUEST_TIMEOUT_MS >= 15_000 && PUSH_REQUEST_TIMEOUT_MS <= 30_000);
  });

  it("gives up on a request that never answers, aborts it, and asks for a retry", async () => {
    _setTestPushTimeoutMs(25);
    let signal: AbortSignal | undefined;
    _setTestFetch((_url, init) => { signal = init?.signal ?? undefined; return new Promise<Response>(() => {}); });
    const result = await sendPushNotification(["ExponentPushToken[tok]"], { title: "T", body: "B" });
    assert.deepEqual(result, { sent: 0, errors: [], retryable: true, outcomeUnknown: true });
    assert.equal(signal?.aborted, true, "the request itself is cancelled, not only abandoned");
  });

  it("a reply inside the limit is unaffected", async () => {
    _setTestPushTimeoutMs(500);
    _setTestFetch(async () => new Response(JSON.stringify({ data: [{ status: "ok", id: "r" }] }), { status: 200 }));
    const result = await sendPushNotification(["ExponentPushToken[tok]"], { title: "T", body: "B" });
    assert.equal(result.sent, 1);
  });

  it("an accepted request whose body never arrives is reported as unconfirmed, like an unreadable body", async () => {
    _setTestPushTimeoutMs(25);
    _setTestFetch(async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) }) as unknown as Response);
    const result = await sendPushNotification(["ExponentPushToken[tok]"], { title: "T", body: "B" });
    assert.deepEqual(result, { sent: 1, errors: [], unconfirmed: true });
  });
});

describe("sendPushNotification — the provider's limit of 100 messages a request", () => {
  const tokens = (n: number) => Array.from({ length: n }, (_, i) => `ExponentPushToken[batch-${i}]`);
  const ok = (n: number) => ({ ok: true, status: 200, json: async () => ({ data: Array.from({ length: n }, (_, i) => ({ status: "ok", id: `t-${i}` })) }) });
  afterEach(() => { _setTestFetch(null); });

  it("100 addresses go in one request; 101 go in two, none larger than 100", async () => {
    const sizes: number[] = [];
    _setTestFetch((async (_url: unknown, init: { body: string }) => { const n = JSON.parse(init.body).length; sizes.push(n); return ok(n); }) as never);
    assert.equal((await sendPushNotification(tokens(100), { title: "t", body: "b" })).sent, 100);
    assert.deepEqual(sizes, [100]);
    sizes.length = 0;
    const result = await sendPushNotification(tokens(101), { title: "t", body: "b" });
    assert.deepEqual(sizes, [100, 1]);
    assert.deepEqual([result.sent, result.errors.length, result.retryable, result.ticketIds?.length], [101, 0, undefined, 101]);
  });

  it("when one request of several is refused for now, only its addresses are named for retry", async () => {
    let call = 0;
    _setTestFetch((async (_url: unknown, init: { body: string }) => {
      const n = JSON.parse(init.body).length;
      return ++call === 2 ? { ok: false, status: 429, headers: new Headers({ "retry-after": "30" }) } : ok(n);
    }) as never);
    const all = tokens(250);
    const result = await sendPushNotification(all, { title: "t", body: "b" });
    assert.equal(result.sent, 150);
    assert.equal(result.retryable, true);
    assert.deepEqual(result.retryTokens, all.slice(100, 200));
    assert.equal(result.retryAfterMs, 30_000);
    assert.equal(result.refusedStatus, undefined, "the send as a whole was not refused");
  });
});

describe("sendPushNotification — a 2xx reply without a ticket for every message", () => {
  afterEach(() => { _setTestFetch(null); });
  const reply = (body: unknown) => { _setTestFetch((async () => ({ ok: true, status: 200, json: async () => body })) as never); };
  const TWO = ["ExponentPushToken[a]", "ExponentPushToken[b]"];

  for (const [name, body, missing] of [
    ["no data field", {}, 2], ["an empty list", { data: [] }, 2], ["one ticket for two messages", { data: [{ status: "ok", id: "t1" }] }, 1],
  ] as const) {
    it(`${name}: unconfirmed, not accepted and not retried`, async () => {
      reply(body);
      const result = await sendPushNotification(TWO, { title: "t", body: "b" });
      assert.deepEqual([result.unconfirmed, result.ticketsMissing, result.retryable, result.ticketIds], [true, missing, undefined, undefined]);
      assert.deepEqual(pushEvidence(result), {}, "no acceptance is claimed");
    });
  }

  it("a ticket for every message is unaffected", async () => {
    reply({ data: [{ status: "ok", id: "t1" }, { status: "ok", id: "t2" }] });
    const result = await sendPushNotification(TWO, { title: "t", body: "b" });
    assert.deepEqual([result.sent, result.unconfirmed, pushEvidence(result).pushTicketAccepted], [2, undefined, true]);
  });
});

describe("sendPushNotification — one limit for the whole provider exchange, and rate-limited messages", () => {
  afterEach(() => { _setTestFetch(null); _setTestPushTimeoutMs(null); _setTestRetryRateLimited(null); });

  it("headers that arrive late leave the body only the rest of the one limit, and the request is aborted", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    _setTestPushTimeoutMs(60);
    let aborted = false;
    let readingBody = false;
    _setTestFetch((async (_url: unknown, init: { signal: AbortSignal }) => {
      init.signal.addEventListener("abort", () => { aborted = true; });
      await new Promise((r) => setTimeout(r, 40));
      return { ok: true, status: 200, json: () => {
        readingBody = true;
        return new Promise(() => {});
      } };
    }) as never);
    const pending = sendPushNotification(["ExponentPushToken[tok]"], { title: "T", body: "B" });
    t.mock.timers.tick(40);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(readingBody, true, "headers arrived at 40 ms");
    t.mock.timers.tick(19);
    assert.equal(aborted, false, "the body has the entire remaining budget");
    t.mock.timers.tick(1);
    assert.equal(aborted, true, "the original deadline still applies at 60 ms");
    const result = await pending;
    assert.deepEqual(result, { sent: 1, errors: [], unconfirmed: true }, "the request was accepted; only the tickets are missing");
  });

  const limited = async () => new Response(JSON.stringify({ data: [
    { status: "ok", id: "t-1" },
    { status: "error", message: "rate", details: { error: "MessageRateExceeded" } },
  ] }), { status: 200 });
  const TOKENS = ["ExponentPushToken[one]", "ExponentPushToken[two]"];

  it("with the setting off, a rate-limited safety push is not retried (the behaviour before owner decision H)", async () => {
    assert.equal(RETRY_RATE_LIMITED_SAFETY_PUSH, true, "owner decision H, 2026-12-18: on as shipped");
    _setTestFetch(limited);
    _setTestRetryRateLimited(false);
    const result = await sendPushNotification(TOKENS, { title: "T", body: "B", data: { category: "safe_return", priority: "urgent" } });
    assert.equal(result.retryable, undefined);
  });

  it("with the setting on, a safety push the provider rate-limited asks for a retry of that address only", async () => {
    _setTestFetch(limited);
    _setTestRetryRateLimited(true);
    const result = await sendPushNotification(TOKENS, { title: "T", body: "B", data: { category: "safe_return", priority: "urgent" } });
    assert.equal(result.sent, 1);
    assert.equal(result.retryable, true);
    assert.deepEqual(result.retryTokens, [TOKENS[1]]);
    assert.equal(result.outcomeUnknown, undefined, "a definite refusal: sending again cannot duplicate");
  });

  it("with the setting on, an ordinary push the provider rate-limited is still not retried", async () => {
    _setTestFetch(limited);
    _setTestRetryRateLimited(true);
    const result = await sendPushNotification(TOKENS, { title: "T", body: "B", data: { category: "trips", priority: "normal" } });
    assert.equal(result.retryable, undefined);
    assert.equal(result.retryTokens, undefined);
  });
});

// ── Review of ca083d7d5 ──────────────────────────────────────────────────────
describe("sendPushNotification — which failures may have been accepted", () => {
  afterEach(() => { _setTestFetch(null); });
  const failing = (code: string) => (async () => { throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) }); }) as never;
  const send = () => sendPushNotification(["ExponentPushToken[tok]"], { title: "T", body: "B" });

  it("a connection that was never made is a definite refusal: retryable, and not 'outcome unknown'", async () => {
    for (const code of ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]) {
      _setTestFetch(failing(code));
      assert.deepEqual(await send(), { sent: 0, errors: [], retryable: true }, code);
    }
  });

  it("a connection that broke after the request left is still 'outcome unknown'", async () => {
    for (const code of ["ECONNRESET", "UND_ERR_SOCKET", "EPIPE"]) {
      _setTestFetch(failing(code));
      assert.deepEqual(await send(), { sent: 0, errors: [], retryable: true, outcomeUnknown: true }, code);
    }
  });

  it("500, 502 and 504 are marked as possibly accepted; 429 and 503 are plain refusals", async () => {
    for (const [status, possible] of [[500, true], [502, true], [504, true], [503, undefined], [429, undefined]] as const) {
      _setTestFetch(async () => new Response("no", { status }));
      const result = await send();
      assert.deepEqual([result.retryable, result.refusedStatus, result.acceptancePossible, result.outcomeUnknown], [true, status, possible, undefined], String(status));
    }
  });
});

describe("NotificationRouter — after queueing a retry", () => {
  afterEach(() => { _setTestFetch(null); });
  const devices = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `dev-${i}`, user_id: USER_ID, push_token: `ExponentPushToken[many-${i}]`, platform: "expo" }));
  const state = (n: number): FakeState => ({
    profiles: [{ id: USER_ID, role: "user", expo_push_token: null }],
    notificationDevices: devices(n),
    notificationPreferences: basePrefs(),
    notificationCategoryPreferences: [],
    notificationDeliveryAttempts: [],
    locationPreferences: [],
    featureFlags: { notifications_enabled: true, push_notifications_enabled: true },
  });

  // The dead address was InvalidCredentials before owner decision J (2026-12-18); only DeviceNotRegistered is dead now.
  it("dead addresses named by the answered request are cleared although another request is queued for retry", async () => {
    _setTestFetch((async (_url: unknown, init: { body: string }) => {
      const n = JSON.parse(init.body).length;
      return n === 100
        ? new Response(JSON.stringify({ data: Array.from({ length: n }, (_, i) => (i === 7 ? { status: "error", message: "gone", details: { error: "DeviceNotRegistered" } } : { status: "ok", id: `t-${i}` })) }), { status: 200 })
        : new Response("busy", { status: 503 });
    }) as never);
    const client = makeFakeClient(state(101));
    await new NotificationRouter(client).route(makeNotification() as any);
    const retries = (client.__inserted["push_retry_queue"] ?? []) as any[];
    assert.deepEqual(retries.map((r) => r.tokens), [["ExponentPushToken[many-100]"]], "only the refused request's address is queued");
    assert.deepEqual((client.__deleted["notification_devices"] ?? []).map((d: any) => d.push_token), ["ExponentPushToken[many-7]"]);
  });

  it("a 502 on the first dispatch is queued with the mark that it may have been accepted; a 503 is not", async () => {
    for (const [status, mark] of [[502, true], [503, undefined]] as const) {
      _setTestFetch(async () => new Response("no", { status }));
      const client = makeFakeClient(state(1));
      await new NotificationRouter(client).route(makeNotification() as any);
      const retries = (client.__inserted["push_retry_queue"] ?? []) as any[];
      assert.deepEqual([retries.length, retries[0]?.payload.outcomeUnknown, retries[0]?.payload.lostReplies], [1, mark, undefined], String(status));
    }
  });
});

// ── Review of 77eb62e79: one failed read on the first dispatch ───────────────
describe("NotificationRouter — a safety push is not lost to one failed read on its first dispatch", () => {
  let fetched = 0;
  let alarms: string[] = [];
  const DOWN = { message: "db down" };
  const SAFETY = { category: "safe_return", eventType: "safe_return.trusted_circle_alert", priority: "urgent" };
  const baseState = (tokens: string[] = ["ExponentPushToken[devA]"]): FakeState => ({
    profiles: [{ id: USER_ID, role: "user", expo_push_token: null }],
    notificationDevices: tokens.map((push_token, i) => ({ id: `dev-${i}`, user_id: USER_ID, push_token, platform: "expo" })),
    notificationPreferences: basePrefs(),
    notificationCategoryPreferences: [],
    notificationDeliveryAttempts: [],
    locationPreferences: [],
    featureFlags: { notifications_enabled: true, push_notifications_enabled: true },
  });
  /** The fake client with chosen reads or inserts failing, as a database that answers an error would. */
  function client(fail: { reads?: string[]; inserts?: string[] }, state = baseState()) {
    const c = makeFakeClient(state);
    const from = c.from;
    c.from = (table: string) => {
      const b = from(table);
      let kind: "read" | "insert" | "other" = "read";
      for (const op of ["insert", "update", "upsert", "delete"] as const) {
        const real = b[op];
        b[op] = (...a: unknown[]) => { kind = op === "insert" ? "insert" : "other"; return real(...a); };
      }
      const failed = () => (kind === "read" ? fail.reads : kind === "insert" ? fail.inserts : undefined)?.includes(table);
      for (const end of ["maybeSingle", "single"] as const) {
        const real = b[end];
        b[end] = () => (failed() ? Promise.resolve({ data: null, error: DOWN }) : real());
      }
      const then = b.then;
      b.then = (onF: unknown, onR: unknown) => (failed() ? Promise.resolve({ data: null, error: DOWN, count: null }).then(onF as never, onR as never) : then(onF, onR));
      return b;
    };
    return c;
  }
  const attempts = (c: ReturnType<typeof makeFakeClient>) =>
    ((c.__inserted["notification_delivery_attempts"] ?? []) as any[]).filter((a) => a.channel === "push").map((a) => [a.status, a.error_message]);
  const retries = (c: ReturnType<typeof makeFakeClient>) => (c.__inserted["push_retry_queue"] ?? []) as any[];

  before(async () => {
    const { _setTestRouterAlarm } = await import("../services/notifications/NotificationRouter.js");
    _setTestRouterAlarm((_fields, message) => { alarms.push(message); });
  });
  after(async () => {
    const { _setTestRouterAlarm } = await import("../services/notifications/NotificationRouter.js");
    _setTestRouterAlarm(null);
  });
  afterEach(() => { _setTestFetch(null); fetched = 0; alarms = []; });
  const countingFetch = (status = 200) => _setTestFetch((async (_u: unknown, init: { body: string }) => {
    fetched++;
    return status === 200
      ? new Response(JSON.stringify({ data: JSON.parse(init.body).map((_m: unknown, i: number) => ({ status: "ok", id: `t-${i}` })) }), { status: 200 })
      : new Response("no", { status });
  }) as never);

  it("push switch unreadable: a safety push is queued for the retry worker and is not recorded as switched off", async () => {
    countingFetch();
    const c = client({ reads: ["feature_flags"] });
    await new NotificationRouter(c).route(makeNotification(SAFETY) as any);
    assert.equal(fetched, 0, "nothing is sent while the switch cannot be read");
    assert.deepEqual(attempts(c), [["suppressed", "push switch unreadable; queued for retry"]]);
    assert.equal(retries(c).length, 1, "the retry worker reads the switch again and sends");
    assert.deepEqual([retries(c)[0].notification_id, retries(c)[0].payload.data.category, retries(c)[0].last_error], [NOTIF_ID, "safe_return", "push switch unreadable"]);
  });

  it("push switch unreadable: an ordinary push is not queued, and its record names the outage, not the switch position", async () => {
    countingFetch();
    const c = client({ reads: ["feature_flags"] });
    await new NotificationRouter(c).route(makeNotification() as any);
    assert.deepEqual([fetched, retries(c).length], [0, 0]);
    assert.deepEqual(attempts(c), [["suppressed", "push switch unreadable"]]);
  });

  it("a switch that really is off still suppresses a safety push, with nothing queued", async () => {
    countingFetch();
    const state = baseState();
    state.featureFlags = { notifications_enabled: true, push_notifications_enabled: false };
    const c = client({}, state);
    await new NotificationRouter(c).route(makeNotification(SAFETY) as any);
    assert.deepEqual([fetched, retries(c).length], [0, 0]);
    assert.deepEqual(attempts(c), [["suppressed", "push_notifications_enabled=false"]]);
  });

  it("device table unreadable: a safety push is queued; an ordinary one ends failed as before", async () => {
    countingFetch();
    const safety = client({ reads: ["notification_devices"] });
    await new NotificationRouter(safety).route(makeNotification(SAFETY) as any);
    assert.equal(fetched, 0);
    assert.deepEqual(attempts(safety), [["failed", "push_tokens_unreadable"]], "the record of this dispatch is unchanged");
    assert.equal(retries(safety).length, 1, "and the retry worker, which reads the registry itself, is given the push");
    assert.deepEqual(retries(safety)[0].tokens, []);

    const ordinary = client({ reads: ["notification_devices"] });
    await new NotificationRouter(ordinary).route(makeNotification() as any);
    assert.deepEqual(attempts(ordinary), [["failed", "push_tokens_unreadable"]]);
    assert.equal(retries(ordinary).length, 0);
  });

  it("the queue insert fails after a 503: one ALARM for a safety push, none for an ordinary one", async () => {
    countingFetch(503);
    await assert.rejects(new NotificationRouter(client({ inserts: ["push_retry_queue"] })).route(makeNotification(SAFETY) as any));
    assert.equal(alarms.length, 1);
    // The insert may have been stored with its reply lost, so the line does not claim that nothing will send it.
    assert.match(alarms[0]!, /ALARM — a safety push may not be queued for retry/);
    assert.doesNotMatch(alarms[0]!, /nothing will send it/);
    alarms = [];
    await assert.rejects(new NotificationRouter(client({ inserts: ["push_retry_queue"] })).route(makeNotification() as any));
    assert.deepEqual(alarms, []);
  });

  it("no address the provider client would send to is 'no push tokens', not a push recorded as sent", async () => {
    countingFetch();
    const c = client({}, baseState(["fcm:not-an-expo-address"]));
    await new NotificationRouter(c).route(makeNotification(SAFETY) as any);
    assert.equal(fetched, 0);
    assert.deepEqual(attempts(c), [["suppressed", "no push tokens"]]);
  });

  it("the addresses the provider took on the first dispatch are stored with the queued retry", async () => {
    _setTestFetch((async (_u: unknown, init: { body: string }) => {
      const n = JSON.parse(init.body).length;
      return n === 100
        ? new Response(JSON.stringify({ data: Array.from({ length: n }, (_, i) => (i === 7 ? { status: "error", message: "gone", details: { error: "DeviceNotRegistered" } } : { status: "ok", id: `t-${i}` })) }), { status: 200 })
        : new Response("busy", { status: 503 });
    }) as never);
    const many = Array.from({ length: 101 }, (_, i) => `ExponentPushToken[many-${i}]`);
    const c = client({}, baseState(many));
    await new NotificationRouter(c).route(makeNotification(SAFETY) as any);
    const row = retries(c)[0];
    assert.deepEqual(row.tokens, [many[100]]);
    assert.equal(row.payload.accepted.length, 99, "100 answered, one of them dead");
    assert.ok(!row.payload.accepted.includes(many[7]) && !row.payload.accepted.includes(many[100]));
  });
});
