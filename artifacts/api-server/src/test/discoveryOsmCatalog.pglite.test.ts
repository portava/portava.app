/**
 * Migration 4466, the shared map tiles of the place backup, and the lookup function without them.
 * The table is a cache: it can be rebuilt from public map data, and the lookup works without it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { serverCatalog } from "../../../../supabase/functions/discovery-photon/catalog.ts";

const root = new URL("../../../../", import.meta.url);
const up = readFileSync(new URL("docs/qualification/migration-crosswalk-dec18/held/4466_discovery_osm_catalog.sql", root), "utf8");
const down = readFileSync(new URL("docs/qualification/migration-crosswalk-dec18/held/2026-12-28-4466-discovery-osm-catalog-rollback.sql", root), "utf8");

async function database(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE TABLE schema_migration_ledger(filename text PRIMARY KEY);`);
  return db;
}
const tile = (key: string, build = "20261220", date = "2026-12-19", payload = "x") => ({ tile_key: key, build, data_date: date, payload });
const store = async (db: PGlite, ...tiles: object[]) =>
  (await db.query<{ n: number }>("SELECT public.store_discovery_osm_tiles($1::jsonb) AS n", [JSON.stringify(tiles)])).rows[0]!.n;
const one = async (db: PGlite, sql: string) => Object.values((await db.query<Record<string, unknown>>(sql)).rows[0]!)[0];

test("4466: only the server reads and writes, a newer build replaces an older one, old and surplus tiles go", async () => {
  const db = await database();
  try {
    await db.exec(up);
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      await assert.rejects(db.query("SELECT 1 FROM public.discovery_osm_catalog"), /permission denied/);
      await assert.rejects(store(db, tile("15/1/1")), /permission denied/);
      await db.exec("RESET ROLE");
    }
    await db.exec("SET ROLE service_role");
    assert.equal(await store(db, tile("15/1/1"), tile("14/1/1")), 2);
    assert.equal(await store(db, tile("15/1/1", "20261219", "2026-12-18")), 0, "an older build is refused");
    assert.equal(await store(db, tile("15/1/1", "20261221", "2026-12-18")), 0, "a newer build with older data too");
    assert.equal(await store(db, tile("15/1/1", "20261221", "2026-12-20", "y")), 1);
    assert.equal(await one(db, "SELECT payload FROM public.discovery_osm_catalog WHERE tile_key='15/1/1'"), "y");
    await assert.rejects(store(db), /Invalid catalog batch/);
    await assert.rejects(store(db, ...[1, 2, 3, 4, 5, 6].map((n) => tile(`15/2/${n}`))), /Invalid catalog batch/);
    await assert.rejects(store(db, tile("user/1")), /violates check constraint/);

    await db.exec("UPDATE public.discovery_osm_catalog SET refreshed_at = now() - interval '15 days' WHERE tile_key='14/1/1'");
    await db.exec("INSERT INTO public.discovery_osm_catalog(tile_key,build,data_date,payload) SELECT '15/9/'||n,'20261220','2026-12-19','x' FROM generate_series(1,4100) n");
    await store(db, tile("15/3/3"));
    assert.equal(await one(db, "SELECT count(*)::int FROM public.discovery_osm_catalog"), 4096);
    assert.equal(await one(db, "SELECT count(*)::int FROM public.discovery_osm_catalog WHERE tile_key='14/1/1'"), 0);
  } finally { await db.close(); }
});

test("4466 stops where its objects exist already, with or without a receipt", async () => {
  const db = await database();
  try {
    await db.exec(up);
    await assert.rejects(db.exec(up), /already exists/);
  } finally { await db.close(); }
});

test("the rollback takes both objects and the receipt away, and refuses another text of the function", async () => {
  const db = await database();
  try {
    await assert.rejects(db.exec(down), /ROLLBACK REFUSED \(4466\)/);
    await db.exec("ROLLBACK");
    await db.exec(up);
    await db.exec("INSERT INTO schema_migration_ledger VALUES ('4466_discovery_osm_catalog.sql'),('4467_rab_one_change_decision.sql')");
    await db.exec(down);
    assert.equal(await one(db, "SELECT to_regclass('public.discovery_osm_catalog')"), null);
    assert.equal(await one(db, "SELECT count(*)::int FROM pg_proc WHERE proname='store_discovery_osm_tiles'"), 0);
    assert.equal(await one(db, "SELECT string_agg(filename,',') FROM schema_migration_ledger"), "4467_rab_one_change_decision.sql");
    await db.exec(up);
    await db.exec("CREATE OR REPLACE FUNCTION public.store_discovery_osm_tiles(batch jsonb) RETURNS integer LANGUAGE sql AS 'SELECT 0'");
    await assert.rejects(db.exec(down), /ROLLBACK REFUSED \(4466\)/);
    await db.exec("ROLLBACK");
    assert.notEqual(await one(db, "SELECT to_regclass('public.discovery_osm_catalog')"), null);
  } finally { await db.close(); }
});

test("without the table the function's reads and writes fail as errors, which its caller answers by reading the map", async (t) => {
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    asked.push(new URL(String(input)).pathname);
    return new Response(JSON.stringify({ code: "PGRST205" }), { status: 404 });
  });
  const catalog = serverCatalog("https://abcdefghijklmnopqrst.supabase.co", "test-only")!;
  await assert.rejects(catalog.load(["15/1/1"], AbortSignal.timeout(1000)), /Catalog read failed/);
  await assert.rejects(catalog.save([{ tile_key: "15/1/1", build: "20261220", data_date: "2026-12-19", rows: [["N", 1, 1, 1, "cafe", "A"]] }]), /Catalog write failed/);
  assert.deepEqual(asked, ["/rest/v1/discovery_osm_catalog", "/rest/v1/rpc/store_discovery_osm_tiles"]);
  // Its caller runs on Deno and cannot be loaded here. Both calls must stay caught there.
  const archive = readFileSync(new URL("supabase/functions/discovery-photon/archive.ts", root), "utf8");
  assert.match(archive, /catalog\?\.load\(\[\.\.\.area\.keys\(\)\], signal\)\.catch\(/);
  assert.match(archive, /catalog\.save\(fresh\)\.catch\(/);
});
