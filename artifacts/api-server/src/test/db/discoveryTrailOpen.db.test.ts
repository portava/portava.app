import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { makeTrailBridge } from "./trailPostgrestBridge.js";
import { _setTestClient, _clearTestClient } from "../../lib/http.js";
import rankEventsRouter from "../../routes/rankEvents.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HAVE_DB, exec, scalar, psql, seedUser, deleteUser } from "./localDb.js";
import { TRAIL_OPEN_FLAG } from "../../lib/discoveryTrailOpen.js";

const __dir = dirname(fileURLToPath(import.meta.url));
const MIG_3923 = resolve(__dir, "../../migrations/3923_discovery_trail_open_telemetry_flag.sql");
const RB_3923 = resolve(__dir, "../../../../../db/rollback/2026-10-23-3923-discovery-trail-open-telemetry-flag-rollback.sql");

describe("4034 private intentional Trail opens", {skip:!HAVE_DB},()=>{
  let viewer="",other="";
  const trail=randomUUID(),hidden=randomUUID(),event=randomUUID();
  before(()=>{viewer=seedUser("trailopen");other=seedUser("trailother");});
  after(()=>{deleteUser(viewer);deleteUser(other);});

  it("requires two switches and current per-account consent; a clear or pause serializes against old generations",()=>{
    exec(`BEGIN; SET LOCAL plpgsql.check_asserts=on;
      INSERT INTO public.trails(id,slug,title,review_state,lifecycle_status,created_by) VALUES
        ('${trail}','qa-open-${trail}','Trail','approved','active','${other}'),('${hidden}','qa-hidden-${hidden}','Hidden','pending','active','${other}');
      UPDATE public.feature_flags SET enabled=false WHERE flag IN ('discovery_trail_open_telemetry_enabled','discovery_trail_open_privacy_approved');
      SET LOCAL ROLE service_role;
      DO $$ DECLARE pref jsonb; v uuid; next uuid; BEGIN
        pref:=public.discovery_trail_open_privacy('${viewer}','get');
        ASSERT pref->>'enabled'='false' AND pref->>'available'='false';
        ASSERT public.discovery_trail_open_privacy('${viewer}','enable')->>'status'='disabled';
      END $$;
      RESET ROLE;
      UPDATE public.feature_flags SET enabled=true WHERE flag IN ('discovery_trail_open_telemetry_enabled','discovery_trail_open_privacy_approved');
      SET LOCAL ROLE service_role;
      DO $$ DECLARE pref jsonb; v uuid; next uuid; BEGIN
        ASSERT public.record_discovery_trail_open('${viewer}','${trail}','${event}',gen_random_uuid())='paused';
        pref:=public.discovery_trail_open_privacy('${viewer}','enable'); v:=(pref->>'version')::uuid;
        ASSERT public.record_discovery_trail_open('${viewer}','${trail}','${event}',v)='recorded';
        ASSERT public.record_discovery_trail_open('${viewer}','${trail}','${event}',v)='duplicate';
        ASSERT public.record_discovery_trail_open('${other}','${trail}','${event}',v)='paused';
        ASSERT public.record_discovery_trail_open('${viewer}','${hidden}','${event}',v)='not_found';
        ASSERT (SELECT count(*) FROM public.read_discovery_trail_open_history('${viewer}'))=1;
        ASSERT (SELECT count(*) FROM public.read_discovery_trail_open_history('${other}'))=0;
        ASSERT (SELECT count(*)=1 AND bool_and(trail_id IS NULL AND opened_at IS NULL)
          FROM public.discovery_trail_open_records('${viewer}',true));
        ASSERT public.discovery_trail_open_privacy('${viewer}','pause')->>'hasHistory'='true';
        ASSERT NOT EXISTS(SELECT FROM public.read_discovery_trail_open_history('${viewer}'));
        pref:=public.discovery_trail_open_privacy('${viewer}','enable'); next:=(pref->>'version')::uuid;
        ASSERT next<>v AND public.record_discovery_trail_open('${viewer}','${trail}','${event}',v)='paused';
        pref:=public.discovery_trail_open_privacy('${viewer}','clear');
        ASSERT pref->>'hasHistory'='false' AND pref->>'enabled'='true' AND (pref->>'version')::uuid<>next;
        ASSERT public.record_discovery_trail_open('${viewer}','${trail}','${event}',next)='paused';
        BEGIN INSERT INTO public.rank_events(user_id,item_id,surface,outcome,event_type,served_at)
          VALUES ('${viewer}','place-test','discovery','analytics','place_dwell',now()); RAISE EXCEPTION 'recorded dwell'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN INSERT INTO public.rank_events(user_id,item_id,surface,outcome,event_type,served_at)
          VALUES ('${viewer}','trail/${trail}','discovery','analytics','trail_open',now()); RAISE EXCEPTION 'shared Trail history'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      END $$;
      RESET ROLE;
      UPDATE public.feature_flags SET enabled=false WHERE flag='discovery_trail_open_privacy_approved';
      DO $$ DECLARE v uuid; BEGIN SELECT consent_version INTO v FROM public.discovery_trail_open_preferences WHERE viewer_id='${viewer}';
        ASSERT public.record_discovery_trail_open('${viewer}','${trail}','${event}',v)='disabled';
        ASSERT public.discovery_trail_open_privacy('${viewer}','clear')->>'status'='ok';
        ASSERT NOT has_table_privilege('service_role','public.discovery_trail_open_history','SELECT');
        ASSERT NOT has_function_privilege('authenticated','public.read_discovery_trail_open_history(uuid)','EXECUTE');
        ASSERT NOT has_function_privilege('authenticated','public.discovery_trail_open_records(uuid,boolean)','EXECUTE');
        ASSERT NOT has_function_privilege('anon','public.discovery_trail_open_records(uuid,boolean)','EXECUTE');
        ASSERT has_function_privilege('service_role','public.discovery_trail_open_records(uuid,boolean)','EXECUTE');
        ASSERT NOT (SELECT prosecdef FROM pg_proc WHERE oid='public.read_discovery_trail_open_history(uuid)'::regprocedure);
        BEGIN UPDATE public.feature_flags SET enabled=true WHERE flag='discovery_place_dwell_privacy_approved';
          RAISE EXCEPTION 'opened dwell without its own policy'; EXCEPTION WHEN check_violation THEN NULL; END;
      END $$; ROLLBACK;`);
  });

  it("withholds exactly 720-hour-old entries on read, purges after collection stops, and removes copies with the account",()=>{
    exec(`BEGIN; SET LOCAL plpgsql.check_asserts=on; SET LOCAL timezone='America/New_York';
      INSERT INTO public.trails(id,slug,title,review_state,lifecycle_status) VALUES ('${trail}','qa-open-${trail}','Trail','approved','active');
      UPDATE public.feature_flags SET enabled=true WHERE flag IN ('discovery_trail_open_telemetry_enabled','discovery_trail_open_privacy_approved');
      SELECT public.discovery_trail_open_privacy('${viewer}','enable');
      INSERT INTO public.discovery_trail_open_history(viewer_id,trail_id,event_digest,opened_at)
        VALUES ('${viewer}','${trail}',sha256('one'),statement_timestamp()-interval '720 hours'),
               ('${viewer}','${trail}',sha256('two'),statement_timestamp()-interval '719 hours');
      DO $$ BEGIN ASSERT (SELECT count(*) FROM public.read_discovery_trail_open_history('${viewer}'))=1; END $$;
      UPDATE public.feature_flags SET enabled=false WHERE flag='discovery_trail_open_telemetry_enabled';
      DO $$ BEGIN ASSERT NOT EXISTS(SELECT FROM public.read_discovery_trail_open_history('${viewer}')); PERFORM public.prune_discovery_trail_open_history();
        ASSERT (SELECT count(*) FROM public.discovery_trail_open_history WHERE viewer_id='${viewer}')=1; END $$;
      DELETE FROM public.profiles WHERE id='${viewer}';
      DO $$ BEGIN ASSERT NOT EXISTS(SELECT FROM public.discovery_trail_open_history WHERE viewer_id='${viewer}'); END $$; ROLLBACK;`);
  });
  it("the real router and database isolate travelers, honor clear during an open, and still allow pause after withdrawal", async () => {
    const app = express();
    app.use(express.json());
    app.use("/api", rankEventsRouter);
    const server = http.createServer(app);
    const flagNames = "'discovery_trail_open_telemetry_enabled','discovery_trail_open_privacy_approved'";
    const beforeFlags = exec(`SELECT flag || ':' || enabled FROM public.feature_flags WHERE flag IN (${flagNames}) ORDER BY flag`);
    _setTestClient(makeTrailBridge({ concurrent: true }).client, true);
    try {
      exec(`INSERT INTO public.trails(id,slug,title,review_state,lifecycle_status) VALUES ('${trail}','qa-open-${trail}','Trail','approved','active');
            UPDATE public.feature_flags SET enabled=true WHERE flag IN (${flagNames});`);
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rank-events/trail-open`;
      async function request(method: string, path: string, user: string, body?: unknown) {
        const res = await fetch(base + path, {
          method, headers: { Authorization: `Bearer ${user}`, "Content-Type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const payload: unknown = await res.json();
        assert.ok(payload && typeof payload === "object" && !Array.isArray(payload));
        return { status: res.status, body: payload as Record<string, unknown> };
      }
      const initial = await request("GET", "/privacy", viewer);
      assert.equal(initial.status, 200);
      assert.deepEqual(initial.body, { enabled:false, available:true, version:null, hasHistory:false });
      const optIn = await request("PATCH", "/privacy", viewer, { enabled:true });
      assert.equal(optIn.status, 200);
      const open = { trail_id:trail, client_event_id:event, consent_version:optIn.body.version };
      assert.equal((await request("POST", "", other, open)).status, 404);
      assert.equal((await request("POST", "", viewer, open)).body.recorded, 1);
      assert.equal((await request("POST", "", viewer, open)).body.duplicate, true);
      assert.equal((await request("GET", "/privacy", other)).body.hasHistory, false);
      const [late,clear] = await Promise.all([
        request("POST", "", viewer, { ...open, client_event_id: randomUUID() }),
        request("DELETE", "/privacy", viewer),
      ]);
      assert.ok([200,404].includes(late.status));
      assert.equal(clear.status, 200);
      assert.equal((await request("GET", "/privacy", viewer)).body.hasHistory, false);
      assert.equal((await request("POST", "", viewer, open)).status, 404);
      exec("UPDATE public.feature_flags SET enabled=false WHERE flag='discovery_trail_open_privacy_approved'");
      assert.equal((await request("POST", "", viewer, { ...open, consent_version:clear.body.version })).status, 404);
      const pause = await request("PATCH", "/privacy", viewer, { enabled:false });
      assert.deepEqual(pause.body, { enabled:false, available:false, version:null, hasHistory:false });
    } finally {
      _clearTestClient();
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      for (const row of beforeFlags) {
        const [flag,enabled] = row.split(":");
        assert.ok(["discovery_trail_open_telemetry_enabled","discovery_trail_open_privacy_approved"].includes(flag!));
        exec(`UPDATE public.feature_flags SET enabled=${enabled === "true"} WHERE flag='${flag}'`);
      }
      exec(`DELETE FROM public.trails WHERE id='${trail}';`);
    }
  });
  it("W3. 3923 re-applied keeps the flag's value; the rollback refuses while TRUE and removes only the row", () => {
    exec(`UPDATE public.feature_flags SET enabled = true WHERE flag = '${TRAIL_OPEN_FLAG}';`);
    try {
      const r = psql(readFileSync(MIG_3923, "utf8"));
      assert.equal(r.status, 0, r.stderr);
      assert.equal(scalar(`SELECT enabled FROM public.feature_flags WHERE flag = '${TRAIL_OPEN_FLAG}'`), "t");
      const refused = psql(readFileSync(RB_3923, "utf8"));
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /ROLLBACK REFUSED \(3923\)/);
      const body = readFileSync(RB_3923, "utf8").replace(/^BEGIN;\s*$/m, "").replace(/^COMMIT;\s*$/m, "");
      const flagsBefore = scalar(`SELECT count(*) FROM public.feature_flags`);
      const out = exec(`BEGIN;\nUPDATE public.feature_flags SET enabled = false WHERE flag = '${TRAIL_OPEN_FLAG}';\n${body}\nSELECT 'FLAGS' || count(*) FROM public.feature_flags;\nROLLBACK;`);
      assert.ok(out.includes(`FLAGS${Number(flagsBefore) - 1}`), out.join("|"));
    } finally {
      exec(`UPDATE public.feature_flags SET enabled = false WHERE flag = '${TRAIL_OPEN_FLAG}';`);
    }
  });
});
