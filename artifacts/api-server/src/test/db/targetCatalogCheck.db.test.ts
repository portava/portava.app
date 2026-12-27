/**
 * The read-only comparison of a target with the committed migrations
 * (docs/qualification/migration-crosswalk-dec18/verify-target-catalog.sql), run on the migrated chain.
 *
 * Green says that the expected values in the file are those of the current migrations. When a migration changes one
 * of the objects, this fails and names it: run make-catalog-check.mjs again. Every change below is made in the
 * transaction that the check itself rolls back. Skipped without LOCAL_DB_URL.
 */
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { HAVE_DB, psql } from "./localDb.ts";
import { bare, rollback } from "./proposalFixtures.ts";

const CHECK = readFileSync(new URL("../../../../../docs/qualification/migration-crosswalk-dec18/verify-target-catalog.sql", import.meta.url), "utf8");
const BEGIN = "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;";

/** What the check prints, as an operator sees it, and how psql ends. */
function report(script: string) {
  const run = psql(script);
  const lines = run.stdout.split("\n").filter(Boolean);
  return { status: run.status, stderr: run.stderr, stops: lines.filter((l) => l.startsWith("STOP | ")), result: lines.at(-1) ?? "", lines };
}
/** The check in a transaction that has already changed something. It still turns read only before it reads. */
const inside = (change: string, readOnly = "SET TRANSACTION READ ONLY;") => report(`BEGIN;\n${change}\n${CHECK.replace(BEGIN, readOnly)}`);
function passes(run: ReturnType<typeof report>) {
  assert.equal(run.status, 0, run.stderr || run.lines.join("\n"));
  assert.equal(run.lines.length, 1, run.lines.join("\n"));
  assert.match(run.result, /^RESULT \| OK \| 0 differences; \d+ facts of \d+ objects compared; /);
}
/** Exactly these lines, in this order, and the end that an operator cannot miss. */
function stops(run: ReturnType<typeof report>, expected: RegExp[]) {
  assert.equal(run.stops.length, expected.length, run.lines.join("\n") + run.stderr);
  expected.forEach((line, i) => assert.match(run.stops[i]!, line));
  assert.ok(run.result.startsWith(`RESULT | STOP | ${expected.length} differences; `), run.result);
  assert.equal(run.lines.length, expected.length + 1);
  assert.equal(run.status, 3);
  assert.match(run.stderr, /verify-target-catalog: the result is STOP/);
}
/** Replaces one text in an installed function and leaves everything else of it alone. */
const edit = (signature: string, from: string, to: string) => `DO $edit$ DECLARE body text := pg_get_functiondef('${signature}'::regprocedure); BEGIN
  IF position($a$${from}$a$ IN body) = 0 THEN RAISE EXCEPTION 'fixture: text not found'; END IF;
  EXECUTE replace(body, $a$${from}$a$, $a$${to}$a$); END $edit$;`;

const OPTIONS = "public.reviewed_trail_options(uuid,uuid,uuid,uuid,bigint)";
const COORDINATE = "public.roam_coordinate(uuid,uuid,text,jsonb)";

it("the check only reads system catalogs, and only inside one read-only transaction", () => {
  assert.equal(CHECK.split(BEGIN).length, 2);
  const [head, rest] = CHECK.split(BEGIN) as [string, string];
  const [body, tail] = rest.split("\nROLLBACK;\n") as [string, string];
  assert.doesNotMatch(head.replace(/^--.*$/gm, "").replace(/^\\.*$/gm, ""), /\S/, "nothing runs before the transaction");
  assert.match(tail, /^\\if :stop\nDO \$stop\$ BEGIN RAISE EXCEPTION '[^']*'; END \$stop\$;\n\\endif\n$/, "after it only the exit code is set");
  // The expected values are data and may hold any word. Everything else is the query.
  const query = body.replace(/'(?:[^']|'')*'/g, "''");
  assert.doesNotMatch(query, /\b(CREATE|INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER|GRANT|REVOKE|TEMP|TEMPORARY|COPY|CALL|EXECUTE|query_to_xml|dblink|pg_read\w*|pg_ls\w*|lo_\w*)\b/);
  assert.equal(query.match(/;$/gm)?.length, 4, "three SET LOCAL and the comparison; the psql variable has no semicolon");
  const own = new Set([...query.matchAll(/(?:^WITH |^\), |^, |\), )(\w+)(?:\([^()]*\))? AS (?:MATERIALIZED )?\(/gm)].map((m) => m[1]!));
  assert.ok(["scope", "expected", "earlier", "role", "fn", "rel", "acl", "found", "present", "report", "lines"].every((name) => own.has(name)), [...own].join());
  const read = [...query.matchAll(/(?<!DISTINCT )\b(?:FROM|JOIN)\s+(?:LATERAL\s+)?([a-z_]+)(\()?/g)].filter((m) => !m[2]).map((m) => m[1]!);
  assert.deepEqual([...new Set(read)].filter((name) => !own.has(name) && !name.startsWith("pg_")), []);
});

describe("a target is compared with the committed migrations", { skip: !HAVE_DB && "LOCAL_DB_URL required" }, () => {
  // Whatever the cases did was rolled back.
  after(() => passes(report(CHECK)));

  it("the migrated chain has no difference", () => passes(report(CHECK)));

  // What a read-only account may do. It owns nothing, reads no table and may not make a temporary object.
  it("a role without any right on the tables gets the same answer", () => {
    const run = report(`BEGIN; SET LOCAL SESSION AUTHORIZATION anon;\n${CHECK.replace(BEGIN, "SET TRANSACTION READ ONLY;")}`);
    passes(run);
    assert.match(run.result, /, as anon$/);
  });

  it("a changed body, also one that keeps every right", () => stops(inside(edit(OPTIONS, "LIMIT 9", "LIMIT 90")),
    [/^STOP \| body differs \| public\.reviewed_trail_options\(uuid, uuid, uuid, uuid, bigint\) \(row 98\): expected [0-9a-f]{64}, found [0-9a-f]{64}$/]));

  it("an extra grant: on a function, a view, one column of a private table, and to everybody", () => stops(inside(`
    GRANT EXECUTE ON FUNCTION public.roam_recovery_action(uuid,text,jsonb) TO authenticated;
    GRANT SELECT ON public.trip_opportunity_place_reviews TO anon;
    GRANT SELECT(command_id) ON public.trip_command_receipts TO authenticated;
    GRANT EXECUTE ON FUNCTION public.rab_claim_review_effects(uuid) TO PUBLIC;`), [
    /^STOP \| unexpected grant to PUBLIC \| public\.rab_claim_review_effects\(uuid\) \(row 147\): found EXECUTE$/,
    /^STOP \| unexpected grant to authenticated \| public\.roam_recovery_action\(uuid, text, jsonb\) \(row 166\): found EXECUTE$/,
    /^STOP \| unexpected column grant to authenticated \| public\.trip_command_receipts \(row 129\): found command_id\.SELECT$/,
    /^STOP \| unexpected grant to anon \| public\.trip_opportunity_place_reviews \(row 99\): found SELECT$/,
  ]));

  it("a missing trigger, and one that is switched off", () => stops(inside(`
    DROP TRIGGER discovery_block_write ON public.blocks;
    DROP TRIGGER roam_close_expired_review ON public.roam_core_jobs;
    ALTER TABLE public.trust_events DISABLE TRIGGER trust_events_rab_review_credit_guard;`), [
    /^STOP \| trigger missing \| public\.blocks\.discovery_block_write \(row 200\): last set by 4355$/,
    /^STOP \| trigger roam_close_expired_review missing \| public\.roam_core_jobs \(row 169\): expected CREATE TRIGGER .*, enabled$/,
    /^STOP \| trigger differs \| public\.trust_events\.trust_events_rab_review_credit_guard \(row 147\): expected .*, enabled, found .*, disabled$/,
  ]));

  it("a changed search path", () => stops(inside(`
    ALTER FUNCTION ${COORDINATE} SET search_path=public;
    ALTER FUNCTION public.trail_review_binding_matches(uuid,jsonb,jsonb) RESET search_path;`), [
    /^STOP \| search_path differs \| public\.roam_coordinate\(uuid, uuid, text, jsonb\) \(row 169\): expected pg_catalog, public, found public$/,
    /^STOP \| search_path differs \| public\.trail_review_binding_matches\(uuid, jsonb, jsonb\) \(row 129\): expected pg_catalog, found not set$/,
  ]));

  it("changed rights: definer for invoker, another owner, a view that reads with its owner's rights", () => stops(inside(`
    ALTER FUNCTION ${OPTIONS} SECURITY DEFINER;
    ALTER FUNCTION public.compass_note_visible(uuid,text,text) OWNER TO authenticator;
    ALTER VIEW public.trip_opportunity_place_reviews RESET (security_invoker);`), [
    /^STOP \| owner differs \| public\.compass_note_visible\(uuid, text, text\) \(row 195\): expected postgres, found authenticator$/,
    /^STOP \| security differs \| public\.reviewed_trail_options\(.*\) \(row 98\): expected SECURITY INVOKER, found SECURITY DEFINER$/,
    /^STOP \| form differs \| public\.trip_opportunity_place_reviews \(row 99\): expected view with security_invoker=true, found view$/,
  ]));

  it("an open table: a new policy, a lost policy and row security switched off", () => stops(inside(`
    CREATE POLICY opened ON public.discovery_place_saves FOR SELECT TO anon USING (true);
    DROP POLICY rank_events_deny_update_clients ON public.rank_events;
    ALTER TABLE public.roam_trip_links DISABLE ROW LEVEL SECURITY;`), [
    /^STOP \| unexpected policy opened \| public\.discovery_place_saves \(row 200\): found permissive for select to anon using \(true\) check \(\)$/,
    /^STOP \| policy rank_events_deny_update_clients missing \| public\.rank_events \(row 200\): expected /,
    /^STOP \| row security differs \| public\.roam_trip_links \(row 169\): expected on, found off$/,
  ]));

  it("a second function of the same name, which a caller could reach instead", () => stops(inside(
    "CREATE FUNCTION public.compass_note_visible(uuid,text,text,boolean) RETURNS boolean LANGUAGE sql AS 'SELECT true';"),
    [/^STOP \| unexpected function of the same name \| public\.compass_note_visible\(uuid, text, text, boolean\)$/]));

  // The state of a target on which 4349 and 4345 are still to come.
  it("before 4345 and 4349 it names the original bodies and the missing helper", () => stops(inside(`${bare(rollback(4349))}\n${bare(rollback(4345))}`), [
    /^STOP \| body differs \| public\.compass_note_visible\(uuid, text, text\) \(row 195\): it still is the body that 4302 left; expected the one of 4345$/,
    /^STOP \| grant to service_role missing \| public\.compass_note_visible\(uuid, text, text\) \(row 195\): expected EXECUTE$/,
    /^STOP \| body differs \| public\.open_trail_itinerary\(uuid, uuid, uuid, jsonb\) \(row 129\): it still is the body that 4275 left; expected the one of 4349$/,
    /^STOP \| body differs \| public\.trail_request_current\(public\.trail_itinerary_requests, bigint\) \(row 129\): it still is the body that 4275 left; expected the one of 4349$/,
    /^STOP \| function missing \| public\.trail_review_binding_matches\(uuid, jsonb, jsonb\) \(row 129\): last set by 4349$/,
  ]));

  it("a copy of the file that lost its read-only transaction does not pass", () => stops(inside("", ""),
    [/^STOP \| the transaction is not read only \| /]));
});
