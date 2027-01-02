/**
 * Migration 4377 (public.memory_public_feed_scoped) against a real, disposable
 * PostgreSQL: a fresh cluster is created in a temporary directory with initdb,
 * answers on a unix socket only, and is removed afterwards. Nothing else is
 * touched. Skipped when the PostgreSQL binaries are not installed.
 *
 * Run: node --import tsx/esm --test src/test/memoryPublicFeedScoped.pg.test.ts
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { scopedFeedPort } from "./helpers/memoryScopedFeedPort.js";

const BIN = ["/opt/homebrew/opt/postgresql@17/bin", "/opt/homebrew/opt/postgresql@16/bin", "/opt/homebrew/bin", "/usr/local/bin"]
  .find((d) => existsSync(join(d, "initdb")) && existsSync(join(d, "pg_ctl")));
const migration = readFileSync(new URL("../migrations/4377_memory_public_feed_scoped.sql", import.meta.url), "utf8");
const migration2338 = readFileSync(new URL("../migrations/2338_memory_location_precision.sql", import.meta.url), "utf8");

const V = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";   // viewer
const O = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";   // an owner
const BL = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";  // a blocked owner
const CA = "c0000000-0000-4000-8000-00000000000a";
const CB = "c0000000-0000-4000-8000-00000000000b";
const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;

const COLUMNS = `
  id uuid PRIMARY KEY, owner_id uuid NOT NULL, title text, caption text, visibility text NOT NULL,
  allowed_user_ids uuid[] NOT NULL DEFAULT '{}', hidden_user_ids uuid[] NOT NULL DEFAULT '{}',
  trip_id uuid, event_id uuid, place_id text, location_city text, location_country text,
  location_lat numeric, location_lng numeric, canonical_location_id uuid,
  starts_at timestamptz, ends_at timestamptz, state text NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()`;

describe("4377 memory_public_feed_scoped on a disposable PostgreSQL", { skip: !BIN, concurrency: 1 }, () => {
  let dir = ""; let sock = ""; let admin: pg.Client;
  const connect = async (database: string) => { const c = new pg.Client({ host: sock, database, user: "postgres" }); await c.connect(); return c; };
  const rows = (r: { rows: any[] }) => r.rows;

  before(async () => {
    dir = mkdtempSync("/tmp/mp-") /* short: a unix socket path is limited to ~100 characters */;
    sock = join(dir, "s"); execFileSync("mkdir", [sock]);
    execFileSync(join(BIN!, "initdb"), ["-D", join(dir, "data"), "-U", "postgres", "--auth=trust", "-E", "UTF8", "--locale=C"], { stdio: "ignore", env: { ...process.env, LC_ALL: "C" } });
    const started = spawnSync(join(BIN!, "pg_ctl"), ["-D", join(dir, "data"), "-o", `-c listen_addresses='' -c unix_socket_directories='${sock}' -c fsync=off`, "-w", "start", "-l", join(dir, "log")], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
    assert.equal(started.status, 0, started.stderr + started.stdout + (existsSync(join(dir, "log")) ? readFileSync(join(dir, "log"), "utf8") : ""));
    admin = await connect("postgres");
    await admin.query("CREATE DATABASE fx");
    await admin.end();
    admin = await connect("fx");
    await admin.query(`
      CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      CREATE TABLE public.memories (${COLUMNS}, location_precision text NOT NULL DEFAULT 'exact');
      CREATE TABLE public.blocks (blocker_id uuid NOT NULL, blocked_id uuid NOT NULL);
      GRANT SELECT ON public.memories, public.blocks TO service_role;`);
  });
  after(async () => {
    try { await admin?.end(); } catch { /* closed */ }
    if (dir) {
      spawnSync(join(BIN!, "pg_ctl"), ["-D", join(dir, "data"), "-m", "immediate", "stop"], { stdio: "ignore" });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const asService = async <T>(f: () => Promise<T>) => { await admin.query("SET ROLE service_role"); try { return await f(); } finally { await admin.query("RESET ROLE"); } };
  const call = (a: Partial<Record<"viewer" | "limit" | "at" | "cid" | "canonical" | "city" | "country", any>>) => asService(async () => rows(await admin.query(
    "SELECT *, created_at::text AS created_at_text FROM public.memory_public_feed_scoped($1::uuid,$2::int,$3::timestamptz,$4::uuid,$5::uuid,$6::text,$7::text)",
    ["viewer" in a ? a.viewer : V, a.limit ?? 50, a.at ?? null, a.cid ?? null, a.canonical ?? null, a.city ?? null, a.country ?? null])));
  const seed = async (list: any[]) => {
    await admin.query("TRUNCATE public.memories, public.blocks");
    for (const r of list) {
      await admin.query(
        `INSERT INTO public.memories (id, owner_id, title, visibility, hidden_user_ids, location_city, location_country, canonical_location_id, location_precision, state, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [r.id, r.owner_id ?? O, r.title ?? r.id, r.visibility ?? "public", r.hidden_user_ids ?? [], r.location_city ?? null, r.location_country ?? null,
          r.canonical_location_id ?? null, r.location_precision ?? "exact", r.state ?? "published", r.created_at]);
    }
  };

  it("is skipped, with a notice and no error, where memories.location_precision does not exist", async () => {
    const c = await connect("postgres");
    try {
      await c.query(`CREATE DATABASE bare`); } finally { await c.end(); }
    const b = await connect("bare");
    try {
      await b.query(`CREATE ROLE IF NOT EXISTS_ignored_check NOLOGIN`).catch(() => {});
      await b.query(`CREATE TABLE public.memories (${COLUMNS}); CREATE TABLE public.blocks (blocker_id uuid, blocked_id uuid)`);
      await b.query(migration);
      const fn = await b.query("SELECT 1 FROM pg_proc WHERE proname='memory_public_feed_scoped'");
      assert.equal(fn.rowCount, 0);
    } finally { await b.end(); }
  });

  it("applies after 2338's function exists and leaves it, and its grants, untouched", async () => {
    await admin.query(`CREATE FUNCTION public.memory_public_feed(p_viewer uuid, p_limit integer DEFAULT 30, p_cursor timestamptz DEFAULT NULL)
      RETURNS SETOF public.memories LANGUAGE sql STABLE AS $$ SELECT * FROM public.memories WHERE false $$;
      REVOKE ALL ON FUNCTION public.memory_public_feed(uuid, integer, timestamptz) FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION public.memory_public_feed(uuid, integer, timestamptz) TO service_role`);
    const before2338 = rows(await admin.query("SELECT prosrc, proacl::text FROM pg_proc WHERE proname='memory_public_feed'"));
    await admin.query(migration);
    await admin.query(migration); // re-runnable
    assert.deepEqual(rows(await admin.query("SELECT prosrc, proacl::text FROM pg_proc WHERE proname='memory_public_feed'")), before2338);
    const acl = rows(await admin.query(`SELECT has_function_privilege('anon', f, 'EXECUTE') a, has_function_privilege('authenticated', f, 'EXECUTE') u,
      has_function_privilege('service_role', f, 'EXECUTE') s FROM (SELECT 'public.memory_public_feed_scoped(uuid,integer,timestamptz,uuid,uuid,text,text)'::regprocedure f) x`))[0];
    assert.deepEqual(acl, { a: false, u: false, s: true });
    const meta = rows(await admin.query("SELECT prosecdef, provolatile FROM pg_proc WHERE proname='memory_public_feed_scoped'"))[0];
    assert.deepEqual(meta, { prosecdef: false, provolatile: "s" });
  });

  it("returns nothing for a call that names no place", async () => {
    await seed([{ id: id(1), created_at: "2026-01-01T00:00:00Z", location_city: "Paris", location_country: "FR" }]);
    assert.deepEqual(await call({}), []);
  });

  it("matches by canonical id, then city, then country, with the stated country constraint", async () => {
    await seed([
      { id: id(1), title: "A", canonical_location_id: CA, location_city: "Paris", location_country: "FR", created_at: "2026-01-05T00:00:00Z" },
      { id: id(2), title: "B", canonical_location_id: CB, location_city: "Paris", location_country: "FR", created_at: "2026-01-04T00:00:00Z" },
      { id: id(3), title: "TX", location_city: "Paris", location_country: "US", created_at: "2026-01-03T00:00:00Z" },
      { id: id(4), title: "Rome", location_city: "Rome", location_country: "IT", created_at: "2026-01-02T00:00:00Z" },
    ]);
    const t = async (a: any) => (await call(a)).map((r) => r.title);
    assert.deepEqual(await t({ canonical: CA }), ["A"]);
    assert.deepEqual(await t({ canonical: CA, country: "IT" }), []);
    assert.deepEqual(await t({ canonical: CA, city: "Paris" }), ["A"]);
    assert.deepEqual(await t({ city: "Paris", country: "FR" }), ["A", "B"]);
    assert.deepEqual(await t({ city: "Paris" }), ["A", "B", "TX"]);
    assert.deepEqual(await t({ country: "FR" }), ["A", "B"]);
    assert.deepEqual(await t({ city: "Oslo", country: "NO" }), []);
    assert.deepEqual(await t({ canonical: "c0000000-0000-4000-8000-0000000000ff" }), []);
  });

  it("compares text literally: % and _ are not wildcards, case and accents count", async () => {
    await seed([
      { id: id(1), title: "pct", location_city: "50%", location_country: "FR", created_at: "2026-01-05T00:00:00Z" },
      { id: id(2), title: "500", location_city: "500", location_country: "FR", created_at: "2026-01-04T00:00:00Z" },
      { id: id(3), title: "us", location_city: "a_b", location_country: "FR", created_at: "2026-01-03T00:00:00Z" },
      { id: id(4), title: "axb", location_city: "axb", location_country: "FR", created_at: "2026-01-02T00:00:00Z" },
      { id: id(5), title: "zur", location_city: "Zürich", location_country: "CH", created_at: "2026-01-01T00:00:00Z" },
    ]);
    const t = async (city: string) => (await call({ city })).map((r) => r.title);
    assert.deepEqual(await t("50%"), ["pct"]);
    assert.deepEqual(await t("5%"), []);
    assert.deepEqual(await t("%"), []);
    assert.deepEqual(await t("a_b"), ["us"]);
    assert.deepEqual(await t("a\\_b"), []);
    assert.deepEqual(await t("Zürich"), ["zur"]);
    assert.deepEqual(await t("zürich"), []);
  });

  it("matches only at the precision the owner lets a viewer see, and exempts the owner's own", async () => {
    const rungs = ["exact", "venue", "neighborhood", "city", "country", "hidden"];
    await seed([
      ...rungs.map((r, i) => ({ id: id(10 + i), title: r, location_precision: r, canonical_location_id: CA, location_city: "Paris", location_country: "FR", created_at: `2026-01-0${9 - i}T00:00:00Z` })),
      { id: id(30), title: "mine-country", owner_id: V, location_precision: "country", canonical_location_id: CA, location_city: "Paris", location_country: "FR", created_at: "2026-01-01T00:00:00Z" },
    ]);
    const t = async (a: any) => (await call(a)).map((r) => r.title);
    assert.deepEqual(await t({ canonical: CA }), ["exact", "venue", "mine-country"]);
    assert.deepEqual(await t({ city: "Paris" }), ["exact", "venue", "neighborhood", "city", "mine-country"]);
    assert.deepEqual(await t({ country: "FR" }), ["exact", "venue", "neighborhood", "city", "country", "mine-country"]);
  });

  it("keeps the public-only predicates: state, visibility, hidden viewer, two-way blocks", async () => {
    await seed([
      { id: id(1), title: "ok", created_at: "2026-01-09T00:00:00Z", location_city: "Paris", location_country: "FR" },
      { id: id(2), title: "only_me", visibility: "only_me", created_at: "2026-01-08T00:00:00Z", location_city: "Paris", location_country: "FR" },
      { id: id(3), title: "draft", state: "draft", created_at: "2026-01-07T00:00:00Z", location_city: "Paris", location_country: "FR" },
      { id: id(4), title: "hidden", hidden_user_ids: [V], created_at: "2026-01-06T00:00:00Z", location_city: "Paris", location_country: "FR" },
      { id: id(5), title: "blocked-by-me", owner_id: BL, created_at: "2026-01-05T00:00:00Z", location_city: "Paris", location_country: "FR" },
      { id: id(6), title: "blocks-me", owner_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", created_at: "2026-01-04T00:00:00Z", location_city: "Paris", location_country: "FR" },
    ]);
    await admin.query("INSERT INTO public.blocks VALUES ($1,$2),($3,$4)", [V, BL, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", V]);
    assert.deepEqual((await call({ city: "Paris" })).map((r) => r.title), ["ok"]);
    assert.deepEqual(await call({ city: "Paris", viewer: null as any }), []);
    // a different viewer is not hidden from "hidden" and does not share the blocks
    const other = (await call({ city: "Paris", viewer: "99999999-9999-4999-8999-999999999999" })).map((r) => r.title);
    assert.deepEqual(other, ["ok", "hidden", "blocked-by-me", "blocks-me"]);
  });

  it("applies the page limit after the place, and pages by (created_at, id) without gaps through ties and microseconds", async () => {
    const list: any[] = [];
    for (let i = 0; i < 40; i++) list.push({ id: id(100 + i), title: `Rome${i}`, location_city: "Rome", location_country: "IT", created_at: new Date(Date.UTC(2026, 1, 1 + (i % 28), 0, 0, 0)).toISOString() });
    const parisStamps = ["2026-01-05T00:00:00Z", "2026-01-04T00:00:00.123456Z", "2026-01-04T00:00:00.123456Z", "2026-01-04T00:00:00.123456Z", "2026-01-01T00:00:00Z"];
    parisStamps.forEach((at, i) => list.push({ id: id(200 + i), title: `Paris${i}`, location_city: "Paris", location_country: "FR", created_at: at }));
    await seed(list);
    const seen: string[] = []; let at: string | null = null; let cid: string | null = null;
    for (let page = 0; page < 10; page++) {
      const got = await call({ limit: 2, city: "Paris", at, cid });
      if (got.length === 0) break;
      assert.ok(got.length <= 2);
      seen.push(...got.map((r) => r.title));
      const last = got[got.length - 1];
      at = last.created_at_text; // full microseconds, as PostgREST serializes them; a JS Date would drop them
      cid = last.id;
      if (page === 0) assert.equal(got.length, 2, "the first page is full of matches, not of newer unrelated rows");
    }
    assert.deepEqual([...seen].sort(), ["Paris0", "Paris1", "Paris2", "Paris3", "Paris4"]);
    assert.equal(new Set(seen).size, 5);
  });

  it("agrees with the in-process port the route tests use, over a generated matrix", async () => {
    let seedN = 7; const rnd = (n: number) => { seedN = (seedN * 1103515245 + 12345) & 0x7fffffff; return seedN % n; };
    const cities = ["Paris", "Rome", "Zürich", "50%", "a_b"]; const countries = ["FR", "IT", "US", "CH"]; const rungs = ["exact", "venue", "neighborhood", "city", "country", "hidden"];
    const list: any[] = [];
    for (let i = 0; i < 80; i++) list.push({
      id: id(1000 + i), owner_id: rnd(6) === 0 ? V : O, visibility: rnd(8) === 0 ? "only_me" : "public", state: rnd(9) === 0 ? "draft" : "published",
      hidden_user_ids: rnd(10) === 0 ? [V] : [], location_city: cities[rnd(5)], location_country: countries[rnd(4)], location_precision: rungs[rnd(6)],
      canonical_location_id: rnd(2) ? CA : (rnd(2) ? CB : null), created_at: `2026-01-${String(1 + rnd(5)).padStart(2, "0")}T00:00:00.000Z`,
    });
    await seed(list);
    for (const a of [{ canonical: CA }, { city: "Paris", country: "FR" }, { country: "IT" }, { city: "a_b" }, { canonical: CB, country: "US" }, { city: "50%", limit: 3 }]) {
      const sql = (await call(a)).map((r) => r.id);
      const port = scopedFeedPort(list.map((r) => ({ ...r, hidden_user_ids: r.hidden_user_ids ?? [] })), {
        p_viewer: V, p_limit: (a as any).limit ?? 50, p_cursor_at: null, p_cursor_id: null, p_canonical: (a as any).canonical ?? null, p_city: (a as any).city ?? null, p_country: (a as any).country ?? null,
      }, []).map((r) => r.id);
      assert.deepEqual(sql, port, JSON.stringify(a));
    }
  });

  it("rolls back by dropping only the new function", async () => {
    await admin.query("DROP FUNCTION IF EXISTS public.memory_public_feed_scoped(uuid, integer, timestamptz, uuid, uuid, text, text)");
    assert.equal(rows(await admin.query("SELECT 1 FROM pg_proc WHERE proname='memory_public_feed_scoped'")).length, 0);
    assert.equal(rows(await admin.query("SELECT 1 FROM pg_proc WHERE proname='memory_public_feed'")).length, 1);
    const header = migration.split("\n").filter((l) => l.startsWith("--   DROP FUNCTION")).join("");
    assert.ok(header.includes("memory_public_feed_scoped(uuid, integer, timestamptz, uuid, uuid, text, text)"), "the documented rollback names this signature");
    await admin.query(migration); // and it re-applies
    assert.equal(rows(await admin.query("SELECT 1 FROM pg_proc WHERE proname='memory_public_feed_scoped'")).length, 1);
    void migration2338;
  });
});
