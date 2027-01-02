/**
 * The read-only comparison of a target with the committed migrations
 * (docs/qualification/migration-crosswalk-dec18/verify-target-catalog.sql), run on the migrated chain.
 *
 * Green says that the expected values in the file are those of the current migrations. When a migration changes one
 * of the objects, this fails and names it: run make-catalog-check.mjs again. It also fails when that script has
 * changed and the file has not. Every change below is made in the transaction that the check itself rolls back. Skipped without LOCAL_DB_URL.
 * run-tests.sh: before any suite that rebuilds the database.
 */
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { HAVE_DB, LOCAL_DB_URL, psql } from "./localDb.ts";
import { bare, migration, rollback } from "./proposalFixtures.ts";

const FOLDER = new URL("../../../../../docs/qualification/migration-crosswalk-dec18/", import.meta.url);
const CHECK = readFileSync(new URL("verify-target-catalog.sql", FOLDER), "utf8");
const RECEIPTS = readFileSync(new URL("verify-target.sql", FOLDER), "utf8");
const REFERENCE = readFileSync(new URL("target-check-reference.md", FOLDER), "utf8");
/** What some databases carry beside the committed migrations: the booking rule that 4468 retires, and the reviews that 4472 reconciles. */
const EARLIER_RULE = readFileSync(new URL("../fixtures/earlierBuddySlotRule.sql", import.meta.url), "utf8");
const EARLIER_REVIEWS = readFileSync(new URL("../fixtures/earlierBuddyReviewDesign.sql", import.meta.url), "utf8");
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
/** What a copy of make-catalog-check.mjs prints for this database. It only accepts an address without a password. */
function printed(script: string): string {
  const url = new URL(LOCAL_DB_URL), home = mkdtempSync(join(tmpdir(), "catalog-check-"));
  try {
    writeFileSync(join(home, "pass"), `*:*:*:*:${decodeURIComponent(url.password).replace(/[\\:]/g, "\\$&")}\n`, { mode: 0o600 });
    const run = spawnSync(process.execPath, ["--input-type=module", "-"], { cwd: fileURLToPath(FOLDER), input: script, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
      env: { PATH: process.env["PATH"], PGPASSFILE: join(home, "pass"), LOCAL_DB_URL: `postgresql://${url.username}@127.0.0.1:${url.port}${url.pathname}` } });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  } finally { rmSync(home, { recursive: true }); }
}
/** Replaces one text in an installed function and leaves everything else of it alone. */
const edit = (signature: string, from: string, to: string) => `DO $edit$ DECLARE body text := pg_get_functiondef('${signature}'::regprocedure); BEGIN
  IF position($a$${from}$a$ IN body) = 0 THEN RAISE EXCEPTION 'fixture: text not found'; END IF;
  EXECUTE replace(body, $a$${from}$a$, $a$${to}$a$); END $edit$;`;

const OPTIONS = "public.reviewed_trail_options(uuid,uuid,uuid,uuid,bigint)";
const BOOKINGS = "public.reviewed_trail_option_bookings(uuid,uuid,uuid,uuid,bigint)";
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
  assert.ok(["scope", "with_extension", "expected", "earlier", "role", "fn", "rel", "acl", "found", "present", "report", "lines"].every((name) => own.has(name)), [...own].join());
  const read = [...query.matchAll(/(?<!DISTINCT )\b(?:FROM|JOIN)\s+(?:LATERAL\s+)?([a-z_]+)(\()?/g)].filter((m) => !m[2]).map((m) => m[1]!);
  assert.deepEqual([...new Set(read)].filter((name) => !own.has(name) && !name.startsWith("pg_")), []);
});

describe("a target is compared with the committed migrations", { skip: !HAVE_DB && "LOCAL_DB_URL required" }, () => {
  // Whatever the cases did was rolled back.
  after(() => passes(report(CHECK)));

  it("the migrated chain has no difference", () => passes(report(CHECK)));

  it("detects direct client access to the stamp RPC and an altered Discovery index", () => {
    const rpc = inside("GRANT EXECUTE ON FUNCTION public.save_passport_stamp_style(uuid, uuid, jsonb, integer) TO authenticated;");
    assert.ok(rpc.stops.some(line => line.includes("unexpected grant to authenticated") && line.includes("public.save_passport_stamp_style(")));
    const index = inside(`DROP INDEX public.rank_events_discovery_item_served_idx;
      CREATE INDEX rank_events_discovery_item_served_idx ON public.rank_events(item_id);`);
    assert.ok(index.stops.some(line => line.includes("public.rank_events_discovery_item_served_idx")));
  });

  it("recognises only the reviewed invoker path and still rejects a changed trigger", () => {
    passes(inside("ALTER FUNCTION public.prevent_default_collection_delete() SET search_path = public, pg_temp;"));
    const wrongPath = inside("ALTER FUNCTION public.prevent_default_collection_delete() SET search_path = pg_temp, public;");
    assert.ok(wrongPath.stops.some(s => s.includes("public.collections") && s.includes("enforce_default_collection_no_delete")));
    const elevated = inside("ALTER FUNCTION public.prevent_default_collection_delete() SECURITY DEFINER;");
    assert.ok(elevated.stops.some(s => s.includes("public.collections") && s.includes("enforce_default_collection_no_delete")));
  });

  it("detects a disabled friendship guard even with the 4469 receipt intact", () => {
    stops(inside("ALTER TABLE public.user_friendships DISABLE TRIGGER friend_pair_joined;"), [
      /^STOP \| trigger differs \| public\.user_friendships\.friend_pair_joined \(row 393\): expected .*, disabled$/,
    ]);
  });

  it("detects a disabled 4469 cooldown guard", () => {
    stops(inside("ALTER TABLE public.user_interaction_cooldowns DISABLE TRIGGER interaction_pause_kept;"), [
      /^STOP \| trigger differs \| public\.user_interaction_cooldowns\.interaction_pause_kept \(row 393\): expected .*, disabled$/,
    ]);
  });

  it("requires service-only execution of the 4470 share counter", () => {
    stops(inside("GRANT EXECUTE ON FUNCTION public.count_event_share_link_use(uuid) TO authenticated;"), [
      /^STOP \| unexpected grant to authenticated \| public\.count_event_share_link_use\(uuid\) \(row 393\): found EXECUTE$/,
    ]);
    stops(inside("REVOKE EXECUTE ON FUNCTION public.count_event_share_link_use(uuid) FROM service_role;"), [
      /^STOP \| grant to service_role missing \| public\.count_event_share_link_use\(uuid\) \(row 393\): expected EXECUTE$/,
    ]);
  });

  it("requires service-only execution of 4470 event departure", () => {
    stops(inside("GRANT EXECUTE ON FUNCTION public.leave_event(uuid, uuid, boolean) TO authenticated;"), [
      /^STOP \| unexpected grant to authenticated \| public\.leave_event\(uuid, uuid, boolean\) \(row 393\): found EXECUTE$/,
    ]);
    stops(inside("REVOKE EXECUTE ON FUNCTION public.leave_event(uuid, uuid, boolean) FROM service_role;"), [
      /^STOP \| grant to service_role missing \| public\.leave_event\(uuid, uuid, boolean\) \(row 393\): expected EXECUTE$/,
    ]);
  });

  it("4485 detects a changed decision body or changed access to Buddy approvals", () => {
    const signature = "public.rab_decide_application(uuid, jsonb, jsonb)";
    stops(inside(edit(signature, "IF state<>p_seen", "IF state IS DISTINCT FROM p_seen")), [
      /^STOP \| body differs \| public\.rab_decide_application\(uuid, jsonb, jsonb\) \(row 147, 393\): expected [0-9a-f]{64}, found [0-9a-f]{64}$/,
    ]);
    stops(inside(`GRANT EXECUTE ON FUNCTION ${signature} TO authenticated;`), [
      /^STOP \| unexpected grant to authenticated \| public\.rab_decide_application\(uuid, jsonb, jsonb\) \(row 147, 393\): found EXECUTE$/,
    ]);
    stops(inside(`REVOKE EXECUTE ON FUNCTION ${signature} FROM service_role;`), [
      /^STOP \| grant to service_role missing \| public\.rab_decide_application\(uuid, jsonb, jsonb\) \(row 147, 393\): expected EXECUTE$/,
    ]);
  });

  it("identifies both original pricing bodies when 4467 is present without 4492", () => stops(inside(bare(rollback(4492))), [
    /^STOP \| body differs \| public\.rab_change_refusal\(public\.rent_buddy_bookings, text, jsonb, timestamp with time zone\) \(row 393\): it still is the body that 4467 left; expected the one of 4492$/,
    /^STOP \| body differs \| public\.rab_decide_booking_change\(uuid, uuid, uuid, text, text, jsonb\) \(row 393\): it still is the body that 4467 left; expected the one of 4492$/,
  ]));

  it("the earlier booking rule that 4468 retires, although everything that 4468 made is there", () => stops(inside(EARLIER_RULE),
    [/^STOP \| retired constraint still present \| public\.rent_buddy_bookings\.rb_accepted_slot_overlap \(row 393\): 4468 retires it$/]));

  it("each rule of 4200 and 4202 that 4468 relies on", () => stops(inside(["rab_active_positive_duration", "rab_active_booking_no_overlap", "rab_mixed_booking_no_overlap", "rab_exact_booking_no_overlap"]
    .map((rule) => `ALTER TABLE public.rent_buddy_bookings DROP CONSTRAINT ${rule};`).join("\n")), [
    /^STOP \| constraint missing \| public\.rent_buddy_bookings\.rab_active_booking_no_overlap \(row 393\): last set by 4202$/,
    /^STOP \| constraint missing \| public\.rent_buddy_bookings\.rab_active_positive_duration \(row 393\): last set by 4200$/,
    /^STOP \| constraint missing \| public\.rent_buddy_bookings\.rab_exact_booking_no_overlap \(row 393\): last set by 4202$/,
    /^STOP \| constraint missing \| public\.rent_buddy_bookings\.rab_mixed_booking_no_overlap \(row 393\): last set by 4202$/,
  ]));

  // They keep their owner and rights when 4472 replaces them, so a right that was opened before stays open.
  it("an open right and a lost search path of the two release functions that 4472 replaces", () => stops(inside(["rab_refresh_review_release(uuid)", "rab_release_due_reviews()"]
    .map((f) => `GRANT EXECUTE ON FUNCTION public.${f} TO authenticated;\nALTER FUNCTION public.${f} RESET search_path;`).join("\n")), [
    /^STOP \| search_path differs \| public\.rab_refresh_review_release\(uuid\) \(row 393\): expected pg_catalog, public, found not set$/,
    /^STOP \| unexpected grant to authenticated \| public\.rab_refresh_review_release\(uuid\) \(row 393\): found EXECUTE$/,
    /^STOP \| search_path differs \| public\.rab_release_due_reviews\(\) \(row 393\): expected pg_catalog, public, found not set$/,
    /^STOP \| unexpected grant to authenticated \| public\.rab_release_due_reviews\(\) \(row 393\): found EXECUTE$/,
  ]));

  // 4472 keeps a policy and two triggers of that design on purpose. The guide has to name exactly what the check then prints.
  it("beside the earlier design of the reviews a correct 4472 leaves the three lines that the guide lists, and nothing else", () => {
    const listed = REFERENCE.match(/^STOP \| .*$/gm) ?? [];
    assert.equal(listed.length, 3);
    const run = inside(`${bare(rollback(4472))}\n${EARLIER_REVIEWS}\n${bare(migration(4472))}`);
    assert.deepEqual(run.stops, listed, run.stderr);
    assert.ok(run.result.startsWith("RESULT | STOP | 3 differences; "), run.result);
    // Without 4472 there is more, so the three lines cannot hide a missing repair.
    assert.ok(inside(`${bare(rollback(4472))}\n${EARLIER_REVIEWS}`).stops.length > 3);
  });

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

  // The title history that trail_review_binding_matches trusts is only as good as this trigger.
  it("an append-only trigger of the trip history that is off, dropped, or whose function lets the change through", () => {
    const line = (item: string, rest: string) => [new RegExp(`^STOP \\| trigger trg_trip_events_append_only ${item} \\| public\\.trip_events \\(row 129\\): ${rest}$`)];
    stops(inside("ALTER TABLE public.trip_events DISABLE TRIGGER trg_trip_events_append_only;"), line("differs", "expected .*, enabled, found .*, disabled"));
    stops(inside("DROP TRIGGER trg_trip_events_append_only ON public.trip_events;"), line("missing", "expected CREATE TRIGGER .*, enabled"));
    stops(inside("CREATE OR REPLACE FUNCTION public.trip_events_refuse_update() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';"),
      line("differs", "expected .* with function [0-9a-f]{64}, enabled, found .* with function [0-9a-f]{64}, enabled"));
  });

  it("a new trigger on a table that many features share", () => stops(inside(`
    CREATE TRIGGER changed_place BEFORE UPDATE ON public.discovery_places FOR EACH ROW EXECUTE FUNCTION public.discovery_exclusion_write();
    CREATE TRIGGER changed_profile BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.discovery_exclusion_write();`), [
    /^STOP \| unexpected trigger changed_place \| public\.discovery_places \(row 200\): found CREATE TRIGGER /,
    /^STOP \| unexpected trigger changed_profile \| public\.profiles \(row 200\): found CREATE TRIGGER /,
  ]));

  // 3982 needs an extension that the servers of these suites do not have, so no replay runs it. A target can have both.
  describe("the trigger that 3982 adds to a compared table, where the extension vector is", () => {
    // Only the entry in the catalog: the check asks for nothing else of an extension.
    const vector = `SET LOCAL allow_system_table_mods = on;
      INSERT INTO pg_catalog.pg_extension(oid, extname, extowner, extnamespace, extrelocatable, extversion)
      SELECT (SELECT max(oid::bigint) + 1 FROM pg_catalog.pg_extension)::oid, 'vector', 10, 'extensions'::regnamespace, true, '0.8.0';`;
    const update = migration(3982), from = "CREATE FUNCTION public.media_visual_index_source_changed()", to = "CREATE FUNCTION public.media_visual_index_consent_changed()";
    const made = update.slice(update.indexOf(from), update.indexOf(to));
    const line = (item: string, rest: string) => new RegExp(`^STOP \\| ${item} \\| public\\.media_assets \\(row 393\\): ${rest}$`);
    const own = "trigger media_visual_index_source_changed", whole = "CREATE TRIGGER media_visual_index_source_changed AFTER UPDATE ON public\\.media_assets .* with function [0-9a-f]{64}, enabled";
    const compared = (run: ReturnType<typeof report>) => Number(/; (\d+) facts of /.exec(run.result)![1]);

    it("CONTROL: these servers have neither, and the text of 3982 holds both statements", () => {
      assert.equal(psql("SELECT count(*) FROM pg_extension WHERE extname = 'vector' UNION ALL SELECT count(*) FROM pg_trigger WHERE tgname = 'media_visual_index_source_changed'").stdout.trim(), "0\n0");
      assert.ok(made.startsWith(from) && /\nCREATE TRIGGER media_visual_index_source_changed [^;]*;\n\s*$/.test(made), made);
    });

    it("is there: no difference, and one fact more than without the extension", () => {
      const run = inside(`${vector}\n${made}`);
      passes(run);
      assert.equal(compared(run), compared(report(CHECK)) + 1);
    });

    it("is still required if the embeddings table remains without the extension", () =>
      stops(inside("CREATE TABLE public.media_visual_embeddings (id uuid);"), [line(`${own} missing`, `expected ${whole}`)]));

    it("is missing", () => stops(inside(vector), [line(`${own} missing`, `expected ${whole}`)]));

    it("is switched off, or fires at another time", () => {
      stops(inside(`${vector}\n${made}\nALTER TABLE public.media_assets DISABLE TRIGGER media_visual_index_source_changed;`), [line(`${own} differs`, `expected ${whole}, found .*, disabled`)]);
      stops(inside(`${vector}\n${made.replace("AFTER UPDATE ON", "AFTER UPDATE OF version ON")}`), [line(`${own} differs`, `expected ${whole}, found CREATE TRIGGER .* AFTER UPDATE OF version ON .*, enabled`)]);
    });

    it("has a function that lets the change through, or that runs with its owner's rights", () => {
      for (const change of ["CREATE OR REPLACE FUNCTION public.media_visual_index_source_changed() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS 'BEGIN RETURN NEW; END';",
        "ALTER FUNCTION public.media_visual_index_source_changed() SECURITY DEFINER;"])
        stops(inside(`${vector}\n${made}\n${change}`), [line(`${own} differs`, `expected ${whole}, found ${whole}`)]);
    });

    it("stands beside another trigger that no migration makes, with the extension and without it", () => {
      const other = "CREATE TRIGGER lost_asset BEFORE DELETE ON public.media_assets FOR EACH ROW EXECUTE FUNCTION public.discovery_exclusion_write();", found = line("unexpected trigger lost_asset", "found CREATE TRIGGER lost_asset .*, enabled");
      stops(inside(`${vector}\n${made}\n${other}`), [found]);
      stops(inside(other), [found]);
    });

    // Its function deletes from a table of 3982. Where that is missing, no update of a photo works.
    it("is there without the extension", () => stops(inside(made), [line(`unexpected ${own}`, `found ${whole}`)]));
  });

  // A rule rewrites the statement, so the row is lost without an error.
  it("a rule that drops new trip events in silence", () => stops(inside("CREATE RULE lost AS ON INSERT TO public.trip_events DO INSTEAD NOTHING;"),
    [/^STOP \| unexpected rule lost \| public\.trip_events \(row 129\): found CREATE RULE lost AS ON INSERT TO public\.trip_events DO INSTEAD NOTHING;, enabled$/]));

  // reviewed_trail_options runs with the caller's rights, so the server needs these two rights as well.
  it("execute taken from a function that a reader of row 98 calls, also two calls further down", () => stops(inside(`
    REVOKE EXECUTE ON FUNCTION public.ready_whole_trail(uuid,uuid,uuid,uuid,bigint,boolean,boolean) FROM service_role;
    REVOKE EXECUTE ON FUNCTION public.trail_person_calendar(public.trail_itinerary_requests,uuid,jsonb) FROM service_role;`), [
    /^STOP \| grant to service_role missing \| public\.ready_whole_trail\(uuid, uuid, uuid, uuid, bigint, boolean, boolean\) \(row 98[0-9, ]*\): expected EXECUTE$/,
    /^STOP \| grant to service_role missing \| public\.trail_person_calendar\(public\.trail_itinerary_requests, uuid, jsonb\) \(row 98[0-9, ]*\): expected EXECUTE$/,
  ]));

  it("booking invoices that a client can read", () => stops(inside(`
    GRANT SELECT ON public.trail_fare_bookings TO authenticated;
    CREATE POLICY opened ON public.trail_fare_bookings FOR SELECT TO authenticated USING (true);`), [
    /^STOP \| unexpected grant to authenticated \| public\.trail_fare_bookings \(row 98\): found SELECT$/,
    /^STOP \| unexpected policy opened \| public\.trail_fare_bookings \(row 98\): found permissive for select to authenticated using \(true\) check \(\)$/,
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

  // The types, the body and every right stay the same, but a call by position passes the person as the device.
  it("arguments that changed places", () => stops(inside(`DO $swap$ DECLARE body text := pg_get_functiondef('${BOOKINGS}'::regprocedure); BEGIN
      IF position('(actor uuid, device uuid, ' IN body) = 0 THEN RAISE EXCEPTION 'fixture: text not found'; END IF;
      DROP FUNCTION ${BOOKINGS};
      EXECUTE replace(body, '(actor uuid, device uuid, ', '(device uuid, actor uuid, ');
      REVOKE ALL ON FUNCTION ${BOOKINGS} FROM PUBLIC, anon, authenticated; GRANT EXECUTE ON FUNCTION ${BOOKINGS} TO service_role;
    END $swap$;`), [
    /^STOP \| form differs \| public\.reviewed_trail_option_bookings\(.*\) \(row 98\): expected \(actor uuid, device uuid, .*\) sql .*, found \(device uuid, actor uuid, .*\) sql /,
  ]));

  // The state of a target on which 4349 and 4345 are still to come.
  it("before 4345 and 4349 it names the original bodies and the missing helper", () => stops(inside(`${bare(rollback(4349))}\n${bare(rollback(4345))}`), [
    /^STOP \| body differs \| public\.compass_note_visible\(uuid, text, text\) \(row 195\): it still is the body that 4302 left; expected the one of 4345$/,
    /^STOP \| grant to service_role missing \| public\.compass_note_visible\(uuid, text, text\) \(row 195\): expected EXECUTE$/,
    /^STOP \| body differs \| public\.open_trail_itinerary\(uuid, uuid, uuid, jsonb\) \(row 129\): it still is the body that 4275 left; expected the one of 4349$/,
    /^STOP \| body differs \| public\.trail_request_current\(public\.trail_itinerary_requests, bigint\) \(row 129\): it still is the body that 4275 left; expected the one of 4349$/,
    /^STOP \| function missing \| public\.trail_review_binding_matches\(uuid, jsonb, jsonb\) \(row 129\): last set by 4349$/,
  ]));

  it("the committed file is what make-catalog-check.mjs prints, so a changed list needs a new file", () => {
    const list = readFileSync(new URL("make-catalog-check.mjs", FOLDER), "utf8");
    assert.ok(printed(list) === CHECK, "run make-catalog-check.mjs again and commit verify-target-catalog.sql");
    const longer = list.replace("const SCOPE = [\n", "const SCOPE = [\n  ['relation', 'public.stories', '98', '4044'],\n");
    assert.notEqual(longer, list);
    const other = printed(longer);
    assert.ok(other !== CHECK && other.includes("('relation','public.stories','98','last set by 4044')"), "an object added to the list shows");
    // Its body names the log only as INSERT INTO feature_flag_audit_log(columns), which reads like a call.
    const writer = printed(list.replace("const SCOPE = [\n", "const SCOPE = [\n  ['function', 'public.toggle_feature_flag_with_audit(text, boolean, uuid)', '98', '0'],\n"));
    assert.ok(writer.includes("('relation','public.feature_flag_audit_log','98','used by public.toggle_feature_flag_with_audit')"), "a table that a body writes to with a column list is found");
    // An update that no replay runs could add to a compared table unseen, so the list has to say what each of them adds.
    const silent = list.replace("  '3982_media_visual_index.sql': [[", "  'another.sql': [[");
    assert.notEqual(silent, list);
    assert.throws(() => printed(silent), /3982_media_visual_index\.sql is not replayed everywhere/);
  });

  it("a copy of the file that lost its read-only transaction does not pass", () => stops(inside("", ""),
    [/^STOP \| the transaction is not read only \| /]));
});

// verify-target.sql compares receipts, and what each recorded file must have left behind. up.sh records nothing and the files of
// PR 827 are not here, so the release receipts are written first, and only the lines that a change adds are looked at.
describe("the receipt check for Roam handovers, stamp permissions and the rules retired by 4468 and 4472", { skip: !HAVE_DB && "LOCAL_DB_URL required" }, () => {
  const rows = /WITH expected\(part, filename, sha256\) AS \(VALUES\n([\s\S]*?)\n\)/.exec(RECEIPTS)![1]!.split("\n").filter((l) => l.startsWith("  ('release "));
  const followups = /'(release 4407-\d+)'/.exec(rows.join())![1]!;
  // A replayed database has receipts and a merely migrated one has none. Both start from none here, so both answer alike.
  const receipts = `DELETE FROM public.schema_migration_ledger;
    INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) SELECT filename, CASE WHEN left_out THEN 'backfill' ELSE sha256 END, CASE WHEN left_out THEN 'backfill' ELSE 'ci' END
    FROM (SELECT *, filename LIKE '4383%' AS left_out FROM (VALUES\n${rows.join("\n").replace(/,$/, "")}) v(part,filename,sha256)) e ON CONFLICT(filename) DO UPDATE SET checksum=excluded.checksum, applied_by=excluded.applied_by;`;
  const stopsAfter = (change: string) => {
    const run = report(`BEGIN;\n${receipts}\n${change}\n${RECEIPTS.replace(BEGIN, "SET TRANSACTION READ ONLY;")}`);
    assert.match(run.result, /^RESULT \| STOP \| \d+ stop, /, run.stderr);
    return run.stops;
  };
  const plain = HAVE_DB ? stopsAfter("") : [];
  const added = (change: string) => stopsAfter(change).filter((l) => !plain.includes(l));
  const names = ["roam_coordinate(uuid, uuid, text, jsonb)", "roam_trip_action(uuid, uuid, text, jsonb)", "roam_core_claim(uuid, uuid)", "roam_core_enqueue(uuid, uuid, jsonb)"];

  it("CONTROL: with the receipts in place none of the four is reported", () => {
    assert.ok(plain.length > 0 && rows.length > 200);
    assert.deepEqual(plain.filter((l) => /roam_/.test(l)), []);
  });

  it("checks effective stamp permissions even when the 4465 receipt matches", () => {
    const warning = "STOP | stamp service permissions differ | public.passport_stamp_styles (4465)";
    assert.ok(!plain.includes(warning));
    for (const change of [
      "GRANT REFERENCES (revision) ON public.passport_stamp_styles TO service_role;",
      "REVOKE UPDATE ON public.passport_stamp_styles FROM service_role;",
      `DO $guard$ BEGIN
         IF current_setting('server_version_num')::integer >= 170000 THEN
           EXECUTE 'GRANT MAINTAIN ON public.passport_stamp_styles TO service_role';
         ELSE
           GRANT TRUNCATE ON public.passport_stamp_styles TO service_role;
         END IF;
       END $guard$;`,
    ]) assert.ok(added(change).includes(warning), change);
  });

  it("the earlier booking rule and the earlier deadline of a review, although their files are recorded", () => {
    assert.deepEqual(plain.filter((l) => /\brb_/.test(l)), []);
    assert.deepEqual(added(EARLIER_RULE),
      ["STOP | object present, but the receipts say it should not be | constraint public.rent_buddy_bookings.rb_accepted_slot_overlap (4468_rab_exact_slots_only.sql)"]);
    assert.deepEqual(added(EARLIER_REVIEWS),
      ["STOP | object present, but the receipts say it should not be | trigger public.rent_buddy_reviews.rb_set_review_deadline (4472_rab_review_one_release_rule.sql)"]);
  });

  for (const name of names) it(`a changed body of ${name}`, () => assert.deepEqual(
    added(`DO $edit$ DECLARE body text := pg_get_functiondef('public.${name}'::regprocedure); BEGIN EXECUTE regexp_replace(body, '\\mBEGIN\\M', 'BEGIN /* changed */'); END $edit$;`),
    [`STOP | function body is not the expected one | public.${name} (expected from ${/core_/.test(name) ? followups : "release 4075, 4076, 4318-4406"})`]));

  for (const [name, args, file] of [["roam_coordinate", "actor uuid, link_key uuid, op text, args jsonb", "4240_roam_coordinator.sql"], ["roam_trip_action", "actor uuid, link_key uuid, op text, terms jsonb", "4235_roam_trip_coordination.sql"]] as const)
    it(`a changed grant of ${name}: given to people, given to everybody, and taken from the server`, () => {
      const line = (what: string, role: string) => [`STOP | ${what} | grant-function public.${name}(${args}) TO ${role} (${file})`], on = `ON FUNCTION public.${name}(uuid,uuid,text,jsonb)`;
      for (const role of ["authenticated", "anon", "PUBLIC"]) assert.deepEqual(added(`GRANT EXECUTE ${on} TO ${role};`), line("object present, but the receipts say it should not be", role));
      assert.deepEqual(added(`REVOKE EXECUTE ${on} FROM service_role;`), line("object missing", "service_role"));
    });
});

describe("4475 memory tag decisions", { skip: !HAVE_DB && "LOCAL_DB_URL required" }, () => {
  it("detects loss of the removal guard with the migration receipt intact", () => {
    const run = inside(`DO $test$
    DECLARE
      original text := pg_get_functiondef('public.memory_kernel_execute(jsonb)'::regprocedure);
      changed text := replace(original, 'AND (v_status = ''removed'' OR status <> ''removed'')', '');
    BEGIN
      IF original = changed THEN RAISE EXCEPTION '4475 approval condition missing'; END IF;
      EXECUTE changed;
    END $test$;`);
    stops(run, [/^STOP \| body differs \| public\.memory_kernel_execute\(jsonb\) \(row 393\): /]);
  });

  it("keeps the 4475 trip memory writer restricted to the service", () => {
    stops(inside("GRANT EXECUTE ON FUNCTION public.insert_trip_memory_once(jsonb) TO authenticated;"), [
      /^STOP \| unexpected grant to authenticated \| public\.insert_trip_memory_once\(jsonb\) \(row 393\): found EXECUTE$/,
    ]);
  });
});
