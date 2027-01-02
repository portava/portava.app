import { memoryEditFixture } from './helpers/memoryEditFixture.js';
import { makeKernelRpc } from './memoryCommandKernelFake.js';
/**
 * The public Memory surface: what may appear on it, and what a page of it means.
 *
 * Highlights/Memories Development Architecture Spec v1
 *   §10  "Public search only queries public derivatives, never private
 *         canonical storage followed by post-query filtering."
 *   §23  canReadMemory(userId, memoryId, SURFACE) — the surface is part of the
 *         signature; one verdict must not serve every surface.
 *   §25  hard invariant: "PRIVATE memory cannot appear in public search."
 *   §25  certification fixture: "Public-to-private revocation."
 *   §28.6 "Never expose private canonical Memory records to public search and
 *         rely on post-filtering."
 *
 * WHAT WAS ACTUALLY WRONG (both defects are live, not hypothetical)
 * ----------------------------------------------------------------
 * 1. GET /memories never consulted `hidden_user_ids`. The MEM·M1 fix — "a
 *    hidden viewer is denied for EVERY visibility mode" — was made inside the
 *    read helper, and the discovery feed is the one read path that did not call
 *    the helper. A user the owner had explicitly hidden read that owner's
 *    public Memories in the global feed.
 *
 * 2. `.limit(n)` ran in the database and the block filter ran afterwards in
 *    TypeScript, so a page shrank by however many blocked owners it contained.
 *    Ask for 2, get 1 — and since nextCursor is emitted only on a FULL page,
 *    that short page also ended the feed while rows were still behind it.
 *
 * Both are the same mistake — filtering after the page is cut — which is why
 * §10 and §28.6 forbid the shape rather than any particular missing predicate.
 *
 * Run: node --import tsx/esm --test src/test/memoriesPublicFeedPrivacy.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js"; import { orPredicate } from "./helpers/postgrestOrFilter.js"; // census-telegraph T220: a real `.or()` (the shared block readers narrow inside one)
import memoriesRouter from "../routes/memories.js"; import { scopedFeedPort } from "./helpers/memoryScopedFeedPort.js";

const OWNER    = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const VIEWER   = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const OTHER    = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const BLOCKER  = "dddddddd-dddd-dddd-dddd-dddddddddddd";

const M_PUBLIC  = "11111111-1111-1111-1111-111111111111";
const M_PRIVATE = "22222222-2222-2222-2222-222222222222";
const M_CUSTOM  = "33333333-3333-3333-3333-333333333333";
const M_BLOCKED = "44444444-4444-4444-4444-444444444444";
const M_SECOND  = "55555555-5555-5555-5555-555555555555";

interface Row { [k: string]: any }

function memory(over: Row): Row {
  return {
    id: M_PUBLIC, owner_id: OWNER, title: "t", caption: null,
    visibility: "public", allowed_user_ids: [], hidden_user_ids: [],
    trip_id: null, event_id: null, place_id: null,
    location_city: null, location_country: null,
    location_lat: null, location_lng: null, canonical_location_id: null,
    starts_at: null, ends_at: null, state: "published",
    created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

interface State {
  memories: Row[];
  blocks: Row[];
  feature_flags: Row[];
  profiles: Row[];
  /** Rows the fake `rpc("memory_public_feed")` hands back, when used. */
  rpcRows?: Row[];
  /** Every table name whose query errored, for the fail-closed assertions. */
  errorTables: Set<string>;
  /** Arguments of every scoped-feed RPC, and every filter applied to `memories`, in call order. */
  rpcCalls?: Array<{ fn: string; args: any }>;
  memoryFilters?: string[];
  /** When set, the scoped RPC is answered by this function instead of the in-process port (the real-database test). */
  scopedRpc?: (args: any) => Promise<Row[]>;
}

function baseState(over: Partial<State> = {}): State {
  return {
    memories: [memory({})],
    blocks: [],
    feature_flags: [],
    profiles: [
      { id: OWNER,   account_status: "active", name: "Owner",   handle: "owner",   avatar_url: null },
      { id: VIEWER,  account_status: "active", name: "Viewer",  handle: "viewer",  avatar_url: null },
      { id: OTHER,   account_status: "active", name: "Other",   handle: "other",   avatar_url: null },
      { id: BLOCKER, account_status: "active", name: "Blocker", handle: "blocker", avatar_url: null },
    ],
    errorTables: new Set<string>(),
    ...over,
  };
}

/**
 * A fake with a WORKING `.limit()` and `.order()`.
 *
 * That matters: the fake used by memories.test.ts treats limit() as a no-op,
 * which is precisely why the limit-before-filter defect could not be seen from
 * the existing suite. A fake that ignores the operation under test cannot fail
 * on it.
 */
function makeClient(state: State) {
  const editRpc = makeKernelRpc({ tables: Object.fromEntries(Object.entries(state).filter(([, value]) => Array.isArray(value))), rpcCalls: [], failOn: new Set(), absent: false });
  function from(table: string) {
    const filters: Array<(r: Row) => boolean> = [];
    let pendingUpdate: any = null;
    const orderKeys: Array<{ col: string; asc: boolean }> = [];
    let limitN: number | null = null;
    let countMode = false;

    const builder: any = {
      select(_c?: string, opts?: any) { if (opts?.count === "exact" && opts?.head) countMode = true; return builder; },
      update(p: any) { pendingUpdate = p; return builder; },
      insert() { return builder; },
      upsert() { return builder; },
      delete() { return builder; },
      eq(c: string, v: any)  { if (table === "memories") state.memoryFilters?.push(`eq(${c},${v})`); filters.push((r) => r[c] === v); return builder; },
      neq(c: string, v: any) { filters.push((r) => r[c] !== v); return builder; },
      in(c: string, v: any[]) { filters.push((r) => v.includes(r[c])); return builder; }, or(expr: string) { if (table === "memories") state.memoryFilters?.push(`or(${expr})`); filters.push(orPredicate(expr)); return builder; },
      lt(c: string, v: any)  { filters.push((r) => r[c] < v); return builder; },
      gt(c: string, v: any)  { filters.push((r) => r[c] > v); return builder; },
      is(c: string, v: any)  { filters.push((r) => r[c] === v); return builder; },
      not(c: string, op: string, v: any) {
        if (op === "cs") {
          const wanted = String(v).replace(/^\{|\}$/g, "").split(",").filter(Boolean);
          filters.push((r) => !wanted.some((w) => (r[c] ?? []).includes(w)));
        } else if (op === "in") {
          // PostgREST accepts quoted and bare list members; strip either.
          const list = String(v).replace(/^\(|\)$/g, "").split(",")
            .map((x) => x.trim().replace(/^"|"$/g, "")).filter(Boolean);
          filters.push((r) => !list.includes(r[c]));
        } else {
          filters.push((r) => r[c] !== v);
        }
        return builder;
      },
      order(c: string, o?: any) { orderKeys.push({ col: c, asc: o?.ascending !== false }); return builder; },
      limit(n: number) { limitN = n; return builder; },
      maybeSingle() { return resolve(true); },
      single() { return resolve(true); },
      then(onF: any, onR: any) { return resolve(false).then(onF, onR); },
    };

    function matched(): Row[] {
      let out = ((state as any)[table] ?? []).filter((r: Row) => filters.every((f) => f(r)));
      if (orderKeys.length) {
        out = [...out].sort((a, b) => {
          for (const { col, asc } of orderKeys) {
            if (a[col] === b[col]) continue;
            return (a[col] < b[col] ? -1 : 1) * (asc ? 1 : -1);
          }
          return 0;
        });
      }
      // The point of this fake: LIMIT is applied by the "database", exactly as
      // PostgREST would, so anything the route filters afterwards shrinks the page.
      if (limitN != null) out = out.slice(0, limitN);
      return out;
    }

    async function resolve(single: boolean) {
      if (state.errorTables.has(table)) {
        return { data: null, error: { message: `${table} lookup failed` }, count: null };
      }
      if (pendingUpdate) {
        const rows = ((state as any)[table] ?? []).filter((r: Row) => filters.every((f) => f(r)));
        rows.forEach((r: Row) => Object.assign(r, pendingUpdate));
        return { data: single ? (rows[0] ?? null) : rows, error: null, count: rows.length };
      }
      const rows = matched();
      if (countMode) return { data: null, error: null, count: rows.length };
      return { data: single ? (rows[0] ?? null) : rows, error: null, count: rows.length };
    }

    return builder;
  }

  return {
    from,
    async rpc(fn: string, _args: any) {
      state.rpcCalls?.push({ fn, args: _args });
      if (fn === "memory_public_feed") return { data: state.rpcRows ?? [], error: null };
      if (fn === "memory_public_feed_scoped") {
        if (state.errorTables.has("rpc:memory_public_feed_scoped")) return { data: null, error: { message: "function missing" } };
        if (state.scopedRpc) return { data: await state.scopedRpc(_args), error: null };
        return { data: scopedFeedPort(state.rpcRows ?? [], _args, state.blocks), error: null };
      }
      return editRpc(fn, _args);
    },
    auth: {
      getUser: async (tok: string) => {
        const map: Record<string, string> = {
          "owner-tok": OWNER, "viewer-tok": VIEWER, "other-tok": OTHER, "blocker-tok": BLOCKER,
        };
        const id = map[tok];
        if (!id) return { data: { user: null }, error: { message: "invalid" } };
        return { data: { user: { id } }, error: null };
      },
    },
  };
}

async function startApp(state: State) {
  _setTestClient(makeClient(state) as any, true);
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use("/api", memoriesRouter);
  return new Promise<{ baseUrl: string; state: State; close: () => Promise<void> }>((resolve, reject) => {
    const srv = http.createServer(app);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      srv.unref();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        state,
        close: () => new Promise<void>((res, rej) => { srv.closeAllConnections(); srv.close((e) => (e ? rej(e) : res())); }),
      });
    });
    srv.on("error", reject);
  });
}

async function get(base: string, path: string, tok?: string) {
  const hdrs: Record<string, string> = { connection: "close" };
  if (tok) hdrs["Authorization"] = `Bearer ${tok}`;
  const res = await fetch(`${base}${path}`, { headers: hdrs });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}
async function patchReq(app: Awaited<ReturnType<typeof startApp>>, path: string, tok: string, body: unknown) {
  const res = await fetch(`${app.baseUrl}${path}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", connection: "close", Authorization: `Bearer ${tok}` },
    body: JSON.stringify(memoryEditFixture(app.state.memories.find(row => row.id === path.split("/").at(-1)) ?? {}, body as Record<string, unknown>)),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const idsOf = (b: any): string[] => (b?.memories ?? []).map((m: any) => m.id);

// ── §25 hard invariant: PRIVATE cannot appear in public search ────────────────

describe("GET /memories — §25 'PRIVATE memory cannot appear in public search'", () => {
  it("omits only_me memories", async () => {
    const state = baseState();
    state.memories.push(memory({ id: M_PRIVATE, visibility: "only_me" }));
    const app = await startApp(state);
    try {
      const { status, body } = await get(app.baseUrl, "/api/memories", "viewer-tok");
      assert.equal(status, 200);
      assert.ok(idsOf(body).includes(M_PUBLIC), "the public memory should be served");
      assert.ok(!idsOf(body).includes(M_PRIVATE), "an only_me memory must never reach the public feed");
    } finally { await app.close(); }
  });

  it("omits a `custom` memory even when the viewer is on its allow-list", async () => {
    // §23: the surface is part of the predicate. Being permitted to open
    // something you asked for is not permission to have it pushed at you in a
    // global feed of strangers' content.
    const state = baseState();
    state.memories.push(memory({ id: M_CUSTOM, visibility: "custom", allowed_user_ids: [VIEWER] }));
    const app = await startApp(state);
    try {
      const { body } = await get(app.baseUrl, "/api/memories", "viewer-tok");
      assert.ok(!idsOf(body).includes(M_CUSTOM), "a custom-audience memory is not public-feed content");
    } finally { await app.close(); }
  });
});

// ── The hidden-viewer leak (audit MEM·M1, on the surface that missed it) ─────

describe("GET /memories — a hidden viewer is denied on the discovery feed too", () => {
  it("does not serve the owner's public memory to a viewer the owner hid", async () => {
    const state = baseState();
    state.memories = [memory({ hidden_user_ids: [VIEWER] })];
    const app = await startApp(state);
    try {
      const { status, body } = await get(app.baseUrl, "/api/memories", "viewer-tok");
      assert.equal(status, 200);
      assert.deepEqual(idsOf(body), [], "a hidden viewer must not read the memory from the feed");
    } finally { await app.close(); }
  });

  it("still serves the same memory to a viewer who is not hidden (positive control)", async () => {
    const state = baseState();
    state.memories = [memory({ hidden_user_ids: [OTHER] })];
    const app = await startApp(state);
    try {
      const { body } = await get(app.baseUrl, "/api/memories", "viewer-tok");
      assert.deepEqual(idsOf(body), [M_PUBLIC], "hiding one viewer must not hide the memory from everyone");
    } finally { await app.close(); }
  });
});

// ── The page-shrinking defect ────────────────────────────────────────────────

describe("GET /memories — the page is cut AFTER the privacy filters, not before", () => {
  it("returns a full page of visible memories when a blocked owner's memory would have taken a slot", async () => {
    const state = baseState();
    // Newest first: the blocked owner's memory sorts ahead of both visible ones,
    // so a limit applied before filtering eats one of the two requested slots.
    state.memories = [
      memory({ id: M_PUBLIC, created_at: "2026-01-01T00:00:00.000Z" }),
      memory({ id: M_SECOND, created_at: "2026-01-02T00:00:00.000Z" }),
      memory({ id: M_BLOCKED, owner_id: BLOCKER, created_at: "2026-01-03T00:00:00.000Z" }),
    ];
    state.blocks = [{ blocker_id: BLOCKER, blocked_id: VIEWER }];
    const app = await startApp(state);
    try {
      const { status, body } = await get(app.baseUrl, "/api/memories?limit=2", "viewer-tok");
      assert.equal(status, 200);
      const ids = idsOf(body);
      assert.ok(!ids.includes(M_BLOCKED), "a blocking owner's memory must not be served");
      assert.equal(ids.length, 2, "asking for 2 visible memories must yield 2, not 1 — the block must not consume a slot");
    } finally { await app.close(); }
  });

  it("does not let a hidden-from viewer's memory consume a slot either", async () => {
    const state = baseState();
    state.memories = [
      memory({ id: M_PUBLIC, created_at: "2026-01-01T00:00:00.000Z" }),
      memory({ id: M_SECOND, created_at: "2026-01-02T00:00:00.000Z" }),
      memory({ id: M_CUSTOM, created_at: "2026-01-03T00:00:00.000Z", hidden_user_ids: [VIEWER] }),
    ];
    const app = await startApp(state);
    try {
      const { body } = await get(app.baseUrl, "/api/memories?limit=2", "viewer-tok");
      const ids = idsOf(body);
      assert.ok(!ids.includes(M_CUSTOM));
      assert.equal(ids.length, 2, "the hidden row must be excluded by the query, not after the page was cut");
    } finally { await app.close(); }
  });
});

// ── §25 certification fixture: public-to-private revocation ──────────────────

describe("§25 fixture — public-to-private revocation", () => {
  it("removes the memory from the public feed and from a stranger's read as soon as the owner makes it private", async () => {
    const state = baseState();
    const app = await startApp(state);
    try {
      const before = await get(app.baseUrl, "/api/memories", "viewer-tok");
      assert.deepEqual(idsOf(before.body), [M_PUBLIC], "precondition: the memory is public and on the feed");

      const single = await get(app.baseUrl, `/api/memories/${M_PUBLIC}`, "viewer-tok");
      assert.equal(single.status, 200, "precondition: a stranger can read it directly");

      const revoked = await patchReq(app, `/api/memories/${M_PUBLIC}`, "owner-tok", { visibility: "only_me" });
      assert.equal(revoked.status, 200, JSON.stringify(revoked.body));

      const after = await get(app.baseUrl, "/api/memories", "viewer-tok");
      assert.deepEqual(idsOf(after.body), [], "revocation must clear the public feed");

      const afterSingle = await get(app.baseUrl, `/api/memories/${M_PUBLIC}`, "viewer-tok");
      assert.equal(afterSingle.status, 404, "revocation must close the addressed read too");

      const owner = await get(app.baseUrl, `/api/memories/${M_PUBLIC}`, "owner-tok");
      assert.equal(owner.status, 200, "revocation retains the Memory for its owner — §21 'make private', not 'delete'");
    } finally { await app.close(); }
  });
});

// ── The §18 derivative path serves the same verdicts ─────────────────────────

describe("GET /memories — the PublicMemoryProjection path", () => {
  it("serves rows from memory_public_feed when memory_public_feed_projection_enabled is on", async () => {
    const state = baseState({ rpcRows: [memory({ id: M_SECOND })] });
    state.feature_flags = [{ flag: "memory_public_feed_projection_enabled", enabled: true }];
    // The canonical table holds a DIFFERENT row, so a result matching rpcRows
    // proves the route really went through the derivative.
    const app = await startApp(state);
    try {
      const { status, body } = await get(app.baseUrl, "/api/memories", "viewer-tok");
      assert.equal(status, 200);
      assert.deepEqual(idsOf(body), [M_SECOND]);
    } finally { await app.close(); }
  });

  it("re-asserts the public-surface verdict on rows the derivative returned", async () => {
    // Defence in depth: if the SQL ever regressed and handed back a non-public
    // or hidden-from row, the route must still not serve it.
    const state = baseState({
      rpcRows: [
        memory({ id: M_PRIVATE, visibility: "only_me" }),
        memory({ id: M_CUSTOM, hidden_user_ids: [VIEWER] }),
        memory({ id: M_SECOND }),
      ],
    });
    state.feature_flags = [{ flag: "memory_public_feed_projection_enabled", enabled: true }];
    const app = await startApp(state);
    try {
      const { body } = await get(app.baseUrl, "/api/memories", "viewer-tok");
      assert.deepEqual(idsOf(body), [M_SECOND]);
    } finally { await app.close(); }
  });
});

// ── Block state must remain fail-closed on both paths ────────────────────────

describe("GET /memories — block state stays fail-closed", () => {
  it("returns db_error rather than an unfiltered feed when the blocks lookup fails", async () => {
    const state = baseState();
    state.errorTables.add("blocks");
    const app = await startApp(state);
    try {
      const { status } = await get(app.baseUrl, "/api/memories", "viewer-tok");
      assert.equal(status, 500);
    } finally { await app.close(); }
  });
});

// ── One selected place ────────────────────────────────────────────────────────
//
// GET /memories?canonicalLocationId= | ?city=&country= | ?country=
//
// The route answers for the place that was asked for, in both supported modes
// (projection flag off = PostgREST query, on = memory_public_feed_scoped), with
// ordering, page size and cursor applied AFTER the place. The SQL itself is
// proved against a real PostgreSQL in memoryPublicFeedScoped.pg.test.ts; the
// port below is only the in-process stand-in for the route-level cases, and it
// receives and checks the arguments the route sends.

const UU = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const C_A = "c0000000-0000-4000-8000-00000000000a"; // a café in Paris
const C_B = "c0000000-0000-4000-8000-00000000000b"; // another café in Paris
const C_UNKNOWN = "c0000000-0000-4000-8000-0000000000ff";

type Mode = "fallback" | "fallback+precision" | "projection";
const MODES: Mode[] = ["fallback", "fallback+precision", "projection"];

function place(over: Row): Row {
  return memory({ location_precision: "exact", ...over });
}

function placeState(mode: Mode, rows: Row[], extra: Partial<State> = {}): State {
  const flags: Row[] = [];
  if (mode === "projection") flags.push({ flag: "memory_public_feed_projection_enabled", enabled: true });
  if (mode !== "fallback") flags.push({ flag: "memory_location_precision_enabled", enabled: true });
  return baseState({ memories: rows, rpcRows: rows, feature_flags: flags, rpcCalls: [], memoryFilters: [], ...extra });
}

const names = (rows: Row[], b: any) => (b?.memories ?? []).map((m: any) => rows.find((r) => r.id === m.id)?.title);

describe("GET /memories — a selected place", () => {
  const base = () => [
    place({ id: UU(1), title: "Rome", created_at: "2026-01-09T00:00:00.000Z", location_city: "Rome", location_country: "IT", canonical_location_id: C_UNKNOWN.replace("ff", "01") }),
    place({ id: UU(2), title: "Paris-A", created_at: "2026-01-08T00:00:00.000Z", location_city: "Paris", location_country: "FR", canonical_location_id: C_A }),
    place({ id: UU(3), title: "Paris-B", created_at: "2026-01-07T00:00:00.000Z", location_city: "Paris", location_country: "FR", canonical_location_id: C_B }),
    place({ id: UU(4), title: "Paris-TX", created_at: "2026-01-06T00:00:00.000Z", location_city: "Paris", location_country: "US", canonical_location_id: null }),
    place({ id: UU(5), title: "Zürich", created_at: "2026-01-05T00:00:00.000Z", location_city: "Zürich", location_country: "CH" }),
    place({ id: UU(6), title: "50%", created_at: "2026-01-04T00:00:00.000Z", location_city: "50%", location_country: "FR" }),
    place({ id: UU(7), title: "500", created_at: "2026-01-03T00:00:00.000Z", location_city: "500", location_country: "FR" }),
    place({ id: UU(8), title: "a_b", created_at: "2026-01-02T00:00:00.000Z", location_city: "a_b", location_country: "FR" }),
    place({ id: UU(9), title: "axb", created_at: "2026-01-01T00:00:00.000Z", location_city: "axb", location_country: "FR" }),
  ];

  const cases: Array<[string, string, string[]]> = [
    ["no place (control)", "", ["Rome", "Paris-A", "Paris-B", "Paris-TX", "Zürich", "50%", "500", "a_b", "axb"]],
    ["city and country", "&city=Paris&country=FR", ["Paris-A", "Paris-B"]],
    ["city across countries", "&city=Paris&country=US", ["Paris-TX"]],
    ["city alone spans countries", "&city=Paris", ["Paris-A", "Paris-B", "Paris-TX"]],
    ["country alone", "&country=FR", ["Rome", /* IT */ ].slice(1).concat(["Paris-A", "Paris-B", "50%", "500", "a_b", "axb"])],
    ["canonical id (two cafés, one name)", "&canonicalLocationId=" + C_A, ["Paris-A"]],
    ["canonical id wins over a city that names both", "&canonicalLocationId=" + C_B + "&city=Paris", ["Paris-B"]],
    ["unknown canonical id", "&canonicalLocationId=" + C_UNKNOWN, []],
    ["no match", "&city=Oslo&country=NO", []],
    ["contradictory canonical and country", "&canonicalLocationId=" + C_A + "&country=IT", []],
    ["Unicode", "&city=" + encodeURIComponent("Zürich") + "&country=CH", ["Zürich"]],
    ["Unicode, decomposed form is the same place", "&city=" + encodeURIComponent("Zu\u0308rich") + "&country=CH", ["Zürich"]],
    ["literal percent", "&city=" + encodeURIComponent("50%"), ["50%"]],
    ["literal underscore", "&city=" + encodeURIComponent("a_b"), ["a_b"]],
    ["wildcard characters are not wildcards", "&city=" + encodeURIComponent("5%"), []],
  ];

  for (const mode of MODES) {
    for (const [label, scope, expected] of cases) {
      it(`${mode}: ${label}`, async () => {
        const rows = base();
        const app = await startApp(placeState(mode, rows));
        try {
          const { status, body } = await get(app.baseUrl, "/api/memories?limit=20" + scope, "viewer-tok");
          assert.equal(status, 200);
          assert.deepEqual(names(rows, body), expected);
          if (scope && mode === "projection") {
            const call = app.state.rpcCalls!.find((c) => c.fn === "memory_public_feed_scoped");
            assert.ok(call, "the scoped projection must be used for a place");
            assert.ok(!app.state.rpcCalls!.some((c) => c.fn === "memory_public_feed"), "the general projection must not answer a place");
            assert.equal(call!.args.p_viewer, VIEWER);
          }
          if (scope && mode !== "projection") assert.ok(app.state.memoryFilters!.length > 0);
        } finally { await app.close(); }
      });
    }

    it(`${mode}: an unreadable place makes no feed request`, async () => {
      for (const bad of [
        "?city=", "?city=%20%20", "?country=", "?canonicalLocationId=", "?canonicalLocationId=not-a-uuid",
        "?city=Paris&city=Rome", "?country=FR&country=IT", "?canonicalLocationId=" + C_A + "&canonicalLocationId=" + C_B,
        "?city[a]=Paris", "?city=" + "x".repeat(121), "?city=a%00b",
      ]) {
        const app = await startApp(placeState(mode, base()));
        try {
          const { status, body } = await get(app.baseUrl, "/api/memories" + bad, "viewer-tok");
          assert.equal(status, 400, bad);
          assert.equal(body.memories, undefined, bad);
          assert.deepEqual(app.state.rpcCalls, [], bad);
          assert.deepEqual(app.state.memoryFilters, [], bad);
        } finally { await app.close(); }
      }
    });

    it(`${mode}: a page full of newer unrelated rows still returns the matches, then pages without gaps or repeats`, async () => {
      const rows: Row[] = [];
      for (let i = 0; i < 30; i++) rows.push(place({ id: UU(100 + i), title: `Rome${i}`, created_at: `2026-02-${String(30 - i).padStart(2, "0")}T00:00:00.000Z`, location_city: "Rome", location_country: "IT" }));
      // Five Paris Memories, two of them sharing one timestamp.
      const stamps = ["2026-01-05", "2026-01-04", "2026-01-03", "2026-01-03", "2026-01-01"];
      stamps.forEach((d, i) => rows.push(place({ id: UU(200 + i), title: `Paris${i}`, created_at: `${d}T00:00:00.000Z`, location_city: "Paris", location_country: "FR" })));
      const app = await startApp(placeState(mode, rows));
      try {
        const seen: string[] = [];
        let cursor: string | null = null;
        for (let page = 0; page < 6; page++) {
          const q: string = "/api/memories?limit=2&city=Paris&country=FR" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
          const { status, body } = await get(app.baseUrl, q, "viewer-tok");
          assert.equal(status, 200);
          seen.push(...names(rows, body));
          cursor = body.nextCursor;
          if (page < 2) assert.equal(body.memories.length, 2, "full pages until the matches run out");
          if (!cursor) break;
        }
        assert.deepEqual(seen.slice().sort(), ["Paris0", "Paris1", "Paris2", "Paris3", "Paris4"], "no repeat and no skip across a tied timestamp");
        assert.equal(cursor, null);
      } finally { await app.close(); }
    });

    it(`${mode}: exclusions hold inside a place`, async () => {
      const rows = [
        place({ id: UU(301), title: "public", location_city: "Paris", location_country: "FR", created_at: "2026-01-05T00:00:00.000Z" }),
        place({ id: UU(302), title: "only_me", visibility: "only_me", location_city: "Paris", location_country: "FR", created_at: "2026-01-04T00:00:00.000Z" }),
        place({ id: UU(303), title: "draft", state: "draft", location_city: "Paris", location_country: "FR", created_at: "2026-01-03T00:00:00.000Z" }),
        place({ id: UU(304), title: "hidden-from-viewer", hidden_user_ids: [VIEWER], location_city: "Paris", location_country: "FR", created_at: "2026-01-02T00:00:00.000Z" }),
        place({ id: UU(305), title: "blocked-owner", owner_id: BLOCKER, location_city: "Paris", location_country: "FR", created_at: "2026-01-01T00:00:00.000Z" }),
      ];
      const app = await startApp(placeState(mode, rows, { blocks: [{ blocker_id: VIEWER, blocked_id: BLOCKER }] }));
      try {
        const { body } = await get(app.baseUrl, "/api/memories?city=Paris&country=FR", "viewer-tok");
        assert.deepEqual(names(rows, body), ["public"]);
        // and the other direction of the block
        const reverse = await startApp(placeState(mode, rows, { blocks: [{ blocker_id: BLOCKER, blocked_id: VIEWER }] }));
        try {
          const r = await get(reverse.baseUrl, "/api/memories?city=Paris&country=FR", "viewer-tok");
          assert.deepEqual(names(rows, r.body), ["public"]);
        } finally { await reverse.close(); }
      } finally { await app.close(); }
    });

    it(`${mode}: a malformed cursor is refused`, async () => {
      const app = await startApp(placeState(mode, base()));
      try {
        for (const c of ["nope", "2026-01-01", "2026-01-01T00:00:00Z|nope", "2026-01-01T00:00:00Z|" + UU(1) + "|x", "2026-01-01T00:00:00Z),id.gt.0"]) {
          const { status } = await get(app.baseUrl, "/api/memories?city=Paris&cursor=" + encodeURIComponent(c), "viewer-tok");
          assert.equal(status, 400, c);
        }
        assert.deepEqual(app.state.rpcCalls, []);
        assert.deepEqual(app.state.memoryFilters, []);
      } finally { await app.close(); }
    });
  }

  // ── precision: what the owner chose to show, and nothing finer, can match ──

  for (const mode of ["fallback+precision", "projection"] as const) {
    it(`${mode}: a coarsened Memory is found only at the precision it is shown at`, async () => {
      const mk = (n: number, rung: string, extra: Row = {}) => place({
        id: UU(400 + n), title: rung, location_precision: rung, location_city: "Paris", location_country: "FR",
        canonical_location_id: C_A, created_at: `2026-01-0${9 - n}T00:00:00.000Z`, ...extra,
      });
      const rows = ["exact", "venue", "neighborhood", "city", "country", "hidden"].map((r, i) => mk(i, r));
      const app = await startApp(placeState(mode, rows));
      try {
        const by = async (q: string) => names(rows, (await get(app.baseUrl, "/api/memories?" + q, "viewer-tok")).body);
        assert.deepEqual(await by("canonicalLocationId=" + C_A), ["exact", "venue"]);
        assert.deepEqual(await by("city=Paris&country=FR"), ["exact", "venue", "neighborhood", "city"]);
        assert.deepEqual(await by("country=FR"), ["exact", "venue", "neighborhood", "city", "country"]);
        // The served rows carry nothing finer than the rung, so a match never discloses it.
        const served = (await get(app.baseUrl, "/api/memories?country=FR", "viewer-tok")).body.memories;
        const country = served.find((m: any) => m.id === UU(404));
        assert.equal(country.locationCity, null);
        assert.equal(country.canonicalLocationId, null);
        // Counts and cursors are identical to what an unfiltered page of matches would show.
        const page = (await get(app.baseUrl, "/api/memories?limit=2&canonicalLocationId=" + C_A, "viewer-tok")).body;
        assert.equal(page.memories.length, 2);
        assert.equal(page.nextCursor, null, "the coarsened Memories behind it do not make a next page");
      } finally { await app.close(); }
    });

    it(`${mode}: the owner still finds their own coarsened Memory`, async () => {
      const rows = [place({ id: UU(501), title: "mine", owner_id: VIEWER, location_precision: "country", location_city: "Paris", location_country: "FR", canonical_location_id: C_A })];
      const app = await startApp(placeState(mode, rows));
      try {
        const { body } = await get(app.baseUrl, "/api/memories?canonicalLocationId=" + C_A, "viewer-tok");
        assert.deepEqual(names(rows, body), ["mine"]);
      } finally { await app.close(); }
    });
  }

  it("projection: when the scoped function is missing the answer is an error, never the general feed", async () => {
    const rows = base();
    const app = await startApp(placeState("projection", rows, { errorTables: new Set(["rpc:memory_public_feed_scoped"]) }));
    try {
      const { status, body } = await get(app.baseUrl, "/api/memories?city=Oslo", "viewer-tok");
      assert.equal(status, 503);
      assert.equal(body.memories, undefined);
    } finally { await app.close(); }
  });

  it("fallback: an unreadable precision gate publishes no place, and does not fall back to the general feed", async () => {
    const rows = base();
    const state = placeState("fallback", rows, { errorTables: new Set(["feature_flags"]) });
    const app = await startApp(state);
    try {
      const { status, body } = await get(app.baseUrl, "/api/memories?city=Paris", "viewer-tok");
      assert.equal(status, 200);
      assert.deepEqual(body.memories, []);
      assert.equal(body.nextCursor, null);
    } finally { await app.close(); }
  });

  it("access changes between pages retire the rest of the place", async () => {
    const rows = [1, 2, 3, 4].map((n) => place({ id: UU(600 + n), title: `P${n}`, location_city: "Paris", location_country: "FR", created_at: `2026-01-0${5 - n}T00:00:00.000Z` }));
    const app = await startApp(placeState("fallback", rows));
    try {
      const first = (await get(app.baseUrl, "/api/memories?limit=2&city=Paris", "viewer-tok")).body;
      assert.deepEqual(names(rows, first), ["P1", "P2"]);
      rows[2].visibility = "only_me";           // the owner withdraws P3
      rows[3].hidden_user_ids = [VIEWER];       // and hides P4 from this viewer
      const second = (await get(app.baseUrl, "/api/memories?limit=2&city=Paris&cursor=" + encodeURIComponent(first.nextCursor), "viewer-tok")).body;
      assert.deepEqual(second.memories, []);
      assert.equal(second.nextCursor, null);
    } finally { await app.close(); }
  });
});
