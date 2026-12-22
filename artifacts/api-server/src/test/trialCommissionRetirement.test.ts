import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("4407 retires only the unused 4079 writer after proving the trial is empty and off", async () => {
  const { PGlite } = await import(process.env.DISCOVERY_PGLITE_MODULE ?? "@electric-sql/pglite");
  const db = new PGlite();
  const sql = (file: string) => readFile(new URL("../migrations/" + file, import.meta.url), "utf8");
  const prior = await sql("4079_verified_booking_commission.sql");
  const writer = prior.slice(prior.indexOf("CREATE FUNCTION public.record_verified_booking_commission("),
    prior.indexOf("CREATE FUNCTION public.on_verified_booking_commission("));
  const migration = await sql("4407_retire_trial_commission_writer.sql");
  const exists = async () => (await db.query("SELECT to_regprocedure('public.record_verified_booking_commission(jsonb)') IS NOT NULL AS present")).rows;
  try {
    await db.exec(`CREATE TABLE feature_flags(flag text PRIMARY KEY, enabled boolean);
      INSERT INTO feature_flags VALUES ('rab_verified_booking_commission',false);
      CREATE TABLE rent_buddy_bookings(hold_booking_commission boolean);
      INSERT INTO rent_buddy_bookings VALUES(false);
      CREATE TABLE rent_buddy_commission_proofs(id int);
      CREATE TABLE rent_buddy_commission_event_bindings(id int);
      CREATE TABLE rent_buddy_commission_entries(id int);
      CREATE TABLE rent_buddy_booking_payments(id int);
      CREATE TABLE payment_webhook_events(id int);` + writer);
    for (const [setup, expected] of [
      ["DELETE FROM feature_flags", /explicitly disabled/],
      ["UPDATE feature_flags SET enabled=true", /explicitly disabled/],
      ["UPDATE feature_flags SET enabled=NULL", /explicitly disabled/],
      ["UPDATE rent_buddy_bookings SET hold_booking_commission=true", /manual reconciliation/],
      ["INSERT INTO rent_buddy_commission_proofs VALUES (1)", /manual reconciliation/],
      ["INSERT INTO rent_buddy_commission_event_bindings VALUES (1)", /manual reconciliation/],
      ["INSERT INTO rent_buddy_commission_entries VALUES (1)", /manual reconciliation/],
      ["ALTER FUNCTION public.record_verified_booking_commission(jsonb) SECURITY INVOKER", /original 4079/],
      ["DROP FUNCTION public.record_verified_booking_commission(jsonb)", /original 4079/],
    ] as const) {
      await assert.rejects(db.exec(migration.replace("BEGIN;", "BEGIN; " + setup + ";")), expected);
      await db.exec("ROLLBACK");
      assert.deepEqual(await exists(), [{present:true}]);
    }
    await db.exec(migration);
    assert.deepEqual(await exists(), [{present:false}]);
    assert.deepEqual((await db.query("SELECT enabled FROM feature_flags")).rows, [{enabled:false}]);
    assert.deepEqual((await db.query("SELECT hold_booking_commission FROM rent_buddy_bookings")).rows,
      [{hold_booking_commission:false}]);
  } finally {
    await db.close();
  }
});
