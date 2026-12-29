import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { patchStyleSchema, readStampStyles, visibleFront } from "../services/passport/stampStyles.js";

const id = "11111111-1111-4111-a111-111111111111";
const owner = "22222222-2222-4222-a222-222222222222";
const other = "33333333-3333-4333-a333-333333333333";
const style = { light: "night", activity: "cafe", district: "Asakusa" };

test("a stamp owns its front, including concurrency checks and durable resets", async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO anon, authenticated;
      CREATE TABLE user_stamps(id uuid PRIMARY KEY, user_id uuid, is_revoked boolean, city text);
      INSERT INTO user_stamps VALUES ('${id}', '${owner}', false, 'Tokyo');
      GRANT SELECT, UPDATE ON user_stamps TO service_role;`);
    const migration = readFileSync(new URL("../migrations/4463_passport_stamp_styles.sql", import.meta.url), "utf8");
    await db.exec(migration);
    await db.exec(migration);
    const editions = readFileSync(new URL("../migrations/4464_stamp_print_editions.sql", import.meta.url), "utf8");
    await db.exec(editions);
    await db.exec(editions);
    const privileges = async () => (await db.query<{ privilege_type: string }>(
      `SELECT privilege_type FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl)
        WHERE c.oid='public.passport_stamp_styles'::regclass AND grantee='service_role'::regrole
        ORDER BY privilege_type`)).rows.map(row => row.privilege_type);
    assert.ok((await privileges()).includes("TRUNCATE"), "the fixture must reproduce broad default grants");
    const restrict = readFileSync(new URL("../migrations/4465_passport_stamp_styles_service_permissions.sql", import.meta.url), "utf8");
    await db.exec(restrict);
    await db.exec(restrict);
    assert.deepEqual(await privileges(), ["INSERT", "SELECT", "UPDATE"]);
    await db.exec("SET ROLE service_role");
    await assert.rejects(db.query("DELETE FROM public.passport_stamp_styles"), /permission denied/i);
    await db.exec("RESET ROLE");
    const save = async (user: string, version: number, value: object | null) =>
      (await db.query<{ revision: number }>("SELECT save_passport_stamp_style($1,$2,$3,$4) revision",
        [id, user, value && JSON.stringify(value), version])).rows[0]!.revision;
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      await assert.rejects(db.query("SELECT * FROM passport_stamp_styles"), /permission denied/i);
      await assert.rejects(save(owner, 0, style), /permission denied/i);
      await db.exec("RESET ROLE");
    }
    await db.exec("SET ROLE service_role");
    assert.equal(await save(other, 0, style), -1);
    await assert.rejects(save(owner, 0, { ...style, city: "Rome" }), /stamp_style_shape/);
    assert.equal(await save(owner, 0, style), 1);
    assert.equal(await save(owner, 0, null), 0);
    assert.deepEqual((await db.query("SELECT style, revision FROM passport_stamp_styles")).rows, [{ style, revision: 1 }]);
    assert.equal(await save(owner, 1, null), 2);
    assert.equal(await save(owner, 1, style), 0);
    assert.deepEqual((await db.query("SELECT style, revision FROM passport_stamp_styles")).rows, [{ style: null, revision: 2 }]);
    const rich = { ...style, season: 'autumn', weather: 'fog', trip: 'family', occasion: 'first', culture: 'food', edition: 'return', inscription: 'Our walk', date: '2024-02-29' };
    const valid = (value: object) => patchStyleSchema.safeParse({ personalStyle: value, expectedVersion: 2 }).success;
    assert.ok(valid(rich));
    for (const bad of [{weather: 'dust'}, {date: '2025-02-29'}, {trip:null}, {inscription:'<svg>'}, {other:true}]) {
      assert.ok(!valid({...rich,...bad}));
      await assert.rejects(save(owner, 2, {...rich,...bad}));
    }
    assert.equal(await save(owner, 2, rich), 3);
    assert.deepEqual((await db.query("SELECT style FROM passport_stamp_styles")).rows, [{ style: rich }]);
    await db.exec("UPDATE user_stamps SET is_revoked = true");
    assert.equal(await save(owner, 3, style), -1);
    await db.exec("RESET ROLE; DELETE FROM user_stamps");
    assert.equal((await db.query("SELECT * FROM passport_stamp_styles")).rows.length, 0);
  } finally { await db.close(); }
});

test("only visible, evidenced awards are queried and only the owner receives a version", async () => {
  const sc = { from: () => ({ select: () => ({ in: (_col: string, ids: string[]) => {
    assert.deepEqual(ids, [id, other]);
    return { data: [{ user_stamp_id: id, revision: 3, style }] };
  } }) }) };
  const rows = await readStampStyles(sc as any, [
    { id, city: "Tokyo" }, { id, city: "Tokyo" }, { id: other, city: "Kyoto" },
    { id: "redacted", city: null }, { id: "revoked", city: "Osaka", is_revoked: true },
  ]);
  assert.equal(rows.size, 2);
  assert.deepEqual(visibleFront(rows.get(id), true), { personalStyle: style, styleVersion: 3 });
  assert.deepEqual(visibleFront(rows.get(id), false), { personalStyle: style });
  assert.deepEqual(visibleFront(rows.get(other), false), {});
  assert.deepEqual(visibleFront(rows.get(other), true), { personalStyle: null, styleVersion: 0 });
  for (const bad of [{ city: "Kyoto" }, { district: "<script>" }, { activity: "verified" }, { district: "A".repeat(23) }]) {
    assert.equal(patchStyleSchema.safeParse({ expectedVersion: 0, personalStyle: { ...style, ...bad } }).success, false);
  }
});
