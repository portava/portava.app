/**
 * Migration-vs-live schema audit
 *
 * Parses every migration file for the objects it creates (tables, columns,
 * functions, indexes, policies, enums/enum values, triggers, views) and diffs
 * them against the LIVE Supabase schema via the Supabase Management API.
 * This is the committed version of the one-time full audit (2026-07-17) that
 * found ~40 never-applied migrations.
 *
 * Usage (from artifacts/api-server):
 *   pnpm run audit:schema
 * or:
 *   SUPABASE_URL=<url> SUPABASE_PROJECT_TOKEN=<token> \  # or SUPABASE_ACCESS_TOKEN
 *     node --import tsx/esm src/scripts/auditMigrationsVsLive.ts
 *
 * Exit code 0 → no missing objects (ignoring the known-drift allowlist)
 * Exit code 1 → missing objects found (details printed per migration file)
 * Exit code 2 → environment / API error
 *
 * Notes / known gotchas encoded below:
 * - Uses the Management API query endpoint (direct psql is unreachable from
 *   this workspace).
 * - Triggers are checked via pg_trigger, NOT information_schema.triggers,
 *   because the latter omits TRUNCATE triggers.
 * - Tables are matched against tables AND views (legacy buddy_* relations are
 *   compat views over rent_buddy_* tables).
 * - 0050_rent_a_buddy.sql is superseded by the rent_buddy rebuild (0134) and
 *   0105_compass_performance_indexes.sql references columns that never
 *   existed live; both are skipped entirely.
 * - A small allowlist covers columns where the migration file itself is wrong
 *   vs the live schema (e.g. feature_flags.key → flag).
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
// `audit:schema`, reached from live-db.yml's schema-drift job; deleting the
// `Preflight — Supabase target must be the sanctioned CI project` step from
// that job, disabling it with `if:`, moving it after the install step, or
// adding a brand-new job in a brand-new workflow file all still land here,
// because this process cannot start without it.
//
// This is the READ-ONLY front door, not src/lib/ciSupabaseGuard.mjs. In CI it
// behaves identically — the sanctioned CI project, or exit 2. Outside CI, and
// only outside CI, it additionally permits a read-only audit of the declared
// production project when the operator asks for it by name:
//
//   PORTAVA_PROD_READ_ONLY_AUDIT='read-only-audit-against-production'
//
// This script qualifies because everything it sends is a SELECT: pg_class,
// information_schema.columns, pg_proc, pg_indexes, pg_policies, pg_type/pg_enum
// and pg_trigger. Auditing production is what it is FOR — the drift list in
// docs/migrations.md came from it. If it ever gains a write, move it back to
// src/lib/ciSupabaseGuard.mjs and drop it from the read-only list in
// scripts/check-guard-coverage.mjs, which enforces that list on every run.
//
// See src/lib/ciProdReadOnlyAuditGuard.mjs and docs/ci/README.md.
import "../lib/ciProdReadOnlyAuditGuard.mjs";
import { fetchWithThrottleRetry } from "./lib/managementApiThrottle.js";
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FROZEN_LEGACY_FILES, findRogueFrozenFiles } from "./frozenLegacyFiles.js";
import { FROZEN_ROOT_FILES } from "./frozenRootFiles.js";
import { functionClaimKey, relationClaimKey, isMissing, migrationGapAdvice, type Claim, type LiveSchema } from "./lib/schemaClaimResolution.js";
import { sensingPostureOnDisk } from "./lib/sensingPostureOnDisk.js";
import { createHash } from "node:crypto";
import { partitionClaims, staleEntries, RETIREMENT_SQL, type RetirementProof, retiredClaims } from "./lib/conditionalClaims.js"; import { CLIENT_GRANTS_CLOSED_BY_4399 } from "./lib/clientGrantsClosedBy4399.js"; import { withdrawnTableGrants } from "./lib/withdrawnTableGrants.js"; import { auditExitCode, OPEN_LIMITS_SQL, limitsVerdict, type OpenLimit } from "./lib/serverPrivilegeLimits.js";

// ── Config ────────────────────────────────────────────────────────────────────

const __dir = dirname(fileURLToPath(import.meta.url));
const MIGRATION_DIRS = [resolve(__dir, "../migrations")]; // canonical chain

// The legacy chain (artifacts/api-server/migrations/, no src/) is historical
// and diverges heavily from live (e.g. its 0032 creates
// user_location_preferences while the canonical 0032 creates
// location_preferences). Audit it only when explicitly asked.
if (process.argv.includes("--include-legacy")) {
  MIGRATION_DIRS.push(resolve(__dir, "../../migrations"));
}

// ── Frozen-dir guards ─────────────────────────────────────────────────────────
//
// Two migration directories are frozen / archived; neither should receive new
// .sql files.  Both are checked here (no DB credentials required) so that the
// full audit never silently starts against a tampered frozen dir.
//
// FROZEN_LEGACY_FILES / FROZEN_ROOT_FILES are the single sources of truth,
// shared with checkFrozenDir.ts.

function checkFrozenDirGuard(dir: string, frozenSet: Set<string>, label: string): void {
  let entries: string[] = [];
  try {
    entries = (
      readdirSync(dir, { recursive: true }) as string[]
    ).filter((f) => f.endsWith(".sql"));
  } catch {
    // dir not present — nothing to check
    return;
  }
  const rogueFiles = findRogueFrozenFiles(entries, frozenSet);
  if (rogueFiles.length > 0) {
    console.error(
      `\nERROR: ${label} is frozen/archived.\n` +
        "       New database changes must go into artifacts/api-server/src/migrations/ instead.\n\n" +
        "       Unexpected file(s) found:\n" +
        rogueFiles.map((f) => `         • ${f}`).join("\n"),
    );
    process.exit(1);
  }
}

// The two frozen-dir guards run inside main() (below), not at module scope, so
// that importing this module for its exported parser/transport (parseMigration,
// fetchLiveSchema, liveQuery — reused by the inverse auditor
// src/scripts/auditLiveVsCanonical.ts) has no side effect: an import must never
// read directories or exit a process, only an actual `main()` call may. The
// order relative to the env check and the audit loop is unchanged for the
// `audit:schema` entrypoint, which still runs them first.
function runFrozenDirGuards(): void {
  // 1. Legacy dir: artifacts/api-server/migrations/ (frozen 2026-07-17)
  checkFrozenDirGuard(
    resolve(__dir, "../../migrations"),
    FROZEN_LEGACY_FILES,
    "The legacy migrations directory (artifacts/api-server/migrations/)\n" +
      "       See artifacts/api-server/migrations/README.md for details.",
  );

  // 2. Repo-root dir: migrations/ (archived 2026-08-08)
  checkFrozenDirGuard(
    resolve(__dir, "../../../../migrations"),
    FROZEN_ROOT_FILES,
    "The repo-root migrations/ directory\n" +
      "       See migrations/README.md for details.",
  );
}

/** Migration files skipped entirely (superseded or known-drifted). */
const SKIP_FILES = new Set([
  "0050_rent_a_buddy.sql", // superseded by 0134_rent_buddy_schema_rebuild.sql
  "0105_compass_performance_indexes.sql", // references columns that don't exist live
  // superseded by canonical src/migrations/0062_notifications_schema.sql: live
  // has equivalently-purposed policies/indexes under canonical names (e.g.
  // notifications_select_own), and notification_category_preferences is
  // intentionally keyed by (user_id, category) with no id column
  "0041_notifications.sql",
  // 2095_discovery_place_photos.sql — DEFERRED; not applied to any environment.
  // Authored 2026-08-15 but the prod apply sequence skipped it: it is ABSENT from
  // the 2026-08-19 baseline (which post-dates it and records 2096-2100/2107/2119),
  // so discovery_place_photos never landed on prod. It is numbered pre-cutover
  // (< "2100"), so the clean-build proof (baseline + canonical >= "2100") does not
  // reproduce it either — applying it would turn live-db audit:schema green while
  // turning the clean-build audit red. Its table backs the discovery photo-cache
  // unit (src/lib/discoveryPlacePhotoStore.ts), which is NOT yet opened; the code
  // is dormant and the table's absence causes no live errors. Held per the owner's
  // HOLD-until-opened ruling. When that unit is intentionally opened, PROMOTE this
  // into the post-cutover band (renumber >= "2100") and apply it then, deleting
  // this skip at that point.
  "2095_discovery_place_photos.sql",
  // 2481_sensing_sessions_option_a_issuer.sql — OPTION A ONLY; DELIBERATELY NOT
  // APPLIED, AND MUST NOT BE. Not drift: the database is right and this auditor
  // cannot see why.
  //
  // The file's own header says it: "OPTION A ONLY (SENSING_AUTH_POSTURE =
  // authenticated_only). Do NOT apply under Option B." On 2026-09-16 the owner
  // put Sensing on Option B staged — SENSING_AUTH_POSTURE is `anonymous_capable`
  // (src/lib/sensingAuthPosture.ts) — so the file is never run. Two reasons it
  // must not be, both structural rather than stylistic: the second conjunct of
  // its CHECK is `issuance_class = 'authenticated_profile'`, which makes an
  // attested- or unattested-device session UNREPRESENTABLE even though
  // production accepts all three classes; and it hangs a `profiles` foreign key
  // off a sensing table that Option B exists to keep free of account identity.
  //
  // WHY THIS ENTRY EXISTS AT ALL. portava-ci carried 2481 from an earlier Option
  // A rehearsal, so CI refused two issuance classes production accepts — the
  // divergence recorded (not papered over) in the Option B commit, which also
  // recorded that reverting 2481 on CI was owed. That revert has since happened:
  // `sensing_contribution_sessions` is present (2480 is applied and stays), and
  // `issued_to_profile_id`, `revoke_sensing_sessions_for_profile` and
  // `sensing_contribution_sessions_issuer_idx` are all absent. Its
  // schema_migration_ledger row is deliberately retained so the applier does not
  // replay the file; only the objects were reverted.
  //
  // This auditor is name-keyed against the files on disk and has no notion of a
  // posture, so it reads "file present, objects absent" as drift. Every file it
  // reports is assumed to be a migration that SHOULD have been applied; 2481 is
  // the one that should not. An ALLOWLIST entry would be wrong here — that list
  // is for objects where live deliberately differs from an applied migration,
  // and 2481 is not applied at all.
  //
  // DELETE THIS SKIP IF SENSING EVER MOVES TO OPTION A — i.e. if
  // SENSING_AUTH_POSTURE becomes `authenticated_only` and 2481 is applied. From
  // that moment its three objects must exist live, and this entry would hide
  // their absence. See docs/architecture/census-sensing.md and
  // docs/architecture/sensing-auth-posture-decision.md.
  //
  // THE ENTRY ITSELF IS NOT HERE — it is added below, conditionally, so that
  // "delete this skip if Sensing moves to Option A" is enforced rather than
  // asked for. #511 and #512 fixed this independently and both merged; the
  // merge kept both, which DEFEATED the conditional (a Set add is idempotent,
  // so a permanent literal here skips 2481 whatever the gate decides). Measured
  // on the merge commit: with the posture flipped to `authenticated_only`,
  // isOptionAInForce() correctly withheld the add AND the auditor still skipped
  // the file. One mechanism now, and it is the gated one.
]);

// ── 2481: A FILE THAT MUST NEVER RUN, AND A SKIP THAT EXPIRES BY ITSELF ──────
//
// 2481_sensing_sessions_option_a_issuer.sql adds `issued_to_profile_id` to
// sensing_contribution_sessions and the CHECK that makes every session
// profile-issued. Its own first line says "OPTION A ONLY ... Do NOT apply under
// Option B; under Option B this file is never run and the column never exists."
// The owner took Option B (`anonymous_capable`) in #510, so none of its objects
// exist live and none of them should.
//
// This auditor is name-keyed to files on disk. It cannot know a file must never
// run, so it reports five claimed objects as drift on every run, which is main's
// standing red — not the fault of whatever branch happens to be measuring.
//
// WHY A CONDITION RATHER THAN A LINE IN SKIP_FILES ABOVE. A plain entry would be
// permanent, and it would be WRONG the moment the posture changes: under Option A
// those five objects must exist and their absence is exactly the drift this
// auditor is for. So the skip is derived from the posture constant that decides
// the question — lib/sensingAuthPosture.ts, a reviewed diff being the only way it
// moves, no flag and no environment variable. Flip it back to
// `authenticated_only` and this skip disappears on the next run without anybody
// remembering to delete it.
//
// VERIFIED ON portava-ci 2026-09-21, not assumed: issued_to_profile_id (0),
// sensing_contribution_sessions_issuer_fk (0), _option_a_check (0),
// _issuer_idx (0), revoke_sensing_sessions_for_profile (0) — all five absent,
// while 2480's table itself is present. Option B holds live.
//
// THE PART THAT SURPRISES PEOPLE, recorded because pruning it would re-apply
// Option A: schema_migration_ledger DOES carry a 2481 row (applied_by='ci',
// 2026-09-09 14:44:05Z, from the run that applied it before #510 reverted the
// objects). scripts/src/apply-migrations.ts skips any file already in the
// ledger, so that row is what currently stops 2481 from being re-applied on the
// next CI migrate. It reads like stale bookkeeping and it is load-bearing.
// Deleting it as "a ledger row for a migration that clearly did not run" would
// reintroduce the Option A constraint #510 removed. Leave it.
if (sensingPostureOnDisk() === "anonymous_capable") {
  SKIP_FILES.add("2481_sensing_sessions_option_a_issuer.sql");
}

/**
 * Objects the migration files claim but the live schema intentionally differs
 * on (migration files are wrong vs live — see docs/migrations.md).
 * Keys: "column:table.col", "table:name", "index:name", "policy:table.name",
 * "function:name", "enum:name", "enumvalue:enum.value", "trigger:name",
 * "view:name".
 */
const ALLOWLIST = new Set([
  // 2130_intel_storage.sql creates intel_append_only_stmt(), and
  // 2137_intel_stmt_trigger_removal.sql DROPS it. The drop was deliberate: the
  // statement-level trigger fired on zero-row cascades and broke the live-DB RLS
  // suite's purgeFixtures, which had passed for weeks. The auditor reads each
  // migration's claimed objects independently, so it cannot see that a later
  // migration removed this one — hence an entry here rather than skipping all of
  // 2130, whose other claimed objects must still be verified.
  //
  // The ROW-level intel_append_only() guard that actually enforces append-only is
  // untouched and still audited; only the statement-level variant is gone.
  //
  // 2276/2277/2279 re-created the function's triggers on three new tables, and
  // 2292_intel_stmt_trigger_removal_ig_campaign.sql removed them again for the
  // same reason (the statement guard refused the profiles/places cascade even at
  // zero rows, taking the live-DB RLS suite down a second time). The two entries
  // below are the literal CREATE TRIGGERs 2277 and 2279 still claim; 2276's is
  // built inside format() so the auditor never sees a name for it.
  "function:intel_append_only_stmt",
  "trigger:intel_attributions.intel_attributions_no_update_delete_stmt",
  "trigger:intel_historical_patterns.intel_historical_patterns_no_update_delete_stmt", "trigger:public.layover_service_write_audit", // 3890 builds `CREATE TRIGGER layover_service_write_audit … ON public.%I` inside format(), once per layover_* table, only when layover_service_write_audit_enabled is switched on (layover_install_service_write_audit); at apply none exists, and the scan reads the `public.` prefix as a table. Like 2276's format() trigger, there is no static name to audit.
  // 0035_plan_geofences.sql claims a single broad policy, FOR ALL, granting any
  // trip member full control. Live CI instead carries the four granular policies
  // from reconciliation-staging/2100_plan_geofences_policy_convergence.sql
  // (select/insert/update restricted to ACCEPTED members, delete to the owner),
  // which is strictly tighter. Allowlisted because live is deliberately not what
  // 0035 says — the auditor's own contract for this list.
  //
  // RESOLVED 2026-08-23 by migration 2143_plan_geofences_policy_convergence.sql.
  // Production and CI now carry the identical four-policy family — verified by
  // md5 fingerprint over every polqual/polwithcheck on both (54638f2c…). Before
  // that, three disjoint families existed and production was LOOSER on DELETE:
  // its pgf_delete_accepted permitted `owner OR member with role='member'`,
  // where CI permitted the trip owner alone.
  //
  // This entry stays regardless, because 0035 still CLAIMS the superseded broad
  // policy and the auditor reads each migration's claims independently. It is
  // removable only if 0035 itself is rewritten.
  "policy:plan_geofences.trip_members_manage_geofences",
  // 0172_trip_reservations.sql creates trip_reservations_owner_delete, and
  // 2784_trip_reservation_history.sql:174 DROPs it. The drop was deliberate and is
  // a TIGHTENING, not drift: 2784 comments it "§15.4 as a privilege: clients
  // cancel; only the service deletes (account deletion)" and pairs the DROP with
  // REVOKE DELETE ON public.trip_reservations FROM authenticated. Its own
  // postcondition block RAISEs if `authenticated` can still delete, so the
  // migration refuses to record itself unless the revocation took.
  //
  // The auditor reads each migration's claimed objects independently, so it
  // cannot see that a later migration removed this one — hence an entry here
  // rather than adding 0172 to SKIP_FILES, whose other claimed objects (the
  // table, its columns, the three surviving policies) must still be verified.
  // Same shape as the intel_append_only_stmt entries above.
  //
  // VERIFIED ON portava-ci 2026-09-15: the policy is absent; the live family is
  // exactly trip_reservations_member_read [SELECT], trip_reservations_owner_insert
  // [INSERT], trip_reservations_owner_update [UPDATE], trip_reservations_svc [ALL];
  // has_table_privilege('authenticated','public.trip_reservations','DELETE') is
  // false; 2784's history trigger and trip_reservation_events are both present.
  // Live is deliberately not what 0172 says — this list's own contract.
  //
  // Removable only if 0172 itself is rewritten to stop claiming the policy.
  // auditSchemaAuthzResolution.test.ts binds this entry to that justification:
  // it fails if 2784 stops carrying either the DROP or the REVOKE.
  "policy:trip_reservations.trip_reservations_owner_delete",
  "column:feature_flags.key", // live column is `flag`
  "column:highlights.user_id", // live column is `owner_id`
  "column:highlight_replies.user_id", // live column is `replier_id`
  "column:events.status", // live column is `state`
  "column:tags.tagged_at", // does not exist live
  "index:tags_tagged_idx", // index on tags.tagged_at, which does not exist live
  // CREATE TABLE bodies drifted vs live (verified 2026-07-17: tables exist,
  // columns were renamed/dropped live):
  "column:user_location_state.latitude", // live: lat
  "column:user_location_state.longitude", // live: lng
  "column:user_location_state.accuracy", // live: accuracy_meters
  "column:user_location_state.location_source", // live: source
  "column:passport_stamps_gps.latitude", // live: lat
  "column:passport_stamps_gps.longitude", // live: lng
  "column:highlights.trip_id", // does not exist live
  "column:highlight_replies.body", // does not exist live (thread-based replies)
  "column:highlight_replies.deleted_at", // does not exist live
  "column:plan_checkins.plan_item_id", // live keys by plan_geofence_id
  "column:plan_attendance_events.plan_item_id", // live keys by plan_geofence_id
  "column:plan_attendance_events.metadata", // live: details
  "column:geofence_admin_settings.default_radius", // live: default_radius_meters
  "column:geofence_admin_settings.min_radius", // live: min_radius_meters
  "column:geofence_admin_settings.max_radius", // live: max_radius_meters
  "column:trip_crew_location_preferences.ghost_mode", // live: ghost_mode_enabled
  "column:trip_crew_location_preferences.visibility", // live: visibility_default
  "column:passport_stamps.earned_at", // live: awarded_at
  "column:passport_visibility_preferences.stamps_visibility", // live: stamps_visible
  "column:passport_visibility_preferences.map_visibility", // live: map_visible
  "column:hashtags.normalized_name", // live: slug
  // Legacy-vs-legacy supersessions (verified 2026-07-17 while reconciling the
  // legacy migrations dir — see docs/migrations.md):
  "policy:feature_flags.ff_select_all", // superseded by live feature_flags_public_read (same predicate)
  "policy:plan_geofences.pgf_select_member", // dropped by legacy 0038 RLS fix; replaced by pgf_select_accepted

  // ── REVIEWED AND DELIBERATELY NOT APPLIED (2026-08-10) ──────────────────────
  //
  // Everything above this line is drift that was discovered and explained. The
  // three below are different: they are declared policies that were reviewed
  // object by object and a decision was taken NOT to create them. They are
  // allowlisted so the audit reads zero unexplained objects, which is only
  // honest if the explanation is written down — so it is written down here.
  //
  // AN ALLOWLIST ENTRY MEANS THE POLICY DOES NOT EXIST. It does not mean the
  // table is unprotected: on media_assets and media_attachments RLS IS enabled
  // and an owner-select policy DOES exist. What is absent is the additional
  // public-read grant, and its absence is the restrictive direction.
  //
  // media_assets_public_select / media_attachments_public_select
  // (20260811_media_rls.sql) — would let any `authenticated` JWT holder read
  // every row where visibility='public' AND moderation_status='approved'
  // directly, bypassing the API. Not applied, because nothing needs it and it
  // is a pure widening:
  //   * Every reader in this repo uses the service-role client, which bypasses
  //     RLS entirely — lib/mediaAccess.ts, lib/mediaAssets.ts,
  //     services/accountDeletion/AccountDeletionService.ts,
  //     routes/sharedMoments.ts and scripts/backfill-media-assets.ts. There is
  //     no user-scoped (RLS-bound) client path to either table.
  //   * NEITHER mobile app references either table: zero hits for
  //     `media_assets` / `media_attachments` across travel-buddy-standalone/src
  //     and travel-buddy-standalone/src.
  //   * So the migration's stated motivation ("needed for the public feed,
  //     profile cards, place cards") describes a direct-from-client read
  //     pattern that does not exist here. Applying it would grant read access
  //     no consumer requires — attack surface with no corresponding benefit.
  // The migration itself is correctly written (visibility, moderation_status
  // and owner_user_id all exist live; `TO authenticated` does exclude anon), so
  // this is a decision about need, not a defect. If a client ever reads these
  // tables directly, apply it and delete these two entries in the same change.
  "policy:media_assets.media_assets_public_select",
  "policy:media_attachments.media_attachments_public_select",
  //
  // users_view_highlight_replies — claimed by BOTH 0026_highlights.sql and
  // 2033_rls_hardening.sql, and absent live because 2033 ITSELF retires it:
  // 2033 creates the policy at its section 8 and then drops it again later in
  // the same file ("our new users_view_highlight_replies was too permissive —
  // NOT viewer_is_blocked only, no content gate"), replacing it with
  // hreplies_select. Production and portava-ci both carry hreplies_select with
  // exactly 2033's final predicate, and viewer_is_blocked() exists, so 2033's
  // net effect is applied and correct. 0026's older declaration cannot be
  // applied as written in any case: it reads USING (deleted_at IS NULL) and the
  // live table has neither `deleted_at` nor `user_id` (see the two entries for
  // those columns above, and docs/migrations.md "Replay-fidelity breaks").
  // Nothing to create; the object is superseded, not missing.
  "policy:highlight_replies.users_view_highlight_replies",
  //
  // ── DELIBERATELY REVOKED (2026-08-14, migration 2089) ───────────────────────
  //
  // post_media_storage_public_read is declared by 0103_post_media.sql and
  // REVOKED by 2089_revoke_post_media_public_read.sql. This audit asks "does
  // every object a migration claims exist live", which is the right question
  // for a create-only history and the wrong one the moment a later migration
  // deliberately drops an earlier declaration. Without this entry, 2089 makes
  // schema-drift permanently red — against production too, not just CI — and a
  // permanently red check is one discarded exit code away from being no check
  // at all.
  //
  // AN ALLOWLIST ENTRY MEANS THE POLICY DOES NOT EXIST, and here that absence
  // IS the fix, not a gap. What 0103 declared was:
  //
  //     FOR SELECT TO public USING (bucket_id = 'post-media')
  //
  // — an unconditional read grant over every object in the bucket, to `public`,
  // which includes `anon`. 0103's comment calls these policies
  // "defence-in-depth for clients that attempt direct bucket access", accurate
  // while the bucket was public. The 2026-08-06 bucket-privacy cutover set
  // public=false and moved rendering onto the signed-URL relay; it closed
  // /object/public/ and left this policy in place. Measured against production
  // on 2026-08-14 with only the publishable key that ships in the mobile
  // client: object GET 200, bucket LIST returned real user-UUID prefixes.
  //
  // Nothing needs it. Rendering goes through the relay (GET /api/media/file,
  // POST /api/media/sign), which signs with the service role — signing does not
  // consult RLS, so the drop cannot affect it. profile-media is the existence
  // proof: zero storage.objects policies, private, and its whole avatar/cover
  // surface renders in production today.
  //
  // If a direct-from-client read of post-media is ever required, restore the
  // policy from 2089's DOWN block and delete this entry in the same change.
  "policy:storage.objects.post_media_storage_public_read",
  // RETIRED 2026-09-09: `function:is_blocked` and `function:viewer_in_call`
  // used to sit here. Both existed for one reason — this auditor resolved
  // claimed functions in `public` only, so the authz-schema membership
  // predicates read as missing. It now resolves `public` OR `authz` and reports
  // an authz-only resolution as a NOTE, so both entries became dead: an
  // allowlist entry asserts "the object does not exist", and these objects do.
  // Seven further false positives (2334, 2337 x4, 2402, 2460) went with them.
  //
  // policy trip_reminders_own — 0079 created it FOR ALL with no WITH CHECK.
  // 2535_trip_reminders_write_boundary.sql REPLACED it with four verb-scoped
  // policies (trip_reminders_{select,insert,update,delete}), which is exactly
  // what portava-ci now carries. 0079's claim is superseded, not unmet. The
  // blocker ledger records the same supersession for production.
  "policy:trip_reminders.trip_reminders_own",

  // portava_featured SELECT to anon/authenticated — 2160 granted them;
  // 2332_money_grant_boundary.sql deliberately took them back, and says why in
  // its own header: the client never reaches this table over PostgREST
  // (`from('portava_featured')` appears nowhere in travel-buddy-standalone),
  // every reader goes through the service client, and the grants were Supabase
  // ALTER DEFAULT PRIVILEGES residue rather than something a migration asked
  // for. 2160's claim is superseded by a later migration in the same corpus.
  //
  // Delete these two if 2332 is ever reversed, in the same change.
  "grant:portava_featured.anon.select",
  "grant:portava_featured.authenticated.select",

  // 3360_intel_evidence_sealed_reference.sql creates
  // intel_evidence_rekey_reference(uuid, text, text), and
  // 3361_intel_evidence_sealed_reference_validate.sql DROPS it. The drop is the
  // design: the function exists only to lift the append-only guard while
  // pre-seal plaintext references are re-sealed, and 3361 refuses to apply
  // until none is left, then validates the CHECK and removes the function
  // (3361's own header and postcondition). The auditor reads each migration's
  // claims independently, so after 3361 it would report 3360's function
  // missing forever. Same shape as the intel_append_only_stmt entry above
  // (created by 2130, dropped by 2137). 3360's other claims are still audited.
  // Found by the W10-D rehearsal (docs/ops/discovery-portava-ci-apply-plan.md,
  // F1); landed by W10-F (census-discovery §87).
  //
  // Delete this entry if 3361 ever stops dropping the function.
  "function:intel_evidence_rekey_reference",

  // 3971_trip_routes_api_spend_gate.sql creates routes_api_try_spend(integer,
  // bigint, bigint), and 3973_trip_routes_api_user_trip_shares.sql DROPS it:
  // 3973 replaces the one shared daily allowance with per-user and per-trip
  // shares spent through routes_api_try_spend_scoped(), and its header says the
  // unscoped function's one caller moved there. Same shape as the 3360/3361
  // entry above. Found on main 2de186f820, live-DB run 37737811561 (audit:schema
  // listed 3971 with this one object after 3971 and 3973 had both applied).
  // 3971's other claims are still audited. auditSchemaAuthzResolution.test.ts
  // binds this entry to 3973's DROP and to 3971's CREATE.
  //
  // Delete this entry if 3973 ever stops dropping the function.
  "function:routes_api_try_spend",

  // Table-level SELECT to anon/authenticated on posts (2148), passport_postcards
  // (2151) and post_media (2158): those files granted it, and
  // 3362_posts_client_column_grants.sql and
  // 3363_place_copies_client_column_grants.sql deliberately take it back and
  // grant SELECT on the non-place COLUMNS instead, so a client role can no
  // longer read a withheld location. Their preconditions require exactly the
  // table-level grant these claims name; their postconditions assert that no
  // client role holds it afterwards. The auditor reads table grants from
  // information_schema.role_table_grants, which carries no column grant, so
  // after 3362/3363 it would report these six missing. The claims are
  // superseded by later migrations in the same corpus, as 2160's are by 2332
  // above. Found by running audit:schema itself on the W10-F harness after the
  // apply (census-discovery §87, F5); W10-D's rehearsal had checked only the
  // objects CI named, so it could not see a claim that turns red after.
  //
  // Delete these six if 3362 or 3363 is ever reversed, in the same change.
  "grant:posts.anon.select",
  "grant:posts.authenticated.select",
  "grant:passport_postcards.anon.select",
  "grant:passport_postcards.authenticated.select",
  "grant:post_media.anon.select",
  "grant:post_media.authenticated.select",

  // 2420_trip_kernel_foundation.sql grants SELECT on trip_events to
  // authenticated and creates trip_events_crew_select (every accepted crew
  // member reads every event). 3976_trip_events_private_place_minimised.sql
  // (lead ruling D-65) deliberately closes that client door: it DROPS the
  // policy and REVOKEs ALL on trip_events from anon and authenticated, and its
  // own postcondition asserts both are gone — events reach clients only
  // through the server's minimised projection. 2420's two claims are
  // superseded, as 2160's are by 2332 above. Found on main be5cd6c25, live-DB
  // run 37767628457 (certify stage 5: audit:schema listed exactly these two
  // after 3976 applied). 2420's other claims are still audited.
  // auditSchemaAuthzResolution.test.ts binds both entries to 2420's CREATE/
  // GRANT and to 3976's DROP/REVOKE.
  //
  // Delete these two if 3976 is ever reversed, in the same change.
  "policy:trip_events.trip_events_crew_select",
  "grant:trip_events.authenticated.select",

  // Three pre-baseline policies that production replaced OUT OF BAND before the
  // 2026-08-19 structure snapshot, so no canonical migration drops them and no
  // canonical migration creates their replacements — the replacements live only
  // in baseline/20260819_baseline_structure.sql. A database built from the
  // baseline (beta; scripts/local-db/up.sh) therefore never carries them, and
  // production does not either. Found by beta-db.yml APPLY-PENDING run
  // 38072653760 (certify stage 5: audit:schema listed exactly these three).
  // portava-ci, built by replaying the chain from 0001, still carries all
  // three — an allowlisted claim that IS live is simply satisfied, so the
  // auditor stays green there too. Every other claim in 0067/0068/0103 is
  // still audited (no SKIP_FILES entry). auditSchemaAuthzResolution.test.ts
  // binds each entry to its CREATE and to the baseline's replacement.
  //
  // 0067_reviews.sql "Public read published reviews" (USING state='published')
  // → baseline "Public reads published public reviews" (state='published' AND
  // visibility='public'), asserted by out-of-band 2099_D4-reviews-anonymity and codified by 3910, which
  // drops the old name everywhere. Delete if the baseline stops carrying that replacement or a later
  // migration re-creates the old policy.
  "policy:reviews.public read published reviews",
  // 0068_stories.sql "Public read active non-expired stories" (any active
  // story, regardless of visibility) → baseline has NO public SELECT on
  // stories; only "Owner manages own stories" remains. Delete if a later
  // migration re-creates the old policy or the baseline regains a public read.
  "policy:stories.public read active non-expired stories",
  // 0103_post_media.sql post_media_owner_write (FOR ALL, role public) → baseline
  // D3 split post_media_owner_insert / _update / _delete (TO authenticated,
  // storage-key + moderation pins) plus post_media_service_role_all; 3909 codifies the split and drops
  // the old name everywhere. Delete if the baseline stops carrying the split or a later migration
  // re-creates post_media_owner_write.
  "policy:post_media.post_media_owner_write",

  // 0079_trip_sub_tables.sql creates both policies of trip_invite_links.
  // 4396_trip_invite_access.sql DROPS them and REVOKEs every client right on
  // the table: only the API's invite-link routes read or write it. 0079's two
  // claims are superseded, as 2420's are by 3976 above; its other claims are
  // still audited. trips_insert_test, the third policy 4396 drops, needs no
  // entry: it is in the baseline only and no migration claims it.
  // auditSchemaAuthzResolution.test.ts binds both entries to 0079's CREATE and
  // to 4396's DROP/REVOKE.
  //
  // Delete these two if 4396 is ever reversed, in the same change.
  "policy:trip_invite_links.trip_invite_links_owner",
  "policy:trip_invite_links.trip_invite_links_public_read",
  ...CLIENT_GRANTS_CLOSED_BY_4399, // lib/clientGrantsClosedBy4399.ts says why
]);

// ── Environment ───────────────────────────────────────────────────────────────

// projectRef and the access token are resolved LAZILY, inside liveQuery, rather
// than at module scope. The old module-scope `new URL(SUPABASE_URL)` threw at
// import time when SUPABASE_URL was unset — which meant merely importing this
// module (as the inverse auditor now does, to reuse parseMigration /
// fetchLiveSchema / liveQuery) could throw. With the derivation moved here the
// import is pure: only an actual liveQuery call touches the environment, and it
// does so after the env-presence check main() performs.
function resolveProjectRef(): string {
  const url = process.env.SUPABASE_URL;
  if (!url) throw new Error("SUPABASE_URL not set");
  return new URL(url).hostname.split(".")[0];
}

export async function liveQuery<T = Record<string, unknown>>(
  query: string,
): Promise<T[]> {
  const projectRef = resolveProjectRef();
  // Prefer SUPABASE_PROJECT_TOKEN (project-scoped, safe for CI) over the
  // personal SUPABASE_ACCESS_TOKEN so CI runners never need a developer account
  // token (mirrors the convention in scripts/check-db-triggers.sh).
  const accessToken =
    process.env.SUPABASE_PROJECT_TOKEN || process.env.SUPABASE_ACCESS_TOKEN;
  const res = await fetchWithThrottleRetry(
    `https://api.supabase.com/v1/projects/${projectRef}/database/query`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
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

// ── Live schema snapshot ──────────────────────────────────────────────────────


export async function fetchLiveSchema(): Promise<LiveSchema> {
  const [rels, cols, fns, idxs, pols, enums, trgs, rls, tgrants, rgrants, qfns, qrgrants] =
    await Promise.all([
    liveQuery<{ name: string; s: string }>(
      `select c.relname as name, n.nspname as s from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname <> 'information_schema' and left(n.nspname, 3) <> 'pg_' and c.relkind in ('r','p','v','m')`,
    ),
    liveQuery<{ t: string; c: string; s: string }>(
      `select table_name as t, column_name as c, table_schema as s
       from information_schema.columns where table_schema <> 'information_schema' and left(table_schema, 3) <> 'pg_'`,
    ),
    liveQuery<{ name: string; s: string }>(
      // BOTH schemas, tagged. `authz` holds the SECURITY DEFINER membership
      // predicates (2182, 2199, 2334, 2337, 2402, 2460); resolving only
      // `public` reported seven live functions as missing.
      `select p.proname as name, n.nspname as s from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'authz')`,
    ),
    liveQuery<{ name: string; s: string }>(
      `select indexname as name, schemaname as s from pg_indexes where schemaname <> 'information_schema' and left(schemaname, 3) <> 'pg_'`,
    ),
    liveQuery<{ t: string; p: string; s: string }>(
      // Realtime and private schemas also carry canonical policy claims.
      `select tablename as t, policyname as p, schemaname as s from pg_policies where schemaname <> 'information_schema' and left(schemaname, 3) <> 'pg_'`,
    ),
    liveQuery<{ e: string; v: string }>(
      `select t.typname as e, e.enumlabel as v
       from pg_type t join pg_enum e on e.enumtypid = t.oid
       join pg_namespace n on n.oid = t.typnamespace
       where n.nspname = 'public'`,
    ),
    // pg_trigger (NOT information_schema.triggers — that omits TRUNCATE
    // triggers). Trigger names are table-scoped in Postgres, so key by
    // table.trigger to avoid a same-named trigger on another table masking
    // a missing one.
    liveQuery<{ t: string; g: string }>(
      `select c.relname as t, tr.tgname as g
       from pg_trigger tr join pg_class c on c.oid = tr.tgrelid
       where not tr.tgisinternal`,
    ),
    // RLS is a table FLAG, not an object, which is why it was invisible here
    // until now: a table can sit with RLS off and every object claim still
    // resolve. relrowsecurity is the only thing that answers "did the ENABLE
    // actually happen" — including when the ENABLE was inside a conditional
    // block whose guard was false (see 2070 / post_event_links).
    liveQuery<{ name: string; s: string }>(
      `select c.relname as name, n.nspname as s from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname <> 'information_schema' and left(n.nspname, 3) <> 'pg_' and c.relkind in ('r','p') and c.relrowsecurity`,
    ),
    liveQuery<{ t: string; g: string; p: string; s: string }>(
      `select table_name as t, grantee as g, privilege_type as p, table_schema as s
       from information_schema.role_table_grants where table_schema <> 'information_schema' and left(table_schema, 3) <> 'pg_'`,
    ),
    // Table grants and ROUTINE grants are different catalogs. 18 of the 19
    // GRANT statements in src/migrations/ are GRANT EXECUTE ON FUNCTION, which
    // role_table_grants cannot see at all — modelling only table grants would
    // have covered 1 of 19 while reporting "GRANT" as a covered claim type.
    // `authz` as well as `public`, for the same reason the function query above
    // reads both: the membership predicates live in authz precisely because it
    // is outside PostgREST's db-schemas, and their migrations grant EXECUTE on
    // them there. Reading only `public` here, once the EXISTENCE check had been
    // widened, turned eight grants that ARE live into reported drift — see
    // LiveSchema.authzRoutineGrants for the measurement.
    liveQuery<{ r: string; g: string; s: string }>(
      `select routine_name as r, grantee as g, routine_schema as s
       from information_schema.role_routine_grants
       where routine_schema in ('public', 'authz') and privilege_type = 'EXECUTE'`,
    ),
    // Every OTHER non-system schema, schema-qualified: what a claim on
    // `memory_snapshot_private.enabled()` resolves against. See
    // LiveSchema.qualifiedFunctions.
    liveQuery<{ name: string; s: string }>(
      `select p.proname as name, n.nspname as s from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname not in ('public', 'authz', 'information_schema')
         and left(n.nspname, 3) <> 'pg_'`,
    ),
    liveQuery<{ r: string; g: string; s: string }>(
      `select routine_name as r, grantee as g, routine_schema as s
       from information_schema.role_routine_grants
       where routine_schema not in ('public', 'authz', 'information_schema')
         and left(routine_schema, 3) <> 'pg_' and privilege_type = 'EXECUTE'`,
    ),
  ]);

  // Everything is lower-cased for comparison: unquoted SQL identifiers fold to
  // lowercase anyway, and quoted ones (policy names) shouldn't produce
  // false positives over case alone.
  const lc = (s: string) => s.toLowerCase();
  return {
    relations: new Set(rels.map((r) => relationClaimKey(r.s, r.name))),
    columns: new Set(cols.map((r) => `${relationClaimKey(r.s, r.t)}.${lc(r.c)}`)),
    functions: new Set(fns.filter((r) => r.s === "public").map((r) => lc(r.name))),
    authzFunctions: new Set(fns.filter((r) => r.s === "authz").map((r) => lc(r.name))),
    indexes: new Set(idxs.map((r) => relationClaimKey(r.s, r.name))),
    policies: new Set(pols.map((r) => `${relationClaimKey(r.s, r.t)}.${lc(r.p)}`)),
    enums: new Set(enums.map((r) => lc(r.e))),
    enumValues: new Set(enums.map((r) => lc(`${r.e}.${r.v}`))),
    triggers: new Set(trgs.map((r) => lc(`${r.t}.${r.g}`))),
    rlsEnabled: new Set(rls.map((r) => relationClaimKey(r.s, r.name))),
    tableGrants: new Set(tgrants.map((r) => `${relationClaimKey(r.s, r.t)}.${lc(r.g)}.${lc(r.p)}`)),
    routineGrants: new Set(rgrants.filter((r) => r.s === "public").map((r) => lc(`${r.r}.${r.g}`))),
    authzRoutineGrants: new Set(rgrants.filter((r) => r.s === "authz").map((r) => lc(`${r.r}.${r.g}`))),
    collidingFunctionNames: new Set(
      [...new Set(fns.filter((r) => r.s === "public").map((r) => lc(r.name)))]
        .filter((n) => fns.some((r) => r.s === "authz" && lc(r.name) === n)),
    ),
    qualifiedFunctions: new Set(qfns.map((r) => lc(`${r.s}.${r.name}`))),
    qualifiedRoutineGrants: new Set(qrgrants.map((r) => lc(`${r.s}.${r.r}.${r.g}`))),
  };
}

// ── Migration parsing ─────────────────────────────────────────────────────────


const ident = String.raw`(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))`;
const qualIdent = String.raw`(?:(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)\.)?${ident}`;

function name(m: RegExpMatchArray, i = 1): string {
  return (m[i] ?? m[i + 1] ?? "").toLowerCase();
}

// qualIdent with the schema CAPTURED (group 1; the name is groups 2/3), for the
// function claims that must keep it — see LiveSchema.qualifiedFunctions.
const schemaQualIdent = String.raw`(?:("[^"]+"|[A-Za-z_][A-Za-z0-9_]*)\.)?${ident}`;

function tableKey(m: RegExpMatchArray, offset = 1): string {
  return relationClaimKey(m[offset], name(m, offset + 1));
}

function fnKey(m: RegExpMatchArray): string {
  return functionClaimKey(m[1], name(m, 2));
}

function stripSql(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * Given comment-stripped SQL and an offset at/just before an opening paren,
 * return the balanced parenthesized body (without the outer parens), or null.
 * Tracks single-quoted strings and dollar-quoted bodies so parens inside
 * literals don't unbalance the scan.
 */
function extractParenBody(src: string, from: number): string | null {
  let i = src.indexOf("(", from);
  if (i === -1) return null;
  // Give up if there is a statement terminator before the paren (e.g.
  // CREATE TABLE x AS SELECT …; with no column list).
  const between = src.slice(from, i);
  if (/[;]/.test(between)) return null;
  const start = i + 1;
  let depth = 1;
  i = start;
  while (i < src.length && depth > 0) {
    const ch = src[i];
    if (ch === "'") {
      // skip single-quoted string ('' escapes)
      i++;
      while (i < src.length) {
        if (src[i] === "'" && src[i + 1] === "'") i += 2;
        else if (src[i] === "'") break;
        else i++;
      }
    } else if (ch === "$") {
      const dq = /^\$[A-Za-z_]*\$/.exec(src.slice(i));
      if (dq) {
        const end = src.indexOf(dq[0], i + dq[0].length);
        if (end === -1) return null;
        i = end + dq[0].length - 1;
      }
    } else if (ch === "(") depth++;
    else if (ch === ")") depth--;
    i++;
  }
  if (depth !== 0) return null;
  return src.slice(start, i - 1);
}

const CONSTRAINT_KEYWORDS = new Set([
  "constraint",
  "primary",
  "unique",
  "foreign",
  "check",
  "exclude",
  "like",
]);

/** Extract declared column names from a CREATE TABLE body. */
function parseColumnDefs(body: string): string[] {
  // Split on top-level commas only.
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "'") {
      cur += ch;
      i++;
      while (i < body.length) {
        cur += body[i];
        if (body[i] === "'" && body[i + 1] === "'") { cur += body[++i]; }
        else if (body[i] === "'") break;
        i++;
      }
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);

  const cols: string[] = [];
  for (const part of parts) {
    const m = /^\s*(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))/.exec(part);
    if (!m) continue;
    const first = (m[1] ?? m[2]).toLowerCase();
    if (CONSTRAINT_KEYWORDS.has(first)) continue;
    cols.push(first);
  }
  return cols;
}

export function parseMigration(sql: string): Claim[] {
  const src = stripSql(sql);
  const claims: Claim[] = [];
  const add = (kind: Claim["kind"], key: string, label: string) =>
    claims.push({ kind, key: `${kind}:${key}`, label });

  const scan = (re: RegExp, fn: (m: RegExpMatchArray) => void) => {
    for (const m of src.matchAll(re)) fn(m);
  };

  // CREATE TABLE [IF NOT EXISTS] <name> ( <column defs> )
  scan(
    new RegExp(
      String.raw`create\s+table\s+(?:if\s+not\s+exists\s+)?${schemaQualIdent}`,
      "gi",
    ),
    (m) => {
      const table = tableKey(m);
      add("table", table, `table ${table}`);
      // Claim every column declared in the parenthesized body too, so a table
      // created live with a partial column set is still flagged.
      const body = extractParenBody(src, (m.index ?? 0) + m[0].length);
      if (body !== null) {
        for (const col of parseColumnDefs(body)) {
          add("column", `${table}.${col}`, `column ${table}.${col}`);
        }
      }
    },
  );

  // CREATE [OR REPLACE] [MATERIALIZED] VIEW <name>
  scan(
    new RegExp(
      String.raw`create\s+(?:or\s+replace\s+)?(?:materialized\s+)?view\s+(?:if\s+not\s+exists\s+)?${schemaQualIdent}`,
      "gi",
    ),
    (m) => add("view", tableKey(m), `view ${tableKey(m)}`),
  );

  // ALTER TABLE <t> ... ADD [COLUMN] [IF NOT EXISTS] <col> — possibly several
  // ADD COLUMN clauses in one statement.
  scan(
    new RegExp(
      String.raw`alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${schemaQualIdent}([\s\S]*?);`,
      "gi",
    ),
    (m) => {
      const table = tableKey(m);
      const body = m[4] ?? "";
      for (const cm of body.matchAll(
        new RegExp(
          String.raw`add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?${ident}`,
          "gi",
        ),
      )) {
        const col = name(cm);
        // skip ADD CONSTRAINT / ADD PRIMARY KEY etc.
        if (["constraint", "primary", "unique", "foreign", "check", "exclude"].includes(col)) continue;
        add("column", `${table}.${col}`, `column ${table}.${col}`);
      }
    },
  );

  // CREATE [OR REPLACE] FUNCTION <name>
  scan(
    new RegExp(
      String.raw`create\s+(?:or\s+replace\s+)?function\s+${schemaQualIdent}`,
      "gi",
    ),
    (m) => add("function", fnKey(m), `function ${fnKey(m)}`),
  );

  // CREATE [UNIQUE] INDEX [CONCURRENTLY] [IF NOT EXISTS] <name>
  scan(
    new RegExp(
      String.raw`create\s+(?:unique\s+)?index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?${ident}\s+on\s+(?:only\s+)?${schemaQualIdent}`,
      "gi",
    ),
    (m) => {
      const index = relationClaimKey(m[3], name(m));
      add("index", index, `index ${index}`);
    },
  );

  // CREATE POLICY <name> ON <table>
  scan(
    new RegExp(
      String.raw`create\s+policy\s+${ident}\s+on\s+${schemaQualIdent}`,
      "gi",
    ),
    (m) => {
      const pol = name(m, 1);
      const table = tableKey(m, 3);
      add("policy", `${table}.${pol}`, `policy "${pol}" on ${table}`);
    },
  );

  // CREATE TYPE <name> AS ENUM
  scan(
    new RegExp(String.raw`create\s+type\s+${qualIdent}\s+as\s+enum`, "gi"),
    (m) => add("enum", name(m), `enum ${name(m)}`),
  );

  // ALTER TYPE <name> ADD VALUE [IF NOT EXISTS] '<value>'
  scan(
    new RegExp(
      String.raw`alter\s+type\s+${qualIdent}\s+add\s+value\s+(?:if\s+not\s+exists\s+)?'([^']+)'`,
      "gi",
    ),
    (m) => {
      const enumName = name(m);
      const value = m[3];
      add("enumvalue", `${enumName}.${value}`, `enum value ${enumName}.${value}`);
    },
  );

  // CREATE [OR REPLACE] TRIGGER <name> ... ON <table> — keyed by
  // table.trigger because trigger names are only unique per table.
  scan(
    new RegExp(
      String.raw`create\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\s+${ident}[\s\S]*?\son\s+${qualIdent}`,
      "gi",
    ),
    (m) => {
      const trg = name(m, 1);
      const table = name(m, 3);
      add("trigger", `${table}.${trg}`, `trigger ${trg} on ${table}`);
    },
  );

  // ── ALTER TABLE … ENABLE ROW LEVEL SECURITY ─────────────────────────────────
  //
  // Deliberately matched in the RAW (comment-stripped) text, which means it also
  // matches inside EXECUTE '…' strings. That is the point rather than an
  // accident: 2070 enables RLS exclusively through
  // `EXECUTE 'ALTER TABLE public.X ENABLE ROW LEVEL SECURITY'` inside
  // to_regclass-guarded DO blocks, so a parser that only saw top-level
  // statements would claim nothing for the twelve tables that migration exists
  // to protect — including post_event_links, the case that motivated this.
  //
  // Claiming from inside a conditional is safe because the diff below refuses
  // to report a claim whose table does not exist: "declared for a table nobody
  // created" is not drift.
  scan(
    new RegExp(
      String.raw`alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${schemaQualIdent}\s+enable\s+row\s+level\s+security`,
      "gi",
    ),
    (m) => add("rls", tableKey(m), `row level security on ${tableKey(m)}`),
  );

  // ── GRANT <privs> ON [TABLE] <table> TO <role> ──────────────────────────────
  // ON FUNCTION / SCHEMA / SEQUENCE / ALL TABLES are excluded here and the
  // function form is handled separately below.
  scan(
    new RegExp(
      String.raw`grant\s+([a-z, ]+?)\s+on\s+(?!function|schema|sequence|all)(?:table\s+)?${schemaQualIdent}\s+to\s+([a-z_][a-z0-9_]*)`,
      "gi",
    ),
    (m) => {
      const privsRaw = m[1].toLowerCase();
      const table = tableKey(m, 2);
      const grantee = m[5].toLowerCase();
      const privs = /\ball\b/.test(privsRaw)
        ? ["select", "insert", "update", "delete", "truncate", "references", "trigger"]
        : privsRaw.split(",").map((x) => x.trim()).filter(Boolean);
      for (const priv of privs) {
        add(
          "grant",
          `${table}.${grantee}.${priv}`,
          `grant ${priv} on ${table} to ${grantee}`,
        );
      }
    },
  );

  // ── GRANT EXECUTE ON FUNCTION <fn>(<args>) TO <role> ────────────────────────
  // Keyed by function NAME only, matching how the "function" claim kind is keyed
  // (the live side reads pg_proc.proname). Overloads therefore collapse to one
  // claim; that is a known imprecision, stated rather than hidden.
  scan(
    new RegExp(
      String.raw`grant\s+execute\s+on\s+function\s+${schemaQualIdent}\s*\([^)]*\)\s*to\s+([a-z_][a-z0-9_]*)`,
      "gi",
    ),
    (m) => {
      const fn = fnKey(m);
      const grantee = m[4].toLowerCase();
      add("grantfn", `${fn}.${grantee}`, `grant execute on ${fn}() to ${grantee}`);
    },
  );

  return claims;
}

// ── Diff ──────────────────────────────────────────────────────────────────────


// ── Main ──────────────────────────────────────────────────────────────────────
//
// The audit runs only when this file is the process ENTRYPOINT (audit:schema),
// never on import. The inverse auditor (auditLiveVsCanonical.ts) imports this
// module for parseMigration / fetchLiveSchema / liveQuery, and that import must
// not fetch a schema, read a directory, or exit — only an actual `main()` call
// may. The env-presence check and projectRef derivation live here (not at module
// scope) for the same reason; the output for the audit:schema entrypoint is
// unchanged.

/** The migration applier. It owns the order of the chain and the reading of ORDER_OVERRIDES.json. */
const APPLIER = resolve(__dir, "../../../../scripts/src/apply-migrations.ts");

interface ApplierSurface {
  listMigrationFiles(dir: string): string[];
  readOrderOverrides(dir: string): Array<{ skip?: string; superseded_by?: string[] }>;
  orderMigrations(files: readonly string[], overrides: readonly unknown[]): string[];
}

/**
 * What the chain as a whole says about this database, beyond what each file claims by itself: the
 * files that are never applied, the table grants that a recorded migration took back
 * (lib/withdrawnTableGrants.ts), and the limits of owner decision D1 that are recorded here and do
 * not hold. Without a ledger nothing is known to have run, so every grant is still promised.
 */
async function readChain(): Promise<{ skips: Map<string, string[]>; retired: Map<string, string>; withdrawn: Map<string, string>; open: OpenLimit[] }> {
  const applier = (await import(APPLIER)) as ApplierSurface;
  const dir = MIGRATION_DIRS[0]!;
  const overrides = applier.readOrderOverrides(dir);
  const skips = new Map(overrides.flatMap((o) => (o.skip ? [[o.skip, o.superseded_by ?? []] as const] : [])));
  const ledger = await liveQuery("select 1 as present where to_regclass('public.schema_migration_ledger') is not null");
  if (ledger.length === 0) return { skips, retired: new Map(), withdrawn: new Map(), open: [] };
  const recorded = await liveQuery<{ filename: string; checksum: string }>("select filename, checksum from public.schema_migration_ledger");
  const chain = applier.orderMigrations(applier.listMigrationFiles(dir), overrides)
    .filter((name) => !SKIP_FILES.has(name))
    .map((name) => ({ name, sql: readFileSync(join(dir, name), "utf8") }));
  const digests = new Map(recorded.map(r => [r.filename, r.checksum]));
  const verified = new Set(chain.filter(f => digests.get(f.name) === createHash("sha256").update(f.sql).digest("hex")).map(f => f.name));
  const [proof] = await liveQuery<RetirementProof>(RETIREMENT_SQL);
  if (!proof) throw new Error("Missing successor proof");
  return {
    skips,
    retired: retiredClaims(verified, proof),
    withdrawn: withdrawnTableGrants(chain, new Set(recorded.map((r) => r.filename))),
    open: await liveQuery<OpenLimit>(OPEN_LIMITS_SQL),
  };
}

async function main(): Promise<void> {
  runFrozenDirGuards();

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const ACCESS_TOKEN =
    process.env.SUPABASE_PROJECT_TOKEN || process.env.SUPABASE_ACCESS_TOKEN;
  if (!SUPABASE_URL || !ACCESS_TOKEN) {
    console.error(
      "ERROR: SUPABASE_URL and a Supabase token must be set.\n" +
        "       Set SUPABASE_PROJECT_TOKEN (project-scoped, preferred for CI)\n" +
        "       or SUPABASE_ACCESS_TOKEN (personal access token).\n" +
        "       Run from artifacts/api-server with the .env loaded, or export them manually.",
    );
    process.exit(2);
  }

  const projectRef = new URL(SUPABASE_URL).hostname.split(".")[0];
  console.log(
    `Auditing migrations against live schema (project ${projectRef}) …`,
  );

  let live: LiveSchema;
  try {
    live = await fetchLiveSchema();
  } catch (err) {
    console.error(
      `ERROR: failed to fetch live schema: ${(err as Error).message}`,
    );
    process.exit(2);
  }

  let chain: Awaited<ReturnType<typeof readChain>>;
  try {
    chain = await readChain();
  } catch (err) {
    console.error(`ERROR: failed to read the migration order or the ledger: ${(err as Error).message}`);
    process.exit(2);
  }
  const notExpected = new Set([...ALLOWLIST, ...chain.withdrawn.keys()]);
  const takenBack = new Map<string, string>(); // what the NOTE below says about each grant

  let totalClaims = 0;
  let filesWithGaps = 0;
  let missingCount = 0;
  const missingKeys = new Set<string>();
  let filesAudited = 0;

  const authzOnly: string[] = [];
  // Conditional claims that did not apply to THIS database, and the entries
  // that matched a real claim. Both are reported: an exemption nobody can see
  // in the output is an exemption nobody can review.
  const notApplicable: string[] = [];
  const conditionalMatched = new Set<string>();
  for (const dir of MIGRATION_DIRS) {
    let files: string[];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    } catch {
      continue; // dir may not exist
    }
    console.log(`\n── ${dir}`);
    for (const file of files) {
      if (SKIP_FILES.has(file)) {
        console.log(`  ⤳ ${file} (skipped: known superseded/drifted)`);
        continue;
      }
      const successors = dir === MIGRATION_DIRS[0] ? chain.skips.get(file) : undefined;
      if (successors) {
        console.log(`  ⤳ ${file} (skipped by ORDER_OVERRIDES.json: never applied; superseded by ${successors.join(", ")})`);
        continue;
      }
      filesAudited++;
      const claims = parseMigration(readFileSync(join(dir, file), "utf8"));
      totalClaims += claims.length;
      // Collected, not silenced: a function claim that resolves ONLY in authz
      // is not drift, but it is also not what the claim's text says, and a
      // reader deserves to be told which ones those are.
      for (const c of claims) {
        if (c.kind !== "function") continue;
        const name = c.key.slice("function:".length);
        if (!live.functions.has(name) && live.authzFunctions.has(name)) {
          authzOnly.push(`${file}: ${name}`);
        }
      }
      // Conditional claims are resolved in lib/conditionalClaims.ts, which is
      // importable and under test; this script only reports what it decides.
      const part = partitionClaims(file, claims, live, notExpected);
      for (const c of claims) {
        const by = chain.withdrawn.get(c.key);
        if (by && !ALLOWLIST.has(c.key)) takenBack.set(c.key, `${c.label}: taken back by ${by}${isMissing(c, live) ? "" : ", AND STILL THERE"}`);
      }
      for (const m of part.matched) conditionalMatched.add(m);
      notApplicable.push(...part.notApplicable);
      const missing = part.missing.filter(c => {
        const by = chain.retired.get(file + "|" + c.key);
        if (by) takenBack.set(c.key, c.label + ": superseded by " + by);
        return !by;
      });
      if (missing.length > 0) {
        filesWithGaps++;
        missingCount += missing.length;
        for (const claim of missing) missingKeys.add(claim.key);
        console.log(`  ✖ ${file}`);
        for (const c of missing) console.log(`      missing ${c.label}`);
      }
    }
  }

  if (authzOnly.length > 0) {
    console.log(
      `\nNOTE: ${authzOnly.length} function claim(s) resolved in \`authz\`, not \`public\`. ` +
        "Not drift — `authz` is outside PostgREST's db-schemas, which is why the " +
        "membership predicates live there — but the claim does not say so, and this " +
        "auditor is name-keyed, so it cannot tell an intentional authz function from " +
        "one that was supposed to be in public:",
    );
    for (const a of authzOnly) console.log(`  · ${a}`);
  }

  // The one case where name-keying can hide real drift, reported rather than
  // assumed away: a function name present in BOTH schemas. A grantfn claim on
  // such a name is satisfied by a grant on EITHER, so a missing authz grant is
  // invisible if the public twin carries it. That is not hypothetical — it is
  // exactly what happened to `is_accepted_trip_member` in the run that found
  // the public-only grant catalogue.
  if (live.collidingFunctionNames.size > 0) {
    console.log(
      `\nNOTE: ${live.collidingFunctionNames.size} function name(s) exist in BOTH \`public\` and ` +
        "`authz`. Claims here are name-keyed, so an existence or grant claim on one of these " +
        "is satisfied by EITHER schema and this auditor cannot say which — a missing grant on " +
        "the authz copy would be masked by the public one:",
    );
    for (const n of [...live.collidingFunctionNames].sort()) console.log(`  · ${n}`);
  }

  if (takenBack.size > 0) {
    console.log(
      `\nNOTE: ${takenBack.size} table grant(s) of older migrations are no longer promised, because a later ` +
        "migration that this database records takes them back:",
    );
    for (const line of [...takenBack.values()].sort()) console.log(`  · ${line}`);
  }

  if (notApplicable.length > 0) {
    console.log(
      `\nNOTE: ${notApplicable.length} conditional claim(s) did not apply to this database. ` +
        "These migrations repair objects that exist only where an out-of-band programme was " +
        "installed; where it was not, the file correctly creates nothing. Enforced in full " +
        "wherever the precondition holds — see CONDITIONAL_CLAIMS:",
    );
    for (const n of notApplicable) console.log(`  · ${n}`);
  }

  // STALENESS: an entry that matches no claim is a dead exemption, and a dead
  // exemption is how a real gap gets carried for months. Fail rather than warn.
  const staleConditional = staleEntries(conditionalMatched);
  if (staleConditional.length > 0) {
    console.error(
      `\n✖ ${staleConditional.length} CONDITIONAL_CLAIMS entr(y/ies) matched no claim in the ` +
        "migration named. The file no longer claims that object (or was renamed), so the entry " +
        "is exempting nothing and must be deleted or corrected:",
    );
    for (const x of staleConditional) console.error(`  · ${x.file} → ${x.key}`);
    process.exit(1);
  }

  console.log(
    `\nAudited ${filesAudited} migration files, ${totalClaims} claimed objects.`,
  );
  // The one question about a grant that must NOT be there: owner decision D1.
  const limits = limitsVerdict(chain.open);
  if (!limits.ok) for (const line of limits.detail) console.error(`✖ ${line}`);
  if (missingCount > 0) {
    console.error(
      `✖ ${missingCount} missing claim(s) across ${filesWithGaps} file(s). ` +
        migrationGapAdvice(missingKeys),
    );
  }
  const code = auditExitCode(missingCount, limits.ok);
  if (code !== 0) process.exit(code);
  console.log("✔ Live schema contains every object claimed by the migrations.");
  process.exit(0);
}

// Entrypoint gate: run the audit only when invoked directly (audit:schema),
// so importing this module for its exports runs nothing.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}

export { isMissing };
export type { Claim, LiveSchema };
