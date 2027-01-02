/**
 * POST/GET /trips/:tripId/memory — the create-from-trip path, under an outage.
 *
 * Highlights/Memories Development Architecture Spec v1
 *   §17   command bus: every canonical Memory mutation crosses one boundary and
 *         carries a commandId, an idempotency key and an audit row.
 *   §19   "client-generated operation IDs and server-side idempotency".
 *   §22   "never fabricate trip IDs, place IDs, participant links or visited
 *         outcomes".
 *   §28.11 "Never swallow projection/schema failures into plausible-looking
 *         empty history without structured error state."
 *
 * WHAT WAS WRONG, MEASURED AT src/routes/memories.ts BEFORE THIS SUITE
 * --------------------------------------------------------------------
 *   1674  `const { data: trip } = await sc.from("trips")...`  — `.error` is not
 *         bound. supabase-js RESOLVES on a database error, so an unreadable
 *         `trips` table produced `trip === null` and the handler answered
 *         404 "Trip not found" for a trip that exists.
 *   1688  `const { data: members } = await sc.from("trip_members")...` — same
 *         shape, and this one is worse than a wrong status code: `members`
 *         became null, `crewIds` became `[]`, and the handler WENT ON TO WRITE
 *         a canonical Memory with `visibility: 'trip_crew'` and no participant
 *         at all. A durable row produced from a participant set the server
 *         never actually read.
 *   1698  that insert did not cross the §17 command boundary — the only
 *         Memory-creating route in the file that did not — so there was no
 *         commandId, no audit line, no idempotency key, and a client retrying
 *         after the outage got a SECOND Memory for the same trip.
 *
 * Run: node --import tsx/esm --test src/test/memoriesTripMemoryDegraded.test.ts
 */
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { logger } from "../lib/logger.js";
import memoriesRouter from "../routes/memories.js";
import { todayInTimezone } from "../domain/trips/invariants/tripStatus.js";

const OWNER = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const CREW = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const TRIP = "cccccccc-cccc-cccc-cccc-cccccccccccc";

function tables(): Record<string, any[]> {
  return {
    trips: [{
      id: TRIP, owner_id: OWNER, title: "Lisbon", destination_city: "Lisbon",
      destination_country: "PT", start_date: "2026-01-01", end_date: "2026-01-08",
      status: "completed",
    }],
    trip_members: [
      { trip_id: TRIP, user_id: OWNER, role: "owner", status: "accepted" },
      { trip_id: TRIP, user_id: CREW, role: "member", status: "accepted" },
    ],
    memories: [],
    memory_tags: [],
    memory_items: [],
    memory_likes: [],
    memory_saves: [],
    profiles: [
      { id: OWNER, account_status: "active", name: "Owner", handle: "owner", avatar_url: null, expo_push_token: null },
      { id: CREW, account_status: "active", name: "Crew", handle: "crew", avatar_url: null, expo_push_token: null },
    ],
    blocks: [], user_follows: [], circle_memberships: [],
    feature_flags: [], notifications: [], hidden_gems: [],
  };
}

function makeClient(store: Record<string, any[]>, failReads: Set<string>) {
  function chain(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let single = false, head = false, isWrite = false, selectedAfterWrite = false;
    let mode: "insert" | "update" | "delete" | null = null;
    let payload: any = null, columns: string[] | null = null;
    const obj: any = {
      select(c?: string, o?: any) { columns = (table === "trips" || table === "trip_members") && c ? c.split(",").map((x) => x.trim()) : null; if (o?.head) head = true; if (isWrite) selectedAfterWrite = true; return obj; },
      insert(d: any) { isWrite = true; mode = "insert"; payload = d; return obj; },
      update(d: any) { isWrite = true; mode = "update"; payload = d; return obj; },
      upsert(d: any) { isWrite = true; mode = "insert"; payload = d; return obj; },
      delete() { isWrite = true; mode = "delete"; return obj; },
      eq(c: string, v: any) { filters.push((r) => r[c] === v); return obj; },
      neq(c: string, v: any) { filters.push((r) => r[c] !== v); return obj; },
      in(c: string, vs: any[]) { const s = new Set(vs); filters.push((r) => s.has(r[c])); return obj; },
      is(c: string, v: any) { filters.push((r) => (v === null ? r[c] == null : r[c] === v)); return obj; },
      gt(c: string, v: any) { filters.push((r) => r[c] > v); return obj; },
      lt(c: string, v: any) { filters.push((r) => r[c] < v); return obj; },
      not() { return obj; }, ilike() { return obj; }, or() { return obj; }, filter() { return obj; },
      order() { return obj; }, limit() { return obj; }, range() { return obj; },
      maybeSingle() { single = true; return resolve(); },
      single() { single = true; return resolve(); },
      then(f: any, r: any) { return resolve().then(f, r); },
    };
    async function resolve(): Promise<any> {
      // Reads fail; writes are left alone, so a write that happens anyway is
      // visible in the store rather than masked by a write-side error.
      if (!isWrite && failReads.has(table)) {
        return { data: null, error: { message: `${table} unavailable` }, count: null };
      }
      const all = (store[table] ??= []);
      if (mode === "insert") {
        const rows = (Array.isArray(payload) ? payload : [payload])
          .map((r: any) => ({ ...r, id: r.id ?? `new-${all.length}-${table}`, created_at: "2026-02-01T00:00:00.000Z" }));
        for (const r of rows) all.push(r);
        return { data: single ? rows[0] : rows, error: null, count: rows.length };
      }
      let matched = all.filter((r) => filters.every((f) => f(r)));
      if (mode === "delete") {
        const gone = new Set(matched);
        store[table] = all.filter((r) => !gone.has(r));
        return selectedAfterWrite
          ? { data: single ? (matched[0] ?? null) : matched, error: null, count: matched.length }
          : { data: null, error: null, count: null };
      }
      if (mode === "update") {
        for (const r of matched) Object.assign(r, payload);
        return selectedAfterWrite
          ? { data: single ? (matched[0] ?? null) : matched, error: null, count: matched.length }
          : { data: null, error: null, count: null };
      }
      if (columns) matched = matched.map((r) => Object.fromEntries(columns!.map((c) => [c, r[c]]))); // a trip and its members answer with what was asked for
      if (single) return { data: matched[0] ?? null, error: null, count: null };
      return { data: matched, error: null, count: head ? matched.length : null };
    }
    return obj;
  }
  return {
    from(table: string) { return chain(table); },
    rpc: async () => ({ data: null, error: { code: "PGRST202", message: "no rpc" } }),
    storage: { from: () => ({ remove: async () => ({ data: null, error: null }) }) },
    auth: { getUser: async (token: string) => ({ data: { user: { id: token } }, error: null }) },
  };
}

interface App {
  baseUrl: string;
  store: Record<string, any[]>;
  audits: Array<{ obj: any; msg: string }>;
  close: () => Promise<void>;
}

async function startApp(failReads: Set<string> = new Set()): Promise<App> {
  const store = tables();
  _setTestClient(makeClient(store, failReads) as any, true);
  const audits: Array<{ obj: any; msg: string }> = [];
  const realInfo = logger.info.bind(logger);
  (logger as any).info = (obj: any, msg?: string) => { audits.push({ obj, msg: String(msg ?? "") }); };
  const app = express();
  app.use(express.json());
  app.use((req: any, _r: any, n: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    n();
  });
  app.use("/api", memoriesRouter);
  return new Promise((resolve, reject) => {
    const srv = http.createServer(app);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      srv.unref();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`, store, audits,
        close: () => new Promise<void>((r) => {
          (logger as any).info = realInfo;
          srv.closeAllConnections();
          srv.close(() => r());
        }),
      });
    });
    srv.on("error", reject);
  });
}

async function call(
  app: App,
  method: string,
  path: string,
  actor: string,
  headers: Record<string, string> = {},
) {
  const res = await fetch(app.baseUrl + path, {
    method,
    headers: { Authorization: `Bearer ${actor}`, "Content-Type": "application/json", connection: "close", ...headers },
    body: method === "POST" ? "{}" : undefined,
  });
  const text = await res.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed, headers: res.headers };
}

let app: App | null = null;
afterEach(async () => { if (app) { await app.close(); app = null; } });

// ── 1. An unreadable `trips` table is not "Trip not found" ───────────────────

describe("POST /trips/:tripId/memory — §28.11 structured error state", () => {
  it("answers 503 degraded_unavailable when `trips` cannot be read, and writes nothing", async () => {
    app = await startApp(new Set(["trips"]));
    const r = await call(app, "POST", `/api/trips/${TRIP}/memory`, OWNER);
    assert.equal(r.status, 503, `expected degraded_unavailable, got ${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(r.body?.error, "degraded_unavailable");
    assert.equal(app.store.memories.length, 0, "no Memory may be written when the trip could not be read");
  });

  it("answers 503 and writes NOTHING when `trip_members` cannot be read", async () => {
    // THE STORE IS THE ASSERTION. A 503 with a row already in `memories` would
    // be the same defect wearing a better status code: the participant set was
    // unreadable, so the Memory must not exist at all.
    app = await startApp(new Set(["trip_members"]));
    const r = await call(app, "POST", `/api/trips/${TRIP}/memory`, OWNER);
    assert.equal(r.status, 503, `expected degraded_unavailable, got ${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(r.body?.error, "degraded_unavailable");
    assert.equal(app.store.memories.length, 0,
      "a canonical Memory was written from a participant set the server could not read");
    assert.equal(app.store.memory_tags.length, 0, "no tag may be written either");
  });
});

// ── 1b. Over by its dates is over: the app offers the Memory then ────────────

describe("POST /trips/:tripId/memory — a trip that is over by its dates", () => {
  const create = async (over: Record<string, unknown>, who = OWNER) => {
    app = await startApp();
    Object.assign(app.store.trips[0]!, { status: "active" }, over);
    const r = await call(app, "POST", `/api/trips/${TRIP}/memory`, who);
    const written = app.store.memories.length, status = app.store.trips[0]!.status;
    await app.close(); app = null;
    return { status: r.status, written, stored: status, message: r.body?.message };
  };
  const today = todayInTimezone("Pacific/Pago_Pago"); // the last place where a day ends; in Kiritimati it is over by then

  it("its owner can make the Memory though 'completed' is not stored, and nothing is stored", async () => {
    for (const status of ["planning", "upcoming", "active"]) {
      const { message: _message, ...r } = await create({ status });
      assert.deepEqual(r, { status: 201, written: 1, stored: status });
    }
    assert.equal((await create({ end_date: today, timezone: "Pacific/Kiritimati" })).status, 201);
  });

  it("before the last day is over in its zone, and for a cancelled, archived or unfinished trip, it is refused with the reason", async () => {
    for (const over of [{ end_date: today, timezone: "Pacific/Pago_Pago" }, { end_date: null }, { status: "cancelled" }, { status: "archived" }, { status: "draft" }]) {
      const r = await create(over);
      assert.deepEqual([r.status, r.written], [403, 0], JSON.stringify(over));
      assert.match(r.message, /only when the trip is over, and not when it was cancelled or archived/);
    }
  });

  it("a member who is not the owner is still refused", async () => {
    const r = await create({}, CREW);
    assert.deepEqual([r.status, r.written], [403, 0]);
    assert.match(r.message, /Only the trip owner/);
  });
});

// ── 2. The happy path still works, and now crosses the §17 boundary ──────────

describe("POST /trips/:tripId/memory — §17 command boundary", () => {
  it("creates the Memory, tags the crew, and emits a CREATE_MEMORY audit line", async () => {
    app = await startApp();
    const r = await call(app, "POST", `/api/trips/${TRIP}/memory`, OWNER);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(app.store.memories.length, 1);
    assert.equal(r.body?.taggedCount, 1);
    const audit = app.audits.find((a) => a.obj?.commandType === "CREATE_MEMORY");
    assert.ok(audit, `no §17 audit line for CREATE_MEMORY; saw ${JSON.stringify(app.audits.map((a) => a.obj?.commandType))}`);
    assert.equal(audit.obj.outcome, "accepted");
    assert.equal(typeof audit.obj.commandId, "string");
    assert.equal(typeof audit.obj.idempotencyKey, "string");
  });

  it("refuses a malformed §19 Idempotency-Key instead of silently ignoring it", async () => {
    app = await startApp();
    const r = await call(app, "POST", `/api/trips/${TRIP}/memory`, OWNER, { "Idempotency-Key": "x".repeat(201) });
    assert.equal(r.status, 400, `expected invalid_payload, got ${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(r.body?.error, "invalid_payload");
    assert.equal(app.store.memories.length, 0, "a refused command must not have written");
  });
});

// ── 3. The read twin ─────────────────────────────────────────────────────────

describe("GET /trips/:tripId/memory — §28.11", () => {
  it("answers 503 degraded_unavailable when `trips` cannot be read", async () => {
    app = await startApp(new Set(["trips"]));
    const r = await call(app, "GET", `/api/trips/${TRIP}/memory`, OWNER);
    assert.equal(r.status, 503, `expected degraded_unavailable, got ${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(r.body?.error, "degraded_unavailable");
  });
});

// ── 4. One live trip Memory per trip (lane highlights, 2026-10-03) ───────────
//
// WHAT WAS WRONG. `memory_kernel_enabled` is false on the hosted testing
// deployment (read 2026-10-03), so every create takes the legacy direct write
// and §19's idempotency key dedupes NOTHING there (census H175). A retry after a
// dropped response, or a second tap from another device, wrote a SECOND
// trip-crew Memory for the same trip and tagged the whole crew a second time —
// two pending tag requests and two notifications per person — while
// GET /trips/:tripId/memory only ever shows the newest one. The create now
// answers the trip's existing live Memory instead of writing another.

describe("POST /trips/:tripId/memory — one live trip Memory per trip", () => {
  it("a second create answers the existing Memory, writes no second row and tags nobody twice", async () => {
    app = await startApp();
    const first = await call(app, "POST", `/api/trips/${TRIP}/memory`, OWNER);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const second = await call(app, "POST", `/api/trips/${TRIP}/memory`, OWNER);
    assert.equal(second.status, 200, `a repeat create must answer the existing Memory, got ${second.status} ${JSON.stringify(second.body)}`);
    assert.equal(second.body?.memory?.id, first.body?.memory?.id, "the answer must be the SAME Memory");
    assert.equal(second.body?.existing, true);
    assert.equal(second.body?.taggedCount, 0, "a repeat create tags nobody");
    assert.equal(app.store.memories.length, 1, "exactly one trip Memory may exist");
    assert.equal(app.store.memory_tags.length, 1, "the crew member is tagged once, not twice");
  });

  it("a DELETED trip Memory does not block making a new one", async () => {
    app = await startApp();
    app.store.memories.push({ id: "old-trip-mem", owner_id: OWNER, trip_id: TRIP, state: "deleted", title: "Lisbon", created_at: "2026-01-09T00:00:00.000Z" });
    const r = await call(app, "POST", `/api/trips/${TRIP}/memory`, OWNER);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.notEqual(r.body?.memory?.id, "old-trip-mem");
    assert.equal(app.store.memories.length, 2);
  });

  it("another person's Memory linked to the trip does not count as the owner's trip Memory", async () => {
    app = await startApp();
    app.store.memories.push({ id: "crew-own-mem", owner_id: CREW, trip_id: TRIP, state: "published", title: "Mine", created_at: "2026-01-09T00:00:00.000Z" });
    const r = await call(app, "POST", `/api/trips/${TRIP}/memory`, OWNER);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.notEqual(r.body?.memory?.id, "crew-own-mem");
  });

  it("an unreadable existing-Memory check refuses 503 and writes nothing — it never guesses 'none'", async () => {
    app = await startApp(new Set(["memories"]));
    const r = await call(app, "POST", `/api/trips/${TRIP}/memory`, OWNER);
    assert.equal(r.status, 503, `expected degraded_unavailable, got ${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(r.body?.error, "degraded_unavailable");
    assert.equal(app.store.memories.length, 0, "no Memory may be written when the existing one could not be looked for");
    assert.equal(app.store.memory_tags.length, 0);
  });
});

describe("Trip Memory — current tag eligibility and moderation", () => {
  const path = `/api/trips/${TRIP}/memory`;
  for (const status of ['invited','declined','removed']) {
    it(`does not tag a member with status ${status}`, async () => {
      app=await startApp();
      app.store.trip_members[1].status=status;
      const result=await call(app,'POST',path,OWNER);
      assert.equal(result.status,201);
      assert.equal(result.body.taggedCount,0);
      assert.deepEqual(app.store.memory_tags,[]);
    });
  }
  it('does not tag a member whose place is only a restored record: they could not open it', async () => {
    app=await startApp();
    app.store.trip_members[1].permissions={access:'retained_record_only'};
    const result=await call(app,'POST',path,OWNER);
    assert.equal(result.status,201);
    assert.equal(result.body.taggedCount,0);
    assert.deepEqual(app.store.memory_tags,[]);
    assert.deepEqual(app.store.notifications,[]);
  });
  for (const [blocker_id, blocked_id] of [[OWNER,CREW],[CREW,OWNER]]) {
    it(`does not retag when ${blocker_id} has blocked the other traveler`, async () => {
      app=await startApp();
      app.store.blocks.push({blocker_id,blocked_id});
      const result=await call(app,'POST',path,OWNER);
      assert.equal(result.status,201);
      assert.equal(result.body.taggedCount,0);
      assert.deepEqual(app.store.memory_tags,[]);
    });
  }
  it('retains the existing member-only tag audience with legacy accepted membership', async () => {
    app=await startApp();
    app.store.trip_members[1].status=null;
    for(const role of ['viewer','co_host']) app.store.trip_members.push({
      trip_id: TRIP, role, status:'accepted', user_id:'11111111-1111-4111-8111-111111111111',
    });
    const result=await call(app,'POST',path,OWNER);
    assert.equal(result.status,201);
    assert.deepEqual(app.store.memory_tags.map(row=>row.tagged_user_id),[CREW]);
  });
  it('refuses before creating if block status cannot be established', async () => {
    app=await startApp(new Set(['blocks']));
    const result=await call(app,'POST',path,OWNER);
    assert.equal(result.status,503);
    assert.equal(app.store.memories.length,0);
    assert.equal(app.store.memory_tags.length,0);
  });
  it('does not return or replace a moderator-removed Memory on a retry', async () => {
    app=await startApp();
    app.store.memories.push({id:'11111111-1111-4111-8111-111111111111',title:'Unavailable',owner_id:OWNER,trip_id:TRIP,state:'removed'});
    const result=await call(app,'POST',path,OWNER);
    assert.equal(result.status,403);
    assert.equal(result.body.memory,undefined);
    assert.equal(app.store.memories.length,1);
    assert.equal(app.store.memory_tags.length,0);
  });
});

describe("Trip Memory creation permission", () => {
  const path = `/api/trips/${TRIP}/memory`;
  it("only signals a genuinely empty trip to the current owner", async () => {
    app = await startApp();
    const owner = await call(app, "GET", path, OWNER);
    assert.equal(owner.status, 404);
    assert.equal(owner.body.reason, "trip_memory_absent");
    const crew = await call(app, "GET", path, CREW);
    assert.equal(crew.status, 404);
    assert.equal(crew.body.reason, undefined);
    app.store.trips[0].owner_id = CREW;
    const former = await call(app, "GET", path, OWNER);
    assert.equal(former.status, 404);
    assert.equal(former.body.reason, undefined);
    const denied = await call(app, "POST", path, OWNER);
    assert.equal(denied.status, 403);
    assert.equal(app.store.memories.length, 0);
    const created = await call(app, "POST", path, CREW);
    assert.equal(created.status, 201);
    for (const response of [owner, crew, former, denied, created]) {
      assert.match(response.headers.get("cache-control") ?? "", /private, no-store/);
      assert.match(response.headers.get("vary") ?? "", /Authorization/i);
    }
  });
});
