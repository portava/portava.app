#!/usr/bin/env node
//
// check-guard-coverage.mjs — who is actually behind the chokepoint.
//
// Plain node, builtins only, no dependencies, no network, no node_modules.
//
// ─────────────────────────────────────────────────────────────────────────────
// WHY THIS EXISTS
// ─────────────────────────────────────────────────────────────────────────────
//
// src/lib/ciSupabaseGuard.mjs is described as THE CHOKEPOINT: the first thing
// that executes inside every process that can reach Supabase. That description
// is true of the processes that IMPORT IT, and of no others. It is an opt-in
// chokepoint, and nothing counted who opted in.
//
// At the time this check was written: NINE files import it. Roughly thirty more
// files under src/ name a Supabase credential env var or call createClient()
// and do not. Reading the guard's own header, one would conclude the set of
// database-reaching entry points is eight; it is not, and the difference was
// invisible because nobody was counting.
//
// So this check counts. Every file under src/ that can reach Supabase must
// either import the guard or appear on EXEMPT below WITH A WRITTEN REASON. The
// list is in this file, in source, where a diff shows it — not in a config, not
// derived, not inferred.
//
// ─────────────────────────────────────────────────────────────────────────────
// WHAT AN EXEMPTION MEANS. READ THIS BEFORE ADDING ONE.
// ─────────────────────────────────────────────────────────────────────────────
//
// AN EXEMPTION MEANS THE FILE IS UNGUARDED. IT DOES NOT MEAN THE FILE IS SAFE.
//
// An exempt file that is handed SUPABASE_URL pointing at production will talk
// to production. Nothing stops it. The exemption is a statement that CI never
// invokes it, so CI cannot be the thing that points it at production — it says
// nothing whatsoever about a human running it from a laptop with a production
// .env, which is exactly how most of the backfill and repair tooling below is
// normally run and exactly how it would destroy production data.
//
// The rule for CI is absolute and is enforced below: anything on the CI surface
// that can reach Supabase must import the guard. Exemption is available only to
// files CI does not invoke.
//
// ─────────────────────────────────────────────────────────────────────────────
// VACUITY IS FAILURE
// ─────────────────────────────────────────────────────────────────────────────
//
// A check that examines nothing passes trivially, and this repo has already
// been bitten by a rule whose subject shrank to the empty set while it kept
// printing a green count. So: an empty EXEMPT list, zero files scanned, zero
// reachable files, an empty CI surface, an exempt entry with no reason, an
// exempt entry naming a file that does not exist or is not reachable, and an
// unparseable source file are each a non-zero exit.
//
// Exit 0 only if every reachable file is guarded or exempt-with-reason, and
// every exemption is still true. Exit 1 otherwise.

import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, resolve, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));

// WHICH TREE IS JUDGED: this checkout, or the copy of artifacts/api-server named
// by `--package-root <dir>`. guardCoverageReachability.test.ts names one, to put
// its probe files into a copy: a probe in the real src/ is seen by every other
// test that walks src/ at that moment, and is gone when that test reads it.
// An argument and not an environment variable, so that nothing a job exports can
// point this check away from the checkout. Anything else on the command line is
// refused, so that a misspelt option cannot pass for a judged folder.
const args = process.argv.slice(2);
if (args.length > 0 && !(args.length === 2 && args[0] === '--package-root' && args[1] !== '')) {
  console.error(
    `::error::check-guard-coverage takes no argument, or --package-root <dir>. Got: ${JSON.stringify(args)}`,
  );
  process.exit(1);
}
const PKG_ROOT = resolve(args[1] ?? join(HERE, '..')); // artifacts/api-server
const REPO_ROOT = resolve(PKG_ROOT, '..', '..');
const SRC = join(PKG_ROOT, 'src');

// ─────────────────────────────────────────────────────────────────────────────
// THE TWO FRONT DOORS, AND THE MODULE BEHIND THEM.
//
// There is one policy implementation and two ways in. The difference between
// them is a hard-coded constant at each call site, and it is the whole of the
// difference between "the sanctioned CI project, or exit 2" and "that, or —
// outside CI, on a deliberate request — a read-only audit of declared
// production".
//
// The scoping rule this file enforces is what makes that safe: the write-
// capable entry points import the STRICT door, and the read-only capability is
// not reachable from them because it is not in the module they import. That is
// only true while the importer sets stay as declared below, so they are
// checked here on every run rather than assumed.
// ─────────────────────────────────────────────────────────────────────────────
const GUARD_REL = 'src/lib/ciSupabaseGuard.mjs';
const READONLY_GUARD_REL = 'src/lib/ciProdReadOnlyAuditGuard.mjs';
const POLICY_REL = 'src/lib/supabaseTargetPolicy.mjs';

/** The guard's own machinery. It is not its own client. */
const GUARD_MACHINERY = new Set([
  GUARD_REL,
  READONLY_GUARD_REL,
  POLICY_REL,
  'src/lib/ciSupabaseGuard.d.mts',
  'src/lib/ciProdReadOnlyAuditGuard.d.mts', 'src/lib/localTarget.mjs',
]);

/** Only these two may import the policy module. Everything else uses a door. */
const FRONT_DOORS = new Set([GUARD_REL, READONLY_GUARD_REL]);

const problems = [];
const notes = [];
function problem(msg) {
  problems.push(msg);
  console.error(`::error::${msg}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// REACHABILITY. What "can reach Supabase" means here, stated so it can be
// argued with.
//
// A file is REACHABLE if it does either of these in its own text:
//
//   * names one of the Supabase credential environment variables, or
//   * calls createClient(  — the supabase-js constructor.
//
// This is deliberately DIRECT reachability, not transitive. Transitive
// reachability through src/lib/supabase.ts's getServiceClient() covers nearly
// three hundred files — every route module in the server — and putting the
// guard behind that factory is explicitly rejected in the guard's own header,
// because it would refuse to let the production API server boot, and the
// production API server is SUPPOSED to talk to production. A rule whose remedy
// is known to be wrong is not a rule worth stating, so the transitive set is
// out of scope here and is named in DOES-NOT-COVER at the bottom of this file.
// ─────────────────────────────────────────────────────────────────────────────
const SUPABASE_CREDENTIAL_ENV_NAMES = [
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_SERVICE_KEY',
  'SUPABASE_ANON_KEY',
  'SUPABASE_PROJECT_TOKEN',
  'SUPABASE_ACCESS_TOKEN',
  'EXPO_PUBLIC_SUPABASE_URL',
  'EXPO_PUBLIC_SUPABASE_ANON_KEY',
];
const CREDENTIAL_NAME_RE = new RegExp(
  `(?:^|[^A-Za-z0-9_])(?:${SUPABASE_CREDENTIAL_ENV_NAMES.join('|')})(?![A-Za-z0-9_])`,
);
const CREATE_CLIENT_RE = /(?:^|[^A-Za-z0-9_$.])createClient[ \t]*\(/;

/**
 * The file with its comments removed, for the reachability scan.
 *
 * A credential name inside a comment is not a use of that credential, and a
 * `createClient(` inside a comment constructs nothing. Scanning the raw text
 * classified 32 unit tests as able to reach Supabase because their header says
 * how to RUN them. That is a guard failing on correct code, which is how guards
 * get deleted.
 *
 * Deliberately conservative in the direction that keeps the guarded set LARGER:
 * string literals are NOT parsed, so a `//` inside a string (a URL, say)
 * truncates the rest of that line — which can only ever make this script see
 * LESS credential usage on that line than is there... except that the whole
 * point is the opposite direction, so read that again: dropping the tail of a
 * line can only cause a file to be classified UNREACHABLE that should have been
 * REACHABLE. That is the one way this can be wrong, and it is bounded to lines
 * where a string literal contains `//` AND a credential name appears after it
 * on the same line. No file in the tree does that today; the CI-surface rule
 * below and the exemption list are the backstop if one ever does.
 */
function stripComments(text) {
  let out = '';
  let inBlock = false;
  for (const raw of text.split('\n')) {
    let line = raw;
    if (inBlock) {
      const end = line.indexOf('*/');
      if (end === -1) { out += '\n'; continue; }
      line = line.slice(end + 2);
      inBlock = false;
    }
    // Whichever opens FIRST wins. This file carries its own copy of the
    // stripper because it is .mjs and cannot import the .ts one; it therefore
    // also carried the .ts one's bug — scanning for '/*' before '//' let an
    // ordinary line comment containing a glob or URL open a block comment that
    // ran to the next '*/' anywhere in the file, blanking real code. See
    // src/scripts/lib/stripComments.ts and src/test/stripComments.test.ts,
    // which is the test for the shared one; this copy must stay in step.
    for (;;) {
      const block = line.indexOf('/*');
      const lineComment = line.indexOf('//');
      if (block === -1 && lineComment === -1) break;
      if (lineComment !== -1 && (block === -1 || lineComment < block)) {
        line = line.slice(0, lineComment);
        break;
      }
      const end = line.indexOf('*/', block + 2);
      if (end === -1) { line = line.slice(0, block); inBlock = true; break; }
      line = line.slice(0, block) + line.slice(end + 2);
    }
    out += line + '\n';
  }
  return out;
}

/** An `import "…/ciSupabaseGuard.mjs";` statement — not a mention of the name. */
const GUARD_IMPORT_RE = /^[ \t]*import[ \t]+["'][^"']*ciSupabaseGuard\.mjs["'][ \t]*;?[ \t]*$/m;
/** The same, for the read-only audit front door. */
const READONLY_GUARD_IMPORT_RE =
  /^[ \t]*import[ \t]+["'][^"']*ciProdReadOnlyAuditGuard\.mjs["'][ \t]*;?[ \t]*$/m;
/** Any guard, for the "is it the first import" question. */
const ANY_GUARD_IMPORT_RE = /ciSupabaseGuard\.mjs|ciProdReadOnlyAuditGuard\.mjs|localTargetGuard\.mjs/;
/**
 * Any reference to the policy module in a module specifier. Deliberately looser
 * than the two above — it matches a quoted path anywhere, so a multi-line
 * `import { … } from "./supabaseTargetPolicy.mjs"` and a dynamic
 * `await import("…/supabaseTargetPolicy.mjs")` are both caught. Prose mentions
 * of the filename are not quoted and do not match.
 */
const POLICY_IMPORT_RE = /["'][^"']*supabaseTargetPolicy\.mjs["']/;
/** Any ESM import statement, used to check the guard import comes FIRST. */
const ANY_IMPORT_RE = /^[ \t]*import[ \t]+(?:["']|[A-Za-z_$*{])/;

// ─────────────────────────────────────────────────────────────────────────────
// THE READ-ONLY AUDIT LIST. Who may import the read-only front door.
//
// Importing READONLY_GUARD_REL is a capability: outside CI, with a deliberate
// intent variable, that process may point itself at declared PRODUCTION. It is
// granted to the files listed below and to nothing else, and both directions are
// enforced below — an unlisted importer fails, and a listed file that stops
// importing it fails.
//
// THE REASON IS THE SAME FOR ALL FOUR AND IT IS A FACT ABOUT THEIR SQL: each
// issues SELECTs and nothing else. That was established by reading them, not by
// a static rule, and THIS CHECK DOES NOT RE-ESTABLISH IT — no pattern here
// inspects the SQL a script sends. What this check does is make that set a
// closed, reviewable set, so that granting the capability to a fifth file is a
// diff in this list rather than an import nobody notices.
//
// If one of these four ever gains an INSERT, UPDATE, DELETE, DDL statement or
// auth-admin call, the fix is to move its first import back to GUARD_REL and
// delete its entry here, in the same change.
// ─────────────────────────────────────────────────────────────────────────────
const READ_ONLY_AUDIT_ENTRY_POINTS = [
  {
    file: 'src/scripts/auditMigrationsVsLive.ts',
    reason:
      'Reads the live schema through the Management API with SELECTs on pg_class, information_schema.columns, ' +
      'pg_proc, pg_indexes, pg_policies, pg_type/pg_enum and pg_trigger, and diffs them against migration files ' +
      'on disk. Auditing production is its purpose: the drift list in docs/migrations.md came from it.',
  },
  {
    file: 'src/scripts/auditLiveVsCanonical.ts',
    reason:
      'The INVERSE of audit:schema (audit:live-unexplained): issues only SELECTs to build the live-vs-canonical ' +
      'census and errors on any live object the canonical model does not explain. Everything it sends is a read: ' +
      'pg_class with relkind, information_schema.columns, pg_proc with pg_get_function_identity_arguments (extension' +
      '-owned excluded via pg_depend), pg_indexes, pg_policies including qual/with_check/roles, pg_type/pg_enum, ' +
      'pg_trigger, pg_constraint, pg_extension, information_schema.role_table_grants/role_column_grants/' +
      'role_routine_grants, and server_version_num. It reuses the forward auditor transport and writes no file — in ' +
      'particular no .sql under src/migrations. No INSERT/UPDATE/DELETE/DDL or auth-admin call anywhere.',
  },
  {
    file: 'src/scripts/reportDiscoveryServePoints.ts',
    reason:
      'One SELECT on rank_events (features, session_id, served_at) filtered to surface=discovery, ' +
      'event_type IS NULL and a served_at window, tallied in memory. The corpus predicate is event_type ' +
      'IS NULL and NOT outcome=impression: rank_events is mutable state, the outcome route upgrades a ' +
      "served row's outcome in place, and the old outcome filter therefore dropped every serve that " +
      'converted — differentially, against the serve points that rank. It answers the question P1 Stage 0 ' +
      'exists to answer — what fraction of discovery serves reached a ranker — and that is a question about ' +
      'production, since the whole finding is that the ranked path scarcely runs there. It writes nothing and ' +
      'prints a verdict for a human to act on; the D5 revisit clause is the action it feeds.',
  },
  {
    file: 'src/scripts/reportDiscoveryDivergence.ts',
    reason:
      'One SELECT on discovery_shadow_serves (serve_point, sort_by, cohort_reason, page_size, ' +
      'legacy_total, pde_total, overlap_count, displaced_count, top_changed, legacy_ms, pde_ms, ' +
      'pde_suppressed_writes) filtered to an observed_at window, aggregated in memory. It answers the P1 ' +
      'Stage-3 question — how differently would PDE order discovery, and at what cost — which is a question ' +
      'about production. It writes nothing and prints numbers for a human to weigh before Stage 4 flips pde.',
  },
  {
    file: 'src/scripts/reportIntelFunnel.ts',
    reason:
      'FOUR SELECTs, all reads, each windowed by its own timestamp and tallied in memory: ' +
      'intel_observations (actor_id, subject_id, claim_type, moderation_state, observed_at, expires_at) by ' +
      'observed_at; intel_claims (subject_id, claim_type, status, observed_at) by observed_at; ' +
      'intel_state_snapshots (privacy_eligible, confidence_band, expires_at) by computed_at; and ' +
      'intel_confirmations (stance) by created_at. It answers the IG-09 question — how much of what capture ' +
      'produces survives to a servable Live label, and why the rest is suppressed — which is a question about ' +
      'production, since the Da Nang pilot runs there. The privacy-gate suppression reason is RE-DERIVED in ' +
      'memory (no extra query): evaluatePrivacy is re-run over the live-eligible claims already fetched. It ' +
      'writes nothing and issues no INSERT/UPDATE/DELETE/DDL or auth-admin call; it prints a funnel and a ' +
      'fail-closed (never-certifiable-from-here) density-gate readout for a human to act on.',
  },
  {
    file: 'src/scripts/reportIntelLineageAudit.ts',
    reason:
      'ONE SELECT, one table, no writes: intel_state_snapshot_versions (id, subject_id, zone_id, claim_type, ' +
      'confidence, confidence_band, confidence_components, algorithm_version, generated_at), optionally ' +
      'narrowed by generated_at and subject_id, ordered by generated_at desc and row-limited. Every stored ' +
      'row is then re-scored IN MEMORY through the same lib/confidenceScore path the writer used and compared ' +
      'with what was stored. It answers the §1 / Appendix B question — is the lineage every projection writes ' +
      'actually replayable — which is a question about production, since only production rows carry real ' +
      'lineage. It issues no INSERT/UPDATE/DELETE/DDL, no RPC and no auth-admin call, and deliberately does ' +
      'NOT repair a diverged row: a divergence is the evidence that the row and the code disagree, and ' +
      '"fixing" it would destroy that evidence. It prints a tally and exits non-zero on divergence, or on an ' +
      'EMPTY scan (zero rows proves nothing and must never read as a pass).',
  },
  {
    file: 'src/scripts/auditShadowAppendOnly.ts',
    reason:
      'Three SELECTs through the Management API — pg_class for relrowsecurity, ' +
      'information_schema.role_table_grants for the privilege set, and pg_trigger for the append-only ' +
      'triggers — on the single table discovery_shadow_serves. It writes nothing and mutates nothing; it ' +
      'deliberately does NOT attempt an UPDATE or a TRUNCATE to prove the property, because an audit may not ' +
      'mutate production to test it. It exists because audit:schema checks that each grant a migration CLAIMS ' +
      'is PRESENT, which is not the same as checking the privilege set is EXACTLY what was claimed: it cannot ' +
      'see excess privilege and does not model REVOKE at all. Migration 2092 claimed service_role held INSERT ' +
      'and SELECT "and nothing else"; both were present, five more were too, and every gate went green. That ' +
      'is a question about production specifically, since the append-only guarantee D7=A rests on is a ' +
      'property of the live catalog and of nothing else.',
  },
  {
    file: 'src/scripts/checkMissingLiveColumns.ts',
    reason:
      'Two SELECTs — information_schema.columns and pg_class — diffed against columns parsed out of migration ' +
      'files. It exists to catch the class of failure where a column a route writes is absent live, which is ' +
      'a question about production and is answered nowhere else.',
  },
  {
    file: 'src/scripts/checkMediaObjects.ts',
    reason:
      'Two SELECTs: a join of post_media against storage.objects for dangling rows, and a count of orphan ' +
      'objects. It reconciles rows against the bucket and changes neither — the remedy it prints is for a human ' +
      'to choose. Production is where its 114 broken images were found.',
  },
  {
    file: 'src/scripts/reportMigrationInventory.ts',
    reason:
      'FOUR SELECTs, all reads: two to_regclass() existence probes for the two ledger tables; ' +
      '`select filename, checksum, applied_by, applied_at, notes from public.schema_migration_ledger`; ' +
      '`select version, name from supabase_migrations.schema_migrations`; and ' +
      '`select table_schema, table_name, column_name, is_nullable, column_default, data_type from ' +
      'information_schema.columns` over every non-system schema (public AND authz — reading only public ' +
      'would report every authz object absent). Neither ledger read carries a WHERE ' +
      'clause, deliberately — a band filter cannot be expressed in SQL over either table without ' +
      "producing a wrong answer (a text `>=` on the CLI table's mixed-format version column excludes " +
      "every post-cutover row; a numeric cast over the hand ledger's filename scoops up imported files " +
      'whose names begin with a 14-digit instant), so the rows come back whole and the banding happens ' +
      'in memory over parsed serials. It reports ledger evidence and observed schema state as separate ' +
      'dimensions and writes NOTHING: no INSERT/UPDATE/DELETE/DDL, no RPC, no auth-admin call, and in ' +
      'particular no ledger row — when it finds something that needs writing it prints that fact and ' +
      'exits 3. Production is the only place its question can be settled: the inventory it replaces ' +
      'reported that production carried ZERO ledger rows at or above 2890, and production carried 20.',
  },
  {
    file: 'src/scripts/checkAuthorizationContract.ts',
    reason:
      'The client-write authorization regression guard (check:authorization-contract). Reads the live ' +
      'authorization state through the Management API with three SELECTs — ' +
      'information_schema.role_table_grants, information_schema.column_privileges, and pg_policy joined to ' +
      'pg_class/pg_namespace/pg_roles — and diffs them against the approved contract in ' +
      'src/security/authorization-contract.json. It writes nothing and mutates nothing; auditing the live ' +
      'grant/RLS boundary is its entire purpose, so a migration that reopens one of the 2144-2154 holes ' +
      'fails CI. The pure model/evaluator live in src/security/authorizationContract.ts (no DB contact).',
  },
  {
    file: 'src/scripts/checkWritePathColumns.ts',
    reason:
      'Named for what it READS, not what it does: it extracts insert/upsert/update call sites from the ' +
      'TypeScript AST of src/routes and src/services and performs none of them. Its only database contact is ' +
      'three SELECTs — information_schema.columns, pg_class, and the one-row @portava profile smoke test.',
  },
  {
    file: 'src/scripts/checkDiscoveryCacheKeys.ts',
    reason:
      'Diagnostic for the Discovery cache-vs-ranking question. Sends seven statements, all reads: ' +
      'Q_CACHE_TOTALS, Q_AGE_BUCKETS, Q_TTL_SPAN, Q_TOP_DESTINATIONS and Q_KEYS_PER_CATEGORY are ' +
      'SELECTs over public.discovery_cache; Q_RANK_EVENTS_BY_SURFACE and Q_RANK_EVENTS_DISCOVERY_24H ' +
      'are a SELECT and a WITH-prefixed SELECT aggregating public.rank_events. No INSERT/UPDATE/DELETE ' +
      'and no .insert/.update/.upsert/.delete/.rpc call anywhere in the file. Auditing PRODUCTION is ' +
      'the point: the cache-dominance figure it reports is meaningless against an empty CI project.',
  },
  {
    file: 'src/scripts/check-media-bucket-privacy.ts',
    reason:
      'Reports the public/private state of the media buckets against the media_private_buckets_enabled flag ' +
      '(audit SEC-02). Everything it sends, in full: ONE PostgREST SELECT of feature_flags.enabled for that one ' +
      'flag, and storage.getBucket for each of post-media and profile-media. No INSERT/UPDATE/DELETE, no ' +
      '.insert/.update/.upsert/.delete/.rpc, and nothing that mutates a bucket — it reads the flags and prints a ' +
      'cutover verdict for a human. Moved here from the hand-run EXEMPT list once check:security named it from a ' +
      'script a workflow runs: an exemption reading "CI never invokes it" stops being true the moment anything in ' +
      'CI mentions the path, and a front door that refuses an unsanctioned target survives that change where a ' +
      'list entry does not. It exits 2 rather than reporting a state it could not establish.',
  },

  {
    file: 'src/scripts/checkMediaUrlsExternalOnly.ts',
    reason:
      'ENFORCES the 2026-08-12 ruling that posts.media_urls holds EXTERNAL references only, post_media being ' +
      'canonical for storage-backed media (2083_backfill_storage_backed_post_media.sql). Everything it sends, ' +
      'in full: TWO Management API statements, both SELECTs over public.posts. POPULATION_SQL is ' +
      '`SELECT count(*) FROM posts, LATERAL unnest(media_urls)` — the total element count, read so that a ' +
      'zero-violation result can be told apart from an empty column. VIOLATION_SQL is a SELECT over the same ' +
      'unnest, filtered to elements matching a storage-backed shape in either spelling (the bare ' +
      '`post-media/`|`profile-media/` key, and the pre-2081 absolute /storage/v1/object/public/ URL), LIMIT 200. ' +
      'No INSERT/UPDATE/DELETE, no .insert/.update/.upsert/.delete/.rpc anywhere in the file. It reports and ' +
      'exits non-zero; it never repairs what it finds, because the remedy is fixing whatever wrote the value. ' +
      'Auditing PRODUCTION is the point: the column it guards is a production data shape, and the CI project ' +
      'holds no posts, so a CI-only run proves only that there is nothing there to violate the rule — which ' +
      'the script says out loud rather than reporting a clean pass.',
  },
  {
    file: 'src/scripts/auditUnreferencedObjects.ts',
    reason:
      'Step 02 of the upload staging boundary: a census of storage objects that no column references — the ' +
      '"abandoned upload" half of the invariant, which checkMediaObjects is structurally blind to because it ' +
      'walks post_media ROWS. Everything it sends, in full: TWO Management API statements, both SELECTs. ' +
      'DISCOVERY_SQL reads information_schema.columns for candidate reference columns. The census statement is ' +
      'a WITH-prefixed SELECT joining storage.objects (names, sizes, created_at — never bytes) against a ' +
      'UNION ALL of those columns. No INSERT/UPDATE/DELETE, no .insert/.update/.upsert/.delete/.rpc, and no ' +
      'storage remove/move call anywhere in the file: it reports and exits 0 whatever it finds. Auditing ' +
      'PRODUCTION is the point — the orphan population is a production fact, and the CI project holds almost ' +
      'no objects, so a CI-only run proves nothing, which the script says out loud rather than reporting clean.',
  },
  {
    file: 'src/scripts/auditPostMediaPublicRead.ts',
    reason:
      'THE UNIT C GATE, as an instrument. It measures whether post_media_storage_public_read — SELECT TO ' +
      'public USING (bucket_id = \'post-media\'), declared by 0103_post_media.sql — is present AND actually ' +
      'reachable, and captures its body verbatim from pg_policies as the migration rollback. Everything it ' +
      'sends: FOUR Management API statements, all SELECTs (pg_policies over schema=storage/table=objects; ' +
      'three one-row `select name from storage.objects` samples for post-media, profile-media and ' +
      'stamp-artwork), plus HTTP probes against the Storage API. The probes are the point — a policy listing ' +
      'is a claim about the catalog, an HTTP 200 to an anonymous caller is a fact about exposure. It GETs one ' +
      'object and LISTs one bucket using EXPO_PUBLIC_SUPABASE_ANON_KEY (the publishable key that ships in the ' +
      'mobile client), does the same against profile-media as a negative control and stamp-artwork as a ' +
      'positive control, and mints ONE 60-second signed URL with the service role for a profile-media object ' +
      'and fetches it. THAT SIGNING CALL IS THE ONLY NON-SELECT THING IT DOES, and it is still read-only: ' +
      'creating a signed URL mutates no row and no object — it returns a token. The signed fetch is a GET. ' +
      'It DROPS NOTHING; applying the change is 2089_revoke_post_media_public_read.sql, a separate deliberate ' +
      'migration. EXEMPTION MEANS UNGUARDED, NOT SAFE — but the read-only audit door is the correct one here ' +
      'precisely because auditing production is the purpose: the question "can an anonymous caller read this ' +
      'bucket" is only answerable against the project that actually holds the data.',
  },
  {
    file: 'src/scripts/snapshotOrphanRows.ts',
    reason:
      'Retention snapshot for the orphaned-row backlog (docs/ops/retention-policy.md). Everything it ' +
      'sends is a SELECT: one type-distribution GROUP BY and one to_jsonb(t) capture per population, ' +
      'plus a matching count() it compares against the captured array so a PARTIAL snapshot exits 1 ' +
      'rather than being written — a truncated restore source is worse than none, because it looks ' +
      'like one. It writes exactly one LOCAL file and touches no row. Auditing production is the ' +
      'purpose: the question "which rows dangle" is only answerable against the project holding the ' +
      'data. EXEMPTION MEANS UNGUARDED, NOT SAFE.',
  },
  {
    file: 'src/scripts/planStorageQuarantine.ts',
    reason:
      'D5 quarantine PLANNER and sweep-eligibility check. It has no --apply flag and no write path: ' +
      'it re-derives the orphan census (information_schema for referencing columns, then storage.objects ' +
      'joined outward), emits the source -> destination move list, and writes one LOCAL manifest. In ' +
      'sweep mode it reads the quarantine prefix and reports which objects are past the 90-day window. ' +
      'It moves nothing and deletes nothing. Execution against production is a separate owner-authorized ' +
      'step, because this repo has two sanctioned doors — strict (CI only) and read-only audit — and ' +
      'moving 34 real user objects is not a reason to invent a third. EXEMPTION MEANS UNGUARDED, NOT SAFE.',
  },
  {
    file: 'src/scripts/auditStagingBoundaryGrant.ts',
    reason:
      'THE STEP 01 GATE of the upload staging boundary, as an instrument. Step 01 drops two live storage ' +
      'policies — post_media_storage_memories_stories_insert and post_media_memories_stories_delete — which ' +
      'are declared by NO migration and appear NOWHERE in git history (verified by `git log --all -S` on both ' +
      'names, which returns only prose documents). They were applied out of band, and the fact layer records ' +
      'their cmd and role but not their qual/with_check. So the LIVE CATALOG IS THE ONLY SURVIVING COPY of ' +
      'what these policies say: drop them without capturing the body first and the rollback does not exist, ' +
      'which is discovered at the moment someone needs it. Everything it sends, in full: FIVE Management API ' +
      'statements, all SELECTs. (1) pg_policies filtered to schemaname=storage, tablename=objects and the two ' +
      'policy names, reading policyname/cmd/permissive/roles/qual/with_check — this is the rollback, and the ' +
      'script prints the re-CREATE. (2) and (3) count(*) over storage.objects for bucket post-media under the ' +
      "memories/ and stories/ prefixes — the precondition, measured rather than trusted because the orphan " +
      'count has already moved since the packet was written (28 → 30), which is proof the bucket is not ' +
      'static. (4) count(*) over stories and (5) count(*) over storage.objects for post-media, reported as ' +
      'context because "stories has no production data" is load-bearing in the packet and should be visible ' +
      'rather than asserted. No INSERT/UPDATE/DELETE, no DDL — it never drops the policies it reads; applying ' +
      'the change is a separate deliberate migration. Exits 1 if a prefix is non-empty or a policy is absent, ' +
      'so the gate fails closed. Auditing PRODUCTION is the entire point: the policies exist only there.',
  },
  {
    file: 'src/scripts/auditMediaUrlShapes.ts',
    reason:
      'URL-SHAPE HISTOGRAM of the durable media URL columns, for the upload-consolidation question of whether ' +
      'converting the two writers that still mint absolute public storage URLs is the whole job or only half ' +
      'of it. Everything it sends, in full: FIVE Management API statements, all SELECTs, one per column — ' +
      '`events.cover_url`, `trips.cover_url`, `post_media.public_url`, `post_media.feed_url`, and ' +
      '`unnest(posts.media_urls)`. Each has the identical form `SELECT <literal> AS col, CASE … END AS ' +
      'url_shape, count(*)::text AS n FROM (SELECT <column> AS v FROM <table>) t GROUP BY 1,2` — the column is ' +
      'consumed by a CASE inside SQL and never appears in a select list, so the result set is (column, shape, ' +
      'count) triples and NO URL VALUE CROSSES THE WIRE. That is deliberate and structural: these URLs carry ' +
      'user ids, post ids and filenames, and a log line or CI artifact holding them is itself a disclosure — ' +
      'the same rule auditStorageExif.ts applies to coordinates. No INSERT, UPDATE, DELETE or DDL; no ' +
      '.insert/.update/.upsert/.delete/.rpc; no Storage call of any kind; no --apply flag and no code path ' +
      'that could take one. Auditing PRODUCTION is the point — the legacy corpus IS the measurement, and a ' +
      'census of the non-production project would say nothing about it, which is precisely the defect that ' +
      'voided the EXIF census tag (fact layer §7.3, listed for re-run in §10.3). The script prints the project ' +
      'ref it queried so the result can carry a valid [DB <date> · <project>] tag.',
  },
  {
    file: 'src/scripts/auditStorageExif.ts',
    reason:
      'EXIF/GPS census of the media buckets. Everything it sends, in full: (1) bucket ENUMERATION — GET ' +
      '/storage/v1/bucket, then POST /storage/v1/object/list/<bucket> paged by offset and recursed into ' +
      'prefixes, which is the Storage listing API and creates nothing; (2) ranged header GETs — GET ' +
      '/storage/v1/object/<bucket>/<name> with `Range: bytes=0-131071` per image object, so it reads a header ' +
      'segment and never the pixels; (3) two Management API statements, both reads — a SELECT on ' +
      'information_schema.columns for the public text/varchar columns whose names look like a path or a URL, ' +
      'then a UNION of `select distinct "<col>"::text from public."<table>" where "<col>" is not null` over ' +
      'exactly those columns, limit 200000, to decide which objects are still referenced. No INSERT, UPDATE, ' +
      'DELETE or DDL; no .insert/.update/.upsert/.delete/.rpc; no Storage upload, move, copy or remove; no ' +
      '--apply flag and no code path that could take one. Auditing PRODUCTION is the point — an empty CI ' +
      'project has no user photographs, so the census figure it exists to report is only meaningful there. ' +
      'HISTORY WORTH KEEPING: this file used to skip the guard entirely on its own ' +
      'AUDIT_READONLY_ACK_PRODUCTION variable. That was an override, not an acknowledgement — on that path ' +
      'nothing consulted the CI markers, so it would have permitted a production run from inside a workflow, ' +
      'and it compared the variable against the ref parsed from SUPABASE_URL itself, which any project ' +
      'satisfies. It was deleted when this entry was added; do not reintroduce it beside the front door.',
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// THE LOCAL-ONLY GUARD, for scripts that write test data.
//
// It knows nothing of the CI project: it refuses every database and every API
// server that is not on this machine, whoever runs the script and wherever. So
// a file that imports it is covered, on the CI surface too. A script that drops
// it is on no list here and fails below like any other unguarded file.
// ─────────────────────────────────────────────────────────────────────────────
const LOCAL_GUARD_REL = 'src/lib/localTargetGuard.mjs';
const LOCAL_GUARD_IMPORT_RE = /^[ \t]*import[ \t]+["'][^"']*localTargetGuard\.mjs["'][ \t]*;?[ \t]*$/m;

// ─────────────────────────────────────────────────────────────────────────────
// RUNTIME TARGET GATES — a THIRD form of coverage, and the narrowest.
//
// WHAT IT IS, AND HOW IT DIFFERS FROM AN EXEMPTION
// ------------------------------------------------
// An EXEMPT entry says "CI cannot invoke this file", and means the file is
// UNGUARDED: hand it a production URL from a laptop and it talks to production.
// An entry here says something stronger and entirely different: the file DOES
// decide its own target at runtime, before it opens any connection and before
// it loads any fixture, and it refuses every target but one. It is covered, not
// excused. "CI does not run it" is NOT a reason to be on this list and does not
// appear in any entry below.
//
// The shape a gate must have to be recognised — all four, verified from source
// on every run by REQUIRED_GATE_TOKENS below:
//   1. it selects the disposable local target EXPLICITLY, from a dedicated
//      variable, never by inferring "this URL looks local";
//   2. every other named target falls through to the ordinary front door
//      `src/lib/ciSupabaseGuard.mjs`, whose production denylist is untouched;
//   3. the refusal happens before any write-capable client is constructed and
//      before any fixture is seeded — a latch the assertion opens is the only
//      thing that lets the write paths run at all;
//   4. the refusals are PROVED by a test that needs no database, named in
//      `provedBy`, which this check requires to exist and to exercise the
//      assertion by name.
//
// WHY STATIC DETECTION CANNOT SEE IT, STATED PLAINLY
// --------------------------------------------------
// This checker recognises coverage by GUARD_IMPORT_RE, which matches a STATIC
// side-effect import — `import "…/ciSupabaseGuard.mjs";` on a line of its own.
// That is deliberate: the guard works by ES module evaluation order, so a
// static first import is the only form that refuses before anything else loads.
// The two files below cannot use that form, for the reason the guard's own
// header asks for. The guard must NOT run when the target is the disposable
// loopback database (a loopback host has no Supabase project ref, so the
// allowlist has nothing to bind to and the guard would refuse a database it was
// never meant to protect). Deciding that requires reading the environment,
// which a static import cannot wait for. So the guard is reached by
// `await import("../lib/ciSupabaseGuard.mjs")` inside the else branch — a
// dynamic specifier, invisible to a regex that matches import STATEMENTS.
//
// The gap is therefore in the DETECTOR, not in the protection. Listing the two
// files here records that judgement where a diff shows it, and makes the check
// verify the protection's shape instead of taking it on trust.
//
// MUTATION LOG — this rule was made to fail before it was trusted to pass.
// Each mutation was applied ALONE, `node scripts/check-guard-coverage.mjs` was
// run, and the source was restored before the next one.
//
//   G1  latch pre-opened in the helper (APPROVED_TARGET seeded non-null)   red
//   G2  `requireApprovedTarget("seedCorpus")` deleted                      red
//   G3  `requireApprovedTarget("teardownCorpus")` deleted                  red
//   G4  harness stops reaching the front door on the remote branch         red
//   G5  the explicit-selection declaration renamed away                    red
//   G6  an entry whose reason argues "CI never invokes this file"          red
//   G7  one token dropped, 5 -> 4                                        GREEN
//       REPORTED, NOT HIDDEN: 4 is the floor and 4 remained, so this is the
//       rule behaving as written rather than a hole. G7b crosses it:
//   G7b two tokens dropped, 5 -> 3                                         red
//   G8  provedBy repointed at a file that never calls the assertion        red
//   G9  a gated file also listed in EXEMPT                                 red
//   G10 a bare identifier used as a gate token                             red
//   G11 an entry naming a file that does not exist                         red
//
// G5 and G10 were GREEN on the first pass and the rule was strengthened for
// them rather than the results being written down as acceptable: the tokens
// became whole statements (a bare identifier matches at every use site, so
// renaming its declaration left the check green) and a four-token floor was
// added (deleting tokens one at a time hollows out an entry that still reads
// as verified).
// ─────────────────────────────────────────────────────────────────────────────
const RUNTIME_TARGET_GATES = [
  {
    file: 'src/test/wallFirstPageLiveDb.test.ts',
    reason:
      'W146, the Wall first-page benchmark. It decides its own target in three mutually exclusive modes at ' +
      'module scope, before before() runs and before any Supabase code is loaded. LOCAL requires an operator ' +
      'to name the one disposable database in W146_LOCAL_DB_URL; assertDisposableLocalBenchmarkTarget then ' +
      'refuses a missing, blank, remote, production, hostile-loopback-spelling, or mismatched target, and ' +
      'only on success opens the corpus write latch. REMOTE — every other named target, including a ' +
      'malformed or non-http one, where the loopback predicate fails closed — takes `await ' +
      'import("../lib/ciSupabaseGuard.mjs")`, the ordinary front door, unweakened. NO TARGET reaches nothing: ' +
      'the benchmark skips, no client is constructed, the latch stays shut, and the file asserts that ' +
      'inertness at module scope rather than assuming it. A bare loopback SUPABASE_URL nobody configured is ' +
      'NOT local mode and takes the guarded branch.',
    requires: [
      'const CONFIGURED_LOCAL_DB = process.env.W146_LOCAL_DB_URL ?? "";',
      'const LOCAL_MODE_SELECTED = A_TARGET_IS_NAMED && CONFIGURED_LOCAL_DB.trim() !== "";',
      'const REMOTE_TARGET_NAMED = A_TARGET_IS_NAMED && !LOCAL_MODE_SELECTED;',
      'assertDisposableLocalBenchmarkTarget(SUPABASE_URL, CONFIGURED_LOCAL_DB);',
      'await import("../lib/ciSupabaseGuard.mjs");',
    ],
    provedBy: 'src/test/wallFirstPageLiveDb.test.ts',
  },
  {
    file: 'src/test/helpers/liveWallCorpus.ts',
    reason:
      'The W146 fixture helper, and the file that actually issues the benchmark writes. It holds the latch ' +
      'the harness above opens: APPROVED_TARGET starts null, only ' +
      'assertDisposableLocalBenchmarkTarget sets it, and requireApprovedTarget() throws a ' +
      'DisposableTargetError at the top of both seedCorpus and teardownCorpus. So the two write paths refuse ' +
      'while the latch is shut, whatever client they are handed — the gate is not on the connection, it is ' +
      'on the write. The helper is imported by the harness, never executed on its own.',
    requires: [
      'let APPROVED_TARGET: string | null = null;',
      'export function assertDisposableLocalBenchmarkTarget(',
      'function requireApprovedTarget(',
      'requireApprovedTarget("seedCorpus")',
      'requireApprovedTarget("teardownCorpus")',
    ],
    provedBy: 'src/test/wallFirstPageLiveDb.test.ts',
  },
  {
    file: 'src/test/mapProjectionLiveDb.test.ts',
    reason:
      'The Map gateway driven against a real PostgreSQL. Same three-mode decision as W146 above, made at ' +
      'module scope before any Supabase code loads, with MAP_LIVE_LOCAL_DB_URL as the variable that selects ' +
      'LOCAL: assertDisposableLocalBenchmarkTarget then refuses a missing, blank, remote, production, ' +
      'hostile-loopback-spelling or mismatched target, and only on success opens the SAME write latch W146 ' +
      'uses — one latch, because approval is a property of the target and not of the fixture family. REMOTE ' +
      'is every other named target, including a malformed or non-http one where the loopback predicate fails ' +
      'closed, and takes the unweakened front door. NO TARGET reaches nothing, and the file asserts that ' +
      'inertness at module scope rather than assuming it. This harness additionally WRITES A FEATURE FLAG, ' +
      'which is the one write here that could change a deployed system rather than only add fixture rows, so ' +
      'setExistingFlag is latched like the fixture paths and refuses to create a flag row that does not ' +
      'already exist. The latch itself lives in src/test/helpers/liveMapCorpus.ts, which is NOT listed ' +
      'here and deliberately so: it takes a client as a parameter and creates none, so this check does ' +
      'not classify it as a reacher and an entry for it would be a shape assertion about a file the ' +
      'reachability scan cannot see. Its three refusals are proven BEHAVIOURALLY instead, by the ' +
      'database-free suite at the bottom of the harness, which drives each write path against a Proxy ' +
      'that throws if it is touched at all and asserts the refusal is a DisposableTargetError.',
    requires: [
      'const CONFIGURED_LOCAL_DB = process.env["MAP_LIVE_LOCAL_DB_URL"] ?? "";',
      'const LOCAL_MODE_SELECTED = A_TARGET_IS_NAMED && CONFIGURED_LOCAL_DB.trim() !== "";',
      'const REMOTE_TARGET_NAMED = A_TARGET_IS_NAMED && !LOCAL_MODE_SELECTED;',
      'assertDisposableLocalBenchmarkTarget(SUPABASE_URL, CONFIGURED_LOCAL_DB);',
      'await import("../lib/ciSupabaseGuard.mjs");',
    ],
    provedBy: 'src/test/mapProjectionLiveDb.test.ts',
  },
  {
    file: 'src/test/mapProjectionPerf.test.ts',
    reason:
      'M256(a), the projection latency harness, which is REGISTERED and therefore runs on every CI suite ' +
      'pass — in its in-process arm, where it constructs no client at all and names no target. It acquires ' +
      'the ability to reach a database only when BOTH PORTAVA_PERF_SUPABASE_URL and ' +
      'PORTAVA_PERF_SERVICE_ROLE_KEY are set, and that request is gated at module scope before any ' +
      'Supabase code loads: PORTAVA_PERF_LOCAL_DB_URL selects LOCAL and ' +
      'assertDisposableLocalBenchmarkTarget refuses a missing, blank, remote, production or mismatched ' +
      'target while opening the shared write latch only on success; every other named live target is ' +
      'REMOTE and takes the unweakened front door, exiting 2. A bare loopback URL nobody configured is ' +
      'NOT local mode. This harness WRITES — 120 fixture places and a feature flag — so the latch matters ' +
      'here as much as it does for the corpus helpers, and the flag write additionally refuses to create a ' +
      'row that does not already exist. Until 2026-09-21 the two live variables were read only to compute ' +
      'the printed arm LABEL while the double ran regardless, so a live label over fake numbers was the ' +
      'defect being fixed, not a hypothetical.',
    requires: [
      'const CONFIGURED_LOCAL_DB = process.env["PORTAVA_PERF_LOCAL_DB_URL"] ?? "";',
      'const LOCAL_MODE_SELECTED = LIVE_REQUESTED && CONFIGURED_LOCAL_DB.trim() !== "";',
      'const REMOTE_TARGET_NAMED = LIVE_REQUESTED && !LOCAL_MODE_SELECTED;',
      'assertDisposableLocalBenchmarkTarget(LIVE_URL, CONFIGURED_LOCAL_DB);',
      'await import("../lib/ciSupabaseGuard.mjs");',
    ],
    provedBy: 'src/test/mapProjectionPerf.test.ts',
  },
  {
    file: 'src/test/db/tripInvitationApiProcess.ts',
    reason:
      'The IPC child of tripContinuity.http.db.test.ts, one API process per attempt. Its parent names the ' +
      'loopback PostgREST gateway it spawned, in TRIP_INVITATION_LOCAL_ORIGIN, and sends the same origin over ' +
      'IPC. With no name the child takes the ordinary front door, which refuses every target but the CI ' +
      'project, so running this file from a laptop with a production .env exits 2 before a message is read. ' +
      'With a name, assertDisposableLocalBenchmarkTarget refuses a remote, malformed or mismatched origin ' +
      'before a client is built, and the client is built only from the approved origin: a refusal leaves the ' +
      'process with no client, no routes and no listener. The injected fetch then holds every request to that ' +
      'origin and follows no redirect. guardCoverageReachability.test.ts forks this file and sees it refuse.',
    requires: [
      "const CONFIGURED_LOCAL_ORIGIN = process.env['TRIP_INVITATION_LOCAL_ORIGIN'] ?? '';",
      "if (CONFIGURED_LOCAL_ORIGIN.trim() === '') await import('../../lib/ciSupabaseGuard.mjs');",
      'const target=assertDisposableLocalBenchmarkTarget(origin,CONFIGURED_LOCAL_ORIGIN);',
      'const client=createClient(target,service,',
      'assert.equal(new URL(path).origin,target);',
    ],
    provedBy: 'src/test/mapProjectionPerf.test.ts',
  },
];

/**
 * The test that proves a gate must actually exercise it. Named here rather than
 * inside the entries because it is the same claim for every gate: a `provedBy`
 * file that never calls the assertion proves nothing.
 */
const GATE_PROOF_TOKENS = [
  'assertDisposableLocalBenchmarkTarget(',
  'DisposableTargetError',
  'approvedDisposableTarget()',
];

// ─────────────────────────────────────────────────────────────────────────────
// THE EXEMPT LIST. Every entry needs a reason, and the reason must say what
// makes CI unable to invoke this file — not that the file is harmless.
//
// `kind` groups the entries; `reason` is per entry and is what a reviewer
// reads. `pinnedTestEnv: true` marks entries whose exemption is CONDITIONAL on
// a fact about package.json that is re-verified on every run (see
// assertPinnedTestEnv below) — those are the only exempt files CI does invoke,
// and if the pin ever goes away the exemption evaporates and they fail here.
// ─────────────────────────────────────────────────────────────────────────────
const EXEMPT = [
  {
    file: 'src/lib/media/privateMediaDelivery.ts',
    reason:
      'Production request-path byte relay. Reads the configured Supabase service identity only for the ' +
      'private upstream object request after current viewer authorization, disallows redirects, and streams ' +
      'bytes to the existing media route. The hosted CI-project guard would prevent the production server ' +
      'from loading this module. Like mediaAccess.ts, this application file is deliberately UNGUARDED by ' +
      'the CI target allowlist; endpoint authorization and provider-origin controls still apply.',
  },
  ...[
    'src/test/avatarCoverRelayResolution.test.ts',
    'src/test/privateMediaDelivery.test.ts',
  ].map((file) => ({
    file,
    pinnedTestEnv: true,
    reason:
      'Registered synthetic media test, run by the existing command with its rechecked loopback URL and ' +
      'dummy-key pin. Reads/restores environment strings to exercise URL canonicalization or private-byte ' +
      'relay behavior; uses injected query clients, reserved synthetic storage origins and intercepted ' +
      'provider fetch responses. It creates no hosted client. HTTP test requests use its own loopback server. ' +
      'EXEMPT means unguarded by the hosted-project front door, not safe for arbitrary future transports.',
  })),
  {
    file: 'src/test/memoryMediaBinding.test.ts',
    reason:
      'Synthetic Memory binding test registered in the pretest lifecycle command; this named-workflow ' +
      'surface scanner does not traverse package lifecycle hooks. Reads Supabase URL strings to test ' +
      'canonical media references and temporarily uses storage.invalid. It injects query results, creates ' +
      'no client and performs no network I/O. Deliberately UNGUARDED by the hosted-project allowlist; ' +
      'this is not a claim that CI never executes the test or that a future real transport is covered.',
  },
  ...[
    'src/test/db/accountRecovery.db.test.ts',
    'src/test/db/memoryCaptureUpload.db.test.ts',
  ].map((file) => ({
    file,
    reason:
      'Required SQL fixture reached through the local-db runner file glob, which this named-script CI ' +
      'surface scanner does not expand. Supabase environment references are URL-format fixtures only; ' +
      'data operations use openPressedLayoverDb and its existing verified PostgreSQL target and exclusive ' +
      'snapshot lease. Media provider requests, where used, are intercepted synthetic responses. No hosted ' +
      'Supabase client is created. UNGUARDED by the hosted-project allowlist, not exempt from PostgreSQL ' +
      'identity/restoration checks. This does not claim CI never executes these tests.',
  })),
  ...[
    'src/test/db/postcardCanonicalLifecycle.db.test.ts',
    'src/test/db/postcardCaptureUpload.db.test.ts',
  ].map((file) => ({
    file,
    pinnedTestEnv: true,
    reason:
      'Required SQL fixture that CI invokes by name (REQUIRED_DB_SUITES in scripts/local-db/run-tests.sh), with ' +
      'SUPABASE_URL pinned to a dead loopback port on that command line; assertLocalDbRunnerPinned verifies it. ' +
      'Its data operations use openPressedLayoverDb over LOCAL_DB_URL, which is refused unless it is a loopback ' +
      'throwaway database. It names SUPABASE_URL only to set a reserved synthetic storage origin and restore ' +
      'the old value; storage and media provider requests are answered in memory. Importing the CI front door ' +
      'would refuse that pin, which has no project ref, and stop the suite. EXEMPTION MEANS UNGUARDED, NOT SAFE ' +
      '— if a client is ever built from the environment, it is void and this file must import the guard.',
  })),
  {
    file: 'src/test/helpers/mediaBrowserDeliveryHarness.ts',
    reason:
      'Manually launched synthetic browser fixture, not a package/workflow entry point. Injects its query ' +
      'client, overwrites the URL and key with reserved synthetic literals, and replaces provider fetch ' +
      'with an in-memory WAV response after checking the exact synthetic storage prefix; all other fetches ' +
      'throw. Its Express server is loopback-only. UNGUARDED by the hosted-project allowlist; neither this ' +
      'exemption nor the harness is production acceptance evidence.',
  },
  {
    file: 'src/test/helpers/mediaDeliveryFixture.ts',
    reason:
      'Test-only injected provider transport, not a package/workflow entry point. Replaces the service key ' +
      'with a synthetic literal and handles configured-provider reads in memory, asserting that private ' +
      'credentials stay on that origin. Other origins use the saved fetch for the callers loopback HTTP ' +
      'server. Caller fixtures supply query clients and synthetic origins; this helper creates no hosted ' +
      'client. UNGUARDED by the hosted-project allowlist: adding a real upstream or ambient target invalidates ' +
      'this scoped exemption. Its importers remain independently classified.',
  },
  {
    file: 'src/test/helpers/runSchemaAudit.ts',
    reason:
      'Test-only starter of the hosted checks for auditSchemaWithdrawnGrants.test.ts, auditSchemaDecisionOne.db.test.ts ' +
      'and hostedStructureChecks.db.test.ts, ' +
      'not a package/workflow entry point. It names the variables only to hand literal placeholders to a child ' +
      'process, whose environment is built from nothing else but PATH and HOME. The child is the real check and ' +
      'passes its own front door. Its fetch is replaced before it starts (managementApiStub.mjs): it answers one ' +
      'placeholder address in memory or through psql on a loopback database, and refuses every other request. This ' +
      'file constructs no client and sends nothing. EXEMPTION MEANS UNGUARDED, NOT SAFE: if a target or a token ever ' +
      'comes from the environment, or the child starts without that preload, it is void.',
  },
  // ── Operator-run scripts that DELIBERATELY target production. ─────────────
  {
    file: 'src/scripts/backfillPlacePhotos.ts',
    reason:
      'OPERATOR-RUN bulk place-photo warm, authorised by the owner ruling in ' +
      'docs/discovery/place-photo-backfill-ruling.md. It deliberately targets PRODUCTION (the pilot city whose ' +
      'cards need photos), so the CI non-prod guard front door would defeat its purpose — the "process is ' +
      'SUPPOSED to talk to production" case. CI never invokes it: it refuses to run without ' +
      '--confirm-bulk-prepopulation, a --city, GOOGLE_MAPS_API_KEY, and a service client, and is wired to no ' +
      'workflow, scheduler, or import path. It WRITES (warms discovery_place_photos through the store, ' +
      'insert-if-absent), so it is not a read-only-audit door. EXEMPTION MEANS UNGUARDED, NOT SAFE — the safety ' +
      'is the four hard gates in the script, not this list.',
  },
  {
    file: 'src/scripts/reportInputMetrics.ts',
    reason:
      'OPERATOR-RUN reader for §57\'s nine Product Success Metrics over the §44 serve log '
      + '(input_assistance_telemetry_events, migration 2950). It reaches Supabase for real, through '
      + 'getServiceClient(), and it is deliberately pointed at WHICHEVER DEPLOYMENT IS BEING MEASURED — which '
      + 'is production, because that is where the metrics that matter live. That is why neither door fits: the '
      + 'strict front door allows only the sanctioned CI project, and the read-only audit door asserts '
      + 'non-production, so both would refuse the one target the script exists for. The "process is SUPPOSED '
      + 'to talk to production" case, same as backfillPlacePhotos.ts above.\n'
      + 'CI NEVER INVOKES IT, which is the claim this entry has to make and which was measured rather than '
      + 'assumed: its only package script is report:input-metrics, that script is named by no workflow, no '
      + 'other script and no import path, and check:guard-coverage\'s own CI-surface derivation agrees — it '
      + 'reported this file under "If CI never invokes it", not under "CI INVOKES IT".\n'
      + 'READ-ONLY by construction: it issues SELECTs and nothing else — zero insert, upsert, update, delete '
      + 'or rpc call anywhere in the file — so an operator who runs it against production cannot change a row '
      + 'there. EXEMPTION MEANS UNGUARDED, NOT SAFE — the safety is that it only reads, and if this file ever '
      + 'gains a write the exemption is void.',
  },
  // ── Application code. The server is SUPPOSED to talk to production. ───────
  {
    file: 'src/lib/supabase.ts',
    reason:
      'The APPLICATION\'s client factory (getServiceClient/getAnonClient). Importing the guard here would ' +
      'refuse to let the production API server boot, which is the opposite of the intent — that process is ' +
      'supposed to talk to production. Unguarded, deliberately: the allowlist is a CI rule, not a runtime one.',
  },
  {
    file: 'src/lib/envValidation.ts',
    reason:
      'Startup env validation. Names the credential variables to assert they are PRESENT and well-formed; ' +
      'constructs no client and issues no request. Loaded by the production server on every boot, so a guard ' +
      'here would refuse production startup. Unguarded, and that is a property of the running server too.',
  },
  {
    file: 'src/lib/http.ts',
    reason:
      'HTTP helper that derives the API base URL from SUPABASE_URL for storage/functions endpoints. Library ' +
      'code loaded by the production server; it does not choose the target, its callers do. Unguarded.',
  },
  {
    file: 'src/lib/mediaAccess.ts',
    reason:
      'Builds and validates media object paths against the SUPABASE_URL host. Library code in the production ' +
      'request path; a guard here would refuse production startup. Unguarded.',
  },
  {
    file: 'src/lib/mediaUrl.ts',
    reason:
      'String construction of public/signed media URLs from SUPABASE_URL. Library code in the production ' +
      'request path. Unguarded.',
  },
  {
    file: 'src/lib/telegraphBroadcast.ts',
    reason:
      'Realtime broadcast helper that targets the SUPABASE_URL realtime endpoint. Library code in the ' +
      'production request path. Unguarded.',
  },
  {
    file: 'src/lib/commentTyping.ts',
    reason:
      'Application runtime relay initialized by the production API server. Reads SUPABASE_URL and ' +
      'SUPABASE_SERVICE_ROLE_KEY to derive a domain-separated HMAC key, and uses getServiceClient() ' +
      'for a private Realtime channel carrying expiring typing booleans. It constructs no independent ' +
      'client and persists no draft or row. Like telegraphBroadcast.ts, it must reach the configured ' +
      'production project; the CI-only guard would prevent production startup. This exact runtime ' +
      'file is deliberately unguarded by the CI target allowlist, not exempt from endpoint access checks.',
  },
  {
    file: 'src/routes/mediaFeed.ts',
    reason:
      'Route module; references SUPABASE_URL to build media URLs for responses. Registered on the production ' +
      'server at boot, so a guard here would refuse production startup. Unguarded.',
  },
  {
    file: 'src/routes/passport.ts',
    reason:
      'Route module; references SUPABASE_URL to build stamp/media URLs for responses. Registered on the ' +
      'production server at boot. Unguarded.',
  },
  // src/routes/trips.ts was here. Removed 2026-08-29, and the reason is worth
  // recording because the entry was never true.
  //
  // Its stated justification — "references SUPABASE_URL to build media URLs for
  // responses" — was copied from the passport.ts entry above and did not
  // describe this file: trips.ts has never contained SUPABASE_URL and has never
  // built a media URL. The single token that made the reachability pattern
  // classify it was a STRING LITERAL inside an error message:
  //
  //   res.status(503).json({ error: "Server not configured: SUPABASE_SERVICE_ROLE_KEY is missing" });
  //
  // That line went away when the six hand-rolled auth preambles were replaced by
  // requireUser (which emits the readiness error itself), so the classification
  // disappeared and this check correctly flagged the exemption as stale.
  //
  // NOTE for whoever next re-derives the patterns: matching the bare text
  // SUPABASE_ also matches error messages and comments, so the "can reach
  // Supabase directly" population was an over-count, and some exemptions here
  // may still rest on that kind of false positive.
  //
  // THE COMMENT HALF OF THAT HAS SINCE BEEN FIXED (see stripComments below):
  // the reachability scan now runs over the file with comments removed. That
  // was the review this note asked for, and it was forced by measurement, not
  // by tidiness — 32 pure unit tests were being flagged whose ONLY mention of a
  // credential name is the run instruction in their own doc comment:
  //
  //   * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
  //
  // Those files construct no client and issue no request. With them flagged,
  // check:guard-coverage — the FIRST check in check:all — was red on nothing,
  // and this script's own siblings say what happens next: "a permanently-red
  // check is one `|| true` away from being no check at all".
  //
  // THE STRING-LITERAL HALF IS DELIBERATELY NOT FIXED. The trips.ts precedent
  // above was a string literal in an error message, and a string holding a
  // credential name is code that ran; only a comment is guaranteed not to be.
  // So a file naming SUPABASE_SERVICE_ROLE_KEY inside a string is still
  // REACHABLE here, and still has to be judged by a human.

  // ── Manual backfill / repair / ops tooling. CI invokes none of it. ────────
  //
  // Each of these is run by a human, by hand, against whatever project their
  // .env happens to name. THAT IS THE RISK, AND IT IS NOT MITIGATED HERE.
  // (Scripts that only write test data are not here: LOCAL_GUARD_REL refuses.)
  // These are exactly the scripts that would do the most damage pointed at
  // production, and the reason they are exempt is narrow: CI cannot point them
  // anywhere, because CI never runs them. Wiring any of them into a workflow
  // means adding the guard import in the same change; the CI-surface rule below
  // enforces that mechanically.
  ...[
    ['src/scripts/backfill-canonical-places.ts', 'one-shot backfill of canonical place records'],
    ['src/scripts/backfill-media-assets.ts', 'one-shot backfill of media asset rows'],
    ['src/scripts/backfillLandmarkCategories.ts', 'one-shot backfill of landmark categories'],
    ['src/scripts/backfillStampCountries.ts', 'one-shot backfill of stamp country codes'],
    ['src/scripts/fix-demo-events-city.ts', 'manual repair of demo event city fields'],
    ['src/scripts/fix-demo-memories.ts', 'manual repair of demo memory rows'],
    ['src/scripts/fix-demo-stamps.ts', 'manual repair of demo stamp rows'],
    ['src/scripts/landmarkDedupSweep.ts', 'manual deduplication sweep over landmarks'],
    ['src/scripts/reconcileStampCatalog.ts', 'manual reconciliation of the stamp catalog'],
    ['src/scripts/seed-portava-account.ts', 'seeds the official Portava account'],
    ['src/scripts/set-media-buckets-private.ts', 'flips storage buckets to private'],
    ['src/scripts/stamp-smoke-check.ts', 'manual smoke check over stamp generation'],
  ].map(([file, what]) => ({
    file,
    reason:
      `Manual ops tooling: ${what}. No workflow under .github/ invokes it and no CI-invoked package script ` +
      'reaches it (the CI surface is derived, not assumed — see deriveCiSurface below). EXEMPTION MEANS ' +
      'UNGUARDED, NOT SAFE: run by hand with a production .env it writes to production, and nothing here ' +
      'prevents that. Wiring it into a workflow requires adding the guard import in the same change.',
  })),
  {
    file: 'src/scripts/backfillFeedVariants.ts',
    reason:
      'Backfill job for post_media.feed_url / feed_storage_path on rows that predate migration 0208, run by ' +
      'hand via `pnpm run backfill:feed-variants`. IT WRITES, in two places: with --apply it uploads a ' +
      're-encoded `<storage_path>.feed.jpg` object into the post-media bucket and then UPDATEs the ' +
      'post_media row to point at it. Its own header says it is deliberately not wired into check:all ' +
      'because a job a gate runs on every build is a job that will eventually run when nobody meant it to, ' +
      'and that is still true: no workflow under .github/ invokes backfill:feed-variants and no CI-invoked ' +
      'package script reaches this file. The near miss is worth naming — the CI-invoked `test` script runs ' +
      'src/test/backfillFeedVariants.test.ts, a DIFFERENT file, which imports only the pure parseArgs / ' +
      'variantPathFor / decideExitCode helpers; main() sits behind a RUN_DIRECTLY check that is false under ' +
      'the test runner, so no row is selected and no object is uploaded. EXEMPTION MEANS UNGUARDED, NOT ' +
      'SAFE: run by hand with a production .env and --apply it rewrites production rows and production ' +
      'Storage objects, and nothing here prevents that. BECAUSE IT WRITES, THE READ-ONLY AUDIT DOOR IS NOT ' +
      'AN OPTION FOR IT UNDER ANY CIRCUMSTANCE, and that holds for its --audit-exif mode too: the flag makes ' +
      'a single run read-only, it does not make the FILE read-only, and the capability granted by an import ' +
      'is a property of the file. If this is ever wired into a workflow the import to add is ' +
      'src/lib/ciSupabaseGuard.mjs as the first import, and it must never appear in ' +
      'READ_ONLY_AUDIT_ENTRY_POINTS.',
  },

  // ── Unit tests CI DOES run, exempt only because CI pins the target. ───────
  //
  // These are the only exempt files on the CI surface. `pnpm run test` — the
  // script ci.yml invokes — sets SUPABASE_URL to the loopback discard port and
  // SUPABASE_SERVICE_ROLE_KEY to a dummy on the command line, so the target is
  // pinned by the invocation itself, more narrowly than the allowlist could
  // pin it. Adding the guard would be actively wrong: it would refuse
  // (a loopback URL resolves to no project ref) and take the whole unit suite
  // red for a target that cannot reach any database at all.
  //
  // The exemption is NOT taken on trust — assertPinnedTestEnv() below re-reads
  // package.json on every run and fails if the pin is gone.
  //
  // Three entries left this list when the reachability scan became
  // comment-aware: dailyBriefCleanup, eventAgendaItems and stamps mentioned a
  // credential name ONLY in a comment, so they were never reachable and never
  // needed an exemption. The check's own staleness rule is what surfaced them —
  // it refuses an EXEMPT entry for a file it no longer classifies as reaching
  // Supabase, precisely so a narrowed pattern cannot quietly retire exemptions
  // that are still load-bearing.
  ...[
    'src/test/unissuedSupabaseWrites.test.ts',
    'src/test/unissuedWrites.test.ts',
  ].map((file) => ({
    file,
    pinnedTestEnv: true,
    reason:
      'Proves that a `void` supabase write with no .then/.catch/await issues NO HTTP request — PostgrestBuilder ' +
      'calls _fetch inside then(). That fact can only be established against a REAL client, which is precisely why ' +
      'the defect survived: a hand-written fake cannot tell "constructed" from "sent", and one in this suite was ' +
      'written around it. So these call createClient deliberately. They are not reachers in any meaningful sense: ' +
      'each installs its OWN counting `fetch` through `global.fetch`, so no request can leave the process whatever ' +
      'the URL, and the URL is the loopback discard port besides. EXEMPTION MEANS UNGUARDED, NOT SAFE — if either ' +
      'file is ever changed to let the real fetch through, the exemption is void and it must import the guard.',
  })),

  {
    file: 'src/test/helpers/postgrestOracle.ts',
    reason:
      'THE CONFORMANCE ORACLE. It builds the REAL @supabase/supabase-js client on purpose: it is the ' +
      'reference half of the harness that contract-checks every in-memory Supabase double in ' +
      'src/test/helpers/ against the client they stand in for. That comparison is the only thing that can ' +
      'catch a fake written AROUND a client behaviour — which is how a fake came to record an insert ' +
      'EAGERLY and twenty writes that issued no HTTP request at all stayed green for months. It is a helper, ' +
      'not an entry point: no package script names it, so CI never invokes it directly; it runs only when a ' +
      'test imports it. That is not why it is safe, though, and the exemption does not rest on it. It is ' +
      'safe because it CANNOT DIAL ANYTHING: createClient is given an injected fetch that emulates a ' +
      'PostgREST server over in-memory tables and is the only transport the client has, and the URL it is ' +
      'handed is the literal "http://oracle.invalid" — a name reserved never to resolve — written in the ' +
      'file rather than read from the environment. It names no Supabase credential variable at all. ' +
      'EXEMPTION MEANS UNGUARDED, NOT SAFE — if the injected fetch is ever removed, or the URL ever comes ' +
      'from the environment, the exemption is void and this file must import the guard.',
  },
  { file: 'src/test/db/postgrestSqlBridge.ts', reason: 'THE LAYOVER PRESSED-STATE BRIDGE (Layover 165 lane B1-P). It builds the REAL @supabase/supabase-js client on purpose, so the layover routes run against a database built from the real migration chain (src/test/db/pressedLayoverDb.ts: a PGlite replay, or LOCAL_DB_URL on CI\'s local-db job) with the requests production sends. It CANNOT DIAL SUPABASE: createClient is given an injected fetch that turns each PostgREST request into SQL on that local engine, and that fetch is the only transport the client has; the URL is a literal ".invalid" host built in pressedLayoverDb.ts, never read from the environment. It names no Supabase credential variable. It is a helper, not an entry point: it runs only when a src/test/db/layoverPressed*.db.test.ts suite imports it, and those suites skip without a database. EXEMPTION MEANS UNGUARDED, NOT SAFE — if the injected fetch is ever removed, or the URL ever comes from the environment, the exemption is void and this file must import the guard.' },
  {
    file: 'src/test/db/trailPostgrestBridge.ts',
    reason:
      'THE TRAILS HARNESS BRIDGE (census-discovery §51). It builds the REAL @supabase/supabase-js client on ' +
      'purpose, so TrailService and routes/trails.ts run against the local PostgreSQL harness with the filters ' +
      'production sends. It CANNOT DIAL SUPABASE: createClient is given an injected fetch that turns each ' +
      'request into one psql statement, and that fetch is the only transport the client has; the URL is the ' +
      'literal "http://trail-bridge.invalid", written in the file and never read from the environment. It ' +
      'names no Supabase credential variable. The psql it runs goes to LOCAL_DB_URL through the same ' +
      'src/test/db/localDb.ts door every database suite uses, the throwaway database scripts/local-db/up.sh ' +
      'boots. It is a helper, not an entry point: it runs only when src/test/db/trailsService.db.test.ts ' +
      'imports it, and that suite skips without a local database. EXEMPTION MEANS UNGUARDED, NOT SAFE — if the ' +
      'injected fetch is ever removed, or the URL ever comes from the environment, the exemption is void and ' +
      'this file must import the guard.',
  },
  {
    file: 'src/test/db/discoveryVerifyBridge.ts',
    reason:
      'THE VERIFICATION LANE\'S HARNESS BRIDGE (census-discovery §59). It builds the REAL @supabase/supabase-js ' +
      'client on purpose, so routes/discovery.ts, routes/rankEvents.ts, the admin debug routes and ' +
      'CreatorAttributionService run against the local PostgreSQL harness with the requests production sends. ' +
      'It CANNOT DIAL SUPABASE: createClient is given an injected fetch that turns each request into one psql ' +
      'statement against LOCAL_DB_URL (imported from src/test/db/localDb.ts, the throwaway database ' +
      'scripts/local-db/up.sh boots), and that fetch is the only transport the client has; the URL is the ' +
      'literal "http://p12-verify-bridge.invalid", written in the file and never read from the environment. It ' +
      'names no Supabase credential variable. It is a helper, not an entry point: it runs only when a ' +
      'src/test/db/discoveryVerify*.db.test.ts suite imports it, and those suites skip without a local ' +
      'database. EXEMPTION MEANS UNGUARDED, NOT SAFE — if the injected fetch is ever removed, or the URL ever ' +
      'comes from the environment, the exemption is void and this file must import the guard.',
  },

  {
    file: 'src/test/trailPlanningFundingContract.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test for the read-only planner funding view (planningFundingView). It builds the REAL ' +
      '@supabase/supabase-js client so each read RPC is asserted as production sends it, but it CANNOT DIAL ' +
      'SUPABASE: createClient is given an injected fetch that asserts the request and answers it in-process, ' +
      'and that fetch is the only transport the client has. The URL is the literal loopback discard port ' +
      '"http://127.0.0.1:1", written in the file and never read from the environment; the key is the literal ' +
      '"fixture". It names no Supabase credential variable. EXEMPTION MEANS UNGUARDED, NOT SAFE — if the ' +
      'injected fetch is ever removed, or the URL ever comes from the environment, the exemption is void and ' +
      'this file must import the guard.',
  },

  {
    file: 'src/test/trailExtendedDeparture.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test for the extended Trail departure check. It builds the REAL @supabase/supabase-js ' +
      'client so the RPC request shape is asserted as production sends it, but it CANNOT DIAL SUPABASE: each ' +
      'createClient is given an injected fetch that asserts the request and answers it in-process, and that ' +
      'fetch is the only transport the client has. The URL is the literal loopback discard port ' +
      '"http://127.0.0.1:1", written in the file and never read from the environment; the key is the literal ' +
      '"fixture". It names no Supabase credential variable. EXEMPTION MEANS UNGUARDED, NOT SAFE — if the ' +
      'injected fetch is ever removed, or the URL ever comes from the environment, the exemption is void and ' +
      'this file must import the guard.',
  },
  {
    file: 'src/test/notificationWorkerOnly.test.ts',
    pinnedTestEnv: true,
    reason: 'Each child gets an explicit environment with a dummy key and an HTTP server this test starts on ' +
      '127.0.0.1, the closed port 9 of 127.0.0.1, or empty settings, the last two for the startup refusals. ' +
      'No inherited database credentials. ' +
      'This exemption depends on that explicit environment and the fixed loopback host.',
  },
  {
    file: 'src/test/db/notificationCutoverWorker.ts',
    reason: 'IPC child of notificationCutover.db.test.ts, which passes a synthetic service key and no inherited ' +
      'project credentials. The worker accepts only literal HTTP 127.0.0.1 origins with ports, checks the fetch ' +
      'origin against its local PostgREST gateway and refuses redirects on both the gateway and push sink. ' +
      'EXEMPTION MEANS UNGUARDED, NOT SAFE: void if those constraints or the injected fetch change.',
  },
  {
    file: 'src/test/db/discoveryAudience.postgrest.local.ts',
    reason:
      'Discovery replay that CI runs through src/test/db/discoveryAudience.http.db.test.ts. That suite gives it ' +
      'its own copy of LOCAL_DB_URL, which pressedPostgresServer refuses unless the host is loopback. It spawns ' +
      'its own PostgREST on 127.0.0.1 and mints its token from a per-run secret; origin and token never come from ' +
      'the environment. EXEMPTION MEANS UNGUARDED, NOT SAFE: void if either ever does.',
  },
  {
    file: 'src/test/recoverTrailChargebacksFrontDoor.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered refusal test for the guarded chargeback recovery shell, src/scripts/recoverTrailChargebacks.ts. ' +
      'It names Supabase credential variables only to hand SYNTHETIC targets (refs "cifixture", "prodfixture", ' +
      '"otherfixture" and the loopback URL the test script pins) to child processes running that shell; this ' +
      'process constructs no client and reads none of those variables for itself. Every case is a refusal (the ' +
      'shell\'s first import, src/lib/ciSupabaseGuard.mjs, or its --target check), no case is allowed to ' +
      'proceed, and each child also gets a fetch that throws, so a regressed gate fails the test instead of ' +
      'sending a request. Importing the guard here would refuse the loopback target the test script pins. ' +
      'EXEMPTION MEANS UNGUARDED, NOT SAFE — if a case is ever added that lets the shell proceed, or the ' +
      'throwing fetch is removed, the exemption is void.',
  },
  {
    file: 'src/test/db/tripContinuity.http.db.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered database test for Trips continuity over the installed routes. It builds the REAL ' +
      '@supabase/supabase-js client against a PostgREST binary it spawns ITSELF (TRIPS_LOCAL_POSTGREST), bound ' +
      'to 127.0.0.1 on a port it probes, serving LOCAL_DB_URL (from src/test/db/localDb.ts, asserted to be a ' +
      'throwaway v2_* database over a unix-socket PGHOST) with a JWT secret it generates per run. The URL is ' +
      'that loopback origin, built in the file and never read from the environment, and the service token is ' +
      'minted from the per-run secret, so no Supabase credential variable is named or used. It skips unless ' +
      'both the PostgREST binary and a local database are present. EXEMPTION MEANS UNGUARDED, NOT SAFE — if ' +
      'the origin or token ever comes from the environment, the exemption is void and this file must import ' +
      'the guard.',
  },
  {
    file: 'src/test/db/releasedAppJoinRequests.http.db.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered database test for what the released app sends to ask, accept, decline and cancel. Its clients go to ' +
      'a PostgREST that roamLocalGateway.ts starts itself on 127.0.0.1, serving its own copy of LOCAL_DB_URL; ' +
      'gatewayClient refuses an origin that is not loopback, and the service token is minted from a secret made per ' +
      'run. The credential variable is named only to give the API process that it starts, tripInvitationApiProcess.ts, ' +
      'a dead port and the word dummy; that process has a gate of its own. It skips without a local database. ' +
      'CI invokes it by name through REQUIRED_DB_SUITES in scripts/local-db/run-tests.sh, which pins ' +
      'SUPABASE_URL to a dead loopback port; assertLocalDbRunnerPinned verifies that pin. ' +
      'EXEMPTION MEANS UNGUARDED, NOT SAFE — if the origin or a token ever comes from the environment, the ' +
      'exemption is void and this file must import the guard.',
  },
  {
    file: 'src/test/db/tripInviteAccess.http.db.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered database test for trip invite links over PostgREST and the installed routes. It builds the ' +
      'REAL @supabase/supabase-js client against a PostgREST binary it spawns ITSELF (TRIPS_LOCAL_POSTGREST), ' +
      'bound to 127.0.0.1 on a port it probes, serving its own copy of LOCAL_DB_URL (tripInviteCopy.ts), ' +
      'which pressedPostgresServer refuses unless the host is loopback. The origin is built in the file and ' +
      'never read from the environment, and the tokens are minted from a secret generated per run, so no ' +
      'Supabase credential variable is named or used. It skips without a local database. ' +
      'CI invokes it by name through REQUIRED_DB_SUITES in scripts/local-db/run-tests.sh, which pins ' +
      'SUPABASE_URL to a dead loopback port; assertLocalDbRunnerPinned verifies that pin. ' +
      'EXEMPTION MEANS UNGUARDED, NOT SAFE — if the origin or a token ever comes from the environment, the ' +
      'exemption is void and this file must import the guard.',
  },
  {
    file: 'src/test/db/tripChatEveryRole.db.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered database test for the trip chat of every role, over PostgREST and the installed routes. It builds the ' +
      'REAL @supabase/supabase-js client against a PostgREST binary it spawns ITSELF (TRIPS_LOCAL_POSTGREST), ' +
      'bound to 127.0.0.1 on a port it probes, serving its own copy of LOCAL_DB_URL (tripInviteCopy.ts), ' +
      'which pressedPostgresServer refuses unless the host is loopback. The origin is built in the file and ' +
      'never read from the environment, and the tokens are minted from a secret generated per run, so no ' +
      'Supabase credential variable is named or used. It skips without a local database. ' +
      'CI invokes it by name through REQUIRED_DB_SUITES in scripts/local-db/run-tests.sh, which pins ' +
      'SUPABASE_URL to a dead loopback port; assertLocalDbRunnerPinned verifies that pin. ' +
      'EXEMPTION MEANS UNGUARDED, NOT SAFE — if the origin or a token ever comes from the environment, the ' +
      'exemption is void and this file must import the guard.',
  },
  {
    file: 'src/test/db/locationPreferencesRow.db.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered database test for the location settings of a person, over PostgREST and the installed routes. It builds the ' +
      'REAL @supabase/supabase-js client against a PostgREST binary it spawns ITSELF (TRIPS_LOCAL_POSTGREST), ' +
      'bound to 127.0.0.1 on a port it probes, serving its own copy of LOCAL_DB_URL (tripInviteCopy.ts), ' +
      'which pressedPostgresServer refuses unless the host is loopback. The origin is built in the file and ' +
      'never read from the environment, and the tokens are minted from a secret generated per run, so no ' +
      'Supabase credential variable is named or used. It skips without a local database. ' +
      'CI invokes it by name through REQUIRED_DB_SUITES in scripts/local-db/run-tests.sh, which pins ' +
      'SUPABASE_URL to a dead loopback port; assertLocalDbRunnerPinned verifies that pin. ' +
      'EXEMPTION MEANS UNGUARDED, NOT SAFE — if the origin or a token ever comes from the environment, the ' +
      'exemption is void and this file must import the guard.',
  },
  {
    file: 'src/test/db/tripLeave.http.db.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered database test for leaving a trip and coming back, over PostgREST and the installed routes. It builds the ' +
      'REAL @supabase/supabase-js client against a PostgREST binary it spawns ITSELF (TRIPS_LOCAL_POSTGREST), ' +
      'bound to 127.0.0.1 on a port it probes, serving its own copy of LOCAL_DB_URL (tripInviteCopy.ts), ' +
      'which pressedPostgresServer refuses unless the host is loopback. The origin is built in the file and ' +
      'never read from the environment, and the tokens are minted from a secret generated per run, so no ' +
      'Supabase credential variable is named or used. It skips without a local database. ' +
      'CI invokes it by name through REQUIRED_DB_SUITES in scripts/local-db/run-tests.sh, which pins ' +
      'SUPABASE_URL to a dead loopback port; assertLocalDbRunnerPinned verifies that pin. ' +
      'EXEMPTION MEANS UNGUARDED, NOT SAFE — if the origin or a token ever comes from the environment, the ' +
      'exemption is void and this file must import the guard.',
  },

  {
    file: 'src/test/db/roamLocalGateway.ts',
    reason:
      'THE ROAM SUITES\' GATEWAY. It builds the REAL @supabase/supabase-js client against a PostgREST binary it ' +
      'spawns ITSELF (TRIPS_LOCAL_POSTGREST), bound to 127.0.0.1 on a port it probes, serving a throwaway copy on ' +
      'the server of LOCAL_DB_URL, which pressedPostgresServer refuses unless the host is loopback. The client ' +
      'refuses any origin that is not http://127.0.0.1:<port>, checks it again on every request and follows no ' +
      'redirect. The origin and the token are made per run, or handed over IPC by the suite that made them, and ' +
      'never read from the environment, so no Supabase credential variable is named or used. It is a helper, not ' +
      'an entry point: it runs only when a src/test/db/roam*.db.test.ts suite imports it, and those suites skip ' +
      'without a local database. EXEMPTION MEANS UNGUARDED, NOT SAFE — if the origin or a token ever comes from ' +
      'the environment, the exemption is void and this file must import the guard.',
  },
  {
    file: 'src/test/db/guardedLiveSuites.http.db.test.ts',
    reason:
      'Registered database test that asks the questions of four CI-project suites of the local database. It builds ' +
      'the REAL @supabase/supabase-js client against a PostgREST binary it spawns ITSELF (TRIPS_LOCAL_POSTGREST), ' +
      'bound to 127.0.0.1 on a port it probes, serving LOCAL_DB_URL, which pressedPostgresServer refuses unless ' +
      'the host is loopback. The origin is built in the file and never read from the environment, and the tokens ' +
      'are minted from a secret generated per run, so no Supabase credential variable is named or used. It skips ' +
      'without a local database. CI reaches it through the file glob of ' +
      'scripts/local-db/run-tests.sh, which this named-script scanner does not expand. The four ' +
      'suites keep their guard. EXEMPTION MEANS UNGUARDED, NOT SAFE — if the origin or a token ever comes from the ' +
      'environment, the exemption is void and this file must import the guard.',
  },
  {
    file: 'src/test/db/mapWallRealReads.http.db.test.ts',
    reason:
      'Registered database test that runs mapProjectionLiveDb and wallFirstPageLiveDb against the local database. ' +
      'It constructs no client: it starts a PostgREST binary ITSELF (TRIPS_LOCAL_POSTGREST), bound to 127.0.0.1 on ' +
      'a port it probes, serving its own copy of LOCAL_DB_URL, which pressedPostgresServer refuses unless the host ' +
      'is loopback. It names SUPABASE_URL and the service key only to SET them for the two child processes, to that ' +
      'loopback origin and to a token minted from a secret generated per run; the children inherit nothing else ' +
      'and keep their own target gate, listed below. CI reaches it through the file glob of ' +
      'scripts/local-db/run-tests.sh, which this named-script scanner does not expand. EXEMPTION MEANS UNGUARDED, ' +
      'NOT SAFE — if the origin or the token ever comes from the environment, the exemption is void.',
  },
  {
    file: 'src/test/offlineToolExercises.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered test that runs the exercises beside the media workers, the monitor and the release scripts as ' +
      'child processes. It names SUPABASE_URL and the service key only to SET them for those children, to the dead ' +
      'loopback port and to "dummy"; they inherit no other setting. It constructs no client, and the exercises use ' +
      'a database in memory. EXEMPTION MEANS UNGUARDED, NOT SAFE — if a child is ever given an address or key from ' +
      'the environment, the exemption is void.',
  },
  {
    file: 'src/test/mediaAccessFailClosed.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test for the media access relay. It names SUPABASE_URL only to SET it, to the hardcoded ' +
      'literal "http://sb.example.test", and to restore whatever was there afterwards — mediaAccess builds a ' +
      'storage URL out of that variable, so the test has to give it one to assert on. It constructs NO client: ' +
      'it calls createClient nowhere, and injects its fakes through _setTestServiceClient. That in-file ' +
      'override is a STRONGER pin than the CI one, in the same way snapshotFreshnessGuard.test.ts is: it moves ' +
      'with the file rather than with package.json, and it cannot inherit whatever an operator .env names ' +
      'because it overwrites it. pinnedTestEnv is set because CI invokes it and the CI-surface rule requires ' +
      'the flag of any exemption CI runs; the loopback pin is the weaker of the two. EXEMPTION MEANS ' +
      'UNGUARDED, NOT SAFE — if this file is ever changed to construct a client, the exemption is void.',
  },

  {
    file: 'src/test/mediaProcessingWorker.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test for the media processing worker and its dimension sweep (census-media §30, §32). ' +
      'Its privacy case runs the real byte gate over rows as the sweep leaves them, and names SUPABASE_URL only ' +
      'to SET it to the hardcoded literal "http://sb.example.test" and to restore whatever was there afterwards, ' +
      'exactly as src/test/mediaAccessFailClosed.test.ts does, because mediaAccess builds a storage URL out of ' +
      'that variable. It constructs NO client: it calls createClient nowhere, and every Supabase call goes to ' +
      'in-file fakes. pinnedTestEnv is set because CI invokes it through the test script. EXEMPTION MEANS ' +
      'UNGUARDED, NOT SAFE — if this file is ever changed to construct a client, the exemption is void.',
  },

  {
    file: 'src/test/notificationPushTokenRegistryUnreadable.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test for the push-token registry read, over a REAL createClient for the same reason '
      + 'notificationIssuance.test.ts is: the question is whether supabase-js RESOLVES a PostgREST 500 into an '
      + '{error} the caller then ignores, and a hand-written double cannot answer it -- a double that returns '
      + 'whatever the test asked for proves the test, not the client. It also keys its induced failure on the '
      + 'exact projected column (select=push_token) rather than on the table, because notification_devices is read '
      + 'elsewhere in the same handler and a table-wide failure would trip a different branch. That precision only '
      + 'exists on the wire. It names NO Supabase credential variable: the URL and key are the in-file literals '
      + '"http://supabase.test" and "test-service-role-key", and the client is handed an injected counting fetch as '
      + 'its ONLY transport, so no request can leave the process whatever the environment holds -- a stronger pin '
      + 'than the CI one, in the same way mediaAccessFailClosed.test.ts is. pinnedTestEnv is set because CI invokes '
      + 'it and the CI-surface rule requires the flag on any exemption CI runs. EXEMPTION MEANS UNGUARDED, NOT SAFE '
      + '-- if the injected fetch is ever removed, or either literal ever comes from the environment, the exemption '
      + 'is void and this file must import the guard.',
  },

  {
    file: 'src/test/authSignupStatusNoClient.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test for GET /auth/signup-status on the NO-SERVICE-CLIENT path. It names SUPABASE_URL and '
      + 'SUPABASE_SERVICE_ROLE_KEY only to `delete` them from process.env, before a dynamic import() of '
      + 'src/lib/supabase.js — which is the ONLY way to reach that branch, because isServiceClientReady is a '
      + 'load-time const evaluated when the module is first imported, so the runner\'s own credentials would '
      + 'otherwise pin it true forever. The detector here is NAME-BASED and cannot tell a read of a credential '
      + 'from a DELETION of one, so it classified the file as a reacher on the strength of the two lines that '
      + 'take the credentials AWAY. The file constructs no client, calls createClient nowhere, and after those '
      + 'two deletes there is no URL left in the environment for anything to dial. Its whole subject is that the '
      + 'route must answer 503 {signupsEnabled:false} rather than open signups when nothing is readable — a '
      + 'fail-CLOSED assertion, which is why removing the credentials is the fixture and not a bypass. '
      + 'EXEMPTION MEANS UNGUARDED, NOT SAFE — if this file ever stops deleting those variables, or ever '
      + 'constructs a client, the exemption is void and it must import the guard.',
  },

  {
    file: 'src/test/discoveryFeedNoServiceClient.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test for GET /discovery/feed on the NO-SERVICE-CLIENT path (census-discovery §98, DV-83): '
      + 'a presented Bearer token with no client to resolve it must be refused as an unresolved viewer, not served '
      + 'as an anonymous empty feed. Same shape as authSignupStatusNoClient.test.ts: it names SUPABASE_URL and '
      + 'SUPABASE_SERVICE_ROLE_KEY only to `delete` them from process.env before a dynamic import() of '
      + 'src/lib/supabase.js, because isServiceClientReady is a load-time const and the runner\'s credentials would '
      + 'otherwise pin it true. The detector is NAME-BASED and cannot tell that deletion from a read. The file '
      + 'constructs no client, calls createClient nowhere, and asserts in before() that getServiceClient() is null, '
      + 'so nothing in it can dial a database. Every other network call goes through a fetch override that refuses '
      + 'the only upstreams the route calls. EXEMPTION MEANS UNGUARDED, NOT SAFE — if this file ever stops deleting '
      + 'those variables, or ever constructs a client, the exemption is void and it must import the guard.',
  },

  {
    file: 'src/test/wallSessionIntentLiveDbStatus.test.ts',
    pinnedTestEnv: true,
    reason:
      'W146 ANNOUNCEMENT half of the Wall session-intent live harness. Its whole job is to make the ordinary '
      + 'suite SAY, on every run, that src/test/wallSessionIntentLiveDb.test.ts (which DOES import the strict '
      + 'guard front door, and is therefore unregisterable in the curated test script) was not verified against '
      + 'a database. It reads process.env.SUPABASE_URL and process.env.SUPABASE_SERVICE_ROLE_KEY at exactly two '
      + 'lines, and uses both only to COMPOSE THE BANNER STRING that names what is missing. The detector here is '
      + 'NAME-BASED and cannot tell a read that dials from a read that describes. Measured on this file: zero '
      + 'createClient, zero getServiceClient, zero .from(, zero fetch, zero import of src/lib/supabase. '
      + 'Importing the strict guard here would make the file exit 2 on every ordinary run — which is precisely '
      + 'the silence it exists to prevent, so the exemption is not a convenience but the requirement. '
      + 'EXEMPTION MEANS UNGUARDED, NOT SAFE — if this file ever constructs a client or issues a request, the '
      + 'exemption is void and it must import the guard or leave the curated list.',
  },

  {
    file: 'src/test/inputAssistanceSelectionMemoryLiveDbStatus.test.ts',
    pinnedTestEnv: true,
    reason:
      'G226 ANNOUNCEMENT half of the §35 selection-memory live harness — the same construction as '
      + 'wallSessionIntentLiveDbStatus.test.ts above, for the same reason, and exempt on the same terms. Its '
      + 'whole job is to make the ordinary suite SAY, on every run, that '
      + 'src/test/inputAssistanceSelectionMemoryLiveDb.test.ts (which DOES import the strict guard front door, '
      + 'and is therefore unregisterable in the curated test script) was not verified against a database. It '
      + 'reads process.env.SUPABASE_URL and process.env.SUPABASE_SERVICE_ROLE_KEY at exactly two lines, and '
      + 'uses both only to COMPOSE THE BANNER STRING naming what is missing. The detector here is NAME-BASED '
      + 'and cannot tell a read that dials from a read that describes. MEASURED ON THIS FILE rather than '
      + 'asserted: zero createClient, zero getServiceClient, zero .from(, zero fetch, zero import of '
      + 'src/lib/supabase. Importing the strict guard here would make the file exit 2 on every ordinary run, '
      + 'which is precisely the silence it exists to prevent, so the exemption is the requirement rather than '
      + 'a convenience. pinnedTestEnv because CI invokes it and the CI-surface rule requires the flag of any '
      + 'exemption CI runs. EXEMPTION MEANS UNGUARDED, NOT SAFE — if this file ever constructs a client or '
      + 'issues a request, the exemption is void and it must import the guard or leave the curated list.',
  },

  {
    file: 'src/test/notificationIssuance.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test that answers "is the notification actually SENT" over a REAL createClient, for the ' +
      'reason the rabLifecycle suites below do: PostgrestBuilder calls _fetch inside then(), so a void write ' +
      'with no continuation issues no request at all, and a hand-written double cannot tell a CONSTRUCTED ' +
      'builder from a SENT one — it is the same seam unissuedWrites.test.ts uses. It also asserts ORDER (the ' +
      'dedupe read precedes the insert), which only exists on the wire. The client is handed its own transport ' +
      '(global: { fetch: makeRecordingFetch(...) }), so the installed fetch is never consulted and no request ' +
      'leaves the process, and SUPA_URL is the hardcoded literal "http://supabase.test" declared in the file ' +
      'rather than read from the environment. pinnedTestEnv because CI invokes it and the CI-surface rule ' +
      'requires the flag of any exemption CI runs. EXEMPTION MEANS UNGUARDED, NOT SAFE.',
  },

  {
    file: 'src/test/rabLifecycleTransitions.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test in the rabLifecycle family, built the same way and exempt for the same reasons as ' +
      'the three below. It proves that six booking transitions are COMPARE-AND-SWAP — that the write itself ' +
      'carries the expected-status predicate rather than a read having checked it first — and that question ' +
      'is only answerable against a real client, because what distinguishes the two is the request that goes ' +
      'on the wire. The client is handed its own transport (global: { fetch: makeRecordingFetch(...) }), so ' +
      'the installed fetch is never consulted and no request leaves the process, and SUPA_URL is the ' +
      'hardcoded literal "http://supabase.test" declared in the file rather than read from the environment. ' +
      'pinnedTestEnv because CI invokes it. EXEMPTION MEANS UNGUARDED, NOT SAFE.',
  },

  {
    file: 'src/test/rabLifecycleRestrictions.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test in the same family as the two rabLifecycle suites below, built the same way and ' +
      'for the same reason: it drives the real routes over a REAL createClient because the question is ' +
      'whether the restriction path READS what it claims to and the route ISSUES what it claims to, and a ' +
      'hand-written double answers that by construction rather than by measurement. The client is handed its ' +
      'own transport (global: { fetch: makeRecordingFetch(...) }), so the installed fetch is never consulted ' +
      'and no request leaves the process, and SUPA_URL is the hardcoded literal "http://supabase.test" ' +
      'declared in the file rather than read from the environment. pinnedTestEnv because CI invokes it and ' +
      'the CI-surface rule requires the flag of any exemption CI runs. EXEMPTION MEANS UNGUARDED, NOT SAFE.',
  },

  {
    file: 'src/test/rabLifecycleNoShowAttribution.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test that proves the no-show attribution path over a REAL createClient, for the same ' +
      'reason as rabLifecycleCounters below: the question is whether the route ISSUES the write the sweeper ' +
      'later reads, and a hand-written double answers that question by construction rather than by ' +
      'measurement. Same two in-file pins: the client is given its own transport ' +
      '(global: { fetch: makeRecordingFetch(...) }), so the installed fetch is never reached and no request ' +
      'leaves the process, and the URL is the hardcoded literal "http://supabase.test" declared in the file ' +
      'rather than read from the environment. pinnedTestEnv because the test script names it and the ' +
      'CI-surface rule requires the flag of any exemption CI invokes. EXEMPTION MEANS UNGUARDED, NOT SAFE — ' +
      'void the moment the real fetch is let through or the URL comes from the environment.',
  },

  {
    file: 'src/test/rabLifecycleCounters.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test that drives the real Rent-a-Buddy routes over a REAL createClient, deliberately. ' +
      'What it proves is that three lifecycle counters move with the WRITE the route issues rather than with a ' +
      'read set, and a hand-written double cannot tell a CONSTRUCTED PostgrestBuilder from a SENT request — ' +
      'that distinction is precisely how twenty unissued writes stayed green for months, so the fake that ' +
      'cannot see it is the wrong instrument here. Two facts in the file itself, both stronger than the CI ' +
      'pin, keep it off the network: the client is handed its OWN transport, ' +
      'createClient(SUPA_URL, SUPA_KEY, { global: { fetch: makeRecordingFetch(...) } }), so the installed ' +
      'fetch is never consulted and no request can leave the process; and SUPA_URL is the hardcoded literal ' +
      '"http://supabase.test" declared in the file, never read from the environment, so an operator .env ' +
      'cannot redirect it. It carries pinnedTestEnv because CI does invoke it — the test script names it — ' +
      'and the CI-surface rule requires that flag of any exemption CI runs; the loopback pin is a third, ' +
      'weaker pin on top of the two above. EXEMPTION MEANS UNGUARDED, NOT SAFE — if this file is ever changed ' +
      'to let the real fetch through, or to take its URL from the environment, the exemption is void and it ' +
      'must import the guard.',
  },

  {
    file: 'src/test/guardReachability.test.ts',
    pinnedTestEnv: true,
    reason:
      'The mutation suite for check:guard-reachability. It sets SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY as CHILD ' +
      'PROCESS environment for a spawned checker — to hardcoded literals, the loopback discard port and "dummy" — ' +
      'in the one case that proves the manual-claim verdict does NOT move with the ambient environment. That case ' +
      'exists because the verdict once DID move, so the credential names have to appear in it. The test constructs ' +
      'no client and issues no request; it reads the spawned process\'s exit code and printed counts. EXEMPTION ' +
      'MEANS UNGUARDED, NOT SAFE.',
  },

  {
    file: 'src/test/guardCoverageReachability.test.ts',
    // pinnedTestEnv for the same reason as the entries below: `pnpm test` names
    // it and pins SUPABASE_URL on the command line.
    pinnedTestEnv: true,
    reason:
      'The mutation suite for THIS script. It is classified reachable because it writes probe files whose ' +
      'CONTENT quotes credential names as fixture text — including one case that exists specifically to prove ' +
      'a credential name in a string literal is still treated as reachable, which is the narrowing this ' +
      'script must NOT do. Building those fixtures by concatenation to dodge the pattern would be evading ' +
      'the guard this file exists to defend, so the fixture text stays literal and the exemption is taken ' +
      'openly. The test constructs no client and issues no request; it spawns this script as a child ' +
      'process and reads its exit code and printed counts. EXEMPTION MEANS UNGUARDED, NOT SAFE.',
  },

  {
    file: 'src/test/rentBuddyBookingWriters.test.ts',
    // pinnedTestEnv because CI invokes it: the `test` script names this file,
    // and the CI-surface rule requires the flag of any exemption CI runs.
    pinnedTestEnv: true,
    reason:
      'Structural test behind migration 3820 (PAY-002: only the API, as service_role, writes a Rent-a-Buddy ' +
      'booking). It is classified reachable because it names SUPABASE_SERVICE_ROLE_KEY — inside a regular ' +
      'expression it matches against the SOURCE TEXT of src/lib/supabase.ts, to pin that the API\'s one client ' +
      'is built from the service-role key and not from a user\'s JWT (3820\'s boundary would refuse a ' +
      'user-scoped client\'s writes). It also greps route sources for `createClient(`. It reads files with ' +
      'readFileSync and nothing else: it imports no Supabase module, never reads process.env, constructs no ' +
      'client and issues no request, so no value of the variable it names can reach anything. The name was ' +
      'first assembled from fragments so the pattern would not see it; that is evading this guard, so the ' +
      'name is written out and the exemption is taken openly, as guardCoverageReachability.test.ts does. ' +
      'EXEMPTION MEANS UNGUARDED, NOT SAFE — if this file ever reads the environment or builds a client, the ' +
      'exemption is void and it must import the guard.',
  },

  {
    file: 'src/test/snapshotFreshnessGuard.test.ts',
    // pinnedTestEnv because the CI-surface rule requires it of any exemption CI
    // invokes, and because the premise is true here as well: `pnpm test` names
    // this file and pins SUPABASE_URL on the command line. Its own hardcoded
    // override is an ADDITIONAL, stronger pin on top of that, not a substitute
    // for it — so the conditional re-check of package.json still applies.
    pinnedTestEnv: true,
    reason:
      'Registered unit test that spawns src/scripts/checkFlagSchemaPrerequisites.ts as a CHILD PROCESS and ' +
      'sets SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY for it to hardcoded literals — the loopback discard ' +
      'port and the string "dummy" — AFTER spreading process.env, so the override wins and the child cannot ' +
      'inherit whatever an operator .env names. That is a stronger pin than the pinnedTestEnv entries below, ' +
      'which rely on package.json: this one is in the file itself and moves with it. The test constructs no ' +
      'client and issues no request of its own. EXEMPTION MEANS UNGUARDED, NOT SAFE — if this file is ever ' +
      'changed to pass the ambient credentials through, the exemption is void and it must import the guard.',
  },

  ...[
    'src/test/events-extension.test.ts',
    'src/test/mediaAccess.test.ts',
    'src/test/mediaFileWidthTransform.test.ts',
    'src/test/mediaFileQualityTransform.test.ts',
    'src/test/mediaLib.test.ts',
    'src/test/mediaSignBatchTransform.test.ts',
    'src/test/mediaUploadHardening.test.ts',
    'src/test/messaging.test.ts',
    'src/test/ogImageVisibility.test.ts',
    'src/test/storyMediaOwnership.test.ts',
    // ADDED 2026-09-16 with the verification phase's privacy/authorization lane.
    // Same shape as its neighbours above, checked rather than assumed: it names
    // SUPABASE_URL only to save and restore the string around its own express
    // server, injects a fake through `_setTestClient`, calls `createClient`
    // nowhere, and every fetch it issues is to 127.0.0.1 on a port it opened
    // itself. It is in the `test` script, so the loopback pin below covers it.
    'src/test/verifyAuthzVoiceMediaOwnership.test.ts',
    // ADDED 2026-09-26 with the Media §37 video lane. Same shape, checked: it
    // names SUPABASE_URL only to save and restore the string around its own
    // express server, injects a fake through `_setTestClient`, calls
    // `createClient` nowhere, and answers the one Storage read /complete makes
    // (a `https://storage.test/` signed URL) from an in-memory map. It is in the
    // `test` script, so the loopback pin below covers it.
    'src/test/mediaVideoTransport.test.ts',
  ].map((file) => ({
    file,
    pinnedTestEnv: true,
    reason:
      'Unit test in the `test` script that ci.yml runs. It names SUPABASE_URL only to build or restore a URL ' +
      'string; it constructs no client and issues no request. CI runs it with SUPABASE_URL pinned to the ' +
      'loopback discard port and a dummy service key ON THE COMMAND LINE, so the target is fixed by the ' +
      'invocation. Importing the guard would refuse (a loopback URL has no project ref) and take the entire ' +
      'unit suite red. This exemption is conditional: it is void the moment that pin leaves package.json, ' +
      'which is re-checked here on every run.',
  })),

  {
    file: 'src/lib/deploymentEnvironment.ts',
    reason:
      'The BETA-vs-PRODUCTION deployment rule (docs/ops/beta-runtime-runbook.md). It reads SUPABASE_URL only to ' +
      'PARSE its project ref and compare it with portava-beta\'s, and refuses to let a PORTAVA_DEPLOYMENT_ENV=beta ' +
      'process start against any other project. It constructs no client, calls createClient nowhere and issues ' +
      'no request. It is imported (through lib/deploymentEnvironmentGuard.ts) by the production API entry, ' +
      'src/index.ts, so the CI front door here would refuse production startup — the "process is SUPPOSED to ' +
      'talk to production" case. EXEMPTION MEANS UNGUARDED, NOT SAFE — if this file ever constructs a client or ' +
      'sends a request, the exemption is void.',
  },
  {
    file: 'src/test/mediaFileOwnership.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test for lib/mediaPathOwnership.ts. Its client is helpers/ownedFilesWorld.ts, whose injected ' +
      'fetch answers in memory. It sets SUPABASE_URL to a made-up origin to build stored addresses, and hands the ' +
      'one child it starts (scripts/backfill-media-assets.ts) a loopback URL of its own in-memory server and the key ' +
      '"dummy", after spreading process.env, so the child cannot inherit a real target. EXEMPTION MEANS UNGUARDED, ' +
      'NOT SAFE: if this file ever passes ambient credentials through, the exemption is void.',
  },
  {
    file: 'src/test/deploymentEnvironmentGuard.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test for lib/deploymentEnvironment.ts. It names SUPABASE_URL only as a KEY of env objects ' +
      'it hands to the pure rule and to CHILD processes; it constructs no client and issues no request. Each ' +
      'child env is built by stripping every SUPABASE_*, EXPO_PUBLIC_*, SENTRY_*, PORTAVA_*, SESSION_SECRET, PORT ' +
      'and DATABASE_URL variable and any value carrying production\'s ref, then adding the case\'s values. The ' +
      'only child that loads the server (src/index.ts) gets a made-up project ref and NO service-role key or ' +
      'session secret, so it exits 1 at the deployment guard — or, were the guard unwired, at assertRequiredEnv ' +
      '— before ./app can listen or a scheduler can start. Importing the CI front door would refuse (the curated ' +
      'test line pins a loopback URL with no ref). EXEMPTION MEANS UNGUARDED, NOT SAFE — if this file ever builds ' +
      'a client, or gives the src/index.ts child a real ref or a service key, the exemption is void.',
  },
  {
    file: 'src/test/memoryProjectionRegistry.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test of counted source completeness over the installed Supabase client. The client ' +
      'receives only the in-file literals http://127.0.0.1:9 and offline-fixture, with auth persistence and ' +
      'refresh disabled. Its injected fetch implements capped PostgREST responses entirely in memory; no ' +
      'ambient fetch or credential is used. The transport sentinel test verifies the ambient fetch is never ' +
      'called. The existing package.json invocation pin is independently checked through pinnedTestEnv. ' +
      'EXEMPTION MEANS UNGUARDED, NOT SAFE: removal of the injected transport or use of an environment target ' +
      'voids this exemption and requires the normal guarded database entry point.',
  },
  {
    file: 'src/test/tripLeave.route.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test of the leave route. One describe hands the real notification service a client ' +
      'with the literal http://supabase.test and "key", a name reserved never to resolve; its injected fetch ' +
      'answers every path from memory and never forwards a request. The package.json test invocation pin is ' +
      'independently enforced by pinnedTestEnv. EXEMPTION MEANS UNGUARDED, NOT SAFE: changing the literal ' +
      'target or removing the injected transport voids this exemption and requires a guarded entry point.',
  },
  {
    file: 'src/test/compassTripProjectionReads.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test of unread trip projections over the installed Supabase client. Its client ' +
      'uses only the literal http://127.0.0.1:9 and offline-test-key, with auth persistence, refresh and ' +
      'URL session detection disabled. Injected fetch validates the loopback target and GET method and ' +
      'returns in-memory PostgREST responses; it never forwards a request. The transport sentinel proves ' +
      'ambient fetch receives zero calls for valid and malformed reads. The package.json test invocation ' +
      'pin is independently enforced by pinnedTestEnv. EXEMPTION MEANS UNGUARDED, NOT SAFE: changing the ' +
      'literal target or removing the injected transport voids this exemption and requires a guarded entry point.',
  },

  // ── 2026-10-16 media/memory/compass batch. Each entry was READ, not pattern-
  // matched: the line cited is the credential name or createClient( the scan
  // found, and the reason says what stops it dialing a real project.
  //
  // Library code in the production request/worker path — same class as
  // src/lib/mediaAccess.ts above: it reads SUPABASE_URL only to learn the
  // storage ORIGIN it must compare signed URLs against; it constructs no client
  // (the caller hands one in). A guard here would refuse the production worker.
  {
    file: 'src/lib/media/adaptive/runtime.ts',
    reason:
      'adaptiveConfig() (runtime.ts:13) copies SUPABASE_URL into AdaptiveConfig.storageOrigin after refusing a ' +
      'non-https, credentialed, query- or hash-bearing value (runtime.ts:18-20); service.ts:16 then refuses any ' +
      'signed source URL whose origin differs. It constructs no client: createAdaptiveQueueBridge(client) takes ' +
      'the caller\'s. Library code loaded by the production media worker; it does not choose the target, its ' +
      'callers do. No package script names it. Unguarded.',
  },
  {
    file: 'src/lib/media/imageVariants/runtime.ts',
    reason:
      'imageVariantsConfigFromEnv() (runtime.ts:33) copies SUPABASE_URL into ImageVariantsConfig.storageOrigin; ' +
      'canonical.ts:62 refuses a non-https/credentialed/path-bearing origin and canonical.ts:69-70 refuses a ' +
      'signed URL whose origin or object path differs. It constructs no client: createImageVariantsRuntime(sc, …) ' +
      'takes the caller\'s. Library code loaded by the production media worker and route; no package script ' +
      'names it. Unguarded.',
  },
  {
    file: 'src/lib/media/vendors/imageUnderstandingJob.ts',
    reason:
      'runImageUnderstandingJob (imageUnderstandingJob.ts:34) passes (input.env ?? process.env).SUPABASE_URL as the ' +
      'storage origin to acquireImageUnderstandingPixels, which refuses anything but https://<ref>.supabase.co ' +
      '(imageUnderstandingPixels.ts:62) and any signed URL off that origin or object path (:72). It constructs no ' +
      'client; input.sc is the caller\'s. Library code on the production vision worker path; no package script ' +
      'names it. Unguarded.',
  },
  {
    file: 'src/lib/media/visualIndex/canonicalImageAcquisition.ts',
    reason:
      'createCanonicalVisualImageAcquirer reads ctx.env.SUPABASE_URL (canonicalImageAcquisition.ts:63-64) only to ' +
      'pin the storage origin — refused unless it is exactly https://<ref>.supabase.co — and refuses a signed URL ' +
      'off that origin or object path (:89-90). It constructs no client; ctx.sc is the caller\'s. Library code on ' +
      'the production visual-index worker path; no package script names it. Unguarded.',
  },

  // Unregistered unit tests whose ONLY Supabase surface is a REAL createClient
  // handed a literal, non-routable URL and an injected fetch that answers in
  // memory and never forwards — the shape compassTripProjectionReads.test.ts
  // and notificationPushTokenRegistryUnreadable.test.ts are exempt on. None is
  // named by any package script (deriveCiSurface finds none), so CI never
  // invokes them directly; but the exemption does not rest on that — they
  // CANNOT DIAL ANYTHING while the injected fetch is the client's only transport.
  ...[
    ['src/test/compassSocialTripRosterConsumer.test.ts', 'compassSocialTripRosterConsumer.test.ts:57 — createClient("http://127.0.0.1:9", "dummy"), injected fetch asserts GET and the loopback origin and answers in memory'],
    ['src/test/compassTripRosterConsumer.test.ts', 'compassTripRosterConsumer.test.ts:57 — createClient("http://127.0.0.1:9", "dummy"), injected fetch asserts GET, records the URL and answers in memory'],
    ['src/test/compassTripSavedIdeasConsumer.test.ts', 'compassTripSavedIdeasConsumer.test.ts:56 — createClient("http://127.0.0.1:9", "dummy"), injected fetch records any non-loopback or non-GET request as unexpected and answers in memory'],
    ['src/test/helpers/tripCompassDayCountFixture.ts', 'tripCompassDayCountFixture.ts:58 — a helper (imported by tests, named by no script): createClient("http://127.0.0.1:9", "dummy"), injected fetch asserts the loopback origin and answers in memory'],
    ['src/test/helpers/tripCompassRangeFixture.ts', 'tripCompassRangeFixture.ts:58 — a helper (imported by tests, named by no script): createClient("http://127.0.0.1:9", "dummy"), injected fetch asserts GET and the loopback origin and answers in memory'],
    ['src/test/helpers/ownedFilesWorld.ts', 'ownedFilesWorld.ts, a helper (imported by mediaFileOwnership.test.ts, named by no script): createClient("http://owned-files.invalid", "not-a-key"), a name reserved never to resolve; the injected fetch answers from in-memory tables and never forwards'],
    ['src/test/layoverMetricsWindowReads.test.ts', 'layoverMetricsWindowReads.test.ts:234 — createClient("https://fixture.invalid", "fixture-key"), a name reserved never to resolve; injected fetch records and answers in memory'],
    ['src/test/mediaDerivativeWorker.test.ts', 'mediaDerivativeWorker.test.ts:222 — createClient("https://synthetic.invalid", "synthetic-key"); injected fetch only captures the abort signal and returns a test-controlled promise'],
    ['src/test/mediaRetainedCaptionTranslationCleanup.test.ts', 'mediaRetainedCaptionTranslationCleanup.test.ts:164 and :179 — createClient("http://127.0.0.1:9", "synthetic-only"); each injected fetch fabricates the Storage upload Response (or throws a synthetic transport error) in memory'],
    ['src/test/memoryFalseMemoryRateReadBoundary.test.ts', 'memoryFalseMemoryRateReadBoundary.test.ts:205 — createClient("http://127.0.0.1:9", "dummy"), injected fetch asserts the loopback origin and answers per table in memory; globalThis.fetch is restored to the original at :112, never called through'],
    ['src/test/messageTranslationInitialLifecycle.test.ts', 'messageTranslationInitialLifecycle.test.ts:470 — createClient("http://translation.fixture.invalid", "synthetic-key"), injected fetch asserts that origin and answers per table in memory'],
    ['src/test/tripCompassRosterProjection.test.ts', 'tripCompassRosterProjection.test.ts:16 — createClient("http://127.0.0.1:9", "dummy"), injected fetch asserts GET, records the URL and answers in memory'],
    ['src/test/tripCompassSavedIdeasProjection.test.ts', 'tripCompassSavedIdeasProjection.test.ts:22 — createClient("http://127.0.0.1:9", "dummy"), injected fetch records any non-loopback or non-GET request as unexpected and answers in memory'],
  ].map(([file, where]) => ({
    file,
    reason:
      `Unit test over a REAL supabase-js client that cannot dial: ${where}. The URL and key are in-file literals, ` +
      'never read from the environment, and the injected fetch is the client\'s only transport. No package script ' +
      'names the file. EXEMPTION MEANS UNGUARDED, NOT SAFE — if the injected fetch is ever removed or the URL ever ' +
      'comes from the environment, the exemption is void and this file must import the guard.',
  })),

  // Unregistered unit tests that NAME a Supabase credential variable only as a
  // SYNTHETIC VALUE in an env object handed to the code under test (or to a
  // child process the test spawns from a temp-dir copy of a runner), never
  // reading the operator's value, and construct no client. The detector is
  // NAME-BASED and cannot tell "sets a fake" from "reads the real one".
  ...[
    ['src/test/helpers/mediaVisualSidecarFixture.ts', 'mediaVisualSidecarFixture.ts:67 sets SUPABASE_URL to the in-file literal visualOrigin ("https://synthetic-fixture.supabase.co", :6) inside an env object for the visual-index context; its sc is an in-memory fake and its signed URLs are fabricated (:22). A helper named by no script'],
    ['src/test/imageUnderstanding.test.ts', 'imageUnderstanding.test.ts:31 sets SUPABASE_URL to "https://synthetic.supabase.co" in a local env object; every runImageUnderstandingJob/readImageUnderstandingStorageBytes call injects a fetch transport (:73, :205, :247, :276, :298) that answers in memory or from a 127.0.0.1 server, and the HTTP app is wired to a fake via _setTestClient (:320)'],
    ['src/test/mediaDerivativeIntegration.test.ts', 'mediaDerivativeIntegration.test.ts:78 and :84 pass SUPABASE_URL as "https://storage.example.test" (and a credentialed variant that must be refused) to adaptiveConfig() — a pure config parser; nothing is fetched with it'],
    ['src/test/mediaEncodingCi.test.ts', 'mediaEncodingCi.test.ts:21 puts SUPABASE_URL "https://synthetic.invalid" and a synthetic service key in the environment of a temp-dir control script (prepare.mjs, :92) to prove they are NOT forwarded; nothing constructs a client'],
    ['src/test/mediaEncodingRunner.test.ts', 'mediaEncodingRunner.test.ts:275 hands "https://synthetic.invalid" to a temp-dir copy of scripts/run-media-encoding-tests.mjs (:169), whose generated fixture tests assert the runner re-pinned SUPABASE_URL to http://127.0.0.1:9 and the keys to dummy (:114-115, :153-154)'],
    ['src/test/mediaImageVariantsEnqueue.test.ts', 'mediaImageVariantsEnqueue.test.ts:16 sets SUPABASE_URL to the fixture origin "https://image-synthetic.supabase.co" (helpers/imageVariantsFixture.ts:23) in a local env object; the client is the fixture\'s in-memory fake and the test asserts zero signs and zero fetches (:39, :56, :75, :142)'],
    ['src/test/mediaImageVariantsRoute.test.ts', 'mediaImageVariantsRoute.test.ts:114-115 SETS process.env.SUPABASE_URL to the fixture origin "https://image-synthetic.supabase.co" and restores the previous value after; :181 uses it in a local env object. Clients are the fixture\'s in-memory fakes; fetch is the fixture\'s recorder'],
    ['src/test/mediaImageVariantsRuntime.test.ts', 'mediaImageVariantsRuntime.test.ts:61-63 SETS process.env.SUPABASE_URL to the fixture origin "https://image-synthetic.supabase.co" and restores it after; every runtime is built with { fetch: fixture.fetch } (:13, :41, :67 …) over the fixture\'s fake sc'],
    ['src/test/mediaJobRegistry.test.ts', 'mediaJobRegistry.test.ts:25 passes SUPABASE_URL "https://synthetic-project.supabase.co" to configuredMediaJobHandler over makeFeedDb\'s in-memory client and asserts construction touches no table (:29); no request is issued'],
    ['src/test/mediaSqlRunner.test.ts', 'mediaSqlRunner.test.ts:232-234 hands "https://synthetic.invalid" values to a temp-dir copy of scripts/run-media-sql-tests.mjs (:154), whose generated fixture tests assert the runner re-pinned SUPABASE_URL to http://127.0.0.1:9 and the keys to dummy (:248-249)'],
    ['src/test/helpers/acceptRecoveryWorld.ts', 'acceptRecoveryWorld.ts forks an isolated worker with the URL of its own loopback gateway and a synthetic api-N worker name'],
    ['src/test/memoryNativeCi.test.ts', 'memoryNativeCi.test.ts:116 puts SUPABASE_URL "https://must-not-reach.invalid" and a fake key into a temp-dir control script\'s environment to prove they do not leak (leakNames, :54); :241 and :342 only match source text'],
    ['src/test/memoryNativeRunner.test.ts', 'memoryNativeRunner.test.ts:176-177 hands "https://synthetic.invalid" values to a temp-dir copy of scripts/run-memory-native-tests.mjs (:79), whose generated fixture tests assert the runner re-pinned them to http://127.0.0.1:9 / dummy (:168-170)'],
    ['src/test/memoryRenditionEnqueue.test.ts', 'memoryRenditionEnqueue.test.ts:53 sets SUPABASE_URL to the fixture origin "https://image-synthetic.supabase.co" (helpers/imageVariantsFixture.ts:23) in a local env object handed to enqueueMemoryItemRenditions; :232 and :261 SET process.env.SUPABASE_URL to the same synthetic origin "https://image-synthetic.supabase.co" (:150) for the route cases and restore the previous value after (withEnv). Clients are the fixture\'s in-memory fake and an in-file array-backed fake; the queue RPC is captured, nothing is fetched'],
    ['src/test/memorySqlRunner.test.ts', 'memorySqlRunner.test.ts:113-115 hands "https://synthetic.invalid" values to a temp-dir copy of scripts/run-memory-sql-tests.mjs (:55), whose generated fixture tests assert the runner re-pinned them to http://127.0.0.1:9 / dummy (:105-107)'],
  ].map(([file, where]) => ({
    file,
    reason:
      `Names a Supabase credential variable only to SET a synthetic value: ${where}. It reads no operator ` +
      'credential and calls createClient nowhere. No package script names the file. EXEMPTION MEANS UNGUARDED, ' +
      'NOT SAFE — if this file ever reads the real variable or constructs a client, the exemption is void and it ' +
      'must import the guard.',
  })),

  {
    file: 'src/test/helpers/acceptRecoveryWorker.ts',
    reason: 'The test child checks NODE_ENV, parent IPC, a loopback-only fixture URL and a synthetic api-N key ' +
      'before loading the server. Its parent builds a fresh environment. This exemption is limited to that fixture.',
  },
  {
    file: 'src/test/helpers/accountDeletionInterruption.ts',
    reason: 'createClient("http://deletion-worker.invalid", "synthetic") with an injected fetch that hands every ' +
      'request to the disposable database client its caller opened; Auth and Storage are replaced in memory. It reads ' +
      'no environment. EXEMPTION MEANS UNGUARDED, NOT SAFE: void if the injected fetch is removed or the URL changes.',
  },
  {
    file: 'src/test/helpers/erasureWorker.ts',
    reason: 'createClient("http://erasure-worker.invalid", "synthetic") with an injected fetch that answers from a ' +
      'loopback PostgreSQL clone and the synthetic providers, and throws for any other host. Its parent starts it ' +
      'without credentials. EXEMPTION MEANS UNGUARDED, NOT SAFE: void if the injected fetch or the loopback check goes.',
  },

  // Registered (CI-run) unit tests with a REAL createClient that cannot dial —
  // pinnedTestEnv because CI invokes them through the test script. Importing
  // the guard would refuse the loopback pin and take the unit suite red.
  ...[
    ['src/test/notificationProducerRace.test.ts', 'notificationProducerRace.test.ts uses the fixed supabase.test origin and an injected in-memory ledger that resolves the two competing writes'],
    ['src/test/notifications.test.ts', 'notifications.test.ts uses the fixed fixture.invalid origin and an injected fetch that constructs the two inbox pages and count responses in memory'],
    ['src/test/blockGuardReadHonesty.test.ts', 'blockGuardReadHonesty.test.ts:26 — createClient("http://block.fixture.invalid", "dummy-only"), injected fetch asserts that origin and the /rest/v1/blocks path and answers in memory'],
    ['src/services/layover/__tests__/layoverCrewLocationRoute.test.ts', 'layoverCrewLocationRoute.test.ts:536 — createClient("http://db.invalid", "k"), a name reserved never to resolve; the injected fetch makes one failed or cut answer in memory per case'],
    ['src/test/memoryQualityMetrics.test.ts', 'memoryQualityMetrics.test.ts:1071 — createClient("http://127.0.0.1:9", "dummy"), injected fetch asserts the loopback origin and the /rest/v1/trip_saved_places path and answers in memory (its other fetch, :639, targets the test\'s own 127.0.0.1 app server)'],
    ['src/test/personalDataExport.test.ts', 'personalDataExport.test.ts, gated() — createClient("http://database.test", "key"), a name reserved never to resolve; the injected fetch records the path and answers in memory'],
    ['src/test/safeReturn.test.ts', 'safeReturn.test.ts:1415 — createClient("http://127.0.0.1:9", "unused"), injected fetch asserts the loopback origin and answers in memory'],
    ['src/test/trailFundedOptions.test.ts', 'trailFundedOptions.test.ts uses a loopback fixture and an injected fetch that answers the reviewed option and fare RPCs in memory'],
    ['src/test/trailFundingSnapshot.test.ts', 'trailFundingSnapshot.test.ts uses loopback fixtures with injected fetch implementations for the funding RPCs'],
    ['src/test/tripPlanVisibilityRuling.test.ts', 'tripPlanVisibilityRuling.test.ts:307 — createClient("http://127.0.0.1:9", "dummy"), injected fetch asserts the loopback origin and GET and answers in memory'],
    ['src/test/tripPrivateAnchorLifecycle.test.ts', 'tripPrivateAnchorLifecycle.test.ts:255 — createClient("http://127.0.0.1:9", "dummy"), injected fetch asserts the loopback origin and answers per table in memory'],
  ].map(([file, where]) => ({
    file,
    pinnedTestEnv: true,
    reason:
      `Registered unit test over a REAL supabase-js client that cannot dial: ${where}. URL and key are in-file ` +
      'literals and the injected fetch is the client\'s only transport — a stronger pin than the package.json ' +
      'loopback one, which pinnedTestEnv re-verifies independently. EXEMPTION MEANS UNGUARDED, NOT SAFE — if the ' +
      'injected fetch is ever removed or the URL ever comes from the environment, the exemption is void and this ' +
      'file must import the guard or leave the curated list.',
  })),

  {
    file: 'src/test/blockListKeysetPaging.test.ts',
    pinnedTestEnv: true,
    reason:
      'Registered unit test for the whole-list block readers (census-telegraph §98), over a REAL createClient for '
      + 'the reason notificationPushTokenRegistryUnreadable.test.ts gives: what is being proved is what postgrest-js '
      + 'itself does with a capped, empty-bodied or failed page — it resolves { data: null, error: null } for a 404 '
      + 'or 2xx with an empty body, and it retries a rejected GET — and a hand-written double cannot answer that. It '
      + 'names NO Supabase credential variable: the URL and key are the in-file literals "http://127.0.0.1:9" and '
      + '"dummy", and every client is handed an injected fetch, a PostgREST emulator over in-memory rows, as its '
      + 'ONLY transport, so no request can leave the process whatever the environment holds. Importing the CI front '
      + 'door would refuse (the curated test line pins a loopback URL with no project ref). pinnedTestEnv is set '
      + 'because CI invokes it through the test script. EXEMPTION MEANS UNGUARDED, NOT SAFE -- if the injected fetch '
      + 'is ever removed, or either literal ever comes from the environment, the exemption is void and this file must '
      + 'import the guard.',
  },
  {
    file: 'src/test/helpers/deadDatabase.ts',
    reason:
      'Sets the address to http://127.0.0.1:9 and the key to a dummy, for unit tests that may be started alone. It ' +
      'names the two variables only to overwrite them, and builds no client. EXEMPTION MEANS UNGUARDED, NOT SAFE: ' +
      'if it ever takes a value from the environment, the exemption is void.',
  },
  ...[
    'src/test/localTargetGuard.test.ts',
    'src/test/localTargetScripts.test.ts',
  ].map((file) => ({
    file,
    pinnedTestEnv: true,
    reason:
      'Registered test of the local-only guard. The first file hands made-up environments to the pure decision and ' +
      'builds no client. The second starts the guarded scripts in child processes and writes their whole ' +
      'environment itself: dummy keys, and a preloaded module that lets them reach only the two servers the test ' +
      'opened on 127.0.0.1. Nothing of the environment it runs in reaches them. EXEMPTION MEANS UNGUARDED, NOT ' +
      'SAFE: if a child is ever started without that module, the exemption is void.',
  })),
];

// ─────────────────────────────────────────────────────────────────────────────
// The pinned-target fact the unit-test exemptions depend on.
// ─────────────────────────────────────────────────────────────────────────────
const LOOPBACK_URL_RE = /SUPABASE_URL=(?:https?:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\b/;

function assertPinnedTestEnv(pkg) {
  const body = (pkg.scripts ?? {}).test;
  if (typeof body !== 'string' || body.trim() === '') {
    problem(
      "artifacts/api-server/package.json defines no 'test' script, but EXEMPT entries marked pinnedTestEnv " +
        'depend on it: they are exempt only because that script pins SUPABASE_URL to a loopback address. ' +
        'With the script gone the premise is gone. Re-derive those exemptions.',
    );
    return false;
  }
  if (!LOOPBACK_URL_RE.test(body)) {
    problem(
      "artifacts/api-server/package.json's 'test' script no longer pins SUPABASE_URL to a loopback address. " +
        'That pin is the entire reason the unit tests marked pinnedTestEnv in ' +
        'artifacts/api-server/scripts/check-guard-coverage.mjs are exempt from the Supabase guard: CI runs ' +
        'them, and they were unguarded only because the invocation itself made the target unreachable. It no ' +
        'longer does. Either restore the pin, or import ' +
        GUARD_REL +
        ' in those files and drop their exemptions.',
    );
    return false;
  }
  return true;
}

/**
 * The database suites marked pinnedTestEnv are not run by the 'test' script but
 * by this runner, so the pin that matters for them is the one on ITS command
 * lines. Every `--test` command there must carry it, whatever starts it (node,
 * tsx) and however it is wrapped: one unpinned run would hand those suites
 * whatever SUPABASE_URL the job happens to hold.
 */
const LOCAL_DB_RUNNER_REL = 'scripts/local-db/run-tests.sh';
function assertLocalDbRunnerPinned() {
  const abs = join(PKG_ROOT, LOCAL_DB_RUNNER_REL);
  const runs = existsSync(abs)
    ? readFileSync(abs, 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')
        .replace(/\\\n/g, ' ').split('\n').filter((l) => /\s--test(?:\s|$)/.test(l))
    : [];
  const unpinned = runs.filter((l) => !/^\s*SUPABASE_URL=/.test(l) || !LOOPBACK_URL_RE.test(l));
  if (runs.length > 0 && unpinned.length === 0) return true;
  problem(
    `${LOCAL_DB_RUNNER_REL} ` +
      (runs.length === 0
        ? 'has no `--test` command this check can read'
        : `runs ${unpinned.length} \`--test\` command(s) without pinning SUPABASE_URL to a loopback address`) +
      '. That pin is why the src/test/db/ suites marked pinnedTestEnv in ' +
      'artifacts/api-server/scripts/check-guard-coverage.mjs are exempt from the Supabase guard although CI ' +
      'runs them. Restore it, or re-derive those exemptions.',
  );
  return false;
}

// ─────────────────────────────────────────────────────────────────────────────
// THE CI SURFACE, DERIVED — not asserted, not copied from a comment.
//
// Read every workflow under .github/workflows/, take the api-server package
// scripts they invoke through the two wrappers, then follow those scripts
// through package.json and through scripts/run-all-checks.sh until the set
// stops growing. The entry files are whatever src/ paths the resolved script
// bodies name.
// ─────────────────────────────────────────────────────────────────────────────
const WRAPPER_INVOCATIONS = [
  // bash .github/scripts/pnpm-run.sh <dir> <name> <script>
  /pnpm-run\.sh[ \t]+(\S+)[ \t]+(\S+)[ \t]+(\S+)/g,
  // bash .github/scripts/run-live-suite.sh <label> <dir> <name> <script>
  /run-live-suite\.sh[ \t]+\S+[ \t]+(\S+)[ \t]+(\S+)[ \t]+(\S+)/g,
];
const API_SERVER_DIR = 'artifacts/api-server';
const SRC_PATH_RE = /(?:^|[\s"'`=])(src\/[A-Za-z0-9_./-]+\.(?:ts|tsx|mts|mjs|js))/g;

function deriveCiSurface(pkg) {
  const workflowsDir = join(REPO_ROOT, '.github', 'workflows');
  if (!existsSync(workflowsDir)) {
    problem(
      '.github/workflows/ does not exist, so the CI surface cannot be derived and every "CI never invokes ' +
        'this" exemption below would be accepted on nothing. Refusing.',
    );
    return { scripts: new Set(), files: new Set() };
  }

  const scripts = new Set();
  for (const name of readdirSync(workflowsDir)) {
    if (!/\.ya?ml$/.test(name)) continue;
    const text = readFileSync(join(workflowsDir, name), 'utf8');
    for (const line of text.split('\n')) {
      if (/^\s*(#|\/\/)/.test(line)) continue;
      for (const re of WRAPPER_INVOCATIONS) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(line)) !== null) {
          const [, dir, , script] = m;
          if (dir === API_SERVER_DIR) scripts.add(script);
        }
      }
    }
  }

  // Transitive closure through package.json script bodies and through any shell
  // script they invoke inside this package (scripts/run-all-checks.sh is the
  // one that exists today; the rule is written for the shape, not the file).
  const seen = new Set();
  const files = new Set();
  const queue = [...scripts];
  while (queue.length > 0) {
    const scriptName = queue.pop();
    if (seen.has(scriptName)) continue;
    seen.add(scriptName);
    const body = (pkg.scripts ?? {})[scriptName];
    if (typeof body !== 'string') continue;

    const bodies = [body];

    // `bash scripts/foo.sh` inside a package script: read the shell script too.
    for (const m of body.matchAll(/(?:bash|sh)[ \t]+((?:\.\/)?[A-Za-z0-9_./-]+\.sh)\b/g)) {
      const shPath = join(PKG_ROOT, m[1]);
      if (existsSync(shPath)) bodies.push(readFileSync(shPath, 'utf8'));
    }

    for (const text of bodies) {
      for (const m of text.matchAll(/pnpm[ \t]+run[ \t]+([A-Za-z0-9:_-]+)/g)) {
        scripts.add(m[1]);
        queue.push(m[1]);
      }
      SRC_PATH_RE.lastIndex = 0;
      let f;
      while ((f = SRC_PATH_RE.exec(text)) !== null) files.add(f[1]);
    }
  }

  return { scripts, files };
}

// ─────────────────────────────────────────────────────────────────────────────
// Scan.
// ─────────────────────────────────────────────────────────────────────────────
function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const relFromPkg = (abs) => relative(PKG_ROOT, abs).split(sep).join('/');

if (!existsSync(SRC) || !statSync(SRC).isDirectory()) {
  problem(
    `${relative(REPO_ROOT, SRC)} does not exist. This check is running outside the api-server package, or ` +
      'the tree moved. It scans nothing, which is a failure, not a pass.',
  );
  process.exit(1);
}

const pkgPath = join(PKG_ROOT, 'package.json');
let pkg;
try {
  pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
} catch (err) {
  problem(
    `artifacts/api-server/package.json is unparseable: ${err.message}. Neither the CI surface nor the ` +
      'pinned-test-env premise can be established, so nothing below can be evaluated. Refusing.',
  );
  process.exit(1);
}

const sourceFiles = walk(SRC).filter((f) => /\.(ts|tsx|mts|mjs|js)$/.test(f));

const reachable = [];
const guarded = [];
const guardedStrict = [];
const guardedReadOnly = [];
const guardedLocal = [];
const readOnlyImporters = new Set();
for (const abs of sourceFiles) {
  const rel = relFromPkg(abs);

  let text;
  try {
    text = readFileSync(abs, 'utf8');
  } catch (err) {
    problem(
      `${rel} could not be read (${err.message}). A source file this check cannot open is a file whose ` +
        'Supabase reachability is unknown, and unknown is not exempt.',
    );
    continue;
  }
  // AN UNPARSEABLE SOURCE FILE IS A FAILURE, NOT A SKIP. A file that does not
  // decode as text cannot be classified, and "cannot be classified" is not a
  // synonym for "exempt" — that substitution is how a scan quietly stops
  // covering things. A NUL byte means it is not UTF-8 text at all; U+FFFD means
  // the decode replaced bytes it could not represent, so the text being matched
  // against is not the text on disk.
  if (text.includes('\u0000') || text.includes('\uFFFD')) {
    problem(
      `${rel} does not decode as UTF-8 text (it contains a NUL byte or a replacement character), so this ` +
        'check cannot read what it does. An unclassifiable source file fails rather than passing as exempt.',
    );
    continue;
  }

  // ── Who reaches the policy module directly. Checked for EVERY file, before
  // the machinery files are skipped below, because "only the two front doors
  // import it" is a claim about the whole tree — including about the machinery.
  if (POLICY_IMPORT_RE.test(text) && !FRONT_DOORS.has(rel)) {
    problem(
      `${rel} imports ${POLICY_REL} directly. That module takes the MODE as an argument, so importing it ` +
        'directly is how a write-capable entry point would hand itself the read-only production audit ' +
        'capability. Import a front door instead: ' +
        `${GUARD_REL} (the sanctioned CI project, or exit 2) or ${READONLY_GUARD_REL} (the same, plus a ` +
        'read-only audit of declared production, outside CI only, and available only to the files listed in ' +
        'READ_ONLY_AUDIT_ENTRY_POINTS in this file).',
    );
  }

  if (GUARD_MACHINERY.has(rel)) continue; // the guard is not its own client

  // Comments stripped for BOTH questions. A commented-out credential name is
  // not a use of it, and — the direction that matters more — a commented-out
  // guard import is not a guard: `// import "…/ciSupabaseGuard.mjs";` must not
  // count as opting in.
  const code = stripComments(text);
  const importsStrictGuard = GUARD_IMPORT_RE.test(code);
  const importsReadOnlyGuard = READONLY_GUARD_IMPORT_RE.test(code);
  const importsLocalGuard = LOCAL_GUARD_IMPORT_RE.test(code);
  const importsGuard = importsStrictGuard || importsReadOnlyGuard || importsLocalGuard;
  const canReach = CREDENTIAL_NAME_RE.test(code) || CREATE_CLIENT_RE.test(code);

  if (importsReadOnlyGuard) readOnlyImporters.add(rel);

  if (importsStrictGuard && importsReadOnlyGuard) {
    problem(
      `${rel} imports BOTH ${GUARD_REL} and ${READONLY_GUARD_REL}. Only one of them runs first, so which ` +
        'rule is in force depends on import order rather than on anything a reader can see. Pick the door ' +
        'that matches what this file does to the database and delete the other import.',
    );
  }
  if (importsLocalGuard && (importsStrictGuard || importsReadOnlyGuard)) {
    problem(
      `${rel} imports ${LOCAL_GUARD_REL} beside a front door. One allows only this machine and the other only ` +
        'a hosted project, so together they refuse every run. Keep the one that fits what this file is for.',
    );
  }

  if (importsGuard) {
    guarded.push(rel);
    if (importsStrictGuard) guardedStrict.push(rel);
    if (importsReadOnlyGuard) guardedReadOnly.push(rel);
    if (importsLocalGuard) guardedLocal.push(rel);
    // The guard's whole mechanism is ES module evaluation order, so it has to
    // be the FIRST import. Placed after `@supabase/supabase-js`, that module is
    // already loaded before the refusal — a weaker property than the one the
    // guard's header claims.
    const importLines = text.split('\n').filter((l) => ANY_IMPORT_RE.test(l));
    if (importLines.length > 0 && !ANY_GUARD_IMPORT_RE.test(importLines[0])) {
      problem(
        `${rel} imports a Supabase guard, but it is not the FIRST import — ` +
          `\`${importLines[0].trim()}\` comes before it. The guard works by ES module evaluation order: an ` +
          "import is evaluated before the importing module's body, and imports are evaluated in source " +
          'order. Placed second, every module above it — including @supabase/supabase-js — is fully loaded ' +
          'before the target is judged. Move the guard import to the top of the import block.',
      );
    }
  }
  if (canReach) reachable.push({ rel, importsGuard });
}

// ─────────────────────────────────────────────────────────────────────────────
// THE READ-ONLY CAPABILITY IS SCOPED TO FOUR FILES, IN BOTH DIRECTIONS.
// ─────────────────────────────────────────────────────────────────────────────
if (!Array.isArray(READ_ONLY_AUDIT_ENTRY_POINTS) || READ_ONLY_AUDIT_ENTRY_POINTS.length === 0) {
  problem(
    'READ_ONLY_AUDIT_ENTRY_POINTS in artifacts/api-server/scripts/check-guard-coverage.mjs is empty or is ' +
      'not an array. With it empty, "only these files may audit production read-only" is a claim about a set ' +
      'this check can no longer describe, and every importer of ' +
      `${READONLY_GUARD_REL} would be reported instead of scoped. Restore the entries and their reasons.`,
  );
}

const readOnlyDeclared = new Set();
for (const entry of READ_ONLY_AUDIT_ENTRY_POINTS) {
  if (typeof entry?.file !== 'string' || entry.file === '') {
    problem(`A READ_ONLY_AUDIT_ENTRY_POINTS entry has no 'file': ${JSON.stringify(entry)}.`);
    continue;
  }
  if (typeof entry.reason !== 'string' || entry.reason.trim().length < 40) {
    problem(
      `READ_ONLY_AUDIT_ENTRY_POINTS entry '${entry.file}' has no usable reason. Every entry must say, in ` +
        'prose, what this file sends to the database — the grant rests on the claim that it only reads, and ' +
        'a reason short enough to be a label is a reason nobody wrote.',
    );
    continue;
  }
  if (readOnlyDeclared.has(entry.file)) {
    problem(
      `READ_ONLY_AUDIT_ENTRY_POINTS lists '${entry.file}' twice. A duplicated grant hides which reason is in ` +
        'force.',
    );
    continue;
  }
  readOnlyDeclared.add(entry.file);

  if (!existsSync(join(PKG_ROOT, entry.file))) {
    problem(
      `READ_ONLY_AUDIT_ENTRY_POINTS names '${entry.file}', which does not exist. A stale grant is a line a ` +
        'reviewer reads as a considered decision about a file that is not there. Remove it.',
    );
    continue;
  }
  if (!readOnlyImporters.has(entry.file)) {
    problem(
      `READ_ONLY_AUDIT_ENTRY_POINTS names '${entry.file}', but that file does not import ` +
        `${READONLY_GUARD_REL} as an import statement. Either it moved back behind ${GUARD_REL} — in which ` +
        'case delete this entry in the same change — or its guard import was removed altogether, in which ' +
        'case it is now unguarded and this list is the only place that still claims otherwise.',
    );
  }
}

for (const rel of [...readOnlyImporters].sort()) {
  if (readOnlyDeclared.has(rel)) continue;
  problem(
    `${rel} imports ${READONLY_GUARD_REL} but is not listed in READ_ONLY_AUDIT_ENTRY_POINTS in ` +
      'artifacts/api-server/scripts/check-guard-coverage.mjs. That import is a capability: outside CI, with ' +
      'the intent variable set, this process may point itself at declared PRODUCTION. It is granted to a ' +
      'closed, reviewable set of read-only audits. If this file genuinely only issues SELECTs, add an entry ' +
      `saying which statements it sends. If it writes anything at all, import ${GUARD_REL} instead — the ` +
      'write-capable entry points cannot reach this capability precisely because it is not in the module ' +
      'they import.',
  );
}

// ── Vacuity gates. ──────────────────────────────────────────────────────────
if (sourceFiles.length === 0) {
  problem(
    'Zero source files were scanned under src/. Either the tree is empty or the file filter no longer ' +
      'matches anything; both mean this check is verifying nothing.',
  );
}
if (reachable.length === 0) {
  problem(
    'Zero files under src/ were classified as able to reach Supabase. That is not credible for this package ' +
      '(it ships a Supabase-backed API server), so the reachability patterns have stopped matching and this ' +
      'check has silently become a no-op. Re-derive CREDENTIAL_NAME_RE / CREATE_CLIENT_RE.',
  );
}
if (!Array.isArray(EXEMPT) || EXEMPT.length === 0) {
  problem(
    'The EXEMPT list in artifacts/api-server/scripts/check-guard-coverage.mjs is empty or is not an array. ' +
      'An empty exempt list makes "every reachable file is guarded or exempt" a claim about a set this ' +
      'check can no longer describe. Restore the entries and their reasons.',
  );
}

const exemptByFile = new Map();
for (const entry of EXEMPT) {
  if (typeof entry?.file !== 'string' || entry.file === '') {
    problem(`An EXEMPT entry has no 'file': ${JSON.stringify(entry)}.`);
    continue;
  }
  if (typeof entry.reason !== 'string' || entry.reason.trim().length < 40) {
    problem(
      `EXEMPT entry '${entry.file}' has no usable reason. Every exemption must say, in prose, what makes CI ` +
        'unable to invoke this file — a reason short enough to be a label is a reason nobody wrote.',
    );
    continue;
  }
  if (exemptByFile.has(entry.file)) {
    problem(`EXEMPT lists '${entry.file}' twice. A duplicated exemption hides which reason is in force.`);
    continue;
  }
  exemptByFile.set(entry.file, entry);
}

// ── RUNTIME TARGET GATES: verified from source, in both directions. ─────────
//
// This is the narrow coverage rule, and it is narrow in three senses: the list
// is closed and short, each entry must still CONTAIN the gate for the entry to
// count, and the entry is rejected outright if its reason rests on CI not
// running the file. A gate that is deleted, renamed or weakened stops matching
// here and the file is reported as an ordinary unguarded reacher.
if (!Array.isArray(RUNTIME_TARGET_GATES) || RUNTIME_TARGET_GATES.length === 0) {
  problem(
    'RUNTIME_TARGET_GATES in artifacts/api-server/scripts/check-guard-coverage.mjs is empty or is not an ' +
      'array. With it empty, "these files gate their own target at runtime" is a claim about a set this ' +
      'check can no longer describe. Restore the entries and their reasons.',
  );
}

/** A reason that rests on CI not invoking the file. That is an EXEMPT reason. */
const CI_DOES_NOT_RUN_IT_RE =
  /\bCI\b[^.]{0,60}\b(?:never|does not|doesn't|cannot|can't|will not|won't)\b[^.]{0,40}\b(?:run|runs|invoke|invokes|reach|reaches|execute|executes)\b|\b(?:never|not)\s+(?:invoked|run|executed)\s+(?:by|in|on)\s+CI\b/i;

const gateByFile = new Map();
for (const entry of RUNTIME_TARGET_GATES) {
  if (typeof entry?.file !== 'string' || entry.file === '') {
    problem(`A RUNTIME_TARGET_GATES entry has no 'file': ${JSON.stringify(entry)}.`);
    continue;
  }
  if (typeof entry.reason !== 'string' || entry.reason.trim().length < 120) {
    problem(
      `RUNTIME_TARGET_GATES entry '${entry.file}' has no usable reason. An entry here asserts that the file ` +
        'refuses every target but one, at runtime, before it writes. That claim has to be spelled out — ' +
        'which variable selects the target, what is refused, and where the refusal sits relative to the ' +
        'first write.',
    );
    continue;
  }
  if (CI_DOES_NOT_RUN_IT_RE.test(entry.reason)) {
    problem(
      `RUNTIME_TARGET_GATES entry '${entry.file}' argues from CI not invoking the file. That is the premise ` +
        'of an EXEMPT entry, and EXEMPTION MEANS UNGUARDED. This list is for files that protect themselves ' +
        'wherever they are run, including from a laptop with a production .env. If the protection is really ' +
        '"CI does not run it", move the entry to EXEMPT and accept that the file is unguarded.',
    );
    continue;
  }
  // A FLOOR, not just non-empty. Deleting tokens one at a time is how a gate
  // gets hollowed out while the entry still looks verified: each of the four
  // shape requirements at the top of RUNTIME_TARGET_GATES needs at least one
  // token, so an entry that can no longer name four has stopped describing a
  // gate. Tokens must be whole statements, not bare identifiers — an identifier
  // matches at every use site, so renaming its declaration would leave the
  // check green.
  const MIN_GATE_TOKENS = 4;
  if (!Array.isArray(entry.requires) || entry.requires.length < MIN_GATE_TOKENS) {
    problem(
      `RUNTIME_TARGET_GATES entry '${entry.file}' names ` +
        `${Array.isArray(entry.requires) ? entry.requires.length : 0} 'requires' token(s); at least ` +
        `${MIN_GATE_TOKENS} are needed, one per element of the gate's shape (explicit selection, the ` +
        'refusing assertion, the front door for every other target, and the latched write path). Fewer ' +
        'than that and the entry is taken on trust, which is exactly what this list exists to avoid.',
    );
    continue;
  }
  const bareIdentifiers = entry.requires.filter((t) => /^[A-Za-z_$][\w$]*$/.test(t));
  if (bareIdentifiers.length > 0) {
    problem(
      `RUNTIME_TARGET_GATES entry '${entry.file}' requires bare identifier(s) ` +
        `${bareIdentifiers.map((t) => JSON.stringify(t)).join(', ')}. A bare name matches at every use ` +
        'site, so the declaration could be renamed or deleted and this check would stay green. Require the ' +
        'statement.',
    );
    continue;
  }
  if (gateByFile.has(entry.file)) {
    problem(`RUNTIME_TARGET_GATES lists '${entry.file}' twice. A duplicated entry hides which reason is in force.`);
    continue;
  }
  if (exemptByFile.has(entry.file)) {
    problem(
      `'${entry.file}' is in BOTH RUNTIME_TARGET_GATES and EXEMPT. The two say opposite things — one that ` +
        'the file refuses every target but one, the other that it is unguarded and CI merely cannot reach ' +
        'it. Pick the one that is true and delete the other.',
    );
    continue;
  }
  const abs = join(PKG_ROOT, entry.file);
  if (!existsSync(abs)) {
    problem(
      `RUNTIME_TARGET_GATES names '${entry.file}', which does not exist. A stale entry is a line a reviewer ` +
        'reads as a verified runtime protection on a file that is not there. Remove it.',
    );
    continue;
  }
  // Comments stripped: a gate described in a comment is not a gate.
  const gateCode = stripComments(readFileSync(abs, 'utf8'));
  const absent = entry.requires.filter((tok) => !gateCode.includes(tok));
  if (absent.length > 0) {
    problem(
      `RUNTIME_TARGET_GATES names '${entry.file}', but its gate is no longer in the file's CODE. Missing: ` +
        `${absent.map((t) => JSON.stringify(t)).join(', ')}. The entry claims a runtime refusal that this ` +
        'file no longer performs, so the file is now an unguarded reacher wearing a coverage entry. Restore ' +
        'the gate, or delete the entry and import a guard front door.',
    );
    continue;
  }
  const proofAbs = join(PKG_ROOT, entry.provedBy ?? '');
  if (typeof entry.provedBy !== 'string' || !existsSync(proofAbs)) {
    problem(
      `RUNTIME_TARGET_GATES entry '${entry.file}' names no existing 'provedBy' test. The gate's refusals ` +
        'must be proved by a test that needs no database — otherwise the only evidence for this entry is ' +
        'the entry.',
    );
    continue;
  }
  const proofCode = stripComments(readFileSync(proofAbs, 'utf8'));
  const unproved = GATE_PROOF_TOKENS.filter((tok) => !proofCode.includes(tok));
  if (unproved.length > 0) {
    problem(
      `RUNTIME_TARGET_GATES entry '${entry.file}' names '${entry.provedBy}' as its proof, but that file does ` +
        `not exercise the gate: missing ${unproved.map((t) => JSON.stringify(t)).join(', ')}. A proof that ` +
        'never calls the assertion proves nothing.',
    );
    continue;
  }
  gateByFile.set(entry.file, entry);
}

const { scripts: ciScripts, files: ciFiles } = deriveCiSurface(pkg);
if (ciScripts.size === 0) {
  problem(
    'No api-server package scripts were found to be invoked by any workflow under .github/workflows/. The CI ' +
      'surface is what every "CI never invokes this" exemption rests on; with it empty, every exemption is ' +
      'accepted on no evidence. Either the workflows changed shape, or this derivation is broken.',
  );
}

const pinnedOk = assertPinnedTestEnv(pkg);
const dbRunnerPinnedOk = assertLocalDbRunnerPinned();

// ── The rule. ───────────────────────────────────────────────────────────────
const unguardedOnCiSurface = [];
const runtimeGated = [];
const exemptUsed = new Set();

const gatesUsed = new Set();

for (const { rel, importsGuard } of reachable) {
  if (importsGuard) {
    if (gateByFile.has(rel)) {
      problem(
        `${rel} both imports a Supabase guard front door statically and is listed in RUNTIME_TARGET_GATES. ` +
          'The entry exists only because a static import is impossible here; it is now possible, so the ' +
          'entry is stale and misleading. Remove it.',
      );
      gatesUsed.add(rel);
    }
    if (exemptByFile.has(rel)) {
      problem(
        `${rel} both imports a Supabase guard front door and is listed in EXEMPT. The exemption is stale ` +
          'and misleading — ' +
          'a reader of the list would conclude this file is unguarded. Remove the EXEMPT entry.',
      );
      exemptUsed.add(rel);
    }
    continue;
  }

  const gate = gateByFile.get(rel);
  if (gate) {
    // COVERED, not excused. The entry was verified above against the file's own
    // code, so reaching here means the runtime gate is present. CI surface is
    // deliberately not consulted: a runtime gate holds wherever the file runs,
    // which is the whole difference between this list and EXEMPT.
    gatesUsed.add(rel);
    runtimeGated.push(rel);
    continue;
  }

  const onCiSurface = ciFiles.has(rel);
  const entry = exemptByFile.get(rel);

  if (entry) {
    exemptUsed.add(rel);
    if (onCiSurface && !entry.pinnedTestEnv) {
      problem(
        `${rel} is EXEMPT from ${GUARD_REL}, but CI invokes it: it is named by an api-server package script ` +
          `that a workflow runs (${[...ciScripts].sort().join(', ')}). Exemption is only available to files ` +
          'CI does not invoke — the reason on the entry says CI never runs it, and that is now false. Add ' +
          `\`import "…/${GUARD_REL.replace('src/lib/', 'lib/')}";\` as the first import and remove the entry.`,
      );
    }
    if (entry.pinnedTestEnv && !onCiSurface) {
      problem(
        `${rel} is marked pinnedTestEnv in EXEMPT — an exemption that exists ONLY because CI runs it with a ` +
          'pinned loopback target — but it is no longer on the CI surface at all. The narrower exemption no ' +
          'longer describes it. Reclassify it deliberately.',
      );
    }
    const runBy = rel.startsWith('src/test/db/') ? LOCAL_DB_RUNNER_REL : "the 'test' script";
    if (entry.pinnedTestEnv && !(runBy === LOCAL_DB_RUNNER_REL ? dbRunnerPinnedOk : pinnedOk)) {
      problem(
        `${rel} depends on the loopback pin in ${runBy}, which is gone (reported above). It is CI-` +
          'invoked and unguarded with no premise left. Import the guard or restore the pin.',
      );
    }
    continue;
  }

  if (onCiSurface) unguardedOnCiSurface.push(rel);

  problem(
    `${rel} can reach Supabase (it names a Supabase credential env var or calls createClient) but neither ` +
      `imports a guard front door (${GUARD_REL}, or ${READONLY_GUARD_REL} for the read-only audits) ` +
      'nor appears on the EXEMPT list in ' +
      'artifacts/api-server/scripts/check-guard-coverage.mjs, ' +
      'nor gates its own target at runtime in the verified shape RUNTIME_TARGET_GATES describes. ' +
      (onCiSurface
        ? 'CI INVOKES IT, so it must import the guard — add the import as the first import in the file. '
        : `If it only writes test data, import ${LOCAL_GUARD_REL} first. ` +
          'If CI never invokes it, add an EXEMPT entry saying WHY CI cannot invoke it, and note that the ' +
          'exemption means the file is unguarded rather than safe. ') +
      'The guard is opt-in; a file that does not opt in is not covered by anything, whatever the guard\'s ' +
      'header says about "every process that can reach Supabase".',
  );
}

for (const [file] of gateByFile) {
  if (gatesUsed.has(file)) continue;
  problem(
    `RUNTIME_TARGET_GATES names '${file}', but this check no longer classifies it as able to reach ` +
      'Supabase. Either the file stopped touching Supabase — in which case delete the entry — or the ' +
      'reachability patterns stopped seeing how it does, in which case OTHER unguarded reachers are being ' +
      'missed too. Both need a human.',
  );
}

for (const [file] of exemptByFile) {
  if (exemptUsed.has(file)) continue;
  const abs = join(PKG_ROOT, file);
  if (!existsSync(abs)) {
    problem(
      `EXEMPT names '${file}', which does not exist. A stale exemption is a line a reviewer reads as a ` +
        'considered decision about a file that is not there. Remove it.',
    );
  } else {
    problem(
      `EXEMPT names '${file}', but this check no longer classifies it as able to reach Supabase. Either the ` +
        'file stopped touching Supabase — in which case delete the entry — or the reachability patterns ' +
        'stopped seeing how it does, in which case OTHER unguarded reachers are being missed too and the ' +
        'patterns must be re-derived. Both need a human.',
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Report.
// ─────────────────────────────────────────────────────────────────────────────
if (args.length > 0) notes.push(`NOT THIS CHECKOUT: --package-root named ${PKG_ROOT}, and only that was judged.`);
notes.push(
  `${sourceFiles.length} source file(s) scanned under artifacts/api-server/src/; ${reachable.length} can ` +
    `reach Supabase directly; ${guarded.length} import a guard (${guardedStrict.length} strict, ` +
    `${guardedReadOnly.length} read-only-audit, ${guardedLocal.length} local-only); ` +
    `${runtimeGated.length} carry a verified runtime target gate ` +
    `(${runtimeGated.join(', ') || 'none'}); ${exemptByFile.size} exempt with a written reason.`,
);
notes.push(
  `CI surface derived from .github/workflows/ + package.json: script(s) ${[...ciScripts].sort().join(', ') || 'none'}; ` +
    `${ciFiles.size} entry file path(s) named by them.`,
);
notes.push(
  'DOES NOT COVER, stated rather than implied: (1) TRANSITIVE reach — a file that calls into ' +
    'src/lib/supabase.ts getServiceClient() is not counted, because the guard deliberately does not sit in ' +
    'that factory (it would refuse production boot); (2) a file that reaches Supabase through an HTTP client ' +
    'with a hardcoded or externally-supplied URL, naming no credential variable and calling no createClient; ' +
    '(3) whether an exempt file is SAFE — it is not; exemption means unguarded; (4) anything outside ' +
    'artifacts/api-server/src/; (5) WHETHER THE READ-ONLY AUDITS ARE ACTUALLY READ-ONLY — no pattern ' +
    'here inspects the SQL a script sends. That was established by reading them; what is enforced here is ' +
    'that the set is closed, so granting the capability to a further file is a diff in ' +
    'READ_ONLY_AUDIT_ENTRY_POINTS rather than an import nobody notices.',
);
notes.push(
  'RUNTIME TARGET GATES are coverage, not exemption, and the distinction is load-bearing: an EXEMPT file is ' +
    'unguarded and merely out of CI\'s reach, while a gated file refuses every target but the one explicitly ' +
    'configured, wherever it runs. What this check verifies is the gate\'s SHAPE — that the selector, the ' +
    'assertion, the dynamic front-door import and the latched write paths are all still in the file\'s code, ' +
    'and that a database-free test exercises them by name. What it does NOT verify is that the refusal is ' +
    'correct; that is what the named test is for, and it is run by the ordinary suite.',
);

console.log('');
console.log('Supabase guard coverage');
console.log('=======================');
console.log('');
console.log(`| metric | count |`);
console.log(`| --- | --- |`);
console.log(`| source files scanned | ${sourceFiles.length} |`);
console.log(`| can reach Supabase directly | ${reachable.length} |`);
console.log(`| import ${GUARD_REL} (strict) | ${guardedStrict.length} |`);
console.log(`| import ${READONLY_GUARD_REL} | ${guardedReadOnly.length} |`);
console.log(`| import ${LOCAL_GUARD_REL} (this machine only) | ${guardedLocal.length} |`);
console.log(`| exempt, with a written reason | ${exemptByFile.size} |`);
console.log(`| unguarded AND on the CI surface | ${unguardedOnCiSurface.length} |`);
console.log('');
console.log(`Strict entry points (${GUARD_REL} — sanctioned CI project only):`);
for (const g of guardedStrict.sort()) console.log(`  ${g}`);
console.log('');
console.log(
  `Read-only audit entry points (${READONLY_GUARD_REL} — the same, plus a read-only audit of declared`,
);
console.log('production outside CI on a deliberate request):');
for (const g of guardedReadOnly.sort()) console.log(`  ${g}`);
console.log('');
console.log(`Local-only scripts (${LOCAL_GUARD_REL} — a database and an API on this machine, nothing else):`);
for (const g of guardedLocal.sort()) console.log(`  ${g}`);
for (const n of notes) console.log(`\nNOTE: ${n}`);

if (problems.length > 0) {
  console.error('');
  console.error(`${problems.length} problem(s) found.`);
  console.error('The Supabase guard is OPT-IN. Every file that can reach the database is either behind it or');
  console.error('on a list that says, in writing, why CI cannot invoke it — and that an exemption means the');
  console.error('file is unguarded, not that it is safe.');
  process.exit(1);
}

console.log('');
console.log(
  `All ${reachable.length} Supabase-reaching file(s) accounted for: ${guarded.length} guarded, ` +
    `${runtimeGated.length} runtime-target-gated, ${exemptByFile.size} exempt with a reason.`,
);
// The three categories must actually partition the reachable set. Without this,
// a file could fall out of every category and still be printed as accounted for.
{
  const accounted = guarded.length + runtimeGated.length + exemptUsed.size;
  if (accounted !== reachable.length) {
    problem(
      `The report says all ${reachable.length} reachable files are accounted for, but the three categories ` +
        `cover ${accounted} of them (${guarded.length} guarded + ${runtimeGated.length} runtime-gated + ` +
        `${exemptUsed.size} exempt-and-used). The categories no longer partition the set, so the summary ` +
        'line is claiming more than the check established.',
    );
  }
}
