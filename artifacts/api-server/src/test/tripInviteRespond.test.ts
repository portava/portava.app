/**
 * Integration tests for trip invite accept/decline routes.
 *
 * Covers:
 *   POST /api/trips/:tripId/accept-invite
 *   POST /api/trips/:tripId/decline-invite
 *
 *  1.  No auth header → 401 (accept)
 *  2.  Invalid token → 401 (accept)
 *  3.  Invalid tripId → 400 (accept)
 *  4.  No invitation row for user → 404 (accept)
 *  5.  Invited user accepts → 200, role transitions to "member" in state
 *  6.  Already-member user tries to accept → 400 invalid_payload
 *  7.  No auth header → 401 (decline)
 *  8.  Invalid token → 401 (decline)
 *  9.  Invalid tripId → 400 (decline)
 * 10.  No invitation row for user → 404 (decline)
 * 11.  Invited user declines → 200, row deleted from state
 * 12.  Already-member user tries to decline → 400 invalid_payload
 * 13.  Already-declined (row deleted) user tries to re-decline → 404
 * 14.  Already-declined (row deleted) user tries to accept → 404
 *
 * Runtime: node:test + node:assert/strict
 * Run: node --import tsx/esm --test src/test/tripInviteRespond.test.ts
 */
import { jsonObject } from "./helpers/jsonResponse.js";
import { legacyInvitationFixture } from "./legacyInvitationFixture.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import requestsRouter from "../routes/requests.js";
import tripsRouter from "../routes/trips.js"; import { _setTestFetch } from "../lib/push.js"; import { _resetTripPushBudget } from "../domain/trips/policies/tripPush.js";

// ── ID constants (valid UUIDs) ────────────────────────────────────────────────

const ALICE_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const BOB_ID   = "bbbbbbbb-0000-0000-0000-000000000002";
const TRIP_ID  = "33333333-0000-0000-0000-000000000001";

// ── Fake state ────────────────────────────────────────────────────────────────

interface TM { trip_id: string; user_id: string; role: string }
interface Trip { id: string; owner_id: string; title: string }

interface State {
  users:        Record<string, { id: string } | null>;
  trips:        Trip[];
  trip_members: TM[];
  profiles:     Array<{ id: string; display_name?: string; expo_push_token?: string }>;
  /** census-trust §31: the private-plan gate's input. */
  trust_restrictions?: Array<{ user_id: string; restriction_type: string }>;
  /** Tables whose reads RESOLVE `{ data: null, error }` — the real supabase-js failure shape. */
  readErrors?: Record<string, { code: string; message: string }>;
  /** Answers every acceptance RPC, kernel or not, with this error (a trigger's refusal resolves like this). */
  duplicateAccept?: boolean;
  acceptError?: { code: string; message: string };
  accepted?: string[];
}

function baseState(): State {
  return {
    users: {
      "alice-tok": { id: ALICE_ID },
      "bob-tok":   { id: BOB_ID },
    },
    trips: [
      { id: TRIP_ID, owner_id: ALICE_ID, title: "Beach Trip" },
    ],
    trip_members: [],
    profiles: [
      { id: ALICE_ID, display_name: "Alice" },
      { id: BOB_ID,   display_name: "Bob" },
    ],
  };
}

// ── Fake Supabase client ──────────────────────────────────────────────────────

function makeFakeClient(state: State) {
  function from(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let _op: "select" | "update" | "delete" | "insert" = "select";
    let _updatePayload: any = null;

    let returning = false;
    const b: any = {
      select(_cols?: string) { returning = _op !== "select"; return b; },
      update(patch: any) { _op = "update"; _updatePayload = patch; return b; },
      delete() { _op = "delete"; return b; },
      insert(row: any) { _op = "insert"; return b; },
      eq(col: string, val: any) { filters.push((r: any) => r[col] === val); return b; },
      in(col: string, vals: any[]) { filters.push((r: any) => vals.includes(r[col])); return b; },
      // `is` / `or` are what getRestrictionState chains on trust_restrictions
      // (`.is("lifted_at", null).or("expires_at.is.null,…")`). Before §31 this
      // fake had neither, so that read THREW, getRestrictionState degraded to
      // fail_closed — and case 5 below passed only because fail_closed used to
      // leave private_plan_access OPEN. Unlifted, unexpired rows are all this
      // suite seeds, so both are honest no-ops here.
      is(column:string, value:unknown) {
        filters.push(r => value === null ? r[column] == null : r[column] === value);
        return b;
      },
      upsert(row:unknown) {
        const target = ((state as any)[table] ??= []);
        target.push(row);
        return Promise.resolve({data:null,error:null});
      },
      or() { return b; },
      maybeSingle() { return resolveOne(); },
      single() { return resolveOne(); },
      then(onF: any, onR: any) {
        if (_op === "update") return resolveUpdate().then(onF, onR);
        if (_op === "delete") return resolveDelete().then(onF, onR);
        if (_op === "insert") return Promise.resolve({ data: null, error: null }).then(onF, onR);
        return resolveList().then(onF, onR);
      },
    };

    function getSource(): any[] { return (state as any)[table] ?? []; }
    function matchedRows() { return getSource().filter((r: any) => filters.every((f) => f(r))); }
    const readError = state.readErrors?.[table] ?? null;

    async function resolveOne() {
      if (readError) return { data: null, error: readError };
      const m = matchedRows();
      return { data: m[0] ? { ...m[0] } : null, error: null };
    }

    async function resolveList() {
      if (readError) return { data: null, error: readError };
      return { data: matchedRows().map((r) => ({ ...r })), error: null };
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
      (state as any)[table] = getSource().filter((r: any) => !filters.every((f) => f(r)));
      return { data: returning ? changed : null, error: null };
    }

    return b;
  }

  return {
    from,
    rpc: async (name: string, args: any) => {
      if (state.duplicateAccept) {
        (state.accepted ??= []).push(name);
        return { data: { ok: true, duplicate: true, version: 2, trip_id: TRIP_ID, user_id: BOB_ID, action: "accept" }, error: null };
      }
      if (!state.acceptError) return legacyInvitationFixture(state)(name, args);
      (state.accepted ??= []).push(name);
      return { data: null, error: state.acceptError };
    },
    auth: {
      getUser: async (token: string) => {
        const u = state.users[token];
        if (!u) return { data: { user: null }, error: { message: "invalid token" } };
        return { data: { user: u }, error: null };
      },
    },
  };
}

// ── Server helpers ─────────────────────────────────────────────────────────────

function makeApp(state: State) {
  _setTestClient(makeFakeClient(state), true);
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use("/api", tripsRouter, requestsRouter);
  return app;
}

interface TestServer { port: number; state: State; close: () => Promise<void> }

async function startServer(state: State): Promise<TestServer> {
  const app = makeApp(state);
  return new Promise((resolve, reject) => {
    const srv = createServer(app);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      srv.unref();
      resolve({
        port, state,
        close: () => new Promise<void>((res, rej) => {
          srv.closeAllConnections();
          srv.close((e) => e ? rej(e) : res());
        }),
      });
    });
    srv.on("error", reject);
  });
}

async function post(port: number, path: string, token?: string) {
  const headers: Record<string, string> = { "Content-Type": "application/json", connection: "close" };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers });
  return { status: res.status, body: jsonObject(await res.json()) };
}

// ── POST /api/trips/:tripId/accept-invite ─────────────────────────────────────

describe("POST /api/trips/:tripId/accept-invite", () => {
  it("1. missing Authorization header returns 401", async () => {
    const s = baseState();
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/${TRIP_ID}/accept-invite`);
    assert.equal(r.status, 401);
    await close();
  });

  it("2. invalid/expired token returns 401", async () => {
    const s = baseState();
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/${TRIP_ID}/accept-invite`, "bad-token");
    assert.equal(r.status, 401);
    await close();
  });

  it("3. invalid tripId format returns 400", async () => {
    const s = baseState();
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/not-a-uuid/accept-invite`, "bob-tok");
    assert.equal(r.status, 400);
    assert.equal(r.body?.error, "invalid_payload");
    await close();
  });

  it("4. user with no invitation row returns 404", async () => {
    const s = baseState();
    // Bob has no trip_members row at all
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/${TRIP_ID}/accept-invite`, "bob-tok");
    assert.equal(r.status, 404);
    assert.equal(r.body?.error, "not_found");
    await close();
  });

  it("5. invited user accepts — returns 200 and role transitions to 'member' in state", async () => {
    const s = baseState();
    s.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID, role: "invited" });
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/${TRIP_ID}/accept-invite`, "bob-tok");
    assert.equal(r.status, 200);
    assert.equal(r.body?.status, "accepted");
    assert.equal(r.body?.tripId, TRIP_ID);
    assert.equal(r.body?.role, "member");
    // Verify role was updated in state
    const row = s.trip_members.find((m) => m.user_id === BOB_ID && m.trip_id === TRIP_ID);
    assert.ok(row, "membership row should still exist after accept");
    assert.equal(row!.role, "member");
    await close();
  });

  it("5b. accepting closes the traveler's own pending join request, and nobody else's (D18-3)", async () => {
    const s: any = baseState();
    s.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID, role: "invited" });
    s.trip_join_requests = [
      { id: "bob", trip_id: TRIP_ID, user_id: BOB_ID, status: "pending" },
      { id: "bob-elsewhere", trip_id: ALICE_ID, user_id: BOB_ID, status: "pending" },
      { id: "carl", trip_id: TRIP_ID, user_id: ALICE_ID, status: "pending" },
    ];
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/${TRIP_ID}/accept-invite`, "bob-tok");
    assert.equal(r.status, 200);
    assert.deepEqual(s.trip_join_requests.map((x: any) => x.status), ["cancelled", "pending", "pending"]);
    await close();
  });

  for (const kernel of [false, true]) {
    const door = kernel ? "trip_kernel_execute" : "trip_legacy_invitation_response";
    for (const path of [`/api/trips/${TRIP_ID}/accept-invite`, `/api/me/requests/trip_invite/${TRIP_ID}/accept`]) {
      it(`a duplicate acceptance leaves a later join request alone (${door}, ${path})`, async () => {
        const s: any = baseState();
        s.feature_flags = [{ flag: "trip_kernel_enabled", enabled: kernel }];
        s.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID, role: "invited" });
        s.trip_join_requests = [{ id: "later", trip_id: TRIP_ID, user_id: BOB_ID, status: "pending" }];
        s.duplicateAccept = true;
        const { port, close } = await startServer(s);
        try {
          const replay = await post(port, path, "bob-tok");
          assert.equal(replay.status, 200);
          assert.deepEqual(s.accepted, [door]);
          assert.equal(s.trip_join_requests[0].status, "pending");
        } finally { await close(); }
      });
    }

    it(`5c. a trip at its member limit is a clear 409, not a server error (${door}, D19-2)`, async () => {
      const s: any = baseState();
      s.feature_flags = [{ flag: "trip_kernel_enabled", enabled: kernel }];
      s.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID, role: "invited" });
      s.trip_join_requests = [{ id: "bob", trip_id: TRIP_ID, user_id: BOB_ID, status: "pending" }];
      s.acceptError = { code: "P0001", message: "trip_full" };
      const { port, close } = await startServer(s);
      try {
        const full = await post(port, `/api/trips/${TRIP_ID}/accept-invite`, "bob-tok");
        assert.deepEqual(s.accepted, [door]);
        assert.deepEqual([full.status, full.body], [409, { error: "conflict", message: "This trip is full", reason: "TRIP_PARTICIPANT_CAPACITY_REACHED" }]);
        assert.equal(s.trip_members[0].role, "invited");
        assert.equal(s.trip_join_requests[0].status, "pending");
        s.acceptError = { code: "P0001", message: "something else" };
        assert.equal((await post(port, `/api/trips/${TRIP_ID}/accept-invite`, "bob-tok")).status, 500);
      } finally { await close(); }
    });
  }

  it("6. already-member user tries to accept — returns 400 invalid_payload", async () => {
    const s = baseState();
    s.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID, role: "member" });
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/${TRIP_ID}/accept-invite`, "bob-tok");
    assert.equal(r.status, 400);
    assert.equal(r.body?.error, "invalid_payload");
    // State must be unchanged
    const row = s.trip_members.find((m) => m.user_id === BOB_ID && m.trip_id === TRIP_ID);
    assert.equal(row?.role, "member", "role should remain 'member' — no side effects");
    await close();
  });
});

// ── POST /api/trips/:tripId/decline-invite ────────────────────────────────────

describe("POST /api/trips/:tripId/decline-invite", () => {
  it("7. missing Authorization header returns 401", async () => {
    const s = baseState();
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/${TRIP_ID}/decline-invite`);
    assert.equal(r.status, 401);
    await close();
  });

  it("8. invalid/expired token returns 401", async () => {
    const s = baseState();
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/${TRIP_ID}/decline-invite`, "bad-token");
    assert.equal(r.status, 401);
    await close();
  });

  it("9. invalid tripId format returns 400", async () => {
    const s = baseState();
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/not-a-uuid/decline-invite`, "bob-tok");
    assert.equal(r.status, 400);
    assert.equal(r.body?.error, "invalid_payload");
    await close();
  });

  it("10. user with no invitation row returns 404", async () => {
    const s = baseState();
    // Bob has no trip_members row
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/${TRIP_ID}/decline-invite`, "bob-tok");
    assert.equal(r.status, 404);
    assert.equal(r.body?.error, "not_found");
    await close();
  });

  it("11. invited user declines — returns 200 and row is deleted from state", async () => {
    const s = baseState();
    s.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID, role: "invited" });
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/${TRIP_ID}/decline-invite`, "bob-tok");
    assert.equal(r.status, 200);
    assert.equal(r.body?.status, "declined");
    assert.equal(r.body?.tripId, TRIP_ID);
    // Verify row was deleted
    const row = s.trip_members.find((m) => m.user_id === BOB_ID && m.trip_id === TRIP_ID);
    assert.equal(row, undefined, "membership row should be deleted after decline");
    await close();
  });

  it("12. already-member user tries to decline — returns 400 invalid_payload, no side effects", async () => {
    const s = baseState();
    s.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID, role: "member" });
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/${TRIP_ID}/decline-invite`, "bob-tok");
    assert.equal(r.status, 400);
    assert.equal(r.body?.error, "invalid_payload");
    // Row must remain untouched
    const row = s.trip_members.find((m) => m.user_id === BOB_ID && m.trip_id === TRIP_ID);
    assert.ok(row, "row should still exist — no side effects");
    assert.equal(row!.role, "member");
    await close();
  });

  it("13. re-decline after row already deleted returns 404", async () => {
    const s = baseState();
    // Simulate a previous decline having removed the row — Bob has no row at all
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/${TRIP_ID}/decline-invite`, "bob-tok");
    assert.equal(r.status, 404);
    assert.equal(r.body?.error, "not_found");
    await close();
  });

  it("14. accept after row deleted (post-decline) returns 404", async () => {
    const s = baseState();
    // Bob declined previously — row is gone
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/${TRIP_ID}/accept-invite`, "bob-tok");
    assert.equal(r.status, 404);
    assert.equal(r.body?.error, "not_found");
    await close();
  });
});

// ── census-trust §31 — the private-plan gate must not grant on an UNREAD restriction ──
//
// Accepting an invitation to a private trip IS joining a private plan, which is
// what `private_plan_access` ("excluded from private plans") gates.
// getRestrictionState used to leave that type OPEN when trust_restrictions
// could not be read, so a restricted user accepted a private-trip invitation
// on the strength of a read that never answered. The gate now answers that
// case with the retryable 503 the hosting gate uses — and never with the
// restriction message, which would accuse an unrestricted user.
/** The one response field these cases read. */
const errorOf = (r: { body: unknown }): string | undefined => (r.body as { error?: string } | null)?.error;

describe("POST /api/trips/:tripId/accept-invite — an unread trust restriction is not 'no restriction'", () => {
  it("15. CONTROL — an ACTIVE private_plan_access restriction refuses a private trip with 403 trust_restriction", async () => {
    const s = baseState();
    s.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID, role: "invited" });
    s.trust_restrictions = [{ user_id: BOB_ID, restriction_type: "private_plan_access" }];
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/${TRIP_ID}/accept-invite`, "bob-tok");
    assert.equal(r.status, 403);
    assert.equal(errorOf(r), "trust_restriction");
    assert.equal(s.trip_members.find((m) => m.user_id === BOB_ID)?.role, "invited", "the invitation is NOT accepted");
    await close();
  });

  it("16. an UNREADABLE trust_restrictions answers 503 and the invitation stays unaccepted", async () => {
    const s = baseState();
    s.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID, role: "invited" });
    s.readErrors = { trust_restrictions: { code: "57014", message: "canceling statement due to statement timeout" } };
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/${TRIP_ID}/accept-invite`, "bob-tok");
    assert.notEqual(r.status, 200, "an unread restriction state must not admit the user to a private trip");
    assert.equal(r.status, 503);
    assert.equal(errorOf(r), "degraded_unavailable");
    assert.notEqual(errorOf(r), "trust_restriction", "an outage is not a restriction on this person");
    assert.equal(s.trip_members.find((m) => m.user_id === BOB_ID)?.role, "invited", "the invitation is NOT accepted");
    await close();
  });

  it("17. a COLUMN-drift error ('… does not exist', 42703) is an unread state too — 503, invitation unaccepted", async () => {
    const s = baseState();
    s.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID, role: "invited" });
    s.readErrors = { trust_restrictions: { code: "42703", message: "column trust_restrictions.lifted_at does not exist" } };
    const { port, close } = await startServer(s);
    const r = await post(port, `/api/trips/${TRIP_ID}/accept-invite`, "bob-tok");
    assert.equal(r.status, 503, JSON.stringify(r.body));
    assert.equal(errorOf(r), "degraded_unavailable");
    assert.equal(s.trip_members.find((m) => m.user_id === BOB_ID)?.role, "invited");
    await close();
  });
});

describe("the push that an invitation was declined", () => {
  const declined = async (blocks: Array<{ blocker_id: string; blocked_id: string }>, readErrors?: State["readErrors"]) => {
    const s = { ...baseState(), blocks, feature_flags: [{ flag: "push_notifications_enabled", enabled: true }], readErrors } as State;
    s.profiles = [{ id: ALICE_ID, display_name: "Alice", expo_push_token: "ExponentPushToken[alice]" }, { id: BOB_ID, handle: "bob" } as State["profiles"][number]];
    s.trip_members.push({ trip_id: TRIP_ID, user_id: BOB_ID, role: "invited" });
    const pushed: Array<{ to: string; body: string }> = [];
    _resetTripPushBudget();
    _setTestFetch((async (_url: string, init: { body: string }) => { pushed.push(...[JSON.parse(init.body)].flat()); return { ok: true, status: 200, json: async () => ({ data: [{ status: "ok", id: "t" }] }) }; }) as never);
    const { port, close } = await startServer(s);
    try {
      const r = await post(port, `/api/trips/${TRIP_ID}/decline-invite`, "bob-tok");
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(s.trip_members.length, 0, "the invitation is declined whatever the push may say");
      for (let i = 0; i < 100 && pushed.length === 0; i++) await new Promise((done) => setTimeout(done, 5));
      return pushed.map((p) => [p.to, p.body]);
    } finally { await close(); _setTestFetch(null); }
  };
  const told = (who: string) => [["ExponentPushToken[alice]", `${who} declined your invitation to Beach Trip`]];

  it("CONTROL: without a block the owner hears who declined", async () => { assert.deepEqual(await declined([]), told("@bob")); });
  for (const [way, row] of [["the owner blocked them", { blocker_id: ALICE_ID, blocked_id: BOB_ID }], ["they blocked the owner", { blocker_id: BOB_ID, blocked_id: ALICE_ID }]] as const) {
    it(`${way}: the owner hears that someone declined, not who`, async () => { assert.deepEqual(await declined([row]), told("Someone")); });
  }
  it("while blocks cannot be read the owner is told without a name", async () => {
    assert.deepEqual(await declined([], { blocks: { code: "08006", message: "connection reset" } }), told("Someone"));
  });
});
