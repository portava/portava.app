/**
 * Notifications system tests
 *
 * Tests the full notification pipeline:
 * - Privacy guard: GPS strip, Ghost Mode, pending member, removed member
 * - Preference service: quiet hours, safety override, category prefs
 * - Deduplication: message coalescence, nearby throttle, compass rate limit
 * - NotificationService: creation, list, mark-read, expire
 * - API routes: create, list, unread count, mark-read, preferences, devices
 * - Admin routes: account notice, delivery attempts, templates
 *
 * Run: node --import tsx/esm --test src/test/notifications.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient, _setTestTagDisplayKey } from "../lib/supabase.js";
import notificationsRouter from "../routes/notifications.js";
import { stripGPSCoordinates } from "../services/notifications/NotificationPrivacyGuard.js";
import { NotificationPrivacyGuard } from "../services/notifications/NotificationPrivacyGuard.js";
import { NotificationPreferenceService } from "../services/notifications/NotificationPreferenceService.js";
import { NotificationDeduplicationService } from "../services/notifications/NotificationDeduplicationService.js";
import { NotificationService } from "../services/notifications/NotificationService.js";
import { TEMPLATES, getTemplate, renderTemplate } from "../services/notifications/NotificationTemplateService.js";

// ── Test server ───────────────────────────────────────────────────────────────

let server: http.Server;
let base: string;
let baselineClient: ReturnType<typeof makeFakeClient>;

const FAKE_TOKEN   = "notif-test-token";
const USER_ID      = "00000000-0001-0001-0001-000000000001";
const OTHER_ID     = "00000000-0002-0002-0002-000000000002";
const ADMIN_TOKEN  = "notif-admin-token";
const ADMIN_ID     = "00000000-0003-0003-0003-000000000003";
const TRIP_ID      = "00000000-0004-0004-0004-000000000004";
const NOTIF_ID     = "00000000-0005-0005-0005-000000000005";
const DEVICE_ID    = "00000000-0006-0006-0006-000000000006";

function req(
  method: string,
  path: string,
  body?: unknown,
  token: string = FAKE_TOKEN,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const payload = body ? JSON.stringify(body) : undefined;
    const r = http.request(
      {
        hostname: url.hostname,
        port: Number(url.port),
        path: url.pathname + url.search,
        method,
        headers: {
          "content-type": "application/json",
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

// ── Fake client ───────────────────────────────────────────────────────────────

interface FakeState {
  tagDisplayRevision?: string;
  profiles?: Array<{ id: string; tag_permission?: string; role?: string; expo_push_token?: string | null }>;
  notifications?: Array<Record<string, any>>;
  notificationPreferences?: Array<Record<string, any>>;
  notificationCategoryPreferences?: Array<Record<string, any>>;
  notificationDeliveryAttempts?: Array<Record<string, any>>;
  notificationDevices?: Array<Record<string, any>>;
  tripMembers?: Array<{ user_id: string; trip_id: string; role: string }>;
  locationPreferences?: Array<{ user_id: string; location_mode: string }>;
  featureFlags?: Record<string, boolean>;
}

function makeFakeClient(state: FakeState = {}) {
  const inserted: Record<string, any[]> = {};
  const updated:  Record<string, any[]> = {};

  function getRows(table: string): any[] {
    if (table === "tag_display_revision") return state.tagDisplayRevision ? [{ singleton: true, revision: state.tagDisplayRevision }] : [];
    if (table === "profiles")                           return state.profiles ?? [];
    if (table === "notifications")                      return state.notifications ?? [];
    if (table === "notification_preferences")           return state.notificationPreferences ?? [];
    if (table === "notification_category_preferences")  return state.notificationCategoryPreferences ?? [];
    if (table === "notification_delivery_attempts")     return state.notificationDeliveryAttempts ?? [];
    if (table === "notification_devices")               return state.notificationDevices ?? [];
    if (table === "trip_members")                       return state.tripMembers ?? [];
    if (table === "location_preferences")               return state.locationPreferences ?? [];
    if (table === "feature_flags")
      return Object.entries(state.featureFlags ?? {}).map(([flag, enabled]) => ({ flag, enabled }));
    return [];
  }

  function builder(table: string) {
    let rows = getRows(table);
    let pendingInsert: any = null;
    let pendingUpdate: any = null;
    const filters: Array<(r: any) => boolean> = [];
    let _limit: number | null = null;
    let countMode = false;

    const b: any = {
      select(_cols?: string, opts?: any) {
        if (opts?.count === "exact") countMode = true;
        return b;
      },
      insert(row: any) {
        pendingInsert = row;
        if (!inserted[table]) inserted[table] = [];
        if (Array.isArray(row)) inserted[table].push(...row);
        else inserted[table].push(row);
        return b;
      },
      update(patch: any) {
        pendingUpdate = patch;
        if (!updated[table]) updated[table] = [];
        return b;
      },
      upsert(row: any) { pendingInsert = row; return b; },
      delete() { return b; },
      eq(col: string, val: any)     { filters.push((r) => r[col] === val); return b; },
      neq(col: string, val: any)    { filters.push((r) => r[col] !== val); return b; },
      in(col: string, vals: any[])  { filters.push((r) => vals.includes(r[col])); return b; },
      is(col: string, val: any)     { filters.push((r) => val === null ? r[col] == null : r[col] === val); return b; },
      gt(col: string, val: any)     { filters.push((_r) => true); return b; }, // simplified
      lt(col: string, val: any)     { filters.push((_r) => true); return b; },
      or(_expr: string)             { return b; }, // simplified
      ilike(col: string, pat: string) { return b; },
      abortSignal() { return b; },
      order()  { return b; },
      limit(n: number) { _limit = n; return b; },
      range()  { return b; },
      head()   { return b; },
      maybeSingle() { return resolve(true); },
      single()      { return resolve(false); },
      then(onF: any, onR: any) { return resolveList().then(onF, onR); },
    };

    function getFiltered(): any[] {
      return rows.filter((r) => filters.every((f) => f(r)));
    }

    async function resolve(maybe: boolean) {
      if (pendingInsert) {
        const row = Array.isArray(pendingInsert) ? pendingInsert[0] : pendingInsert;
        return { data: { id: `${table}-new`, ...row }, error: null };
      }
      if (pendingUpdate) {
        const matched = getFiltered();
        return { data: matched[0] ? { ...matched[0], ...pendingUpdate } : null, error: null };
      }
      const matched = getFiltered();
      const result = maybe ? (matched[0] ?? null) : matched[0] ?? null;
      return { data: result, error: null };
    }

    async function resolveList() {
      if (pendingInsert) {
        const row = Array.isArray(pendingInsert) ? pendingInsert[0] : pendingInsert;
        return { data: { id: `${table}-new`, ...row }, error: null };
      }
      if (pendingUpdate) {
        return { data: getFiltered(), error: null };
      }
      const matched = getFiltered();
      const data = _limit ? matched.slice(0, _limit) : matched;
      if (countMode) return { data, count: matched.length, error: null };
      return { data, error: null };
    }

    return b;
  }

  const client: any = {
    from: builder,
    auth: {
      getUser: async (token: string) => {
        if (token === FAKE_TOKEN)  return { data: { user: { id: USER_ID } }, error: null };
        if (token === ADMIN_TOKEN) return { data: { user: { id: ADMIN_ID } }, error: null };
        return { data: { user: null }, error: { message: "invalid" } };
      },
    },
    __inserted: inserted,
    __updated: updated,
  };
  return client;
}

function makeApp(state: FakeState) {
  const client = makeFakeClient(state);
  _setTestClient(client, true);
  _setTestServiceClient(client);

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use("/api", notificationsRouter);
  return { app, client };
}

// ── Test suite ────────────────────────────────────────────────────────────────

before(async () => {
  const state: FakeState = {
    profiles: [
      { id: USER_ID,  role: "user",  expo_push_token: "ExponentPushToken[user1]" },
      { id: ADMIN_ID, role: "admin", expo_push_token: null },
    ],
    notifications: [
      {
        id: NOTIF_ID,
        user_id:       USER_ID,
        category:      "trips",
        event_type:    "trip.invite_received",
        priority:      "important",
        title:         "Alice invited you to a trip",
        body:          "Join \"Thailand Adventure\"",
        action_url:    `/trip/${TRIP_ID}`,
        read_at:       null,
        dismissed_at:  null,
        expires_at:    null,
        created_at:    new Date().toISOString(),
        metadata:      {},
        privacy_level: "standard",
        source_type:   "trip",
        source_id:     TRIP_ID,
        actor_id:      OTHER_ID,
        image_url:     null,
      },
    ],
    notificationDevices: [
      { id: DEVICE_ID, user_id: USER_ID, push_token: "ExponentPushToken[dev1]", platform: "expo" },
    ],
    notificationPreferences: [
      {
        user_id:            USER_ID,
        push_enabled:       true,
        email_enabled:      false,
        in_app_enabled:     true,
        digests_enabled:    false,
        safety_override:    true,
        quiet_hours_enabled: false,
        quiet_start:        "22:00",
        quiet_end:          "08:00",
        message_previews:   true,
        location_previews:  false,
      },
    ],
    notificationDeliveryAttempts: [
      { id: "attempt-1", notification_id: NOTIF_ID, user_id: USER_ID, channel: "push", status: "sent", created_at: new Date().toISOString() },
      { id: "attempt-2", notification_id: NOTIF_ID, user_id: USER_ID, channel: "in_app", status: "sent", created_at: new Date().toISOString() },
    ],
    tripMembers: [
      { user_id: USER_ID, trip_id: TRIP_ID, role: "member" },
    ],
    locationPreferences: [],
    featureFlags: {
      notifications_enabled:      true,
      push_notifications_enabled: true,
    },
  };

  const { app, client } = makeApp(state);
  baselineClient = client;
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});

after(() => new Promise<void>((r) => server.close(r)));

// ─────────────────────────────────────────────────────────────────────────────
// 1. Privacy Guard: GPS coordinate stripping
// ─────────────────────────────────────────────────────────────────────────────
describe("NotificationPrivacyGuard", () => {
  it("strips decimal GPS coordinates from body", () => {
    const result = stripGPSCoordinates("You are at 13.7563, 100.5018 right now.");
    assert.ok(!result.includes("13.7563"), "lat should be stripped");
    assert.ok(!result.includes("100.5018"), "lng should be stripped");
    assert.ok(result.includes("[location]"), "placeholder should appear");
  });

  it("strips lat/lng label patterns", () => {
    const result = stripGPSCoordinates("lat: 51.5074, lng: -0.1278");
    assert.ok(!result.includes("51.5074"));
    assert.ok(!result.includes("-0.1278"));
  });

  it("leaves plain text unmodified", () => {
    const text = "Meet at the airport lobby";
    assert.equal(stripGPSCoordinates(text), text);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Privacy Guard: Ghost Mode suppression
// ─────────────────────────────────────────────────────────────────────────────
describe("NotificationPrivacyGuard — Ghost Mode", () => {
  it("blocks location notification when sender is in Ghost Mode", async () => {
    const state: FakeState = {
      locationPreferences: [{ user_id: OTHER_ID, location_mode: "ghost" }],
      tripMembers: [],
    };
    const client = makeFakeClient(state);
    const guard = new NotificationPrivacyGuard(client);
    const result = await guard.sanitise("Alice is nearby", "Alice is 100m away", {
      recipientId: USER_ID,
      senderId:    OTHER_ID,
      category:    "location",
      eventType:   "location.nearby_traveler",
    });
    assert.equal(result.blocked, true);
    assert.equal(result.blockReason, "ghost_mode");
    assert.equal(result.privacyLevel, "ghost_hidden");
  });

  it("allows location notification when sender is NOT in Ghost Mode", async () => {
    const state: FakeState = {
      locationPreferences: [{ user_id: OTHER_ID, location_mode: "standard" }],
      tripMembers: [],
    };
    const client = makeFakeClient(state);
    const guard = new NotificationPrivacyGuard(client);
    const result = await guard.sanitise("Alice is nearby", "Alice is in Bangkok", {
      recipientId: USER_ID,
      senderId:    OTHER_ID,
      category:    "location",
      eventType:   "location.nearby_traveler",
    });
    assert.equal(result.blocked, false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Privacy Guard: pending member does not receive private plan location
// ─────────────────────────────────────────────────────────────────────────────
describe("NotificationPrivacyGuard — pending member", () => {
  it("blocks plan.item_added for invited (pending) trip member", async () => {
    const state: FakeState = {
      locationPreferences: [],
      tripMembers: [{ user_id: USER_ID, trip_id: TRIP_ID, role: "invited" }],
    };
    const client = makeFakeClient(state);
    const guard = new NotificationPrivacyGuard(client);
    const result = await guard.sanitise("New stop added", "Alice added Wat Pho", {
      recipientId: USER_ID,
      category:    "plans",
      eventType:   "plan.item_added",
      tripId:      TRIP_ID,
    });
    assert.equal(result.blocked, true);
    assert.equal(result.blockReason, "pending_member");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Privacy Guard: removed trip member stops receiving updates
// ─────────────────────────────────────────────────────────────────────────────
describe("NotificationPrivacyGuard — removed member", () => {
  it("blocks trip notification for a user with no trip_members row", async () => {
    const state: FakeState = {
      locationPreferences: [],
      tripMembers: [], // no row = removed
    };
    const client = makeFakeClient(state);
    const guard = new NotificationPrivacyGuard(client);
    const result = await guard.sanitise("Plan updated", "A stop was changed", {
      recipientId: USER_ID,
      category:    "plans",
      eventType:   "plan.item_updated",
      tripId:      TRIP_ID,
    });
    assert.equal(result.blocked, true);
    assert.equal(result.blockReason, "removed_from_trip");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Privacy Guard: trust notification hides reporter identity
// ─────────────────────────────────────────────────────────────────────────────
describe("NotificationPrivacyGuard — trust reporter identity", () => {
  it("strips reporter name from trust notification body", async () => {
    const client = makeFakeClient({});
    const guard = new NotificationPrivacyGuard(client);
    const result = await guard.sanitise(
      "Report received",
      "You were reported by Alice Smith. Reporter: Alice",
      { recipientId: USER_ID, category: "trust", eventType: "trust.report_received" },
    );
    assert.ok(!result.body.includes("Alice"), "reporter name should be stripped");
    assert.ok(result.body.toLowerCase().includes("protected") || result.body.includes("[protected]"));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. Privacy Guard: push preview excludes live-share coordinates
// ─────────────────────────────────────────────────────────────────────────────
describe("NotificationPrivacyGuard — live-share push preview", () => {
  it("replaces body with safe message for live-share push previews", async () => {
    const client = makeFakeClient({});
    const guard = new NotificationPrivacyGuard(client);
    const result = await guard.sanitise(
      "Alice shared their location",
      "Alice is at 13.7563, 100.5018",
      {
        recipientId: USER_ID,
        category:    "location",
        eventType:   "location.live_share_started",
        isLiveShare: true,
        isPushPreview: true,
      },
    );
    assert.ok(!result.body.includes("13.7563"), "exact coordinates should not appear");
    assert.ok(result.body.includes("Live location"), "safe message expected");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. Preference Service: quiet hours suppress push for non-urgent
// ─────────────────────────────────────────────────────────────────────────────
describe("NotificationPreferenceService — quiet hours", () => {
  it("blocks push channel when quiet hours is active and priority is normal", () => {
    const svc = new NotificationPreferenceService({} as any);
    const prefs = {
      userId: USER_ID,
      pushEnabled: true,
      emailEnabled: false,
      inAppEnabled: true,
      digestsEnabled: false,
      safetyOverride: true,
      quietHoursEnabled: true,
      quietStart: "00:00", // start at midnight
      quietEnd:   "00:00", // start == end: the whole day (the end bound is exclusive, so "23:59" left the last minute of every day un-quiet)
      messagePreviews: true,
      locationPreviews: false,
    };
    const channels = svc.filterChannels(['in_app', 'push'], prefs, undefined, 'normal');
    assert.ok(channels.includes('in_app'),  'in_app should pass');
    assert.ok(!channels.includes('push'),   'push should be blocked during quiet hours');
  });

  it("allows push for urgent even during quiet hours (safety override)", () => {
    const svc = new NotificationPreferenceService({} as any);
    const prefs = {
      userId: USER_ID,
      pushEnabled: true,
      emailEnabled: false,
      inAppEnabled: true,
      digestsEnabled: false,
      safetyOverride: true,
      quietHoursEnabled: true,
      quietStart: "00:00",
      quietEnd:   "00:00",
      messagePreviews: true,
      locationPreviews: false,
    };
    const channels = svc.filterChannels(['in_app', 'push'], prefs, undefined, 'urgent');
    assert.ok(channels.includes('push'), 'urgent push should bypass quiet hours via safety override');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. Preference Service: safety override allows push even when globally off
// ─────────────────────────────────────────────────────────────────────────────
describe("NotificationPreferenceService — safety override", () => {
  it("allows push for urgent even when pushEnabled=false (safety override)", () => {
    const svc = new NotificationPreferenceService({} as any);
    const prefs = {
      userId: USER_ID,
      pushEnabled: false, // globally off
      emailEnabled: false,
      inAppEnabled: true,
      digestsEnabled: false,
      safetyOverride: true,
      quietHoursEnabled: false,
      quietStart: "22:00",
      quietEnd:   "08:00",
      messagePreviews: true,
      locationPreviews: false,
    };
    const channels = svc.filterChannels(['in_app', 'push'], prefs, undefined, 'urgent');
    assert.ok(channels.includes('push'), 'safety override should allow urgent push');
  });

  it("blocks push for normal priority when pushEnabled=false", () => {
    const svc = new NotificationPreferenceService({} as any);
    const prefs = {
      userId: USER_ID,
      pushEnabled: false,
      emailEnabled: false,
      inAppEnabled: true,
      digestsEnabled: false,
      safetyOverride: true,
      quietHoursEnabled: false,
      quietStart: "22:00",
      quietEnd:   "08:00",
      messagePreviews: true,
      locationPreviews: false,
    };
    const channels = svc.filterChannels(['in_app', 'push'], prefs, undefined, 'normal');
    assert.ok(!channels.includes('push'), 'push should be blocked when off and not urgent');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 9. Preference Service: category preferences respected
// ─────────────────────────────────────────────────────────────────────────────
describe("NotificationPreferenceService — category preferences", () => {
  it("blocks push for category when category push is disabled", () => {
    const svc = new NotificationPreferenceService({} as any);
    const prefs = {
      userId: USER_ID, pushEnabled: true, emailEnabled: false, inAppEnabled: true,
      digestsEnabled: false, safetyOverride: true, quietHoursEnabled: false,
      quietStart: "22:00", quietEnd: "08:00", messagePreviews: true, locationPreviews: false,
    };
    const catPref = { category: 'pulse' as const, inAppEnabled: true, pushEnabled: false, emailEnabled: false, digestEnabled: false };
    const channels = svc.filterChannels(['in_app', 'push'], prefs, catPref, 'normal');
    assert.ok(channels.includes('in_app'), 'in_app should pass');
    assert.ok(!channels.includes('push'),  'push should be blocked by category pref');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 10. Deduplication: message coalescence
// ─────────────────────────────────────────────────────────────────────────────
describe("NotificationDeduplicationService — message coalescence", () => {
  it("coalesces telegraph.message within the time window", async () => {
    // The fake client returns a notification row for the same thread
    const state: FakeState = {
      notifications: [
        {
          id: "old-notif",
          user_id: USER_ID,
          category: "telegraph",
          source_type: "thread",
          source_id: "thread-123",
          created_at: new Date().toISOString(),
        },
      ],
    };
    const client = makeFakeClient(state);
    const svc = new NotificationDeduplicationService(client);
    const result = await svc.check({
      userId:     USER_ID,
      category:   "telegraph",
      eventType:  "telegraph.message",
      sourceType: "thread",
      sourceId:   "thread-123",
    });
    assert.equal(result.isDuplicate, true);
    assert.equal(result.reason, "message_coalesced");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 11. Template Service: templates defined for all 13 categories
// ─────────────────────────────────────────────────────────────────────────────
describe("NotificationTemplateService", () => {
  const ALL_CATEGORIES = [
    'plans','trips','telegraph','safe_return','location','trip_crew',
    'compass','pulse','passport','hidden_gems','trust','airport','admin',
  ];

  it("has at least one template per category", () => {
    for (const cat of ALL_CATEGORIES) {
      const found = TEMPLATES.some((t) => t.category === cat);
      assert.ok(found, `No template found for category: ${cat}`);
    }
  });

  it("renders trip.invite_received template", () => {
    const rendered = renderTemplate("trip.invite_received", { actor: "Alice", tripTitle: "Thailand Adventure", destination: "Bangkok" });
    assert.ok(rendered, "should render");
    assert.ok(rendered!.title.includes("Alice"), "title should include actor");
    // Body must be privacy-safe (generic) — no trip title or destination on the lock screen.
    assert.ok(!rendered!.body.includes("Thailand Adventure"), "body must NOT include trip title (privacy)");
    assert.ok(!rendered!.body.includes("Bangkok"), "body must NOT include destination (privacy)");
    assert.ok(rendered!.body.length > 0, "body must not be empty");
    assert.equal(rendered!.category, "trips");
    assert.equal(rendered!.priority, "important");
  });

  it("renders safe_return.reminder template with correct priority", () => {
    const rendered = renderTemplate("safe_return.reminder", {});
    assert.ok(rendered);
    assert.equal(rendered!.priority, "urgent");
    assert.ok(rendered!.channels.includes("push"), "safe return should push");
  });

  it("returns null for unknown event type", () => {
    const rendered = renderTemplate("unknown.event.type.xyz", {});
    assert.equal(rendered, null);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 12. API: GET /me/notifications — list unread Activity Center
// ─────────────────────────────────────────────────────────────────────────────
describe("GET /api/me/notifications", () => {
  it("returns notifications for authenticated user", async () => {
    const r = await req("GET", "/api/me/notifications");
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body.notifications), "should have notifications array");
    assert.ok(r.body.notifications.length >= 1, "should have at least 1 notification");
    const n = r.body.notifications[0];
    assert.equal(n.userId, USER_ID);
    assert.ok(n.title, "should have title");
    assert.ok(n.body, "should have body");
    assert.ok(n.category, "should have category");
    assert.ok(n.priority, "should have priority");
  });

  it("returns 401 for unauthenticated request", async () => {
    const r = await req("GET", "/api/me/notifications", undefined, "bad-token");
    assert.equal(r.status, 401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 13. API: GET /me/notifications/unread-count
// ─────────────────────────────────────────────────────────────────────────────
describe("GET /api/me/notifications/unread-count", () => {
  it("returns a numeric unread count", async () => {
    const r = await req("GET", "/api/me/notifications/unread-count");
    assert.equal(r.status, 200);
    assert.equal(typeof r.body.unreadCount, "number");
    assert.equal(r.body.ordinaryUnreadCount + r.body.memoryTagUnreadCount, r.body.unreadCount);
    assert.equal(r.body.viewerId, USER_ID);
  });
});

it("unread Memory notices require the migrated database and a current display choice; ordinary notices survive", async () => {
  const subject = { id: USER_ID, tag_permission: "anyone" };
  const ordinary = { user_id: USER_ID, event_type: "trip.invite_received", read_at: null, dismissed_at: null };
  const tag = { ...ordinary, event_type: "trip.memory_tagged" };
  const client = makeFakeClient({ profiles: [subject], notifications: [
    ordinary, tag, { ...tag, read_at: "already" }, { ...tag, dismissed_at: "removed" }, { ...tag, user_id: ADMIN_ID },
  ] });
  client.rpc = async (name: string, args: Record<string, unknown>) => {
    assert.equal(name, "memory_tag_notice_allowed");
    assert.deepEqual(args, { p_recipient: USER_ID, p_memory_id: null });
    return { data: false, error: null };
  };
  const service = new NotificationService(client);
  const parts = (memoryTagUnreadCount: number) => ({ unreadCount: 1 + memoryTagUnreadCount, ordinaryUnreadCount: 1, memoryTagUnreadCount });
  assert.deepEqual(await service.getUnreadCount(USER_ID, true), parts(1));
  assert.equal(await service.getUnreadCount(USER_ID), 2);
  subject.tag_permission = "nobody";
  assert.deepEqual(await service.getUnreadCount(USER_ID, true), parts(0));
  const { RealtimeActivityService, activityBus } = await import("../services/notifications/RealtimeActivityService.js");
  const messages: unknown[] = [];
  const unsubscribe = activityBus.subscribe(event => {
    if (event.type === "unread_count.updated" && event.userId === USER_ID) messages.push(event.payload);
  });
  try {
    await new RealtimeActivityService(client).emitUnreadUpdate(USER_ID);
    assert.deepEqual(messages, [parts(0)]);
  } finally { unsubscribe(); }
  subject.tag_permission = "anyone";
  client.rpc = async () => ({ data: null, error: { code: "PGRST202" } });
  assert.deepEqual(await service.getUnreadCount(USER_ID, true), parts(0));
  assert.equal(await service.getUnreadCount(USER_ID), 1);
});

// ─────────────────────────────────────────────────────────────────────────────
// 14. API: POST /me/notifications/:id/read — mark-read updates count
// ─────────────────────────────────────────────────────────────────────────────
describe("POST /api/me/notifications/:id/read", () => {
  it("marks a notification read", async () => {
    const r = await req("POST", `/api/me/notifications/${NOTIF_ID}/read`);
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 15. API: POST /me/notifications/read-all
// ─────────────────────────────────────────────────────────────────────────────
describe("POST /api/me/notifications/read-all", () => {
  it("marks all notifications read", async () => {
    const r = await req("POST", "/api/me/notifications/read-all", {});
    assert.equal(r.status, 200);
    assert.equal(typeof r.body.marked, "number");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 16. API: POST /me/notifications/:id/dismiss
// ─────────────────────────────────────────────────────────────────────────────
describe("POST /api/me/notifications/:id/dismiss", () => {
  it("dismisses a notification", async () => {
    const r = await req("POST", `/api/me/notifications/${NOTIF_ID}/dismiss`);
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 17. API: GET & PUT /me/notification-preferences
// ─────────────────────────────────────────────────────────────────────────────
describe("GET/PUT /api/me/notification-preferences", () => {
  it("returns preferences object", async () => {
    const r = await req("GET", "/api/me/notification-preferences");
    assert.equal(r.status, 200);
    assert.ok(r.body.preferences, "should have preferences");
    assert.equal(typeof r.body.preferences.pushEnabled, "boolean");
    assert.equal(typeof r.body.preferences.quietHoursEnabled, "boolean");
  });

  it("updates preferences", async () => {
    const r = await req("PUT", "/api/me/notification-preferences", {
      pushEnabled: false,
      quietHoursEnabled: true,
      quietStart: "21:00",
      quietEnd: "07:00",
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
  });

  it("rejects invalid quiet_start format", async () => {
    const r = await req("PUT", "/api/me/notification-preferences", {
      quietStart: "not-a-time",
    });
    assert.equal(r.status, 400);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 18. API: POST /me/devices — device registration
// ─────────────────────────────────────────────────────────────────────────────
describe("POST /api/me/devices", () => {
  it("registers a push token device", async () => {
    const r = await req("POST", "/api/me/devices", {
      pushToken: "ExponentPushToken[newdevice123]",
      platform: "expo",
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.ok, true);
    assert.ok(r.body.deviceId, "should return deviceId");
  });

  it("rejects too-short push token", async () => {
    const r = await req("POST", "/api/me/devices", { pushToken: "abc" });
    assert.equal(r.status, 400);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 19. Admin: GET /admin/notification-templates
// ─────────────────────────────────────────────────────────────────────────────
describe("GET /api/admin/notification-templates", () => {
  it("returns all templates for admin user", async () => {
    const r = await req("GET", "/api/admin/notification-templates", undefined, ADMIN_TOKEN);
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body.templates), "should be array");
    assert.ok(r.body.templates.length > 0, "should have templates");
    assert.ok(r.body.templates[0].eventType, "template should have eventType");
    assert.ok(r.body.templates[0].category, "template should have category");
  });

  it("returns 403 for non-admin user", async () => {
    const r = await req("GET", "/api/admin/notification-templates", undefined, FAKE_TOKEN);
    assert.equal(r.status, 403);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 20. Admin: POST /admin/notifications/account-notice — logs delivery attempt
// ─────────────────────────────────────────────────────────────────────────────
describe("POST /api/admin/notifications/account-notice", () => {
  it("creates account-notice notification for target user", async () => {
    const r = await req(
      "POST",
      "/api/admin/notifications/account-notice",
      {
        userId:  USER_ID,
        subject: "Community Guidelines Update",
        body:    "Please review our updated community guidelines.",
      },
      ADMIN_TOKEN,
    );
    // 200 or 201 depending on dedup; key check is no 5xx
    assert.ok(r.status === 200 || r.status === 201, `Unexpected status: ${r.status}`);
    assert.equal(r.body.ok, true);
  });

  it("returns 400 for missing subject", async () => {
    const r = await req(
      "POST",
      "/api/admin/notifications/account-notice",
      { userId: USER_ID, body: "no subject here" },
      ADMIN_TOKEN,
    );
    assert.equal(r.status, 400);
  });
});

describe("post, comment and chat mention consent in Activity", () => {
  const cases = [
    { id: "81200000-0000-4000-8000-000000000001", category: "pulse", eventType: "pulse.user_tagged", sourceType: "post" },
    { id: "81200000-0000-4000-8000-000000000002", category: "pulse", eventType: "pulse.user_tagged", sourceType: "comment" },
    { id: "81200000-0000-4000-8000-000000000003", category: "telegraph", eventType: "telegraph.mention", sourceType: "message" },
  ];
  const ordinary = [
    { id: "81200000-0000-4000-8000-000000000004", category: "pulse", eventType: "pulse.post_comment", sourceType: "comment" },
    { id: "81200000-0000-4000-8000-000000000005", category: "telegraph", eventType: "telegraph.message", sourceType: "thread" },
  ];

  it("authenticates filtered lists, exact-ID confirmations and badges before and after withdrawal or an unapplied migration", async () => {
    const subject = { id: USER_ID, tag_permission: "anyone" };
    const memory = { id: NOTIF_ID, category: "trips", eventType: "trip.memory_tagged", sourceType: "memory" };
    const notices = [...cases, ...ordinary, memory].map(item => ({
      id: item.id, user_id: USER_ID, event_type: item.eventType, category: item.category,
      source_type: item.sourceType, priority: "normal", title: item.id, body: item.eventType,
      dismissed_at: null, read_at: null, created_at: new Date().toISOString(),
    }));
    const client = makeFakeClient({ tagDisplayRevision: "revision-1", profiles: [subject], notifications: [
      ...notices, { ...notices[0], id: DEVICE_ID, user_id: OTHER_ID }, { ...notices[1], id: TRIP_ID, dismissed_at: "removed" },
    ] });
    let mentionMigration = true;
    client.rpc = async (name: string, args: Record<string, unknown>) => {
      if (name === "memory_tag_notice_allowed") {
        assert.deepEqual(args, { p_recipient: USER_ID, p_memory_id: null });
      } else {
        assert.equal(name, "mention_notice_deliverable");
        assert.deepEqual(args, { p_recipient: USER_ID, p_notice: null });
        if (!mentionMigration) return { data: null, error: { code: "PGRST202", message: "mention_notice_deliverable does not exist" } };
      }
      return { data: false, error: null }; // the deliberately empty source cannot authorize a notice
    };
    _setTestClient(client, true);
    _setTestServiceClient(client);
    _setTestTagDisplayKey("synthetic-local-mention-fixture");
    try {
      async function entries(query: string, expected: string[]) {
        const response = await req("GET", "/api/me/notifications?" + query);
        assert.equal(response.status, 200);
        assert.equal(response.body.total, expected.length);
        const rows = response.body.notifications as Array<{ id: string; userId: string; tagDisplayGrant?: string }>;
        assert.deepEqual(rows.map(row => row.id).sort(), [...expected].sort());
        for (const row of rows) {
          assert.equal(row.userId, USER_ID);
          if (ordinary.some(item => item.id === row.id)) assert.equal(row.tagDisplayGrant, undefined);
          else assert.match(row.tagDisplayGrant ?? "", /^[0-9a-f]{64}$/);
        }
      }
      async function badge(protectedCount: number) {
        const response = await req("GET", "/api/me/notifications/unread-count");
        assert.equal(response.status, 200);
        assert.deepEqual([response.body.ordinaryUnreadCount, response.body.memoryTagUnreadCount, response.body.unreadCount],
          [ordinary.length, protectedCount, ordinary.length + protectedCount]);
      }
      for (const category of ["pulse", "telegraph"]) {
        await entries("category=" + category, [...cases, ...ordinary].filter(row => row.category === category).map(row => row.id));
      }
      for (const item of cases) await entries("id=" + item.id, [item.id]);
      await entries("id=" + DEVICE_ID, []);
      await entries("id=" + TRIP_ID, []);
      await badge(4);

      subject.tag_permission = "nobody";
      for (const item of ordinary) await entries("category=" + item.category, [item.id]);
      for (const item of cases) await entries("id=" + item.id, []);
      await badge(0);

      subject.tag_permission = "anyone";
      mentionMigration = false;
      for (const item of ordinary) await entries("category=" + item.category, [item.id]);
      for (const item of cases) await entries("id=" + item.id, []);
      await entries("id=" + memory.id, [memory.id]);
      await badge(1);
    } finally {
      _setTestTagDisplayKey(undefined);
      _setTestClient(baselineClient, true);
      _setTestServiceClient(baselineClient);
    }
  });

  it("requires current recipient, source and actor consent before the notification insert", async () => {
    for (const item of cases) {
      const client = makeFakeClient();
      const svc = new NotificationService(client);
      const input = { userId: USER_ID, eventType: item.eventType, sourceType: item.sourceType, sourceId: item.id, actorId: OTHER_ID };
      let result: { data: boolean | null; error: unknown } = { data: false, error: null };
      const checks: unknown[] = [];
      client.rpc = async (name: string, args: Record<string, unknown>) => {
        checks.push([name, args]); return result;
      };
      assert.deepEqual(await svc.createDetailed(input), { row: null, refusal: "privacy_blocked" });
      result = { data: null, error: { code: "PGRST202" } };
      assert.deepEqual(await svc.createDetailed(input), { row: null, refusal: "privacy_blocked" });
      assert.equal(client.__inserted.notifications, undefined);
      result = { data: true, error: null };
      assert.equal((await svc.create(input))?.eventType, item.eventType);
      assert.deepEqual(checks, Array(3).fill(["mention_notice_allowed", {
        p_recipient: USER_ID, p_source_type: item.sourceType, p_source_id: item.id, p_actor: OTHER_ID,
      }]));
      assert.equal(client.__inserted.notifications.length, 1);
    }
  });

  it("sends only an ID, receiver and event type in protected SSE frames and preserves ordinary events", async () => {
    const { RealtimeActivityService } = await import("../services/notifications/RealtimeActivityService.js");
    const service = new RealtimeActivityService(makeFakeClient());
    const frames: string[] = [];
    const others: string[] = [];
    const unsub = service.registerSSEStream(USER_ID, frame => frames.push(frame));
    const unsubOther = service.registerSSEStream(OTHER_ID, frame => others.push(frame));
    try {
      for (const item of [...cases, ...ordinary]) {
        service.emitCreated({ ...item, userId: USER_ID, title: "Synthetic actor", body: "Synthetic message",
          actionUrl: "/messages/synthetic-source", sourceId: item.id, priority: "normal", imageUrl: null,
          actorId: OTHER_ID, privacyLevel: "standard", readAt: null, dismissedAt: null,
          metadata: { preview: "Synthetic preview" }, expiresAt: null, createdAt: new Date().toISOString() });
      }
      assert.equal(others.length, 0);
      assert.equal(frames.length, cases.length + ordinary.length);
      for (const [i, frame] of frames.entries()) {
        const [event, data] = frame.trimEnd().split("\n");
        assert.equal(event, "event: notification.created");
        const payload = JSON.parse(data!.slice("data: ".length));
        if (i < cases.length) {
          const item = cases[i]!;
          assert.deepEqual(payload, { id: item.id, userId: USER_ID, eventType: item.eventType });
        } else {
          assert.equal(payload.eventType, ordinary[i - cases.length]!.eventType);
          assert.equal(payload.body, "Synthetic message");
          assert.equal(payload.actionUrl, "/messages/synthetic-source");
        }
      }
    } finally { unsub(); unsubOther(); }
  });
});
