import { pr827Root } from "./replayHistory.js";
import { trailOpenRowFor } from "./historicalTrailOpen.js";
import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { makeTrailBridge } from "./trailPostgrestBridge.js";
import { _setTestClient, _clearTestClient } from "../../lib/http.js";
import rankEventsRouter from "../../routes/rankEvents.js";
/**
 * discoveryTrailOpen.db.test.ts — census-discovery §133 (DV-78): the trail_open
 * row on real PostgreSQL, and 3923.
 *
 *   W1  the row lib/discoveryTrailOpen.ts writes satisfies every rank_events
 *       CHECK as service_role, and a retry (same token) lands nothing through
 *       2891's arbiter, exactly as the route's ON CONFLICT DO NOTHING upsert
 *   W2  no trend producer reads it: the original and 3920's canonical windows,
 *       place and area, carry no `trail/` key and no extra exposure
 *   W3  3923 re-applied is a no-op that keeps the flag's value; its rollback
 *       refuses while the flag is TRUE and, with it FALSE, removes only the row
 *
 * Controlled data on the harness only: no production claim. Rows are timed in
 * June 2033 so no other suite's rows can enter a window.
 * Run: bash scripts/local-db/up.sh && bash scripts/local-db/run-tests.sh
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HAVE_DB, exec, keepFlags, rows, scalar, psql, seedUser, deleteUser, jsonLiteral } from "./localDb.js";
import { TRAIL_OPEN_FLAG } from "../../lib/discoveryTrailOpen.js";

const __dir = dirname(fileURLToPath(import.meta.url));
const MIG_3923 = resolve(__dir, "../../migrations/3923_discovery_trail_open_telemetry_flag.sql");
const RB_3923 = resolve(__dir, "../../../../../db/rollback/2026-10-23-3923-discovery-trail-open-telemetry-flag-rollback.sql");
const P_NOW = "2033-06-15T00:00:00.000Z";
const AT = "2033-06-14T23:00:00.000Z";

describe("census-discovery §133 — DV-78: the trail_open row", { skip: !HAVE_DB }, () => {
  let viewer = "";
  const trailId = randomUUID();
  const CEID = randomUUID();
  /** PostgREST's insert: the columns sent, every other column its default. */
  const insert = (row: Record<string, unknown>) => {
    const cols = Object.keys(row).join(", ");
    return exec(`SET LOCAL ROLE service_role;
          WITH ins AS (INSERT INTO public.rank_events (${cols}) SELECT ${cols} FROM jsonb_populate_record(NULL::public.rank_events, ${jsonLiteral(row)})
                       ON CONFLICT (recommendation_id, outcome) DO NOTHING RETURNING 1)
          SELECT 'LANDED' || count(*) FROM ins;`, { single: true }).find((l) => l.startsWith("LANDED"));
  };

  before(() => { keepFlags(TRAIL_OPEN_FLAG); viewer = seedUser("trailopen"); });
  after(() => {
    exec(`DELETE FROM public.rank_events WHERE user_id = '${viewer}';`);
    deleteUser(viewer);
  });

  it("W1. the written row satisfies every CHECK, and a retry lands nothing", () => {
    const row = trailOpenRowFor(viewer, { trail_id: trailId, client_event_id: CEID }, AT);
    if (pr827Root) {
      // 4055 never permits a private open in the general event stream, even on retry.
      for (let i = 0; i < 2; i++) assert.throws(() => insert(row), /private viewing telemetry cannot be written here/);
      assert.equal(scalar(`SELECT count(*) FROM public.rank_events WHERE user_id = '${viewer}'`), "0");
      return;
    }
    assert.equal(insert(row), "LANDED1");
    assert.equal(insert(row), "LANDED0", "the same open, retried: 2891's arbiter, DO NOTHING");
    assert.equal(insert(trailOpenRowFor(viewer, { trail_id: trailId, client_event_id: randomUUID() }, AT)), "LANDED1", "a new open is a new row");
    const stored = rows<Record<string, any>>(`SELECT event_type, outcome, item_id, item_kind, surface, privacy_class, retention_tier, schema_version
                                                FROM public.rank_events WHERE user_id = '${viewer}' ORDER BY id`);
    assert.equal(stored.length, 2);
    for (const r of stored) {
      assert.deepEqual(r, { event_type: "trail_open", outcome: "analytics", item_id: `trail/${trailId}`, item_kind: null, surface: "discovery",
        privacy_class: "raw_behavioral_event", retention_tier: "raw_recent", schema_version: 1 });
    }
  });

  it("W2. no trend producer reads it", () => {
    for (const fn of ["public.discovery_trend_windows_v2", "public.discovery_trend_windows_v2_canonical"]) {
      for (const level of ["place", "area"]) {
        const keys = rows<{ o_key: string | null }>(`SELECT o_key FROM ${fn}('${P_NOW}'::timestamptz, '${level}')`).map((r) => String(r.o_key));
        assert.ok(!keys.some((k) => k.startsWith("trail/")), `${fn} ${level}: ${keys.filter((k) => k.startsWith("trail/")).join(",")}`);
      }
    }
    assert.equal(scalar(`SELECT count(*) FROM public.rank_events WHERE user_id = '${viewer}' AND event_type IS NULL`), "0", "never part of the serve corpus");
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

describe("4055 private intentional Trail opens", {skip:!HAVE_DB || !pr827Root},()=>{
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
});
