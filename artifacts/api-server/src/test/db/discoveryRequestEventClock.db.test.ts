import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { HAVE_DB, exec, psql } from "./localDb.js";
import { traceServeRequestsSql } from "../../lib/discoveryTraceRead.js";
import { ecosystemPagesSql, readDuplicateSaturation } from "../../lib/discoveryEcosystemGovernor.js";
import { REQUEST_LOG_SCHEMA_SQL } from "../../lib/discoveryRequestLogSchema.js";

const flag = "discovery_serve_log_retention_enabled";
const clock = (name: string, enabled: boolean) => `UPDATE public.feature_flags SET enabled=${enabled},
  metadata=metadata || jsonb_build_object('clock','${name}','keep_days',30,
    'retention_scope','testing','applies_to','public.recommendations') WHERE flag='${flag}';`;
const fixture = (id: string, served: string, created = "statement_timestamp()") => `INSERT INTO public.recommendations
  (id,viewer_class,session_id,surface,serve_point,model_version,served_count,item_ids,item_kinds,served_at,created_at)
  VALUES (rpad('clk4038${id}',22,'x'),'anonymous',gen_random_uuid(),'discovery',1,'clk4038',1,
    ARRAY['db/test'],ARRAY['place'],${served},${created});`;
const rpc = (id: string, served: string) => `public.record_discovery_serve_request(jsonb_build_object(
  'id',rpad('clk4038${id}',22,'x'),'viewer_class','anonymous','session_id',gen_random_uuid(),
  'surface','discovery','serve_point',1,'model_version','clk4038','served_count',0,'served_at',${served}))`;
const cutoff = "statement_timestamp() - interval '720 hours'";
const purge = "public.purge_expired_discovery_recommendations(1)";
const ownRows = "WHERE model_version='clk4038'";
// This suite invokes the actual purge. Refuse to include any existing expired
// request in the rehearsal, even though every fixture transaction rolls back.
const safe = `LOCK TABLE public.recommendations IN SHARE ROW EXCLUSIVE MODE;
 DO $$ BEGIN IF EXISTS (SELECT FROM public.recommendations WHERE least(served_at,created_at) <= ${cutoff})
 THEN RAISE EXCEPTION 'Use an isolated local database without expired requests for 4038'; END IF; END $$;`;
const run = (s: string) => exec(`BEGIN; ${safe} ${s} ROLLBACK;`);

describe("Discovery request-log testing event clock", { skip: !HAVE_DB }, () => {
  it("bounds legacy rows at 720 elapsed hours and keeps the last microsecond", () => {
    const result = run(`SET LOCAL TIME ZONE 'America/New_York'; ${clock("created_at", false)}
      DO $$ BEGIN
        ${fixture("late", `${cutoff} - interval '1 microsecond'`)}
        ${fixture("edge", cutoff)}
        ${fixture("inside", `${cutoff} + interval '1 microsecond'`)}
        ${fixture("skew", "'infinity'", cutoff)}
        ${clock("served_at", true)}
        IF timestamptz '2024-03-15 12:00 America/New_York' - interval '720 hours'
             = timestamptz '2024-03-15 12:00 America/New_York' - interval '30 days'
          THEN RAISE EXCEPTION 'Fixture must distinguish fixed hours from calendar days across DST'; END IF;
        IF extract(epoch FROM (statement_timestamp() - public.discovery_request_event_cutoff())) <> 2592000 THEN
          RAISE EXCEPTION 'Retention horizon must be exactly 720 hours'; END IF;
        IF (SELECT array_agg(id) FROM public.recommendations_visible ${ownRows}) <> ARRAY[rpad('clk4038inside',22,'x')]
          OR (SELECT count(*) FROM public.recommendations_visible ${ownRows}) <> 1
          THEN RAISE EXCEPTION 'Wrong event-time boundary'; END IF;
        IF (${purge}->>'deleted')::int <> 1 OR (${purge}->>'more')::boolean IS NOT TRUE
          THEN RAISE EXCEPTION 'Expected bounded batches'; END IF;
        IF (${purge}->>'more')::boolean IS NOT FALSE OR (${purge}->>'deleted')::int <> 0
          THEN RAISE EXCEPTION 'Expected drain and idempotent rerun'; END IF;
        IF (SELECT count(*) FROM public.recommendations ${ownRows}) <> 1
          OR NOT EXISTS (SELECT FROM public.recommendations WHERE id=rpad('clk4038inside',22,'x'))
          THEN RAISE EXCEPTION 'Newest valid row lost'; END IF;
      END $$;`);
    assert.deepEqual(result, []);
  });

  it("withholds already-expired reads during cleanup outage; rejects late inserts and replay before and after physical cleanup", () => {
    const result = run(`${clock("created_at", false)}
      ${fixture("outage", `${cutoff} - interval '1 day'`)}
      ${clock("served_at", false)}
      SET LOCAL ROLE service_role;
      SELECT ${purge}->>'status';
      SELECT count(*) FROM public.recommendations_visible ${ownRows};
      SELECT ${rpc("outage", cutoff)};
      ${fixture("direct", cutoff)}
      SELECT ${rpc("fresh", "statement_timestamp()")};
      SELECT ${rpc("fresh", "statement_timestamp()")};
      RESET ROLE;
      SELECT count(*) FROM public.recommendations ${ownRows};
      ${clock("served_at", true)}
      SET LOCAL ROLE service_role;
      SELECT ${purge}->>'deleted'; SELECT ${rpc("outage", cutoff)};
      RESET ROLE;
      SELECT count(*) FROM public.recommendations ${ownRows};`);
    assert.deepEqual(result, ["disabled", "0", "expired", "written", "duplicate", "2", "1", "expired", "1"]);
  });

  it("keeps expired requests hidden when the worker pauses and configuration is refreshed", () => {
    const result = run(`${clock("created_at", false)}
      ${fixture("backlog", `${cutoff} - interval '1 day'`)}
      ${clock("served_at", true)}
      UPDATE public.feature_flags SET enabled=false WHERE flag='${flag}';
      DO $probe$
      BEGIN
        BEGIN
          UPDATE public.feature_flags SET metadata = metadata - 'clock' WHERE flag='${flag}';
          RAISE EXCEPTION 'clock removal unexpectedly succeeded';
        EXCEPTION WHEN check_violation THEN NULL;
        END;
        BEGIN
          ${clock("created_at", false)}
          RAISE EXCEPTION 'clock reset unexpectedly succeeded';
        EXCEPTION WHEN check_violation THEN NULL;
        END;
        BEGIN
          UPDATE public.feature_flags SET flag='local_replaced_4062' WHERE flag='${flag}';
          RAISE EXCEPTION 'flag rename unexpectedly succeeded';
        EXCEPTION WHEN check_violation THEN NULL;
        END;
        BEGIN
          DELETE FROM public.feature_flags WHERE flag='${flag}';
          RAISE EXCEPTION 'flag removal unexpectedly succeeded';
        EXCEPTION WHEN check_violation THEN NULL;
        END;
      END $probe$;
      UPDATE public.feature_flags SET metadata=metadata || '{"scope_note":"local"}' WHERE flag='${flag}';
      SET LOCAL ROLE service_role;
      SELECT ${purge}->>'status';
      SELECT count(*) FROM public.recommendations_visible ${ownRows};
      SELECT ${rpc("lateRetry", cutoff)};
      SELECT ${rpc("new", "statement_timestamp()")};
      RESET ROLE;
      ${clock("served_at", true)}
      SET LOCAL ROLE service_role;
      SELECT ${purge}->>'deleted';
      SELECT count(*) FROM public.recommendations_visible ${ownRows};`);
    assert.deepEqual(result, ["disabled", "0", "expired", "written", "1", "1"]);
  });


  it("keeps legacy 3501 behavior and the signed-in, anonymous and empty collection paths available through the server", () => {
    for (const mode of ["created_at", "served_at"]) {
      const owner = randomUUID();
      const result = run(`${clock(mode, true)}
        INSERT INTO auth.users(id,email) VALUES ('${owner}','${owner}@local.test');
        SET LOCAL ROLE service_role;
        SELECT ${rpc("blank", "now()")}; SELECT ${rpc("late", `${cutoff}-interval '1 hour'`)};
        SELECT public.record_discovery_serve_request(jsonb_build_object('id',rpad('clk4038signed',22,'x'),
          'user_id','${owner}', 'viewer_class','signed_in','session_id',gen_random_uuid(),
          'surface','discovery','serve_point',1,'model_version','clk4038','served_count',1,'item_ids',ARRAY['s'],
          'item_kinds',ARRAY['place'],'served_at',now()));
        SELECT ${purge}->>'deleted';
        SELECT count(*) FROM public.recommendations_visible ${ownRows};`);
      assert.deepEqual(result, ["written", mode === "created_at" ? "written" : "expired", "written", "0", mode === "created_at" ? "3" : "2"]);
    }
  });

  it("uses the filtered report source in either mode and labels a window extending past the event horizon as unavailable", () => {
    for (const mode of ["created_at", "served_at"]) {
      const eventMode = mode === "served_at";
      const result = run(`${clock("created_at", false)}
       ${fixture("report", `${cutoff} - interval '1 hour'`)}
       ${clock(mode, false)}
       SET LOCAL ROLE service_role;
       ${REQUEST_LOG_SCHEMA_SQL}
       \\set since '-infinity'
       \\set until 'infinity'
       ${traceServeRequestsSql(false)}
       SELECT 'end-rows';
       ${ecosystemPagesSql(false)}`);
      assert.equal(result[0], "t");
      const boundary = result.indexOf("end-rows");
      assert.ok(boundary > 0);
      const traces = JSON.parse(result.slice(1,boundary).join("\n"));
      const pages = JSON.parse(result.slice(boundary+1).join("\n"));
      if (eventMode) {
        assert.equal(traces, null);
        const reading = readDuplicateSaturation({ ok: true, value: pages }, { ok:false, absent:"unavailable" });
        assert.equal(reading.state, "input_absent");
      } else {
        assert.ok(traces.some((r: { model_version: string }) => r.model_version === "clk4038"));
        assert.ok(pages.pages >= 1);
      }
    }
  });

  it("reads a complete current window in both modes and uses the legacy relation only before migration", () => {
    for (const state of ["legacy-schema", "created_at", "served_at"]) {
      const legacy = state === "legacy-schema";
      const window = `\\set until 'infinity'`;
      // CURRENT_TIMESTAMP is evaluated by the same database as the SQL under test.
      const since = `SELECT (now() - interval '1 minute')::text AS since \\gset`;
      const result = run(`${clock(legacy ? "created_at" : state, false)}
        ${fixture("current", "statement_timestamp()")}
        ${legacy ? `ALTER VIEW public.recommendations_visible RENAME TO disabled_4038_view;
          ${REQUEST_LOG_SCHEMA_SQL}
          ALTER FUNCTION public.discovery_request_event_cutoff() RENAME TO disabled_4038_helper;
          GRANT SELECT ON public.recommendations TO service_role;` : ""}
        SET LOCAL ROLE service_role;
        ${REQUEST_LOG_SCHEMA_SQL}
        ${window}
        ${since}
        ${traceServeRequestsSql(legacy)}
        SELECT 'end-rows';
        ${ecosystemPagesSql(legacy)}`);
      if (legacy) assert.equal(result.shift(), "f", "missing bounded view cannot reopen raw reads after 4038");
      assert.equal(result.shift(), legacy ? "legacy" : "t");
      const split = result.indexOf("end-rows");
      const traces = JSON.parse(result.slice(0,split).join("\n"));
      assert.ok(traces.some((row: {model_version:string}) => row.model_version === "clk4038"));
      const pages = JSON.parse(result.slice(split+1).join("\n"));
      assert.ok(pages.pages > 0);
    }
  });

  it("reports an invalid policy even when the requested window has no events", () => {
    for (const query of [traceServeRequestsSql(false), ecosystemPagesSql(false)]) {
      const result = psql(`BEGIN; ${clock("served_at", false)}
        UPDATE public.feature_flags SET metadata=metadata || '{"keep_days":31}'::jsonb WHERE flag='${flag}';
        SET LOCAL ROLE service_role;
        \\set since '9999-01-01T00:00:00Z'
        \\set until '9999-01-01T00:00:00Z'
        ${query}
        ROLLBACK;`);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /testing policy/);
    }
  });

  it("withholds raw and direct legacy-purge access, and refuses corrupt scope or retention settings", () => {
    for (const role of ["anon","authenticated","service_role"]) {
      const result = psql(`BEGIN; SET LOCAL ROLE ${role}; SELECT id FROM public.recommendations LIMIT 0; ROLLBACK;`);
      assert.notEqual(result.status, 0); assert.match(result.stderr,/permission denied/);
    }
    const direct = psql("BEGIN; SET LOCAL ROLE service_role; SELECT public.purge_discovery_requests_by_creation_time(1); ROLLBACK;");
    assert.notEqual(direct.status, 0); assert.match(direct.stderr,/permission denied/);
    for (const bad of [{retention_scope:"production"}, {keep_days:31}, {clock:"unknown"}, {applies_to:"rank_events"}]) {
      for (const probe of ["SELECT count(*) FROM public.recommendations_visible", `SELECT ${purge}`, `SELECT ${rpc("invalid","now()")}`]) {
        // An empty relation needs no row predicate. Seed a valid request before
        // corrupting the policy so the view must decide whether it may be read.
        const result = psql(`BEGIN; ${safe} ${clock("served_at", true)}
          ${fixture("invalidPolicy", "statement_timestamp()")}
          UPDATE public.feature_flags SET metadata=metadata || '${JSON.stringify(bad)}'::jsonb WHERE flag='${flag}';
          SET LOCAL ROLE service_role; ${probe}; ROLLBACK;`);
        assert.notEqual(result.status, 0, `refuse ${probe} under ${JSON.stringify(bad)}`);
        assert.match(result.stderr,/testing policy/);
      }
    }
  });
});

describe("Account-linked Discovery shadow copies have their own local event policy", { skip: !HAVE_DB }, () => {
  const flag = "discovery_shadow_retention_enabled";
  const cutoff = "statement_timestamp()-interval '720 hours'";
  const user = randomUUID();
  const seed = `INSERT INTO auth.users(id) VALUES ('${user}');`;
  const policy = (mode: string, active: boolean) => `
    UPDATE public.feature_flags SET enabled=${active},metadata=jsonb_set(metadata,'{clock}','"${mode}"')
    WHERE flag='${flag}';`;
  const insert = (origin: string, clock?: string) => `INSERT INTO public.discovery_shadow_serves
    (user_id,destination,category,radius_km,page,page_size,serve_point,legacy_total,pde_total,overlap_count,
     displaced_count,top_changed,engine_mode,mode_reason${clock ? ",observed_at" : ""})
    VALUES ('${user}','local','local',3,1,10,1,1,1,1,0,false,'shadow','${origin}'${clock ? "," + clock : ""});`;
  const safe = `LOCK TABLE public.discovery_shadow_serves IN SHARE ROW EXCLUSIVE MODE;
    DO $$ BEGIN IF EXISTS(SELECT FROM public.discovery_shadow_serves)
    THEN RAISE EXCEPTION 'Use a disposable empty shadow table'; END IF; END $$;`;
  const local = (s: string) => exec(`BEGIN; ${safe} ${seed} ${s} ROLLBACK;`);
  const purge = "public.purge_expired_discovery_shadow_serves(1)";
  const view = "public.discovery_shadow_serves_visible";

  it("applies original event time at the exact boundary, keeps the last microsecond, and refuses missing or future times", () => {
    local(`SET LOCAL TIME ZONE 'America/New_York';
      ${policy("observed_at", false)}
      DO $$ BEGIN
        ${insert("expired", `${cutoff} - interval '1 microsecond'`)}
        ${insert("boundary", cutoff)}
        ${insert("eligible", `${cutoff} + interval '1 microsecond'`)}
        ${insert("missing")}
        ${insert("future", "'infinity'")}
        IF (SELECT array_agg(mode_reason) FROM public.discovery_shadow_serves) IS DISTINCT FROM ARRAY['eligible']
        THEN RAISE EXCEPTION 'Incorrect event boundary or provenance'; END IF;
      END $$;`);
  });

  it("reads genuine old-schema receipts while off, then hides expired and unclocked rows through a cleanup outage", () => {
    const actual = local(`${policy("manual", false)}
      ${insert("historic")}
      ${insert("delayed", `${cutoff}-interval '1 second'`)}
      ${insert("valid","statement_timestamp()")}
      SET LOCAL ROLE service_role;
      SELECT count(*) FROM ${view};
      SELECT ${purge}->>'status';
      RESET ROLE;
      ${policy("observed_at", false)}
      SET LOCAL ROLE service_role;
      SELECT count(*) FROM ${view};
      SELECT ${purge}->>'status';
      RESET ROLE;
      SELECT count(*) FROM public.discovery_shadow_serves;
      ${policy("observed_at", true)}
      SET LOCAL ROLE service_role;
      SELECT ${purge};
      SELECT ${purge};
      SELECT ${purge};
      RESET ROLE;
      SELECT string_agg(mode_reason,',') FROM public.discovery_shadow_serves;
      DELETE FROM auth.users WHERE id='${user}';
      SELECT count(*) FROM public.discovery_shadow_serves;`);
    assert.deepEqual(actual.slice(0, 5), ["3","disabled","1","disabled","3"]);
    assert.deepEqual(actual.slice(5,8).map(v=>JSON.parse(v)), [
      {status:"purged",deleted:1,more:true},{status:"purged",deleted:1,more:false},{status:"purged",deleted:0,more:false},
    ]);
    assert.deepEqual(actual.slice(8), ["valid","0"]);
  });

  it("keeps the clock selected when cleanup pauses so configuration cannot revive an expired backlog", () => {
    for (const downgrade of [policy("manual",false), `DELETE FROM public.feature_flags WHERE flag='${flag}'`]) {
      const result = psql(`BEGIN; ${policy("observed_at",true)} ${downgrade}; ROLLBACK;`);
      assert.notEqual(result.status,0); assert.match(result.stderr,/selected event clock/);
    }
  });

  it("fails closed for a missing or cross-dataset scope and keeps raw identities and deletes out of service access", () => {
    for (const invalid of [
      "metadata=metadata-'retention_scope'",
      "metadata=jsonb_set(metadata,'{applies_to}','\"public.recommendations\"')",
      "metadata=jsonb_set(metadata,'{keep_days}','31')",
    ]) {
      for (const op of [`SELECT * FROM public.discovery_shadow_retention_policy`, `SELECT ${purge}`, insert("replay", "statement_timestamp()")]) {
        const result=psql(`BEGIN; ${safe} ${seed} ${policy("observed_at",true)}
          UPDATE public.feature_flags SET ${invalid} WHERE flag='${flag}'; SET LOCAL ROLE service_role; ${op}; ROLLBACK;`);
        assert.notEqual(result.status,0);
        assert.match(result.stderr,/Invalid local shadow retention scope/);
      }
    }
    for (const [role,sql] of [["service_role","SELECT user_id FROM public.discovery_shadow_serves"],
      ["service_role","DELETE FROM public.discovery_shadow_serves WHERE false"],["anon",`SELECT * FROM ${view}`],
      ["authenticated",`SELECT * FROM ${view}`],["authenticated",`SELECT ${purge}`]]) {
      const result=psql(`BEGIN; SET LOCAL ROLE ${role}; ${sql}; ROLLBACK;`);
      assert.notEqual(result.status,0); assert.match(result.stderr,/permission denied/);
    }
  });
});
