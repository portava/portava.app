import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { HAVE_DB, exec } from "./localDb.js";

describe("D38-1 draft on an isolated Auth fixture", { skip: !HAVE_DB && "LOCAL_DB_URL not set" }, () => {
  it("reports missing, revoked and expired sessions to the service only and retains registration on rollback", () => {
    const user = randomUUID(), live = randomUUID(), expired = randomUUID(), revoked = randomUUID(), missing = randomUUID();
    const draft = readFileSync(new URL("./fixtures/pushEndedSessionsProposal.sql", import.meta.url), "utf8");
    const sql = draft.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
    assert.doesNotMatch(sql, /^\s*(?:BEGIN|COMMIT|ROLLBACK|END)\s*;/im);
    // CREATE without IF NOT EXISTS deliberately refuses an existing Auth session store.
    const rows = exec(`BEGIN;
      CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL, not_after timestamptz);
      INSERT INTO auth.users(id,email,raw_app_meta_data)
        VALUES ('${user}', '${user}@local.test', '{"revoked_device_sessions":["${revoked}"]}');
      INSERT INTO public.profiles(id,handle,name) VALUES ('${user}','ps_${user.slice(0,8)}','fixture');
      INSERT INTO auth.sessions VALUES ('${live}','${user}',NULL), ('${revoked}','${user}',NULL),
        ('${expired}','${user}',now());
      INSERT INTO public.notification_devices(user_id,push_token) VALUES ('${user}','fixture-${user}');
      ${sql}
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
});
