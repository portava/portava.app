import { pr827Root, installedRepoFiles } from "./replayHistory.js";
/**
 * postconditionAmendments — the chain-end half of every declaration in
 * src/scripts/lib/postconditionAmendments.ts, on the database the whole chain
 * built (CI's local-db replica, real PostgreSQL). For each declared block:
 *
 *   1. as written it FAILS here — otherwise the declaration hides nothing and
 *      must be deleted (the superseder rolled back, the object restored);
 *   2. with every declared statement dropped it PASSES — the drops are enough,
 *      and nothing else in the block is broken;
 *   3. with any ONE drop withheld it FAILS, and the error carries that drop's
 *      failsWith — every drop is necessary, and fails for the declared reason;
 *   4. every re-assertion PASSES: the re-asserting migrations' postconditions
 *      (amended by their own declarations) and the inline re-assertion;
 *   5. each inline re-assertion can FAIL: against a deliberately broken state
 *      inside a rolled-back transaction (2274/3002, memory, the 2151/2158 client
 *      table-level privileges), or with any one pinned kernel count off by one.
 *
 * scripts/local-db/run-tests.sh runs this suite FIRST and ALONE, right after
 * up.sh replayed the chain, so "the chain end" is the replay's and not whatever
 * an earlier suite committed (V-714 F2; certifyPostconditionAmendments.test.ts E).
 *
 * Every block runs inside BEGIN … ROLLBACK, so the shared database is left as
 * found. certifyPostconditionAmendments.test.ts holds the static half.
 *
 * Run: LOCAL_DB_URL=postgresql://… node --import tsx/esm --test src/test/db/postconditionAmendments.db.test.ts
 *      Skips without a database, like every src/test/db suite.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HAVE_DB, psql } from "./localDb.js";
import { amendBlock, planPostconditionAmendments, postconditionBlocks, type PostconditionAmendment } from "../../scripts/lib/migrationSqlBlocks.js";
import { POSTCONDITION_AMENDMENTS } from "../../scripts/lib/postconditionAmendments.js";

const __dir = dirname(fileURLToPath(import.meta.url));
const MIG = resolve(__dir, "../../migrations");
// The disposable crosswalk runner completes both histories before launching
// the release tests. Only the named PR 827 successors are additional inputs.
// The production planner checks each file digest before amending any assertion.
const extraRoot = pr827Root;
const successors = new Set(extraRoot ? [
  "4047_post_media_owner_descriptions.sql",
  "4059_discovery_request_event_retention.sql",
  "4079_verified_booking_commission.sql",
] : []);
const installed = new Set([...installedRepoFiles, ...successors]);
const sqlOf = (f: string) => readFileSync(join(extraRoot && successors.has(f) ? extraRoot : MIG, f), "utf8");
const run = (block: string) => psql(`BEGIN;\n${block}\nROLLBACK;\n`);
const declOf = (file: string, line: number) => POSTCONDITION_AMENDMENTS.find((a) => a.file === file && a.blockLine === line);

/** A file's postconditions as certify sends them on a whole-chain run: amended by their own declarations. */
function amendedPostconditions(file: string): string[] {
  const plan = planPostconditionAmendments({
    files: [file], applied: installed, amendments: POSTCONDITION_AMENDMENTS, sqlOf,
  });
  assert.deepEqual(plan.refused, []);
  const blocks = plan.blocks.filter(b => b.file === file);
  assert.equal(blocks.length, postconditionBlocks(sqlOf(file)).length);
  return blocks.map(b => b.text);
}

function blockOf(a: PostconditionAmendment) {
  const sql = sqlOf(a.file);
  const b = postconditionBlocks(sql).find((x) => x.firstLine === a.blockLine);
  if (!b) throw new Error(`${a.file}: no postcondition block at line ${a.blockLine}`);
  return { sql, b };
}

describe("certify:migrations stage 4 — every declared amendment, at the chain end", { skip: !HAVE_DB }, () => {
  it("anti-vacuity: the declarations are found", () => {
    assert.ok(POSTCONDITION_AMENDMENTS.length >= 33, `found ${POSTCONDITION_AMENDMENTS.length}`);
  });

  for (const a of POSTCONDITION_AMENDMENTS) {
    it(`${a.file}:${a.blockLine} (${a.kind}): fails as written, passes amended, each drop necessary, re-assertions pass`, () => {
      const { sql, b } = blockOf(a);

      const asWritten = run(b.text);
      assert.notEqual(asWritten.status, 0, `${a.file}:${a.blockLine} PASSES as written at the chain end: the declaration hides nothing; delete it`);

      const all = amendBlock(sql, b, a.drops);
      assert.ok(all.ok, (all as { reason?: string }).reason);
      if (!all.ok) return;
      const amended = run(all.text);
      assert.equal(amended.status, 0, `the amended block must pass at the chain end:\n${amended.stderr}`);

      for (const [k, d] of a.drops.entries()) {
        const withheld = amendBlock(sql, b, a.drops.filter((_, j) => j !== k));
        assert.ok(withheld.ok, (withheld as { reason?: string }).reason);
        if (!withheld.ok) continue;
        const r = run(withheld.text);
        assert.notEqual(r.status, 0, `lines ${d.lines.join("-")} are not necessary: the block passes without dropping them`);
        assert.ok(r.stderr.includes(d.failsWith), `lines ${d.lines.join("-")} fail for another reason than declared ("${d.failsWith}"):\n${r.stderr}`);
      }

      if (a.kind === "superseded") {
        const files = a.reassertedBy ?? [...new Set(a.drops.map((d) => d.supersededBy!))];
        for (const f of files) {
          for (const text of amendedPostconditions(f)) {
            const r = run(text);
            assert.equal(r.status, 0, `re-assertion ${f} must pass at the chain end:\n${r.stderr}`);
          }
        }
        if (a.reassert !== undefined) {
          const r = run(a.reassert);
          assert.equal(r.status, 0, `the inline re-assertion must pass at the chain end:\n${r.stderr}`);
        }
      }
    });
  }

  it("2401 re-pins the four, five and six policy states and rejects substituted restrictions", () => {
    const a = declOf("2401_telegraph_messages_rls_latent_disclosure.sql", 127)!;
    const membership = "2402_telegraph_membership_rls_recursion.sql";
    const restrictions = [
      ["4324_telegraph_live_reference_visibility.sql", "messages_live_reference_service_read"],
      ["4329_trip_chat_departure.sql", "trip_chat_return_history"],
    ] as const;
    const { sql, b } = blockOf(a);
    for (const mask of [0, 1, 2, 3]) {
      const applied = new Set([membership]);
      const fixture: string[] = [];
      restrictions.forEach(([file, name], i) => {
        if (mask & (1 << i)) applied.add(file);
        else fixture.push(`DROP POLICY ${name} ON public.messages;`);
      });
      const variant = a.forApplied!(applied);
      const amended = amendBlock(sql, b, variant.drops);
      assert.ok(amended.ok);
      const r = run([...fixture, amended.text, variant.reassert ?? ""].join("\n"));
      assert.equal(r.status, 0, r.stderr);
    }
    for (const table of ["message_thread_members", "message_threads"]) {
      const r = run(`CREATE POLICY unexpected ON public.${table} AS RESTRICTIVE FOR SELECT USING (false);\n${a.reassert}`);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /expected two member policies and one thread policy/);
    }
    for (const change of [
      "CREATE POLICY unexpected ON public.messages AS RESTRICTIVE FOR SELECT USING (false)",
      "ALTER POLICY trip_chat_return_history ON public.messages TO service_role",
      ...restrictions.flatMap(([, name]) => [
        `DROP POLICY ${name} ON public.messages`,
        `ALTER POLICY ${name} ON public.messages RENAME TO other_restriction`,
        `ALTER POLICY ${name} ON public.messages USING (false)`,
      ]),
    ]) {
      const r = run(`${change};\n${a.reassert}`);
      assert.notEqual(r.status, 0, change);
      assert.match(r.stderr, /public.messages requires RLS and exactly 6 matching policies/);
    }
  });

  it("the 2274/3002 re-assertion fails when intel_observations_select_own is widened", () => {
    const a = declOf("2274_intel_claim_observation_model.sql", 223)!;
    const r = psql(`BEGIN;\nALTER POLICY intel_observations_select_own ON public.intel_observations USING (true);\n${a.reassert}\nROLLBACK;\n`);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /RE-ASSERTION FAILED \(2274 as superseded by 3002\)/);
  });

  it("the 2151/2158 re-assertion fails on ANY client table-level privilege on passport_postcards / post_media (V-714 F3)", () => {
    const a = declOf("2151_passport_postcards_write_boundary.sql", 107)!;
    assert.equal(a.reassert, declOf("2158_post_media_write_boundary.sql", 34)!.reassert, "one shared re-assertion");
    for (const grant of [
      "GRANT DELETE ON public.passport_postcards TO authenticated",
      "GRANT SELECT ON public.passport_postcards TO anon",
      "GRANT DELETE ON public.post_media TO authenticated",
      "GRANT INSERT ON public.post_media TO PUBLIC",
    ]) {
      const r = psql(`BEGIN;\n${grant};\n${a.reassert}\nROLLBACK;\n`);
      assert.notEqual(r.status, 0, `${grant}: the re-assertion still passes`);
      assert.match(r.stderr, /RE-ASSERTION FAILED \(2151\/2158 as superseded by 2152\/3363\)/, grant);
    }
  });

  it("the trip kernel count re-assertion fails when ANY pinned count is off by one (V-714 F4)", () => {
    const a = declOf("2764_trip_kernel_stage_family.sql", 239)!;
    const text = a.reassert!;
    const variants: string[] = [];
    for (const m of text.matchAll(/'([a-z_]+):(\d+)'/g)) variants.push(text.replace(m[0], `'${m[1]}:${Number(m[2]) + 1}'`));
    for (const n of ["3", "5", "75"]) {
      const needle = `IF n <> ${n} THEN`;
      assert.equal(text.split(needle).length, 2, `exactly one "${needle}"`);
      variants.push(text.replace(needle, `IF n <> ${Number(n) + 1} THEN`));
    }
    assert.equal(variants.length, 13, "10 families + range + engine + branches");
    for (const v of variants) {
      const r = run(v);
      assert.notEqual(r.status, 0, `an off-by-one pin still passes:\n${v}`);
      assert.match(r.stderr, /RE-ASSERTION FAILED \(trip kernel counts at the chain end\)/);
    }
  });

  it("the memory re-assertion fails when a CALLABLE memory_ function becomes anon-executable (and not for a trigger function)", () => {
    const a = declOf("2192_memory_provenance_policy.sql", 238)!;
    const callable = psql(`BEGIN;\nGRANT EXECUTE ON FUNCTION public.memory_retrieve(uuid, text, integer) TO anon;\n${a.reassert}\nROLLBACK;\n`);
    assert.notEqual(callable.status, 0);
    assert.match(callable.stderr, /RE-ASSERTION FAILED \(2192-2214, 2320 as narrowed by 3314\)/);
    const trigger = psql(`BEGIN;\nGRANT EXECUTE ON FUNCTION public.memory_relations_owner_matches_source() TO anon;\n${a.reassert}\nROLLBACK;\n`);
    assert.equal(trigger.status, 0, `a trigger function's EXECUTE grant is not an exposure:\n${trigger.stderr}`);
  });
});

describe("committed release owners through 4391", { skip: !HAVE_DB }, () => {
  const files = installedRepoFiles;
  const plan = planPostconditionAmendments({
    files: files.filter(f => /^(4323|4336|4341|4364|4373|4374|4376|4384|4391)_/.test(f)),
    applied: new Set(files), amendments: POSTCONDITION_AMENDMENTS, sqlOf,
  });
  it("runs all ten committed checks at the end of the chain", () => {
    assert.deepEqual(plan.refused, []);
    assert.equal(plan.blocks.length, 10);
    for (const b of plan.blocks) {
      const result = run(b.text);
      assert.equal(result.status, 0, b.file + ": " + result.stderr);
    }
  });
  const probes = [
    ["4323", "REVOKE EXECUTE ON FUNCTION public.roam_coordinate(uuid,uuid,text,jsonb) FROM service_role;", "Unexpected committed definition"],
    ["4336", "GRANT EXECUTE ON FUNCTION public.event_menu_current_sources(uuid,uuid[]) TO anon;", "Unexpected committed definition"],
    ["4341", "ALTER FUNCTION public.publish_event_menu(text,uuid,uuid,uuid,jsonb) SET work_mem='8MB';", "Unexpected committed definition"],
    ["4364", "ALTER FUNCTION public.event_withdraw_excess_offers() SET work_mem='8MB';", "Unexpected committed definition"],
    ["4373", "REVOKE EXECUTE ON FUNCTION public.rab_quote_action(uuid,uuid,uuid,integer,integer,text,text,bigint,bigint,bigint,jsonb) FROM service_role;", "Unexpected committed definition"],
    ["4374", "ALTER TABLE public.rent_buddy_bookings DISABLE TRIGGER rab_use_cash_response;", "Unexpected cash response trigger"],
    ["4376", "ALTER FUNCTION public.account_deletion_terminal_ready(integer) SET work_mem='8MB';", "Unexpected committed definition"],
    ["4384", "DROP INDEX public.roam_current_trip_review; CREATE UNIQUE INDEX roam_current_trip_review ON public.roam_trip_links(id);", "Unexpected committed Roam review index"],
    ...[
      "trip_action(uuid,uuid,text,jsonb)", "admission_command(uuid,uuid,uuid,jsonb)", "coordinate(uuid,uuid,text,jsonb)",
      "calendar(uuid,text,uuid)", "resolve_interruption(uuid,uuid,uuid)", "host_invites(uuid,uuid,jsonb)", "my_withdrawals(uuid)",
      "party_view(roam_parties,roam_occurrences,timestamptz)", "party_conflict(roam_occurrences,uuid,uuid)",
      "transition_guard(roam_occurrences,text,uuid,jsonb,uuid)", "recovery_candidates(uuid,uuid,uuid,uuid,text,timestamptz,jsonb)",
      "retire_competing_reviews(uuid,uuid,uuid)", "record_withdrawal(roam_trip_links,roam_occurrences,uuid)",
      "person_freed(uuid,uuid)", "block_ends_delegation()", "command_access(roam_occurrences,uuid,text,uuid)", "trip_scope(roam_trip_links)", "store_review_endings(uuid[])", "settle_withdrawal()",
      "block_reach(roam_trip_links,uuid,uuid)", "apply_block_endings(roam_trip_links)",
    ].map(owner => ["4391", `ALTER FUNCTION public.roam_${owner} SET work_mem='8MB';`, `grants: public.roam_${owner.split("(")[0]}(`] as const),
    ...["mixed_native(trail_mixed_recoveries)", "retire_unsubmitted(trail_mixed_recoveries,jsonb)"]
      .map(owner => ["4391", `ALTER FUNCTION public.trail_${owner} SET work_mem='8MB';`, `grants: public.trail_${owner.split("(")[0]}(`] as const),
    ...["ADD FOREIGN KEY (review) REFERENCES public.roam_trip_links", "ADD UNIQUE (review)", "ADD PRIMARY KEY (review)"]
      .map(key => ["4391", `ALTER TABLE public.roam_review_endings ${key};`, "A key would make a withdrawal or a block wait"] as const),
    ["4391", "ALTER TABLE public.roam_block_endings ADD FOREIGN KEY (link) REFERENCES public.roam_trip_links;", "A key would make a withdrawal or a block wait"],
    ["4391", "CREATE UNIQUE INDEX ON public.roam_block_endings(link);", "A key would make a withdrawal or a block wait"],
    ...["roam_review_endings_review", "roam_review_endings_ended_by", "roam_block_endings_link", "roam_unsent_review_people"]
      .map(index => ["4391", `DROP INDEX public.${index};`, "A lookup of ended reviews has no valid index"] as const),
    ["4391", "UPDATE pg_index SET indisvalid=false WHERE indexrelid='public.roam_unsent_review_people'::regclass;", "A lookup of ended reviews has no valid index"],
    ["4391", "GRANT EXECUTE ON FUNCTION public.roam_person_freed(uuid,uuid) TO service_role;", "Unexpected committed definition"],
    ["4391", "ALTER TABLE public.blocks DISABLE TRIGGER roam_block_ends_delegation;", "Unexpected committed block trigger"],
    ["4391", `CREATE OR REPLACE TRIGGER roam_retire_alternates AFTER UPDATE OF state ON public.roam_parties
      FOR EACH ROW WHEN (NEW.state IN ('withdrawn','closed') AND OLD.state NOT IN ('withdrawn','closed'))
      EXECUTE FUNCTION public.roam_release_review_authority();`, "Unexpected committed review retirement trigger"],
    ["4391", "GRANT SELECT ON public.roam_block_endings TO service_role;", "Unexpected access to a committed withdrawal table"],
    ["4391", "ALTER TABLE public.roam_consent_withdrawals DISABLE ROW LEVEL SECURITY;", "Unexpected access to a committed withdrawal table"],
    ["4391", "GRANT TRUNCATE ON public.roam_consent_withdrawals TO authenticated;", "Unexpected access to a committed withdrawal table"],
    ["4391", "GRANT SELECT(review) ON public.roam_review_endings TO anon;", "Unexpected access to a committed withdrawal table"],
    ["4391", "ALTER TABLE public.roam_parties DISABLE TRIGGER roam_settle_withdrawal;", "Unexpected committed withdrawal trigger"],
    ["4391", "ALTER TABLE public.roam_consent_withdrawals DROP CONSTRAINT roam_consent_withdrawals_person_fkey;", "A withdrawal would outlive its review or its person"],
    ["4391", `ALTER TABLE public.roam_consent_withdrawals DROP CONSTRAINT roam_consent_withdrawals_link_fkey,
      ADD CONSTRAINT roam_consent_withdrawals_link_fkey FOREIGN KEY(link) REFERENCES public.roam_trip_links;`, "A withdrawal would outlive its review or its person"],
    ["4391", "DROP FUNCTION public.roam_withdrawal_hold_seconds();", "Unexpected definition or grants of the hold length"],
    ["4391", "GRANT EXECUTE ON FUNCTION public.roam_withdrawal_hold_seconds() TO PUBLIC;", "Unexpected definition or grants of the hold length"],
    ...["NULL::integer", "0", "86401"].map(length => ["4391", `CREATE OR REPLACE FUNCTION public.roam_withdrawal_hold_seconds() RETURNS integer
      LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT ${length} $$;`, "The hold length is not a number of seconds up to a day"] as const),
  ] as const;
  for (const [prefix, change, reason] of probes) {
    it(prefix + " rejects drift and accepts the restored owner: " + change.slice(0, 90), () => {
      const blocks = plan.blocks.filter(b => b.file.startsWith(prefix));
      assert.equal(blocks.length, prefix === "4323" ? 2 : 1);
      for (const b of blocks) {
        const result = run(change + "\n" + b.text);
        assert.notEqual(result.status, 0);
        assert.ok(result.stderr.includes(reason), result.stderr);
        assert.equal(run(b.text).status, 0);
      }
    });
  }
});

describe("guards that refuse a second apply, asked the other way round once their file is installed", { skip: !HAVE_DB }, () => {
  const files = installedRepoFiles;
  const expected = pr827Root ? ["4405", "4407", "4418", "4427", "4450", "4451", "4455", "4462"] : ["4405"];
  const planned = (names: readonly string[], applied: ReadonlySet<string> = new Set(files)) =>
    planPostconditionAmendments({ files: names, applied, amendments: POSTCONDITION_AMENDMENTS, sqlOf });
  const turned = /^(4405|4407|4418|4427|4450|4451|4455|4462)_/;
  const guards = planned(files.filter((f) => turned.test(f))).blocks.filter((b) => !sqlOf(b.file).includes(b.text));

  it("every check of the files from 4200 on passes at the end of the chain, as certification sends it after an apply", () => {
    const plan = planned(files.filter((f) => f >= "4200"));
    assert.deepEqual(plan.refused, []);
    assert.ok(plan.blocks.length >= (pr827Root ? 88 : 30), `only ${plan.blocks.length} checks`);
    const failed = plan.blocks.map((b) => ({ b, r: run(b.text) })).filter(({ r }) => r.status !== 0);
    assert.deepEqual(failed.map(({ b, r }) => `${b.file}:${b.line} ${r.stderr.trim().slice(0, 200)}`), []);
  });
  it("one guard of each file is turned round, and only while the file is recorded", () => {
    assert.deepEqual(guards.map((b) => b.file.slice(0, 4)), expected);
    for (const { file } of guards) {
      const without = planned([file], new Set(files.filter((f) => f !== file)));
      assert.ok(without.blocks.every((b) => sqlOf(b.file).includes(b.text)), file);
    }
  });
  for (const [prefix, change, reason] of [
    ["4405", "ALTER TABLE public.message_threads DROP CONSTRAINT message_threads_thread_type_check;", "4405: the two checks of a chat"],
    ["4405", `ALTER TABLE public.message_threads DROP CONSTRAINT chk_thread_context, ADD CONSTRAINT chk_thread_context CHECK (thread_type IS NOT NULL);`, "4405: the two checks of a chat"],
    ["4407", "CREATE FUNCTION public.record_verified_booking_commission(jsonb) RETURNS void LANGUAGE sql AS 'SELECT';", "commission writer is back"],
    ["4407", "UPDATE public.feature_flags SET enabled=true WHERE flag='rab_verified_booking_commission';", "explicitly disabled trial"],
    ["4418", "CREATE OR REPLACE FUNCTION public.event_guard_manager_decision() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';", "is not the 4418 body"],
    ["4427", "DROP FUNCTION public.trip_return_unanswered_records();", "a record again is not installed"],
    ["4427", "ALTER TABLE public.trip_members DISABLE TRIGGER trip_members_max_members_guard_update;", "when a status changes"],
    ["4427", "ALTER TABLE public.trip_members DISABLE TRIGGER trip_members_max_members_guard;", "when a member is added"],
    ["4450", "ALTER TABLE public.safe_return_live_shares DROP CONSTRAINT safe_return_live_shares_active_has_end;", "is not required"],
    ["4450", `ALTER TABLE public.safe_return_live_shares DROP CONSTRAINT safe_return_live_shares_active_has_end,
      ADD CONSTRAINT safe_return_live_shares_active_has_end CHECK (status IS NOT NULL);`, "is not required"],
    ["4451", "ALTER TABLE public.safe_return_live_shares DISABLE TRIGGER start_safe_return_share;", "start_safe_return_share is not installed"],
    ["4455", "DROP FUNCTION public.release_interrupted_account_deletion(uuid,uuid,uuid,text);", "release_interrupted_account_deletion is not installed"],
    ["4462", "DELETE FROM public.feature_flags WHERE flag='layover_server_return_reminders_enabled';", "reminders is missing"],
  ] as const) {
    if (!expected.includes(prefix)) continue;
    it(prefix + " rejects drift and accepts the installed state: " + change.slice(0, 90), () => {
      const [guard] = guards.filter((b) => b.file.startsWith(prefix));
      const bad = run(change + "\n" + guard!.text);
      assert.notEqual(bad.status, 0);
      assert.ok(bad.stderr.includes(reason), bad.stderr);
      assert.equal(run(guard!.text).status, 0);
    });
  }
});

describe("the number of trip commands with and without 4440", { skip: !HAVE_DB || !pr827Root }, () => {
  const { reassert } = POSTCONDITION_AMENDMENTS.find((a) => a.file.startsWith("2764_"))!;
  const noFunction = "DROP FUNCTION public.trip_apply_departure(uuid,uuid,timestamptz);";
  // The same function to the database, with one branch fewer for the count.
  const noBranch = `DO $t$ BEGIN EXECUTE regexp_replace(pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure), '\\n( *)WHEN ''LEAVE_TRIP''', E'\\n\\\\1when ''LEAVE_TRIP'''); END $t$;`;
  // Without PR 827's files the order ends at 4406, before 4440, and the check asked for its command there too.
  it("asks for 4440's command where 4440 is installed, and for one fewer where it is not", () => {
    const answer = (before: string) => run(before + "\n" + reassert);
    assert.equal(answer("").status, 0, answer("").stderr);
    assert.match(answer(noBranch).stderr, /expected 75 command branches, found 74/);
    assert.match(answer(noFunction).stderr, /expected 75 command branches, found 76/);
    const without = answer(noBranch + noFunction);
    assert.equal(without.status, 0, without.stderr);
  });
});

describe("historical owner checks after the reissues", { skip: !HAVE_DB }, () => {
  const files = installedRepoFiles;
  const plan = planPostconditionAmendments({
    files: files.filter(f => /^(2782|3435|3477|3768|3911|3912|3913|3935|3974)_/.test(f)),
    applied: new Set(files), amendments: POSTCONDITION_AMENDMENTS, sqlOf,
  });
  const changed = plan.blocks.filter(b => !sqlOf(b.file).includes(b.text));
  it("finds all ten replacements", () => {
    assert.deepEqual(plan.refused, []);
    assert.equal(changed.length, 10);
  });
  for (const b of changed) {
    it(b.file + ":" + b.line + " verifies the installed definition and rejects drift", () => {
      const good = run(b.text);
      assert.equal(good.status, 0, good.stderr);
      const change = b.file.startsWith("34")
        ? "ALTER FUNCTION public.rebuild_place_momentum(timestamptz) RENAME TO hidden_momentum;"
        : b.file.startsWith("391")
        ? "GRANT EXECUTE ON FUNCTION public.insert_memory_media_item(uuid,uuid,jsonb) TO anon;"
        : b.file.startsWith("3935")
          ? "ALTER FUNCTION public.telegraph_backfill_message_sequences(uuid) SET work_mem='8MB';"
          : "ALTER FUNCTION public.trip_kernel_execute(jsonb) RENAME TO hidden_trip_kernel;";
      assert.equal(run(change).status, 0);
      const bad = run(change + "\n" + b.text);
      assert.notEqual(bad.status, 0);
      assert.equal(run(b.text).status, 0);
    });
  }
});

describe("3932 against the retired booking override", { skip: !HAVE_DB }, () => {
  it("3932 rejects a restored KYC override even if disabled and still checks the five boosts", () => {
    const files = installedRepoFiles;
    const plan = planPostconditionAmendments({
      files: files.filter(f => f.startsWith("2085_")), applied: new Set(files), amendments: POSTCONDITION_AMENDMENTS, sqlOf,
    });
    assert.deepEqual(plan.refused, []);
    assert.equal(plan.blocks.length, 3);
    const checks = plan.blocks.map(b => b.text).join("\n");
    const good = run(checks);
    assert.equal(good.status, 0, good.stderr);
    for (const enabled of [true, false]) {
      const result = run(`INSERT INTO public.feature_flags(flag, enabled) VALUES ('rent_buddy_allow_bookings_without_kyc', ${enabled});\n` + checks);
      assert.match(result.stderr, /retired booking override is present/);
    }
    assert.match(run("DELETE FROM public.feature_flags WHERE flag='MEDIA_ACTIVE_CREATOR_BOOST_ENABLED';\n" + checks).stderr, /expected 5 surviving/);
  });
});

describe("private helper and trigger checks", { skip: !HAVE_DB }, () => {
  const files = installedRepoFiles;
  const plan = planPostconditionAmendments({
    files: files.filter(f => /^(2190|2973|4385)_/.test(f)), applied: installed, amendments: POSTCONDITION_AMENDMENTS, sqlOf,
  });
  for (const [prefix, change, failure] of [
    ["2190", "ALTER TABLE public.memory_relations DISABLE TRIGGER trg_memory_relations_owner_matches;", "ownership trigger"],
    ["2190", "ALTER FUNCTION public.memory_relations_owner_matches_source() SECURITY DEFINER;", "ownership trigger"],
    ["2190", "GRANT EXECUTE ON FUNCTION public.memory_import_batches_enabled() TO anon;", "memory function"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.rab_open_pilot_rescue(uuid,text) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.roam_activity_rows(uuid,text,integer,uuid[]) TO authenticated;", "2973"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_over(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_payment_ended(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_share_ended(uuid,uuid,integer) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_share_unsettled(uuid,uuid,integer) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_returned(uuid,boolean) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_terms_changed(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_end_withdrawn() TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_activity(uuid,integer,uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_earlier(uuid,uuid,jsonb) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_share(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_share_waiting(uuid,uuid,integer) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_others_unpaid(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_blocks_new(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_news(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_paused(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_plain(text) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_same_activity(jsonb,jsonb,boolean) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_others_charged(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_others_withdrawing(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_open_case(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_carrier_said(uuid,jsonb) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_to_settle(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_returned_outside(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_report(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_bank(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_gone(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_direct(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_shown(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_fell(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_fallen(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_known(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_sends(uuid,bigint,timestamptz,text[]) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_money(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_refunds(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_left(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_sent_for(uuid,text) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_operator_row(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_refund_underway(uuid) TO service_role;", "private helper"],
    ["2973", "GRANT EXECUTE ON FUNCTION public.trail_fare_case_seen(uuid) TO service_role;", "private helper"],
    ["4385", "ALTER FUNCTION public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb) SECURITY INVOKER;", "not the reviewed definition"],
    ["4385", "GRANT EXECUTE ON FUNCTION public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb) TO authenticated;", "wrong access"],
    ["2973", `CREATE FUNCTION public.test_required_service_rpc() RETURNS integer
        LANGUAGE SQL VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS 'SELECT 1';
      REVOKE ALL ON FUNCTION public.test_required_service_rpc() FROM PUBLIC, anon, authenticated, service_role;`, "postcondition 3"],
  ] as const) {
    it(prefix + " rejects " + change, () => {
      const block = plan.blocks.find(b => b.file.startsWith(prefix) && [318, 419, 165].includes(b.line))!;
      assert.equal(run(block.text).status, 0);
      const result = run(change + "\n" + block.text);
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.includes(failure), result.stderr);
      assert.equal(run(block.text).status, 0);
    });
  }
});

describe("current receipt checks retain their drift protection", { skip: !HAVE_DB || !pr827Root }, () => {
  for (const [id, signature] of [
    ["4460","trail_departure_facts(uuid,uuid,uuid,uuid)"],
    ["4467","rab_decide_booking_change(uuid,uuid,uuid,text,text,jsonb)"],
    ["4467","rab_change_refusal(public.rent_buddy_bookings,text,jsonb,timestamptz)"],
    ["4471","trip_kernel_execute(jsonb)"],
    ["4491","rab_check_coordinated_charge()"],
    ["4491","rab_check_appointment_charge()"],
  ]) {
    it(id + " detects a body-only change to " + signature, () => {
      const file = installedRepoFiles.find(f => f.startsWith(id + "_"))!;
      const guard = amendedPostconditions(file).find(text => text.includes(signature))!;
      assert.ok(guard);
      // Keep the OID, ACL and identity constant. All mutations roll back.
      const change = `DO $test$
      DECLARE target regprocedure := 'public.${signature}'::regprocedure;
        old text := (SELECT prosrc FROM pg_proc WHERE oid=target);
      BEGIN
        EXECUTE replace(pg_get_functiondef(target),old,old || E'\\n-- changed for verification');
      END $test$;`;
      const clean = run(guard);
      assert.equal(clean.status,0,clean.stderr);
      const mutation = run(change);
      assert.equal(mutation.status,0,mutation.stderr);
      const drift = run(change + "\n" + guard);
      assert.notEqual(drift.status,0);
      assert.match(drift.stderr,new RegExp("ERROR:  (POSTCONDITION FAILED \\(" + id + "\\)|4491: unexpected booking payment guards)"));
      assert.equal(run(guard).status,0);
    });
  }
});
