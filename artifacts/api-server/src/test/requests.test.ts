/**
 * Integration tests for the unified Request Inbox routes.
 *
 * Covers:
 *  - GET  /api/me/requests       — all-status list (friend, circle, trip)
 *  - GET  /api/me/requests/count — incoming-pending badge count
 *  - POST /api/me/requests/friend_request/:id/accept|decline|cancel
 *  - POST /api/me/requests/circle_invite/:id/accept|decline
 *  - POST /api/me/requests/trip_invite/:tripId/accept|decline|cancel
 *  - Count transitions after each action type
 *
 * Runtime: node:test + node:assert/strict (no vitest / no supertest needed).
 * A real Express server starts on a random port per test; fetch() issues HTTP calls.
 * The fake Supabase client is injected via http.ts's _setTestClient test slot.
 *
 * Run: node --import tsx/esm --test src/test/requests.test.ts
 */
import { jsonObject, jsonRows, jsonString } from "./helpers/jsonResponse.js";
import { legacyInvitationFixture } from "./legacyInvitationFixture.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import tripsRouter from "../routes/trips.js";
import requestsRouter from "../routes/requests.js";
import { friendRequestFixture } from "./friendRequestFixture.js";

// ── Fake state ────────────────────────────────────────────────────────────────

interface FR { id: string; requester_id: string; recipient_id: string; status: string; created_at: string; responded_at?: string | null; updated_at?: string | null }
interface CI { id: string; owner_id: string; recipient_id: string; status: string; created_at: string }
interface TM { status?: string; trip_id: string; user_id: string; role: string; created_at: string }
interface Trip { id: string; title: string; owner_id: string; visibility?: string; end_date?: string; status?: string }
interface Profile { id: string; handle: string; name: string; avatar_url: string | null }
interface UF { user_a: string; user_b: string; accepted_request_id: string; created_at: string }
interface CM { user_id: string; other_id: string; created_at: string }

interface State {
  users: Record<string, { id: string } | null>;
  friend_requests:    FR[];
  circle_invites:     CI[];
  trip_members:       TM[];
  blocks: Array<{blocker_id:string; blocked_id:string}>;
  trust_restrictions: Array<{user_id:string; restriction_type:string}>;
  user_interaction_cooldowns: Array<{user_id:string; target_user_id:string; cooldown_type:string; expires_at:string}>;
  failRead?: string;
  onThreadRead?: (tripId: string) => void;
  message_threads?: Array<{ id: string; trip_id: string; thread_type: string }>;
  message_thread_members?: Array<{ thread_id: string; user_id: string; role: string; joined_at: string; left_at: string | null }>;
  beforeWrite?: () => void;
  failDelete?: boolean;
  transferAfterListing?: string;
  trips:              Trip[];
  profiles:           Profile[];
  user_friendships:   UF[];
  circle_memberships: CM[];
}

function baseState(): State {
  return {
    users: {
      "alice-tok": { id: ALICE_ID },
      "bob-tok":   { id: BOB_ID },
      "carol-tok": { id: CAROL_ID },
    },
    friend_requests:    [],
    circle_invites:     [],
    trip_members:       [], blocks: [], trust_restrictions: [], user_interaction_cooldowns: [],
    trips:              [],
    profiles: [
      { id: ALICE_ID, handle: "alice", name: "Alice", avatar_url: null },
      { id: BOB_ID,   handle: "bob",   name: "Bob",   avatar_url: null },
      { id: CAROL_ID, handle: "carol", name: "Carol", avatar_url: null },
    ],
    user_friendships:   [],
    circle_memberships: [],
  };
}

// ── Fake Supabase client ──────────────────────────────────────────────────────
// Supports select/update/delete/upsert with mutable in-memory state.

function makeFakeClient(state: State) {
  function from(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let _op: "select" | "update" | "delete" = "select";
    let _updatePayload: any = null;

    let returning = false;
    const b: any = {
      select(_sel?: string) { returning = _op !== "select"; return b; },

      update(changes: any) { _op = "update"; _updatePayload = changes; return b; },

      delete() { _op = "delete"; return b; },

      upsert(row: any, options?: { onConflict?: string; ignoreDuplicates?: boolean }) {
        let source: any[] = (state as any)[table];
        if (!source) { source = []; (state as any)[table] = source; }
        const keys = options?.ignoreDuplicates ? (options.onConflict ?? "").split(",") : [];
        const there = keys.length > 0 && source.some((r) => keys.every((k) => r[k] === row[k]));
        if (!there) source.push(row);
        return Object.assign(Promise.resolve({ data: null, error: null }), { select: async () => ({ data: there ? [] : [row], error: null }) });
      },

      eq(col: string, val: any) {
        if (table === "message_threads" && col === "trip_id") state.onThreadRead?.(val);
        filters.push((r: any) => r[col] === val); return b;
      },
      neq(col: string, val: any) { filters.push((r: any) => r[col] !== val); return b; },
      in(col: string, vals: any[]) { filters.push((r: any) => vals.includes(r[col])); return b; },
      gt(col: string, val: any) { filters.push((r: any) => r[col] > val); return b; },
      gte(col: string, val: any) { filters.push((r: any) => r[col] >= val); return b; },
      lt(col: string, val: any) { filters.push((r: any) => r[col] < val); return b; },
      lte(col: string, val: any) { filters.push((r: any) => r[col] <= val); return b; },
      not(col: string, op: string, val: any) {
        if (op === 'is') filters.push((r: any) => r[col] !== val);
        else if (op === 'in') filters.push((r: any) => !(val as any[]).includes(r[col]));
        else filters.push((r: any) => r[col] !== val);
        return b;
      },
      is(col: string, val: any) {
        if (val === null) filters.push((r: any) => r[col] == null);
        else filters.push((r: any) => r[col] === val);
        return b;
      },
      or(_expr: string) {
        // No-op: unknown tables return empty; complex or() expressions not needed in test state.
        return b;
      },
      ilike(col: string, pat: string) {
        const prefix = pat.replace(/%/g, '').toLowerCase();
        filters.push((r: any) => String(r[col] ?? '').toLowerCase().startsWith(prefix));
        return b;
      },
      order()  { return b; },
      limit()  { return b; },
      range()  { return b; },

      maybeSingle() { return resolveOne(); },
      single()      { return resolveOne(); },

      then(onF: any, onR: any) {
        if (table === "trip_members" && _op !== "select" && state.beforeWrite) {
          const before = state.beforeWrite;
          state.beforeWrite = undefined;
          before();
        }
        if (_op === "update") return resolveUpdate().then(onF, onR);
        if (_op === "delete") return resolveDelete().then(onF, onR);
        return resolveList().then(onF, onR);
      },
    };

    function getSource(): any[] {
      return (state as any)[table] ?? [];
    }
    function matchedRows() {
      return getSource().filter((r: any) => filters.every((f) => f(r)));
    }
    const offline = {data:null, error:{message:"private fixture failure",code:"57014"}};
    async function resolveOne() {
      if (state.failRead === table) return offline;
      const row = matchedRows()[0];
      return {data: row ? {...row} : null,error:null};
    }
    async function resolveList() {
      if (state.failRead === table) return offline;
      const data = matchedRows().map(row => ({...row}));
      if (table === "trips" && state.transferAfterListing) {
        state.trips[0].owner_id = state.transferAfterListing;
        state.transferAfterListing = undefined;
      }
      return { data, error: null };
    }
    async function resolveUpdate() {
      const changed = matchedRows();
      for (const row of getSource()) {
        if (filters.every((f) => f(row))) Object.assign(row, _updatePayload);
      }
      return { data: returning ? changed : null, error: null };
    }
    async function resolveDelete() {
      const changed = matchedRows();
      if (state.failDelete) return {data:null,error:{message:"write refused"}};
      (state as any)[table] = getSource().filter((r: any) => !filters.every((f) => f(r)));
      return { data: returning ? changed : null, error: null };
    }

    return b;
  }

  return {
    from,
    rpc: friendRequestFixture(state, {}, legacyInvitationFixture(state)),
    auth: {
      getUser: async (token: string) => {
        const u = state.users[token];
        if (!u) return { data: { user: null }, error: { message: "invalid token" } };
        return { data: { user: u }, error: null };
      },
    },
  };
}

// ── Server helpers ────────────────────────────────────────────────────────────

function makeApp(state: State) {
  _setTestClient(makeFakeClient(state), true);
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use("/api", requestsRouter, tripsRouter);
  return app;
}

interface TestServer { port: number; state: State; close: () => Promise<void> }

async function startServer(state: State): Promise<TestServer> {
  const app = makeApp(state);
  return new Promise((resolve, reject) => {
    const srv = createServer(app);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      resolve({ port, state, close: () => new Promise<void>((res, rej) => srv.close((e) => e ? rej(e) : res())) });
    });
    srv.on("error", reject);
  });
}

async function get(port: number, path: string, token?: string) {
  const headers: Record<string, string> = {};
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers });
  return { status: res.status, body: jsonObject(await res.json()) };
}

async function post(port: number, path: string, token?: string, body?: unknown) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: jsonObject(await res.json()) };
}

const T1 = "2026-06-01T00:00:00Z";
const T2 = "2026-06-02T00:00:00Z"; // newer

// All IDs must be valid UUIDs — isUuid() guards are present in the cancel route
const ALICE_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const BOB_ID   = "bbbbbbbb-0000-0000-0000-000000000002";
const CAROL_ID = "cccccccc-0000-0000-0000-000000000003";
const FR_ID    = "11111111-0000-0000-0000-000000000001";
const CI_ID    = "22222222-0000-0000-0000-000000000002";
const TRIP_ID  = "33333333-0000-0000-0000-000000000003";

// ── GET /api/me/requests ──────────────────────────────────────────────────────

describe("GET /api/me/requests", () => {
  it("returns 401 without auth token", async () => {
    const srv = await startServer(baseState());
    try {
      const r = await get(srv.port, "/api/me/requests");
      assert.equal(r.status, 401);
      assert.equal(r.body.error, "unauthenticated");
    } finally { await srv.close(); }
  });

  it("returns 401 with an invalid token", async () => {
    const srv = await startServer(baseState());
    try {
      const r = await get(srv.port, "/api/me/requests", "bad-tok");
      assert.equal(r.status, 401);
    } finally { await srv.close(); }
  });

  it("returns empty items array when no requests exist", async () => {
    const srv = await startServer(baseState());
    try {
      const r = await get(srv.port, "/api/me/requests", "alice-tok");
      assert.equal(r.status, 200);
      assert.ok(Array.isArray(r.body.items));
      assert.equal(jsonRows(r.body.items).length, 0);
    } finally { await srv.close(); }
  });

  it("surfaces an incoming friend request for the recipient", async () => {
    const state = baseState();
    state.friend_requests.push({ id: FR_ID, requester_id: BOB_ID, recipient_id: ALICE_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await get(srv.port, "/api/me/requests", "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(jsonRows(r.body.items).length, 1);
      const item = jsonRows(r.body.items)[0];
      assert.equal(item.type,      "friend_request");
      assert.equal(item.direction, "incoming");
      assert.equal(item.id,        FR_ID);
      assert.equal(jsonObject(item.actor).handle, "bob");
    } finally { await srv.close(); }
  });

  it("surfaces an outgoing friend request for the requester", async () => {
    const state = baseState();
    state.friend_requests.push({ id: FR_ID, requester_id: ALICE_ID, recipient_id: BOB_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await get(srv.port, "/api/me/requests", "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(jsonRows(r.body.items)[0].direction,    "outgoing");
      assert.equal(jsonObject(jsonRows(r.body.items)[0].actor).handle, "bob");
    } finally { await srv.close(); }
  });

  it("returns incoming circle invite for the recipient", async () => {
    const state = baseState();
    state.circle_invites.push({ id: CI_ID, owner_id: BOB_ID, recipient_id: ALICE_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await get(srv.port, "/api/me/requests", "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(jsonRows(r.body.items)[0].type,      "circle_invite");
      assert.equal(jsonRows(r.body.items)[0].direction, "incoming");
    } finally { await srv.close(); }
  });

  it("returns incoming trip invite with trip name and owner as actor", async () => {
    const state = baseState();
    state.trips.push({ id: TRIP_ID, owner_id: BOB_ID, title: "Bali Adventure" });
    state.trip_members.push({ trip_id: TRIP_ID, user_id: ALICE_ID, role: "invited", created_at: T1 });
    state.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID,   role: "owner",   created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await get(srv.port, "/api/me/requests", "alice-tok");
      assert.equal(r.status, 200);
      const item = jsonRows(r.body.items)[0];
      assert.equal(item.type,             "trip_invite");
      assert.equal(item.direction,        "incoming");
      assert.equal(item.targetName,       "Bali Adventure");
      assert.equal(jsonObject(item.actor).handle,    "bob");
    } finally { await srv.close(); }
  });

  it("returns accepted friend request — all statuses included", async () => {
    const state = baseState();
    state.friend_requests.push({ id: FR_ID, requester_id: BOB_ID, recipient_id: ALICE_ID, status: "accepted", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await get(srv.port, "/api/me/requests", "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(jsonRows(r.body.items).length, 1);
      assert.equal(jsonRows(r.body.items)[0].status, "accepted");
    } finally { await srv.close(); }
  });

  it("returns outgoing trip invite for trip owner (actor = invitee)", async () => {
    const state = baseState();
    state.trips.push({ id: TRIP_ID, owner_id: ALICE_ID, title: "Tokyo Run" });
    state.trip_members.push({ trip_id: TRIP_ID, user_id: ALICE_ID, role: "owner",   created_at: T1 });
    state.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID,   role: "invited", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await get(srv.port, "/api/me/requests", "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(jsonRows(r.body.items).length, 1);
      const item = jsonRows(r.body.items)[0];
      assert.equal(item.type,          "trip_invite");
      assert.equal(item.direction,     "outgoing");
      assert.equal(item.targetName,    "Tokyo Run");
      assert.equal(jsonObject(item.actor).handle, "bob");
      assert.ok(jsonString(item.id).includes(TRIP_ID), "compound id includes tripId");
    } finally { await srv.close(); }
  });

  it("sorts items globally newest-first", async () => {
    const state = baseState();
    state.friend_requests.push({ id: FR_ID, requester_id: BOB_ID, recipient_id: ALICE_ID, status: "pending", created_at: T1 });
    state.circle_invites.push({ id: CI_ID,  owner_id: BOB_ID,    recipient_id: ALICE_ID, status: "pending", created_at: T2 });
    const srv = await startServer(state);
    try {
      const r = await get(srv.port, "/api/me/requests", "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(jsonRows(r.body.items).length, 2);
      assert.equal(jsonRows(r.body.items)[0].type, "circle_invite",  "newer circle invite comes first");
      assert.equal(jsonRows(r.body.items)[1].type, "friend_request", "older friend request comes second");
    } finally { await srv.close(); }
  });
});

// ── GET /api/me/requests/count ────────────────────────────────────────────────

describe("GET /api/me/requests/count", () => {
  it("returns 401 without auth token", async () => {
    const srv = await startServer(baseState());
    try {
      const r = await get(srv.port, "/api/me/requests/count");
      assert.equal(r.status, 401);
    } finally { await srv.close(); }
  });

  it("returns count 0 when no incoming requests", async () => {
    const srv = await startServer(baseState());
    try {
      const r = await get(srv.port, "/api/me/requests/count", "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(r.body.count, 0);
    } finally { await srv.close(); }
  });

  it("counts all incoming pending types", async () => {
    const state = baseState();
    state.friend_requests.push({ id: FR_ID,  requester_id: BOB_ID, recipient_id: ALICE_ID, status: "pending", created_at: T1 });
    state.circle_invites.push({ id: CI_ID,   owner_id: BOB_ID,    recipient_id: ALICE_ID, status: "pending", created_at: T1 });
    state.trips.push({ id: TRIP_ID, owner_id: BOB_ID, title: "Trip" });
    state.trip_members.push({ trip_id: TRIP_ID, user_id: ALICE_ID, role: "invited", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await get(srv.port, "/api/me/requests/count", "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(r.body.count, 3);
    } finally { await srv.close(); }
  });

  it("does not count outgoing requests in the badge count", async () => {
    const state = baseState();
    state.friend_requests.push({ id: FR_ID, requester_id: ALICE_ID, recipient_id: BOB_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await get(srv.port, "/api/me/requests/count", "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(r.body.count, 0);
    } finally { await srv.close(); }
  });
});

// ── POST /me/requests/friend_request/:id/accept ───────────────────────────────

describe("POST /me/requests/friend_request/:id/accept", () => {
  it("recipient accepts → status becomes accepted and friendship is created", async () => {
    const state = baseState();
    state.friend_requests.push({ id: FR_ID, requester_id: BOB_ID, recipient_id: ALICE_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/friend_request/${FR_ID}/accept`, "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(r.body.status, "friends");
      assert.equal(state.friend_requests[0].status, "accepted", "status mutated in state");
      assert.ok(state.friend_requests[0].responded_at, "responded_at recorded on accept");
      assert.ok(state.friend_requests[0].updated_at, "updated_at recorded on accept");
      assert.equal(state.user_friendships.length, 1, "friendship row created");
      assert.equal(state.user_friendships[0].accepted_request_id, FR_ID);
    } finally { await srv.close(); }
  });

  it("requester cannot accept their own request (403)", async () => {
    const state = baseState();
    state.friend_requests.push({ id: FR_ID, requester_id: ALICE_ID, recipient_id: BOB_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/friend_request/${FR_ID}/accept`, "alice-tok");
      assert.equal(r.status, 403);
      assert.equal(state.friend_requests[0].status, "pending", "status unchanged");
      assert.equal(state.user_friendships.length, 0, "no friendship created");
    } finally { await srv.close(); }
  });

  it("cannot accept an already-accepted request (400)", async () => {
    const state = baseState();
    state.friend_requests.push({ id: FR_ID, requester_id: BOB_ID, recipient_id: ALICE_ID, status: "accepted", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/friend_request/${FR_ID}/accept`, "alice-tok");
      assert.equal(r.status, 400);
    } finally { await srv.close(); }
  });
});

// ── POST /me/requests/friend_request/:id/decline ─────────────────────────────

describe("POST /me/requests/friend_request/:id/decline", () => {
  it("recipient declines → status becomes declined", async () => {
    const state = baseState();
    state.friend_requests.push({ id: FR_ID, requester_id: BOB_ID, recipient_id: ALICE_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/friend_request/${FR_ID}/decline`, "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(r.body.status, "declined");
      assert.equal(state.friend_requests[0].status, "declined");
      assert.ok(state.friend_requests[0].responded_at, "responded_at recorded on decline");
      assert.ok(state.friend_requests[0].updated_at, "updated_at recorded on decline");
    } finally { await srv.close(); }
  });

  it("requester cannot decline (only recipient can) → 403", async () => {
    const state = baseState();
    state.friend_requests.push({ id: FR_ID, requester_id: ALICE_ID, recipient_id: BOB_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/friend_request/${FR_ID}/decline`, "alice-tok");
      assert.equal(r.status, 403);
      assert.equal(state.friend_requests[0].status, "pending");
    } finally { await srv.close(); }
  });
});

// ── POST /me/requests/friend_request/:id/cancel ──────────────────────────────

describe("POST /me/requests/friend_request/:id/cancel", () => {
  it("requester cancels → status becomes cancelled", async () => {
    const state = baseState();
    state.friend_requests.push({ id: FR_ID, requester_id: ALICE_ID, recipient_id: BOB_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/friend_request/${FR_ID}/cancel`, "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(r.body.status, "cancelled");
      assert.equal(state.friend_requests[0].status, "cancelled");
      assert.ok(state.friend_requests[0].responded_at, "responded_at recorded on cancel");
      assert.ok(state.friend_requests[0].updated_at, "updated_at recorded on cancel");
    } finally { await srv.close(); }
  });

  it("recipient cannot cancel (only requester can) → 403", async () => {
    const state = baseState();
    state.friend_requests.push({ id: FR_ID, requester_id: BOB_ID, recipient_id: ALICE_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/friend_request/${FR_ID}/cancel`, "alice-tok");
      assert.equal(r.status, 403);
      assert.equal(state.friend_requests[0].status, "pending");
    } finally { await srv.close(); }
  });
});

// ── POST /me/requests/circle_invite/:id/accept ───────────────────────────────

describe("POST /me/requests/circle_invite/:id/accept", () => {
  it("recipient accepts → status accepted and circle_membership created", async () => {
    const state = baseState();
    state.circle_invites.push({ id: CI_ID, owner_id: BOB_ID, recipient_id: ALICE_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/circle_invite/${CI_ID}/accept`, "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(r.body.status, "accepted");
      assert.equal(r.body.ownerId, BOB_ID);
      assert.equal(state.circle_invites[0].status, "accepted");
      assert.equal(state.circle_memberships.length, 1, "membership created");
      assert.equal(state.circle_memberships[0].user_id,  BOB_ID);
      assert.equal(state.circle_memberships[0].other_id, ALICE_ID);
    } finally { await srv.close(); }
  });

  it("non-recipient cannot accept (403)", async () => {
    const state = baseState();
    state.circle_invites.push({ id: CI_ID, owner_id: ALICE_ID, recipient_id: BOB_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      // alice is the OWNER; she tries to accept her own invite — not allowed
      const r = await post(srv.port, `/api/me/requests/circle_invite/${CI_ID}/accept`, "alice-tok");
      assert.equal(r.status, 403);
      assert.equal(state.circle_memberships.length, 0);
    } finally { await srv.close(); }
  });
});

// ── POST /me/requests/circle_invite/:id/cancel ───────────────────────────────

describe("POST /me/requests/circle_invite/:id/cancel", () => {
  it("owner cancels their outgoing invite → status becomes cancelled", async () => {
    const state = baseState();
    state.circle_invites.push({ id: CI_ID, owner_id: ALICE_ID, recipient_id: BOB_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/circle_invite/${CI_ID}/cancel`, "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(r.body.status, "cancelled");
      assert.equal(state.circle_invites[0].status, "cancelled");
    } finally { await srv.close(); }
  });

  it("recipient cannot cancel a circle invite they received (403)", async () => {
    const state = baseState();
    state.circle_invites.push({ id: CI_ID, owner_id: BOB_ID, recipient_id: ALICE_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/circle_invite/${CI_ID}/cancel`, "alice-tok");
      assert.equal(r.status, 403);
      assert.equal(state.circle_invites[0].status, "pending");
    } finally { await srv.close(); }
  });
});

// ── POST /me/requests/circle_invite/:id/decline ──────────────────────────────

describe("POST /me/requests/circle_invite/:id/decline", () => {
  it("recipient declines → status becomes declined", async () => {
    const state = baseState();
    state.circle_invites.push({ id: CI_ID, owner_id: BOB_ID, recipient_id: ALICE_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/circle_invite/${CI_ID}/decline`, "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(r.body.status, "declined");
      assert.equal(state.circle_invites[0].status, "declined");
    } finally { await srv.close(); }
  });

  it("owner cannot decline their own invite (403)", async () => {
    const state = baseState();
    state.circle_invites.push({ id: CI_ID, owner_id: ALICE_ID, recipient_id: BOB_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/circle_invite/${CI_ID}/decline`, "alice-tok");
      assert.equal(r.status, 403);
      assert.equal(state.circle_invites[0].status, "pending");
    } finally { await srv.close(); }
  });
});

// ── POST /me/requests/trip_invite/:tripId/accept ─────────────────────────────

describe("POST /me/requests/trip_invite/:tripId/accept", () => {
  it("invitee accepts → role becomes member", async () => {
    const state = baseState();
    state.trips.push({ id: TRIP_ID, owner_id: BOB_ID, title: "Bali" });
    state.trip_members.push({ trip_id: TRIP_ID, user_id: ALICE_ID, role: "invited", created_at: T1 });
    state.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID,   role: "owner",   created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/trip_invite/${TRIP_ID}/accept`, "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(r.body.status, "member");
      const tm = state.trip_members.find((m) => m.trip_id === TRIP_ID && m.user_id === ALICE_ID);
      assert.equal(tm?.role, "member", "role updated in state");
    } finally { await srv.close(); }
  });

  it("acceptance seats the new member in the existing trip chat, as acceptance from Trips does", async () => {
    const state = baseState();
    state.trips.push({ id: TRIP_ID, owner_id: BOB_ID, title: "Bali" });
    state.trip_members.push({ trip_id: TRIP_ID, user_id: ALICE_ID, role: "invited", created_at: T1 });
    state.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID,   role: "owner",   created_at: T1 });
    state.trip_members.push({ trip_id: TRIP_ID, user_id: CAROL_ID, role: "invited", created_at: T1 }); // she has not answered
    state.message_threads = [{ id: "other-chat", trip_id: CI_ID, thread_type: "trip" }, { id: "trip-chat", trip_id: TRIP_ID, thread_type: "trip" }];
    state.message_thread_members = [{ thread_id: "trip-chat", user_id: BOB_ID, role: "admin", joined_at: T1, left_at: null }];
    const synced: string[] = [];
    state.onThreadRead = (tripId) => { synced.push(tripId); };
    const srv = await startServer(state);
    try {
      assert.equal((await post(srv.port, `/api/me/requests/trip_invite/${TRIP_ID}/accept`, "alice-tok")).status, 200);
      const seats = state.message_thread_members;
      for (let n = 0; n < 50 && seats.length < 2; n++) await new Promise((r) => setTimeout(r, 10)); // the seat follows the answer
      assert.deepEqual(synced, [TRIP_ID]);
      assert.deepEqual(seats.map((s) => [s.thread_id, s.user_id, s.role, s.left_at]), [
        ["trip-chat", BOB_ID, "admin", null],
        ["trip-chat", ALICE_ID, "member", null],
      ]);
    } finally { await srv.close(); }
  });

  it("non-invitee cannot accept (no row → 404)", async () => {
    const state = baseState();
    state.trips.push({ id: TRIP_ID, owner_id: BOB_ID, title: "Bali" });
    // alice is NOT a trip_member at all — carol is invited
    state.trip_members.push({ trip_id: TRIP_ID, user_id: CAROL_ID, role: "invited", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/trip_invite/${TRIP_ID}/accept`, "alice-tok");
      assert.equal(r.status, 404);
    } finally { await srv.close(); }
  });
});

// ── POST /me/requests/trip_invite/:tripId/decline ────────────────────────────

describe("POST /me/requests/trip_invite/:tripId/decline", () => {
  it("invitee declines → trip_members row is deleted", async () => {
    const state = baseState();
    state.trips.push({ id: TRIP_ID, owner_id: BOB_ID, title: "Bali" });
    state.trip_members.push({ trip_id: TRIP_ID, user_id: ALICE_ID, role: "invited", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/trip_invite/${TRIP_ID}/decline`, "alice-tok");
      assert.equal(r.status, 200);
      assert.equal(r.body.status, "declined");
      const remaining = state.trip_members.filter((m) => m.trip_id === TRIP_ID && m.user_id === ALICE_ID);
      assert.equal(remaining.length, 0, "invite row deleted");
    } finally { await srv.close(); }
  });

  it("non-invitee cannot decline (no row → 404)", async () => {
    const state = baseState();
    state.trips.push({ id: TRIP_ID, owner_id: BOB_ID, title: "Bali" });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/trip_invite/${TRIP_ID}/decline`, "alice-tok");
      assert.equal(r.status, 404);
    } finally { await srv.close(); }
  });
});

// ── POST /me/requests/trip_invite/:tripId/cancel ─────────────────────────────

describe("POST /me/requests/trip_invite/:tripId/cancel", () => {
  it("trip owner cancels invite → invitee row is deleted", async () => {
    const state = baseState();
    state.trips.push({ id: TRIP_ID, owner_id: ALICE_ID, title: "Bali" });
    state.trip_members.push({ trip_id: TRIP_ID, user_id: ALICE_ID, role: "owner",   created_at: T1 });
    state.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID,   role: "invited", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/trip_invite/${TRIP_ID}/cancel`, "alice-tok", { inviteeId: BOB_ID });
      assert.equal(r.status, 200);
      assert.equal(r.body.status, "cancelled");
      const remaining = state.trip_members.filter((m) => m.trip_id === TRIP_ID && m.user_id === BOB_ID);
      assert.equal(remaining.length, 0, "invitee row deleted");
    } finally { await srv.close(); }
  });

  it("non-owner cannot cancel a trip invite (403)", async () => {
    const state = baseState();
    state.trips.push({ id: TRIP_ID, owner_id: CAROL_ID, title: "Bali" });
    // alice is a member, not owner
    state.trip_members.push({ trip_id: TRIP_ID, user_id: ALICE_ID, role: "member",  created_at: T1 });
    state.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID,   role: "invited", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/trip_invite/${TRIP_ID}/cancel`, "alice-tok", { inviteeId: BOB_ID });
      assert.equal(r.status, 403);
      const remaining = state.trip_members.filter((m) => m.user_id === BOB_ID);
      assert.equal(remaining.length, 1, "invitee row untouched");
    } finally { await srv.close(); }
  });

  it("missing inviteeId returns 400", async () => {
    const state = baseState();
    state.trip_members.push({ trip_id: TRIP_ID, user_id: ALICE_ID, role: "owner", created_at: T1 });
    const srv = await startServer(state);
    try {
      const r = await post(srv.port, `/api/me/requests/trip_invite/${TRIP_ID}/cancel`, "alice-tok");
      assert.equal(r.status, 400);
    } finally { await srv.close(); }
  });
});

// ── Count transitions after actions ──────────────────────────────────────────

describe("count transitions after actions", () => {
  it("accepting a friend request removes it from the badge count", async () => {
    const state = baseState();
    state.friend_requests.push({ id: FR_ID, requester_id: BOB_ID, recipient_id: ALICE_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const before = await get(srv.port, "/api/me/requests/count", "alice-tok");
      assert.equal(before.body.count, 1);

      await post(srv.port, `/api/me/requests/friend_request/${FR_ID}/accept`, "alice-tok");

      const after = await get(srv.port, "/api/me/requests/count", "alice-tok");
      assert.equal(after.body.count, 0, "badge drops to 0 after accept");
    } finally { await srv.close(); }
  });

  it("declining a circle invite removes it from the badge count", async () => {
    const state = baseState();
    state.circle_invites.push({ id: CI_ID, owner_id: BOB_ID, recipient_id: ALICE_ID, status: "pending", created_at: T1 });
    const srv = await startServer(state);
    try {
      const before = await get(srv.port, "/api/me/requests/count", "alice-tok");
      assert.equal(before.body.count, 1);

      await post(srv.port, `/api/me/requests/circle_invite/${CI_ID}/decline`, "alice-tok");

      const after = await get(srv.port, "/api/me/requests/count", "alice-tok");
      assert.equal(after.body.count, 0, "badge drops to 0 after decline");
    } finally { await srv.close(); }
  });

  it("declining a trip invite removes it from the badge count", async () => {
    const state = baseState();
    state.trips.push({ id: TRIP_ID, owner_id: BOB_ID, title: "Bali" });
    state.trip_members.push({ trip_id: TRIP_ID, user_id: ALICE_ID, role: "invited", created_at: T1 });
    const srv = await startServer(state);
    try {
      const before = await get(srv.port, "/api/me/requests/count", "alice-tok");
      assert.equal(before.body.count, 1);

      await post(srv.port, `/api/me/requests/trip_invite/${TRIP_ID}/decline`, "alice-tok");

      const after = await get(srv.port, "/api/me/requests/count", "alice-tok");
      assert.equal(after.body.count, 0, "badge drops to 0 after decline");
    } finally { await srv.close(); }
  });
});

for (const status of ["left", "removed", "declined"]) {
  it(`keeps ${status} trip invitations out of the inbox, badge and actions`, async () => {
    const state = baseState();
    state.trips.push({id: TRIP_ID, owner_id: BOB_ID, title:"Retired"});
    state.trip_members.push({trip_id:TRIP_ID,user_id:ALICE_ID,role:"invited",status,created_at:T1},
      {trip_id:TRIP_ID,user_id:BOB_ID,role:"owner",created_at:T1});
    const before = JSON.stringify(state.trip_members);
    const srv = await startServer(state);
    try {
      for (const token of ["alice-tok","bob-tok"]) {
        const inbox = await get(srv.port, "/api/me/requests", token);
        assert.equal(inbox.status, 200);
        assert.ok(inbox.body && typeof inbox.body === "object" && "items" in inbox.body);
        assert.deepEqual(inbox.body.items, []);
      }
      const badge = await get(srv.port, "/api/me/requests/count", "alice-tok");
      assert.equal(badge.status, 200);
      assert.deepEqual(badge.body, { count: 0 });
      for (const action of ["accept","decline"]) {
        assert.equal((await post(srv.port,`/api/me/requests/trip_invite/${TRIP_ID}/${action}`,"alice-tok")).status,404);
      }
      assert.equal((await post(srv.port, `/api/me/requests/trip_invite/${TRIP_ID}/cancel`, "bob-tok", {inviteeId:ALICE_ID})).status,404);
      assert.equal(JSON.stringify(state.trip_members),before);
    } finally { await srv.close(); }
  });
}

describe("Trip invitations across Requests and Trips", () => {
  const action = (verb:string) => "/api/me/requests/trip_invite/" + TRIP_ID + "/" + verb;
  const pending = "/api/me/trip-invites/pending";
  const inbox = "/api/me/requests";
  const badge = inbox + "/count";
  function handover() {
    const s = baseState();
    s.trips.push({id:TRIP_ID, title:"Current trip", owner_id:CAROL_ID, visibility:"private"});
    s.trip_members.push({trip_id:TRIP_ID,user_id:ALICE_ID,role:"invited",status:"invited",created_at:T1},
      {trip_id:TRIP_ID,user_id:BOB_ID,role:"owner",created_at:T1});
    return s;
  }
  async function check(s:State, fn:(port:number) => Promise<void>) {
    const srv = await startServer(s);
    try { await fn(srv.port); } finally { await srv.close(); }
  }
  it("attributes the invite to the current owner without a membership row", async () => {
    await check(handover(), async port => {
      const answer = await get(port,inbox,"alice-tok");
      assert.equal(answer.status,200);
      assert.deepEqual((answer.body as InboxItemResult).items.map(item => item.actor?.id),[CAROL_ID]);
      const outgoing = await get(port,inbox,"carol-tok");
      assert.deepEqual((outgoing.body as InboxItemResult).items.map(item => [item.id,item.direction]),[[TRIP_ID+"|"+ALICE_ID,"outgoing"]]);
    });
  });
  it("removes outgoing details from the former owner even when transfer races the list",async () => {
    for (const during of [false,true]) {
      const s = handover();
      if (during) { s.trips[0].owner_id=BOB_ID; s.transferAfterListing=CAROL_ID; }
      await check(s,async port => {
        assert.deepEqual((await get(port,inbox,"bob-tok")).body,{items:[]});
      });
    }
  });
  it("only allows the current owner to cancel",async () => {
    const s = handover();
    await check(s,async port => {
      const cancel = (token:string) => post(port,action("cancel"),token,{inviteeId:ALICE_ID});
      assert.equal((await cancel("bob-tok")).status,403);
      assert.equal(s.trip_members.length,2);
      assert.equal((await cancel("carol-tok")).status,200);
      assert.equal(s.trip_members.length,1);
      assert.equal(s.trip_members[0].user_id,BOB_ID);
    });
  });
  type InboxItemResult = {items:Array<{id:string; direction:string; actor:{id:string}|null}>};
  for (const why of ["expired","cancelled","incoming block","outgoing block"]) {
    it("removes an unavailable invitation from all three reads for "+why,async () => {
      const s = handover();
      if (why === "expired") s.trips[0].end_date="2001-01-01";
      if (why === "cancelled") s.trips[0].status="cancelled";
      if (why === "incoming block") s.blocks.push({blocker_id:CAROL_ID,blocked_id:ALICE_ID});
      if (why === "outgoing block") s.blocks.push({blocker_id:ALICE_ID,blocked_id:CAROL_ID});
      await check(s,async port => {
        assert.deepEqual((await get(port,inbox,"alice-tok")).body,{items:[]});
        assert.deepEqual((await get(port,inbox,"carol-tok")).body,{items:[]});
        assert.deepEqual((await get(port,badge,"alice-tok")).body,{count:0});
        assert.deepEqual((await get(port,pending,"alice-tok")).body,{invites:[]});
        assert.equal(s.trip_members.length,2);
      });
    });
  }
  for (const table of ["trips","trip_members","blocks","circle_invites","friend_requests"]) {
    it("refuses incomplete lists and badge counts when "+table+" is unreadable",async () => {
      const s = handover();
      s.failRead = table;
      await check(s,async port => {
        for (const path of [inbox,badge]) {
          const r = await get(port,path,"alice-tok");
          assert.equal(r.status,503,path);
          assert.doesNotMatch(JSON.stringify(r.body),/private fixture failure|Current trip/);
        }
        if (table==="blocks") assert.equal((await get(port,pending,"alice-tok")).status,503);
      });
    });
  }
  for (const fromRequests of [true,false]) {
    const via = fromRequests ? "Requests" : "Trips";
    const path = (verb:string) => fromRequests ? action(verb) : "/api/trips/"+TRIP_ID+"/"+verb+"-invite";
    for (const why of ["host","private","public","expired","blocks","mutual","outage","trust outage","owner unknown"]) {
      it(via+" checks "+why+" on acceptance",async () => {
        const s=handover();
        if (why==="host") s.trust_restrictions.push({user_id:CAROL_ID,restriction_type:"hosting"});
        if (why==="private" || why==="public") s.trust_restrictions.push({user_id:ALICE_ID,restriction_type:"private_plan_access"});
        if (why==="public") s.trips[0].visibility="public";
        if (why==="expired") s.trips[0].end_date="2001-01-01";
        if (why==="blocks" || why==="mutual") s.blocks.push({blocker_id:ALICE_ID,blocked_id:CAROL_ID});
        if (why==="mutual") s.blocks.push({blocker_id:CAROL_ID,blocked_id:ALICE_ID});
        if (why==="outage") s.failRead="blocks";
        if (why==="trust outage") s.failRead="trust_restrictions";
        if (why==="owner unknown") s.failRead="trips";
        await check(s,async port => {
          const r = await post(port,path("accept"),"alice-tok");
          const expected = why==="public" ? 200 : why==="expired" ? 410 : s.failRead ? 503 : 403;
          assert.equal(r.status,expected,JSON.stringify(r.body));
          assert.equal(s.trip_members[0].role,expected===200?"member":"invited");
          if (expected===200) assert.equal(s.trip_members[0].status,"accepted");
          if (why==="host" || why==="blocks" || why==="mutual") {
            assert.doesNotMatch(JSON.stringify(r.body),/hosting|restricted|blocked|blocker/i);
          }
        });
      });
    }
    it(via+" binds the existing 48-hour decline cooldown to the current host",async () => {
      const s=handover();
      await check(s,async port => {
        const start = Date.now();
        const decline = await post(port,path("decline"),"alice-tok");
        assert.equal(decline.status,200);
        assert.equal(s.user_interaction_cooldowns.length,1);
        const entry = s.user_interaction_cooldowns[0];
        assert.deepEqual([entry.user_id,entry.target_user_id,entry.cooldown_type],[CAROL_ID,ALICE_ID,"trip_invite"]);
        assert.ok(Date.parse(entry.expires_at)>=start+48*3600000 && Date.parse(entry.expires_at)<=Date.now()+48*3600000);
        const again = await post(port,"/api/trips/"+TRIP_ID+"/invite","carol-tok",{userId:ALICE_ID});
        assert.equal(again.status,403);
        assert.equal(s.trip_members.length,1);
      });
    });
  }

  for (const [path,token] of [
    [action("accept"),"alice-tok"], [action("decline"),"alice-tok"], [action("cancel"),"carol-tok"],
    ["/api/trips/"+TRIP_ID+"/accept-invite","alice-tok"], ["/api/trips/"+TRIP_ID+"/decline-invite","alice-tok"],
  ]) {
    for (const race of ["accepted","replaced","withdrawn","deleted","transferred"]) {
      it(path+" does not change a concurrently "+race+" invitation",async () => {
        const s = handover();
        s.beforeWrite = () => {
          const first=s.trip_members[0];
          if (race==="accepted") Object.assign(first,{role:"member",status:"accepted"});
          if (race==="replaced") first.created_at=T2;
          if (race==="withdrawn") first.status="removed";
          if (race==="deleted") s.trip_members.shift();
          if (race==="transferred") s.trips[0].owner_id=BOB_ID;
        };
        await check(s,async port => {
          const r=await post(port,path,token,{inviteeId:ALICE_ID});
          assert.equal(r.status,409);
          assert.equal(s.user_interaction_cooldowns.length,0);
          const row = s.trip_members.find(m => m.user_id===ALICE_ID);
          if (race==="deleted") assert.equal(row,undefined);
          else assert.deepEqual([row?.role,row?.status,row?.created_at],
            race==="accepted" ? ["member","accepted",T1] : ["invited",race==="withdrawn"?"removed":"invited",race==="replaced"?T2:T1]);
        });
      });
    }
  }
  it("never acknowledges a failed cancellation",async () => {
    const s = handover();
    s.failDelete = true;
    await check(s,async port => {
      const r=await post(port,action("cancel"),"carol-tok",{inviteeId:ALICE_ID});
      assert.equal(r.status,500);
      assert.equal(s.trip_members[0].role,"invited");
    });
  });
});
