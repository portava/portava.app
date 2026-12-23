/**
 * Who may see a hidden gem, and where, at every door that lists gems by place.
 *
 * CX2   A gem whose visibility is "Only me" (private) or "My circle"
 *       (circle_only) is shown to its submitter and to nobody else.
 * CX3   Whether a gem is inside the box or the radius, how far it is and where
 *       it sorts are decided from the point THIS viewer may see. The caller
 *       chooses the position and the radius, so an answer decided from the
 *       stored point is that point: probe it step by step and it is found.
 * CX13  A gem of somebody the viewer blocked, or who blocked the viewer, is not
 *       ranked, and an unreadable block list is an error, never an empty map.
 *
 * The four doors: GET /hidden-gems, GET /hidden-gems/nearby, GET /map/search and
 * GET /map/projection. The database double really evaluates `.or()`, `.limit()`
 * and the box, so a rule that lives only in the query, or only after the row
 * limit, is measured and not assumed. It also orders, joins the gem to a save,
 * and keeps what is written, so that a later request sees it.
 *
 * Run: node --import tsx/esm --test src/test/hiddenGemPrivacyDoors.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import express from "express";

import { globalErrorHandler } from "../lib/errorEnvelope.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { scanDuplicateGems } from "../lib/inputAssistance/duplicateDetection.js";
import hiddenGemsRouter from "../routes/hiddenGems.js";
import mapProjectionRouter, { _clearProtectedZoneCache } from "../routes/mapProjection.js";
import mapSearchRouter from "../routes/mapSearch.js";
import mediaFeedRouter from "../routes/mediaFeed.js";
import { discoverGems } from "../services/hiddenGems/HiddenGemDiscoveryService.js";
import { submitGem } from "../services/hiddenGems/HiddenGemService.js";
import { LEVELS_BY_STRICTNESS } from "../services/hiddenGems/gemAdminLevel.js";
import { resolveShareProjections } from "../services/telegraph/shareables.js";

type Row = Record<string, any>;

const id = (n: number) => `10000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const VIEWER = id(1);
const OWNER = id(2);
const ADMIN = id(3);
const TOKENS: Record<string, string> = { viewer: VIEWER, owner: OWNER, admin: ADMIN };

/** The gem's true point, and the approximate one the app shows, about 4 km apart. */
const EXACT = { lat: 16.06, lng: 108.21 };
const APPROX = { lat: 16.09, lng: 108.23 };

// ── the database double ───────────────────────────────────────────────────────

function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")") depth -= 1;
    else if (text[i] === "," && depth === 0) { parts.push(text.slice(from, i)); from = i + 1; }
  }
  return [...parts, text.slice(from)];
}

/** One PostgREST condition, `and(...)` and `or(...)` groups included. An operator it does not know throws. */
function matches(row: Row, condition: string): boolean {
  if (condition.startsWith("and(")) return splitTop(condition.slice(4, -1)).every((c) => matches(row, c));
  if (condition.startsWith("or(")) return splitTop(condition.slice(3, -1)).some((c) => matches(row, c));
  const m = /^(\w+)\.(not\.)?(\w+)\.(.*)$/.exec(condition);
  if (!m) throw new Error(`unreadable condition: ${condition}`);
  const [, column, negated, op, raw] = m as unknown as [string, string, string | undefined, string, string];
  const value = row[column];
  if (op === "is") return (value == null) !== !!negated;
  if (value == null) return false; // SQL: null compared with anything is not true, negated or not
  const answer = (() => {
    switch (op) {
      case "eq": return String(value) === raw;
      case "neq": return String(value) !== raw;
      case "gte": return Number(value) >= Number(raw);
      case "lte": return Number(value) <= Number(raw);
      case "gt": return Number(value) > Number(raw);
      case "lt": return Number(value) < Number(raw);
      case "in": return raw.slice(1, -1).split(",").includes(String(value));
      case "ilike": return String(value).toLowerCase().includes(raw.replace(/[%"]/g, "").toLowerCase());
      default: throw new Error(`unknown operator: ${op}`);
    }
  })();
  return answer !== !!negated;
}

interface World { tables: Record<string, Row[]>; unreadable: Set<string>; /** Tables this database does not have. */ absent: Set<string>; readsOf: string[] }
let nextId = 500_000;

function clientFor(world: World): any {
  const from = (table: string) => {
    world.readsOf.push(table);
    let rows = [...(world.tables[table] ?? [])];
    let limit = Infinity;
    let write: (() => void) | null = null;
    const orders: Array<{ column: string; up: boolean }> = [];
    const keep = (test: (r: Row) => boolean) => { rows = rows.filter(test); return q; };
    /** `embed.column` is the joined row's, `json->>key` a value inside a json column. */
    const at = (r: Row, c: string) => c.split(/->>|\./).reduce<any>((value, key) => value?.[key], r);
    const add = (added: Row | Row[]) => {
      rows = [added].flat().map((r) => ({ id: id(++nextId), ...r }));
      write = () => { world.tables[table] = [...(world.tables[table] ?? []), ...rows]; };
      return q;
    };
    const compare = (a: Row, b: Row) => {
      for (const { column, up } of orders) if (a[column] !== b[column]) return (a[column] > b[column]) === up ? 1 : -1;
      return 0;
    };
    const answer = () => {
      if (world.absent.has(table)) return { data: null, error: { code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` }, count: null };
      if (world.unreadable.has(table)) return { data: null, error: { message: `${table} is unreadable` }, count: null };
      write?.(); write = null;
      return { data: rows.sort(compare).slice(0, limit), error: null, count: rows.length };
    };
    const q: any = {
      select: (columns = "") => {
        if (table !== "hidden_gem_saves" || !/hidden_gems/.test(columns)) return q;
        rows = rows.map((r) => ({ ...r, hidden_gems: world.tables.hidden_gems!.find((g) => g.id === r.gem_id) ?? null }));
        return /hidden_gems!inner/.test(columns) ? keep((r) => r.hidden_gems !== null) : q;
      },
      range: () => q, contains: () => q, overlaps: () => q, abortSignal: () => q,
      order: (column: string, o: { ascending?: boolean } = {}) => { orders.push({ column, up: o.ascending !== false }); return q; },
      insert: add,
      upsert: (row: Row, o: { onConflict: string }) => {
        world.tables[table] = (world.tables[table] ?? []).filter((r) => r[o.onConflict] !== row[o.onConflict]);
        return add(row);
      },
      update: (patch: Row) => { write = () => { for (const r of rows) Object.assign(r, patch); }; return q; },
      eq: (c: string, v: any) => keep((r) => at(r, c) === v),
      neq: (c: string, v: any) => keep((r) => r[c] !== v),
      in: (c: string, vs: any[]) => keep((r) => vs.includes(r[c])),
      not: (c: string, op: string, v: any) => (op === "is" ? keep((r) => r[c] != null) : keep((r) => !String(v).includes(`"${r[c]}"`))),
      is: (c: string, v: any) => keep((r) => (v === null ? r[c] == null : r[c] === v)),
      ilike: (c: string, v: string) => keep((r) => String(r[c] ?? "").toLowerCase() === v.replace(/%/g, "").toLowerCase()),
      gte: (c: string, v: any) => keep((r) => r[c] >= v),
      lte: (c: string, v: any) => keep((r) => r[c] <= v),
      gt: (c: string, v: any) => keep((r) => r[c] > v),
      lt: (c: string, v: any) => keep((r) => r[c] < v),
      or: (text: string, o: { referencedTable?: string } = {}) => keep((r) => splitTop(text).some((c) => matches(o.referencedTable ? r[o.referencedTable] : r, c))),
      limit: (n: number) => { limit = n; return q; },
      maybeSingle: async () => { const a = answer(); return { ...a, data: a.data?.[0] ?? null }; },
      single: async () => { const a = answer(); return a.data?.length === 0 ? { data: null, error: { code: "PGRST116", message: "no rows" } } : { ...a, data: a.data?.[0] ?? null }; },
      then: (ok: any, no: any) => Promise.resolve(answer()).then(ok, no),
    };
    return q;
  };
  return {
    from,
    rpc: async () => ({ data: [], error: null }),
    auth: {
      getUser: async (token: string) =>
        TOKENS[token]
          ? { data: { user: { id: TOKENS[token] } }, error: null }
          : { data: { user: null }, error: { message: "Unauthorized" } },
    },
  };
}

function gem(over: Row = {}): Row {
  return {
    id: id(100), name: "Quiet cove", category: "nature", city: "Da Nang", country: "Vietnam", neighborhood: null,
    description: null, latitude: EXACT.lat, longitude: EXACT.lng,
    approx_latitude: APPROX.lat, approx_longitude: APPROX.lng,
    vibe_tags: [], price_range: null, safety_notes: null, best_time_to_go: null, local_etiquette: null,
    layover_safe: false, minimum_layover_minutes: null, sensitivity_level: "public", visibility: "public",
    verification_level: "community", status: "active", crowd_level: null, submitted_by: OWNER, guide_verified_by: null,
    save_count: 0, visit_count: 0, report_count: 0, image_url: null, canonical_place_id: null, source_type: "user",
    moderation_status: "approved", created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z",
    ...over,
  };
}

let world: World;

function useWorld(gems: Row[], over: Record<string, Row[]> = {}): void {
  world = {
    unreadable: new Set(),
    absent: new Set(["hidden_gem_admin_levels"]), // a draft: src/test/db/fixtures/hiddenGemAdminLevelProposal.sql
    readsOf: [],
    tables: {
      feature_flags: ["hidden_gems_enabled", "hidden_gem_verification_enabled", "map_search_enabled", "map_projection_enabled"].map((flag) => ({ flag, enabled: true })),
      profiles: [VIEWER, OWNER, ADMIN].map((p) => ({ id: p, account_status: "active", role: p === ADMIN ? "admin" : "user" })),
      hidden_gems: gems, blocks: [], hidden_gem_saves: [], protected_zones: [], events: [],
      ...over,
    },
  };
  const client = clientFor(world);
  _setTestClient(client, true);
  _setTestServiceClient(client);
  _clearProtectedZoneCache();
}

// ── the four doors ────────────────────────────────────────────────────────────

let server: http.Server;
let base: string;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {} }; next(); });
  app.use(hiddenGemsRouter);
  app.use(mapSearchRouter);
  app.use(mapProjectionRouter);
  app.use(mediaFeedRouter);
  app.use(globalErrorHandler);
  await new Promise<void>((ready) => { server = app.listen(0, "127.0.0.1", () => ready()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
  _setTestServiceClient(null);
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
});

async function call(who: string, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", authorization: `Bearer ${who}`, connection: "close", ...init.headers },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: res.status, body: await res.json() };
}

interface Probe { lat: number; lng: number; radiusKm: number }
interface Door {
  name: string;
  /** Does it ask for a place? The city list does not. */
  byPlace: boolean;
  /** The smallest radius the door takes. */
  minRadiusKm: number;
  ask(who: string, at: Probe): Promise<{ status: number; body: any }>;
  gemsIn(body: any): any[];
  /** What the door answers when the block list cannot be read. */
  refused(answer: { status: number; body: any }): void;
}

const refusedAsRetryable = (a: { status: number; body: any }) => {
  assert.equal(a.status, 503);
  assert.equal(a.body.error, "degraded_unavailable");
};
const refusedByName = (a: { status: number; body: any }) => {
  assert.equal(a.body.enabled, false);
  assert.equal(a.body.refusal, "block_set_unreadable");
};

const DOORS: Door[] = [
  {
    name: "GET /hidden-gems", byPlace: false, minRadiusKm: 0,
    ask: (who) => call(who, "/hidden-gems?city=Da%20Nang"),
    gemsIn: (b) => b.gems, refused: refusedAsRetryable,
  },
  {
    name: "GET /hidden-gems/nearby", byPlace: true, minRadiusKm: 0.1,
    ask: (who, p) => call(who, `/hidden-gems/nearby?lat=${p.lat}&lng=${p.lng}&radiusKm=${p.radiusKm}`),
    gemsIn: (b) => b.gems, refused: refusedAsRetryable,
  },
  {
    name: "GET /map/search", byPlace: true, minRadiusKm: 1,
    ask: (who, p) => call(who, `/map/search?types=gem&lat=${p.lat}&lng=${p.lng}&radiusKm=${Math.max(1, p.radiusKm)}`),
    gemsIn: (b) => b.results, refused: refusedByName,
  },
  {
    name: "GET /map/projection", byPlace: true, minRadiusKm: 0.1,
    ask: (who, p) => {
      const d = p.radiusKm / 111 / 1.5; // the door turns the box into the circle around it
      return call(who, `/map/projection?kinds=hidden_gem&zoom=16&bbox=${p.lng - d},${p.lat - d},${p.lng + d},${p.lat + d}`);
    },
    gemsIn: (b) => b.objects, refused: refusedByName,
  },
];

const WIDE = (at = EXACT): Probe => ({ ...at, radiusKm: 20 });

async function shown(door: Door, who: string, at: Probe): Promise<any[]> {
  const answer = await door.ask(who, at);
  assert.equal(answer.status, 200, `${door.name}: ${JSON.stringify(answer.body)}`);
  const gems = door.gemsIn(answer.body);
  assert.ok(Array.isArray(gems), `${door.name}: ${JSON.stringify(answer.body)}`);
  return gems;
}

/** The exact point must not be in the answer in any form, whatever the field is called. */
function holdsNoExactPoint(gems: any[], label: string): void {
  const text = JSON.stringify(gems);
  assert.ok(!text.includes(String(EXACT.lat)) && !text.includes(String(EXACT.lng)), `${label}: ${text}`);
}

for (const door of DOORS) {
  describe(door.name, () => {
    beforeEach(() => useWorld([gem()]));

    it("shows a public gem to somebody else", async () => {
      assert.equal((await shown(door, "viewer", WIDE())).length, 1);
    });

    for (const visibility of ["private", "circle_only"]) {
      it(`shows a ${visibility} gem to its owner, at its true point, and to nobody else`, async () => {
        for (const sensitivity_level of ["public", "protected"]) {
          useWorld([gem({ visibility, sensitivity_level })]);
          assert.deepEqual(await shown(door, "viewer", WIDE()), [], sensitivity_level);
          const own = await shown(door, "owner", { ...EXACT, radiusKm: Math.max(0.1, door.minRadiusKm) });
          assert.equal(own.length, 1, sensitivity_level);
          assert.ok(JSON.stringify(own).includes(String(EXACT.lat)), "the owner sees the true point");
        }
      });
    }

    it("does not let other people's private gems use up the row limit", async () => {
      const hidden = Array.from({ length: 400 }, (_, n) => gem({ id: id(1000 + n), visibility: n % 2 ? "private" : "circle_only" }));
      useWorld([...hidden, gem()]);
      assert.equal((await shown(door, "viewer", WIDE())).length, 1, "the public gem behind them is still found");
    });

    it("leaves out a gem in either direction of a block", async () => {
      for (const block of [
        { id: id(9001), blocker_id: VIEWER, blocked_id: OWNER },
        { id: id(9002), blocker_id: OWNER, blocked_id: VIEWER },
      ]) {
        useWorld([gem()], { blocks: [block] });
        assert.deepEqual(await shown(door, "viewer", WIDE()), [], `blocker ${block.blocker_id}`);
        assert.equal((await shown(door, "owner", WIDE())).length, 1, "the owner still has their own gem");
      }
    });

    it("answers an unreadable block list with a refusal, before any gem is ranked", async () => {
      world.unreadable.add("blocks");
      door.refused(await door.ask("viewer", WIDE()));
      assert.ok(!world.readsOf.includes("hidden_gems"), "no gem was read");
    });

    if (!door.byPlace) {
      it("keeps a protected and an approximate gem in the list, without the exact point", async () => {
        useWorld([gem({ sensitivity_level: "protected" }), gem({ id: id(101), sensitivity_level: "approximate" })]);
        const gems = await shown(door, "viewer", WIDE());
        assert.deepEqual(gems.map((g) => g.id).sort(), [id(100), id(101)]);
        holdsNoExactPoint(gems, door.name);
      });
      return;
    }

    const small = Math.max(0.1, door.minRadiusKm);

    it("finds a protected gem nowhere: not at its exact point, not at its approximate point, not in a wide circle", async () => {
      useWorld([gem({ sensitivity_level: "protected" })]);
      for (const at of [{ ...EXACT, radiusKm: small }, { ...APPROX, radiusKm: small }, WIDE()]) {
        assert.deepEqual(await shown(door, "viewer", at), [], JSON.stringify(at));
      }
      assert.equal((await shown(door, "owner", { ...EXACT, radiusKm: small })).length, 1, "its owner finds it");
    });

    for (const level of ["approximate", "reveal_after_save", "reveal_after_acceptance"]) {
      it(`finds a gem that is ${level} at its approximate point only`, async () => {
        useWorld([gem({ sensitivity_level: level })]);
        assert.deepEqual(await shown(door, "viewer", { ...EXACT, radiusKm: small }), [], "at the exact point");
        const there = await shown(door, "viewer", { ...APPROX, radiusKm: small });
        assert.equal(there.length, 1, "at the approximate point");
        holdsNoExactPoint([...there, ...(await shown(door, "viewer", WIDE()))], door.name);
      });
    }

    it("finds a reveal_after_save gem at its exact point once this viewer has saved it", async () => {
      useWorld([gem({ sensitivity_level: "reveal_after_save" })], {
        hidden_gem_saves: [{ gem_id: id(100), user_id: VIEWER, saved_at: "2026-10-02T00:00:00Z" }],
      });
      assert.equal((await shown(door, "viewer", { ...EXACT, radiusKm: small })).length, 1);
    });

    it("an approximate gem that has no approximate point is nowhere, for everybody but its owner", async () => {
      useWorld([gem({ sensitivity_level: "approximate", approx_latitude: null, approx_longitude: null })]);
      assert.deepEqual(await shown(door, "viewer", WIDE()), []);
      assert.equal((await shown(door, "owner", WIDE())).length, 1);
    });

    it("protected gems inside the box do not use up the row limit", async () => {
      // Otherwise a public gem that disappears tells that enough hidden ones are here.
      const hidden = Array.from({ length: 400 }, (_, n) => gem({ id: id(1000 + n), sensitivity_level: "protected" }));
      useWorld([...hidden, gem()]);
      assert.equal((await shown(door, "viewer", WIDE())).length, 1);
    });
  });
}

// ── distance and order ────────────────────────────────────────────────────────

describe("distance and order come from the point the viewer may see", () => {
  /** Same in every respect the viewer may know. `far` is really 9 km away, `near` 0 km. */
  const near = gem({ id: id(201), sensitivity_level: "approximate" });
  const far = gem({ id: id(202), sensitivity_level: "approximate", latitude: EXACT.lat + 0.08 });

  it("two gems with the same approximate point have the same distance, score and place in line", async () => {
    for (const gems of [[near, far], [far, near]]) {
      useWorld(gems);
      const ranked = await discoverGems(clientFor(world), { viewerId: VIEWER, userLat: EXACT.lat, userLng: EXACT.lng });
      assert.deepEqual(ranked.map((r) => r.gem.id), gems.map((g) => g.id), "the order is the database's: nothing told them apart");
      assert.equal(ranked[0]!.score, ranked[1]!.score);
      assert.equal(ranked[0]!.distanceKm, ranked[1]!.distanceKm);
      const listed = await shown(DOORS[1]!, "viewer", WIDE());
      assert.deepEqual(listed.map((g) => g.id), gems.map((g) => g.id));
      assert.equal(listed[0].distanceKm, listed[1].distanceKm);
    }
  });

  it("a protected gem has no distance and gets nothing for being near, but stays in a list that asks for no place", async () => {
    useWorld([gem({ id: id(203), sensitivity_level: "protected" })]);
    const asked = await discoverGems(clientFor(world), { viewerId: VIEWER, userLat: EXACT.lat, userLng: EXACT.lng });
    const plain = await discoverGems(clientFor(world), { viewerId: VIEWER });
    assert.equal(asked.length, 1);
    assert.equal(asked[0]!.distanceKm, null);
    assert.ok(Math.abs(asked[0]!.score - plain[0]!.score) < 1e-6, "the same score as without a position");
  });

  it("public gems are still ranked nearest first, by their true point", async () => {
    useWorld([gem({ id: id(204), latitude: EXACT.lat + 0.08 }), gem({ id: id(205) })]);
    const listed = await shown(DOORS[1]!, "viewer", WIDE());
    assert.deepEqual(listed.map((g) => g.id), [id(205), id(204)]);
    assert.equal(listed[0].distanceKm, 0);
  });

  it("a caller who names no viewer gets public gems only", async () => {
    useWorld([gem(), gem({ id: id(206), visibility: "private" })]);
    assert.deepEqual((await discoverGems(clientFor(world), {})).map((r) => r.gem.id), [id(100)]);
  });
});

// ── the doors for one gem ─────────────────────────────────────────────────────

describe("one gem by its id", () => {
  const G = `/hidden-gems/${id(100)}`;

  for (const visibility of ["private", "circle_only"]) {
    it(`a ${visibility} gem is not found by anybody but its owner, at the detail, save and check-in doors`, async () => {
      useWorld([gem({ visibility, sensitivity_level: "reveal_after_save" })]);
      assert.equal((await call("viewer", G)).status, 404);
      assert.equal((await call("viewer", `${G}/save`, { method: "POST", body: {} })).status, 404, "a save would reveal its place");
      const checkIn = await call("viewer", `${G}/verify-visit`, { method: "POST", body: { latitude: EXACT.lat, longitude: EXACT.lng } });
      assert.equal(checkIn.body.distanceM ?? null, null);
      assert.notEqual(checkIn.body.withinRange, true);
      assert.equal((await call("owner", G)).status, 200);
    });
  }

  it("a blocked pair does not open each other's gem, and an unreadable block list is a retryable refusal", async () => {
    useWorld([gem()], { blocks: [{ id: id(9001), blocker_id: OWNER, blocked_id: VIEWER }] });
    assert.equal((await call("viewer", G)).status, 404);
    useWorld([gem()]);
    world.unreadable.add("blocks");
    refusedAsRetryable(await call("viewer", G));
  });

  it("CONTROL: a check-in at a public gem is measured, and a save of one is accepted", async () => {
    useWorld([gem()]);
    const { body } = await call("viewer", `${G}/verify-visit`, { method: "POST", body: { latitude: EXACT.lat, longitude: EXACT.lng } });
    assert.equal(body.withinRange, true, JSON.stringify(body));
    assert.equal(body.distanceM, 0);
    assert.notEqual((await call("viewer", `${G}/save`, { method: "POST", body: {} })).status, 404);
  });

  for (const level of ["protected", "approximate"]) {
    it(`a check-in does not measure the distance to a gem that is ${level}`, async () => {
      useWorld([gem({ sensitivity_level: level })]);
      const answers = [];
      for (const at of [EXACT, APPROX, { lat: 10, lng: 100 }]) {
        const { status, body } = await call("viewer", `${G}/verify-visit`, { method: "POST", body: { latitude: at.lat, longitude: at.lng } });
        answers.push({ status, withinRange: body.withinRange, distanceM: body.distanceM ?? null });
      }
      assert.equal(answers[0]!.distanceM, null);
      assert.notEqual(answers[0]!.withinRange, true);
      assert.deepEqual(answers[0], answers[1], "standing on it answers what standing elsewhere does");
      assert.deepEqual(answers[0], answers[2]);
    });
  }
});

// ── "this gem may already exist" ──────────────────────────────────────────────

describe("the duplicate check of a new gem", () => {
  const typed = { name: "Quiet cove", city: "Da Nang", country: "Vietnam", category: "nature", lat: EXACT.lat, lng: EXACT.lng };
  const scan = async (rows: Row[], viewerId: string, at = EXACT) => {
    useWorld(rows);
    const result = await scanDuplicateGems(clientFor(world), { ...typed, lat: at.lat, lng: at.lng }, { viewerId });
    assert.ok(result.ok, "the gems were read");
    return result.matches;
  };

  it("does not tell of somebody else's private gem, and does tell its owner", async () => {
    const rows = [gem({ visibility: "private" })];
    assert.deepEqual(await scan(rows, VIEWER), []);
    assert.equal((await scan(rows, OWNER)).length, 1);
    assert.equal((await scan([gem()], VIEWER)).length, 1, "CONTROL: a public one is told of");
  });

  it("answers the same for a protected gem wherever the typed point is", async () => {
    const rows = [gem({ sensitivity_level: "protected" })];
    const here = await scan(rows, VIEWER, EXACT);
    const elsewhere = await scan(rows, VIEWER, { lat: EXACT.lat + 0.5, lng: EXACT.lng });
    assert.deepEqual(here, elsewhere);
  });
});

// ── the linked place is the exact point under another name ────────────────────

describe("the linked place and the neighbourhood", () => {
  const PLACE = id(700);
  const G = `/hidden-gems/${id(100)}`;
  const TRIP = id(800);
  const place = { id: PLACE, moderation_status: "visible", merged_into_place_id: null };
  const linked = (over: Row = {}) => gem({ canonical_place_id: PLACE, roam_gem_place_key: PLACE, neighborhood: "Son Tra", ...over });
  const show = (row: Row, over: Record<string, Row[]> = {}) => useWorld([row], {
    places: [place],
    trips: [{ id: TRIP, owner_id: VIEWER, status: "active" }],
    trip_members: [{ trip_id: TRIP, user_id: VIEWER, role: "member", status: "accepted" }],
    ...over,
  });
  const WIDE = { ...APPROX, radiusKm: 30 };
  const nowhereIn = (body: unknown, what: string) => assert.ok(!JSON.stringify(body).includes(PLACE), `${what} names the place`);

  for (const level of ["approximate", "protected", "reveal_after_save", "reveal_after_acceptance"]) {
    it(`a gem that is ${level} does not name its place at any door`, async () => {
      show(linked({ sensitivity_level: level }));
      for (const door of DOORS) nowhereIn((await door.ask("viewer", WIDE)).body, door.name);
      const detail = await call("viewer", G);
      assert.equal(detail.status, 200);
      assert.equal(detail.body.gem.canonical_place_id, null);
      nowhereIn(detail.body, "the detail");
      const bySubmitter = await call("viewer", `/hidden-gems?submittedBy=${OWNER}`);
      assert.equal(bySubmitter.body.gems.length, 1);
      nowhereIn(bySubmitter.body, "the submitter's list");
      nowhereIn((await call("viewer", `/hidden-gems/trip-city/${TRIP}`)).body, "the trip's city list");
    });
  }

  it("names it with the exact point: a public gem, one's own, and one saved to reveal it", async () => {
    const placeAt = async (who: string) => (await call(who, G)).body.gem.canonical_place_id;
    show(linked());
    assert.equal(await placeAt("viewer"), PLACE);
    show(linked({ sensitivity_level: "protected" }));
    assert.equal(await placeAt("owner"), PLACE);
    show(linked({ sensitivity_level: "reveal_after_save" }), { hidden_gem_saves: [{ gem_id: id(100), user_id: VIEWER, saved_at: "2026-10-02T00:00:00Z" }] });
    assert.equal(await placeAt("viewer"), PLACE);
  });

  it("a protected gem shows its name and city but not its neighbourhood, and the filter does not tell it either", async () => {
    show(linked({ sensitivity_level: "protected" }));
    const { gem: shown } = (await call("viewer", G)).body;
    assert.deepEqual([shown.name, shown.city, shown.neighborhood], ["Quiet cove", "Da Nang", null]);
    const inSonTra = async (who: string) => (await call(who, "/hidden-gems?city=Da%20Nang&neighborhood=Son%20Tra")).body.gems.length;
    assert.equal(await inSonTra("viewer"), 0);
    assert.equal(await inSonTra("owner"), 1);
    assert.equal((await call("owner", G)).body.gem.neighborhood, "Son Tra");
  });

  it("CONTROL: an approximate gem keeps its neighbourhood and is found by it", async () => {
    show(linked({ sensitivity_level: "approximate" }));
    assert.equal((await call("viewer", G)).body.gem.neighborhood, "Son Tra");
    assert.equal((await call("viewer", "/hidden-gems?city=Da%20Nang&neighborhood=Son%20Tra")).body.gems.length, 1);
  });
});

// ── CB102: "Trip Members Only" ────────────────────────────────────────────────

describe("a gem for accepted trip members, and a trip somebody made themself", () => {
  const G = `/hidden-gems/${id(100)}`;
  const TRIP = id(800);
  const seat = (user_id: string, over: Row = {}) => ({ trip_id: TRIP, user_id, role: "member", status: "accepted", ...over });
  const link = (over: Row = {}) => ({ id: id(810), trip_id: TRIP, source_type: "hidden_gem", source_id: id(100), creator_id: VIEWER, removed_at: null, location_is_private: true, privacy_scope: "crew", ...over });
  const show = (members: Row[], items: Row[]) => useWorld([gem({ sensitivity_level: "reveal_after_acceptance" })], {
    trips: [{ id: TRIP, owner_id: VIEWER, status: "active", destination_city: "Da Nang" }], trip_members: members, trip_plan_items: items,
  });
  /** Every door that takes a trip: the detail, the two lists, the check-in, and the plan, which copies coordinates. */
  async function asked(): Promise<{ exact: boolean; texts: string }> {
    const answers = [
      await call("viewer", `${G}?tripId=${TRIP}`),
      await call("viewer", `/hidden-gems?tripId=${TRIP}`),
      await call("viewer", `/hidden-gems/trip-city/${TRIP}`),
    ];
    const visit = await call("viewer", `${G}/verify-visit`, { method: "POST", body: { latitude: EXACT.lat, longitude: EXACT.lng, tripId: TRIP } });
    const texts = JSON.stringify(answers.map((a) => a.body));
    const exact = texts.includes(String(EXACT.lat));
    assert.equal(visit.body.withinRange === true, exact, `the check-in: ${JSON.stringify(visit.body)}`);
    if (!exact) assert.equal(visit.body.distanceM ?? null, null);
    return { exact, texts };
  }

  it("a stranger's own trip, with the gem put into it by the stranger, opens nothing", async () => {
    show([seat(VIEWER, { role: "owner" })], []);
    const added = await call("viewer", `${G}/plan`, { method: "POST", body: { tripId: TRIP } });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    const stored = world.tables.trip_plan_items!;
    assert.deepEqual([stored.length, stored[0]!.creator_id, stored[0]!.lat], [1, VIEWER, null]);
    Object.assign(stored[0]!, { location_is_private: true, privacy_scope: "crew" }); // the columns' defaults
    assert.equal((await asked()).exact, false);
  });

  it("inviting the submitter does not help until they accept; when they leave it is closed again", async () => {
    const mine = seat(VIEWER, { role: "owner" });
    show([mine, seat(OWNER, { role: "invited", status: "invited" })], [link()]);
    assert.equal((await asked()).exact, false, "invited");
    show([mine, seat(OWNER)], [link()]);
    assert.equal((await asked()).exact, true, "accepted");
    show([mine, seat(OWNER, { status: "left" })], [link()]);
    assert.equal((await asked()).exact, false, "left");
  });

  it("a gem the submitter attached themself is shown to the crew that may see the plan", async () => {
    show([seat(VIEWER), seat(OWNER)], [link({ creator_id: OWNER, location_is_private: false })]);
    assert.equal((await asked()).exact, true);
  });

  it("a plan item that was taken out opens nothing, and its gem is not in the trip's list", async () => {
    show([seat(VIEWER), seat(OWNER)], [link({ removed_at: "2026-10-05T00:00:00Z" })]);
    assert.equal((await asked()).exact, false);
    assert.deepEqual((await call("viewer", `/hidden-gems?tripId=${TRIP}`)).body.gems, []);
  });

  it("who is not on the trip, was only invited to it or has left it gets nothing from it", async () => {
    for (const mine of [[], [seat(VIEWER, { role: "invited", status: "invited" })], [seat(VIEWER, { status: "left" })]]) {
      show([seat(OWNER, { role: "owner" }), ...mine], [link({ creator_id: OWNER, location_is_private: false })]);
      world.tables.trips![0]!.owner_id = OWNER;
      const detail = await call("viewer", `${G}?tripId=${TRIP}`);
      assert.equal(detail.status, 200);
      holdsNoExactPoint([detail.body], "the detail");
    }
  });

  it("a trip whose people cannot be read opens nothing", async () => {
    show([seat(VIEWER), seat(OWNER)], [link()]);
    world.unreadable.add("trip_members");
    holdsNoExactPoint([(await call("viewer", `${G}?tripId=${TRIP}`)).body], "the detail");
  });
});

// ── CB103: a gem that is not active is its submitter's ────────────────────────

describe("a gem moderation has taken out", () => {
  const G = `/hidden-gems/${id(100)}`;
  const TRIP = id(800);
  const saved = [VIEWER, OWNER].map((user_id) => ({ gem_id: id(100), user_id, saved_at: "2026-10-02T00:00:00Z" }));
  const trip = { trips: [{ id: TRIP, owner_id: VIEWER, status: "active" }], trip_members: [{ trip_id: TRIP, user_id: VIEWER, role: "owner", status: "accepted" }], trip_plan_items: [] };
  const savedBy = async (who: string) => (await call(who, "/hidden-gems/saved")).body.gems.map((g: Row) => g.id);

  for (const status of ["hidden", "merged", "pending"]) {
    it(`${status}: is in nobody's saved list but its submitter's`, async () => {
      useWorld([gem({ status })], { hidden_gem_saves: saved });
      assert.deepEqual(await savedBy("viewer"), []);
      assert.deepEqual(await savedBy("owner"), [id(100)]);
    });

    it(`${status}: cannot be saved, planned, contributed to or visited by others, and nothing is written`, async () => {
      useWorld([gem({ status })], trip);
      for (const [path, body] of [["save", {}], ["plan", { tripId: TRIP }], ["contribute", { contributionType: "still_worth_it" }], ["verify-visit", { latitude: EXACT.lat, longitude: EXACT.lng }]] as const) {
        assert.equal((await call("viewer", `${G}/${path}`, { method: "POST", body })).status, 404, path);
      }
      for (const table of ["hidden_gem_saves", "trip_plan_items", "hidden_gem_contributions", "hidden_gem_visits"]) {
        assert.deepEqual(world.tables[table] ?? [], [], table);
      }
    });

    it(`${status}: its submitter does not post it to a chat either`, async () => {
      useWorld([gem({ status })], {
        message_threads: [{ id: id(850), thread_type: "group", status: "active", is_e2ee: false }],
        message_thread_members: [{ thread_id: id(850), user_id: OWNER, role: "member", left_at: null }],
      });
      const share = () => call("owner", `${G}/share-telegraph`, { method: "POST", body: { threadId: id(850) } });
      const refused = await share();
      assert.equal(refused.status, 403, JSON.stringify(refused.body));
      assert.deepEqual(world.tables.messages ?? [], []);
      world.tables.hidden_gems![0]!.status = "active";
      assert.equal((await share()).status, 200, "CONTROL: the published gem is shared");
      assert.equal(world.tables.messages!.length, 1);
    });
  }

  it("CONTROL: an active gem is listed, saved and planned", async () => {
    useWorld([gem()], trip);
    assert.equal((await call("viewer", `${G}/save`, { method: "POST", body: {} })).status, 200);
    assert.deepEqual(await savedBy("viewer"), [id(100)]);
    assert.equal((await call("viewer", `${G}/plan`, { method: "POST", body: { tripId: TRIP } })).status, 201);
    assert.equal(world.tables.trip_plan_items!.length, 1);
  });

  it("forty newer saves of gems that are gone do not push an active one out of the list", async () => {
    const gone = Array.from({ length: 40 }, (_, i) => gem({ id: id(300 + i), status: "hidden" }));
    useWorld([gem(), ...gone], {
      hidden_gem_saves: [saved[0]!, ...gone.map((g) => ({ gem_id: g.id, user_id: VIEWER, saved_at: "2026-10-09T00:00:00Z" }))],
    });
    assert.deepEqual(await savedBy("viewer"), [id(100)]);
  });
});

// ── CB104: the card in a chat asks the block list ─────────────────────────────

describe("a gem's card in a Telegraph chat", () => {
  const card = async () => (await resolveShareProjections(clientFor(world), VIEWER, id(850), [{ objectType: "HIDDEN_GEM", objectId: id(100) }]))[0] as any;
  const refused = async (reason: string) => {
    const answer = await card();
    assert.deepEqual([answer.available, answer.projection], [false, null], JSON.stringify(answer));
    assert.equal(answer.reason, reason, JSON.stringify(answer));
    assert.ok(!/Quiet cove|Da Nang/.test(JSON.stringify(answer)));
  };

  for (const [name, pair] of [["who blocked the submitter", [VIEWER, OWNER]], ["whom the submitter blocked", [OWNER, VIEWER]]] as const) {
    it(`is unavailable to somebody ${name}, whatever became of the gem`, async () => {
      for (const over of [{}, { status: "hidden" }, { merged_into: id(101) }]) {
        useWorld([gem(over)], { blocks: [{ id: id(9001), blocker_id: pair[0], blocked_id: pair[1] }] });
        await refused("unauthorized");
      }
    });
  }
  it("is not known when the block list cannot be read", async () => {
    useWorld([gem()]);
    world.unreadable.add("blocks");
    await refused("unknown");
  });
  it("CONTROL: it is live for everybody else, and for a gem without a submitter", async () => {
    useWorld([gem()], { blocks: [{ id: id(9001), blocker_id: OWNER, blocked_id: id(4) }] });
    assert.match(JSON.stringify(await card()), /Quiet cove/);
    useWorld([gem({ submitted_by: null })]);
    world.unreadable.add("blocks");
    assert.match(JSON.stringify(await card()), /Quiet cove/);
  });
});

// ── CB105: the level an administrator set ─────────────────────────────────────

describe("a sensitivity level set by an administrator", () => {
  const G = `/hidden-gems/${id(100)}`;
  const mark = (sensitivityLevel: string) => call("admin", `/admin/hidden-gems/${id(100)}/sensitive`, { method: "POST", body: { sensitivityLevel } });
  const edit = (body: Row) => call("owner", G, { method: "PATCH", body });
  const level = () => world.tables.hidden_gems![0]!.sensitivity_level;
  const nearIt = async () => (await shown(DOORS[1]!, "viewer", { ...EXACT, radiusKm: 1 })).length;

  for (const installed of [false, true]) {
    describe(installed ? "with the draft installed" : "without the draft", () => {
      const start = (over: Row = {}) => {
        useWorld([gem(over)]);
        if (installed) world.absent.delete("hidden_gem_admin_levels");
      };

      it("is not undone by the submitter, and nothing of that edit is stored", async () => {
        start();
        assert.equal(await nearIt(), 1);
        assert.equal((await mark("protected")).status, 200);
        assert.equal(await nearIt(), 0);
        for (const wanted of ["public", "reveal_after_save", "reveal_after_acceptance", "approximate"]) {
          const answer = await edit({ sensitivityLevel: wanted, name: "Renamed" });
          assert.deepEqual([answer.status, answer.body.error], [403, "forbidden"], wanted);
        }
        assert.deepEqual([level(), world.tables.hidden_gems![0]!.name], ["protected", "Quiet cove"]);
        assert.equal(await nearIt(), 0);
      });

      it("may be made stricter, and what the submitter added may be taken back to it but not past it", async () => {
        start();
        await mark("approximate");
        assert.equal((await edit({ sensitivityLevel: "protected" })).status, 200);
        assert.equal((await edit({ sensitivityLevel: "reveal_after_save" })).status, 403, "everybody who saves would get the exact point");
        assert.equal((await edit({ sensitivityLevel: "approximate" })).status, 200);
        assert.equal(level(), "approximate");
      });

      it("follows the administrator's last word", async () => {
        start();
        await mark("protected");
        await new Promise((r) => setTimeout(r, 5)); // the records are ordered by their time
        await mark("public");
        assert.equal((await edit({ sensitivityLevel: "approximate" })).status, 200);
        assert.equal((await edit({ sensitivityLevel: "public" })).status, 200);
      });

      it("the rest of the gem stays the submitter's to edit, also with the level sent along unchanged", async () => {
        start();
        await mark("protected");
        assert.equal((await edit({ name: "Renamed", sensitivityLevel: "protected" })).status, 200);
        assert.equal((await edit({ description: "Go early" })).status, 200);
        assert.equal(world.tables.hidden_gems![0]!.name, "Renamed");
      });

      it("an unreadable record refuses a level that shows more, and is no obstacle to one that shows less", async () => {
        start({ sensitivity_level: "approximate" });
        world.unreadable.add(installed ? "hidden_gem_admin_levels" : "moderation_actions");
        const answer = await edit({ sensitivityLevel: "public" });
        assert.deepEqual([answer.status, answer.body.error, level()], [503, "degraded_unavailable", "approximate"]);
        assert.equal((await edit({ sensitivityLevel: "protected" })).status, 200);
      });

      it("a mark that cannot be recorded is not made", async () => {
        start();
        world.unreadable.add("moderation_actions");
        assert.notEqual((await mark("protected")).status, 200);
        assert.equal(level(), "public");
      });
    });
  }

  it("CONTROL: a level the submitter chose stays theirs, and another gem's mark does not count", async () => {
    useWorld([gem({ sensitivity_level: "protected" }), gem({ id: id(101) })]);
    assert.equal((await call("admin", `/admin/hidden-gems/${id(101)}/sensitive`, { method: "POST", body: { sensitivityLevel: "protected" } })).status, 200);
    assert.equal((await edit({ sensitivityLevel: "public" })).status, 200);
    assert.equal(level(), "public");
  });

  it("a mark made while the submitter's edit is on its way is not overwritten by it", async () => {
    useWorld([gem({ sensitivity_level: "approximate" })]);
    // The administrator decides just before the submitter's write reaches the database.
    const real = clientFor(world);
    const late = { ...real, from: (table: string) => {
      const q = real.from(table);
      const update = q.update;
      if (table === "hidden_gems") q.update = (patch: Row) => { world.tables.hidden_gems![0]!.sensitivity_level = "protected"; return update(patch); };
      return q;
    } };
    _setTestServiceClient(late);
    const answer = await edit({ sensitivityLevel: "public" });
    assert.deepEqual([answer.status, answer.body.error, level()], [409, "conflict", "protected"]);
  });

  it("the draft and its rollback say the same as the server", () => {
    const sql = (name: string) => readFileSync(new URL(`./db/fixtures/${name}.sql`, import.meta.url), "utf8");
    const draft = sql("hiddenGemAdminLevelProposal");
    const order = `ARRAY[${LEVELS_BY_STRICTNESS.map((l) => `'${l}'`).join(", ")}]::public.hidden_gem_sensitivity[]`;
    assert.equal(draft.split(order).length - 1, 1, "one list, in the server's order");
    assert.match(draft, /action_type = 'gem_sensitivity_set'/);
    assert.match(draft, /RAISE EXCEPTION 'hidden_gem_admin_level/);
    for (const made of draft.matchAll(/CREATE (TABLE|FUNCTION|TRIGGER) ([\w.]+)/g)) {
      assert.match(sql("hiddenGemAdminLevelRollbackProposal"), new RegExp(`DROP ${made[1]} (IF EXISTS )?${made[2]!.replace(".", "\\.")}`));
    }
  });
});

// ── CB106, CB107: what an administrator sees ──────────────────────────────────

describe("an administrator at the detail door", () => {
  const G = `/hidden-gems/${id(100)}`;

  for (const [name, pair] of [["blocked the administrator", [OWNER, ADMIN]], ["was blocked by the administrator", [ADMIN, OWNER]]] as const) {
    it(`opens the gem of somebody who ${name}`, async () => {
      useWorld([gem()], { blocks: [{ id: id(9001), blocker_id: pair[0], blocked_id: pair[1] }] });
      const answer = await call("admin", G);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      assert.equal(answer.body.gem.name, "Quiet cove");
    });
  }

  it("who is none gets 404 in the same place, and an unreadable role is an outage", async () => {
    const blocks = [{ id: id(9001), blocker_id: OWNER, blocked_id: VIEWER }, { id: id(9002), blocker_id: OWNER, blocked_id: ADMIN }];
    useWorld([gem()], { blocks });
    assert.equal((await call("viewer", G)).status, 404);
    // The sign-in check reads the account from the same table, so only the read of the role fails.
    const real = clientFor(world);
    _setTestServiceClient({ ...real, from: (table: string) => {
      const q = real.from(table);
      const select = q.select;
      if (table === "profiles") q.select = (columns: string) => (/\brole\b/.test(columns) ? { eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: "unreadable" } }) }) } : select(columns));
      return q;
    } });
    assert.equal((await call("admin", G)).status, 503);
  });

  it("reads the neighbourhood of a protected gem that is under review; at an ordinary look nobody but the owner does", async () => {
    useWorld([gem({ sensitivity_level: "protected", status: "pending", neighborhood: "Son Tra" })]);
    const { gem: reviewed } = (await call("admin", G)).body;
    assert.deepEqual([reviewed.neighborhood, reviewed.lat, reviewed.lng], ["Son Tra", null, null]);
    useWorld([gem({ sensitivity_level: "protected", neighborhood: "Son Tra" })]);
    assert.equal((await call("viewer", G)).body.gem.neighborhood, null);
  });
});

// ── CB108: many saves ─────────────────────────────────────────────────────────

describe("a gem saved long ago, by somebody who has saved many since", () => {
  const revealed = gem({ sensitivity_level: "reveal_after_save", approx_latitude: null, approx_longitude: null });
  const save = (gem_id: string, saved_at: string) => ({ gem_id, user_id: VIEWER, saved_at });
  const elsewhere = { latitude: 48.85, longitude: 2.35, approx_latitude: 48.85, approx_longitude: 2.35 };

  // Gems at the same place that are in no answer themselves, so only what they do to the limit is seen.
  for (const [name, over] of [["protected gems there", { sensitivity_level: "protected" }], ["Save to Reveal gems far away", { ...elsewhere, sensitivity_level: "reveal_after_save" }], ["Save to Reveal gems there that are gone", { sensitivity_level: "reveal_after_save", status: "hidden" }]] as const) {
    for (const door of DOORS.filter((d) => d.byPlace)) {
      it(`${door.name}: a hundred newer saves of ${name} do not hide it`, async () => {
        const others = Array.from({ length: 100 }, (_, i) => gem({ id: id(300 + i), ...over }));
        useWorld([revealed, ...others], {
          hidden_gem_saves: [save(id(100), "2026-01-01T00:00:00Z"), ...others.map((g) => save(g.id, "2026-10-09T00:00:00Z"))],
        });
        const found = await shown(door, "viewer", { ...EXACT, radiusKm: door.minRadiusKm });
        assert.equal(found.length, 1);
        assert.deepEqual(await shown(door, "owner", { lat: 10, lng: 100, radiusKm: door.minRadiusKm }), [], "CONTROL: nothing is elsewhere");
      });
    }
  }
});

// ── CB110: the date line and the poles ────────────────────────────────────────

describe("a radius that crosses the date line or reaches a pole", () => {
  const near = async (at: { lat: number; lng: number }, radiusKm: number) => (await call("viewer", `/hidden-gems/nearby?lat=${at.lat}&lng=${at.lng}&radiusKm=${radiusKm}`)).body.gems;
  const at = (latitude: number, longitude: number, over: Row = {}) => gem({ latitude, longitude, approx_latitude: latitude, approx_longitude: longitude, ...over });

  for (const level of ["public", "approximate"]) {
    for (const [here, there] of [[179.99, -179.99], [-179.99, 179.99]] as const) {
      it(`${level}: from ${here} finds the gem at ${there}, about two kilometres away`, async () => {
        useWorld([at(-16.8, there, { sensitivity_level: level }), at(-16.8, 0, { id: id(101) }), at(-16.8, there > 0 ? 179.5 : -179.5, { id: id(102) })]);
        const gems = await near({ lat: -16.8, lng: here }, 5);
        assert.deepEqual(gems.map((g: Row) => g.id), [id(100)]);
        assert.ok(Math.abs(gems[0].distanceKm - 2.13) < 0.05, String(gems[0].distanceKm));
      });
    }
  }

  it("near a pole a few degrees of longitude, or half the globe, are inside the circle", async () => {
    useWorld([at(85, 10)]);
    assert.equal((await near({ lat: 85, lng: 0 }, 100)).length, 1, "97 km away");
    assert.equal((await near({ lat: 85, lng: 0 }, 90)).length, 0);
    useWorld([at(89.7, -90)]);
    assert.equal((await near({ lat: 89.7, lng: 90 }, 70)).length, 1, "on the other side of the pole");
  });

  it("the media feed's Near Me finds it too", async () => {
    const PLACE = id(700);
    const flags = ["MEDIA_VIEW_MODE_HIDDEN_GEMS_ENABLED", "MEDIA_HIDDEN_GEMS_NEARBY_ENABLED"].map((flag) => ({ flag, enabled: true }));
    const feed = async (lat: number, lng: number) => {
      useWorld([at(-16.8, -179.99, { canonical_place_id: PLACE })], { feature_flags: flags, places: [{ id: PLACE, moderation_status: "visible", merged_into_place_id: null }] });
      const answer = await call("viewer", "/media/gems-feed?areaMode=near_me", { headers: { "x-user-lat": String(lat), "x-user-lng": String(lng) } });
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      return JSON.stringify(answer.body).includes(id(100));
    };
    assert.equal(await feed(-16.8, 179.99), true);
    assert.equal(await feed(-16.8, -179.98), true, "CONTROL: from its own side");
    assert.equal(await feed(-16.8, 0), false, "CONTROL: not from the other end of the world");
  });
});

// ── CB109: sent from the app, found by others ─────────────────────────────────

describe("a gem sent with its exact point only, as the app does", () => {
  const SENT = { lat: 16.06123, lng: 108.21567 }; // unlike EXACT, not the beginning of any other number here
  for (const level of ["approximate", "reveal_after_save", "reveal_after_acceptance"]) {
    it(`${level}: others find it nearby, without the exact point`, async () => {
      useWorld([]);
      await submitGem(clientFor(world), { name: "Quiet cove", category: "nature", city: "Da Nang", latitude: SENT.lat, longitude: SENT.lng, sensitivityLevel: level, submittedBy: OWNER });
      const stored = world.tables.hidden_gems![0]!;
      Object.assign(stored, { status: "active", visibility: "public" }); // approved; "public" is the column's default
      assert.notDeepEqual([stored.approx_latitude, stored.approx_longitude], [SENT.lat, SENT.lng]);
      for (const door of DOORS.filter((d) => d.byPlace)) {
        const found = await shown(door, "viewer", WIDE());
        assert.equal(found.length, 1, door.name);
        assert.ok(!/16\.06123|108\.21567/.test(JSON.stringify(found)), door.name);
      }
    });
  }
});
