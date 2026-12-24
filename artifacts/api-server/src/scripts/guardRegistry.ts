/**
 * Every guard in this tree, and the ONE thing each is responsible for.
 *
 * ── WHY THIS EXISTS ──────────────────────────────────────────────────────────
 * A guard nobody runs is decorative architecture — the same defect
 * `checkProjectionConsumers` catches for data pipes, applied to the checks
 * themselves. It was not hypothetical: `checkUncheckedSupabaseReads`, the
 * fail-open ledger and the largest guard in this repo, was reached by NOTHING.
 * Its mutation suite runs it only against scratch trees through
 * UNCHECKED_READS_SRC_ROOT / UNCHECKED_READS_ALLOWLIST, so a new unchecked
 * `.error` added to the real tree tomorrow would fail no check anywhere. The
 * 306 -> 0 burn-down it recorded was protected by nothing at all.
 *
 * ── WHAT AN ENTRY MUST SAY ───────────────────────────────────────────────────
 * `responsibility` — what this guard, and only this guard, refuses to let
 * through. Required to be DISTINCT across the registry: two guards with the same
 * stated job means one of them is unowned, and an unowned guard is the one that
 * gets deleted in a cleanup.
 *
 * `reach` — HOW it runs, verified mechanically rather than asserted:
 *
 *   check-all     a package script that scripts/run-all-checks.sh invokes by
 *                 name through run_check / run_gate.
 *   workflow      a package script named on a live line of a GitHub workflow.
 *   test-control  a REGISTERED test that spawns the checker against the REAL
 *                 tree — no seam override — and asserts its exit status is 0.
 *                 The seams must be listed so "real tree" is checkable: a spawn
 *                 that sets any of them is a fixture run and does not count.
 *                 This is the distinction the fail-open guard failed.
 *   delegated     another checker runs it as a sub-gate. Verified in three
 *                 parts: the delegator exists, its source actually names this
 *                 checker, and the delegator's own package script is itself
 *                 invoked by CI. A delegation chain that ends in nothing is the
 *                 same defect one hop further out.
 *   build-gate    it runs as part of the production build rather than in CI.
 *                 Verified that the package script really names it and that the
 *                 build script really runs that script. A build gate fails the
 *                 DEPLOY, not the pull request — weaker than CI, and recorded as
 *                 such rather than counted as the same thing.
 *   manual        CI cannot invoke it (it needs live credentials, or a human
 *                 decides when it runs). Requires a reason. A manual entry that
 *                 IS wired is a stale exemption and fails.
 */

export type Reach =
  | { kind: "check-all"; script: string }
  | { kind: "workflow"; script: string }
  /** Another checker spawns it as a sub-gate; that delegator is itself reached. */
  | { kind: "delegated"; by: string; script: string }
  /** Runs as part of the production BUILD rather than in CI. */
  | { kind: "build-gate"; script: string; runner: string }
  | { kind: "test-control"; test: string; seams: readonly string[] }
  | { kind: "manual"; reason: string };

/**
 * How a guard PROVES it inspected something.
 *
 * ── WHY THIS EXISTS ──────────────────────────────────────────────────────────
 * A guard's exit code says whether it found a problem. It says nothing about
 * whether it LOOKED. Three CI-enforced guards printed a success message that was
 * byte-identical whether they had inspected everything or nothing:
 *
 *   check-admin-guard   "PASSED — no local admin guards in src/routes/"
 *   check-data-rights   "every intel column has a stated ownership class."
 *
 * check-admin-guard is a SECURITY guard, wired into check:all, and would have
 * printed that line if its route directory had been renamed or its walker had
 * broken. "Nothing is wrong" and "I did not look" are not the same sentence, and
 * an exit code cannot tell them apart.
 *
 * So a CI-enforced guard declares the line that carries its inspected count, and
 * checkGuardReachability RUNS it and reads the number. Zero fails.
 *
 * `zeroIsProved` is the one escape, and it is deliberately narrow: a guard whose
 * subject genuinely can be empty must say WHY zero is a proved expected state,
 * not merely that it is possible. Reaching for it to silence a collapsed scan is
 * the thing this rule exists to stop.
 */
export interface InspectionProof {
  /** ERE matched against the guard's combined output; group 1 must be the count. */
  countPattern: string;
  /** What the number counts, for a reader of the failure message. */
  unit: string;
  /** Set ONLY when zero is a proved expected state, with the proof. */
  zeroIsProved?: string;
  /**
   * Arguments checkGuardReachability must invoke this checker with.
   *
   * REQUIRED for a checker whose DEFAULT mode writes the artifact it gates.
   * Proving such a guard looked by running it bare does not prove anything —
   * it REPAIRS the drift the guard exists to report, and every later gate in
   * the same `check:all` then compares a file that was just regenerated. That
   * is not a theory: on main at 0fa752ece the committed Phase 0 inventory read
   * `25 of 681 migration files` against a tree of 682, and CI reported
   * `check:telegraph-inventory PASSED` because check:guard-reachability
   * (run-all-checks.sh:141) had rewritten the file 67 seconds before the gate
   * (run-all-checks.sh:456) read it. Migration 3510 had arrived without a
   * regeneration and nothing could see it.
   *
   * So the proof runs the GATE, not the writer: `["--check"]`. A failing gate
   * is still handled the way every other failing guard is — reported as
   * unreadable rather than counted — and the gate's own step in check:all is
   * what goes red.
   */
  args?: readonly string[];
}

export interface GuardEntry {
  /** Path relative to artifacts/api-server. */
  checker: string;
  /**
   * Required for a `check-all` guard that runs without credentials. A
   * credentialed guard is exempt because running it here would either need
   * credentials CI must not hold, or produce a NO_VERDICT that proves nothing.
   */
  inspects?: InspectionProof;
  /** True when the guard needs live credentials, so its count cannot be read here. */
  credentialed?: boolean;
  /**
   * Set ONLY on a guard whose job is to RUN OTHER GUARDS and require a verdict
   * line from each. Its inspection proof is those requirements, so
   * checkGuardReachability does not run it a second time to read a count of its
   * own. The value is the prose saying why — a bare `true` here would be the
   * loophole this field exists to avoid being. Mutually exclusive with
   * `inspects`.
   */
  aggregator?: string;
  responsibility: string;
  reach: Reach;
}

export const GUARDS: readonly GuardEntry[] = [
  // ── reached by scripts/run-all-checks.sh ──────────────────────────────────
  {
    checker: "scripts/check-compiler-authentic.mjs",
    inspects: { countPattern: "(\\d+) probe program\\(s\\) compiled", unit: "probe programs compiled" },
    responsibility: "Proves the resolved TypeScript compiler REJECTS a program it must reject, so a green typecheck means something.",
    reach: { kind: "check-all", script: "check:compiler-authentic" },
  },
  {
    checker: "scripts/check-flag-polarity.mjs",
    // Matches BOTH output paths: this guard prints "N flags seeded across" when
    // clean and "N flags across" when it has findings. A pattern keyed on the
    // clean-run wording alone went quiet exactly when the guard had something to say.
    inspects: { countPattern: "(\\d+) flags (?:seeded )?across", unit: "feature flags seeded and accounted for" },
    responsibility: "Every feature flag is classified STOP/CAPABILITY/CONFIG and read through the reader that classification demands.",
    reach: { kind: "check-all", script: "check:flag-polarity" },
  },
  {
    checker: "scripts/check-guard-coverage.mjs",
    inspects: { countPattern: "\\| source files scanned \\| (\\d+) \\|", unit: "source files scanned" },
    responsibility: "Every file that can reach Supabase directly imports a CI guard front door or carries a written exemption.",
    reach: { kind: "check-all", script: "check:guard-coverage" },
  },
  {
    checker: "scripts/check-route-auth-gate.mjs",
    inspects: { countPattern: "(\\d+) route files scanned", unit: "route files scanned" },
    responsibility: "A route handler that writes goes through requireUser, the only place the account ban/suspend gate is applied.",
    reach: { kind: "check-all", script: "check:route-auth-gate" },
  },
  {
    checker: "src/scripts/checkRouteShadowing.ts",
    inspects: { countPattern: "(\\d+) registrations across", unit: "route registrations checked for shadowing" },
    responsibility: "No literal path is registered behind a parameterised one that captures it, which leaves a handler that exists and typechecks but is never called.",
    reach: { kind: "check-all", script: "check:route-shadowing" },
  },
  {
    checker: "src/scripts/checkAsyncHandlers.ts",
    inspects: { countPattern: "(\\d+) route file\\(s\\) clean", unit: "route files checked for unhandled async rejection" },
    responsibility: "An async Express handler cannot reject unhandled, which would answer nothing and leave the request hanging.",
    reach: { kind: "check-all", script: "check:async-handlers" },
  },
  {
    checker: "src/scripts/checkAuthorizationContract.ts",
    // Reads a live database through the Management API. Running it here to read an
    // inspected count would need credentials CI must not hold, and its own exit 2
    // (CANNOT-RUN) is already the honest verdict in a credential-free environment.
    credentialed: true,
    responsibility: "No migration restores broad client mutation privileges, exposes a server-derived column, or adds an unapproved RLS policy.",
    reach: { kind: "check-all", script: "check:authorization-contract" },
  },
  {
    checker: "src/scripts/checkFrozenDir.ts",
    inspects: { countPattern: "\\((\\d+) known file\\(s\\), unchanged\\)", unit: "frozen loose files verified" },
    responsibility: "Frozen directories stay frozen — a file added there is a change nobody agreed to.",
    reach: { kind: "check-all", script: "check:frozen-dir" },
  },
  {
    checker: "src/scripts/checkMediaObjects.ts",
    // Reads a live database through the Management API. Running it here to read an
    // inspected count would need credentials CI must not hold, and its own exit 2
    // (CANNOT-RUN) is already the honest verdict in a credential-free environment.
    credentialed: true,
    responsibility: "Every post_media row points at a Storage object that actually exists, which processing_status structurally cannot tell you.",
    reach: { kind: "check-all", script: "check:media-objects" },
  },
  {
    checker: "src/scripts/checkMigrationPrefixes.ts",
    inspects: { countPattern: "PASSED \\((\\d+) file\\(s\\)", unit: "migration files checked for prefix collision" },
    responsibility: "Migration filenames carry unique, ordered prefixes so apply order is derivable and two lanes cannot collide.",
    reach: { kind: "check-all", script: "check:migration-prefixes" },
  },
  {
    checker: "src/scripts/checkMigrationSessionState.ts",
    inspects: { countPattern: "PASSED — (\\d+) separately-run block\\(s\\) inspected", unit: "migration blocks sent as their own request" },
    responsibility: "A migration block the applier or certify sends as its own request (a new session) reads no temp table or session setting that only another request could have left behind.",
    reach: { kind: "check-all", script: "check:migration-session-state" },
  },
  {
    checker: "src/scripts/checkMissingLiveColumns.ts",
    // Reads a live database through the Management API. Running it here to read an
    // inspected count would need credentials CI must not hold, and its own exit 2
    // (CANNOT-RUN) is already the honest verdict in a credential-free environment.
    credentialed: true,
    responsibility: "Code never reads or writes a column the live database does not have.",
    reach: { kind: "check-all", script: "check:missing-live-columns" },
  },
  {
    checker: "src/scripts/checkNotNullWrites.ts",
    inspects: { countPattern: "(\\d+) source file\\(s\\), \\d+ write payload", unit: "source files scanned for null-into-NOT-NULL" },
    responsibility: "No write payload anywhere puts null into a NOT NULL column, which raises 23502 at run time on a path that may be mid-transaction.",
    reach: { kind: "check-all", script: "check:not-null-writes" },
  },
  {
    checker: "src/scripts/checkRankEventsSurfaces.ts",
    // Reads a live database through the Management API. Running it here to read an
    // inspected count would need credentials CI must not hold, and its own exit 2
    // (CANNOT-RUN) is already the honest verdict in a credential-free environment.
    credentialed: true,
    responsibility: "A behavioural probe that a real INSERT with each required rank_events surface is PERMITTED, rolled back.",
    reach: { kind: "check-all", script: "check:rank-events-surfaces" },
  },
  {
    checker: "src/scripts/checkSilentSupabaseReads.ts",
    // The count is FILES SCANNED, not baselined sites. The site count is a debt
    // ledger that is supposed to reach zero; reading the proof off it would make
    // a finished burn-down look like a collapsed scan. "How many files did I
    // open" is the number that proves it looked.
    inspects: { countPattern: "baselined for burn-down across (\\d+) files", unit: "source files scanned for silently-discarded reads" },
    responsibility: "A READ never discards its error into a confident empty answer, the read-side twin of the silent-write defect.",
    reach: { kind: "check-all", script: "check:silent-supabase-reads" },
  },
  {
    checker: "src/scripts/checkSilentSupabaseWrites.ts",
    inspects: { countPattern: "(\\d+) pre-existing site\\(s\\) baseline", unit: "baselined write sites" },
    responsibility: "A mutation never discards its error, the write-side twin of the unchecked-read defect.",
    reach: { kind: "check-all", script: "check:silent-supabase-writes" },
  },
  {
    checker: "src/scripts/checkTestRunnerFlags.ts",
    inspects: { countPattern: "PASSED \\((\\d+) file\\(s\\) scanned", unit: "test-invocation files scanned" },
    responsibility: "The test invocation keeps the flags that make a failing test fail the process rather than print and exit 0.",
    reach: { kind: "check-all", script: "check:test-runner-flags" },
  },
  {
    checker: "src/scripts/checkTripKernelWriters.ts",
    inspects: { countPattern: "(\\d+) direct write\\(s\\) to trips", unit: "direct trip-aggregate writes inventoried" },
    responsibility: "Every writer of trip aggregate state goes through the Trip Kernel instead of updating trips directly.",
    reach: { kind: "check-all", script: "check:trip-kernel-writers" },
  },
  {
    checker: "src/scripts/checkWritePathColumns.ts",
    // Reads a live database through the Management API. Running it here to read an
    // inspected count would need credentials CI must not hold, and its own exit 2
    // (CANNOT-RUN) is already the honest verdict in a credential-free environment.
    credentialed: true,
    responsibility: "Every column a write path names exists in the live schema with a compatible type.",
    reach: { kind: "check-all", script: "check:write-path-columns" },
  },

  // ── reached by a GitHub workflow, not by check:all ────────────────────────
  {
    checker: "scripts/check-doc-citations.mjs",
    responsibility: "A documented claim cites a file:line that exists, so architecture docs cannot drift into fiction.",
    reach: { kind: "workflow", script: "check:doc-citations" },
    // MEASURED: "  file:line citations ...... 145" — printed on both paths.
    inspects: {
      countPattern: "file:line citations \\.+ (\\d+)",
      unit: "file:line citation(s) found in the committed docs it covers",
    },
  },
  {
    checker: "scripts/check-test-registration.mjs",
    responsibility: "A test file on disk is either in the run or on an allowlist saying why — a test nobody runs proves nothing.",
    reach: { kind: "workflow", script: "check:test-registration" },
    // MEASURED: "✅ check-test-registration: 872 test file(s) on disk under src/".
    // The clean path is the only one that prints it, which is the path this proof
    // is about: a green here must mean it enumerated the suite.
    inspects: {
      countPattern: "(\\d+) test file\\(s\\) on disk",
      unit: "test file(s) on disk under src/",
    },
  },
  {
    checker: "src/scripts/checkEnumLiterals.ts",
    responsibility: "Every enum literal code compares against is a label the database enum actually has.",
    reach: { kind: "workflow", script: "check:enum-literals" },
    // MEASURED: "Extracted 1383 filter literal(s) and 871 write literal(s) across 793 file(s)".
    inspects: {
      countPattern: "Extracted (\\d+) filter literal\\(s\\)",
      unit: "enum filter literal(s) extracted from source",
    },
  },
  {
    checker: "src/scripts/checkMigrationLedger.ts",
    responsibility: "The migration ledger matches what is applied, so provenance of a schema change is recoverable.",
    // Its own script name appears in live-db.yml only inside a COMMENT. The real
    // reach is certifyMigrations.ts, which spawns it as stage 1 (LEDGER_GATE) and
    // IS run by that workflow. Declaring it "workflow" was wrong and this check
    // caught it.
    reach: { kind: "delegated", by: "src/scripts/certifyMigrations.ts", script: "certify:migrations" },
  },
  {
    checker: "src/scripts/checkNoApiRoutePrefix.ts",
    responsibility: "A router path does not repeat the /api mount prefix, which would serve it at /api/api and reach nobody.",
    reach: { kind: "workflow", script: "check:api-prefix" },
    // MEASURED: "1534 route declaration(s) inspected across 143 route file(s)".
    // The count is the DECLARATION population, not the offender population: this
    // guard's whole output when clean is an absence, and an absence proves nothing
    // unless something was there to be absent from. Added when this guard was
    // instrumented; before that it printed no number at all.
    inspects: {
      countPattern: "(\\d+) route declaration\\(s\\) inspected",
      unit: "route declaration(s) inspected in src/routes/",
    },
  },
  {
    checker: "src/scripts/checkSchemaReferences.ts",
    responsibility: "Every table and column a source file names exists in the canonical schema.",
    reach: { kind: "workflow", script: "check:schema-references" },
    // MEASURED: "Extracted 5035 statically-resolvable schema references".
    inspects: {
      countPattern: "Extracted (\\d+) statically-resolvable schema references",
      unit: "statically-resolvable schema reference(s)",
    },
  },
  {
    checker: "src/scripts/checkSentryOtelDeps.ts",
    responsibility: "The Sentry/OpenTelemetry dependency set stays consistent, so instrumentation does not silently stop reporting.",
    // No workflow names check:sentry-otel-deps. It runs as the first half of the
    // `build` script, which scripts/build-production.sh invokes — so it gates the
    // DEPLOY, not the pull request. A drift lands in a red deploy rather than a
    // red PR, which is later and louder than CI would be.
    reach: { kind: "build-gate", script: "build", runner: "scripts/build-production.sh" },
  },
  {
    checker: "src/scripts/checkWriterlessReads.ts",
    responsibility: "No code reads a table nothing writes, which returns zero rows for ever and looks like an empty feature.",
    reach: { kind: "workflow", script: "check:writerless-reads" },
    // MEASURED: "Scanned 692 server file(s) ...; 353 relation(s) read".
    inspects: {
      countPattern: "(\\d+) relation\\(s\\) read",
      unit: "relation(s) observed being read",
    },
  },

  // ── reached by a registered mutation suite with a real-tree control ───────
  {
    checker: "src/scripts/checkClientPrivilegeBoundary.ts",
    responsibility: "No migration grants a client role a privilege RLS does not police — TRUNCATE, REFERENCES, TRIGGER, MAINTAIN.",
    reach: {
      kind: "test-control",
      test: "src/test/clientPrivilegeBoundary.test.ts",
      seams: ["CLIENT_PRIVILEGE_DIRS"],
    },
  },
  {
    checker: "src/scripts/checkFlagSchemaPrerequisites.ts",
    responsibility: "A feature flag is never ON while the schema capability it depends on is absent — capability = flag AND schema, fail closed.",
    reach: {
      kind: "test-control",
      test: "src/test/flagSchemaPrerequisites.test.ts",
      seams: ["FLAG_SCHEMA_SNAPSHOT", "FLAG_SCHEMA_APPLIED"],
    },
  },
  {
    checker: "src/scripts/checkProjectionConsumers.ts",
    responsibility: "Every stored projection has a producer that writes it AND a consumer outside that producer that reads it.",
    reach: {
      kind: "test-control",
      test: "src/test/projectionConsumers.test.ts",
      seams: ["PROJECTION_REGISTRY", "PROJECTION_SRC"],
    },
  },
  {
    checker: "src/scripts/checkStateMachineWriters.ts",
    responsibility: "Every state a registered machine can hold has a real writer, or a recorded classification saying who blocks it.",
    reach: {
      kind: "test-control",
      test: "src/test/stateMachineWriters.test.ts",
      seams: ["STATE_MACHINE_REGISTRY", "STATE_MACHINE_SRC", "STATE_MACHINE_API_ROOT", "STATE_MACHINE_REPO_ROOT"],
    },
  },
  {
    // Not discovered by discoverGuards (a .sh aggregator, not a check*.ts), so
    // this entry is voluntary. It is here because an aggregator that nothing runs
    // is the same defect as a guard that nothing runs, and the registry is where
    // that question is answered.
    checker: "scripts/run-security-checks.sh",
    aggregator:
      "It IS the inspection proof for the twelve checks it gates: every one is declared with --require verdict " +
      "lines, and a check that exits 0 without printing them FAILS here rather than passing — that is how the " +
      "deletion-coverage and data-rights verdict patterns were caught going stale. Running it inside " +
      "checkGuardReachability to read a count of its own would re-run all twelve guards a second time, and the " +
      "count it produced would be an aggregate of theirs.",
    responsibility:
      "The security- and privacy-relevant guards run as one attributable suite: only exit 0 passes, a check that " +
      "cannot run FAILS rather than skips, and the security guards that remain unenforced are counted by name on " +
      "every run.",
    // workflow, not test-control: test-control requires the control to assert
    // exit 0, and this suite contains check:authorization-contract, which reads
    // the live CI database and exits 2 without credentials. Asserting 0 in a
    // credential-free run would mean relaxing the very contract the suite exists
    // to enforce. It runs in live-db.yml's credentialed job instead.
    // Seams, for a reader looking for the failure paths:
    // SECURITY_SUITE_CHECKS, SECURITY_SUITE_UNENFORCED.
    reach: { kind: "workflow", script: "check:security" },
  },

  {
    checker: "src/scripts/checkLayoverCutover.ts",
    responsibility:
      "Migration 2411 is never applied to production while a cutover condition is unmet — dependency, non-vacuity, " +
      "backfill completeness, reversibility, apply order, writer readiness or flag posture.",
    reach: {
      kind: "test-control",
      test: "src/test/layoverCutover.test.ts",
      seams: [
        "LAYOVER_CUTOVER_MIGRATION_DIR", "LAYOVER_CUTOVER_SNAPSHOT", "LAYOVER_CUTOVER_APPLIED",
        "LAYOVER_CUTOVER_ROLLBACK_DIR", "LAYOVER_CUTOVER_SRC", "LAYOVER_CUTOVER_MEASUREMENT",
        "LAYOVER_CUTOVER_COTOUCHERS",
      ],
    },
  },

  {
    checker: "src/scripts/checkGuardReachability.ts",
    inspects: { countPattern: "(\\d+) guard\\(s\\) on disk", unit: "guards discovered on disk" },
    responsibility: "Every guard in this tree is reached by something that would go red if it started failing.",
    reach: {
      kind: "test-control",
      test: "src/test/guardReachability.test.ts",
      seams: ["GUARD_REGISTRY", "GUARD_RUN_ALL", "GUARD_WORKFLOW_DIR"],
    },
  },

  // ── CI cannot invoke these ────────────────────────────────────────────────
  {
    checker: "src/scripts/checkTrustEventVocabulary.ts",
    responsibility:
      "Reports trust events emitted with a category, delta or severity that DISAGREES with TRUST_EVENT_TYPES, " +
      "types emitted but never declared, and declared types nothing emits — census-trust C32, where the " +
      "constant called itself the vocabulary while every other emitter hand-wrote its own numbers.",
    reach: { kind: "check-all", script: "check:trust-event-vocabulary" },
    inspects: {
      countPattern: "([0-9]+) emitter site\\(s\\) with literal fields compared",
      unit: "emitter sites compared against the declared vocabulary",
    },
  },
  {
    checker: "src/scripts/checkTrustTableOwnership.ts",
    responsibility:
      "Reports reads of public.trust_profiles / trust_caps / trust_restrictions from outside services/trust — " +
      "the rule two Trust docblocks already state and nothing enforced, which census-trust measured as eleven " +
      "violations (A17) plus one admin route (C15).",
    reach: { kind: "check-all", script: "check:trust-table-ownership" },
    inspects: {
      countPattern: "([0-9]+) source file\\(s\\) scanned",
      unit: "source files scanned for a direct Trust-table read",
    },
  },
  {
    checker: "src/scripts/checkProductionDrift.ts",
    responsibility: "Reports where the live production schema has drifted from the committed canonical schema.",
    // WAS MANUAL, on the stated ground that it "reads PRODUCTION over the
    // Management API". That had stopped being true: it compares src/migrations
    // against the committed baseline/*_production_tables.txt snapshot and prints
    // "no credentials were used, and no database was contacted" on every run.
    // check:guard-reachability caught it the moment the checker started exiting
    // 0 — a MANUAL claim that nothing had ever tested, because a guard that
    // always failed was never asked whether it could be wired.
    reach: { kind: "check-all", script: "check:production-drift" },
    inspects: {
      countPattern: "Compared (\\d+) table\\(s\\) declared in src/migrations",
      unit: "tables declared in src/migrations",
    },
  },
  {
    checker: "src/scripts/checkUndeclaredProductionObjects.ts",
    responsibility:
      "Every table, column, function and enum the committed production capture holds is declared " +
      "by a migration in this tree or sits on a ratchet with the owner decision that governs it.",
    // The reverse of checkProductionDrift, which only asks whether the tree's
    // tables reach production. The 2026-10-24 capability refresh found a
    // chunked-upload store, a deletion lease and a never-merged journey-shadow
    // programme in production BY HAND, and nothing had gone red when any of them
    // arrived. File-vs-file like its sibling: no credentials, no socket. Named on
    // a live line of ci.yml's api-server-static job, and in check:all.
    reach: { kind: "workflow", script: "check:undeclared-production-objects" },
    // MEASURED: "Compared 642 relation(s) with 6939 column(s), 447 function(s) ...".
    inspects: {
      countPattern: "Compared (\\d+) relation\\(s\\) with",
      unit: "relations in the production capture",
    },
  },
  {
    checker: "src/scripts/checkDiscoveryCacheKeys.ts",
    responsibility: "Reports discovery cache keys whose shape would collide or leak across viewers.",
    reach: {
      kind: "manual",
      reason:
        "A read-only audit against a live database with real cache rows. There is nothing for it to read in CI — the " +
        "rehearsal database has no discovery traffic — so wiring it would make it pass vacuously, which is worse than " +
        "not running it: a check that examines nothing and prints green is the trap this repo has hit repeatedly.",
    },
  },
  {
    checker: "src/scripts/checkUnissuedSupabaseWrites.ts",
    inspects: { countPattern: "(\\d+) void statement\\(s\\) examined", unit: "void statements examined" },
    responsibility:
      "A void supabase mutation with no .then/.catch/await is never SENT — PostgrestBuilder issues its request " +
      "inside then() — so the row is not written at all.",
    // Was MANUAL with "NOT WIRED YET, AND THAT IS A GAP WITH A DATE ON IT" and a
    // promise to move it in the same change that cleared the 20. The 20 are
    // cleared, and the manual-run rule in checkGuardReachability is what demanded
    // this — it refuses a MANUAL entry for a guard that runs cleanly.
    reach: { kind: "check-all", script: "check:unissued-supabase-writes" },
  },

  {
    checker: "src/scripts/checkAdminGuard.ts",
    inspects: { countPattern: "(\\d+) route file\\(s\\) inspected", unit: "route files inspected" },
    responsibility: "Every admin-gated handler decides 'is this caller an admin' through the shared guard, not through its own role check.",
    // WAS MANUAL, on the reason "superseded in CI by check:route-auth-gate". That
    // was false in the way that matters: route-auth-gate enforces the broader,
    // weaker rule (a WRITING handler goes through requireUser) and says nothing
    // about who counts as an admin. Nine route files declared their own admin
    // check; all nine now go through lib/requireAdmin, the guard exits 0, and the
    // manual-run rule in checkGuardReachability is what surfaced the stale claim.
    reach: { kind: "check-all", script: "check:admin-guard" },
  },
  {
    checker: "src/scripts/checkMemoryTableOwnership.ts",
    inspects: {
      countPattern: "(\\d+) file\\(s\\) reference a memory event log",
      unit: "files referencing a memory event log",
    },
    responsibility:
      "public.memory_events (the projection family's log, live) and public.memory_domain_events (the spec \u00a717 " +
      "command log, unapplied) stay distinguishable: every reference is classified and no object name straddles them.",
    // Migration 2710 was written to call the command log `memory_events`, which
    // already exists in production as a different table that the
    // account-deletion cascade reads. CREATE TABLE IF NOT EXISTS would not have
    // created it and would not have complained. The rename fixed the table; a
    // second pass found nine dependent objects still named memory_events_*.
    // This is what stops the third instance.
    reach: { kind: "check-all", script: "check:memory-table-ownership" },
  },
  {
    checker: "src/scripts/checkCensusFreshness.ts",
    inspects: {
      countPattern: "(\\d+) checkable \\(declare head_commit",
      unit: "censuses that can be checked for staleness",
    },
    responsibility:
      "A census cannot be quoted as current truth after the architecture it measured has moved.",
    // The repeated failure this is written against: two censuses sat at numbers
    // measured hundreds of commits earlier and were read as present-tense fact.
    // Re-measured, layover went 31.4%/3.4% -> 50.0%/8.4% and highlights
    // 28.6%/6.4% -> 52.3%/6.0% -- one DOWN on correctness. The direction is not
    // the point; nothing could tell a census checked yesterday from one not
    // checked in months.
    reach: { kind: "check-all", script: "check:census-freshness" },
  },
  {
    checker: "src/scripts/checkCensusScopeCoverage.ts",
    inspects: {
      countPattern: "(\\d+) census(?:es)? measured for scope coverage",
      unit: "censuses measured for citation-vs-scope coverage",
    },
    responsibility:
      "A census must WATCH the files it CITES, or its freshness guard protects the wrong half of it.",
    // check:census-freshness asks whether anything a census counts has changed,
    // and what it counts is declared by hand in CENSUS_SCOPE. Nothing checked
    // that declaration against the census. Measured 2026-09-11: census-trips
    // cited 49 files with 10 in scope, and the scope covered the Trip Kernel
    // programme -- the thing being BUILT -- so it watched the W rows, which say
    // something is not right, and left the C rows unguarded. A W row that rots
    // stays wrong; a C row that rots becomes a false assurance, and
    // census-freshness reported FRESH throughout, truthfully, about the wrong
    // half. The inversion is not a Trips quirk: no census watches even three
    // quarters of what it cites and the median is under a third.
    reach: { kind: "check-all", script: "check:census-scope-coverage" },
  },
  {
    checker: "src/scripts/checkCensusRowMoveLabels.ts",
    inspects: {
      countPattern: "(\\d+) labelled id cell\\(s\\) scanned",
      unit: "labelled requirement-id cells scanned for a label naming another row's object",
    },
    responsibility:
      "A labelled requirement id must not name another requirement's object; the id is what every count uses.",
    // census-trips 29.4 restates the rows it moved, labelling each id with the
    // object it is about. Its last two rows read TR89 `trip_snapshots` and
    // TR90 `trip_outcomes` while the body assigns TR89 `trip_events`, TR90
    // `trip_snapshots`, TR91 `trip_outcomes`: from TR89 on the ids ran one
    // ahead of the objects. TR89 was already W so the move was a no-op; TR90
    // was accidentally right; and TR91 -- never moved -- kept NOT-BUILT with
    // the evidence "Does not exist." while CREATE TABLE public.trip_outcomes
    // sat in a migration on merged main. The error propagated INTO the code:
    // migration 2768 comments `RECORD_OUTCOME -> trip_outcomes (TR90)`, citing
    // the census's own off-by-one back at it.
    //
    // Deliberately narrow. A label that REFINES -- the table behind a type, a
    // column of the object, a key inside the function -- is normal, and three
    // in the corpus do it. Only a label naming ANOTHER row's object in the SAME
    // id sequence fails; without that scoping the first run accused
    // census-discovery twice, where F2 closes D2 and says so by reusing the
    // word.
    reach: { kind: "check-all", script: "check:census-row-move-labels" },
  },
  {
    checker: "src/scripts/checkTripPolicyCallsites.ts",
    inspects: {
      countPattern: "(\\d+) inline host/owner check\\(s\\) remain",
      unit: "inline owner/host authorization checks remaining in trip route files",
      zeroIsProved:
        "census-trips §50 (2026-09-12): the thirty-eight inline copies were each converted to a domain/trips/policies/tripPolicy.ts " +
        "decision (canEditTrip, canHostTrip, canAccessTripContent, canContributeToTrip, canEditOwnOrAsOwner, " +
        "canSeePrivateContributions, tripRoleOf, isTripOwner, planEditPermits) and the BASELINE is zero for all " +
        "three files. Zero is the expected state; the scan still runs its four patterns over every trip route file " +
        "and a new inline check fails the build. Proved by the check's own caller counts (every policy name has a " +
        "caller) and by the route suites that grade TR103/TR106/TR107/TR108/TR117–TR121, which pass unmodified.",
    },
    responsibility:
      "Trip routes authorize through the named §6.1 policy functions; inline host checks may only shrink.",
    // census-trips TR102 measured the §6.1 rule true for plans and false for
    // everything else: 46 inline owner/co_host checks across the trip route
    // files, each a copy of a rule that lived nowhere else. domain/trips/policies/tripPolicy.ts
    // now names all nine functions and tests them as rules against every
    // actor kind §6.2 lists. This ratchets the copies down (per-file baseline,
    // may only shrink) and fails when a §6.1 function has no caller outside
    // the module — the built-but-not-wired case.
    reach: { kind: "check-all", script: "check:trip-policy-callsites" },
  },
  {
    checker: "src/scripts/checkPlaceIdBridge.ts",
    inspects: {
      countPattern: "(\\d+) source file\\(s\\) scanned",
      unit: "source files scanned for an unsanctioned place id-space crossing",
    },
    responsibility:
      "The place id-space crossing stays single: only lib/placeIdBridge.ts may cross it.",
    // census-trips TR32/TR94 claimed this was "enforced by a standing ratchet
    // rather than convention" and named check:schema-references as the ratchet.
    // Measured 2026-09-11: that check verifies select-list columns exist and says
    // nothing about id spaces, and NO file under src/scripts/ or scripts/
    // mentioned placeIdBridge. The crossing was in fact single -- verified by
    // reading every caller -- so the verdict was true and its reason was false.
    // This makes the reason true. The defect it guards is silent: the Discovery
    // serve path emits db/<discovery_places.id>, db/<places.id> and node/<osm_id>
    // while place memory is keyed on discovery_places.id, so crossing with a raw
    // served id matches nothing and reports EVERY place as new to the user.
    reach: { kind: "check-all", script: "check:place-id-bridge" },
  },
  {
    checker: "src/scripts/checkTripWriteValidation.ts",
    inspects: {
      countPattern: "(\\d+) trip write endpoint\\(s\\) scanned",
      unit: "trip write endpoints scanned for body-schema validation",
    },
    responsibility:
      "A trip write that reads req.body parses a schema; the known-unvalidated list only shrinks.",
    // census-trips TR51 was recorded C on the sentence "every trip write parses
    // a zod schema first". Measured 2026-09-11: 53 write endpoints across the
    // three files it cites, 8 reading req.body with no schema, POST /trips among
    // them. TR51 moved C -> W. POST /trips is closed and its entry deleted; seven
    // remain. What the absence costs is TYPE validation, not authorization —
    // requireUser and check:route-auth-gate cover that independently — so a
    // malformed payload became a 500 from the database where a 400 belongs.
    reach: { kind: "check-all", script: "check:trip-write-validation" },
  },
  {
    checker: "src/scripts/checkTripDecisionDiff.ts",
    inspects: {
      countPattern: "trip decision diff: (\\d+)(?: of \\d+)? scenario\\(s\\)",
      unit: "synthetic Trip scenarios diffed against golden.json",
    },
    responsibility:
      "A planner or coordination engine that decides a corpus scenario differently from golden.json is red until the golden is regenerated with a note (Trips spec §24; census-trips TR409, TR410).",
    // The corpus is src/domain/trips/replay/corpus.ts; the record is canonical
    // (sorted keys, rounded scores, no free text); the report classifies
    // changed decisions, conservatism up/down, new conflicts and large diffs.
    reach: { kind: "check-all", script: "check:trip-decision-diff" },
  },
  {
    checker: "src/scripts/tripWritePathInventory.ts",
    inspects: {
      countPattern: "(\\d+) inventory block line\\(s\\) compared",
      unit: "inventory block lines compared against the document",
      // MUST stay --check: bare, this script rewrites
      // docs/architecture/trips-phase0-inventory.md. See InspectionProof.args.
      //
      // `zeroIsProved` used to live here, because the pass line carried no
      // number at all. It no longer needs to: the --check pass now reports how
      // many block lines it compared, so this guard proves it looked the same
      // way every other one does. A declared escape that is no longer needed is
      // a licence nobody is using, and it is removed rather than left lying
      // around.
      args: ["--check"],
    },
    responsibility:
      "docs/architecture/trips-phase0-inventory.md's generated block (tables, kernel commands, issuers, direct write paths, /trips routes, modules) equals the tree's; an undocumented write path is red (Trips spec §24 Phase 0; census-trips TR434).",
    reach: { kind: "check-all", script: "check:trip-write-path-inventory" },
  },
  {
    checker: "src/scripts/checkTripPushPolicy.ts",
    inspects: {
      countPattern: "(\\d+) trip push site\\(s\\) bypass NotificationRouter",
      unit: "trip push sites bypassing the attention policy",
      zeroIsProved:
        "Since census-trips §42 (2026-09-12) every trip push site calls sendTripPush (domain/trips/policies/tripPush.ts), which applies §11.4's attention policy per recipient; the ten former bypasses are gone. Zero is proved, not assumed: the checker also counts the direct sendPushWithRetry calls in domain/trips/policies/tripPush.ts and fails unless there is exactly ONE — the router's own dispatch — so a renamed call (zero) or a second dispatch path inside the router (two) is red, and a scan that matched nothing cannot pass as a tree with nothing to match.",
    },
    responsibility:
      "A trip push that skips NotificationRouter is counted, and the list only shrinks.",
    // census-trips TR200 read C because NotificationRouter consults preferences,
    // dedup and the Compass evaluator before dispatching. It does. Measured
    // 2026-09-11: ten trip push sites never reach it, calling sendPushWithRetry
    // directly -- a transport wrapper that filters tokens and retries transient
    // Expo failures and consults no policy at all. One site documents the bypass
    // in a comment, to avoid double-delivery. The cost is concrete: per-user
    // channel preferences, per-category preferences and quiet hours are all
    // skipped, so a user inside their quiet hours still receives them.
    reach: { kind: "check-all", script: "check:trip-push-policy" },
  },
  {
    checker: "src/scripts/checkCensusPolicyCitations.ts",
    inspects: {
      countPattern: "(\\d+) census policy citation\\(s\\) checked",
      unit: "census policy citations checked",
    },
    responsibility:
      "A census that cites an RLS policy cites the migration that CURRENTLY defines it, not the one " +
      "that first created it \u2014 so a reader following the citation does not land in a file " +
      "describing a state that no longer exists.",
    // Written after census-trips made this mistake TWICE in one sitting: first
    // reading route_plans' owner-only policy and stopping three lines short of
    // the member policy beside it (a claim that reached shipped code as a
    // projection layer's `no_source` reason), then correcting that by re-reading
    // the same 2016-era file and never opening the 2334 migration that had
    // replaced all three policies. It cannot check whether a sentence about a
    // policy is TRUE; it checks the precondition for a human being able to.
    reach: { kind: "check-all", script: "check:census-policy-citations" },
  },
  {
    checker: "src/scripts/checkCensusIntegrity.ts",
    inspects: {
      countPattern: "(\\d+) verdict row\\(s\\) parsed",
      unit: "census verdict rows parsed",
    },
    responsibility:
      "Each per-architecture census agrees with itself \u2014 its verdict rows parse, no requirement id is " +
      "double-counted, and it never states fewer requirements than it lists.",
    // It checks the DOCUMENT against itself, never the document against the
    // code. Three of the thirteen censuses already carry a correction header
    // saying their headline had drifted from their own body, which is the
    // failure this makes harder rather than one it can claim to have closed.
    reach: { kind: "check-all", script: "check:census-integrity" },
  },
  {
    checker: "src/scripts/checkSchedulerCoverage.ts",
    inspects: {
      countPattern: "(\\d+) schedulers started",
      unit: "background schedulers index.ts starts at boot",
    },
    responsibility:
      "The registry in lib/schedulerCoverage.ts is EXACTLY the set of schedulers index.ts starts, and " +
      "each row's claim about how that scheduler's health can be known is true of the tree: every job " +
      "name it says /healthz/schedulers reports is a real literal in routes/health.ts and every such " +
      "literal is claimed once, and every job_health key it says is written really is written by the " +
      "owning file while every non-test writer of job_health is claimed.",
    // It is a DENOMINATOR guard, not a liveness one. It cannot tell whether any
    // scheduler is actually running — nothing in-process can, which is the
    // defect that made it necessary — so a pass means only that the published
    // count of unobservable jobs has not quietly drifted. The number it
    // protects is the one /healthz/schedulers discloses next to its verdict, so
    // a scheduler added without a row would otherwise silently enlarge the
    // invisible set while the endpoint kept reporting the old figure.
    reach: { kind: "check-all", script: "check:scheduler-coverage" },
  },
  {
    checker: "src/scripts/checkSchedulerRelativeWindows.ts",
    inspects: {
      countPattern: "(\\d+) lower bound\\(s\\) judged",
      unit: "lower-bound time windows reached from a scheduled job",
    },
    responsibility:
      "Every lower-bound time window a scheduled background job reaches is one of: absolute (a " +
      "predicate on the row's own deadline, which the next pass still sees), derived from a durable " +
      "watermark, scoped to an entity rather than to a span of wall-clock time, wider than the " +
      "plausible gap between passes, or named in ALLOWLIST with the mechanism that covers it. A bare " +
      "window relative to now, with no watermark, FAILS.",
    // WHY THIS EXISTS. The hosting is Replit autoscale, which suspends a
    // container after fifteen idle minutes, so a gap between two passes of any
    // scheduled job is ordinary rather than exceptional. A job selecting work
    // by `created_at > now - N` and keeping no record of where the last pass
    // got to cannot see anything that fell inside a gap longer than N: those
    // rows are older than the next pass's `since` and are examined by NO later
    // pass, ever. Eight jobs had that shape and four of them lost data on any
    // quiet night, because their window was shorter than the idle interval.
    // Nothing reported the loss, which is the point — the fix is a query shape,
    // so the shape is what has to be guarded.
    //
    // IT REFUSES RATHER THAN GUESSES. A lower bound it cannot resolve is
    // counted and fails the check; it is not waved through. Sites it allows are
    // named one at a time with the mechanism that makes them safe (a cache
    // eviction signal rather than a work queue, a horizon rather than a
    // selection predicate, a request-time freshness read, a span the caller
    // chooses, evidence that is regenerated rather than consumed, or a
    // watermark reached by a route the static trace cannot follow). Sites that
    // cannot be defended are LEDGERED as known defects rather than allowed, so
    // the remaining losses stay counted instead of disappearing into a pass.
    //
    // WHAT A PASS DOES NOT MEAN, since this is a static reader: it says nothing
    // about whether any job RUNS, it cannot see a window inside a SQL function
    // reached through .rpc(), it cannot follow a window assembled in one file
    // and filtered on in another, it does not verify that a
    // "wider-than-the-gap" window really is wide enough, and it does not ask
    // whether an entity-scoped read's entity list was itself chosen by a
    // relative window.
    reach: { kind: "check-all", script: "check:scheduler-relative-windows" },
  },
  {
    checker: "src/scripts/checkMemoryCertification.ts",
    inspects: {
      countPattern: "fixtures (\\d+) certified",
      unit: "§25 canonical certification fixtures certified against spec-derived expectations",
    },
    responsibility:
      "The Highlights/Memories spec §25 certification suite — twelve canonical fixtures, nine hard " +
      "invariant tests and nine property/chaos scenarios — runs against the real memory engines and " +
      "reports, per requirement, whether the property HELD, was VIOLATED, or has NO SURFACE in this " +
      "repository to be true of.",
    // NO_SURFACE and PARTIAL are findings, not failures. Failing on them would
    // make deleting the scenario the cheapest way to a green build, and the
    // number of them is the honest measure of how much of §25 is real. What
    // fails is a fixture diverging from its spec-derived expectation, an
    // invariant being violated, or a scenario breaking.
    reach: { kind: "check-all", script: "check:memory-certification" },
  },
  {
    checker: "src/scripts/checkSecurityDefinerOracles.ts",
    inspects: {
      countPattern: "(\\d+) SECURITY DEFINER function\\(s\\) alive",
      unit: "SECURITY DEFINER functions alive at the end of the migration corpus",
    },
    responsibility:
      "Every SECURITY DEFINER function in `public` is called by something in the database or the application — " +
      "an uncalled one is an authorization answer served over PostgREST to whoever asks.",
    // The remedy it asks for is a DROP, never a REVOKE. Revoking EXECUTE on a
    // definer function that a POLICY calls makes the policy raise "permission
    // denied for function" for every end-user token; that was measured on CI
    // for both language sql and language plpgsql before this guard was written,
    // because the obvious reading of the Supabase advisory is the wrong one.
    reach: { kind: "check-all", script: "check:security-definer-oracles" },
  },
  {
    checker: "src/scripts/check-media-bucket-privacy.ts",
    responsibility: "Reports Storage buckets whose public/private flag disagrees with the media privacy contract.",
    reach: {
      kind: "manual",
      reason:
        "Reads live Storage bucket configuration, which is project state rather than repository state — no diff can " +
        "change it and no CI run can observe the project it matters for. Run by a human against declared production " +
        "when bucket privacy is being changed. EXEMPT MEANS UNENFORCED, NOT SAFE.",
    },
  },
  {
    checker: "scripts/check-memory-citations.mjs",
    responsibility: "Reports memory/session notes whose cited file:line no longer resolves.",
    reach: { kind: "workflow", script: "check:memory-citations" },
    inspects: {
      countPattern: "entry files \\.+ (\\d+)",
      unit: "committed memory entries checked against the index",
    },
  },
  {
    checker: "src/scripts/checkDataRights.ts",
    inspects: { countPattern: "(\\d+) intel column\\(s\\) inspected", unit: "intel columns inspected" },
    responsibility: "Every intel column carries a stated ownership class, so no personal contribution is stored with its owner undecided.",
    // WAS MANUAL, on a reason written from this guard's header rather than from
    // running it: "unwired because it carries standing findings". It exits 0.
    reach: { kind: "check-all", script: "check:data-rights" },
  },
  {
    checker: "src/scripts/checkDeletionCoverage.ts",
    // Repointed when the denominator was CORRECTED. The old line said "248
    // user-keyed table(s) in the baseline", and that number was wrong: user-linked
    // tables were identified by matching 18 column NAMES, so a table joined to
    // profiles.id by a foreign key without one of those names fell out of scope
    // entirely. The schema-driven graph puts the real denominator at 366.
    inspects: { countPattern: "DENOMINATOR\\s+(\\d+) table\\(s\\)", unit: "tables that must have a stated deletion fate" },
    responsibility: "Every user-keyed table has a STATED deletion fate, so a new one cannot arrive with its fate undecided and unnoticed.",
    // WAS MANUAL, and the reason was false — it exits 0. Read the responsibility
    // literally: it enforces that a fate is stated, NOT that the fate is erasure.
    // 225 of 248 tables currently state "survive deletion, undecided, owner
    // decision D6", which is a real and large gap that this guard passing does
    // not close. Wired anyway, because unwired it does not even hold the line
    // against a new table arriving with nothing said about it at all.
    reach: { kind: "check-all", script: "check:deletion-coverage" },
  },
  {
    checker: "src/scripts/checkLocationPurposes.ts",
    inspects: { countPattern: "(\\d+) table\\(s\\) hold coordinates", unit: "coordinate-holding tables" },
    responsibility: "Every coordinate-holding table is claimed by a documented purpose under the location-privacy contract.",
    // WAS MANUAL, on the theory that LOCATION_PRECISION_DEFAULT being an open
    // owner decision made the purpose taxonomy unsettled. Running it shows the
    // taxonomy it enforces is settled and satisfied — exit 0. The owner decision
    // is about PRECISION, which this guard does not touch.
    reach: { kind: "check-all", script: "check:location-purposes" },
  },
  {
    checker: "src/scripts/checkMediaUrlsExternalOnly.ts",
    responsibility: "Reports media URLs built against an internal host that would not resolve for a client.",
    reach: {
      kind: "manual",
      reason:
        "STAYS MANUAL, but not for the reason first recorded here. It was filed as an unwired oversight; running it " +
        "shows it exits 2 because ciProdReadOnlyAuditGuard refuses the target — it is a read-only audit against a live " +
        "database, and .github/scripts/assert-nonprod-supabase.sh will not sanction a credential-less or production " +
        "target. Wiring it into CI would score a permanent failure for a verdict that was never available. NOT WIRED " +
        "MEANS NOT ENFORCED: nothing about media URL shape is checked on a pull request.",
    },
  },
  {
    checker: "src/scripts/checkUncheckedSupabaseReads.ts",
    inspects: { countPattern: "judged (\\d+) read site\\(s\\)", unit: "supabase read sites judged" },
    responsibility: "No in-scope read discards its .error, which supabase-js turns into an empty result on a database failure.",
    // WAS MANUAL, AND WAS THE FINDING THAT MADE THIS REGISTRY EXIST. Every spawn
    // in its mutation suite pointed at a scratch tree through
    // UNCHECKED_READS_SRC_ROOT / UNCHECKED_READS_ALLOWLIST, so nothing anywhere
    // ran it against the real tree: a new unchecked .error added tomorrow failed
    // no check, and the 306 -> 0 burn-down it records was protected by nothing.
    //
    // It could only move here once the write-precondition tier's 91 findings were
    // FIXED rather than ledgered — 91/91, across three lanes, with no new benign
    // exemption and no new UNCLASSIFIED entry. Adding the control while the guard
    // was red would have meant a permanently-red suite, which is one deletion
    // away from being no suite at all.
    reach: {
      kind: "test-control",
      test: "src/test/uncheckedSupabaseReads.test.ts",
      seams: ["UNCHECKED_READS_SRC_ROOT", "UNCHECKED_READS_ALLOWLIST"],
    },
  },
  {
    checker: "src/scripts/checkTelegraphCertification.ts",
    responsibility:
      "Telegraph's §26/§27 certification plan stays complete, cited, executed, and " +
      "monotone — the set of certification entries this tree does NOT satisfy can only shrink.",
    // A certification plan that lives only in a spec cannot go red, which is the
    // same defect this registry exists for, one level out. The ten §26 matrix
    // cases, seven §27.1 properties, twelve §27.2 fixtures and six §27.3
    // contracts are declared as data under src/domain/telegraph/invariants/ and
    // driven by three suites; this verifies that every entry is named by its
    // suite, that every cited artifact exists, that every named lane is a real
    // package script, and that the unenforced count never grows. It deliberately
    // does NOT judge whether a status is correct — that is what the suites do.
    reach: { kind: "check-all", script: "check:telegraph-certification" },
    inspects: {
      countPattern: "(\\d+) certification entries inspected across",
      unit: "certification entries inspected",
    },
  },
  {
    checker: "src/scripts/checkTelegraphShareProducers.ts",
    responsibility:
      "Every Telegraph message type literal is classified, and a private-by-default " +
      "domain cannot be declared out of the share authorization policy.",
    // Telegraph has no share contract: four producers hand-roll their own payload
    // and nothing asks whether the object behind the card may be shared at all.
    // The census scored that area as an UNGUARDED ABSENCE — a guarantee that
    // lasts until the fifth producer. This makes the classification unavoidable,
    // and its second rule is the one with teeth: a producer whose sourceDomain is
    // private-by-default may only be PRIVATE_SOURCE, which requires a derivative
    // grant. It also declares the dynamic sites a literal scan cannot see, the
    // same admission checkWriterlessReads makes about dynamic .from(expr).
    reach: { kind: "check-all", script: "check:telegraph-share-producers" },
    inspects: {
      countPattern: "(\\d+) file\\(s\\) scanned across",
      unit: "source files scanned for message type literals",
    },
  },
  {
    checker: "src/scripts/checkTelegraphSlos.ts",
    responsibility:
      "Telegraph's §28 metrics and §30A.17 SLOs have targets, real emitters and a " +
      "safety-strictest ordering, and §24's client-side joins of raw messaging tables only shrink.",
    // The census measured the starting point: "No metric is emitted for messaging
    // and no target constant exists… Telegraph has no telemetry sink at all." And
    // one level worse than absent — the realtime bus ALREADY counted everything it
    // swallowed and nothing read those counters but a test, so a realtime outage
    // was a number nobody could reach. This checks that every declared metric has
    // something recording it, that no emitter records a key no SLO declares (the
    // recorder ignores unknown keys at runtime by design, so this is the only
    // place a typo can be caught), and that §30A.17's closing sentence holds as an
    // ORDERING between rows rather than as a label anyone can write.
    reach: { kind: "check-all", script: "check:telegraph-slos" },
    inspects: {
      countPattern: "(\\d+) SLOs inspected across",
      unit: "SLO declarations inspected",
    },
  },
  {
    checker: "src/scripts/generateTelegraphInventory.ts",
    responsibility:
      "Telegraph's §25.1 Phase 0 inventory exists as a committed artifact and cannot go " +
      "stale — the report is regenerated from the tree and diffed against what is committed.",
    // Named generate*, not check*, because writing the report is its primary
    // job and --check is the gate over it. The census's observation was exact:
    // "the CAPABILITY to do it exists as standing CI lanes (T297); the
    // deliverable does not." A hand-written inventory would have been the
    // deliverable for one day; this is the deliverable and the thing that keeps
    // it true. It emits no file:line citations on purpose — a generated line
    // number is invalidated by any edit above it in a file this report does not
    // own, and check:doc-citations would then go red for a reason nobody caused.
    reach: { kind: "check-all", script: "check:telegraph-inventory" },
    inspects: {
      countPattern: "(\\d+) inventory lines re-derived",
      unit: "inventory lines re-derived and compared",
      // MUST stay --check. The default mode of this script WRITES the inventory,
      // so proving the guard by running it bare repairs the drift instead of
      // reading it, and the gate below can then only pass. See InspectionProof.args.
      args: ["--check"],
    },
  },
  {
    checker: "src/scripts/checkTelegraphPackageBoundaries.ts",
    responsibility:
      "Telegraph's §23 domain package is populated, reached from outside itself, and " +
      "contains no other domain's business logic.",
    // The defect it prevents is the one that makes an architecture document
    // worthless: the folders exist, three of eight have a file in them, nothing
    // outside imports any of it, and a reader concludes the boundary is real
    // because the directories are there. Rule 3 is §23's own sentence
    // mechanised — Telegraph may CALL an integration and may not CONTAIN one —
    // with three named delegations allowed, each carrying the reason it is
    // allowed (re-implementing the §14.3 window predicate would fork an
    // authorization rule, which is worse than importing it).
    reach: { kind: "check-all", script: "check:telegraph-package-boundaries" },
    inspects: {
      countPattern: "(\\d+) domain modules inspected across",
      unit: "Telegraph domain modules inspected",
    },
  },

  // APPENDED AT THE END ON PURPOSE, not filed with the other workflow-reached
  // guards above. Two censuses cite this file by line — census-trips:5174 and
  // census-highlights-memories:915 — and inserting into the middle displaced
  // both, which check:doc-citations caught. Appending shifts nothing. A new
  // entry belongs here unless its position carries meaning.
  {
    checker: "scripts/check-citation-targets.mjs",
    responsibility:
      "An UNANCHORED single-line citation lands on real code, not on a blank line or a bare bracket — the one stale-pointer case answerable without reading the claim.",
    reach: { kind: "workflow", script: "check:citation-targets" },
    // MEASURED: "check:citation-targets — 2882 single-line unanchored citation(s)
    // judged, 295 land on nothing". The JUDGED count is the inspection proof: a
    // green that judged nothing would be a green over an empty corpus, which is
    // the failure this registry exists to make visible.
    inspects: {
      countPattern: "(\\d+) single-line unanchored citation\\(s\\) judged",
      unit: "single-line unanchored citation(s) judged against the file they name",
    },
  },

  // APPENDED, for the reason stated above the entry before it: two censuses
  // cite this file by line, so a new entry goes at the end unless its position
  // carries meaning.
  {
    checker: "scripts/check-citation-symbols.mjs",
    responsibility:
      "An UNANCHORED citation that NAMES a symbol points at a file containing that symbol — the second stale-pointer case answerable without reading the claim, where check:citation-targets closes the first.",
    reach: { kind: "workflow", script: "check:citation-symbols" },
    // MEASURED: "check:citation-symbols — 159 symbol-naming citation(s) judged".
    // The JUDGED count is the inspection proof, and this checker needs one more
    // than most: its adjacency rule is a grammar, and a grammar that stops
    // matching reports a clean corpus rather than an error. Getting the closing
    // backtick wrong silently cut the judged set from 178 to 60 during
    // development, and nothing but this number showed it.
    inspects: {
      countPattern: "(\\d+) symbol-naming citation\\(s\\) judged",
      unit: "symbol-naming citation(s) judged against the file they name",
    },
  },
  {
    checker: "src/scripts/checkDiscoveryQueryPaths.ts",
    inspects: {
      countPattern: "(\\d+) Discovery table/index creations",
      unit: "Discovery table and index creations checked against docs/discovery/query-paths.md",
    },
    responsibility:
      "Every table or index a migration creates on a Discovery table carries expected cardinality, index rationale and EXPLAIN evidence in docs/discovery/query-paths.md (`10` §4; census-discovery DC-15).",
    reach: { kind: "check-all", script: "check:discovery-query-paths" },
  },
  {
    checker: "src/scripts/checkNoMoneyInRanking.ts",
    inspects: {
      countPattern: "(\\d+) ranking, feature-vector, graph and feed-payload files scanned",
      unit: "ranker, feature-vector, graph-builder and feed-payload files scanned for money identifiers",
    },
    responsibility:
      "No money identifier (price, fee, earnings, payout, commission, tip, revenue, sponsored placement, paid plan) is read by a ranker (Discovery, the Wall, media, the Compass pipeline, the buddy match scorer), a ranking feature vector, a graph builder or a feed payload, except an allowlisted identifier that enforces a non-goal or is not money where it stands. A real money input is neither excused nor removed by the check: it is a recorded open owner question, reported with a warning on every run and not failed, covering only the identifiers it names; the set of such questions is pinned in the check's test (`08` §6, `09` §10; PAY-019, PAY-074).",
    reach: { kind: "check-all", script: "check:no-money-in-ranking" },
  },
  // Appended at the END of the array so no cited line above moves.
  {
    checker: "src/scripts/checkLayoverDecisionDiff.ts",
    inspects: {
      countPattern: "layover decision diff: (\\d+) scenario\\(s\\) compared",
      unit: "synthetic Layover scenarios diffed against layoverDecisionGolden.json",
    },
    responsibility:
      "A feasibility-engine change that decides a corpus scenario differently from layoverDecisionGolden.json — a verdict, a deadline, a rule — is red until the golden is regenerated with a note (Layover spec §21.2; census-layover L241).",
    // The corpus is src/services/layover/replay/layoverScenarioCorpus.ts; the
    // diff is layoverReplay.decisionDiffCorpus; deadlines that moved LATER are
    // printed first because that is the direction that strands a traveller.
    reach: { kind: "check-all", script: "check:layover-decision-diff" },
  },
  // census-layover L218 — appended at the END for the same reason as the entry above.
  {
    checker: "src/scripts/checkLayoverCertification.ts",
    responsibility:
      "Layover's §21 certification stays complete (five proof classes, the seven §6.1 hard invariants, the fifteen " +
      "§21.1 scenarios), every proof cites a real test a real runner executes, its dependencies are real, its document " +
      "is its data, and the unproved set can only shrink (census-layover L218).",
    reach: {
      kind: "test-control",
      test: "src/test/layoverCertification.test.ts",
      seams: ["LAYOVER_CERTIFICATION_DOC"],
    },
  },
  // Appended rather than filed with the other test-control entries above:
  // docs/architecture/census-highlights-memories.md and census-trips.md anchor
  // citations at line numbers in THIS file, and inserting mid-array moves them.
  // check:doc-citations catches that; a new entry at the end costs nothing.
  {
    checker: "src/scripts/checkBlockListFailOpen.ts",
    responsibility:
      "A `blocks` read is written only in the shared helpers, never flattens its answer before its error is " +
      "consulted, and concludes that nobody is blocked only from an actual empty array or an exact count of zero.",
    reach: {
      // NOT check-all, and that is the point of the entry. `check:all` reaches
      // CI only through live-db.yml, the credentialed tier that goes missing
      // from a rollup when runs are cancelled or slot-starved; unwired-checks.yml
      // is a probation tier `check:all` does not run either. This guard reads
      // .ts files off disk, so its enforcement belongs in `pnpm test` —
      // ci.yml's `api-server-tests` job, `needs: preflight`, no `environment:`,
      // no secrets, nothing that can starve it. The package script exists for
      // running it by hand.
      kind: "test-control",
      test: "src/test/blockListFailOpenGuard.test.ts",
      seams: ["BLOCK_FAIL_OPEN_SRC_ROOT", "BLOCK_FAIL_OPEN_BASELINE"],
    },
  },
  {
    checker: "src/scripts/checkLayoverStoredReplay.ts",
    responsibility:
      "Offline Layover replay compares the previous and candidate engines and uses repeatable --replay-engine arguments for historical rows. It verifies deployment records for ambiguous versions and binds split and combined results to the original export. Owner exports require separate authorization.",
    reach: {
      kind: "test-control",
      test: "src/test/layoverStoredCohort.test.ts",
      seams: ["--candidate-engine", "--previous-engine", "--replay-engine", "--deployment-record", "split", "combine"],
    },
  },
  {
    checker: "src/scripts/checkErrorTranslations.ts",
    inspects: {
      countPattern: "(\\d+) sentence\\(s\\) for people checked",
      unit: "English sentences that a failure answer can carry to a person",
    },
    responsibility:
      "Every refusal a person can read is translated into every language of the app: a new sentence without a " +
      "translation, one answered with another sentence's translation, and a translation no route sends any more are red. " +
      "The baseline of sentences that stay English only shrinks.",
    // The rules are proved on a small tree of their own in src/test/errorTranslation.test.ts; this entry is about the real one.
    reach: { kind: "check-all", script: "check:error-translations" },
  },
];
