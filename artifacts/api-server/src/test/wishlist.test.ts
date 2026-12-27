/**
 * Wishlist API — backend tests
 *
 * Covers:
 * - GET /api/wishlist returns places ordered by saved_at DESC
 * - GET /api/wishlist?list=<id> filters by list_id
 * - POST /api/wishlist upserts a place (idempotent)
 * - POST /api/wishlist rejects missing placeId / placeData
 * - DELETE /api/wishlist/:placeId removes a specific place
 * - DELETE /api/wishlist/:placeId?list=<id> scopes the delete to a list
 * - DELETE /api/wishlist clears all places for the user
 * - Unauthenticated requests return 401
 * - DB errors surface as 500
 * - OSM save-count deduplication (trackOsmPlaceSave / trackOsmPlaceUnsave)
 */
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import app from "../app.js";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { trackOsmPlaceSave, trackOsmPlaceUnsave } from "../routes/wishlist.js";

type Row = Record<string, any>;

const USER_ID  = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const OTHER_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

function makeFakeClient(initialRows: Row[] = [], opts: { dbError?: string } = {}) {
  let rows: Row[] = [...initialRows];
  let lastUpsert: Row | null = null;
  let lastDelete: { placeId?: string; listId?: string; all?: boolean } | null = null;

  /** The same builder with `dbError` suppressed — for tables this suite is not
   *  injecting a failure into (see `from` below). */
  function chainNoError(sourceRows: Row[]) {
    const obj: any = {
      select()      { return obj; },
      eq()          { return obj; },
      order()       { return obj; },
      limit()       { return obj; },
      single()      { return Promise.resolve({ data: sourceRows[0] ?? null, error: null }); },
      maybeSingle() { return Promise.resolve({ data: sourceRows[0] ?? null, error: null }); },
      then(resolve: any) { return resolve({ data: sourceRows, error: null }); },
    };
    return obj;
  }

  function chain(sourceRows: Row[]) {
    let filtered = [...sourceRows];
    let _delete = false;
    let _upsert: Row | null = null;
    let _ascending = true;
    let _orderCol: string | null = null;
    let onlyKind = false;

    const obj: any = {
      select(fields: string) { onlyKind = fields === "source_kind:place_data->>type"; return obj; },
      insert(d: Row) { return obj; },
      upsert(d: Row, _opts?: any) {
        _upsert = d;
        lastUpsert = d;
        return obj;
      },
      update(d: Row) { return obj; },
      delete()     { _delete = true; return obj; },
      eq(col: string, val: any) {
        filtered = filtered.filter((r) => r[col] === val);
        return obj;
      },
      neq(col: string, val: unknown) { filtered = filtered.filter(r => r[col] !== val); return obj; },
      order(col: string, o?: { ascending?: boolean }) {
        _orderCol = col;
        _ascending = o?.ascending ?? true;
        return obj;
      },
      limit(n: number) { filtered = filtered.slice(0, n); return obj; },
      single()      { return Promise.resolve({ data: filtered[0] ?? null, error: opts.dbError ? { message: opts.dbError } : null }); },
      maybeSingle() { return Promise.resolve({ data: filtered[0] ?? null, error: opts.dbError ? { message: opts.dbError } : null }); },
      then(resolve: any) {
        if (opts.dbError) {
          return resolve({ data: null, error: { message: opts.dbError } });
        }
        if (_delete) {
          lastDelete = { all: filtered.length === rows.length };
          rows = rows.filter((r) => !filtered.includes(r));
          return resolve({ data: null, error: null });
        }
        if (_upsert) {
          const existing = rows.findIndex(
            (r) => r.user_id === _upsert!.user_id &&
                   r.place_id === _upsert!.place_id &&
                   r.list_id === _upsert!.list_id,
          );
          if (existing >= 0) {
            rows[existing] = { ...rows[existing], ..._upsert };
          } else {
            rows.push({ id: `id-${rows.length}`, ..._upsert });
          }
          return resolve({ data: null, error: null });
        }
        if (_orderCol) {
          filtered.sort((a, b) => {
            const av = a[_orderCol!];
            const bv = b[_orderCol!];
            return _ascending ? (av < bv ? -1 : 1) : (av < bv ? 1 : -1);
          });
        }
        if (onlyKind) return resolve({ data: filtered.map(row => ({ source_kind: row.place_data?.type ?? null })), error: null });
        return resolve({ data: filtered, error: null });
      },
    };
    return obj;
  }

  return {
    getRows: () => rows,
    from(table: string) {
      // `requireUser`'s ban gate reads `profiles.account_status` before any
      // route body runs (lib/http.ts). Since A1 an unreadable `account_status`
      // is a 503 `degraded_unavailable` refusal — correct, but it is the AUTH
      // layer, not this one. Erroring `profiles` alongside `wishlist_places`
      // would make the "DB error propagation" suite below assert the gate's
      // refusal instead of the wishlist route's `db_error`, which is the
      // opposite of what it exists to check. The gate gets a healthy read; the
      // route's own table keeps the injected failure.
      if (table === "profiles") return chainNoError([{ account_status: "active" }]);
      return chain(table === "wishlist_places" ? rows : []);
    },
    auth: {
      getUser(_token: string) {
        if (_token === "valid-token") {
          return Promise.resolve({ data: { user: { id: USER_ID } }, error: null });
        }
        return Promise.resolve({ data: { user: null }, error: { message: "invalid token" } });
      },
    },
  };
}

async function req(
  server: Server,
  method: string,
  path: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<{ status: number; body: any }> {
  const port = (server.address() as any).port as number;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.token) headers["Authorization"] = `Bearer ${opts.token}`;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

describe("GET /api/wishlist", () => {
  let server: Server;
  beforeEach(async () => {
    _setTestClient(makeFakeClient([
      { id: "r1", user_id: USER_ID,  place_id: "p1", place_data: { id: "p1", name: "Cafe" },  list_id: "global", saved_at: "2026-06-01T00:00:00Z" },
      { id: "r2", user_id: USER_ID,  place_id: "p2", place_data: { id: "p2", name: "Beach" }, list_id: "global", saved_at: "2026-06-02T00:00:00Z" },
      { id: "r3", user_id: OTHER_ID, place_id: "p3", place_data: { id: "p3", name: "Park" },  list_id: "global", saved_at: "2026-06-01T00:00:00Z" },
    ]), true);
    await new Promise<void>((r) => {
      server = createServer(app).listen(0, "127.0.0.1", r);
    });
  });
  afterEach(async () => {
    _clearTestClient();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("returns only the authenticated user's places", async () => {
    const { status, body } = await req(server, "GET", "/api/wishlist", { token: "valid-token" });
    assert.equal(status, 200);
    assert.ok(Array.isArray(body.places));
    assert.equal(body.places.length, 2);
    assert.ok(body.places.every((p: any) => p.id !== "p3"));
  });

  it("returns only a routing hint for this owner's exact legacy reminder, never private fields", async () => {
    const id = "01234567-89ab-4cde-89ab-0123456789ab";
    const path = "/api/wishlist?reminderTarget=" + id;
    const saved = { place_id: id, place_data: { type: "hidden_gem", name: "Private" }, user_id: USER_ID, list_id: "global" };
    _setTestClient(makeFakeClient([
      saved, { ...saved, user_id: OTHER_ID, place_data: {} }, { ...saved, place_id: "unrelated", place_data: {} },
      { ...saved, list_id: "__portava_collection_place_ref_v1__", place_data: {} },
    ]), true);
    const get = () => req(server, "GET", path, { token: "valid-token" });
    assert.deepEqual((await get()).body, { targetId: id, kind: "hidden_gem" });
    assert.equal((await req(server, "GET", path)).status, 401);
    _setTestClient(makeFakeClient([saved, { ...saved, list_id: "trip", place_data: {} }]), true);
    assert.deepEqual((await get()).body, { targetId: id, kind: "ambiguous" });
    _setTestClient(makeFakeClient(Array.from({ length: 33 }, (_, i) => ({ ...saved, list_id: String(i) }))), true);
    assert.deepEqual((await get()).body, { targetId: id, kind: "ambiguous" });
    _setTestClient(makeFakeClient([{ ...saved, user_id: OTHER_ID }]), true);
    assert.deepEqual((await get()).body, { targetId: id, kind: null });
    _setTestClient(makeFakeClient([{ ...saved, place_data: { type: "cafe" } }]), true);
    assert.deepEqual((await get()).body, { targetId: id, kind: "place" });
    assert.equal((await req(server, "GET", "/api/wishlist?reminderTarget=bad", { token: "valid-token" })).status, 400);
    _setTestClient(makeFakeClient([], { dbError: "failed" }), true);
    assert.equal((await get()).status, 503);
  });

  it("includes savedAt derived from saved_at column", async () => {
    const { body } = await req(server, "GET", "/api/wishlist", { token: "valid-token" });
    assert.ok(body.places.every((p: any) => typeof p.savedAt === "number"));
  });

  it("returns 401 without a token", async () => {
    const { status } = await req(server, "GET", "/api/wishlist");
    assert.equal(status, 401);
  });
});

describe("GET /api/wishlist?list=<id>", () => {
  let server: Server;
  beforeEach(async () => {
    _setTestClient(makeFakeClient([
      { id: "r1", user_id: USER_ID, place_id: "p1", place_data: { id: "p1" }, list_id: "global",   saved_at: "2026-06-01T00:00:00Z" },
      { id: "r2", user_id: USER_ID, place_id: "p2", place_data: { id: "p2" }, list_id: "trip-abc", saved_at: "2026-06-01T00:00:00Z" },
    ]), true);
    await new Promise<void>((r) => {
      server = createServer(app).listen(0, "127.0.0.1", r);
    });
  });
  afterEach(async () => {
    _clearTestClient();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("filters by list_id", async () => {
    const { status, body } = await req(server, "GET", "/api/wishlist?list=trip-abc", { token: "valid-token" });
    assert.equal(status, 200);
    assert.equal(body.places.length, 1);
    assert.equal(body.places[0].id, "p2");
  });
});

describe("POST /api/wishlist", () => {
  let server: Server;
  let fakeClient: ReturnType<typeof makeFakeClient>;

  beforeEach(async () => {
    fakeClient = makeFakeClient();
    _setTestClient(fakeClient, true);
    await new Promise<void>((r) => {
      server = createServer(app).listen(0, "127.0.0.1", r);
    });
  });
  afterEach(async () => {
    _clearTestClient();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("saves a new place and returns 201", async () => {
    const { status, body } = await req(server, "POST", "/api/wishlist", {
      token: "valid-token",
      body: { placeId: "p1", placeData: { id: "p1", name: "Cafe" }, listId: "global" },
    });
    assert.equal(status, 201);
    assert.equal(body.ok, true);
    assert.equal(fakeClient.getRows().length, 1);
  });

  it("defaults listId to 'global' when omitted", async () => {
    await req(server, "POST", "/api/wishlist", {
      token: "valid-token",
      body: { placeId: "p1", placeData: { id: "p1", name: "Cafe" } },
    });
    assert.equal(fakeClient.getRows()[0].list_id, "global");
  });

  it("is idempotent — upsert does not create a duplicate", async () => {
    const payload = { placeId: "p1", placeData: { id: "p1" }, listId: "global" };
    await req(server, "POST", "/api/wishlist", { token: "valid-token", body: payload });
    await req(server, "POST", "/api/wishlist", { token: "valid-token", body: payload });
    assert.equal(fakeClient.getRows().length, 1);
  });

  it("returns 400 when placeId is missing", async () => {
    const { status } = await req(server, "POST", "/api/wishlist", {
      token: "valid-token",
      body: { placeData: { id: "p1" } },
    });
    assert.equal(status, 400);
  });

  it("returns 400 when placeData is missing", async () => {
    const { status } = await req(server, "POST", "/api/wishlist", {
      token: "valid-token",
      body: { placeId: "p1" },
    });
    assert.equal(status, 400);
  });

  it("returns 401 without a token", async () => {
    const { status } = await req(server, "POST", "/api/wishlist", {
      body: { placeId: "p1", placeData: { id: "p1" } },
    });
    assert.equal(status, 401);
  });
});

describe("DELETE /api/wishlist/:placeId", () => {
  let server: Server;
  let fakeClient: ReturnType<typeof makeFakeClient>;

  beforeEach(async () => {
    fakeClient = makeFakeClient([
      { id: "r1", user_id: USER_ID, place_id: "p1", place_data: { id: "p1" }, list_id: "global",   saved_at: "2026-06-01T00:00:00Z" },
      { id: "r2", user_id: USER_ID, place_id: "p1", place_data: { id: "p1" }, list_id: "trip-abc", saved_at: "2026-06-01T00:00:00Z" },
    ]);
    _setTestClient(fakeClient, true);
    await new Promise<void>((r) => {
      server = createServer(app).listen(0, "127.0.0.1", r);
    });
  });
  afterEach(async () => {
    _clearTestClient();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("removes all list entries for the place when no ?list param", async () => {
    const { status, body } = await req(server, "DELETE", "/api/wishlist/p1", { token: "valid-token" });
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.equal(fakeClient.getRows().length, 0);
  });

  it("removes only the specified list entry when ?list is provided", async () => {
    const { status } = await req(server, "DELETE", "/api/wishlist/p1?list=global", { token: "valid-token" });
    assert.equal(status, 200);
    assert.equal(fakeClient.getRows().length, 1);
    assert.equal(fakeClient.getRows()[0].list_id, "trip-abc");
  });

  it("returns 401 without a token", async () => {
    const { status } = await req(server, "DELETE", "/api/wishlist/p1");
    assert.equal(status, 401);
  });
});

describe("DELETE /api/wishlist (clear all)", () => {
  let server: Server;
  let fakeClient: ReturnType<typeof makeFakeClient>;

  beforeEach(async () => {
    fakeClient = makeFakeClient([
      { id: "r1", user_id: USER_ID,  place_id: "p1", place_data: {}, list_id: "global", saved_at: "2026-06-01T00:00:00Z" },
      { id: "r2", user_id: USER_ID,  place_id: "p2", place_data: {}, list_id: "global", saved_at: "2026-06-02T00:00:00Z" },
      { id: "r3", user_id: OTHER_ID, place_id: "p3", place_data: {}, list_id: "global", saved_at: "2026-06-01T00:00:00Z" },
    ]);
    _setTestClient(fakeClient, true);
    await new Promise<void>((r) => {
      server = createServer(app).listen(0, "127.0.0.1", r);
    });
  });
  afterEach(async () => {
    _clearTestClient();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("clears all places for the authenticated user only", async () => {
    const { status, body } = await req(server, "DELETE", "/api/wishlist", { token: "valid-token" });
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.equal(fakeClient.getRows().length, 1);
    assert.equal(fakeClient.getRows()[0].user_id, OTHER_ID);
  });

  it("returns 401 without a token", async () => {
    const { status } = await req(server, "DELETE", "/api/wishlist");
    assert.equal(status, 401);
  });
});

describe("DB error propagation", () => {
  let server: Server;

  beforeEach(async () => {
    _setTestClient(makeFakeClient([], { dbError: "simulated DB failure" }), true);
    await new Promise<void>((r) => {
      server = createServer(app).listen(0, "127.0.0.1", r);
    });
  });
  afterEach(async () => {
    _clearTestClient();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("GET returns 500 on DB error", async () => {
    const { status } = await req(server, "GET", "/api/wishlist", { token: "valid-token" });
    assert.equal(status, 500);
  });

  it("POST returns 500 on DB error", async () => {
    const { status } = await req(server, "POST", "/api/wishlist", {
      token: "valid-token",
      body: { placeId: "p1", placeData: { id: "p1" } },
    });
    assert.equal(status, 500);
  });

  it("DELETE /:placeId returns 500 on DB error", async () => {
    const { status } = await req(server, "DELETE", "/api/wishlist/p1", { token: "valid-token" });
    assert.equal(status, 500);
  });
});

// ---------------------------------------------------------------------------
// OSM save-count deduplication
// ---------------------------------------------------------------------------
// These tests call trackOsmPlaceSave / trackOsmPlaceUnsave directly so they
// can inspect the discovery_places / discovery_place_saves state without
// needing to encode slashes in HTTP route params.
// ---------------------------------------------------------------------------

const OSM_ID   = "node/12345678";
const DP_UUID  = "dddddddd-dddd-dddd-dddd-dddddddddddd";
const PLACE_DATA: Record<string, unknown> = { name: "Test Café", category: "food", lat: 51.5, lng: -0.1 };

/**
 * Minimal fake Supabase client that tracks discovery_places (dp),
 * discovery_place_saves (dps), and wishlist_places (wl) in memory.
 *
 * Each table is a live JS array; mutations (upsert / update / delete) are
 * applied in-place so callers can inspect state after each operation.
 */
function makeOsmFakeClient(opts: {
  dpRows?:  Row[];
  dpsRows?: Row[];
  wlRows?:  Row[];
  supportOtherUser?: boolean;
  /** A database on which 4355 (discovery_save_community_place) is not installed. */
  without4355?: boolean;
} = {}) {
  const dp:  Row[] = opts.dpRows  ? [...opts.dpRows]  : [];
  const dps: Row[] = opts.dpsRows ? [...opts.dpsRows] : [];
  const wl:  Row[] = opts.wlRows  ? [...opts.wlRows]  : [];

  function tableChain(tableRows: Row[]) {
    const filters: Array<(r: Row) => boolean> = [];
    let _op: "select" | "upsert" | "update" | "delete" | null = null;
    let _data: Row | null = null;
    let _upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {};

    let _selectAfterWrite = false;
    const obj: any = {
      select()  {
        // When chained after upsert/update/delete, select() requests the
        // affected rows back rather than switching the operation to a plain
        // SELECT.
        if (_op === "upsert" || _op === "update" || _op === "delete") { _selectAfterWrite = true; }
        else { _op = "select"; }
        return obj;
      },
      upsert(d: Row, o?: any) { _op = "upsert"; _data = d; _upsertOpts = o ?? {}; return obj; },
      update(d: Row)          { _op = "update"; _data = d; return obj; },
      delete()                { _op = "delete"; return obj; },
      eq(col: string, val: any) { filters.push((r) => r[col] === val); return obj; },
      neq(col: string, val: unknown) { filters.push(r => r[col] !== val); return obj; },
      gt(col: string, val: any) { filters.push((r) => r[col] > val);   return obj; },
      order()  { return obj; },
      limit()  { return obj; },
      maybeSingle() {
        const matched = tableRows.filter((r) => filters.every((f) => f(r)));
        return Promise.resolve({ data: matched[0] ?? null, error: null });
      },
      then(resolve: any) {
        if (_op === "upsert" && _data) {
          const conflictCols = (_upsertOpts.onConflict ?? "id").split(",").map((s) => s.trim());
          const idx = tableRows.findIndex((r) =>
            conflictCols.every((col) => r[col] !== undefined && r[col] === _data![col]),
          );
          if (idx >= 0) {
            if (!_upsertOpts.ignoreDuplicates) {
              tableRows[idx] = { ...tableRows[idx], ..._data };
            }
            // Conflict was hit — return empty so caller knows no new row was inserted.
            return resolve({ data: _selectAfterWrite ? [] : null, error: null });
          } else {
            const newRow = { id: DP_UUID, ..._data };
            tableRows.push(newRow);
            // New row inserted — return it when .select() was chained.
            return resolve({ data: _selectAfterWrite ? [newRow] : null, error: null });
          }
        }
        if (_op === "update" && _data) {
          const matched = tableRows.filter((r) => filters.every((f) => f(r)));
          matched.forEach((r) => Object.assign(r, _data));
          return resolve({ data: _selectAfterWrite ? matched : null, error: null });
        }
        if (_op === "delete") {
          const toRemove = tableRows.filter((r) => filters.every((f) => f(r)));
          const toRemoveSet = new Set(toRemove);
          tableRows.splice(0, tableRows.length, ...tableRows.filter((r) => !toRemoveSet.has(r)));
          // Return deleted rows when .select() was chained (mirrors .delete().select() PostgREST behaviour)
          return resolve({ data: _selectAfterWrite ? toRemove : null, error: null });
        }
        const matched = tableRows.filter((r) => filters.every((f) => f(r)));
        return resolve({ data: matched, error: null });
      },
    };
    return obj;
  }

  return {
    getDp:  () => dp,
    getDps: () => dps,
    from(table: string) {
      if (table === "discovery_places")      return tableChain(dp);
      if (table === "discovery_place_saves") return tableChain(dps);
      if (table === "wishlist_places")       return tableChain(wl);
      return tableChain([]);
    },
    rpc(fn: string, args: Record<string, any>) {
      if (fn === "decrement_discovery_place_saved_count") {
        // Mirrors GREATEST(0, saved_count - 1) evaluated against the current
        // in-memory row — each call sees the state left by any prior call, so
        // Promise.all with two concurrent unsaves correctly lands at 0.
        const row = dp.find((r) => r.id === args.p_id);
        if (row) {
          row.saved_count = Math.max(0, (row.saved_count ?? 0) - 1);
        }
        return Promise.resolve({ data: row?.saved_count ?? 0, error: null });
      }
      // This fixture models the database before the bookmark migration.
      if (fn === "sync_discovery_osm_bookmark") return Promise.resolve({ data: null, error: { code: "SCHEMA_MISSING" } });
      if (fn === "discovery_save_community_place" && !opts.without4355) {
        // 4355: the row and the count in one transaction, nothing for a row that is already there.
        if (!dps.some((r) => r.user_id === args.actor && r.place_id === args.item)) {
          dps.push({ user_id: args.actor, place_id: args.item });
          const row = dp.find((r) => r.id === args.item);
          if (row) row.saved_count = (row.saved_count ?? 0) + 1;
        }
        return Promise.resolve({ data: true, error: null });
      }
      return Promise.resolve({ data: null, error: { code: "PGRST202", message: `unknown rpc: ${fn}` } });
    },
    auth: {
      getUser(token: string) {
        if (token === "valid-token") return Promise.resolve({ data: { user: { id: USER_ID } }, error: null });
        if (token === "other-token" && opts.supportOtherUser)
          return Promise.resolve({ data: { user: { id: OTHER_ID } }, error: null });
        return Promise.resolve({ data: { user: null }, error: { message: "invalid" } });
      },
    },
  };
}

describe("OSM save-count deduplication — trackOsmPlaceSave", () => {
  afterEach(() => { _clearTestClient(); });

  it("a delayed save cannot recreate a bookmark that the last list already removed", async () => {
    const fake = makeOsmFakeClient();
    const calls: string[] = [];
    const original = fake.rpc;
    _setTestClient({ ...fake, rpc(fn: string, args: Record<string, unknown>) {
      calls.push(fn);
      if (fn !== "sync_discovery_osm_bookmark") return original(fn, args);
      assert.equal(args.p_osm_id, OSM_ID);
      assert.equal(args.p_user_id, USER_ID);
      assert.equal((args.p_details as Row).name, PLACE_DATA.name);
      return Promise.resolve({ data: null, error: null });
    } }, true);
    await trackOsmPlaceSave(USER_ID, OSM_ID, PLACE_DATA);
    assert.deepEqual(fake.getDps(), []);
    assert.deepEqual(fake.getDp(), []);
    assert.deepEqual(calls, ["sync_discovery_osm_bookmark"]);
  });

  it("a failed reconciliation does not fall back to unverified writes", async () => {
    const fake = makeOsmFakeClient({dpRows: [{id: DP_UUID, osm_id: OSM_ID, saved_count: 1}],
      dpsRows: [{user_id: USER_ID, place_id: DP_UUID}]});
    const calls: string[] = [];
    _setTestClient({ ...fake, rpc(fn: string) {
      calls.push(fn);
      return Promise.resolve({ data: null, error: {code: "57014"} });
    } }, true);
    await trackOsmPlaceUnsave(USER_ID, OSM_ID);
    assert.deepEqual(fake.getDps(), [{user_id: USER_ID, place_id: DP_UUID}]);
    assert.deepEqual(calls, ["sync_discovery_osm_bookmark"]);
  });

  for (const code of ["SCHEMA_UNKNOWN", "PGRST202", "42883", "42501", "57014", "transport"]) {
    it(`never tries older writes after an uncertain bookmark result (${code})`, async () => {
      const fake = makeOsmFakeClient({ dpRows: [{ id: DP_UUID, osm_id: OSM_ID, saved_count: 1 }],
        dpsRows: [{ user_id: USER_ID, place_id: DP_UUID }] });
      const calls: string[] = [];
      _setTestClient({ ...fake, async rpc(fn: string) {
        calls.push(fn);
        if (code === "transport") throw Error("lost reply");
        return { data: null, error: { code } };
      } }, true);
      await trackOsmPlaceUnsave(USER_ID, OSM_ID);
      await trackOsmPlaceSave(OTHER_ID, OSM_ID, PLACE_DATA);
      assert.deepEqual(calls, ["sync_discovery_osm_bookmark", "sync_discovery_osm_bookmark"]);
      assert.deepEqual(fake.getDps(), [{ user_id: USER_ID, place_id: DP_UUID }]);
      assert.equal(fake.getDp()[0].saved_count, 1);
    });
  }

  it("uses the earlier save and removal on a confirmed pre-4086 database", async () => {
    const fake = makeOsmFakeClient();
    _setTestClient({ ...fake, rpc(fn: string, args: Record<string, unknown>) {
      if (fn === "sync_discovery_osm_bookmark") return Promise.resolve({ data: null, error: { code: "SCHEMA_MISSING" } });
      return fake.rpc(fn, args);
    } }, true);
    await trackOsmPlaceSave(USER_ID, OSM_ID, PLACE_DATA);
    assert.equal(fake.getDp()[0].saved_count, 1);
    assert.equal(fake.getDps().length, 1);
    await trackOsmPlaceUnsave(USER_ID, OSM_ID);
    assert.equal(fake.getDp()[0].saved_count, 0);
    assert.deepEqual(fake.getDps(), []);
  });

  it("first save: creates a discovery_places row with saved_count=1", async () => {
    const fake = makeOsmFakeClient();
    _setTestClient(fake, true);

    await trackOsmPlaceSave(USER_ID, OSM_ID, PLACE_DATA);

    const dpRows = fake.getDp();
    assert.equal(dpRows.length, 1, "discovery_places should have one row");
    assert.equal(dpRows[0].saved_count, 1, "saved_count should be 1 after first save");
    assert.equal(dpRows[0].osm_id, OSM_ID, "osm_id should match");

    const dpsRows = fake.getDps();
    assert.equal(dpsRows.length, 1, "discovery_place_saves should record the user");
    assert.equal(dpsRows[0].user_id, USER_ID);
  });

  it("same user saves same OSM place to a second trip: saved_count stays at 1", async () => {
    const fake = makeOsmFakeClient({
      dpRows:  [{ id: DP_UUID, osm_id: OSM_ID, saved_count: 1, name: "Test Café", city: "", place_type: "place", category: "food", source: "osm", status: "active" }],
      dpsRows: [{ user_id: USER_ID, place_id: DP_UUID }],
    });
    _setTestClient(fake, true);

    await trackOsmPlaceSave(USER_ID, OSM_ID, PLACE_DATA);

    const dpRows = fake.getDp();
    assert.equal(dpRows.length, 1, "no duplicate discovery_places row should be created");
    assert.equal(dpRows[0].saved_count, 1, "saved_count must not increase for the same user");

    const dpsRows = fake.getDps();
    assert.equal(dpsRows.length, 1, "no duplicate discovery_place_saves row should be created");
  });

  it("different user saves same OSM place: saved_count becomes 2", async () => {
    const fake = makeOsmFakeClient({
      dpRows:  [{ id: DP_UUID, osm_id: OSM_ID, saved_count: 1, name: "Test Café", city: "", place_type: "place", category: "food", source: "osm", status: "active" }],
      dpsRows: [{ user_id: USER_ID, place_id: DP_UUID }],
    });
    _setTestClient(fake, true);

    await trackOsmPlaceSave(OTHER_ID, OSM_ID, PLACE_DATA);

    const dpRows = fake.getDp();
    assert.equal(dpRows[0].saved_count, 2, "saved_count should increment for a new unique user");

    const dpsRows = fake.getDps();
    assert.equal(dpsRows.length, 2, "both users should have discovery_place_saves records");
    const userIds = dpsRows.map((r) => r.user_id);
    assert.ok(userIds.includes(USER_ID));
    assert.ok(userIds.includes(OTHER_ID));
  });
});

// D30-1. Both requests read the place before either of them counts: the first lookup waits for the second.
describe("OSM save-count deduplication — two people at once, and a request cut short", () => {
  afterEach(() => { _clearTestClient(); });
  const place = (saved_count: number) => ({ id: DP_UUID, osm_id: OSM_ID, saved_count, name: "Test Café", city: "", place_type: "place", category: "food", source: "osm", status: "active" });

  function bothReadFirst(fake: ReturnType<typeof makeOsmFakeClient>, people: number) {
    let waiting = people, open!: () => void;
    const all = new Promise<void>((resolve) => { open = resolve; });
    const from = fake.from.bind(fake);
    return { ...fake, from(table: string) {
      const chain = from(table);
      if (table !== "discovery_places" || waiting === 0) return chain;
      const read = chain.maybeSingle.bind(chain);
      chain.maybeSingle = async () => {
        const answer = await read();
        const copy = { ...answer, data: answer.data && { ...answer.data } };
        if (waiting > 0 && --waiting === 0) open();
        await all;
        return copy;
      };
      return chain;
    } };
  }

  for (const without4355 of [false, true]) {
    const where = without4355 ? "without 4355" : "with 4355";
    it(`two different people save at the same moment: both are counted (${where})`, async () => {
      const fake = makeOsmFakeClient({ dpRows: [place(5)], without4355 });
      _setTestClient(bothReadFirst(fake, 2), true);
      await Promise.all([trackOsmPlaceSave(USER_ID, OSM_ID, PLACE_DATA), trackOsmPlaceSave(OTHER_ID, OSM_ID, PLACE_DATA)]);
      assert.deepEqual(fake.getDps().map((r) => r.user_id).sort(), [USER_ID, OTHER_ID].sort());
      assert.equal(fake.getDp()[0]!.saved_count, 7);
    });

    it(`one person who saves twice at the same moment is counted once (${where})`, async () => {
      const fake = makeOsmFakeClient({ dpRows: [place(5)], without4355 });
      _setTestClient(bothReadFirst(fake, 2), true);
      await Promise.all([trackOsmPlaceSave(USER_ID, OSM_ID, PLACE_DATA), trackOsmPlaceSave(USER_ID, OSM_ID, PLACE_DATA)]);
      assert.equal(fake.getDps().length, 1);
      assert.equal(fake.getDp()[0]!.saved_count, 6);
    });
  }

  it("never writes the row in one statement and the count in another when 4355 is there, so a stop cannot lose the count", async () => {
    const fake = makeOsmFakeClient({ dpRows: [place(5)] });
    const writes: string[] = [];
    const from = fake.from.bind(fake);
    _setTestClient({ ...fake, from(table: string) {
      const chain = from(table);
      for (const op of ["upsert", "update"]) {
        const write = chain[op].bind(chain);
        chain[op] = (...args: any[]) => { writes.push(`${op} ${table}`); return write(...args); };
      }
      return chain;
    } }, true);
    await trackOsmPlaceSave(USER_ID, OSM_ID, PLACE_DATA);
    assert.deepEqual(writes, ["upsert discovery_places"], "only the place row itself; the save and its count are one call");
    assert.equal(fake.getDp()[0]!.saved_count, 6);
  });

  it("a refused save counts nothing and does not fall back to separate statements", async () => {
    const fake = makeOsmFakeClient({ dpRows: [place(5)] });
    _setTestClient({ ...fake, rpc: async () => ({ data: null, error: { code: "PT409", message: "Community place unavailable" } }) }, true);
    await trackOsmPlaceSave(USER_ID, OSM_ID, PLACE_DATA);
    assert.deepEqual([fake.getDps().length, fake.getDp()[0]!.saved_count], [0, 5]);
  });
});

describe("OSM save-count deduplication — trackOsmPlaceUnsave", () => {
  afterEach(() => { _clearTestClient(); });

  it("unsave when no other lists remain: saved_count decrements to previous value", async () => {
    const fake = makeOsmFakeClient({
      dpRows:  [{ id: DP_UUID, osm_id: OSM_ID, saved_count: 1, name: "Test Café", city: "", place_type: "place", category: "food", source: "osm", status: "active" }],
      dpsRows: [{ user_id: USER_ID, place_id: DP_UUID }],
      wlRows:  [],
    });
    _setTestClient(fake, true);

    await trackOsmPlaceUnsave(USER_ID, OSM_ID);

    const dpRows = fake.getDp();
    assert.equal(dpRows[0].saved_count, 0, "saved_count should decrement to 0");

    const dpsRows = fake.getDps();
    assert.equal(dpsRows.length, 0, "discovery_place_saves record should be removed");
  });

  it("unsave when other lists still hold the place: saved_count unchanged", async () => {
    const fake = makeOsmFakeClient({
      dpRows:  [{ id: DP_UUID, osm_id: OSM_ID, saved_count: 1, name: "Test Café", city: "", place_type: "place", category: "food", source: "osm", status: "active" }],
      dpsRows: [{ user_id: USER_ID, place_id: DP_UUID }],
      wlRows:  [{ user_id: USER_ID, place_id: OSM_ID, list_id: "trip-abc", place_data: {} }],
    });
    _setTestClient(fake, true);

    await trackOsmPlaceUnsave(USER_ID, OSM_ID);

    const dpRows = fake.getDp();
    assert.equal(dpRows[0].saved_count, 1, "saved_count must not change while another list still holds the place");

    const dpsRows = fake.getDps();
    assert.equal(dpsRows.length, 1, "discovery_place_saves record should remain");
  });

  it("unsave by a user who never saved the place: saved_count unchanged", async () => {
    const fake = makeOsmFakeClient({
      dpRows:  [{ id: DP_UUID, osm_id: OSM_ID, saved_count: 2, name: "Test Café", city: "", place_type: "place", category: "food", source: "osm", status: "active" }],
      dpsRows: [{ user_id: OTHER_ID, place_id: DP_UUID }],
      wlRows:  [],
    });
    _setTestClient(fake, true);

    await trackOsmPlaceUnsave(USER_ID, OSM_ID);

    const dpRows = fake.getDp();
    assert.equal(dpRows[0].saved_count, 2, "saved_count must not change when user has no save record");

    const dpsRows = fake.getDps();
    assert.equal(dpsRows.length, 1, "other user's discovery_place_saves record should be untouched");
  });

  it("same user sends two concurrent unsave calls: saved_count decrements exactly once (no double-decrement, no negative)", async () => {
    // This test simulates the race where two concurrent requests from the
    // same user both reach Step 3 before either DELETE commits.  With the
    // atomic .delete().select() pattern, exactly one call sees a non-empty
    // deleted-rows array and decrements; the other sees [] and skips.
    //
    // We run both calls via Promise.all so their awaits interleave on the
    // shared fake client — the in-memory DELETE is non-reentrant: the first
    // call to resolve removes the row; the second call finds no matching row
    // and returns an empty array, skipping the UPDATE.
    const fake = makeOsmFakeClient({
      dpRows:  [{ id: DP_UUID, osm_id: OSM_ID, saved_count: 1, name: "Test Café", city: "", place_type: "place", category: "food", source: "osm", status: "active" }],
      dpsRows: [{ user_id: USER_ID, place_id: DP_UUID }],
      wlRows:  [],
    });
    _setTestClient(fake, true);

    await Promise.all([
      trackOsmPlaceUnsave(USER_ID, OSM_ID),
      trackOsmPlaceUnsave(USER_ID, OSM_ID),
    ]);

    const dpRows = fake.getDp();
    assert.equal(dpRows[0].saved_count, 0, "saved_count must decrement exactly once — not double-decrement");
    assert.ok(dpRows[0].saved_count >= 0, "saved_count must never go negative");

    const dpsRows = fake.getDps();
    assert.equal(dpsRows.length, 0, "discovery_place_saves record should be removed exactly once");
  });

  it("two different users unsave the same place concurrently: saved_count decrements to exactly 0", async () => {
    // Both users have a save record; saved_count=2.  Two concurrent unsaves
    // should each decrement by exactly 1 so the count lands at 0.
    //
    // Each DELETE targets a different (user_id, place_id) row so both succeed
    // and both enter the RPC branch.  The fake rpc() shim evaluates
    // GREATEST(0, saved_count - 1) against the current in-memory state — just
    // as the real Postgres function would evaluate it against the committed row
    // — so the two micro-task-interleaved calls each see the state left by the
    // previous call: 2→1→0.  This test verifies the atomic-decrement RPC
    // approach fixes the stale-snapshot race that previously landed at 1.
    const fake = makeOsmFakeClient({
      dpRows:  [{ id: DP_UUID, osm_id: OSM_ID, saved_count: 2, name: "Test Café", city: "", place_type: "place", category: "food", source: "osm", status: "active" }],
      dpsRows: [
        { user_id: USER_ID,  place_id: DP_UUID },
        { user_id: OTHER_ID, place_id: DP_UUID },
      ],
      wlRows: [],
    });
    _setTestClient(fake, true);

    await Promise.all([
      trackOsmPlaceUnsave(USER_ID,  OSM_ID),
      trackOsmPlaceUnsave(OTHER_ID, OSM_ID),
    ]);

    const dpRows = fake.getDp();
    assert.equal(dpRows[0].saved_count, 0, "saved_count must decrement to 0 after both users unsave");

    const dpsRows = fake.getDps();
    assert.equal(dpsRows.length, 0, "both users' discovery_place_saves records should be removed");
  });
});

describe('personal Saved Places across sources', () => {
  const owner='11111111-1111-4111-8111-111111111111', stranger='22222222-2222-4222-8222-222222222222';
  const canonical='33333333-3333-4333-8333-333333333333', collection='44444444-4444-4444-8444-444444444444';
  const community='55555555-5555-4555-8555-555555555555', reference='66666666-6666-4666-8666-666666666666';
  const date='2026-11-08T12:00:00Z';
  function world(held=false) {
    return {
      wishlist_places:[
        {id:'w1',user_id:owner,place_id:'node/13',list_id:'trip-A',place_data:{name:'stale label'},saved_at:date},
        {id:'w2',user_id:stranger,place_id:'foreign',list_id:'global',place_data:{name:'private'},saved_at:date},
        {id:reference,user_id:owner,place_id:'legacy-favourite',list_id:'__portava_collection_place_ref_v1__',place_data:{name:'My viewpoint'},saved_at:date},
      ],
      discovery_place_saves:[{user_id:owner,place_id:community,saved_at:date}],
      collections:[{id:collection,owner_id:owner}],
      collection_items:[{id:'c1',collection_id:collection,entity_type:'place',entity_id:canonical,saved_at:date},{id:'c2',collection_id:collection,entity_type:'place',entity_id:reference,saved_at:date}],
      discovery_places:[{id:community,name:'old community label',status:'active',osm_id:'node/13',canonical_location_id:canonical}],
      places:[{id:canonical,name:'Current place',status:'active',moderation_status:held?'withheld':'visible',merged_into_place_id:null,latitude:16,longitude:108,city:'Da Nang'}],
      external_place_references:[{id:'r1',provider:'osm',provider_place_id:'node/13',place_id:canonical}],
    };
  }
  it('deduplicates governed aliases, preserves trip and provider IDs, and opens a private external collection reference',async()=>{
    const {makeOracle}=await import('./helpers/postgrestOracle.js');
    const {savedPlaceLibrary,collectionPlacePreviews}=await import('../lib/savedPlaceLibrary.js');
    const sc=makeOracle({tables:world()}).client;
    const read=await savedPlaceLibrary(sc,owner);
    assert.equal(read.state,'ready',JSON.stringify(read));
    assert.equal(read.places.length,2);
    const place=read.places.find(p=>p.key===canonical)!;
    assert.equal(place.title,'Current place');assert.equal(place.placeId,'node/13');assert.equal(place.collectionEntityId,canonical);
    assert.deepEqual(place.sources,['wishlist','community','collections']);
    assert.deepEqual(place.listIds,['trip-A']);assert.deepEqual(place.collectionIds,[collection]);
    assert.equal((await collectionPlacePreviews(sc,owner,[reference])).get(reference)?.placeId,'legacy-favourite');
    assert.equal((await collectionPlacePreviews(sc,stranger,[reference])).size,0);
  });
  it('files an external bookmark into a normal collection and preserves it after the source list is removed',async()=>{
    const {makeOracle}=await import('./helpers/postgrestOracle.js');
    const {savedPlaceLibrary,fileSavedPlaceForOwner,collectionPlacePreviews,PROVIDER_REF_LIST}=await import('../lib/savedPlaceLibrary.js');
    const tables=world();
    tables.collection_items=tables.collection_items.filter(item=>item.entity_id!==reference);
    tables.wishlist_places.push({id:'w4',user_id:owner,place_id:'legacy-favourite',list_id:'trip-A',place_data:{name:'My viewpoint'},saved_at:date});
    const sc=makeOracle({tables,unique:{wishlist_places:['user_id','place_id','list_id'],collection_items:['collection_id','entity_type','entity_id']}}).client;
    assert.equal((await fileSavedPlaceForOwner(sc,owner,'legacy-favourite',collection))?.entityId,reference);
    assert.equal((await fileSavedPlaceForOwner(sc,owner,'legacy-favourite',collection))?.entityId,reference);
    assert.equal(tables.collection_items.filter(item=>item.entity_id===reference).length,1);
    const removed=await sc.from('wishlist_places').delete().eq('user_id',owner).eq('place_id','legacy-favourite').neq('list_id',PROVIDER_REF_LIST);
    assert.equal(removed.error,null);
    assert.equal((await collectionPlacePreviews(sc,owner,[reference])).get(reference)?.title,'My viewpoint');
    assert.deepEqual((await savedPlaceLibrary(sc,owner)).places.find(p=>p.placeId==='legacy-favourite')?.sources,['collections']);
  });
  it('does not revive withheld aliases or misrepresent an unreadable source as empty',async()=>{
    const {makeOracle}=await import('./helpers/postgrestOracle.js');
    const {savedPlaceLibrary,fileSavedPlaceForOwner}=await import('../lib/savedPlaceLibrary.js');
    const sc=makeOracle({tables:world(true),failReads:{discovery_place_saves:{code:'offline',message:'offline'}}}).client;
    const read=await savedPlaceLibrary(sc,owner);
    assert.equal(read.state,'partial');assert.deepEqual(read.unavailableSources,['community']);assert.deepEqual(read.places.map(p=>p.placeId),['legacy-favourite']);
    assert.equal(await fileSavedPlaceForOwner(sc,stranger,'legacy-favourite',collection),null);
  });
});
