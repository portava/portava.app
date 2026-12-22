import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("4408 requires a recorded view for both referral surfaces and preserves the other predicates", async () => {
  const { PGlite } = await import(process.env.DISCOVERY_PGLITE_MODULE ?? "@electric-sql/pglite");
  const db = new PGlite();
  const read = (f: string) => readFile(new URL(f, import.meta.url), "utf8");
  const migration = await read("../migrations/4408_referral_requires_observed_view.sql");
  const rollback = await read("../../../../db/rollback/2026-12-22-4408-referral-requires-observed-view-rollback.sql");
  const prior = await read("../migrations/4077_booking_referral_activity_expiry.sql");
  const original = prior.slice(prior.indexOf("CREATE OR REPLACE VIEW public.discovery_qualified_referral_sources"),
    prior.indexOf("CREATE OR REPLACE FUNCTION public.issue_discovery_booking_links"));
  assert.ok(rollback.includes(original));
  assert.ok(migration.replace("  AND e.first_visible_at BETWEEN e.served_at AND statement_timestamp()\n", "").includes(original));
  const ids = async () => (await db.query("SELECT exposure_id FROM discovery_qualified_referral_sources ORDER BY exposure_id")).rows;
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE feature_flags(flag text, enabled boolean);
      INSERT INTO feature_flags VALUES ('discovery_booking_referral_pilot',false);
      CREATE TABLE discovery_booking_referral_links(id int);
      CREATE TABLE discovery_booking_referral_taps(id int);
      CREATE TABLE discovery_booking_referral_attributions(id int);
      CREATE TABLE discovery_booking_referral_approvals(id int,recipient_id int,buddy_id int,trail_id int,
        revoked_at timestamptz,approved_at timestamptz,expires_at timestamptz);
      CREATE TABLE rent_buddy_profiles(id int,user_id int,display_name text,status text,admin_status text,risk_hold boolean);
      CREATE TABLE profiles(id int,account_status text);
      CREATE TABLE profile_privacy_settings(user_id int,allow_profile_discovery boolean);
      CREATE TABLE user_privacy_settings(user_id int,age_restriction_enabled boolean);
      CREATE TABLE location_preferences(user_id int,location_mode text,sharing_paused boolean,discovery_visibility text);
      CREATE TABLE blocks(blocker_id int,blocked_id int);
      CREATE TABLE trails(id int,lifecycle_status text,review_state text);
      CREATE FUNCTION discovery_referral_recipient_in_standing(int) RETURNS boolean LANGUAGE sql AS 'SELECT true';
      CREATE TABLE rank_events(id int,user_id int,recommendation_id text,served_at timestamptz,
        first_visible_at timestamptz,surface text,outcome text,item_kind text,item_id text,features jsonb);
      INSERT INTO discovery_booking_referral_approvals
        SELECT id,1,2,trail,NULL,now()-interval '1 day',now()+interval '1 day' FROM (VALUES (1,NULL),(2,8)) v(id,trail);
      INSERT INTO profiles VALUES(3,'active');
      INSERT INTO rent_buddy_profiles VALUES(2,3,'host','active','active',false);
      INSERT INTO trails VALUES(8,'active','approved');
      INSERT INTO rank_events VALUES
        (4,1,repeat('a',22),now()-interval '1 hour',NULL,'discovery','impression','buddy','3','{"type":"buddies","servePoint":8}'),
        (5,1,repeat('b',22),now()-interval '1 hour',NULL,'discovery','impression',NULL,'trail/8','{"type":"trails","servePoint":13}');` + original);
    const both = [{exposure_id:4},{exposure_id:5}];
    assert.deepEqual(await ids(), both);
    for (const setup of ["UPDATE feature_flags SET enabled=true", "DELETE FROM feature_flags",
      ...["links","taps","attributions"].map(t => "INSERT INTO discovery_booking_referral_" + t + " VALUES (1)")]) {
      await assert.rejects(db.exec(migration.replace("BEGIN;", "BEGIN; " + setup + ";")), /Pause the referral pilot/);
      await db.exec("ROLLBACK");
      assert.deepEqual(await ids(), both);
    }
    await db.exec(migration);
    assert.deepEqual(await ids(), []);
    for (const time of ["served_at-interval '1 second'", "now()+interval '1 hour'"]) {
      await db.exec("UPDATE rank_events SET first_visible_at=" + time);
      assert.deepEqual(await ids(), []);
    }
    await db.exec("UPDATE rank_events SET first_visible_at=served_at");
    assert.deepEqual(await ids(), both);
    await db.exec("UPDATE trails SET review_state='rejected'");
    assert.deepEqual(await ids(), both.slice(0,1));
    await db.exec("UPDATE rank_events SET first_visible_at=NULL");
    await db.exec(`CREATE TABLE public.schema_migration_ledger(filename text PRIMARY KEY);
      INSERT INTO public.schema_migration_ledger VALUES ('4408_referral_requires_observed_view.sql'), ('keep.sql');`);
    await db.exec(rollback);
    assert.deepEqual((await db.query("SELECT filename FROM public.schema_migration_ledger")).rows, [{filename:"keep.sql"}]);
    assert.deepEqual(await ids(), both.slice(0,1));
    await db.exec(migration);
    assert.deepEqual(await ids(), []);
  } finally {
    await db.close();
  }
});
