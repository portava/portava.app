/**
 * Who may see a hidden gem, and where, at every door that lists gems by place.
 *
 * CX2   A gem whose visibility is "Only me" (private) or "My circle"
 *       (circle_only) is shown to its submitter and to nobody else here: this
 *       viewer is in no circle. For the submitter's circle: hiddenGemCircle.test.ts.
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
import { readdirSync, readFileSync } from "node:fs";
import express from "express";

import { globalErrorHandler } from "../lib/errorEnvelope.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { scanDuplicateGems } from "../lib/inputAssistance/duplicateDetection.js";
import adminMediaRouter from "../routes/adminMedia.js";
import contentStampsRouter from "../routes/contentStamps.js";
import hiddenGemsRouter from "../routes/hiddenGems.js";
import mapProjectionRouter, { _clearProtectedZoneCache } from "../routes/mapProjection.js";
import mapSearchRouter from "../routes/mapSearch.js";
import mediaFeedRouter from "../routes/mediaFeed.js";
import planRouter from "../routes/plan.js";
import reviewsRouter from "../routes/reviews.js";
import tripsRouter from "../routes/trips.js";
import { loadRestrictiveGems } from "../lib/mediaLocationVisibility.js";
import { discoverGems } from "../services/hiddenGems/HiddenGemDiscoveryService.js";
import { gemSubmissionId } from "../services/hiddenGems/gemSubmissionReplay.js";
import { submitGem } from "../services/hiddenGems/HiddenGemService.js";
import { recordAdminVerification } from "../services/hiddenGems/HiddenGemVerificationService.js";
import { LEVELS_BY_STRICTNESS } from "../services/hiddenGems/gemAdminLevel.js";
import { buildMyWorldProjection } from "../services/media/MediaProjectionService.js";
import { buildMyWorldMemory } from "../services/media/MyWorldMemoryService.js";
import { resolveShareProjections } from "../services/telegraph/shareables.js";
import { vocabulary } from "./helpers/enumAwareSupabase.js";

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

/** The database's own values for what a writer leaves out. */
const DEFAULTS: Record<string, Row> = { trip_plan_items: { location_is_private: true, privacy_scope: "crew", removed_at: null } };
/** A uuid column finds its row whichever way the id is written. These keep it as text. */
const TEXT_IDS = new Set(["source_id", "entity_id", "metadata->>target_id"]);
const comparable = (column: string, value: any) => (/(^|_)id$/.test(column) && !TEXT_IDS.has(column) && typeof value === "string" ? value.toLowerCase() : value);
/** trip_plan_items_source_uniq: one live item per trip, source and id. */
const heldTwice = (table: string, stored: Row[], added: Row[]) => table === "trip_plan_items" && added.some((a) => stored.some((r) =>
  r.removed_at == null && r.source_id != null && r.trip_id === a.trip_id && r.source_type === a.source_type && r.source_id === a.source_id));

/** Postgres refuses a value that the column's enum does not have, in a filter as in a write. */
function unknownLabel(table: string, values: Row): { code: string; message: string } | null {
  for (const [column, value] of Object.entries(values)) {
    const from = vocabulary().origin.get(`${table}.${column}`) ?? "";
    if (!from.startsWith("enum ")) continue;
    for (const v of [value].flat()) if (typeof v === "string" && !vocabulary().values.get(`${table}.${column}`)!.has(v)) return { code: "22P02", message: `invalid input value for ${from}: "${v}"` };
  }
  return null;
}

interface World { tables: Record<string, Row[]>; unreadable: Set<string>; /** Tables this database does not have. */ absent: Set<string>; readsOf: string[] }
let nextId = 500_000;

function clientFor(world: World): any {
  const from = (table: string) => {
    world.readsOf.push(table);
    let rows = [...(world.tables[table] ?? [])];
    let limit = Infinity;
    let write: (() => void) | null = null;
    let refused: { code: string; message: string } | null = null;
    const orders: Array<{ column: string; up: boolean }> = [];
    const keep = (test: (r: Row) => boolean) => { rows = rows.filter(test); return q; };
    /** `embed.column` is the joined row's, `json->>key` a value inside a json column. */
    const at = (r: Row, c: string) => c.split(/->>|\./).reduce<any>((value, key) => value?.[key], r);
    const add = (added: Row | Row[]) => {
      rows = [added].flat().map((r) => ({ id: id(++nextId), ...DEFAULTS[table], ...r }));
      refused = unknownLabel(table, rows.reduce((all, r) => ({ ...all, ...r }), {}));
      if (heldTwice(table, world.tables[table] ?? [], rows)) refused = { code: "23505", message: "duplicate key value violates unique constraint" };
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
      if (refused) return { data: null, error: refused, count: null };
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
      delete: () => { write = () => { const gone = new Set(rows); world.tables[table] = (world.tables[table] ?? []).filter((r) => !gone.has(r)); }; return q; },
      update: (patch: Row) => { refused = unknownLabel(table, patch); write = () => { for (const r of rows) Object.assign(r, patch); }; return q; },
      eq: (c: string, v: any) => { refused ??= unknownLabel(table, { [c]: v }); return keep((r) => at(r, c) === comparable(c, v)); },
      neq: (c: string, v: any) => keep((r) => r[c] !== v),
      in: (c: string, vs: any[]) => { refused ??= unknownLabel(table, { [c]: vs }); return keep((r) => vs.includes(r[c])); },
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
    rpc: async (name: string, args: Row = {}) => {
      if (name !== "trip_kernel_execute") return { data: [], error: null };
      // Of the kernel's function (migration 2590) only what these doors need: ADD_PLAN stores the actor as the item's creator.
      const { type, trip_id, actor_user_id, payload } = args.p_command;
      assert.equal(type, "ADD_PLAN");
      const { data, error } = await from("trip_plan_items").insert({ ...payload, trip_id, creator_id: actor_user_id }).single();
      return error ? { data: null, error } : { data: { ok: true, version: 2, event_id: id(++nextId), result: data, contract_version: 2 }, error: null };
    },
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
  app.use(tripsRouter);
  app.use(planRouter);
  app.use(reviewsRouter);
  app.use(contentStampsRouter);
  app.use(adminMediaRouter);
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

  for (const door of DOORS.filter((d) => d.byPlace)) {
    it(`${door.name}: who saved a Save to Reveal gem is not told it is near its approximate point`, async () => {
      const there = { ...APPROX, radiusKm: 2 }; // the true point is 4 km away
      const save = { gem_id: id(100), user_id: VIEWER, saved_at: "2026-10-02T00:00:00Z" };
      const gems = [gem({ sensitivity_level: "reveal_after_save" })];
      useWorld(gems, { hidden_gem_saves: [save] });
      assert.deepEqual(await shown(door, "viewer", there), []);
      assert.equal((await shown(door, "viewer", { ...EXACT, radiusKm: 2 })).length, 1, "CONTROL: it is where it is");
      useWorld(gems, { hidden_gem_saves: [{ ...save, user_id: ADMIN }] });
      const others = await shown(door, "viewer", there);
      assert.equal(others.length, 1, "CONTROL: who has not saved it finds it there");
      holdsNoExactPoint(others, door.name);
    });
  }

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

describe("a gem for trip members only, and a trip somebody made themself", () => {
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

  it("the submitter being on the trip opens nothing, however they came to be there", async () => {
    const mine = seat(VIEWER, { role: "owner" });
    for (const theirs of [{ role: "invited", status: "invited" }, {}, { role: "co_host" }, { status: "left" }]) {
      show([mine, seat(OWNER, theirs)], [link()]);
      assert.equal((await asked()).exact, false, JSON.stringify(theirs));
      show([mine, seat(OWNER, theirs)], [link({ location_is_private: false })]);
      assert.equal((await asked()).exact, false, `a plan the whole crew sees, ${JSON.stringify(theirs)}`);
    }
  });

  it("a trip owner who adds the submitter without asking them gets no exact point", async () => {
    show([seat(VIEWER, { role: "owner" })], []);
    assert.equal((await call("viewer", `${G}/plan`, { method: "POST", body: { tripId: TRIP } })).status, 201);
    Object.assign(world.tables.trip_plan_items![0]!, { location_is_private: true, privacy_scope: "crew" });
    const added = await call("viewer", `/trips/${TRIP}/members`, { method: "POST", body: { userId: OWNER, role: "member" } });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    const theirs = world.tables.trip_members!.find((r) => r.user_id === OWNER);
    assert.deepEqual([theirs?.role, theirs?.status ?? "accepted"], ["member", "accepted"], "vacuity guard: they hold a seat they never took");
    assert.equal((await asked()).exact, false);
  });

  it("a gem the submitter attached themself is shown to the crew that may see the plan, also after they left", async () => {
    const attached = link({ creator_id: OWNER, location_is_private: false });
    show([seat(VIEWER), seat(OWNER)], [attached]);
    assert.equal((await asked()).exact, true);
    show([seat(VIEWER), seat(OWNER, { status: "left" })], [attached]);
    assert.equal((await asked()).exact, true, "left");
    show([seat(VIEWER), seat(OWNER)], [{ ...attached, location_is_private: true }]);
    assert.equal((await asked()).exact, true, "the value both gem writers store");
    for (const privacy_scope of ["private", "selected_participants"]) {
      show([seat(VIEWER), seat(OWNER)], [{ ...attached, privacy_scope }]);
      assert.equal((await asked()).exact, false, `a scope its author chose: ${privacy_scope}`);
    }
  });

  it("a plan item that was taken out opens nothing, and its gem is not in the trip's list", async () => {
    show([seat(VIEWER), seat(OWNER)], [link({ creator_id: OWNER, location_is_private: false, removed_at: "2026-10-05T00:00:00Z" })]);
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
    show([seat(VIEWER), seat(OWNER)], [link({ creator_id: OWNER, location_is_private: false })]);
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
        await refused("not_found");
      }
    });
  }
  it("says the same whatever keeps it closed as for an id nobody knows", async () => {
    const said = async (gems: Row[], blocks: Row[] = []) => { useWorld(gems, { blocks }); return JSON.stringify(await card()); };
    const none = await said([]);
    assert.match(none, /"not_found"/);
    for (const over of [{ status: "hidden" }, { status: "pending" }, { merged_into: id(101) }, { visibility: "private" }, { visibility: "circle_only" }, { visibility: "private", moderation_status: "withdrawn" }, { sensitivity_level: "protected" }, { sensitivity_level: "reveal_after_save" }])
      assert.equal(await said([gem(over)]), none, JSON.stringify(over));
    assert.equal(await said([gem()], [{ id: id(9001), blocker_id: OWNER, blocked_id: VIEWER }]), none, "blocked");
    assert.notEqual(await said([gem()]), none, "CONTROL: a gem for everybody has its card");
  });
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

// ── The id in another spelling ─────────────────────────────────────────

describe("a gem's id written in capitals, or without its hyphens", () => {
  const LETTERS = "abcdef01-0000-4000-a000-0000000000ab";
  const SPELLINGS = [LETTERS.toUpperCase(), LETTERS.replace(/-/g, "").toUpperCase()];
  const start = () => useWorld([gem({ id: LETTERS }), gem({ id: id(101) })]);
  const admin = (path: string, body: Row) => call("admin", `/admin/hidden-gems/${path}`, { method: "POST", body });
  const level = () => world.tables.hidden_gems![0]!.sensitivity_level;

  for (const spelling of SPELLINGS) {
    it(`${spelling}: does not lift the level an administrator set`, async () => {
      start();
      assert.equal((await admin(`${LETTERS}/sensitive`, { sensitivityLevel: "protected" })).status, 200);
      const answer = await call("owner", `/hidden-gems/${spelling}`, { method: "PATCH", body: { sensitivityLevel: "public" } });
      assert.deepEqual([answer.status, answer.body.error, level()], [403, "forbidden", "protected"]);
    });

    it(`${spelling}: a level set under it counts as well`, async () => {
      start();
      assert.equal((await admin(`${spelling}/sensitive`, { sensitivityLevel: "protected" })).status, 200);
      assert.equal((await call("owner", `/hidden-gems/${LETTERS}`, { method: "PATCH", body: { sensitivityLevel: "public" } })).status, 403);
      assert.equal(world.tables.moderation_actions!.at(-1)!.metadata.target_id, LETTERS);
    });

    it(`${spelling}: is not another gem to merge it into`, async () => {
      start();
      for (const [address, canonicalGemId] of [[LETTERS, spelling], [spelling, LETTERS]] as const) {
        const answer = await admin(`${address}/merge`, { canonicalGemId });
        assert.deepEqual([answer.status, answer.body.error], [400, "invalid_payload"], `${address} into ${canonicalGemId}`);
      }
      assert.equal(world.tables.hidden_gems![0]!.status, "active");
    });

    it(`${spelling}: is one vote with the gem's own id, and is taken back by either`, async () => {
      start();
      const vote = (address: string, v: string | null) => call("viewer", `/places/${address}/votes`, { method: "POST", body: { vote: v, entityType: "gem" } });
      assert.equal((await vote(spelling, "worth_it")).body.worthItCount, 1);
      assert.equal((await call("viewer", `/places/${LETTERS}/votes?entityType=gem`)).body.myVote, "worth_it");
      await vote(spelling, null);
      assert.deepEqual(world.tables.place_votes, []);
    });
  }
});

// ── The entry of somebody else, and "Trip Members Only" through the real writers ──

describe("a gem for trip members only that its submitter puts into the plan", () => {
  const G = `/hidden-gems/${id(100)}`;
  const TRIP = id(800);
  const THIRD = id(4);
  const seat = (user_id: string, over: Row = {}) => ({ trip_id: TRIP, user_id, role: "member", status: "accepted", ...over });
  const start = (kernel: boolean, gems = [gem({ sensitivity_level: "reveal_after_acceptance" })], over: Record<string, Row[]> = {}) => {
    useWorld(gems, {
      trips: [{ id: TRIP, owner_id: THIRD, status: "active", destination_city: "Da Nang", plan_edit_permission: "all_members" }],
      trip_members: [seat(THIRD, { role: "owner" }), seat(OWNER), seat(VIEWER)], trip_plan_items: [], ...over,
    });
    if (kernel) world.tables.feature_flags!.push({ flag: "trip_kernel_enabled", enabled: true });
  };
  const add = (who: string, tripId = TRIP) => call(who, `${G}/plan`, { method: "POST", body: { tripId } });
  const items = () => world.tables.trip_plan_items!;
  const sees = async (who = "viewer") => {
    const detail = (await call(who, `${G}?tripId=${TRIP}`)).body.gem;
    const list = (await call(who, `/hidden-gems?tripId=${TRIP}`)).body.gems ?? [];
    return { exact: detail?.lat === EXACT.lat, listed: list.length, listedExact: list[0]?.lat === EXACT.lat };
  };
  const OPEN = { exact: true, listed: 1, listedExact: true };

  it("somebody else's private entry for the gem neither lists it for the trip nor shows its place; the submitter's own does", async () => {
    const entry = (creator_id: string) => ({ id: id(810), trip_id: TRIP, source_type: "hidden_gem", source_id: id(100), creator_id, removed_at: null, location_is_private: true, privacy_scope: "crew" });
    start(false, undefined, { trip_plan_items: [entry(THIRD)] });
    assert.deepEqual(await sees(), { exact: false, listed: 0, listedExact: false });
    start(false, undefined, { trip_plan_items: [entry(OWNER)] });
    assert.deepEqual(await sees(), OPEN);
  });

  for (const kernel of [false, true]) {
    describe(kernel ? "written by the trip kernel" : "written without the kernel", () => {
      it("Add to plan: stored private, with its creator, and the trip sees the gem but not the item's place", async () => {
        start(kernel);
        assert.deepEqual(await sees(), { exact: false, listed: 0, listedExact: false });
        assert.equal((await add("owner")).status, 201);
        const { creator_id, location_is_private, privacy_scope, source_type } = items()[0]!;
        assert.deepEqual({ creator_id, location_is_private, privacy_scope, source_type }, { creator_id: OWNER, location_is_private: true, privacy_scope: "crew", source_type: "hidden_gem" });
        assert.deepEqual(await sees(), OPEN);
        const plan = await call("viewer", `/trips/${TRIP}/plan`);
        assert.equal(plan.status, 200, JSON.stringify(plan.body));
        const [shownItem] = plan.body.items;
        assert.deepEqual([shownItem.title, shownItem.sourceId, shownItem.locationName, shownItem.lat, shownItem.locationWithheld], ["Private plan", null, null, null, true], "the item stays its creator's");
        assert.ok(!/Quiet cove|16\.06|Da Nang/.test(JSON.stringify(plan.body)) && !JSON.stringify(plan.body).includes(id(100)), JSON.stringify(plan.body));
      });

      it("attached when it is submitted: the same", async () => {
        start(kernel, []);
        const sent = await call("owner", "/hidden-gems", { method: "POST", body: { name: "Quiet cove", category: "nature", city: "Da Nang", latitude: EXACT.lat, longitude: EXACT.lng, sensitivityLevel: "reveal_after_acceptance", tripId: TRIP } });
        assert.equal(sent.status, 201, JSON.stringify(sent.body));
        assert.deepEqual([items().length, items()[0]!.creator_id, items()[0]!.location_is_private], [1, OWNER, true]);
        const stored = world.tables.hidden_gems![0]!;
        Object.assign(stored, { id: id(100), status: "active", visibility: "public" }); // approved
        items()[0]!.source_id = id(100);
        assert.deepEqual(await sees(), OPEN);
      });

      it("beside the entry of somebody else: the submitter's own is added once, opens the gem, and closes it when it goes", async () => {
        start(kernel);
        assert.equal((await add("viewer")).status, 201);
        assert.equal((await sees()).exact, false, "somebody else's entry is no consent");
        assert.equal((await add("owner")).status, 201);
        assert.deepEqual(items().map((r) => [r.creator_id, r.source_type]), [[VIEWER, "hidden_gem"], [OWNER, "hidden_gem_by_submitter"]]);
        assert.deepEqual(await sees(), OPEN);
        const again = await add("owner");
        assert.deepEqual([again.status, again.body.error, items().length], [409, "duplicate", 2]);
        items()[1]!.removed_at = "2026-10-05T00:00:00Z";
        assert.equal((await sees()).exact, false);
        assert.equal((await add("owner")).status, 201, "and can be given again");
        assert.equal((await sees()).exact, true);
        items()[0]!.removed_at = "2026-10-05T00:00:00Z";
        assert.equal((await sees()).exact, true, "it does not hang on the other entry");
      });
    });
  }

  it("a scope the submitter chose keeps the gem from those it leaves out", async () => {
    start(false);
    await add("owner");
    for (const privacy_scope of ["private", "selected_participants"]) {
      items()[0]!.privacy_scope = privacy_scope;
      assert.deepEqual(await sees(), { exact: false, listed: 0, listedExact: false }, privacy_scope);
    }
  });

  it("only accepted members get it", async () => {
    for (const mine of [[], [seat(VIEWER, { status: "invited" })], [seat(VIEWER, { status: "left" })]]) {
      start(false);
      await add("owner");
      world.tables.trip_members = [seat(THIRD, { role: "owner" }), seat(OWNER), ...mine];
      assert.deepEqual(await sees(), { exact: false, listed: 0, listedExact: false }, JSON.stringify(mine));
    }
  });

  it("a level made stricter later closes it, and other levels are not opened by an entry", async () => {
    for (const sensitivity_level of ["approximate", "reveal_after_save", "protected"]) {
      start(false);
      await add("owner");
      world.tables.hidden_gems![0]!.sensitivity_level = sensitivity_level;
      assert.deepEqual(await sees(), { exact: false, listed: 0, listedExact: false }, sensitivity_level);
    }
  });

  it("nobody else's entry opens it, whatever it says of itself, nor does an old one that names no creator", async () => {
    for (const forged of [{ creator_id: VIEWER, source_type: "hidden_gem_by_submitter" }, { creator_id: VIEWER, added_by: OWNER }, { creator_id: null, added_by: OWNER }]) {
      start(false);
      world.tables.trip_plan_items = [{ id: id(810), trip_id: TRIP, source_type: "hidden_gem", source_id: id(100), removed_at: null, location_is_private: false, privacy_scope: "crew", ...forged }];
      assert.equal((await sees()).exact, false, JSON.stringify(forged));
    }
    // The submitter repairs the old one by adding the gem again.
    assert.equal((await add("owner")).status, 201);
    assert.equal((await sees()).exact, true);
  });

  it("the plan's own door does not take the source as a claim", async () => {
    start(false);
    for (const sourceType of ["hidden_gem", "hidden_gem_by_submitter"]) {
      const answer = await call("viewer", `/trips/${TRIP}/plan/items`, { method: "POST", body: { title: "A stop", category: "activity", sourceType, sourceId: id(100) } });
      assert.equal(answer.status, 400, JSON.stringify(answer.body));
    }
    assert.deepEqual(items(), []);
  });

  it("a gem of any other level is still a duplicate for its submitter when they can see it, and gets no second entry", async () => {
    start(false, [gem()]);
    await add("owner");
    const again = await add("owner");
    assert.deepEqual([again.status, items().length], [409, 1]);
  });
});

// ── Whose trip it is ────────────────────────────────────────────

describe("what a trip's gem doors tell, and to whom", () => {
  const TRIP = id(800);
  const start = (mine: Row[], over: Row = {}) => useWorld([gem()], {
    trips: [{ id: TRIP, owner_id: OWNER, status: "active", destination_city: "Da Nang", plan_edit_permission: "all_members", ...over }],
    trip_members: [{ trip_id: TRIP, user_id: OWNER, role: "owner", status: "accepted" }, ...mine.map((m) => ({ trip_id: TRIP, user_id: VIEWER, role: "member", status: "accepted", ...m }))],
    trip_plan_items: [{ id: id(810), trip_id: TRIP, source_type: "hidden_gem", source_id: id(100), creator_id: OWNER, removed_at: null, location_is_private: false, privacy_scope: "crew" }],
  });
  const city = (trip = TRIP) => call("viewer", `/hidden-gems/trip-city/${trip}`);
  const list = (trip = TRIP) => call("viewer", `/hidden-gems?tripId=${trip}`);
  const attach = () => call("viewer", "/hidden-gems", { method: "POST", body: { name: "New one", category: "nature", city: "Da Nang", tripId: TRIP } });

  it("the city list is the same 404 for a trip one is not on and one that does not exist", async () => {
    for (const mine of [[], [{ status: "invited" }], [{ status: "left" }]]) {
      start(mine);
      const [real, none] = [await city(), await city(id(899))];
      assert.equal(real.status, 404, JSON.stringify(real.body));
      assert.deepEqual([real.body.error, real.body.message], [none.body.error, none.body.message]);
      assert.ok(!/Da Nang/.test(JSON.stringify(real.body)));
    }
    start([{}]);
    assert.equal((await city()).status, 200, "CONTROL: a member");
  });

  for (const role of ["member", "co_host", "viewer", "owner"]) {
    it(`an accepted ${role} reads the trip's list and its city's`, async () => {
      start([{ role }]);
      const answer = await list();
      assert.deepEqual([answer.status, answer.body.gems?.length], [200, 1], JSON.stringify(answer.body));
      assert.equal((await city()).status, 200);
    });
  }

  it("the list stays closed to who is not on the trip", async () => {
    for (const mine of [[], [{ status: "invited" }], [{ status: "left" }]]) {
      start(mine);
      assert.equal((await list()).status, 403, JSON.stringify(mine));
      assert.equal((await attach()).status, 403, JSON.stringify(mine));
    }
  });

  it("what cannot be read is said to be unreadable, and nothing is stored", async () => {
    for (const table of ["trips", "trip_members"]) {
      for (const ask of [list, city, attach]) {
        start([{}]);
        world.unreadable.add(table);
        const answer = await ask();
        assert.deepEqual([answer.status, answer.body.error], [503, "degraded_unavailable"], `${table} ${JSON.stringify(answer.body)}`);
        assert.equal(world.tables.hidden_gems!.length, 1);
      }
    }
  });

  it("attaching a new gem needs the right to edit the plan as well", async () => {
    start([{}], { plan_edit_permission: "owner_only" });
    assert.equal((await attach()).status, 403);
    assert.equal(world.tables.hidden_gems!.length, 1);
    start([{}]);
    assert.equal((await attach()).status, 201);
    assert.equal(world.tables.trip_plan_items!.length, 2);
  });
});

// ── Administrators ────────────────────────────────

describe("an administrator and their own gem, or a colleague's decision", () => {
  const G = `/hidden-gems/${id(100)}`;
  const mark = (sensitivityLevel: string) => call("admin", `/admin${G}/sensitive`, { method: "POST", body: { sensitivityLevel } });
  const level = () => world.tables.hidden_gems![0]!.sensitivity_level;
  const decision = (over: Row = {}) => ({
    id: id(900), target_user_id: OWNER, performed_by: ADMIN, action_type: "gem_sensitivity_set", created_at: "2026-10-02T00:00:00Z",
    metadata: { target_type: "hidden_gem", target_id: id(100), sensitivity_level: "protected" }, ...over,
  });

  it("cannot lift a colleague's level on their own gem, may make it stricter, and leaves no administrator's decision of their own", async () => {
    const mine = { submitted_by: ADMIN, sensitivity_level: "approximate" };
    const theirs = decision({ target_user_id: ADMIN, performed_by: id(5), metadata: { target_type: "hidden_gem", target_id: id(100), sensitivity_level: "approximate" } });
    useWorld([gem(mine)], { moderation_actions: [theirs] });
    const refused = await mark("public");
    assert.deepEqual([refused.status, refused.body.error, level()], [403, "forbidden", "approximate"]);
    assert.equal((await mark("protected")).status, 200);
    assert.equal(level(), "protected");
    assert.equal((await mark("approximate")).status, 200, "back to the colleague's level, not past it");
    assert.deepEqual(world.tables.moderation_actions, [theirs]);
  });

  it("chooses the level of their own gem like any submitter when no colleague decided", async () => {
    for (const installed of [false, true]) { // a decision they once recorded on it themself, in the audit and in the draft's table
      useWorld([gem({ submitted_by: ADMIN, sensitivity_level: "protected" })], { moderation_actions: [decision({ target_user_id: ADMIN })], hidden_gem_admin_levels: [{ gem_id: id(100), sensitivity_level: "protected", set_by: ADMIN, set_at: "2026-10-02T00:00:00Z" }] });
      if (installed) world.absent.delete("hidden_gem_admin_levels");
      assert.equal((await mark("public")).status, 200);
      assert.equal(level(), "public");
    }
  });

  it("reads the neighbourhood of an active protected gem of somebody else, and no coordinates; nobody else does", async () => {
    useWorld([gem({ sensitivity_level: "protected", neighborhood: "Son Tra" })]);
    const seen = (await call("admin", G)).body.gem;
    assert.deepEqual([seen.neighborhood, seen.lat, seen.lng], ["Son Tra", null, null]);
    assert.equal((await call("viewer", G)).body.gem.neighborhood, null);
  });

  it("an unreadable role shows nothing more, and the gem as everybody sees it", async () => {
    useWorld([gem({ sensitivity_level: "protected", neighborhood: "Son Tra" })]);
    const real = clientFor(world);
    _setTestServiceClient({ ...real, from: (table: string) => {
      const q = real.from(table);
      const select = q.select;
      if (table === "profiles") q.select = (columns: string) => (/\brole\b/.test(columns) ? { eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: "unreadable" } }) }) } : select(columns));
      return q;
    } });
    const answer = await call("admin", G);
    assert.deepEqual([answer.status, answer.body.gem?.neighborhood], [200, null], JSON.stringify(answer.body));
  });

  it("the confirmation of the level the submitter had chosen is not overwritten by an edit on its way", async () => {
    useWorld([gem({ sensitivity_level: "protected" })]);
    // The administrator confirms "protected" between the submitter's check and write: only updated_at says so.
    const real = clientFor(world);
    _setTestServiceClient({ ...real, from: (table: string) => {
      const q = real.from(table);
      const update = q.update;
      if (table === "hidden_gems") q.update = (patch: Row) => { world.tables.hidden_gems![0]!.updated_at = "2026-10-02T00:00:00Z"; return update(patch); };
      return q;
    } });
    const answer = await call("owner", G, { method: "PATCH", body: { sensitivityLevel: "public" } });
    assert.deepEqual([answer.status, answer.body.error, level()], [409, "conflict", "protected"]);
    useWorld([gem({ sensitivity_level: "protected" })]);
    await mark("protected");
    assert.notEqual(world.tables.hidden_gems![0]!.updated_at, gem().updated_at, "vacuity guard: a confirmation does move it");
  });

  it("the newer of the draft's row and the audit record counts, whichever that is", async () => {
    const row = (sensitivity_level: string, set_at: string) => ({ gem_id: id(100), sensitivity_level, set_by: ADMIN, set_at });
    const audit = (sensitivity_level: string, created_at: string) => decision({ created_at, metadata: { target_type: "hidden_gem", target_id: id(100), sensitivity_level } });
    const [older, newer] = ["2026-10-02T00:00:00Z", "2026-10-03T00:00:00+00:00"];
    for (const [stored, recorded, wanted, status] of [
      [row("public", older), audit("protected", newer), "public", 403],
      [row("protected", older), audit("public", newer), "public", 200],
      [row("protected", newer), audit("public", older), "public", 403],
      [row("public", newer), audit("protected", older), "public", 200],
      [row("public", older), audit("protected", older), "public", 403],
      [row("protected", older), audit("public", older), "public", 403],
      [row("public", "no time"), audit("protected", newer), "public", 403],
    ] as const) {
      useWorld([gem({ sensitivity_level: "protected" })], { hidden_gem_admin_levels: [stored], moderation_actions: [recorded] });
      world.absent.delete("hidden_gem_admin_levels");
      const answer = await call("owner", G, { method: "PATCH", body: { sensitivityLevel: wanted } });
      assert.equal(answer.status, status, JSON.stringify([stored, recorded, answer.body]));
    }
  });

  it("a recorded level that is missing or not known counts as the strictest: the submitter may keep it or choose a stricter one, and lift nothing", async () => {
    for (const recorded of [{}, { sensitivity_level: null }, { sensitivity_level: "a_newer_level" }]) for (const [wanted, status] of [["public", 403], ["reveal_after_save", 403], ["approximate", 200], ["protected", 200]] as const) {
      useWorld([gem({ sensitivity_level: "approximate" })], { moderation_actions: [decision({ metadata: { target_type: "hidden_gem", target_id: id(100), ...recorded } })] });
      const answer = await call("owner", G, { method: "PATCH", body: { sensitivityLevel: wanted } });
      assert.deepEqual([answer.status, answer.body.error ?? null, level()], [status, status === 403 ? "forbidden" : null, status === 403 ? "approximate" : wanted], JSON.stringify([recorded, answer.body]));
    }
  });

  it("the draft locks the audit before it copies from it, and tells the API about the new table", () => {
    const sql = (name: string) => readFileSync(new URL(`./db/fixtures/${name}.sql`, import.meta.url), "utf8").replace(/--.*$/gm, "");
    const draft = sql("hiddenGemAdminLevelProposal");
    const lock = draft.search(/LOCK TABLE public\.moderation_actions IN SHARE ROW EXCLUSIVE MODE;/);
    const copy = draft.search(/INSERT INTO public\.hidden_gem_admin_levels/);
    assert.ok(lock > 0 && copy > lock, `${lock} ${copy}`);
    for (const text of [draft, sql("hiddenGemAdminLevelRollbackProposal")]) assert.match(text, /NOTIFY pgrst, 'reload schema';\s*COMMIT;\s*$/);
  });
});

// ── Reviews, votes and stamps on a gem ─────────────────────────────────

describe("reviews, helpful votes and stamps on a gem follow the gem's own door", () => {
  const P = `/places/${id(100)}`;
  const DOING: Array<[string, () => Promise<{ status: number; body: any }>, string]> = [
    ["a review", () => call("viewer", "/reviews", { method: "POST", body: { entityType: "place", entityId: id(100), rating: 5 } }), "reviews"],
    ["a vote", () => call("viewer", `${P}/votes`, { method: "POST", body: { vote: "worth_it", entityType: "gem" } }), "place_votes"],
    ["a gem stamp", () => call("viewer", "/stamps", { method: "POST", body: { entityType: "gem", entityId: id(100) } }), "content_stamps"],
    ["a media stamp", () => call("viewer", "/stamps", { method: "POST", body: { entityType: "media", entityId: id(100) } }), "content_stamps"],
  ];
  const READING = ["reviews", "votes?entityType=gem"];
  const withdraw = () => call("viewer", `${P}/votes`, { method: "POST", body: { vote: null, entityType: "gem" } });
  const block = (a: string, b: string) => ({ blocks: [{ id: id(9001), blocker_id: a, blocked_id: b }] });
  const CLOSED: Array<[string, Row, Record<string, Row[]>]> = [
    ["whose submitter blocked the caller", {}, block(OWNER, VIEWER)],
    ["whose submitter the caller blocked", {}, block(VIEWER, OWNER)],
    ["taken out by moderation", { status: "hidden" }, {}],
    ["still under review", { status: "pending" }, {}],
    ["merged", { status: "merged" }, {}],
    ["for its submitter only", { visibility: "private" }, {}],
    ["for a circle", { visibility: "circle_only" }, {}],
  ];

  for (const [name, over, tables] of CLOSED) {
    it(`a gem ${name}: nothing is written or shown, and a vote can still be withdrawn`, async () => {
      for (const [what, act, table] of DOING) {
        useWorld([gem(over)], tables);
        const answer = await act();
        assert.equal(answer.status, 404, `${what}: ${JSON.stringify(answer.body)}`);
        assert.deepEqual(world.tables[table] ?? [], [], what);
      }
      const vote = { user_id: VIEWER, entity_type: "gem", entity_id: id(100), vote: "worth_it" };
      useWorld([gem(over)], { ...tables, place_votes: [vote, { ...vote, user_id: OWNER }] });
      for (const path of READING) { // the same as for an id nobody knows: a refusal would confirm the gem
        const [read, unknown] = [await call("viewer", `${P}/${path}`), await call("viewer", `/places/${id(999)}/${path}`)];
        assert.deepEqual([read.status, read.body], [200, unknown.body], path);
        assert.deepEqual([read.body.total ?? 0, read.body.worthItCount ?? 0], [0, 0], path);
      }
      const gone = await withdraw();
      assert.deepEqual([gone.status, gone.body], [200, { worthItCount: 0, skipItCount: 0, myVote: null }]);
      assert.deepEqual(world.tables.place_votes!.map((r) => r.user_id), [OWNER]);
    });
  }

  it("an unreadable gem or block list is an outage, and nothing is written; withdrawing still works", async () => {
    for (const table of ["blocks", "hidden_gems"]) {
      for (const [what, act, written] of DOING) {
        useWorld([gem()]);
        world.unreadable.add(table);
        const answer = await act();
        assert.equal(answer.status, 503, `${table}, ${what}: ${JSON.stringify(answer.body)}`);
        assert.deepEqual(world.tables[written] ?? [], [], what);
      }
      useWorld([gem()], { place_votes: [{ user_id: VIEWER, entity_type: "gem", entity_id: id(100), vote: "worth_it" }] });
      world.unreadable.add(table);
      for (const path of READING) assert.equal((await call("viewer", `${P}/${path}`)).status, 503, `${table} ${path}`);
      assert.equal((await withdraw()).status, 200);
      assert.deepEqual(world.tables.place_votes, []);
    }
  });

  it("CONTROL: an open gem takes all of them, and its submitter's own while it is under review", async () => {
    for (const [what, act, table] of DOING) {
      for (const over of [{}, { submitted_by: VIEWER, status: "pending", visibility: "private" }]) {
        useWorld([gem(over)]);
        const answer = await act();
        assert.ok(answer.status === 200 || answer.status === 201, `${what} ${JSON.stringify(over)}: ${answer.status} ${JSON.stringify(answer.body)}`);
        assert.equal(world.tables[table]!.length, 1, what);
      }
    }
  });
});

// ── "Remove gem" ───────────────────────────────────────────────────────

describe("a gem its submitter removes", () => {
  const G = `/hidden-gems/${id(100)}`;
  const TRIP = id(800);
  const NOW = "2026-10-02T00:00:00Z";
  const EVERYBODY = ["viewer", "owner", "admin"];
  const saves = [VIEWER, OWNER, ADMIN].map((user_id) => ({ gem_id: id(100), user_id, saved_at: NOW }));
  const FLAGS = ["hidden_gems_enabled", "hidden_gem_verification_enabled", "map_search_enabled", "map_projection_enabled", "MEDIA_VIEW_MODE_HIDDEN_GEMS_ENABLED", "MEDIA_HIDDEN_GEMS_NEARBY_ENABLED"];
  const start = (over: Row = {}) => useWorld([gem({ canonical_place_id: id(300), ...over })], {
    feature_flags: FLAGS.map((flag) => ({ flag, enabled: true })),
    places: [{ id: id(300), moderation_status: "visible", merged_into_place_id: null }],
    hidden_gem_saves: saves.map((s) => ({ ...s })),
    trips: [{ id: TRIP, owner_id: OWNER, status: "active", destination_city: "Da Nang", plan_edit_permission: "all_members" }],
    trip_members: [VIEWER, OWNER, ADMIN].map((user_id) => ({ trip_id: TRIP, user_id, role: "member", status: "accepted" })),
    trip_plan_items: [{ id: id(810), trip_id: TRIP, title: "Quiet cove", source_type: "hidden_gem", source_id: id(100), creator_id: OWNER, removed_at: null, location_is_private: false, privacy_scope: "crew" }],
  });
  const remove = (who: string, what = id(100)) => call(who, `/media/${what}`, { method: "DELETE" });
  const row = () => world.tables.hidden_gems!.find((g) => g.id === id(100))!;
  /** Every door that shows this gem to this person, by name. */
  const doorsShowing = async (who: string): Promise<string[]> => {
    const open: string[] = [];
    for (const door of DOORS) if ((await shown(door, who, WIDE())).length) open.push(door.name);
    for (const path of [`/hidden-gems/saved`, `/hidden-gems?tripId=${TRIP}`, `/hidden-gems/trip-city/${TRIP}`]) {
      const answer = await call(who, path);
      assert.equal(answer.status, 200, `${path}: ${JSON.stringify(answer.body)}`);
      if (answer.body.gems.length) open.push(path);
    }
    if ((await call(who, G)).status !== 404) open.push("detail");
    const feed = await call(who, "/media/gems-feed?areaMode=near_me", { headers: { "x-user-lat": String(EXACT.lat), "x-user-lng": String(EXACT.lng) } });
    assert.equal(feed.status, 200, JSON.stringify(feed.body));
    if (JSON.stringify(feed.body).includes(id(100))) open.push("feed");
    return open;
  };

  beforeEach(() => start());

  it("CONTROL: before that, every door shows it to everybody", async () => {
    for (const who of EVERYBODY) assert.equal((await doorsShowing(who)).length, 9, `${who}: ${await doorsShowing(who)}`);
  });

  for (const over of [{}, { status: "pending" }, { status: "hidden" }, { visibility: "private" }, { visibility: "circle_only" }, { moderation_status: null }, { submitted_by: ADMIN }]) {
    it(`${JSON.stringify(over)}: 200, and no door shows it to anybody, its submitter included; a second press is 200 too`, async () => {
      start(over);
      const who = "submitted_by" in over ? "admin" : "owner";
      const first = await remove(who);
      assert.deepEqual([first.status, first.body], [200, { ok: true, mediaId: id(100), deleted: true }]);
      const stored = { ...row() };
      // "My circle" stays: it is as closed as "private" there, and it keeps the copies in trip plans for the circle only.
      assert.deepEqual([stored.visibility, stored.moderation_status, stored.status], ["visibility" in over && over.visibility === "circle_only" ? "circle_only" : "private", "withdrawn", "status" in over ? over.status : "active"]);
      for (const person of ["viewer", who]) assert.deepEqual(await doorsShowing(person), [], person);
      const second = await remove(who);
      assert.deepEqual([second.status, second.body], [200, first.body]);
      assert.deepEqual(row(), stored, "the second press writes nothing");
    });
  }

  it("a stranger, an administrator included, is told what a missing id is told, and nothing changes", async () => {
    const before = { ...row() };
    const missing = await remove("viewer", id(999));
    for (const who of ["viewer", "admin"]) {
      const answer = await remove(who);
      assert.deepEqual([answer.status, answer.body], [404, missing.body]);
      assert.deepEqual(row(), before);
    }
    await remove("owner");
    assert.equal((await remove("viewer")).status, 404, "nor that it was removed");
  });

  it("an unreadable gem is 503, and a removal the database refuses is told; the gem stays as it was", async () => {
    const before = { ...row() };
    world.unreadable.add("hidden_gems");
    const unread = await remove("owner");
    assert.deepEqual([unread.status, unread.body.error], [503, "degraded_unavailable"]);
    world.unreadable.clear();
    const real = clientFor(world);
    _setTestServiceClient({ ...real, from: (table: string) => {
      const q = real.from(table);
      if (table === "hidden_gems") q.update = () => real.from(table).update({ status: "deleted" }); // what the route wrote before
      return q;
    } });
    const refused = await remove("owner");
    assert.deepEqual([refused.status, refused.body.error], [500, "db_error"], JSON.stringify(refused.body));
    assert.deepEqual(row(), before);
  });

  it("nothing done to it afterwards brings it back", async () => {
    const admin = (path: string, body: Row = {}) => () => call("admin", `/admin${path}`, { method: "POST", body });
    const LATER: Array<[string, () => Promise<{ status: number; body: any }>, number]> = [
      ["edited by its submitter", () => call("owner", G, { method: "PATCH", body: { name: "Back again" } }), 404],
      ["approved", admin(`${G}/verify`, { result: "approved" }), 404],
      ["taken out by moderation", admin(`${G}/verify`, { result: "hidden" }), 404],
      ["given a level", admin(`${G}/sensitive`, { sensitivityLevel: "public" }), 404],
      ["merged", admin(`${G}/merge`, { canonicalGemId: id(101) }), 404],
      ["merged into", admin(`/hidden-gems/${id(101)}/merge`, { canonicalGemId: id(100) }), 404],
      ["its report dismissed", admin(`${G}/resolve-report`, { outcome: "dismissed" }), 200],
      ["its report upheld", admin(`${G}/resolve-report`, { outcome: "upheld" }), 200],
      ["saved", () => call("owner", `${G}/save`, { method: "POST" }), 404],
      ["put into a plan", () => call("owner", `${G}/plan`, { method: "POST", body: { tripId: TRIP } }), 404],
      ["contributed to", () => call("owner", `${G}/contribute`, { method: "POST", body: { contributionType: "still_here" } }), 404],
      ["stamped", () => call("owner", "/stamps", { method: "POST", body: { entityType: "gem", entityId: id(100) } }), 404],
      ["reviewed", () => call("viewer", "/reviews", { method: "POST", body: { entityType: "place", entityId: id(100), rating: 5 } }), 404],
    ];
    for (const status of ["active", "pending"]) for (const [what, act, expected] of LATER) {
      start({ status });
      world.tables.hidden_gems!.push(gem({ id: id(101), name: "Another one", visibility: "public" }));
      assert.equal((await remove("owner")).status, 200);
      const removed = { ...row() };
      const answer = await act();
      assert.equal(answer.status, expected, `${what}: ${JSON.stringify(answer.body)}`);
      if (expected === 404) { assert.deepEqual([row(), world.tables.hidden_gem_verifications ?? []], [removed, []], `${what}: nothing is written, in the audit either`); continue; }
      assert.deepEqual([row().visibility, row().moderation_status], ["private", "withdrawn"], what);
      world.tables.hidden_gems = world.tables.hidden_gems!.filter((g) => g.id === id(100));
      for (const person of ["viewer", "owner"]) assert.deepEqual(await doorsShowing(person), [], `${what}, ${person}`);
    }
  });

  it("those one removed take no place in one's own lists", async () => {
    world.tables.hidden_gems!.unshift(...Array.from({ length: 3 }, (_, n) => gem({ id: id(400 + n), visibility: "private", moderation_status: "withdrawn", created_at: "2026-10-09T00:00:00Z", save_count: 9 })));
    const answer = await call("owner", "/hidden-gems?city=Da%20Nang&limit=1");
    assert.deepEqual(answer.body.gems?.map((g: Row) => g.id), [id(100)], JSON.stringify(answer.body));
  });

  it("an approval that passes the removal on its way does not reach the gem", async () => {
    await remove("owner");
    const removed = { ...row() };
    assert.equal(await recordAdminVerification(clientFor(world), id(100), ADMIN, "approved"), false);
    assert.deepEqual(row(), removed);
  });

  it("the submission sent again neither shows it nor makes a second one; a new submission makes a new gem", async () => {
    const send = (key: string) => call("owner", "/hidden-gems", { method: "POST", headers: { "idempotency-key": key }, body: { name: "Quiet cove", category: "nature", city: "Da Nang", visibility: "public" } });
    const key = id(777);
    useWorld([]);
    assert.equal((await send(key)).status, 201);
    assert.equal((await send(key)).status, 200, "CONTROL: answered with the gem it made");
    const made = gemSubmissionId(OWNER, key);
    assert.equal((await remove("owner", made)).status, 200);
    const again = await send(key);
    assert.deepEqual([again.status, again.body.gem], [404, undefined], JSON.stringify(again.body));
    assert.equal(world.tables.hidden_gems!.length, 1);
    assert.equal((await send(id(778))).status, 201);
    assert.equal(world.tables.hidden_gems!.length, 2);
  });

  it("a chat card, the duplicate check and the submitter's own memories leave it out", async () => {
    const card = async (who: string) => (await resolveShareProjections(clientFor(world), who, id(850), [{ objectType: "HIDDEN_GEM", objectId: id(100) }]))[0] as any;
    const same = () => scanDuplicateGems(clientFor(world), { name: "Quiet cove", city: "Da Nang", ...EXACT }, { viewerId: OWNER });
    const memory = async () => JSON.stringify(await buildMyWorldMemory(clientFor(world), OWNER));
    const counted = async () => (await buildMyWorldProjection(clientFor(world), { viewerId: OWNER } as any, Date.now())).buckets.find((b) => b.key === "gems")!.count;
    assert.equal(await counted(), 1, "CONTROL");
    assert.ok((await card(VIEWER)).projection && /Quiet cove/.test(await memory()) && /Quiet cove/.test(JSON.stringify(await same())), "CONTROL");
    await remove("owner");
    for (const who of [VIEWER, OWNER]) {
      const answer = await card(who);
      assert.deepEqual([answer.available, answer.projection, answer.reason], [false, null, "not_found"], JSON.stringify(answer));
    }
    assert.doesNotMatch(await memory(), /Quiet cove/);
    assert.equal(await counted(), 0);
    assert.doesNotMatch(JSON.stringify(await same()), /Quiet cove/);
  });

  it("the review queues leave it out, but a report about it can still be read and decided", async () => {
    const queue = async (name: string) => {
      const { body } = await call("admin", `/admin/${name}`);
      const listed = body.queue ?? body.gems ?? body.items;
      assert.ok(listed, `${name}: ${JSON.stringify(body)}`);
      return listed.map((g: Row) => g.id);
    };
    for (const [name, over, after] of [
      ["hidden-gems/pending", { status: "pending" }, []],
      ["media/gems-pending", { status: "pending" }, []],
      ["hidden-gems/sensitive-gems", { sensitivity_level: "protected" }, []],
      ["hidden-gems/reported", { report_count: 3 }, [id(100)]],
    ] as const) {
      start(over);
      assert.deepEqual(await queue(name), [id(100)], `CONTROL: ${name}`);
      await remove("owner");
      assert.deepEqual(await queue(name), after, name);
    }
    assert.equal((await call("admin", G)).status, 200);
  });

  it("a save can be taken back, and the trip keeps its own plan item", async () => {
    await remove("owner");
    assert.equal((await call("viewer", `${G}/save`, { method: "DELETE" })).status, 200);
    assert.deepEqual(world.tables.hidden_gem_saves!.map((s) => s.user_id), [OWNER, ADMIN]);
    assert.equal(world.tables.trip_plan_items![0]!.removed_at, null);
  });

  it("a protected one goes on protecting its place: removing it does not publish the exact point of others there", async () => {
    start({ sensitivity_level: "protected" });
    const near = async () => (await loadRestrictiveGems(clientFor(world), { cities: ["Da Nang"] })).length;
    assert.equal(await near(), 1, "CONTROL");
    await remove("owner");
    assert.equal(await near(), 1);
  });

  it("every reader that decides by `visibility` and submitter also asks whether the gem was removed", () => {
    const root = new URL("../", import.meta.url);
    const files = ["routes", "services", "lib", "compass"].flatMap((dir) => readdirSync(new URL(dir, root), { recursive: true }).map((f) => `${dir}/${String(f)}`)).filter((f) => f.endsWith(".ts"));
    let seen = 0;
    for (const file of files) {
      const text = readFileSync(new URL(file, root), "utf8");
      if (!text.includes("hidden_gems") && !text.includes("gemDoor") && !text.includes("GEM_")) continue;
      for (const [columns] of text.matchAll(/(["'`])(?:(?!\1)[^\n])*\1(?:\s*\+\s*(["'`])(?:(?!\2)[^\n])*\2)*/g)) {
        if (!/\bvisibility\b/.test(columns) || !/\bsubmitted_by\b/.test(columns) || !/,/.test(columns) || /submitted_by\.eq/.test(columns)) continue;
        seen += 1;
        assert.match(columns, /\bmoderation_status\b/, `${file}: ${columns}`);
      }
    }
    assert.ok(seen >= 15, `vacuity guard: ${seen} selects`);
  });
});
