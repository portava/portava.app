import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

test("old and current Compass jobs return identical behavior without scanning ranker telemetry", async () => {
  const db = new PGlite();
  try {
    const sql = (name: string) => readFileSync(new URL("../migrations/" + name + ".sql", import.meta.url), "utf8");
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE rank_events(id bigint PRIMARY KEY, user_id uuid, item_id text, outcome text, item_kind text, served_at timestamptz);
      GRANT SELECT ON rank_events TO service_role;
      INSERT INTO rank_events SELECT n, '11111111-1111-4111-8111-111111111111', 'p', 'analytics', 'place', now() FROM generate_series(1,2500) n;
      INSERT INTO rank_events VALUES
        (2501,'11111111-1111-4111-8111-111111111111','p','tap','place','2026-09-01 23:30:00Z'),
        (2502,'11111111-1111-4111-8111-111111111111','p','tap','gem','2026-09-02 00:10:00Z'),
        (2503,'11111111-1111-4111-8111-111111111111','p','impression','gem',now()),
        (2504,'11111111-1111-4111-8111-111111111111','q','save','place',now());
    `);
    await db.exec(sql("3921_graph_behavior_observations"));
    await db.exec("BEGIN;"+sql("4467_rank_events_behavior_observations")+"COMMIT; ANALYZE rank_events;");
    const legacy = "SELECT * FROM graph_behavior_observations WHERE outcome <> 'impression'";
    const current = legacy + " AND outcome <> 'analytics'";
    const order = " ORDER BY obs_key LIMIT 500";
    const expected = (await db.query(current + order)).rows;
    assert.equal(expected.length, 2);
    const migrate = "BEGIN;"+sql("4471_exclude_graph_ranker_telemetry")+"COMMIT;";
    await db.exec(migrate);
    await db.exec(migrate);
    await db.exec("SET ROLE service_role");
    assert.deepEqual((await db.query(legacy + order)).rows, expected);
    assert.deepEqual((await db.query(current + order)).rows, expected);
    assert.equal((await db.query(legacy + " AND item_id IN ('p')" + order)).rows.length, 1);
    assert.equal((await db.query("SELECT * FROM graph_behavior_observations WHERE outcome='impression'")).rows.length, 1);
    assert.deepEqual((await db.query("SELECT count(*)::int AS n FROM rank_events WHERE outcome='analytics'")).rows, [{ n: 2500 }]);
    for (const role of ["anon", "authenticated"]) {
      await db.exec("RESET ROLE; SET ROLE " + role);
      await assert.rejects(db.query(legacy + order), /permission denied/);
    }
  } finally { await db.close(); }
});
