import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { HAVE_DB, exec, seedUser } from "./localDb.js";
import { bookingOwnerWorld } from "./bookingOwnerWorld.ts";
import { migration, rollback } from "./proposalFixtures.ts";
import { checksumOf } from "../../../../../scripts/src/apply-migrations.ts";

describe("D38-1 provisional 4414 on the synthetic Auth shim", { skip: !HAVE_DB && "LOCAL_DB_URL not set" }, () => {
  it("reports missing, revoked and expired sessions to the service only and retains registration on rollback", () => {
    const user = randomUUID(), live = randomUUID(), expired = randomUUID(), revoked = randomUUID(), missing = randomUUID();
    const rows = exec(`BEGIN;
      INSERT INTO auth.users(id,email,raw_app_meta_data)
        VALUES ('${user}', '${user}@local.test', '{"revoked_device_sessions":["${revoked}"]}');
      INSERT INTO public.profiles(id,handle,name) VALUES ('${user}','ps_${user.slice(0,8)}','fixture');
      INSERT INTO auth.sessions(id,user_id,not_after) VALUES ('${live}','${user}',NULL), ('${revoked}','${user}',NULL),
        ('${expired}','${user}',now());
      INSERT INTO public.notification_devices(user_id,push_token) VALUES ('${user}','fixture-${user}');
      SELECT has_function_privilege('anon','public.auth_sessions_ended(uuid[])','EXECUTE'),
             has_function_privilege('authenticated','public.auth_sessions_ended(uuid[])','EXECUTE'),
             has_function_privilege('service_role','public.auth_sessions_ended(uuid[])','EXECUTE');
      SELECT auth_session_id IS NULL AND auth_session_at IS NULL FROM public.notification_devices WHERE user_id='${user}';
      UPDATE public.notification_devices SET auth_session_id='${live}', auth_session_at=last_used_at WHERE user_id='${user}';
      SET LOCAL ROLE service_role;
      SELECT id FROM public.auth_sessions_ended(ARRAY['${expired}','${live}',NULL,'${missing}','${revoked}']::uuid[]) AS t(id) ORDER BY id;
      RESET ROLE;
      DELETE FROM auth.sessions WHERE id='${live}';
      SET LOCAL ROLE service_role;
      SELECT * FROM public.auth_sessions_ended(ARRAY['${live}']::uuid[]);
      RESET ROLE;
      DROP FUNCTION public.auth_sessions_ended(uuid[]);
      ALTER TABLE public.notification_devices DROP COLUMN auth_session_id, DROP COLUMN auth_session_at;
      SELECT count(*) FROM public.notification_devices WHERE user_id='${user}' AND push_token='fixture-${user}';
      ROLLBACK;`);
    assert.deepEqual(rows, ["f|f|t", "t", ...[expired, revoked, missing].sort(), live, "1"]);
  });

  it("the 4414 rollback refuses running writers, kept session evidence and a different receipt, then reapplies", async () => {
    const w = await bookingOwnerWorld("push_sessions");
    const file = "4414_push_ended_sessions.sql", undo = rollback(4414);
    const installed = () => w.root.one<boolean>("SELECT to_regprocedure('public.auth_sessions_ended(uuid[])') IS NOT NULL");
    const receipt = (checksum: string) => w.root.all(`INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by)
      VALUES ($1,$2,'ci') ON CONFLICT(filename) DO UPDATE SET checksum=excluded.checksum, applied_by='ci'`, [file, checksum]);
    const refuses = async (why: RegExp) => {
      await assert.rejects(w.script(undo), why);
      await w.script("ROLLBACK");
      assert.equal(await installed(), true);
      assert.equal(await w.root.one("SELECT count(*)::int FROM public.schema_migration_ledger WHERE filename=$1", [file]), 1);
    };
    try {
      await receipt(checksumOf(migration(4414)));
      await refuses(/paused writers and drained sends/);
      await w.script("SET rumazi.notification_writers_paused='on'");
      const user = seedUser("push_undo");
      await w.root.all("INSERT INTO public.notification_devices(user_id,push_token,auth_session_id) VALUES ($1,$2,$3)", [user, `fixture-${user}`, randomUUID()]);
      await refuses(/would discard push session evidence/);
      await w.root.all("UPDATE public.notification_devices SET auth_session_id=NULL WHERE user_id=$1", [user]);
      await receipt("0".repeat(64));
      await refuses(/receipt missing or different/);
      await receipt(checksumOf(migration(4414)));
      await w.script(undo);
      assert.equal(await installed(), false);
      assert.equal(await w.root.one("SELECT count(*)::int FROM public.schema_migration_ledger WHERE filename=$1", [file]), 0);
      assert.equal(await w.root.one("SELECT push_token FROM public.notification_devices WHERE user_id=$1", [user]), `fixture-${user}`);
      await w.script(migration(4414));
      assert.equal(await installed(), true);
    } finally { await w.close(); }
  });
});
