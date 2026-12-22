/**
 * notificationRedeliveryAfterAccessChange — a notice delivered once may not be
 * delivered AGAIN after the recipient's access to it has changed.
 *
 * Three paths re-deliver stored notification content after the moment it was
 * first allowed, and each one used to skip the rule its producer applied:
 *
 *  1. The daily DIGEST builds a new in-app notice from yesterday's rows. A
 *     one-row digest copies that row's body verbatim; a longer one lists
 *     titles. It re-delivered
 *       - a blocked person's handle and comment text (block in either
 *         direction; socialActivityNotifier refuses new notices across a block),
 *       - a removed member's trip text (the privacy guard's removed-member rule
 *         refuses new trip notices),
 *       - a notice that had already EXPIRED and left the inbox
 *         (runNotificationMaintenance builds digests before it deletes
 *         expired rows).
 *  2. SIGN-OUT: the app calls DELETE /me/devices/:id, which removed only the
 *     notification_devices row and left the legacy profiles.expo_push_token
 *     copy that POST /me/devices had written, so NotificationRouter kept
 *     pushing this account's notices to the signed-out phone.
 *  3. PUSH RETRY: PushRetryQueue resent the tokens captured at enqueue time.
 *     After a different person signed in on that phone (POST /me/devices
 *     claims the token exclusively), the retry delivered the first person's
 *     text to the second.
 *
 * Found by the two-worker lab (rumazi-notification-workers-lab, scenarios
 * S2.6, S2.7, S3.6, S4.2, S8.1, S8.3); these are its minimal in-repo cases.
 * Stored history is NOT touched by any of the repairs: the original rows stay
 * in the inbox, which this file asserts as well.
 *
 * Every case has a positive control, so none can pass because the path simply
 * stopped delivering.
 *
 * Run: node --import tsx/esm --test src/test/notificationRedeliveryAfterAccessChange.test.ts
 */
import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { makeFailClosedClient, type FakeReadContext } from "./helpers/failClosedSupabase.js";
import { _setTestFetch } from "../lib/push.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { NotificationDigestService } from "../services/notifications/NotificationDigestService.js";
import { PushRetryQueue, _setTestSendPush } from "../lib/pushRetryQueue.js";
import { _setTestRetryAudience as _allowRetryAudience } from "../lib/pushRetryQueue.js";
// The fakes in this file do not model accounts, blocks or trips. The retry's audience check is
// exercised with the real readers in notificationCutover.db.test.ts (S8) and by name below.
_allowRetryAudience(async () => true);
import notificationsRouter from "../routes/notifications.js";

const ALICE = "ee000000-0000-4000-8000-00000000000a";
const BOB   = "ee000000-0000-4000-8000-00000000000b";
const CAROL = "ee000000-0000-4000-8000-00000000000c";
const DAVE  = "ee000000-0000-4000-8000-00000000000d";
const TRIP_REMOVED = "ee000000-0000-4000-8000-0000000000e1";
const TRIP_CURRENT = "ee000000-0000-4000-8000-0000000000e2";
const DB_DOWN = { message: "connection terminated unexpectedly", code: "57P01" };

function yesterdayAt(hour: number): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
}

/** A stored notice from yesterday, eligible for a digest unless a rule below drops it. */
function stored(id: string, over: Record<string, unknown>) {
  return {
    id, user_id: ALICE, category: "pulse", event_type: "pulse.something",
    title: `title ${id}`, body: `body ${id}`, priority: "normal",
    dismissed_at: null, expires_at: null, actor_id: null, source_type: null, source_id: null,
    created_at: yesterdayAt(10), ...over,
  };
}

function digestHarness(
  notifications: any[],
  extra: Record<string, any[]> = {},
  failOn?: (ctx: FakeReadContext) => any,
) {
  const inserted: Record<string, any[]> = {};
  const db = makeFailClosedClient({
    rows: {
      notifications: [...notifications],
      notification_preferences: [{ user_id: ALICE, digests_enabled: true }],
      notification_category_preferences: [],
      notification_devices: [],
      feature_flags: [{ flag: "push_notifications_enabled", enabled: false }],
      blocks: [],
      trip_members: [],
      ...extra,
    },
    inserted,
    failOn,
    evaluateOr: true,
  });
  return {
    db,
    digests: () => (inserted["notifications"] ?? []).filter((r) => r.source_type === "digest"),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. THE DIGEST
// ─────────────────────────────────────────────────────────────────────────────
describe("digest — re-delivers only what is still deliverable", () => {
  beforeEach(() => { _setTestFetch((async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) })) as any); });
  afterEach(() => { _setTestFetch(null); });

  const fromBob  = stored("n-bob",  { actor_id: BOB,  title: "@bob commented",  body: "CANARY-BOB-TEXT" });
  const fromDave = stored("n-dave", { actor_id: DAVE, title: "@dave commented", body: "dave says hi" });

  it("positive control: with no block, both actors' notices are summarised", async () => {
    const h = digestHarness([fromBob, fromDave]);
    await new NotificationDigestService(h.db).sendDailyDigest(ALICE);
    assert.equal(h.digests().length, 1);
    assert.match(h.digests()[0].body, /^2 updates — /);
    assert.match(h.digests()[0].body, /@bob commented/);
  });

  for (const [label, row] of [
    ["the recipient blocked the actor", { blocker_id: ALICE, blocked_id: BOB }],
    ["the actor blocked the recipient", { blocker_id: BOB, blocked_id: ALICE }],
  ] as const) {
    it(`after ${label}, the digest carries none of the actor's handle or text`, async () => {
      const h = digestHarness([fromBob, fromDave], { blocks: [row] });
      await new NotificationDigestService(h.db).sendDailyDigest(ALICE);
      assert.equal(h.digests().length, 1, "the unaffected notice must still be digested");
      const d = h.digests()[0];
      assert.ok(!/bob|CANARY-BOB/i.test(`${d.title} ${d.body}`), `blocked actor re-delivered: ${d.body}`);
      assert.equal(d.body, "dave says hi", "one remaining row is copied verbatim");
    });
  }

  it("a single notice from a blocked actor produces no digest at all", async () => {
    const h = digestHarness([fromBob], { blocks: [{ blocker_id: BOB, blocked_id: ALICE }] });
    await new NotificationDigestService(h.db).sendDailyDigest(ALICE);
    assert.deepEqual(h.digests(), []);
  });

  it("an unreadable block table declines the digest (no row, so the next run can still produce it)", async () => {
    const h = digestHarness([fromBob, fromDave], {}, (ctx) => (ctx.table === "blocks" ? DB_DOWN : null));
    await new NotificationDigestService(h.db).sendDailyDigest(ALICE);
    assert.deepEqual(h.digests(), [], "an unreadable block state is not 'nobody is blocked'");
  });

  it("a notice that has expired is not re-delivered; an unexpired one still is", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const h = digestHarness([
      stored("n-exp",  { body: "CANARY-EXPIRED", expires_at: past }),
      stored("n-live", { body: "still current", expires_at: future }),
    ]);
    await new NotificationDigestService(h.db).sendDailyDigest(ALICE);
    assert.equal(h.digests().length, 1);
    assert.equal(h.digests()[0].body, "still current");
  });

  function tripNotice(id: string, tripId: string | null) {
    return stored(id, { category: "trips", event_type: "trip.review_prompt", source_type: "trips", source_id: tripId });
  }

  for (const [why, membership] of [
    ["retained history", { status: "accepted", permissions: { access: "retained_record_only" } }],
    ["withdrawal", { status: "left" }],
    ["a pending invitation", { status: "pending" }],
  ] as const) {
    it(`a trip digest excludes ${why} even if the role and trip owner still match`, async () => {
      const h = digestHarness([tripNotice("private", TRIP_CURRENT)], {
        trip_members: [{ trip_id: TRIP_CURRENT, user_id: ALICE, role: "member", ...membership }],
        trips: [{ id: TRIP_CURRENT, owner_id: ALICE }],
      });
      await new NotificationDigestService(h.db).sendDailyDigest(ALICE);
      assert.deepEqual(h.digests(), []);
    });
  }

  it("resolves current members in bounded batches and preserves the legacy trip owner", async () => {
    const ids = Array.from({ length: 65 }, (_, i) => "55000000-0000-4000-8000-" + String(i).padStart(12, "0"));
    let reads = 0;
    const h = digestHarness([...ids.map(id => tripNotice(id, id)), tripNotice("repeat", ids[0]!), tripNotice("lost", null)], {
      trip_members: ids.slice(0, 64).map(id => ({ trip_id: id, user_id: ALICE, role: "member", status: "accepted" })),
      trips: [{ id: ids[64], owner_id: ALICE }],
    }, ctx => { if (ctx.table === "trip_members") reads++; return null; });
    await new NotificationDigestService(h.db).sendDailyDigest(ALICE);
    assert.equal(h.digests().length, 1);
    assert.match(h.digests()[0].body, /^66 updates/);
    assert.equal(reads, 2);
  });

  it("a membership outage cannot consume a day with a partial digest", async () => {
    const h = digestHarness([tripNotice("crew", TRIP_CURRENT), stored("ok", { category: "trips" })], {},
      ctx => ctx.table === "trip_members" ? DB_DOWN : null);
    await new NotificationDigestService(h.db).sendDailyDigest(ALICE);
    assert.deepEqual(h.digests(), []);
  });

  it("a Trips notice for a trip the recipient was removed from is not re-delivered; a current trip's is", async () => {
    const trip = (id: string, tripId: string, name: string) => stored(id, {
      category: "trips", event_type: "trip.review_prompt", title: "How was the trip?",
      body: `Leave a review for "${name}"`, actor_id: DAVE, source_type: "trips", source_id: tripId,
    });
    // Removed from TRIP_REMOVED (routes/trips.ts deletes the trip_members row); still a member of TRIP_CURRENT.
    const members = { trip_members: [{ trip_id: TRIP_CURRENT, user_id: ALICE, role: "member", status: "accepted" }] };

    const removedOnly = digestHarness([trip("t1", TRIP_REMOVED, "CANARY-PRIVATE-TRIP")], members);
    await new NotificationDigestService(removedOnly.db).sendDailyDigest(ALICE);
    assert.deepEqual(removedOnly.digests(), [], "a one-row digest would copy the removed trip's title verbatim");

    const both = digestHarness([trip("t1", TRIP_REMOVED, "CANARY-PRIVATE-TRIP"), trip("t2", TRIP_CURRENT, "Current trip")], members);
    await new NotificationDigestService(both.db).sendDailyDigest(ALICE);
    assert.equal(both.digests().length, 1);
    assert.equal(both.digests()[0].body, 'Leave a review for "Current trip"');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. SIGN-OUT: DELETE /me/devices/:id
// ─────────────────────────────────────────────────────────────────────────────
describe("DELETE /me/devices/:id — signing out stops pushes to that device", () => {
  const TOK = "redelivery-alice-token";
  const PHONE = "ExponentPushToken[redelivery-phone]";
  const OTHER = "ExponentPushToken[redelivery-other]";
  let server: http.Server;
  let base: string;

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => { req.log = { error() {}, info() {}, warn() {}, debug() {} }; next(); });
    app.use("/api", notificationsRouter);
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  after(() => new Promise<void>((r) => server.close(() => r())));
  afterEach(() => { _setTestClient(null, false); _setTestServiceClient(null as any); });

  /** Records every builder call so the profile write's FILTERS can be asserted, not just its payload. */
  function recording(legacyToken: string | null, failWritesOn?: (table: string) => typeof DB_DOWN | null, buddyProfiles?: Array<Record<string, unknown>>) {
    const calls: Array<{ table: string; ops: Array<[string, unknown[]]> }> = [];
    const inner = makeFailClosedClient({
      rows: {
        profiles: [{ id: ALICE, role: "user", expo_push_token: legacyToken }],
        notification_devices: [{ id: "dev-phone", user_id: ALICE, push_token: PHONE, platform: "expo", last_used_at: "2026-01-01T00:00:00Z" }],
        ...(buddyProfiles ? { rent_buddy_profiles: buddyProfiles } : {}),
      },
      users: { [TOK]: ALICE }, failWritesOn,
    });
    const client = new Proxy(inner, {
      get(target, prop) {
        if (prop !== "from") return (target as any)[prop];
        return (table: string) => {
          const entry = { table, ops: [] as Array<[string, unknown[]]> };
          calls.push(entry);
          const wrap = (b: any): any => new Proxy(b, {
            get(t, p) {
              const v = t[p];
              if (typeof v !== "function" || p === "then") return typeof v === "function" ? v.bind(t) : v;
              return (...args: unknown[]) => { entry.ops.push([String(p), args]); const out = v.apply(t, args); return out === t ? wrap(t) : out; };
            },
          });
          return wrap(target.from(table));
        };
      },
    });
    _setTestClient(client as any, true);
    _setTestServiceClient(client as any);
    const profileWrites = () => calls.filter((c) => c.table === "profiles" && c.ops.some(([op]) => op === "update"));
    const buddyWrites = () => calls.filter((c) => c.table === "rent_buddy_profiles" && c.ops.some(([op]) => op === "update"));
    return { calls, profileWrites, buddyWrites, deletes: () => calls.filter(c => c.table === "notification_devices" && c.ops.some(([op]) => op === "delete")) };
  }

  async function del(id: string) {
    const res = await fetch(`${base}/api/me/devices/${id}`, { method: "DELETE", headers: { authorization: `Bearer ${TOK}` } });
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  /** The filters and payload of one recorded write, for comparing exact scope. */
  function scope(entry: { ops: Array<[string, unknown[]]> }) {
    return {
      set: entry.ops.find(([op]) => op === "update")?.[1][0] as Record<string, unknown> | undefined,
      eq: Object.fromEntries(entry.ops.filter(([op]) => op === "eq").map(([, a]) => a) as [string, unknown][]),
      neq: Object.fromEntries(entry.ops.filter(([op]) => op === "neq").map(([, a]) => a) as [string, unknown][]),
      in: Object.fromEntries(entry.ops.filter(([op]) => op === "in").map(([, a]) => a) as [string, unknown][]),
    };
  }

  it("clears the legacy profile copy of exactly the removed token, scoped to the caller", async () => {
    const rec = recording(PHONE);
    const r = await del("dev-phone");
    assert.equal(r.status, 200);
    const writes = rec.profileWrites();
    assert.equal(writes.length, 1, "one legacy-token clear");
    const ops = writes[0].ops;
    assert.deepEqual(ops.find(([op]) => op === "update")?.[1][0], { expo_push_token: null });
    assert.deepEqual(ops.find(([op, a]) => op === "eq" && a[0] === "id")?.[1], ["id", ALICE]);
    assert.deepEqual(ops.find(([op]) => op === "in")?.[1], ["expo_push_token", [PHONE]], "only the removed token is cleared");
  });

  it("keeps the device retryable when clearing the matching legacy registration fails", async () => {
    let unavailable = true;
    const rec = recording(PHONE, table => table === "profiles" && unavailable ? DB_DOWN : null);
    assert.equal((await del("dev-phone")).status, 503);
    assert.equal(rec.deletes().length, 0);
    unavailable = false;
    assert.equal((await del("dev-phone")).status, 200);
    assert.equal(rec.deletes().length, 1);
    const filters = rec.deletes()[0].ops.filter(([op]) => op === "eq").map(([,args]) => args);
    assert.deepEqual(Object.fromEntries(filters as [string, unknown][]), {
      id: "dev-phone", user_id: ALICE, push_token: PHONE, last_used_at: "2026-01-01T00:00:00Z",
    });
  });

  it("reports a device write error as retryable, even after the matching profile was cleared", async () => {
    const rec = recording(PHONE, table => table === "notification_devices" ? DB_DOWN : null);
    assert.equal((await del("dev-phone")).status, 503);
    assert.equal(rec.profileWrites().length, 1);
  });

  it("positive control: deleting a device that is not the caller's touches no profile", async () => {
    const rec = recording(OTHER, undefined, [{ id: "rbp-alice", user_id: ALICE, expo_push_token: OTHER }]);
    const r = await del("dev-not-mine");
    assert.equal(r.status, 200);
    assert.deepEqual(rec.profileWrites(), []);
    assert.deepEqual(rec.buddyWrites(), [], "no Buddy profile write either");
  });

  // RAB-06 (RAB-TOKEN-1, MSG-NOTIF-WK-F3). POST /me/devices also copies an Expo
  // address onto the caller's Buddy profile, and the RAB request sender
  // (notifyEligibleBuddies, via rab_radar_claim) reads that copy FIRST. Removal
  // cleared only the ordinary profile copy, so Buddy request pushes kept going
  // to the removed phone. The stateful proof (both copies present, the stale
  // Buddy copy left behind, the recorder) is the PostgreSQL lab run; these
  // cases pin the route's writes and their scope.
  it("RAB-06: a Buddy's registration writes both copies, and removal clears the Buddy copy of exactly that address", async () => {
    const rec = recording(null, undefined, [{ id: "rbp-alice", user_id: ALICE, expo_push_token: null }]);
    const reg = await fetch(`${base}/api/me/devices`, {
      method: "POST", headers: { authorization: `Bearer ${TOK}`, "content-type": "application/json" },
      body: JSON.stringify({ pushToken: PHONE, platform: "expo" }),
    });
    assert.equal(reg.status, 201);
    const own = (entries: Array<{ ops: Array<[string, unknown[]]> }>) => entries.map(scope).filter((s) => s.set?.expo_push_token === PHONE);
    assert.deepEqual(own(rec.profileWrites()), [{ set: { expo_push_token: PHONE }, eq: { id: ALICE }, neq: {}, in: {} }], "registration writes the profile copy");
    assert.deepEqual(own(rec.buddyWrites()), [{ set: { expo_push_token: PHONE }, eq: { user_id: ALICE }, neq: {}, in: {} }], "registration writes the Buddy copy");

    const before = rec.calls.length;
    assert.equal((await del("dev-phone")).status, 200);
    const removal = rec.calls.slice(before);
    const clears = removal.filter((c) => c.table === "rent_buddy_profiles" && c.ops.some(([op]) => op === "update"));
    assert.equal(clears.length, 1, "removal must clear the Buddy copy (stale Buddy copy left behind otherwise)");
    assert.deepEqual(scope(clears[0]), { set: { expo_push_token: null }, eq: { user_id: ALICE }, neq: {}, in: { expo_push_token: [PHONE] } },
      "only the caller's Buddy profile, only the removed address: another owner, a newer address and other devices are not matched");
    const order = removal.map((c) => c.table);
    assert.ok(order.indexOf("rent_buddy_profiles") < order.lastIndexOf("notification_devices"), "the Buddy copy is cleared before the device row goes, so a retry can still find the address");
  });

  it("RAB-06: keeps the device retryable while the Buddy copy cannot be cleared, and the retry converges", async () => {
    let unavailable = true;
    const rec = recording(PHONE, (table) => (table === "rent_buddy_profiles" && unavailable ? DB_DOWN : null),
      [{ id: "rbp-alice", user_id: ALICE, expo_push_token: PHONE }]);
    assert.equal((await del("dev-phone")).status, 503, "a failed or unacknowledged Buddy clear is not reported as removed");
    assert.equal(rec.deletes().length, 0, "the device row stays, so the retry still knows the address");
    unavailable = false;
    assert.equal((await del("dev-phone")).status, 200);
    assert.equal(rec.buddyWrites().length, 2);
    assert.equal(rec.deletes().length, 1);
    const filters = rec.deletes()[0].ops.filter(([op]) => op === "eq").map(([, args]) => args);
    assert.deepEqual(Object.fromEntries(filters as [string, unknown][]), {
      id: "dev-phone", user_id: ALICE, push_token: PHONE, last_used_at: "2026-01-01T00:00:00Z",
    }, "the existing conditional delete is unchanged");
  });

  it("RAB-06 control: a user without a Buddy profile can still remove the device", async () => {
    const rec = recording(PHONE);
    assert.equal((await del("dev-phone")).status, 200);
    assert.equal(rec.deletes().length, 1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. PUSH RETRY after a different person signed in on the device
// ─────────────────────────────────────────────────────────────────────────────
describe("PushRetryQueue — a retry is not delivered to a token another account now holds", () => {
  const PHONE  = "ExponentPushToken[retry-phone]";
  const TABLET = "ExponentPushToken[retry-tablet]";
  let sent: string[][];

  beforeEach(() => {
    sent = [];
    _setTestSendPush(async (tokens) => { sent.push([...tokens]); return { sent: tokens.length, errors: [] }; });
  });
  afterEach(() => { _setTestSendPush(null); });

  function queue(devices: any[], profiles: any[], failOn?: (ctx: FakeReadContext) => any) {
    const updated: Record<string, any[]> = {};
    const db = makeFailClosedClient({
      rows: {
        feature_flags: [{ flag: "push_notifications_enabled", enabled: true }],
        push_retry_queue: [{
          id: "q1", user_id: ALICE, notification_id: "n1", tokens: [PHONE, TABLET],
          payload: { title: "Trip", body: "CANARY-ALICE-RETRY" }, attempt_count: 1, max_attempts: 3,
          next_retry_at: new Date(Date.now() - 1000).toISOString(), status: "queued", delivery_attempt_id: null,
          updated_at: new Date().toISOString(),
        }],
        notification_devices: devices,
        profiles,
        // The notice these retries belong to is still in the inbox. A retry for
        // a notice that is dismissed, expired or gone is not sent at all.
        notifications: [{ id: "n1", dismissed_at: null, expires_at: null }],
      },
      updated,
      failOn,
    });
    // This double records writes and does not apply them, so the seed row never shows the claim the
    // worker has just written. The worker renews its claim directly before the provider request (an
    // update of updated_at, with the "asked" mark in the payload, guarded by its claim); that one
    // write is answered here as the claimed row would answer it, and is still recorded.
    const from = db.from.bind(db);
    (db as { from: unknown }).from = (table: string) => {
      const builder = from(table);
      if (table !== "push_retry_queue") return builder;
      const held = { eq: () => held, select: async () => ({ data: [{ id: "q1" }], error: null }) };
      return { ...builder, update: (patch: Record<string, unknown>) => {
        if (Object.keys(patch).join() !== "updated_at,attempt_count,payload") return builder.update(patch);
        (updated["push_retry_queue"] ??= []).push(patch);
        return held;
      } };
    };
    return { db, updated };
  }

  it("positive control: while both tokens are still alice's, the retry goes to both", async () => {
    const q = queue([{ user_id: ALICE, push_token: PHONE }, { user_id: ALICE, push_token: TABLET }], [{ id: ALICE, expo_push_token: PHONE }]);
    await new PushRetryQueue(q.db).processQueue();
    assert.deepEqual(sent, [[PHONE, TABLET]]);
  });

  it("after carol signs in on the phone (devices row), alice's retry skips the phone and still reaches her tablet", async () => {
    const q = queue([{ user_id: CAROL, push_token: PHONE }, { user_id: ALICE, push_token: TABLET }], []);
    await new PushRetryQueue(q.db).processQueue();
    assert.deepEqual(sent, [[TABLET]]);
  });

  it("a token another account holds only through the legacy profile copy is skipped too", async () => {
    const q = queue([{ user_id: ALICE, push_token: TABLET }], [{ id: CAROL, expo_push_token: PHONE }]);
    await new PushRetryQueue(q.db).processQueue();
    assert.deepEqual(sent, [[TABLET]]);
  });

  it("sign-out without a new holder removes the phone from a retry and keeps the tablet", async () => {
    const q = queue([{ user_id: ALICE, push_token: TABLET }], []);
    await new PushRetryQueue(q.db).processQueue();
    assert.deepEqual(sent, [[TABLET]]);
  });

  it("does not send a queued payload to a replacement token or to a device that disappeared", async () => {
    const q = queue([{ user_id: ALICE, push_token: "ExponentPushToken[new]" }], []);
    await new PushRetryQueue(q.db).processQueue();
    assert.deepEqual(sent, []);
    assert.ok(q.updated.push_retry_queue?.some(p => p.status === "failed"));
  });

  it("preserves a current legacy registration while suppressing a contradictory one", async () => {
    const q = queue([{ user_id: CAROL, push_token: TABLET }, { user_id: ALICE, push_token: TABLET }],
      [{ id: ALICE, expo_push_token: PHONE }]);
    await new PushRetryQueue(q.db).processQueue();
    assert.deepEqual(sent, [[PHONE]]);
  });

  it("a malformed holder never authorizes a retry", async () => {
    const q = queue([{ push_token: PHONE }, { user_id: ALICE, push_token: TABLET }], []);
    await new PushRetryQueue(q.db).processQueue();
    assert.deepEqual(sent, []);
    assert.ok(q.updated.push_retry_queue?.some(p => p.status === "queued"));
  });

  it("when every queued token now belongs to someone else, nothing is sent and the item fails", async () => {
    const q = queue([{ user_id: CAROL, push_token: PHONE }, { user_id: CAROL, push_token: TABLET }], []);
    await new PushRetryQueue(q.db).processQueue();
    assert.deepEqual(sent, []);
    assert.ok((q.updated["push_retry_queue"] ?? []).some((p) => p.status === "failed"), "the item is finalised as failed");
  });

  it("an unreadable token registry sends nothing and re-queues the item", async () => {
    const q = queue([], [], (ctx) => (ctx.table === "notification_devices" ? DB_DOWN : null));
    await new PushRetryQueue(q.db).processQueue();
    assert.deepEqual(sent, [], "an unreadable registry is not 'nobody else holds this device'");
    // Review of fce629af8: nothing was sent, so no attempt is used (this used to count one, and two
    // failed reads ended an ordinary push after a single request). The push's lifetime ends the wait.
    const back = (q.updated["push_retry_queue"] ?? []).filter((p) => p.status === "queued" && String(p.last_error ?? "").startsWith("could not check"));
    assert.deepEqual(back.map((p) => p.attempt_count), [undefined], "re-queued without counting an attempt");
  });
});
