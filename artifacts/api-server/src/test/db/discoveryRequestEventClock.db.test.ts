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
