/**
 * destinationCountryScope — the opt-in country scope on the three owners the
 * destination guide reads (GET /hidden-gems, GET /events, GET /pulse).
 *
 * Run: node --import tsx/esm --test src/test/destinationCountryScope.test.ts
 *
 * The fake client below APPLIES every filter (eq / in / ilike / or / not / lt /
 * order / limit, and a filter on an embedded table), and a filter on an embedded
 * table removes the parent row only when the select carried `!inner` — as
 * PostgREST does. So these tests prove the predicate rides in the QUERY, ahead
 * of the page limit, not that an in-memory re-check happened to trim the answer.
 * All data is synthetic; nothing leaves the process.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import { discoverGems } from "../services/hiddenGems/HiddenGemDiscoveryService.js";
import { countryLabelsForCode, parseCountryCodeParam } from "../lib/countryCodes.js";
import { readCountryScope } from "../lib/destinationScope.js";

const VIEWER = "b0b0b0b0-bbbb-bbbb-bbbb-000000000002";
const AUTHOR = "a0a0a0a0-aaaa-aaaa-aaaa-000000000001";
const BLOCKED = "c0c0c0c0-cccc-cccc-cccc-000000000003";

type Row = Record<string, any>;
interface Captured { table: string; select: string; ops: Array<[string, ...any[]]> }

function likeToRegex(pat: string): RegExp {
  let out = "";
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === "\\") { out += pat[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); continue; }
    out += c === "%" ? ".*" : c === "_" ? "." : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "i");
}

/** Split `a.ilike."x, y",b.ilike.z` on top-level commas. */
function splitOr(expr: string): string[] {
  const parts: string[] = []; let cur = ""; let q = false;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (c === "\\" && q) { cur += c + expr[++i]; continue; }
    if (c === '"') q = !q;
    if (c === "," && !q) { parts.push(cur); cur = ""; continue; }
    cur += c;
  }
  if (cur) parts.push(cur);
  return parts;
}
const unquote = (v: string) => (v.startsWith('"') ? v.slice(1, -1).replace(/\\(.)/g, "$1") : v);

function makeClient(db: Record<string, Row[]>, captured: Captured[]) {
  function from(table: string) {
    const preds: Array<(r: Row) => boolean> = [];
    const nested: Array<{ rel: string; test: (e: Row) => boolean }> = [];
    let selectStr = ""; let orderCol: string | null = null; let asc = true; let lim = Infinity; let from_ = 0;
    const cap: Captured = { table, select: "", ops: [] };
    const rec = (...a: any[]) => cap.ops.push(a as any);
    const add = (col: string, test: (v: any) => boolean) => {
      const dot = col.indexOf(".");
      if (dot > 0) nested.push({ rel: col.slice(0, dot), test: (e) => test(e[col.slice(dot + 1)]) });
      else preds.push((r) => test(r[col]));
    };
    const b: any = {
      select(c?: string) { selectStr = String(c ?? ""); cap.select = selectStr; return b; },
      eq(col: string, v: any) { rec("eq", col, v); add(col, (x) => x === v); return b; },
      neq(col: string, v: any) { add(col, (x) => x !== v); return b; },
      in(col: string, vs: any[]) { rec("in", col, vs); add(col, (x) => vs.includes(x)); return b; },
      not(col: string, op: string, v: any) {
        if (op === "in") { const set = String(v).replace(/^\(|\)$/g, "").split(","); add(col, (x) => !set.includes(String(x))); }
        return b;
      },
      is(col: string, v: any) { add(col, (x) => (v === null ? x == null : x === v)); return b; },
      ilike(col: string, pat: string) { rec("ilike", col, pat); const re = likeToRegex(pat); add(col, (x) => typeof x === "string" && re.test(x)); return b; },
      like() { return b; },
      lt(col: string, v: any) { add(col, (x) => x < v); return b; },
      lte(col: string, v: any) { add(col, (x) => x <= v); return b; },
      gt(col: string, v: any) { add(col, (x) => x > v); return b; },
      gte(col: string, v: any) { add(col, (x) => x >= v); return b; },
      or(expr: string) {
        rec("or", expr);
        const terms = splitOr(expr).map((t) => {
          const [col, op, ...rest] = t.split(".");
          const val = unquote(rest.join("."));
          return (r: Row) => (op === "ilike" ? likeToRegex(val).test(String(r[col] ?? "")) : op === "eq" ? String(r[col]) === val : true);
        });
        preds.push((r) => terms.some((t) => t(r)));
        return b;
      },
      contains() { return b; }, overlaps() { return b; }, textSearch() { return b; },
      order(col: string, o?: { ascending?: boolean }) { orderCol = col; asc = o?.ascending !== false; return b; },
      limit(n: number) { lim = n; rec("limit", n); return b; },
      range(a: number, z: number) { from_ = a; lim = z - a + 1; return b; },
      insert: () => Promise.resolve({ data: null, error: null }),
      upsert: () => Promise.resolve({ data: null, error: null }),
      update: () => ({ eq: () => Promise.resolve({ data: null, error: null }) }),
      run() {
        captured.push(cap);
        let rows = (db[table] ?? []).filter((r) => preds.every((p) => p(r)));
        for (const n of nested) {
          const inner = new RegExp(`\\b${n.rel}!inner\\(`).test(selectStr);
          rows = rows.flatMap((r) => {
            const emb: Row[] = Array.isArray(r[n.rel]) ? r[n.rel] : r[n.rel] ? [r[n.rel]] : [];
            const kept = emb.filter(n.test);
            if (inner) return kept.length ? [{ ...r, [n.rel]: kept }] : [];
            return [r]; // not inner: PostgREST filters the embed, never the parent
          });
        }
        if (orderCol) rows = [...rows].sort((x, y) => (x[orderCol!] < y[orderCol!] ? -1 : x[orderCol!] > y[orderCol!] ? 1 : 0) * (asc ? 1 : -1));
        return rows.slice(from_, from_ + lim);
      },
      maybeSingle: () => Promise.resolve({ data: b.run()[0] ?? null, error: null }),
      single: () => Promise.resolve({ data: b.run()[0] ?? null, error: null }),
      then: (res: any, rej?: any) => Promise.resolve({ data: b.run(), error: null, count: null }).then(res, rej),
    };
    return b;
  }
  return {
    from,
    rpc: () => Promise.resolve({ data: null, error: null }),
    auth: { getUser: async (t: string) => (t === "viewer" ? { data: { user: { id: VIEWER } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
  };
}

async function serve(router: any) {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => { req.log = { error() {}, info() {}, warn() {} }; next(); });
  app.use("/api", router);
  const srv = createServer(app);
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(srv.address() as any).port}`;
  return { url, close: () => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()); }) };
}
const get = (url: string, path: string) => fetch(`${url}${path}`, { headers: { Authorization: "Bearer viewer", connection: "close" } });

// ── 0. the registry helpers ───────────────────────────────────────────────────
describe("0. strict code parsing and label sets", () => {
  it("accepts exactly a registry code; a name, a typo and junk are refused, never reinterpreted", () => {
    assert.equal(parseCountryCodeParam("is"), "IS");
    assert.equal(parseCountryCodeParam(" PH "), "PH");
    for (const bad of ["Iceland", "ZZ", "I", "ISL", "", undefined, null, 5, ["IS"], "I S"]) assert.equal(parseCountryCodeParam(bad as any), null, String(bad));
    assert.deepEqual(readCountryScope(undefined), { ok: true, code: null });
    assert.deepEqual(readCountryScope("Iceland"), { ok: false });
    assert.deepEqual(readCountryScope("nl"), { ok: true, code: "NL" });
  });
  it("label set = canonical name + code + registry aliases, nothing from another country", () => {
    const nl = countryLabelsForCode("NL").map((l) => l.toLowerCase());
    assert.ok(nl.includes("netherlands") && nl.includes("nl") && nl.includes("holland"));
    assert.ok(!nl.includes("belgium"));
    assert.deepEqual(countryLabelsForCode("ZZ"), []);
  });
});

// ── 1. Hidden Gems (service the route calls) ──────────────────────────────────
function gem(id: string, city: string, country: string | null, extra: Row = {}): Row {
  return { id, name: `Gem ${id}`, category: "food", city, country, status: "active", visibility: "public", save_count: 0, visit_count: 0, report_count: 0, created_at: "2026-01-01T00:00:00Z", ...extra };
}
describe("1. discoverGems country scope", () => {
  const db = {
    hidden_gems: [
      gem("jp1", "Tokyo", "Japan"), gem("jp2", "Kyoto", "Japan"), gem("jp3", "Osaka", "Japan"), gem("jp4", "Nara", "Japan"),
      gem("is1", "Reykjavik", "Iceland"), gem("is2", "Akureyri", "iceland"), gem("is3", "Selfoss", "IS"),
      gem("nl1", "Amsterdam", "Holland"), gem("pt1", "Lisbon", "Portugal"), gem("us1", "Lisbon", "United States"),
      gem("x1", "Reykjavik", null), gem("x2", "Reykjavik", "Narnia"),
    ],
  };
  const run = async (opts: any) => {
    const captured: Captured[] = [];
    const ranked = await discoverGems(makeClient(db, captured) as any, opts);
    return { ids: ranked.map((r) => r.gem.id).sort(), captured };
  };
  it("returns eligible gems from several cities of the country (case/alias/code spellings), none of the rest", async () => {
    assert.deepEqual((await run({ countryCode: "IS" })).ids, ["is1", "is2", "is3"]);
    assert.deepEqual((await run({ countryCode: "NL" })).ids, ["nl1"], "alias Holland");
  });
  it("applies in the query BEFORE the over-fetch limit: matches behind a page of newer unrelated rows still appear", async () => {
    // limit 1 → the service reads limit*3 = 3 rows; four Japanese rows precede the Icelandic ones in table order.
    const { ids, captured } = await run({ countryCode: "IS", limit: 1 });
    assert.equal(ids.length, 1);
    assert.ok(ids[0].startsWith("is"), "an Icelandic gem, not the first rows of the table");
    assert.ok(captured[0].ops.some((o) => o[0] === "or" && /country\.ilike/.test(o[1])), "the predicate is in the query");
    assert.equal(captured.length, 1, "one read, not one per city");
  });
  it("a blank or unknown country matches nothing (no authoritative fact), and the city path is unchanged", async () => {
    assert.deepEqual((await run({ countryCode: "IS" })).ids.filter((i) => i.startsWith("x")), []);
    const city = await run({ city: "Lisbon" });
    assert.deepEqual(city.ids, ["pt1", "us1"], "city-only keeps its old meaning");
    assert.ok(!city.captured[0].ops.some((o) => o[0] === "or"));
  });
  it("same-named cities in different countries stay separate when both are given", async () => {
    assert.deepEqual((await run({ city: "Lisbon", countryCode: "PT" })).ids, ["pt1"]);
    assert.deepEqual((await run({ countryCode: "NO" })).ids, []);
  });
});

// ── 2. Events ────────────────────────────────────────────────────────────────
function ev(id: string, city: string | null, country: string | null, startsAt: string, extra: Row = {}): Row {
  return {
    id, host_id: AUTHOR, title: `Event ${id}`, description: "", location_name: null, starts_at: startsAt, ends_at: null,
    visibility: "public", state: "open", city, country, going_count: 0, tags: [], created_at: startsAt, updated_at: startsAt, ...extra,
  };
}
describe("2. GET /api/events country scope", () => {
  let url: string; let close: () => Promise<void>;
  const captured: Captured[] = [];
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
  const db: Record<string, Row[]> = {
    profiles: [{ id: AUTHOR, name: "Host", handle: "host" }],
    events: [
      // Earlier-starting unrelated rows come first in the DB order.
      ev("jp1", "Tokyo", "Japan", day(1)), ev("jp2", "Kyoto", "Japan", day(2)), ev("jp3", "Osaka", "Japan", day(3)),
      ev("is1", "Reykjavik", "Iceland", day(10)), ev("is2", "Akureyri", "IS", day(11)),
      ev("pt1", "Lisbon", "Portugal", day(12)), ev("us1", "Lisbon", "United States", day(13)),
      ev("nl1", "Utrecht", "Holland", day(14)),
      ev("draft1", "Reykjavik", "Iceland", day(15), { state: "draft" }),
      ev("priv1", "Reykjavik", "Iceland", day(16), { visibility: "invite_only" }),
      ev("none1", "Reykjavik", null, day(17)),
    ],
  };
  before(async () => {
    invalidateFlagsCache();
    _setTestClient(makeClient(db, captured) as any, true);
    const { default: router } = await import("../routes/events.js");
    ({ url, close } = await serve(router));
  });
  after(async () => { await close(); _setTestClient(null as any, false); });
  const ids = async (qs: string) => { const r = await get(url, `/api/events?${qs}`); return { status: r.status, body: (await r.json()) as any }; };

  it("lists events from several cities of the country; excludes other countries, drafts, non-public and unlabelled rows", async () => {
    const { status, body } = await ids("countryCode=IS&limit=10");
    assert.equal(status, 200);
    assert.deepEqual((body.events as any[]).map((e) => e.id).sort(), ["is1", "is2"]);
  });
  it("applies before the pool limit and reads once", async () => {
    captured.length = 0;
    await ids("countryCode=NL");
    const reads = captured.filter((c) => c.table === "events");
    assert.equal(reads.length, 1);
    assert.ok(reads[0].ops.some((o) => o[0] === "or" && /country\.ilike\."holland"/i.test(o[1])), "alias label in the query predicate");
  });
  it("same-name city in two countries stays separate; city-only path is unchanged", async () => {
    assert.deepEqual(((await ids("city=Lisbon&countryCode=PT")).body.events as any[]).map((e) => e.id), ["pt1"]);
    assert.deepEqual(((await ids("city=Lisbon")).body.events as any[]).map((e) => e.id).sort(), ["pt1", "us1"]);
  });
  it("no match → an empty list; a malformed code is refused (400), never served as the general list", async () => {
    assert.deepEqual((await ids("countryCode=FJ")).body.events, []);
    for (const bad of ["Iceland", "ZZ", "I"]) assert.equal((await ids(`countryCode=${bad}`)).status, 400, bad);
  });
});

// ── 3. Pulse ─────────────────────────────────────────────────────────────────
const GEO = (cc: string, city: string, country: string, vis = "city_only"): Row => ({ location_visibility: vis, city, district: null, country, country_code: cc, venue_name: null, hotel_blur_applied: false });
let t = 1_000;
function post(id: string, geo: Row | null, over: Row = {}): Row {
  const created = new Date(Date.UTC(2026, 5, 1, 0, 0, t++)).toISOString();
  return {
    id, author_id: AUTHOR, trip_id: null, content: `post ${id}`, media_urls: [], visibility: "public", status: "active", post_status: "published",
    created_at: created, updated_at: created, location_name: null, location_city: geo?.city ?? null, location_country: geo?.country ?? null,
    location_source: "gps", canonical_place_id: null, location_privacy_mode: "none", post_media: [], pulse_geo_tags: geo ? [geo] : [],
    profiles: { id: AUTHOR, username: "author", display_name: "Ana", name: null, full_name: null, avatar_url: null, verified: false, is_official: false },
    ...over,
  };
}
describe("3. GET /api/pulse destination scope", () => {
  let url: string; let close: () => Promise<void>;
  const captured: Captured[] = [];
  const posts: Row[] = [
    post("is-old-reyk", GEO("IS", "Reykjavik", "Iceland")),
    post("is-old-akur", GEO("IS", "Akureyri", "Iceland", "venue_tagged")),
    post("pt-lisbon", GEO("PT", "Lisbon", "Portugal")),
    post("us-lisbon", GEO("US", "Lisbon", "United States")),
    post("is-hidden", GEO("IS", "Reykjavik", "Iceland", "hidden")),
    post("is-exact", GEO("IS", "Reykjavik", "Iceland", "exact_hidden")),
    post("is-conflict", GEO("IS", "Reykjavik", "Iceland"), { location_country: "Norway" }),
    post("is-blocked", GEO("IS", "Reykjavik", "Iceland"), { author_id: BLOCKED }),
    post("is-hiddenbyme", GEO("IS", "Reykjavik", "Iceland")),
    post("is-notag", null, { location_city: "Reykjavik", location_country: "Iceland" }),
    post("is-private", GEO("IS", "Reykjavik", "Iceland"), { author_id: "d0d0d0d0-dddd-dddd-dddd-000000000004", profiles: { id: "d0d0d0d0-dddd-dddd-dddd-000000000004", username: "priv" } }),
    // A full page of NEWER unrelated posts.
    ...Array.from({ length: 6 }, (_, i) => post(`jp-${i}`, GEO("JP", "Tokyo", "Japan"))),
  ];
  const db: Record<string, Row[]> = {
    posts,
    blocks: [{ id: "1", blocker_id: VIEWER, blocked_id: BLOCKED }],
    post_hides: [{ user_id: VIEWER, post_id: "is-hiddenbyme" }],
    profiles: [{ id: "d0d0d0d0-dddd-dddd-dddd-000000000004", is_private: true }],
    discovery_places: [],
  };
  before(async () => {
    invalidateFlagsCache();
    _setTestClient(makeClient(db, captured) as any, true);
    const { default: router } = await import("../routes/pulse.js");
    ({ url, close } = await serve(router));
  });
  after(async () => { await close(); _setTestClient(null as any, false); });
  const pulse = async (qs: string) => { const r = await get(url, `/api/pulse?${qs}`); return { status: r.status, body: (await r.json()) as any }; };
  const idsOf = (b: any) => (b.posts as any[]).map((p) => p.id).sort();

  it("BEFORE: with no scope the page is the six newest posts, none of them Icelandic (the unscoped feed is unchanged)", async () => {
    const { body } = await pulse("limit=6");
    assert.deepEqual(idsOf(body), ["jp-0", "jp-1", "jp-2", "jp-3", "jp-4", "jp-5"]);
    const s = captured.filter((c) => c.table === "posts").at(-1)!;
    assert.ok(!/!inner/.test(s.select), "the general select is not changed");
  });
  it("country scope finds the Icelandic posts behind that page, from both cities, and only the visible ones", async () => {
    const { status, body } = await pulse("scope=destination&countryCode=IS&limit=6");
    assert.equal(status, 200);
    assert.deepEqual(idsOf(body), ["is-old-akur", "is-old-reyk"]);
    // hidden-visibility tag, exact_hidden tag, conflicting label, blocked author, viewer's hide, untagged post and private author are all absent
  });
  it("the predicates are in the query (tag country + visibility, !inner embed) and run once — not once per city or post", async () => {
    captured.length = 0;
    await pulse("scope=destination&countryCode=IS&limit=6");
    const reads = captured.filter((c) => c.table === "posts");
    assert.equal(reads.length, 1);
    assert.match(reads[0].select, /pulse_geo_tags!inner\(/);
    assert.ok(reads[0].ops.some((o) => o[0] === "eq" && o[1] === "pulse_geo_tags.country_code" && o[2] === "IS"));
    assert.ok(reads[0].ops.some((o) => o[0] === "in" && o[1] === "pulse_geo_tags.location_visibility"));
  });
  it("city regression: a city guide's posts are the city's posts — same-name city in another country is excluded with a code, the other city of the country is excluded", async () => {
    assert.deepEqual(idsOf((await pulse("scope=destination&city=Reykjavik&limit=6")).body), ["is-old-reyk"]);
    assert.deepEqual(idsOf((await pulse("scope=destination&city=Lisbon&countryCode=PT&limit=6")).body), ["pt-lisbon"]);
    assert.deepEqual(idsOf((await pulse("scope=destination&city=Lisbon&limit=6")).body), ["pt-lisbon", "us-lisbon"]);
    assert.deepEqual(idsOf((await pulse("scope=destination&city=reykjavik%2C%20Iceland&limit=6")).body), ["is-old-reyk"], "'City, Region' hint reduces to the city, case-insensitively");
  });
  it("no match → an empty page (and no place cards invented for a country)", async () => {
    const { body } = await pulse("scope=destination&countryCode=FJ");
    assert.deepEqual(body.posts, []);
    assert.deepEqual(body.placeCards, []);
  });
  it("a scope that cannot be honoured is refused, not served as the general feed", async () => {
    for (const qs of ["scope=destination", "scope=destination&countryCode=Iceland", "scope=destination&countryCode=ZZ", "countryCode=IS", "scope=world&countryCode=IS"]) {
      assert.equal((await pulse(qs)).status, 400, qs);
    }
  });
  it("a `%`/`_` in a city name is a literal, not a wildcard", async () => {
    assert.deepEqual((await pulse("scope=destination&city=R%25")).body.posts, []);
  });
});
