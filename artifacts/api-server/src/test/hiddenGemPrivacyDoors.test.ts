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
 * limit, is measured and not assumed.
 *
 * Run: node --import tsx/esm --test src/test/hiddenGemPrivacyDoors.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { scanDuplicateGems } from "../lib/inputAssistance/duplicateDetection.js";
import hiddenGemsRouter from "../routes/hiddenGems.js";
import mapProjectionRouter, { _clearProtectedZoneCache } from "../routes/mapProjection.js";
import mapSearchRouter from "../routes/mapSearch.js";
import { discoverGems } from "../services/hiddenGems/HiddenGemDiscoveryService.js";

type Row = Record<string, any>;

const id = (n: number) => `10000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const VIEWER = id(1);
const OWNER = id(2);
const TOKENS: Record<string, string> = { viewer: VIEWER, owner: OWNER };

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

interface World { tables: Record<string, Row[]>; unreadable: Set<string>; readsOf: string[] }

function clientFor(world: World): any {
  const from = (table: string) => {
    world.readsOf.push(table);
    let rows = [...(world.tables[table] ?? [])];
    let limit = Infinity;
    const keep = (test: (r: Row) => boolean) => { rows = rows.filter(test); return q; };
    const answer = () =>
      world.unreadable.has(table)
        ? { data: null, error: { message: `${table} is unreadable` }, count: null }
        : { data: rows.slice(0, limit), error: null, count: rows.length };
    const q: any = {
      select: () => q, order: () => q, range: () => q, contains: () => q, overlaps: () => q, abortSignal: () => q,
      insert: () => q, update: () => q, upsert: () => q,
      eq: (c: string, v: any) => keep((r) => r[c] === v),
      neq: (c: string, v: any) => keep((r) => r[c] !== v),
      in: (c: string, vs: any[]) => keep((r) => vs.includes(r[c])),
      not: (c: string, op: string, v: any) => (op === "is" ? keep((r) => r[c] != null) : keep((r) => !String(v).includes(`"${r[c]}"`))),
      is: (c: string, v: any) => keep((r) => (v === null ? r[c] == null : r[c] === v)),
      ilike: (c: string, v: string) => keep((r) => String(r[c] ?? "").toLowerCase() === v.replace(/%/g, "").toLowerCase()),
      gte: (c: string, v: any) => keep((r) => r[c] >= v),
      lte: (c: string, v: any) => keep((r) => r[c] <= v),
      gt: (c: string, v: any) => keep((r) => r[c] > v),
      lt: (c: string, v: any) => keep((r) => r[c] < v),
      or: (text: string) => keep((r) => splitTop(text).some((c) => matches(r, c))),
      limit: (n: number) => { limit = n; return q; },
      maybeSingle: async () => { const a = answer(); return { ...a, data: a.data?.[0] ?? null }; },
      single: async () => { const a = answer(); return { ...a, data: a.data?.[0] ?? null }; },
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
    readsOf: [],
    tables: {
      feature_flags: ["hidden_gems_enabled", "hidden_gem_verification_enabled", "map_search_enabled", "map_projection_enabled"].map((flag) => ({ flag, enabled: true })),
      profiles: [VIEWER, OWNER].map((p) => ({ id: p, account_status: "active" })),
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
  await new Promise<void>((ready) => { server = app.listen(0, "127.0.0.1", () => ready()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
  _setTestServiceClient(null);
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
});

async function call(who: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", authorization: `Bearer ${who}`, connection: "close" },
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
