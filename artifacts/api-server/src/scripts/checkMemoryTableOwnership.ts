/**
 * checkMemoryTableOwnership — two event logs, one prefix, and no way to tell
 * them apart by name alone.
 *
 * `public.memory_events` is the Memory + Experience Intelligence PROJECTION
 * family's log (migrations 2183-2214), live in production, read by the
 * account-deletion cascade. `public.memory_domain_events` is the
 * Highlights/Memories spec §17 COMMAND log, not applied anywhere yet. They
 * share a prefix, a suffix, and nothing else.
 *
 * Migration 2710 was written to call the second one `memory_events`. With
 * `CREATE TABLE IF NOT EXISTS` that would not have created it and would not
 * have complained; the command kernel would have written domain events into the
 * projection family's table. The rename fixed the table, and a second pass
 * found nine dependent objects still named `memory_events_*` while operating on
 * the new one. This check is what stops the third instance.
 *
 * ── WHAT IT ENFORCES ─────────────────────────────────────────────────────────
 * 1. EVERY file naming either table is CLASSIFIED as legacy-side or kernel-side.
 *    An unclassified file fails: "which log does this touch" must have an
 *    answer, and a new file gets one by being added to the list deliberately.
 * 2. NO FILE names both, except the ones explicitly allowed to (2710's header
 *    explains the rename, and this checker itself has to name both).
 * 3. No object name says `memory_events_*` while belonging to the kernel
 *    migrations -- the exact ambiguity that survived the first rename.
 * 4. Application code (not tests, not migrations) may name
 *    `memory_domain_events` in ONE module only. Spec §17 asks for a command
 *    boundary; a boundary any file may write around is not one.
 *
 * ── WHAT IT DOES NOT COVER, STATED RATHER THAN IMPLIED ───────────────────────
 * (1) It reads the REPOSITORY, not the database. A hand-created table is
 *     invisible to it; the production enumeration in lib/memoryTableOwnership.ts
 *     is the live-side record and it has a date on it, not a guarantee.
 * (2) It cannot tell whether a classified file uses its table CORRECTLY -- only
 *     that somebody decided which side it is on.
 * (3) It matches text, over comment-stripped TypeScript but raw SQL. A SQL
 *     comment naming a table still counts, which is why 2710's explanatory
 *     header needs the explicit allowance in (2) rather than being missed.
 *
 * Run: node --import tsx/esm src/scripts/checkMemoryTableOwnership.ts
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { stripComments } from "./lib/stripComments.js";
import { MEMORY_TABLE_OWNERSHIP, MEMORY_DOMAIN_EVENTS_CANONICAL_WRITER } from "../lib/memoryTableOwnership.js";

const SRC = new URL("../", import.meta.url).pathname;

/** A tree where neither name appears is a tree this check could not find. */
const MIN_LEGACY_FILES = 10;
const MIN_KERNEL_FILES = 3;

/** Files that touch the PROJECTION family's log. */
const LEGACY_SIDE = new Set([
  "migrations/2183_memory_projection_contract.sql",
  "migrations/2184_memory_projector.sql",
  "migrations/2186_memory_projector_taxonomy.sql",
  "migrations/2187_memory_deletion_cascade.sql",
  "migrations/2190_memory_lifecycle_fixes.sql",
  "migrations/2192_memory_provenance_policy.sql",
  "migrations/2193_memory_projector_provenance.sql",
  "migrations/2194_memory_reset_export.sql",
  "migrations/2197_memory_reset_category_scope.sql",
  "migrations/2200_memory_projection_exclude_deleted_profiles.sql",
  // 2320 restores the Highlights/Memories provenance spine (memory_episodes,
  // memory_evidence). It is PROJECTION-side and not a borderline call: its
  // erase_memory_for_user body really DELETEs FROM public.memory_events
  // (:361) as part of the account-deletion cascade, and its column comments
  // deliberately reuse memory_events.source's vocabulary verbatim (:240,
  // :421) rather than open a competing one. It names memory_domain_events
  // nowhere.
  "migrations/2320_memory_episode_provenance_spine.sql",
  "migrations/2333_derived_memory_and_consent_grant_boundary.sql",
  // 4403 writes erase_memory_for_user(uuid) again, whose body DELETEs FROM
  // public.memory_events as in 2320, so that the copies of memories go with them.
  // It names memory_domain_events nowhere.
  "migrations/4403_account_deletion_open_ends.sql",
  // ADDED 2026-09-21 by the Map integration owner, for M42. 2963 replaces
  // project_user_memory(uuid, boolean) to fix its PLACE lane, which had been
  // reading `saved_places` — a table with no writers, so the lane produced
  // nothing. It is PROJECTION-side and not a borderline call: it is a
  // CREATE OR REPLACE of the projection family's own projector, and it carries
  // the other three lanes (episodic, semantic, social) forward BYTE-IDENTICAL
  // from the live body, including their reads of public.memory_events and the
  // `source_event_ids` write that links a projection row back to the events
  // that produced it. Preserving those reads unchanged is the point of the
  // migration rather than an incidental effect: its own postconditions RAISE if
  // any of the four lane labels is missing from the replacement body, so a
  // future edit that dropped the memory_events reads could not apply. It names
  // memory_domain_events nowhere — the §17 command kernel is untouched.
  "migrations/2963_memory_projector_place_lane_union.sql",
  // The behavioural proof for the above, against a real PostgreSQL. It names
  // public.memory_events for exactly one reason: 2963's PLACE-lane fix must not
  // be allowed to become a silent regression of the other three lanes, so the
  // suite asserts that episodic, semantic and social are all still non-empty in
  // the same run that shows `place` becoming non-empty. That assertion IS a
  // read of the projection family's log, and it is the case that would catch a
  // PLACE-only body. PROJECTION-side; names memory_domain_events nowhere.
  "test/db/memoryProjectorPlaceLane.db.test.ts",
  // The contract suite for 2320, classified with the migration it proves.
  // PROJECTION-side for the same reason 2320 is: it asserts that the widened
  // erase_memory_for_user still purges the three tables it purged before,
  // public.memory_events among them, so the account-deletion cascade cannot be
  // narrowed by the widening. Its fixture evidence row also names memory_events
  // as a source_table, which is what the spine records provenance ABOUT. It
  // names memory_domain_events nowhere — the §17 command kernel is untouched.
  "test/memoryEpisodeContract.test.ts",
  // ADDED 2026-09-26 by the Sensing integration owner, for S112's memory stage.
  // 3314 adds claim_refs to memory_projections and replaces the projection
  // family's own project_user_memory_with_retraction (2195's body plus one
  // predicate). It names public.memory_events for exactly one reason: its last
  // postcondition RAISES if memory_events gained a claim_refs column, so the
  // lineage stays on the owner's projection and never widens the event log.
  // PROJECTION-side; names memory_domain_events nowhere.
  "migrations/3314_memory_projection_claim_refs.sql",
  // 3314's behavioural proof against a real PostgreSQL. It names
  // public.memory_events only in its cleanup, deleting its own seeded user's
  // rows so the account-deletion case starts from a known state.
  // PROJECTION-side; names memory_domain_events nowhere.
  "test/db/sessionMemoryLineage.db.test.ts",
  // ADDED 2026-10-03 by the 2490/3503 client-privilege lane, for 3504.
  // 3504 revokes the anon/authenticated table grants on 53 service-role-only
  // tables and names public.memory_events in exactly one place: the header
  // section listing the ten tables it deliberately does NOT touch. The four
  // memory_* tables are held out because lane 2333 already revokes the client
  // roles there AND narrows service_role on purpose with exact-match
  // postconditions, so re-deriving it in 3504 would make whichever migration
  // ran last the winner. The reference is therefore a statement that 3504
  // leaves the projection family's log alone, and its database test asserts
  // exactly that: CT9 compares the ACL of each excluded table before and after
  // the body and requires byte equality. PROJECTION-side; neither file names
  // memory_domain_events, and neither reads, writes or alters either table.
  "migrations/3504_client_table_privilege_boundary.sql",
  // 3504's behavioural proof. It names public.memory_events only in the
  // EXCLUDED array it feeds to CT9, for the reason above.
  "test/db/clientTablePrivileges.db.test.ts",
  "lib/deletionDispositions.ts",
  "lib/memoryProjectionScheduler.ts",
  "services/accountDeletion/AccountDeletionService.ts",
  "test/memoryLifecycleLive.test.ts",
  "test/memoryProjectionLifecycleLive.test.ts",
  "test/liveFixtureEmails.test.ts",
  "test/migrationDeployability.test.ts", "migrations/3903_project_user_memory_block_check_of_record.sql", "test/sqlBlockChecksOfRecordMigrations.test.ts", // 3903 replaces project_user_memory, which inserts into memory_events; its test builds that log as a fixture
]);

/** Files that touch the COMMAND kernel's log. */
const KERNEL_SIDE = new Set([ "migrations/4399_client_database_access.sql" /* closes every client right on it; reads and writes no row */, "scripts/lib/clientGrantsClosedBy4399.ts" /* the list of old grants 4399 removed */, "test/db/memoryFieldConflicts.db.test.ts" /* independent-session proof of the existing command event/receipt transaction */, "test/memoryFromOwnMedia.pglite.test.ts" /* builds the command kernel log, memory_domain_events, as its fixture */, "migrations/3990_memory_snapshots.sql", "migrations/3992_memory_import_batches.sql", "migrations/3993_owner_resurfacing_policy.sql", "test/MemorySnapshot.pglite.test.ts", "test/memoryImportBatches.pglite.test.ts", "test/memoryImportBatches.postgres.test.ts", "test/resurfacingPolicyCommand.test.ts", "test/resurfacingPolicy.native.test.ts", "test/memoryTimeCorrection.test.ts",
  // 4036's source-origin proof asserts the canonical command event and receipt;
  // it does not use the projection family's memory_events log.
  "test/db/memoryCandidateOrigin.db.test.ts",
  // The interrupted-deletion suite inserts one kernel event only because a command
  // receipt must reference it: the receipt names a photo that was taken out of a
  // memory again. It never names the projection family's log.
  "test/db/accountDeletionInterruption.db.test.ts",
  // 4007's native proof creates and asserts the COMMAND kernel event log for
  // post-reference destinations; it never reads the projection family's log.
  "test/postDestinations.native.test.ts",
  "migrations/2711_memory_kernel_execute.sql", "migrations/3911_memory_kernel_create_participants_and_canonical_fields.sql" /* 2711's function re-created with the create's participants and canonical fields (census-highlights-memories §CB) */,
  // Both revisions of memory_kernel_execute append to the command event log.
  "migrations/3912_memory_kernel_item_visibility_and_moderation_restore.sql",
  "migrations/3913_memory_kernel_tag_block_gate.sql",
  "lib/memoryOutbox.ts",
  "test/memoryCommandKernelFake.ts",
  "test/memoryCommandRoutes.test.ts",
  "test/db/memoryCaptureUpload.db.test.ts", // current source-post commands prove event/receipt rollback
  "test/db/postcardCanonicalLifecycle.db.test.ts", // shared Memory item writer: verifies kernel event atomicity and rollback, not the projection log
  "test/memoryOutbox.test.ts",
  // ADDED 2026-09-15 by the HIGHLIGHTS & MEMORIES lane. This suite asserts that
  // the §3 storage spine is DEPLOYED, reading the committed production snapshot
  // rather than a census sentence, and it names `memory_domain_events`,
  // `memory_command_receipts` and `memory_event_outbox` -- all three of them
  // 2710's, all three KERNEL-side. It names `memory_events` NOWHERE, which is
  // the whole content of this classification: the projection family's log is
  // not part of the §17 command spine and a suite that measured it would be
  // measuring a different deployment.
  "test/highlightsMemoriesDeployedStorage.test.ts",
  // ADDED 2026-09-22 by the INTEGRATING lane, because this check went red on the
  // merged branch and its message is a request, not a complaint: "which of the
  // two memory event logs does this file touch" must have a WRITTEN answer.
  //
  // MEASURED, not inferred from the names. 2993 names `memory_domain_events` 34
  // times and the string `memory_events` ZERO times; the suite names it 18 times
  // and `memory_events` zero. Both also name the kernel's three siblings —
  // `memory_event_outbox`, `memory_command_receipts`, `memory_command_audit` —
  // and neither reaches the projection family's log at all.
  //
  // 2993 is the §17 command boundary: it adds `highlight_id` to all four kernel
  // tables, drops `memory_domain_events.memory_id`'s NOT NULL and constrains the
  // pair with `CHECK (num_nonnulls(memory_id, highlight_id) = 1)` — in that order,
  // so the table is never weaker than it was — and creates
  // `highlight_kernel_execute`. That is the kernel's log and nothing else's.
  //
  // The suite is its contract: it drives PIN/UNPIN/HIDE through the kernel fake
  // and asserts all four §17 artifacts land in one transaction. A file that
  // proved the same thing about `memory_events` would be proving it about the
  // account-deletion cascade's table, which is the exact confusion this whole
  // module exists to make impossible.
  "migrations/2993_highlight_command_boundary.sql",
  // 3001 CREATE OR REPLACEs 2993's `highlight_kernel_execute` to admit
  // UNHIDE_HIGHLIGHT, so it carries 2993's body and therefore 2993's table
  // choices. Counted the same way 2993 was: it names `memory_domain_events`
  // and never `memory_events`, which is the distinction this guard exists to
  // keep — the §17 command kernel writes the former, the projection family
  // writes the latter, and 2710 nearly conflated them.
  "migrations/3001_highlight_kernel_admits_unhide.sql", "migrations/3676_memory_graph_kernel.sql", // 3676: MERGE_MEMORY / SPLIT_MEMORY write the §17 kernel's memory_domain_events (and never memory_events), the 2711 shape; on this line so no cited line moves
  "test/highlightCommandBoundary.test.ts", "migrations/3677_highlight_lifecycle_events.sql", "test/highlightLifecycleEvents.test.ts", "scripts/lib/postconditionAmendments.ts", // 3677 (census H155-H157): CREATE_HIGHLIGHT and the clock write the §17 kernel's memory_domain_events, never memory_events; the suite drives them through the kernel fake. On this line so no cited line moves. "scripts/lib/postconditionAmendments.ts" (2026-10-14, lane beta-certify): certify's declaration that 2993 added the kernel's second memory_domain_events policy (2710's "exactly 1 policy" statement); it names the §17 kernel's table only, never memory_events, and reads or writes neither
  // REMOVED 2026-09-15, and the removal is the point rather than tidying.
  // "test/productionDriftExtraction.test.ts" was listed here because it asserted
  // that the production-drift ratchet does NOT excuse the kernel's tables, on
  // the stated ground that "they have no recorded production apply, and an
  // excuse for them would mean the drift check had stopped requiring one".
  // That ground expired: 2710, 2711, 2720-2724 and 2730 WERE applied to
  // production on 2026-09-15, so the kernel's tables are now simply PRESENT in
  // the snapshot and the case would have passed for the wrong reason. Its list
  // was rewritten to name migrations that genuinely still have no production
  // apply, and it no longer references either memory event log -- so this entry
  // became a classification of a file that does not need one, which is exactly
  // what this checker refuses to let rot.
  // ADDED 2026-10-14 by B58 lane MEM-ACL (census-highlights-memories §BJ). The
  // suite names `memory_domain_events` in M3 and M4 only: a client query on the
  // §17 kernel's log now fails closed, because the log's one policy (2710's
  // memory_domain_events_owner_select) reads public.memories as the invoking
  // role and 3813 revoked every client privilege on memories. It never names
  // the projection family's `memory_events`.
  "test/db/memoriesClientBoundary.db.test.ts",
]);

/**
 * Allowed to name BOTH. 2710 creates the kernel table and its header explains,
 * at length, why it is not called memory_events -- that explanation is the
 * point and must survive. The ownership record and this checker necessarily
 * name both as data.
 */
const BOTH_ALLOWED = new Set([ "test/MemorySnapshotLockFixture.ts",
  "migrations/2710_memory_command_kernel_tables.sql",
  "lib/memoryTableOwnership.ts",
  "scripts/checkMemoryTableOwnership.ts",
  // A list of every column whose name could mean a stored file, each with the reason
  // why account deletion does not read it. Both logs have such a column. The list is
  // compared with the catalog; nothing in it reads or writes either table.
  "test/helpers/accountFileColumns.ts",
  // The same for every column that can keep a person's id. It reads and writes no table.
  "lib/deletion/leftoverIds.ts",
  // What is proposed for each table when an account is deleted, and the file that is
  // written from it. Each log has its own line with its own steps, and none of them is
  // carried out before the owner said yes to that group.
  "lib/deletion/proposals/usage.ts",
  "migrations/4420_account_table_rulings.sql",
  // The same list again with one table changed, and what takes that back.
  "test/db/proposals/account_table_rulings_suggested_place.sql",
  "test/db/proposals/account_table_rulings_suggested_place.rollback.sql",
  // The guard registry's `responsibility` string states what this check is FOR,
  // which cannot be said without naming both logs. It is a description, not a
  // reference: nothing in that file reads or writes either table. Caught by
  // this check on its own registration, which is the correct answer -- a string
  // is not a comment, and the strip-comments pass rightly left it alone.
  "scripts/guardRegistry.ts",
  // The production-drift ratchet. Its memory_domain_events entry has to explain
  // WHY that table is not called memory_events -- production already holds a
  // different table under that name, and CREATE TABLE IF NOT EXISTS would have
  // skipped SILENTLY against it. Splitting the note in two would leave the
  // ratchet stating a rename with the reason for it removed, which is the one
  // sentence a future reader most needs. Same judgement as 2710's header.
  "scripts/checkProductionDrift.ts",
  // ADDED 2026-10-06 by lane T2 (census-telegraph §45f; live-DB tier on #628).
  // Telegraph's §29 tripwire, "no automatic Memory creation from private
  // conversation history". It reads and writes NEITHER log: it is a closed
  // vocabulary, MEMORY_CREATION_TABLES, of every table a conversation must not
  // create rows in, and both logs are on it for different, real reasons, each
  // used by its SQL detector (sqlCrossesBoundary):
  //   - the projection family's log is appended to by trigger functions
  //     (2184, 2186, 2193, 2963), so a trigger on `messages` doing the same is
  //     the automatic conversation→Memory path §29 forbids;
  //   - the kernel's log is appended to by memory_kernel_execute (2711), so a
  //     migration reading `messages` and appending there is the same violation
  //     through the §17 kernel.
  // Naming only one would leave the other door unwatched, so this is the
  // guardRegistry.ts case — two logs named as data, kept distinct, touched by
  // nobody — not a file that confuses them. Pinned by
  // test/telegraphConversationMemoryBoundary.test.ts ("every memory event log a
  // migration appends to is on the closed list"), which goes red if either is
  // dropped.
  "domain/telegraph/policies/conversationMemoryBoundary.ts", "scripts/rlsDispositions.ts", // The second: one entry per public table with its row level security class, so both logs are in it. It reads and writes neither.
]);

/** The migrations that belong to the kernel; no object in them may say memory_events_*. */
const KERNEL_MIGRATIONS = [
  "migrations/2710_memory_command_kernel_tables.sql",
  "migrations/2711_memory_kernel_execute.sql", "migrations/3911_memory_kernel_create_participants_and_canonical_fields.sql",
];

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (name.endsWith(".ts") || name.endsWith(".sql")) out.push(p);
  }
  return out;
}

const problems: string[] = [];
let legacyFiles = 0;
let kernelFiles = 0;
let bothFiles = 0;
let scanned = 0;

for (const abs of walk(SRC)) {
  const rel = relative(SRC, abs).replace(/\\/g, "/");
  const raw = readFileSync(abs, "utf8");
  // TypeScript is comment-stripped; SQL is not, because a SQL comment naming a
  // table is exactly the case 2710's header represents and it must be seen.
  const text = abs.endsWith(".ts") ? stripComments(raw) : raw;
  const hasKernel = /\bmemory_domain_events\b/.test(text);
  // The legacy name, NOT counting the kernel one that contains no such boundary.
  const hasLegacy = /\bmemory_events\b/.test(text);
  if (!hasKernel && !hasLegacy) continue;
  scanned++;

  if (hasKernel && hasLegacy) {
    bothFiles++;
    if (!BOTH_ALLOWED.has(rel)) {
      problems.push(
        `::error::${rel} names BOTH public.memory_events and public.memory_domain_events. Those are two different logs — ` +
          `the projection family's (live, read by the deletion cascade) and the §17 command kernel's (not applied). A file ` +
          `that touches both is the shape the 2710 collision came from. Split it, or add it to BOTH_ALLOWED with a reason.`,
      );
    }
    continue;
  }

  if (hasKernel) {
    kernelFiles++;
    if (!KERNEL_SIDE.has(rel)) {
      problems.push(
        `::error::${rel} names public.memory_domain_events but is not classified in KERNEL_SIDE. Add it deliberately — ` +
          `"which of the two memory event logs does this file touch" must have a written answer, not an inferred one.`,
      );
    }
    // Rule 4: one canonical writer in application code.
    const isApp = !rel.startsWith("test/") && !rel.startsWith("migrations/") && !rel.startsWith("scripts/");
    if (isApp && rel !== relative("src", MEMORY_DOMAIN_EVENTS_CANONICAL_WRITER).replace(/\\/g, "/")) {
      problems.push(
        `::error::${rel} names public.memory_domain_events directly. Application code must go through ` +
          `${MEMORY_DOMAIN_EVENTS_CANONICAL_WRITER}. Spec §17 asks for a command boundary; a boundary any module may ` +
          `write around is not one, and scattered raw table strings are how the two logs get confused.`,
      );
    }
    continue;
  }

  legacyFiles++;
  if (!LEGACY_SIDE.has(rel)) {
    problems.push(
      `::error::${rel} names public.memory_events but is not classified in LEGACY_SIDE. That table is the projection ` +
        `family's log and the account-deletion cascade reads it — a new reference to it needs a deliberate entry, not a default.`,
    );
  }
}

// Rule 3: no kernel object may still be named memory_events_*.
for (const rel of KERNEL_MIGRATIONS) {
  const text = readFileSync(join(SRC, rel), "utf8");
  const stray = [...text.matchAll(/\b(?:idx_|trg_)?memory_events_[a-z_]+/g)].map((m) => m[0]);
  const unique = [...new Set(stray)];
  if (unique.length > 0) {
    problems.push(
      `::error::${rel} declares object(s) named ${unique.join(", ")} — a memory_events_* name on an object belonging to ` +
        `memory_domain_events. The table was renamed and these were not; that is the same ambiguity one level down, and it ` +
        `is how an index or trigger ends up attached to the wrong log.`,
    );
  }
}

// Staleness: a classification for a file that no longer names the table.
for (const [label, set] of [["LEGACY_SIDE", LEGACY_SIDE], ["KERNEL_SIDE", KERNEL_SIDE], ["BOTH_ALLOWED", BOTH_ALLOWED]] as const) {
  for (const rel of set) {
    let text: string;
    try { text = readFileSync(join(SRC, rel), "utf8"); } catch {
      problems.push(`::error::${label} names ${rel}, which does not exist. Delete the entry.`);
      continue;
    }
    if (!/\bmemory_events\b|\bmemory_domain_events\b/.test(text)) {
      problems.push(`::error::${label} names ${rel}, which no longer references either table. Delete the entry.`);
    }
  }
}

if (legacyFiles < MIN_LEGACY_FILES) problems.push(`::error::found ${legacyFiles} legacy-side file(s), expected at least ${MIN_LEGACY_FILES} — this check did not find the projection family.`);
if (kernelFiles < MIN_KERNEL_FILES) problems.push(`::error::found ${kernelFiles} kernel-side file(s), expected at least ${MIN_KERNEL_FILES} — this check did not find the command kernel.`);

for (const p of problems) console.error(p);

console.log(
  `\nNOTE: ${scanned} file(s) reference a memory event log — ${legacyFiles} the projection family's ` +
    `public.memory_events, ${kernelFiles} the §17 command kernel's public.memory_domain_events, ${bothFiles} both ` +
    `(allowed, with a reason). ${MEMORY_TABLE_OWNERSHIP.length} memory_* tables carry a written owner in ` +
    `lib/memoryTableOwnership.ts; ${MEMORY_TABLE_OWNERSHIP.filter((o) => o.liveInProduction).length} of them are live in ` +
    `production and ${MEMORY_TABLE_OWNERSHIP.filter((o) => !o.liveInProduction).length} are provided by migrations that ` +
    `are written and NOT APPLIED.`,
);
console.log(
  `NOTE: DOES NOT COVER — (1) the live database; the production enumeration in lib/memoryTableOwnership.ts is dated, ` +
    `not guaranteed; (2) whether a classified file uses its table CORRECTLY, only that somebody decided which side it is ` +
    `on; (3) SQL comments count as references, which is deliberate — 2710's header explains the rename and that ` +
    `explanation is the thing worth keeping.`,
);

if (problems.length > 0) {
  console.error(`\n${problems.length} problem(s) found.`);
  process.exit(1);
}
console.log("\ncheck:memory-table-ownership PASSED");
