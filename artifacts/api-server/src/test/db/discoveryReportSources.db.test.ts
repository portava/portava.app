import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { exec, HAVE_DB } from "./localDb.js";
import { REQUEST_LOG_SCHEMA_SQL } from "../../lib/discoveryRequestLogSchema.js";
import { traceServeRequestsSql } from "../../lib/discoveryTraceRead.js";
import { ecosystemPagesSql } from "../../lib/discoveryEcosystemGovernor.js";

// Exact copies of 4059 and 4075 from PR #827 at 6417cb3cc, applied inside a
// transaction that rolls back. The names carry no number because no runner may
// treat them as migrations.
function proposal(file: string, digest: string) {
  const sql = readFileSync(new URL("proposals/" + file, import.meta.url), "utf8");
  assert.equal(createHash("sha256").update(sql).digest("hex"), digest);
  return sql.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
}
const requests = proposal("pr827_discovery_request_event_retention.sql", "9bcf1841ce9ff78492806df08dd102fe1760102a37f257432820020d364e77f3");
const shadow = proposal("pr827_discovery_shadow_event_retention.sql", "07b668988e727b9e26f1c9cffd08e3f8e2add0e1907735af002ec6739e2e67f3");

it("the installed request source supports both reports under service_role", { skip: !HAVE_DB }, () => {
  const [mode] = exec(`BEGIN; SET LOCAL ROLE service_role; ${REQUEST_LOG_SCHEMA_SQL} ROLLBACK;`);
  assert.ok(mode === "legacy" || mode === "t");
  const legacy = mode === "legacy";
  const rows = exec(`BEGIN;
    SET LOCAL ROLE service_role;
    SELECT (now()-interval '1 minute')::text AS since \\gset
    \\set until 'infinity'
    ${traceServeRequestsSql(legacy)}
    ${ecosystemPagesSql(legacy)}
    ROLLBACK;`);
  assert.ok(Array.isArray(JSON.parse(rows.slice(0,-1).join("\n"))));
  assert.ok(JSON.parse(rows.at(-1)!).pages >= 0);
});

it("event clocks with cleanup paused withhold expired windows and reject a partial install", { skip: !HAVE_DB }, () => {
  const [mode] = exec(REQUEST_LOG_SCHEMA_SQL);
  assert.ok(mode === "legacy" || mode === "t");
  const rows = exec(`BEGIN;
    ${mode === "legacy" ? requests + "\n" + shadow : ""}
    INSERT INTO auth.users(id) VALUES (gen_random_uuid()) RETURNING id AS actor \\gset
    INSERT INTO public.discovery_shadow_serves
      (user_id,destination,category,radius_km,page,page_size,serve_point,legacy_total,pde_total,overlap_count,
       displaced_count,top_changed,engine_mode,mode_reason,observed_at)
      SELECT :'actor','local','local',3,1,size,1,1,1,1,0,false,'shadow','fixture',statement_timestamp()-age
      FROM (VALUES (81,interval '31 days'),(82,interval '1 minute')) f(size,age);
    INSERT INTO public.recommendations
      (id,viewer_class,session_id,surface,serve_point,model_version,served_count,item_ids,item_kinds,served_at)
      SELECT left(md5(gen_random_uuid()::text),22),'anonymous',gen_random_uuid(),'discovery',1,
        'report90',1,ARRAY['db/test'],ARRAY['place'],statement_timestamp()-age
      FROM (VALUES (interval '31 days'),(interval '1 minute')) f(age);
    SELECT count(*) FROM public.recommendations WHERE model_version='report90';
    SELECT count(*) FROM public.discovery_shadow_serves WHERE user_id=:'actor';
    UPDATE public.feature_flags SET enabled=false, metadata=metadata ||
      '{"clock":"served_at","keep_days":30,"retention_scope":"testing","applies_to":"public.recommendations"}'::jsonb
      WHERE flag='discovery_serve_log_retention_enabled';
    UPDATE public.feature_flags SET enabled=false, metadata=metadata || '{"clock":"observed_at"}'::jsonb
      WHERE flag='discovery_shadow_retention_enabled';
    SET LOCAL ROLE service_role;
    ${REQUEST_LOG_SCHEMA_SQL}
    \\set since '-infinity'
    \\set until 'infinity'
    ${traceServeRequestsSql(false)}
    ${ecosystemPagesSql(false)}
    SELECT count(*) FROM public.recommendations_visible WHERE model_version='report90';
    SELECT page_size FROM public.discovery_shadow_serves_visible WHERE page_size IN (81,82) ORDER BY page_size;
    SELECT cutoff IS NOT NULL FROM public.discovery_shadow_retention_policy;
    SELECT count(*) FROM public.discovery_shadow_serves_visible WHERE observed_at <= public.discovery_shadow_event_cutoff();
    RESET ROLE;
    ALTER VIEW public.recommendations_visible RENAME TO unavailable_4059;
    ALTER FUNCTION public.discovery_request_event_cutoff() RENAME TO unavailable_4059_cutoff;
    SET LOCAL ROLE service_role;
    ${REQUEST_LOG_SCHEMA_SQL}
    ROLLBACK;`);
  assert.deepEqual(rows.splice(0,2), ["2","2"]);
  assert.equal(rows[0], "t");
  assert.equal(rows[1], "null");
  assert.deepEqual(JSON.parse(rows[2]!), { retention_expired: true });
  assert.deepEqual(rows.slice(3), ["1", "82", "t", "0", "f"]);
});
