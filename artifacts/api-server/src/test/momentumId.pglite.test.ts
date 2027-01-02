import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

test("Discovery snapshot IDs localize new writes, preserve old IDs and keep upserts stable", async () => {
  const db = new PGlite();
  const tables = ["place_momentum", "area_momentum"];
  const migration = readFileSync(
    new URL("../migrations/4498_localize_momentum_index_writes.sql", import.meta.url), "utf8");
  const v4 = "01900000-1111-4111-8111-111111111111";
  try {
    for (const table of tables) {
      await db.exec(`
        CREATE TABLE ${table} (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          k integer, computed_at int, x int, UNIQUE (k,computed_at));
        INSERT INTO ${table} VALUES ('${v4}',0,0,0);
        ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
      `);
    }
    await db.exec("BEGIN;" + migration + "COMMIT;");
    await db.exec("BEGIN;" + migration + "COMMIT;");
    for (const table of tables) {
      const before = Date.now();
      const result = await db.query<{id: string}>(`
        INSERT INTO ${table} (k,computed_at,x) SELECT n,1,0 FROM generate_series(1,2048) AS n
        RETURNING id::text`);
      const after = Date.now();
      const ids = result.rows.map(r => r.id);
      assert.equal(new Set(ids).size, 2048);
      for (const id of ids) {
        assert.match(id, /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
        const at = Number.parseInt(id.replaceAll("-", "").slice(0,12), 16);
        assert.ok(before <= at && at <= after);
      }
      const replay = await db.query<{id: string}>(`
        INSERT INTO ${table} (k,computed_at,x) VALUES (0,0,1),(1,1,1)
        ON CONFLICT (k,computed_at) DO UPDATE SET x=excluded.x RETURNING id::text`);
      assert.deepEqual(replay.rows.map(r => r.id), [v4, ids[0]]);
      assert.equal((await db.query<{ relrowsecurity: boolean }>(`SELECT relrowsecurity FROM pg_class WHERE oid='${table}'::regclass`)).rows[0]?.relrowsecurity, true);
    }
  } finally {
    await db.close();
  }
});
