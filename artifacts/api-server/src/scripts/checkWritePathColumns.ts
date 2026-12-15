/**
 * Write-path + read-path column drift check
 *
 * Extracts every column written by `.insert()` / `.upsert()` / `.update()`
 * calls AND every column read by string-literal `.select("col_a, col_b")`
 * lists in src/routes and src/services (via the TypeScript AST — not regex,
 * so chained calls and multi-line payloads are handled correctly) and diffs
 * the referenced columns against the LIVE Supabase schema through the
 * Supabase Management API.
 *
 * The read side matters just as much as the write side: a missing column in
 * a select list fails the WHOLE query (PGRST100) and breaks reads silently.
 *
 * This is the maintained version of the ad-hoc task-1925 wizard-write-path
 * audit (2026-07-20), which found three live drifts (posts filter columns,
 * rent_buddy_bookings.country_code, rent_buddy_policy_flags.updated_at)
 * using a greedy perl extraction that bled across chained calls.  Running
 * this script catches the whole failure class: any route that starts
 * writing a column before its migration is applied live.
 *
 * What counts as a write site:
 *   - a call chain that contains `.from("<string literal>")` followed
 *     (anywhere later in the chain) by `.insert(...)`, `.upsert(...)` or
 *     `.update(...)`
 *   - payload columns are collected from object-literal arguments, arrays
 *     of object literals, and (one level deep) same-file `const x = {...}`
 *     variables passed by identifier
 *
 * What counts as a read site:
 *   - a call chain that contains `.from("<string literal>")` followed by
 *     `.select("<string literal>")`
 *   - the select list is parsed PostgREST-style: aliases (`alias:col`),
 *     casts (`col::text`), JSON paths (`col->x`, `col->>x`) all resolve to
 *     the base column; `*`, `count`, and embedded resources
 *     (`rel(...)`, including `rel!hint(...)`) are skipped — embedded
 *     resources reference OTHER tables and are out of scope here
 *
 * Skipped-but-TRACKED (the blind spot must not grow silently):
 *   - dynamic table names (`.from(tableVar)`)
 *   - payloads that cannot be statically resolved (function results,
 *     imported values, spreads — spread keys that ARE statically visible
 *     are still collected)
 *   - non-literal select lists (template strings with substitutions,
 *     variables)
 *   Every such site is counted against UNRESOLVED_ALLOWLIST below, keyed by
 *   `file|method|reason` (line numbers churn, so counts per key are used).
 *   A NEW unresolvable site — a new key, or more sites under an existing
 *   key — turns the check red: either rewrite the site so it is statically
 *   resolvable, or consciously bump the allowlist entry.
 *
 * Usage (from artifacts/api-server):
 *   pnpm run check:write-path-columns          # diff against live schema
 *   pnpm run check:write-path-columns -- --verbose
 *   pnpm run check:write-path-columns -- --print-unresolved-allowlist
 *       # emit the UNRESOLVED_ALLOWLIST block matching the current tree
 *
 * Exit code 0 → every extracted column exists live (or is allowlisted)
 * Exit code 1 → at least one written column is missing from the live schema
 * Exit code 2 → environment / API error
 */

// ── THE ALLOWLIST ASSERTION, IN THE EXECUTION PATH ───────────────────────────
//
// FIRST import, deliberately: ES modules evaluate their imports in source
// order, before the importing module's own body, so this runs before anything
// else in this file. It asserts the project this process is pointed at and
// exits 2 — this script's own "environment / API error" code — if it cannot
// establish it.
//
// It is not a workflow step, so no YAML edit can skip it. This script is
// reached from live-db.yml's api-server-check-all job via check:all ->
// scripts/run-all-checks.sh; deleting the `Preflight — Supabase target must be
// the sanctioned CI project` step from that job, disabling it with `if:`,
// moving it after the install step, or adding a brand-new job in a brand-new
// workflow file all still land here, because this process cannot start
// without it.
//
// This is the READ-ONLY front door, not src/lib/ciSupabaseGuard.mjs. In CI it
// behaves identically — the sanctioned CI project, or exit 2. Outside CI, and
// only outside CI, it additionally permits a read-only audit of the declared
// production project when the operator asks for it by name:
//
//   PORTAVA_PROD_READ_ONLY_AUDIT='read-only-audit-against-production'
//
// This script qualifies despite its name. `WRITE_METHODS` and the "write
// sites" it talks about are things it finds in the TYPESCRIPT AST of
// src/routes and src/services — it reads insert/upsert/update call sites out
// of source files on disk. It performs none of them. Its only contact with the
// database is three SELECTs: information_schema.columns, pg_class, and the
// one-row `select handle, is_official from profiles where handle = 'portava'`
// smoke test. If it ever gains a write, move it back to
// src/lib/ciSupabaseGuard.mjs and drop it from the read-only list in
// scripts/check-guard-coverage.mjs, which enforces that list on every run.
//
// See src/lib/ciProdReadOnlyAuditGuard.mjs and docs/ci/README.md.
import "../lib/ciProdReadOnlyAuditGuard.mjs";

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { extractSchemaReferences } from "./lib/schemaReferenceExtract.js";

const __dir = dirname(fileURLToPath(import.meta.url));
const API_ROOT = resolve(__dir, "../..");
const SCAN_DIRS = [resolve(__dir, "../routes"), resolve(__dir, "../services"), resolve(__dir, "../domain"), resolve(__dir, "../server"),
  // census-discovery §70 moved every per-type search read out of routes/discoverySearch.ts into this
  // lib/ file. Named here, alone, so those read sites stay under the live-column check they were under
  // in routes/; lib/ as a whole is not scanned by this check and is not widened by this line.
  resolve(__dir, "../lib/inputAssistance/searchCandidates.ts")];
const VERBOSE = process.argv.includes("--verbose");
const PRINT_UNRESOLVED_ALLOWLIST = process.argv.includes(
  "--print-unresolved-allowlist",
);

// ── Allowlist ─────────────────────────────────────────────────────────────────
//
// "table.column" pairs that are known-good despite not existing in the live
// public schema (or that are intentionally written pre-migration).  Keep this
// list SHORT and annotated — every entry is a hole in the check.
const ALLOWLIST = new Set<string>([
  // Add entries here only for columns that are intentionally written
  // pre-migration and have not yet been applied to the live schema.
  // Remove each entry immediately after the corresponding migration is verified.
  //
  // memory_feedback.corrected_value — added by 2213_memory_passport_controls.sql
  // for the §12 "Correct" control (records the value the user says is right
  // alongside a kind='incorrect' signal). Written by the passport/remembers
  // correct route; remove this entry once 2213 is applied to the live schema.
  "memory_feedback.corrected_value",
  //
  // intel_state_snapshots.{confidence_components, algorithm_version,
  // input_claim_versions, conflict_state} — added by
  // 2273_intel_replayable_projection.sql (IG unit I1, Table-17 lineage) and
  // written by lib/intelProjection.projectAndStore. Applied to the CI project
  // on merge to main; remove these four entries once that apply is certified.
  "intel_state_snapshots.confidence_components",
  "intel_state_snapshots.algorithm_version",
  "intel_state_snapshots.input_claim_versions",
  "intel_state_snapshots.conflict_state",
  //
  // intel_claims.{observation_id, source_label, lineage} — added by
  // 2274_intel_claim_observation_model.sql (IG unit I1, Table 5) and written by
  // IntelCaptureService.proposeClaim. Applied to the CI project on merge to
  // main; remove these three entries once that apply is certified.
  "intel_claims.observation_id",
  "intel_claims.source_label",
  "intel_claims.lineage",
  //
  // trip_reservations.cancelled_at (2784) and trip_crew_location_sessions
  // .subgroup_id (2780) — Trips §41 batch. Written by routes/tripReservations
  // DELETE (cancel, not erase) and read by TripCrewLocationService.getCrewMap,
  // both only under trip_operational_projections_enabled, whose prerequisite
  // probe covers the column. This branch is not on main and live-db.yml
  // applies only from main; remove once that apply is certified.
  "trip_reservations.cancelled_at",
  "trip_crew_location_sessions.subgroup_id",
  //
  // safe_return_sessions.subgroup_id (2794) — Trips §52: a Safe Return attached
  // to a subgroup execution context (§17.4). Written by SafeReturnService.
  // createSession only when the caller names a subgroup, which the route
  // verifies against trip_subgroups (2780, itself pending apply). Remove once
  // 2794 is applied to the live schema.
  "safe_return_sessions.subgroup_id",
  //
  // Trips §43 (2783 — goal scope): trip_goals.scope / .weight are read by
  // TripOpportunityProjection (goals served by an experience) under
  // trip_operational_projections_enabled. Absent from portava-ci until this
  // branch reaches main. Remove once 2783 is applied there.
  "trip_goals.scope",
  "trip_goals.weight",
  //
  // Telegraph §12–§22 (2810 — the message kernel): messages.lifecycle_state is
  // written by server/telegraph/commandRoute's typed door, which is the ONLY
  // writer, and it is behind a flag seeded FALSE. Absent from portava-ci until
  // this branch reaches main. It is also carried by
  // checkMissingLiveColumns' allowlist, which reads the live schema from the
  // other direction — both entries come out together when 2810's apply is
  // certified, and leaving one behind is the mistake to watch for.
  "messages.lifecycle_state",
  //
  // trip_crew_location_sessions.purpose (3753 — census-telegraph §84, purpose
  // binding). Written by TripCrewLiveShareService.startLiveShare, which falls
  // back to the pre-3753 row when the column is absent (42703/PGRST204 naming
  // `purpose`); read only through lib/locationSharePurpose, which treats an
  // absent column as "every row is legacy". Also carried by
  // checkMissingLiveColumns' allowlist; remove both once 3753's apply is certified.
  "trip_crew_location_sessions.purpose",
]);

// Tables that are not real live relations and should be skipped entirely
// (e.g. test doubles or tables owned by another system).
const SKIP_TABLES = new Set<string>([
  // Add entries here only for tables whose migration is intentionally pending
  // live application. Remove immediately after verification.
  //
  // intel_state_snapshot_versions — created by 2273_intel_replayable_projection.sql
  // (IG unit I1). Written by lib/intelProjection, read by lib/intelReplay.
  // Remove once 2273 is applied to the live schema.
  "intel_state_snapshot_versions",
  //
  // Trips §41 batch, 2780/2781/2784 — absent from portava-ci until this branch
  // reaches main (live-db.yml applies only from main). Every site behind
  // trip_operational_projections_enabled: TripDecisionLedger.persistTripDecision
  // / readTripDecisionFrom (trip_decisions), TripCloseoutService §20.2
  // dissolve (trip_subgroups), TripCrewLocationService subgroup-scoped shares
  // (trip_subgroup_members), GET .../reservations/:id/history
  // (trip_reservation_events). Remove once the apply is certified.
  "trip_decisions",
  "trip_subgroups",
  "trip_subgroup_members",
  "trip_reservation_events",
  //
  // Trips §41–§45, 2782 (transport segments) and 2785 (disruptions) — the same
  // pending-apply state as the four above. Every read sits behind
  // trip_operational_projections_enabled: TripHealthProjection (trip_disruptions,
  // §17.2), TripTodayProjection / TripImpactState / server/trips/readRoutes/tripMapProjection
  // (trip_transport_segments, §8.4 triggers, §9.4 impact, §14.1 logistics).
  "trip_disruptions",
  // Trips §47, 2793 — trip_transport_policies, written by PUT /trips/:tripId/transport-policy
  // under trip_operational_projections_enabled; absent from portava-ci until this branch
  // reaches main. Remove once 2793 is applied to the live schema.
  "trip_transport_policies",
  "trip_transport_segments",
  // Trips §52, 2794 — meeting checkpoints, written only by the kernel; read by
  // routes/tripMeetingCheckpoints, health, the map and the offline bundle under
  // trip_operational_projections_enabled. Absent from portava-ci until this
  // branch reaches main. Remove once 2794 is applied to the live schema.
  "trip_meeting_checkpoints",
  "trip_meeting_checkpoint_participants",
  //
  // Telegraph §12–§22, 2811 (message_reactions) and 2812
  // (telegraph_report_evidence) — the same pending-apply state, and the same
  // rule: applying an unmerged branch's migrations to the shared CI database
  // would leave it ahead of main with no commit accounting for it.
  // message_reactions is written only by server/telegraph/commandRoute's
  // typed door; telegraph_report_evidence only by services/telegraphReportEvidence
  // at report time. Both sit behind flags seeded FALSE, so neither is reachable
  // on any deployment today — which is also why T283/T284 read W and not C.
  // Remove each once its apply is certified in docs/migrations.md.
  "message_reactions",
  "telegraph_report_evidence",
]);

// ── Unresolvable-site allowlist ───────────────────────────────────────────────
//
// Every write/read site the AST extraction CANNOT statically resolve is a
// blind spot where a phantom column can still sneak through.  Each is
// tracked here as `file|method|reason` → expected count (line numbers churn
// too much to key on).  If a NEW unresolvable site appears — a new key, or
// more sites under an existing key — the check FAILS: rewrite the site so
// the payload/select list is statically resolvable, or consciously bump the
// entry here.  If a count DROPS, the check also fails so the entry gets
// trimmed (keeping the ledger honest).
//
// Regenerate the whole block with:
//   pnpm run check:write-path-columns -- --print-unresolved-allowlist
//
// Burn this list down — every entry is a hole in the check.
//
// 2026-09-15: twenty-two entries LEFT this list at once, and none of them by
// being excused. `resolvePayload` in lib/schemaReferenceExtract.ts learned to
// read a `.map(cb)` / `.flatMap(cb)` callback's returned object literal, which
// is how every batch writer in this tree builds its rows: the array is
// variable-length so it can never BE a literal, but the row SHAPE always is,
// and the columns a batch insert writes are exactly that shape's keys. 31 more
// write/read sites are now checked against the live schema, and the entries
// that described them as unreadable were deleted because they stopped being
// true — not trimmed to make a count line up. The extension is pinned by
// src/test/schemaReferenceMapPayloads.test.ts.
const UNRESOLVED_ALLOWLIST = new Map<string, number>([
  // ── Telegraph §1–§11 and §12–§22: the typed-envelope shape ────────────────
  // These lanes route every write through a validated envelope, so the payload
  // handed to supabase is a NAME (`validated.payload`, `row`, `patch`) rather
  // than an object literal, and the select lists are built from exported column
  // constants rather than written inline. That is the same construction the
  // Trips kernel uses and it is the reason the extractor cannot see them — the
  // trade is deliberate: a literal at every call site is resolvable here and
  // duplicates the schema at a dozen sites instead of naming it once.
  //
  // WHAT THIS COSTS, stated rather than waved at: each of these is a blind spot
  // where a phantom column could reach the database unseen by THIS check. What
  // still covers them is the zod schema the envelope validates against, the
  // migration's own postconditions, and check:missing-live-columns reading the
  // live schema from the other direction.
  ["src/domain/telegraph/policies/conversationCapabilityPolicy.ts|select|select list not statically resolvable", 1],
  ["src/routes/messaging.ts|insert|payload partially resolvable", 1],
  ["src/routes/telegraphCoordination.ts|select|select list not statically resolvable", 2],
  ["src/routes/telegraphKinds.ts|select|select list not statically resolvable", 1],
  ["src/routes/telegraphLifecycle.ts|select|select list not statically resolvable", 1],
  ["src/routes/telegraphMemory.ts|insert|payload not statically resolvable", 1],
  ["src/routes/telegraphMemory.ts|select|select list not statically resolvable", 2], ["src/services/telegraph/inboxReads.ts|select|dynamic table name", 1], ["src/services/telegraph/inboxReads.ts|select|select list not statically resolvable", 3], // inboxReads (TELEGRAPH lane 2026-10-03): bounded/chunked/paged readers whose table+columns are their callers' literals in routes/messaging.ts ('thread_id, sender_id, created_at', 'user_id, thread_id', PROFILE_PUBLIC); one line so cited lines below hold
  // #764 (2026-10-20), the same two shapes as the entries above, owner-approved:
  //   contextKernel.ts — `.select(membershipSelect("user_id, left_at", boundOn))`
  //     on message_thread_members, the helper conversationCapabilityPolicy.ts
  //     uses above. It returns exactly "user_id, left_at" or "user_id, left_at,
  //     visible_from_at" (groupChatHistoryBound.ts VISIBLE_FROM_COLUMN), and BOTH
  //     strings are selected as literals on that table in scanned routes and
  //     services, so every column it can send is checked live on every run.
  //   conversationSnapshots.ts — readTail's `.select(input.columns)` on messages.
  //     Its one caller, routes/telegraphCoordination.ts readSessionRowsSnapshotAware,
  //     passes COORD_COLUMNS, a same-file literal that file also selects directly
  //     (five sites), so those columns are checked there. A NEW caller with a new
  //     list would not be — the cost of a reader that takes its projection.
  ["src/services/telegraph/contextKernel.ts|select|select list not statically resolvable", 1],
  ["src/services/telegraph/conversationSnapshots.ts|select|select list not statically resolvable", 1],
  // ── Creator ledger: the row MAPPERS (07 §2 / 09 §7.2) ────────────────────
  // `services/creators/CreatorAttributionService.ts` hands supabase a NAME at
  // two sites, because both payloads come from mappers in
  // `lib/creatorLedgerRows.ts`:
  //
  //     const row  = { ...toCreatorAttributionRow(model.attribution), idempotency_key, recommendation_id };
  //     const rows = built.entries.map((e) => toCreatorEarningEntryRow(e, id));
  //     (census-discovery §52 moved the third, the hold's `{ ...toCreatorAttributionRow(held), supersedes_id }`,
  //     into 3387's audited creator_ledger_append; its "not statically resolvable" insert entry was trimmed.)
  //
  // Inlining the literal at each site duplicates an eighteen-column schema
  // three times instead of naming it once, and the third site would have to
  // restate all eighteen to add one key. The mapper stays.
  //
  // WHAT THIS COSTS, and what covers it — unlike the entries above, this blind
  // spot is not merely stated, it is COVERED, and the cover shipped in the same
  // change: `src/test/creatorLedgerRowSchemaDrift.test.ts` reads both mappers'
  // returned keys statically and requires each to be a column 2920 / 2921
  // declares, plus `supersedes_id`, which the mapper does not produce and no
  // mapper-reading check would ever see. Three mutations (a phantom key in
  // either mapper, and 2920 renaming supersedes_id) all go red.
  //
  // That test is a MIGRATION check, not a live-schema one — strictly weaker
  // than what this script does. `check:missing-live-columns` reads the live
  // schema from the other direction and is what closes the remaining half.
  ["src/services/creators/CreatorAttributionService.ts|insert|payload partially resolvable", 1],
  ["src/services/creators/CreatorAttributionService.ts|upsert|payload not statically resolvable", 1],
  // ── Dynamic table names (adminGeocode — runtime table dispatch) ───────────
  ["src/routes/adminGeocode.ts|select|dynamic table name", 2],
  ["src/routes/adminGeocode.ts|update|dynamic table name", 2],
  ["src/routes/adminGeocode.ts|upsert|dynamic table name", 2],

  // ── select(BUDDY_PUBLIC_COLUMNS) — one constant, verified at its definition ─
  //
  // These sites pass the imported BUDDY_PUBLIC_COLUMNS constant rather than a
  // literal, and resolveSelectString follows an identifier only to a SAME-FILE
  // initializer, so it cannot see through the import.
  //
  // They are a weaker blind spot than most entries here. The risk this check
  // exists to catch is a select list naming a column that does not exist —
  // PostgREST then fails the WHOLE read with PGRST100 (exactly the
  // places.country bug). That risk is already covered for this string:
  // lib/buddyMapRead.ts defines BUDDY_PUBLIC_COLUMNS and calls
  // .select(BUDDY_PUBLIC_COLUMNS) in the same file, so it IS statically
  // resolved and column-checked there, on every run. These seven sites pass
  // the identical constant.
  //
  // The alternative was inlining the literal at each site, which would put
  // seven copies of the public-column allow-list back in the tree — the exact
  // drift that consolidating onto one constant removed, and a privacy drift
  // rather than a schema one. A verified-elsewhere blind spot beats that.
  //
  // THE EXCEPTION IS ONLY VALID WHILE THAT VERIFICATION EXISTS, and that is a
  // load-bearing, invisible condition: move the constant to a shared module, or
  // refactor buddyMapRead so it no longer selects through it in the same file,
  // and the live column check silently stops covering this string — leaving
  // these entries sitting here looking considered while the sites go genuinely
  // blind. So the condition is pinned executably in
  // src/test/buddyColumnsAllowlistJustification.test.ts, which fails if the
  // definition moves, if the initializer stops being a literal, if the
  // same-file select disappears, if these entries are removed, or if
  // resolveSelectString learns to follow imports (in which case these sites
  // resolve on their own and the entries should be DROPPED, not kept).
  //
  // If these ever stop passing that constant, the counts change and this
  // fails, which is the intended tripwire.
  ["src/routes/rentABuddy.ts|select|select list not statically resolvable", 4],
  ["src/routes/rentABuddyMarketplace.ts|select|select list not statically resolvable", 3],

  // ── select(LEGACY_REPORT_CLOSE_READ) — one constant, verified at a twin ─────
  //
  // #764 (2026-10-20), owner-approved. The four legacy report closes in
  // admin.ts (resolve, dismiss, the trip and event moderation closes) and the
  // one in adminMedia.ts read the row through the imported
  // lib/legacyReportClose.ts LEGACY_REPORT_CLOSE_READ, because the claim guard
  // and the undo in moveLegacyReport need exactly that row; one name, not five
  // copies of it. The import is why the extractor cannot see them, as with
  // BUDDY_PUBLIC_COLUMNS above.
  //
  // The risk is the same one — a phantom column failing the whole read — and
  // it is covered the same way, by a different arrangement: every one of the
  // constant's seven columns is also selected as a LITERAL on reports in
  // adminMedia.ts's two report-list reads, so each is checked live on every
  // run. Unlike buddyMapRead, legacyReportClose.ts does not select through its
  // own constant, so that cover is a coincidence of two lists, and it is
  // pinned in src/test/legacyReportClaimThenAudit.test.ts: a column added to
  // the constant and to no literal list turns it red.
  ["src/routes/admin.ts|select|select list not statically resolvable", 4],
  ["src/routes/adminMedia.ts|select|select list not statically resolvable", 1],

  // ── Insert/upsert payloads built at runtime ───────────────────────────────
  // FIVE sites, and the count moved from 2 to 5 without one new blind spot
  // being opened. Before this branch these five were split across TWO keys:
  //
  //   compass.ts|upsert|payload not statically resolvable   3   (728/1833/1904)
  //   compass.ts|upsert|payload partially resolvable        2   (2313/3132)
  //
  // The same-file row-builder case added to `resolvePayload` (see the
  // 2026-09-15 note above and the builder comment in
  // src/scripts/lib/schemaReferenceExtract.ts) taught the extractor to follow
  // `dedupeByRecommendationId(...)` and
  // `enrichUiBlocksWithRecommendationTokens(...)`, so the first three sites
  // stopped being fully unreadable and became PARTIALLY readable — they moved
  // into the second key. The 3-entry was deleted; this one was not bumped to
  // match, which is the whole of the failure this restores. Five sites before,
  // five sites now, and each is now at least partly visible where three of them
  // used to be invisible, so the table itself is checked where it was not.
  //
  // What is still blind, precisely: all five bottom out in rows accumulated by
  // `rows.push({...})` and returned through `rows.filter(cb)`
  // (dedupeByRecommendationId), or in a `{ ...parsed.data }` spread of a zod
  // output. The extractor models neither, so the COLUMNS of
  // compass_served_recommendations / compass_user_preferences / compass_settings
  // are unverified from these sites. Resolving `.filter(cb)` would not help —
  // it returns the shape of the array it filters, and that array is built by
  // pushes, which is the part nothing here reads.
  //
  //   739  feed-section registration      — dedupeByRecommendationId(...)
  //   1942 /compass/ask stream uiBlocks   — enrichUiBlocks...(...) -> dedupe...
  //   2013 /compass/ask uiBlocks          — enrichUiBlocks...(...) -> dedupe...
  //   2422 PATCH /compass/me/preferences  — { ...parsed.data, user_id }
  //   3241 PATCH /compass/settings        — upsertData built above the call
  ["src/routes/compass.ts|upsert|payload partially resolvable", 5],
  // ── DC-19's batch POST /rank-events (routes/rankEvents.ts) ────────────────
  //
  // This entry USED to read "the only one of that file's five that could not be
  // rewritten", and explained that a `.map` result is a call expression so there
  // is no literal form of "one row per element of a variable-length array".
  // The first half was a fair description of the site. The second was a
  // description of the EXTRACTOR, stated as if it were a property of the code,
  // and it stopped being true on 2026-09-15: resolvePayload now reads the map
  // callback's row literal. The site did not change; what could see it did.
  //
  // So the batch's two `insert(bare)` statements — the pre-2891 shape and its
  // retry — are now fully resolved and column-checked. What remains is the ONE
  // `insert(rows)`, where rows is `bare.map((r, idx) => ({ ...r, recommendation_id }))`:
  // `recommendation_id` is visible and checked, `...r` spreads a callback
  // PARAMETER, which no same-file lookup can reach. Hence `partially
  // resolvable`, not unresolvable — and the hidden half is `bare`, which the
  // two sites beside it check in full.
  ["src/routes/rankEvents.ts|insert|payload partially resolvable", 1],
  // Bumped 1 -> 2 on 2026-09-09: a second runtime-built insert payload.
  // Back to 1 on 2026-09-15: that second payload was the `.map` one, and it
  // resolves now. The survivor is the payload built by a helper call.
  ["src/routes/rentABuddy.ts|insert|payload not statically resolvable", 1],
  // 2 -> 1 on 2026-09-15: the map-built leg insert resolves now.
  ["src/routes/routePlan.ts|insert|payload not statically resolvable", 1],
  ["src/routes/telegraphChat.ts|update|payload not statically resolvable", 1],

  // ── Partially-resolvable payloads (static keys + dynamic spread/computed) ─
  ["src/routes/messaging.ts|update|payload partially resolvable", 1],
  ["src/routes/messaging.ts|upsert|payload partially resolvable", 1],
  ["src/routes/profile.ts|upsert|payload partially resolvable", 1],
  ["src/routes/rentABuddy.ts|update|payload partially resolvable", 1],
  ["src/routes/trust-admin.ts|update|payload partially resolvable", 1],
  ["src/services/notifications/NotificationPreferenceService.ts|upsert|payload partially resolvable", 1],
  ["src/services/rentBuddy/ReliabilityCounters.ts|update|payload partially resolvable", 1],

  // ── Dynamic table name (messaging — dispatches to per-channel tables) ─────
  ["src/routes/messaging.ts|select|dynamic table name", 1],
  // Recap parent is explicitly limited to the two canonical parent tables.
  ["src/routes/placeRecaps.ts|select|dynamic table name", 2],
  // ── Media v2 owner-count / rank helpers (landed unallowlisted in #297) ────
  //
  // Both are private helpers whose ONLY callers pass table-name string literals:
  //   MediaProjectionService.countOwned  <- "passport_postcards", "memories",
  //                                         "hidden_gems", "media_assets"
  //   MyWorldMemoryService.distinctUserRank <- "hidden_gem_contributions",
  //                                            "hidden_gem_visits"
  // They are allowlisted rather than rewritten because a rewrite would buy no
  // coverage here: countOwned selects "*", and distinctUserRank's select list is
  // a template string whose only substitution is the caller's own timeCol — so
  // even with a literal table name this checker would still have no static
  // column list to compare against the live schema. The blind spot is the
  // wildcard/dynamic SELECT, not the table identifier.
  //
  // These two sites are why `api-server · check:all` has been red on main since
  // #297; #312 merged through it. Cleared here so the branch can be judged on
  // its own checks.
  ["src/services/media/MediaProjectionService.ts|select|dynamic table name", 1],
  ["src/services/media/MyWorldMemoryService.ts|select|dynamic table name", 1],

  // ── Dynamic insert table name ─────────────────────────────────────────────
  // post_event_links is a new join table (migration 20260731_post_event_links.sql);
  // the insert uses `as any` cast to avoid database.types.ts drift until types regenerated.
  ["src/routes/postcards.ts|insert|dynamic table name", 2],

  // ── Partially-resolvable select lists (static prefix + dynamic suffix) ────
  //
  // These sites have at least one statically-known column set (now audited
  // against the live schema) but also a dynamic part that cannot be resolved
  // (e.g. `+ await stampOverlayCol(sc)` or `+ await artCol(sc)` inside an
  // embedded resource — embedded columns are skipped by parseSelectList so
  // artCol drift is harmless to the checker regardless).
  ["src/routes/mediaFeed.ts|select|payload partially resolvable", 3],
  // Master v2 (PR #832). mediaFeed's continuation recheck re-reads `posts` with
  // the SAME select list the first page used, handed in as a parameter so the two
  // cannot diverge; the list itself is one of the partially-resolvable feed lists
  // above. DiscoveryRankingService writes rank_events through one local insert()
  // that halves a refused batch and retries each half, so the payload is a name
  // (`row(items)` or a slice of it) and `row` is the single literal builder.
  ["src/routes/mediaFeed.ts|select|select list not statically resolvable", 1],
  ["src/services/ranking/DiscoveryRankingService.ts|insert|payload not statically resolvable", 1],
  ["src/routes/passport.ts|select|payload partially resolvable", 2],
  // 5 sites: POST_MEDIA_FEED_COLUMNS + await stampOverlayCol (×4) and
  // "id, media_type, …" + await stampOverlayCol (×1).  The stamp_overlay
  // column is additive — its presence in the DB is verified separately.
  // 2 additional sites use OWNER_POSTCARD_COLUMNS (partially resolved).
  //
  // The 4th POST_MEDIA_FEED_COLUMNS site is withPostMedia() (#3585), which
  // attaches post_media to the mutation and pending responses. It is the same
  // shape as the three feed reads beside it and unresolvable for the same
  // reason: the optional-column probes stampOverlayCol/feedVariantCol are
  // resolved at runtime because those columns may not exist yet in every
  // environment (0129 / 0208).
  //
  // Deliberately allowlisted rather than rewritten. Dropping the probes would
  // make the select statically resolvable, but it would also drop stamp_overlay
  // and feed_url from every mutation response — so editing a post would strip
  // its stamp overlay until the next refetch, which is a worse bug than the one
  // being fixed. This is the "cannot be made resolvable without losing
  // behaviour" case the list exists for, not an unexamined addition.
  ["src/routes/posts.ts|select|payload partially resolvable", 7],
  ["src/routes/pulse.ts|select|payload partially resolvable", 1],
  // rentABuddy: select lists that mix static columns with awaited sub-selects.
  // stamps: OWNER_STAMP_COLS / PUBLIC_STAMP_COLS prefix is now audited; the
  // stamp_definitions embedded resource + artCol suffix are skipped/dynamic.
  ["src/routes/stamps.ts|select|payload partially resolvable", 9],
  ["src/services/hiddenGems/HiddenGemService.ts|select|payload partially resolvable", 1],

  // ── Truly unresolvable select lists (dynamic variable / runtime value) ────
  // stamps.ts: one select via runtime `colSet` variable (owner vs public branch).
  ["src/routes/stamps.ts|select|select list not statically resolvable", 1],
  // HiddenGemService: 5 sites use select lists composed at runtime (dynamic
  // field arrays keyed by gem tier). Columns verified by the surrounding service logic.
  ["src/services/hiddenGems/HiddenGemService.ts|select|select list not statically resolvable", 5],
  // ReliabilityCounters: one select list built at runtime from a scoring formula.
  ["src/services/rentBuddy/ReliabilityCounters.ts|select|select list not statically resolvable", 1],

  // ── Sites this branch's other lanes added, ledgered 2026-09-09 ────────────
  //
  // These twenty sites appeared in one CI run because `main` had not moved for
  // three days while trust, memories, messaging, rent-a-buddy, highlights,
  // layover and account-deletion work accumulated. They are new BLIND SPOTS,
  // not new defects: each is a site the extractor cannot resolve, so the
  // column check simply does not cover it. Ledgered rather than rewritten,
  // with the reason per group, because rewriting live code in six lanes this
  // change does not otherwise touch buys a guard improvement at the cost of
  // behaviour risk in code nobody here is testing.
  //
  // Three MORE sites were in this batch and are deliberately NOT here:
  // routes/tripStructure.ts, routes/tripDecisions.ts and
  // server/trips/readRoutes/tripMapProjection.ts each passed a table NAME to a shared read
  // helper, which made every column on the three §5 read routes invisible to
  // this check — on the newest tables in the schema, where a missing column is
  // hardest to notice. Those three were rewritten to build the query at the
  // call site instead, so they resolve and are checked.
  //
  // Registry- and dispatch-driven table names. Genuinely dynamic: the table is
  // the loop variable of a registry of projections/derivatives, so there is no
  // literal to write.
  ["src/services/memoryProjections/derivativeRegistry.ts|select|dynamic table name", 4],
  ["src/services/memoryProjections/derivativeRegistry.ts|update|dynamic table name", 1],
  ["src/services/memoryProjections/derivativeRegistry.ts|upsert|dynamic table name", 1],
  ["src/services/memoryProjections/derivativeRegistryRead.ts|select|dynamic table name", 1],
  ["src/services/highlights/highlightProjectionPolicy.ts|select|dynamic table name", 1],
  ["src/services/highlights/highlightResurfacing.ts|select|dynamic table name", 1],
  ["src/services/highlights/highlightSchemaAvailability.ts|select|dynamic table name", 1],
  // DeletionDryRun walks the deletion graph, whose whole point is that the
  // table list is data, not code.
  ["src/services/accountDeletion/DeletionDryRun.ts|select|dynamic table name", 1],
  // rentABuddy: one more dispatch site beside the four already ledgered above.
  ["src/routes/rentABuddy.ts|select|dynamic table name", 1],
  //
  // Select lists composed at runtime.
  // 6 -> 5 (2026-09-13, integration owner): the Highlights and Memories lane
  // moved the gem-ceiling protection inside `enrichMemories`, and one select
  // that had been composed at runtime became statically resolvable. The guard
  // fails closed on a SHRINKING blind-spot count precisely so the ledger gets
  // trimmed instead of quietly over-claiming; found by the credentialled
  // check:all job, which is the only place this check actually executes.
  ["src/routes/memories.ts|select|select list not statically resolvable", 5],
  // 4 → 5: the §12–§22 lane added one more select built from a column constant
  // (the needs-action read). Bumped consciously rather than by regeneration.
  ["src/routes/messaging.ts|select|select list not statically resolvable", 6],
  // `readAll` is ONE generic pager called with three different relations
  // (the canonical view and both source ledgers). The table name is a
  // parameter by design — folding it into three copies of the same paging
  // loop to satisfy a static extractor would be the worse trade.
  ["src/services/ledger/CanonicalShareReader.ts|select|dynamic table name", 1],
  ["src/routes/adminFeatured.ts|select|select list not statically resolvable", 1],
  //
  // Payloads built at runtime.
  ["src/routes/admin.ts|insert|payload not statically resolvable", 1],
  // The upsert rows come from a `.map`, so the row literal resolves; one
  // spread inside it does not, which is what "partially" names.
  ["src/services/airport/LayoverRecommendationService.ts|upsert|payload partially resolvable", 1],
  // ── Layover §4 certified computation: the ledger row is built ACROSS a ────
  //    module boundary, which is the one thing `resolvePayload` refuses to
  //    cross, and it refuses on purpose.
  //
  // The site is `LayoverDecisionStore.persistCertifiedComputation`'s parent
  // insert. Its payload is `certifiedComputationRowFor(...)`, which IS declared
  // in that file, so the same-file builder case reads it and the check sees
  // five of its keys — snapshot_id, input_facts, source_refs, rules_applied,
  // ledger_version. They are exactly the five this run reports as missing from
  // the live schema (2993/2994, unapplied). The builder's first member is
  // `...ledgerRowFor(userId, sessionId, record)`, and `ledgerRowFor` is
  // IMPORTED from services/airport/layoverLedger.ts. resolvePayload's comment
  // states the rule and the reason: resolution is same-file only, because
  // "a builder that lives elsewhere is a genuine blind spot rather than one
  // this pass can honestly close". So the spread resolves to nothing and the
  // payload is marked partially resolvable.
  //
  // WHAT IS BLIND, named rather than counted — the 17 columns ledgerRowFor
  // contributes: session_id, user_id, engine_version, feasibility_version,
  // input_hash, computed_at, verdict, confidence, buffer_percentile,
  // cutoff_at, hard_return_time, total_buffer_min, usable_minutes, inputs,
  // breakdown, estimates, reason_codes. This site is their ONLY writer in the
  // tree, so no other checked site covers them.
  //
  // WHY NOT INLINE THEM at certifiedComputationRowFor: the extractor's own
  // header says inlining a literal at the call site "would have made the
  // checker happy and the tests worse" — these builders exist so
  // test/layoverDecisionLedger.test.ts can assert on them directly.
  //
  // CURRENTLY HARMLESS, verified rather than assumed: all 17 were confirmed
  // present on public.layover_certified_computations in portava-ci
  // (hwokxgbmezheskbzskfr) on 2026-09-26 by a read-only information_schema
  // query. That is a statement about today, not a guarantee — it is precisely
  // what this entry costs: a rename in layoverLedger.ts would not go red here.
  ["src/services/layover/LayoverDecisionStore.ts|insert|payload partially resolvable", 1],
  ["src/routes/adminFeatured.ts|update|payload partially resolvable", 1],
  ["src/routes/events.ts|update|payload partially resolvable", 2],
  // ── Highlights §12 projection + §6.2 voice: REVEALED, not introduced ──────
  //
  // PROVENANCE, because it matters for reading this entry. These nine sites did
  // not appear when the table name at their call site was a module constant:
  // the extractor bucketed the whole chain as `dynamic table name` and never
  // reached the select list or the payload. Making the table literal (so the
  // columns COULD be checked) is what surfaced the second layer underneath. The
  // count went up because the check can see further, not because new blind
  // spots were written.
  //
  // WHY A LITERAL IS THE WRONG FIX AT EACH OF THEM:
  //
  // `routes/highlights.ts` — the select list is `highlightColumns(sc).columns`,
  // and that function is a RUNTIME SCHEMA PROBE (`routes/highlights.ts:106-114`).
  // It returns HIGHLIGHT_COLUMNS_WITH_CLASS when `probeHighlightObject` finds
  // the §12 class columns live, and the NARROW HIGHLIGHT_COLUMNS when it does
  // not — deliberately, so a transient probe failure degrades a badge instead of
  // emptying a profile. Writing either literal at the call site would not merely
  // duplicate the list, it would PIN ONE OF THE TWO and delete the fallback.
  // What still covers these: the projection is derived FROM the live schema, so
  // by construction it cannot name a column the probe did not just confirm —
  // a stronger guarantee than this check gives a hand-written literal.
  //
  // `services/highlights/highlightControlWrites.ts` — the list is
  // `[...RESURFACING_COLUMNS, "created_at"].join(", ")`. That array is the single
  // source of truth and is ALSO the argument to `probeHighlightObject`, so a
  // literal here would let the probed set and the selected set drift apart
  // silently, which is the failure this check exists to prevent.
  //
  // `routes/telegraphVoice.ts` — the payload is `voiceMessageRow(...)`, a pure
  // builder that exists precisely so the §6.2 row shape can be asserted without
  // a database (`services/telegraph/voice.ts`). Inlining it at the route would
  // trade a tested constructor for an untested object literal. Its eleven
  // columns were checked against the live CI schema on 2026-09-16 and all
  // eleven resolve.
  //
  // WHAT THIS COSTS, stated rather than waved at: these nine sites are blind to
  // THIS check. What still covers them is check:missing-live-columns reading the
  // live schema from the other direction, the migrations' own postconditions,
  // and — for the two Highlights entries — the runtime probe that produces the
  // list in the first place.
  // The fifth site is GET /highlights/:id (saved-item resolution). It uses the
  // identical highlightColumns schema probe as the four existing readers;
  // no caller-controlled columns or additional projection are introduced.
  ["src/routes/highlights.ts|select|select list not statically resolvable", 5],
  ["src/routes/telegraphVoice.ts|insert|payload not statically resolvable", 1],
  ["src/services/highlights/highlightControlWrites.ts|select|select list not statically resolvable", 4],
  /* PR #762 (2026-10-17), each a deliberate non-literal: accountMediaDeletion iterates its fixed RETAINED pair (media_caption_translation_artifacts, media_dubbing_artifacts) with literal select lists; memoryEvidenceErasure selects the retired-episode columns from the RETIRED_EPISODE_CLEARED constant it then asserts cleared; outboxConsumer reads MEMORY_EVENT_TABLE, the one named event-log constant; messageTranslation picks between two literal select lists on the message-kernel flag; TrailService selects TRAIL_COLUMNS. check:missing-live-columns and each migration's postconditions still cover them. */ ["src/services/accountDeletion/accountMediaDeletion.ts|select|dynamic table name", 4], ["src/services/memory/memoryEvidenceErasure.ts|select|payload partially resolvable", 1], ["src/services/memoryProjections/outboxConsumer.ts|select|dynamic table name", 1], ["src/services/messageTranslation.ts|select|select list not statically resolvable", 1], ["src/services/trails/TrailService.ts|select|payload partially resolvable", 1],
]);

// ── Read-path baseline ────────────────────────────────────────────────────────
//
// Pre-existing read-side drift found when select-list checking was added
// (2026-07-21).  These "table.column" pairs are selected by routes but absent
// live — each is a latent PGRST100 failure on that query.  They are
// BASELINED (not allowlisted-as-good) so the checker stays green while
// guarding against NEW read drift.  Burn this list down: either apply the
// missing migration or fix the select list, then delete the entry.
// Applies to `select` sites only — never to writes.
const READ_BASELINE = new Set<string>([
  // (empty — all previously baselined read-path drifts have been resolved)
]);

// Tables read via `.select()` that do not exist live at all (same baseline
// semantics as READ_BASELINE).
const READ_BASELINE_TABLES = new Set<string>([]);

// ── Environment ───────────────────────────────────────────────────────────────

const SUPABASE_URL = process.env.SUPABASE_URL;
// Prefer SUPABASE_PROJECT_TOKEN (project-scoped, safe for CI) over the
// personal SUPABASE_ACCESS_TOKEN — mirrors auditMigrationsVsLive.ts.
const ACCESS_TOKEN =
  process.env.SUPABASE_PROJECT_TOKEN || process.env.SUPABASE_ACCESS_TOKEN;

if (!SUPABASE_URL || !ACCESS_TOKEN) {
  console.error(
    "ERROR: SUPABASE_URL and a Supabase token must be set.\n" +
      "       Set SUPABASE_PROJECT_TOKEN (project-scoped, preferred for CI)\n" +
      "       or SUPABASE_ACCESS_TOKEN (personal access token).",
  );
  process.exit(2);
}

const projectRef = new URL(SUPABASE_URL).hostname.split(".")[0];

async function liveQuery<T = Record<string, unknown>>(
  query: string,
): Promise<T[]> {
  const res = await fetch(
    `https://api.supabase.com/v1/projects/${projectRef}/database/query`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ACCESS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query }),
    },
  );
  if (!res.ok) {
    throw new Error(`Management API ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as T[];
}

// ── AST extraction ────────────────────────────────────────────────────────────
//
// The extractor MOVED to lib/schemaReferenceExtract.ts. It used to live here,
// welded to this file's `import "../lib/ciProdReadOnlyAuditGuard.mjs"` — which
// refuses to run without live credentials, so nothing without a database could
// reuse it.
//
// That coupling had a cost. This check is the one that catches `places.country`,
// and it can only run on the live lane; of 100 sampled live-DB runs, 64 were
// cancelled and 45% of commits got no verdict at all. `places.country` reached
// main through that gap. The same extraction now also feeds
// `check:schema-references`, which diffs against the CANONICAL schema
// (baseline + migrations) and therefore runs everywhere, on every PR.
//
// One extractor, two schema sources, two different questions — see
// checkSchemaReferences.ts for the ownership split. This file keeps the LIVE
// question: has the database drifted from what the code expects?

// ── Main ──────────────────────────────────────────────────────────────────────

const { sites, skipped } = extractSchemaReferences(API_ROOT, SCAN_DIRS);

const referencedTables = [
  ...new Set(sites.map((s) => s.table).filter((t) => !SKIP_TABLES.has(t))),
].sort();

console.log(
  `Extracted ${sites.length} statically-resolvable write/read sites across ` +
    `${referencedTables.length} tables (${skipped.length} sites skipped as unresolvable).`,
);

interface LiveCol {
  t: string;
  c: string;
}

console.log(`Fetching live schema (project ${projectRef}) …`);
let liveCols: LiveCol[];
let liveRels: { name: string }[];
try {
  [liveCols, liveRels] = await Promise.all([
    // PostgREST also exposes a one-argument function over a table's row type as a
    // column of that table (a computed field), selectable and filterable by name.
    liveQuery<LiveCol>(
      `select table_name as t, column_name as c
       from information_schema.columns where table_schema = 'public'
       union
       select c.relname as t, p.proname as c
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       join pg_type ty on ty.oid = p.proargtypes[0]
       join pg_class c on c.oid = ty.typrelid
       join pg_namespace cn on cn.oid = c.relnamespace
       where n.nspname = 'public' and cn.nspname = 'public' and p.pronargs = 1`,
    ),
    liveQuery<{ name: string }>(
      `select c.relname as name from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r','p','v','m')`,
    ),
  ]);
} catch (err) {
  console.error("ERROR: failed to fetch live schema:", err);
  process.exit(2);
}

const liveColumnSet = new Set(liveCols.map((r) => `${r.t}.${r.c}`));
const liveRelationSet = new Set(liveRels.map((r) => r.name));

// ── Diff ──────────────────────────────────────────────────────────────────────

interface Finding {
  table: string;
  column: string;
  where: string[]; // "file:line (method)"
}

const missingByKey = new Map<string, Finding>();
const missingTables = new Map<string, string[]>();

let baselined = 0;

for (const site of sites) {
  if (SKIP_TABLES.has(site.table)) continue;
  const isRead = site.method === "select";
  const where = `${site.file}:${site.line} (${site.method})`;
  if (!liveRelationSet.has(site.table)) {
    if (isRead && READ_BASELINE_TABLES.has(site.table)) {
      baselined++;
      if (VERBOSE) console.log(`  baselined (read): table ${site.table} — ${where}`);
      continue;
    }
    const list = missingTables.get(site.table) ?? [];
    list.push(where);
    missingTables.set(site.table, list);
    continue;
  }
  for (const col of site.columns) {
    const key = `${site.table}.${col}`;
    if (liveColumnSet.has(key) || ALLOWLIST.has(key)) continue;
    if (isRead && READ_BASELINE.has(key)) {
      baselined++;
      if (VERBOSE) console.log(`  baselined (read): ${key} — ${where}`);
      continue;
    }
    const f = missingByKey.get(key) ?? {
      table: site.table,
      column: col,
      where: [],
    };
    f.where.push(where);
    missingByKey.set(key, f);
  }
}

if (VERBOSE && skipped.length > 0) {
  console.log("\nSkipped (unresolvable) write sites:");
  for (const s of skipped) {
    console.log(`  ${s.file}:${s.line} (${s.method}) — ${s.reason}`);
  }
}

// ── Unresolvable-site ledger ──────────────────────────────────────────────────
//
// Fully-unresolvable sites (skipped) AND partially-unresolved payloads
// (statically visible keys plus a spread/computed part we can't see) are
// both blind spots.  Count them per `file|method|reason` key and diff
// against UNRESOLVED_ALLOWLIST.

const unresolvedCounts = new Map<string, number>();
const unresolvedWhere = new Map<string, string[]>();
function trackUnresolved(file: string, line: number, method: string, reason: string) {
  const key = `${file}|${method}|${reason}`;
  unresolvedCounts.set(key, (unresolvedCounts.get(key) ?? 0) + 1);
  const list = unresolvedWhere.get(key) ?? [];
  list.push(`${file}:${line}`);
  unresolvedWhere.set(key, list);
}
for (const s of skipped) trackUnresolved(s.file, s.line, s.method, s.reason);
for (const s of sites) {
  if (s.unresolved) {
    trackUnresolved(s.file, s.line, s.method, "payload partially resolvable");
  }
}

if (PRINT_UNRESOLVED_ALLOWLIST) {
  console.log("\nconst UNRESOLVED_ALLOWLIST = new Map<string, number>([");
  for (const [key, count] of [...unresolvedCounts].sort()) {
    console.log(`  ["${key}", ${count}],`);
  }
  console.log("]);");
  process.exit(0);
}

let failed = false;

const newUnresolved: string[] = [];
const staleUnresolved: string[] = [];
for (const [key, count] of [...unresolvedCounts].sort()) {
  const allowed = UNRESOLVED_ALLOWLIST.get(key) ?? 0;
  if (count > allowed) {
    newUnresolved.push(
      `  ${key} — ${count} site(s), allowlisted ${allowed}\n` +
        unresolvedWhere
          .get(key)!
          .map((w) => `      ${w}`)
          .join("\n"),
    );
  } else if (count < allowed) {
    staleUnresolved.push(`  ${key} — allowlisted ${allowed}, found ${count}`);
  }
}
for (const [key, allowed] of [...UNRESOLVED_ALLOWLIST].sort()) {
  if (!unresolvedCounts.has(key)) {
    staleUnresolved.push(`  ${key} — allowlisted ${allowed}, found 0`);
  }
}

if (newUnresolved.length > 0) {
  failed = true;
  console.error(
    "\n✗ NEW unresolvable write/read sites (not in UNRESOLVED_ALLOWLIST):",
  );
  for (const entry of newUnresolved) console.error(entry);
  console.error(
    "\nThese sites are blind spots — the column check cannot verify them " +
      "against the live schema. Prefer rewriting the site so the payload/" +
      "select list is statically resolvable. If that is genuinely not " +
      "possible, regenerate the ledger with\n" +
      "  pnpm run check:write-path-columns -- --print-unresolved-allowlist\n" +
      "and update UNRESOLVED_ALLOWLIST in this script.",
  );
}

if (newUnresolved.length === 0 && staleUnresolved.length === 0) {
  const total = [...unresolvedCounts.values()].reduce((a, b) => a + b, 0);
  console.log(
    `\n⚠ ${total} unresolvable write/read sites tracked in UNRESOLVED_ALLOWLIST ` +
      "(blind spots — burn the list down; run with --verbose for locations).",
  );
}

if (staleUnresolved.length > 0) {
  failed = true;
  console.error(
    "\n✗ Stale UNRESOLVED_ALLOWLIST entries (fewer sites than allowlisted — trim the ledger):",
  );
  for (const entry of staleUnresolved) console.error(entry);
  console.error(
    "\nRegenerate with: pnpm run check:write-path-columns -- --print-unresolved-allowlist",
  );
}

if (baselined > 0) {
  console.log(
    `\n⚠ ${baselined} read-site references matched the READ_BASELINE ` +
      "(pre-existing read drift — see the annotated list in this script; " +
      "burn it down, don't grow it).",
  );
}

if (missingTables.size > 0) {
  failed = true;
  console.error("\n✗ Referenced TABLES missing from the live schema:");
  for (const [table, where] of [...missingTables].sort()) {
    console.error(`  ${table}`);
    for (const w of [...new Set(where)]) console.error(`      ${w}`);
  }
}

if (missingByKey.size > 0) {
  failed = true;
  console.error("\n✗ Referenced COLUMNS missing from the live schema:");
  for (const [key, f] of [...missingByKey].sort()) {
    console.error(`  ${key}`);
    for (const w of [...new Set(f.where)]) console.error(`      ${w}`);
  }
  console.error(
    "\nEach of these fails the WHOLE query: writes are rejected even when " +
      "the value is null, and a missing select-list column fails the read " +
      "with PGRST100. Apply the migration that adds the column via the " +
      "Management API and record it in docs/migrations.md, or add a " +
      "justified ALLOWLIST entry in this script.",
  );
}

// ── @portava profile smoke-test ───────────────────────────────────────────────
//
// The @portava official account must always be present in the live DB.
// A missing row means a new environment or DB reset has not run the seeder.
// This check fails loudly so the gap is caught before any deployment.

console.log("\nChecking @portava profile row …");
try {
  const portavaRows = await liveQuery<{ handle: string; is_official: boolean }>(
    `select handle, is_official from profiles where handle = 'portava' limit 1`,
  );
  if (portavaRows.length === 0) {
    failed = true;
    console.error(
      "\n✗ @portava profile row is MISSING from the live DB.\n" +
        "  Run the seeder to fix this:\n" +
        "    cd artifacts/api-server\n" +
        "    node --env-file-if-exists=.env --import tsx/esm src/scripts/seed-portava-account.ts",
    );
  } else {
    const row = portavaRows[0];
    if (!row.is_official) {
      failed = true;
      console.error(
        "\n✗ @portava profile exists but is_official=false.\n" +
          "  Re-run the seeder to patch it:\n" +
          "    cd artifacts/api-server\n" +
          "    node --env-file-if-exists=.env --import tsx/esm src/scripts/seed-portava-account.ts",
      );
    } else {
      console.log("✓ @portava profile row present (is_official=true).");
    }
  }
} catch (err) {
  failed = true;
  console.error("ERROR: could not query @portava profile row:", err);
}

if (!failed) {
  console.log(
    `✓ All ${referencedTables.length} referenced tables and every extracted ` +
      "written/selected column exist in the live schema (or are baselined).",
  );
  process.exit(0);
}
process.exit(1);
