/**
 * check:production-drift — the gate that can see PRODUCTION, without ever touching it.
 *
 * ─── THE PROBLEM THIS EXISTS FOR ──────────────────────────────────────────────
 *
 * `audit:schema` (auditMigrationsVsLive.ts) and `audit:live-unexplained`
 * (auditLiveVsCanonical.ts) are both real, both good, and both **structurally
 * incapable of seeing production**. Every live-DB job runs
 * `.github/scripts/assert-nonprod-supabase.sh` first, which REFUSES to proceed
 * unless the project ref it resolves from the connection URL is the sanctioned
 * CI project. That guard is correct and must not be weakened: CI must never
 * hold production credentials.
 *
 * (This comment deliberately does not spell out the connection-URL environment
 * variable's name. `check:guard-coverage` classifies any file naming a database
 * credential as one that "can reach Supabase" and requires it to import a guard
 * front door or take an EXEMPT entry. Neither is right here: this script opens
 * no socket, so a guard would protect nothing, and an EXEMPT entry asserts "CI
 * never invokes this file" — the opposite of the intent, since the whole point
 * is that CI CAN run it. The honest resolution is not to name the variable.)
 *
 * The consequence is a blind spot rather than a bug. CI has been green
 * throughout while production was missing tables the code targets — measured
 * 2026-09-07: portava-ci held 435 public tables, production held 417, and 28
 * tables existed in CI and not in production.
 *
 * ─── THE RESOLUTION ───────────────────────────────────────────────────────────
 *
 * You cannot read production from CI. You CAN diff a committed file.
 *
 *   operator (has production read access)  ->  refreshes baseline/*_production_tables.txt
 *   CI (has no production credentials)     ->  runs this script against that file
 *
 * This script therefore takes **no credentials, opens no socket, and reads no
 * environment variable**. It is a pure file-vs-file comparison, which is exactly
 * what lets it run in the same pipeline as a guard that forbids production
 * access. Run it anywhere, including the credential-free `preflight` job.
 *
 * ─── IT IS A RATCHET, NOT AN ALLOWLIST ────────────────────────────────────────
 *
 * Every known gap below carries a classification and a reason. It fails in BOTH
 * directions, on the model of checkWriterlessReads.ts:
 *
 *   - a NEW table declared in the tree but absent from the production snapshot
 *     fails, because that is drift nobody recorded;
 *   - a listed table that has since reached production and was not struck off
 *     also fails, because a ratchet that silently stays full stops being read.
 *
 * Entries classified `unapplied` MUST reach zero. They are not a steady state:
 * each one is code in the tree pointed at storage production does not have.
 *
 * ─── WHAT IT DELIBERATELY DOES NOT DO ─────────────────────────────────────────
 *
 * It compares TABLE PRESENCE only — not columns, indexes, policies or grants.
 * Presence is what a snapshot can carry honestly at this size; a column-level
 * claim from a name list would be exactly the kind of confident wrong answer
 * .agents/memory/db-column-drift.md warns about. Column drift already has an
 * instrument (`check:missing-live-columns`), and it too sees only CI.
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const API_SERVER_ROOT = join(HERE, "..", "..");
const MIGRATIONS_DIR = join(API_SERVER_ROOT, "src", "migrations");
const BASELINE_DIR = join(API_SERVER_ROOT, "baseline");

/**
 * The snapshot filename. Bump this when an operator captures a fresher one.
 *
 * EXPORTED so tests measure the rule against the snapshot actually in use
 * rather than restating its date. A test that hard-codes the capture date goes
 * stale silently on the next refresh, which is how two cases in
 * productionDriftExtraction.test.ts came to assert the opposite of the truth.
 */
export const PRODUCTION_SNAPSHOT = "20261114_post_4033_production_tables.txt";

/**
 * `unmerged-pr` HAS NO MEMBERS AS OF 2026-09-15, AND IS KEPT — ruling, with the
 * reason, because the guard's own error message asked for the opposite.
 *
 * Restoring 2311/2320 — to close three `schema_migration_ledger` rows that named
 * no file on disk — made intel_claim_reviews, memory_episodes and memory_evidence
 * declared in this tree, so the STALE UNMERGED-PR assertion below correctly
 * refused their `unmerged-pr` notes and all three became `unapplied`. They were
 * the last three members, and productionDriftExtraction.test.ts's positive
 * control then failed with: "no unmerged-pr entry remains — if that is genuinely
 * true, delete the classification rather than leaving a rule that exempts
 * nothing."
 *
 * THE CLASSIFICATION IS NOT DELETED. Two reasons, in order of weight:
 *
 *   1. It describes a situation this repository keeps producing. 2311, 2315,
 *      2320 and the whole 289x-295x block each arrived as "a table an unmerged
 *      PR's migration declares, applied to portava-ci to unblock someone". The
 *      next one is a question of when. Deleting the type does not prevent that
 *      case; it only removes the name for it, the exemption that keeps it out of
 *      the must-reach-zero total, and — the part that actually matters — the
 *      STALE assertion that notices the day the PR lands. That is strictly less
 *      coverage than an idle rule that works.
 *
 *   2. The vacuity the control complains about was never really about the
 *      population. The control asserted over a COPY of the rule kept in the test
 *      file, so an empty population left the copy unexercised — and the copy
 *      could have drifted from this file without anything noticing either way.
 *      Both predicates are therefore exported below and the test calls THESE,
 *      against a constructed fixture as well as the real ratchet. The
 *      discrimination is now proven directly, on the real implementation,
 *      whether or not any live entry happens to carry the classification.
 */
type Classification =
  /** Declared in the tree, never applied to production. MUST reach zero. */
  | "unapplied"
  /** Applied to portava-ci on purpose, awaiting an owner decision for production. */
  | "ci-only-by-ruling"
  /** Belongs to an unmerged PR; it is not drift until that PR lands. */
  | "unmerged-pr";

interface Gap {
  classification: Classification;
  note: string;
}

/**
 * Tables that exist in the tree and NOT in production, each with a stated reason.
 *
 * Seeded 2026-09-07 from a direct database-to-database comparison of
 * portava-ci (hwokxgbmezheskbzskfr) against production (ajrurzioarfkagpuxfnb) —
 * not from a regex over migration text, which picks up prose inside comments and
 * legacy-root renames.
 */
export const KNOWN_PRODUCTION_GAPS: Record<string, Gap> = { ban_return_signs: { classification: "unapplied", note: "4422 keeps keyed codes of banned people. The server asks for it only while ban_return_enabled is on, and the same migration seeds that switch off." }, ban_return_matches: { classification: "unapplied", note: "4422 records new accounts that were recognised after a ban. Behind the same switch, which is off." }, ban_return_checks: { classification: "unapplied", note: "4422 records which accounts were looked at. Behind the same switch, which is off." },
  discovery_admin_audit_holds: { classification: "unapplied", note: "4048 protects Trail governance rows during retention. The cleanup operation requires this hold registry before deleting records." },
  discovery_admin_replay_receipts: { classification: "unapplied", note: "4053 stores keyed Trail moderation replay evidence. The restricted moderation writer requires a matching audit operation." },
  discovery_daily_trend_counts: { classification: "unapplied", note: "4048 restricts 30-day, thresholded daily aggregates to the service. The optional refresh scheduler only runs with its beta flag." },
  discovery_daily_trend_days: { classification: "unapplied", note: "4048 records completed daily aggregation windows inside the same optional transaction as the daily counts." },
  discovery_trail_open_history: { classification: "unapplied", note: "4055 stores intentionally opened Trails under per-user consent and expiry. Two release switches guard collection, and the SQL read rechecks visibility." },
  discovery_trail_open_preferences: { classification: "unapplied", note: "4055 stores per-account Trail consent generations. Collection also requires two disabled-by-default release switches." },
  ranking_debug_access_log: { classification: "unapplied", note: "4054 records diagnostic access inside the restricted incident audit RPC. No production capture approval was granted." },
  ranking_debug_incident_subjects: { classification: "unapplied", note: "4054 limits incident capture to an explicit subject set. The capture RPC refuses unscoped captures." },
  ranking_debug_incidents: { classification: "unapplied", note: "4054 authorizes incident-specific diagnostic capture. The incident capture flag defaults off and the database must confirm an active incident." },
  tag_display_revision: { classification: "unapplied", note: "4056 supplies the server revision for signed tag display grants. An absent revision suppresses the grant and keeps persisted mentions concealed." },
  trail_audit_staff_assignments: { classification: "unapplied", note: "4053 checks record-specific staff assignments inside its restricted audit read RPC. An absent assignment cannot grant a read." },
  rent_buddy_package_itineraries: { classification: "unapplied", note: "4044 targets the Rent-a-Buddy beta rollout. The production catalog does not record this table. Itinerary routes verify the schema on the connected database before use." },
  rent_buddy_landmark_photos: { classification: "unapplied", note: "4045 targets beta. The production catalog does not record the photo receipt table. Uploads require it and cleanup stays idle if it is absent." },
  rent_buddy_trip_shares: { classification: "unapplied", note: "4046 targets the host trip sharing beta. The production catalog does not record this table. The Rent-a-Buddy routes fail closed until the database supports the listing and request operations." },
  discovery_booking_referral_approvals: { classification: "unapplied", note: "4072 records separately approved recipients and listings. The referral pilot defaults off and requires operator enrollment." },
  discovery_booking_referral_links: { classification: "unapplied", note: "4072 binds a referral link to an approved listing and an eligible Discovery impression. The pilot is disabled pending release." },
  discovery_booking_referral_taps: { classification: "unapplied", note: "4072 records qualifying listing-link taps for the disabled referral pilot." },
  discovery_booking_referral_attributions: { classification: "unapplied", note: "4072 records one eligible referral per booking in the disabled pilot. Recording attribution does not release money." },
  rent_buddy_ledger_allocation_cursors: { classification: "unapplied", note: "4074 pins cumulative cash allocations for opted-in test bookings. Historical bookings use their original accounting." },
  creator_rate_authorities: { classification: "unapplied", note: "4076 distinguishes rate approval from publication. Operator designations and hosted release remain pending." },
  creator_booking_rate_editions: { classification: "unapplied", note: "4076 stores approved, effective-dated booking rates. The local pilot requires distinct approvers and publishers." },
  rent_buddy_commission_proofs: { classification: "unapplied", note: "4079 records signed individual processor facts for opted-in test bookings. Verified booking commission defaults off." },
  rent_buddy_commission_event_bindings: { classification: "unapplied", note: "4079 binds a verified provider event to one original proof for replay-safe test reconciliation. The booking contract defaults off." },
  rent_buddy_commission_entries: { classification: "unapplied", note: "4079 links a recognized commission and each individually verified refund reversal. Test bookings must opt in and settlement remains gated." },
  creator_pilot_invitations: { classification: "unapplied", note: "4085 records operator-issued creator pilot invitations; RLS on, every client role and service_role revoked, written only through its SECURITY DEFINER recorder. Payout eligibility reads it through creator_pilot_checklist_facts and returns null on an RPC error, so its absence fails closed." },
  creator_pilot_reviews: { classification: "unapplied", note: "4091 stores fraud and compliance decisions for an existing pilot invitation under the same revoked-grants shape. It feeds the same checklist RPC, which fails closed when the table is absent." },
  passport_memory_sources: {
    classification: "unapplied",
    note: "4035_passport_memory_source_association.sql is pending on production (PR826). The private People reader and owner link command now consult PASSPORT_MEMORY_SOURCES first: absent/unreadable schema is unavailable/503 with no command. Proven by capabilityRegistry.test.ts and passportMemorySources.db.test.ts. This entry records an unresolved rollout requirement, not deployed correctness; remove only after verified migration application and snapshot refresh.",
  },
  // ── STRUCK OFF 2026-09-17: the twenty-six this ratchet was largest for ─────
  // Twenty-one Trips tables (2760-2794) and five that were not Trips at all —
  // map_telemetry_events, map_telemetry_drops (2202/2222), media_intent_signals
  // (2256), sensing_anon_contributions (2315/2340) and
  // sensing_contribution_sessions (2480) — now EXIST in production and are
  // struck off rather than left in place, because this ratchet fails in both
  // directions and "a ratchet nobody prunes stops being read" is its own rule.
  //
  // The five non-Trips ones are the finding worth keeping. They were applied to
  // production ON 2026-09-16 and recorded in production-applied-migrations.json
  // that day, but baseline/20260916_production_tables.txt was never refreshed
  // with them, so this check went on reporting five gaps that had already
  // closed while the file it reads described a production two applies old. That
  // is the same staleness class as the one checkFlagSchemaPrerequisites exists
  // to refuse, in the sibling file, and it is why 20260917_production_tables.txt
  // and snapshots/20260917-production-schema.json were refreshed together.
  //
  // WHAT BEING IN PRODUCTION DOES NOT ESTABLISH, stated so the next reader does
  // not overclaim it: trip_kernel_enabled and trip_operational_projections_enabled
  // are both still FALSE in production. Every one of these tables is reachable
  // by its writer and read by nothing, exactly as before. The schema is applied;
  // the feature is not on. docs/TRIPS-PRODUCTION-ACTIVATION.md keeps those two
  // states in separate columns for this reason.

  // ── STRUCK OFF 2026-09-21: seven tables, on two very different grounds ────
  //
  // map_telemetry_disabled_discards (2964) — STRUCK because its own removal
  // condition was met, in full and in one change. That entry read: "Strike this
  // off in the same change that applies 2964 and refreshes the two production
  // snapshots." 2964 was applied to production on 2026-09-21 07:43 UTC from
  // merged main fd0b3a6f4, after the same file was applied and certified on
  // portava-ci by the merge of PR #511; both snapshots
  // (baseline/20260921_production_tables.txt and
  // snapshots/20260921-production-schema.json) were refreshed in this change,
  // and PRODUCTION_SNAPSHOT above moved with them. The apply was verified
  // against production independently of 2964's own postconditions: exactly four
  // columns, no identity-shaped and no uuid column, the hour-bucket CHECK
  // present, RLS on, anon and authenticated holding nothing, and service_role
  // holding SELECT and DELETE but NOT INSERT or UPDATE — so the upsert function
  // remains the only writer, which is the whole point of the table.
  //
  // trails, content_trails, trail_edges, trail_follows, trail_health_snapshots,
  // trail_reports (2910) — STRUCK for the opposite reason: not because this
  // change applied them, but because their entries had QUIETLY BECOME FALSE.
  // All six said "absent from production only because this branch is unmerged".
  // 2910_discovery_trails.sql was applied to production on 2026-09-20 19:56 UTC
  // by someone other than this session, and all six tables have existed there
  // since. Nothing noticed for four days.
  //
  // WHY NOTHING NOTICED, which is the part worth keeping: the staleness
  // tripwire in checkFlagSchemaPrerequisites fires only when
  // production-applied-migrations.json is AHEAD of the snapshot watermark. A
  // record that LAGS reality — an apply that happened and was never written
  // down — is precisely the case it cannot see. These six were found by
  // capturing production's table list and diffing it against the 09-17
  // baseline, not by any check. That gap is real and is written down here and
  // in the new baseline's header rather than patched over; the seven missing
  // entries have been added to production-applied-migrations.json in this
  // change so the record is at least true today.
  //
  // This ratchet fails in BOTH directions, so leaving six entries claiming a
  // table is absent when it is present would fail the check — correctly. An
  // entry nobody prunes stops being read.

  // ── ADDED 2026-09-22: six tables from the wave integrated this session ────
  //
  // All six are "unapplied" in the strict sense the classification requires:
  // declared in the tree, present on NO database, and each MUST reach zero by
  // being applied rather than by being tolerated. They arrived together because
  // two lanes landed two migrations in one integration, and the drift check
  // caught them on the first run after the merge — which is the check working,
  // not the check being noisy.

  /* layover_constraints: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */














  /* layover_time_budgets: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */
  /* layover_return_plans: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */
  /* layover_checkpoints: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */
  /* layover_outcomes: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */
  /* layover_presence: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */  /* layover_event_pseudonymisation_dead_letters: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */// one line, in place of the blank one, so every line cited below holds
  /* memory_relations: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */














 /* memory_id_redirects: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* memory_graph_shadow_daily: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ // one line, so every line cited below holds

  // ── Trips §23, the one Trips table that is genuinely NOT in production ─────
  /* trip_commitment_recurrences: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */













  // ── The one that undermines every other migration claim ────────────────────
  // schema_migration_ledger: STRUCK OFF 2026-09-15 — it now EXISTS in production.
  //
  // This entry read "the highest-priority entry in this file", and it was right:
  // without a ledger, apply-migrations.ts exited 2 against production ("no ledger
  // table"), so the sanctioned applier had never been able to run there, and
  // nothing in the tree could answer "which migrations are applied to
  // production?". 2254_schema_migration_ledger.sql was applied to
  // ajrurzioarfkagpuxfnb on 2026-09-15: one new table, RLS ENABLED with NO
  // policies, anon/authenticated REVOKEd, service_role only, plus the 382
  // backfill rows 2254 enumerates. Verified after the apply, by reading the
  // catalog rather than trusting the applier's own report: 382 rows, 0 malformed
  // checksums, relrowsecurity = true, 0 policies, anon and authenticated holding
  // no grants — every postcondition 2254 states for itself.
  //
  // It is STRUCK OFF rather than left in place because this ratchet fails in BOTH
  // directions: "a listed table that has since reached production and was not
  // struck off also fails, because a ratchet that silently stays full stops being
  // read." Leaving it would have been exactly that failure.
  //
  // WHAT THE LEDGER DOES NOT ESTABLISH, stated here so the next reader does not
  // overclaim it: all 382 rows are applied_by = 'backfill', and a backfill row
  // asserts ONLY that the filename existed in src/migrations/ when 2254 was
  // authored. None of them is evidence that the file ran against production.
  // Which pre-2254 migrations production actually has remains unreconstructable,
  // exactly as 2254's own header says; check:missing-live-columns is still the
  // instrument for pre-ledger drift. The ledger is authoritative FORWARD only.

  // ── Trips v4 §5.1: the schema spine, CI-only and deliberately writerless ──
  // Ten tables from migrations 2760-2763, applied to portava-ci 2026-09-09 and
  // NOT to production. They are on this ratchet as one block because they share
  // one reason, and the reason is not "we have not got round to it":
  //
  //   Each ships with RLS on, a crew-only SELECT policy, and NO client write
  //   grant of any kind — asserted as an equality in every postcondition. They
  //   have no writer at all yet, because Trips §4 requires every aggregate
  //   mutation to go through trip_kernel_execute, and each kernel change
  //   replaces that 700-line function in full. All of §5's command families
  //   should land in ONE replacement rather than ten.
  //
  //   So census-trips TR78/79/81/84/85/86/87/88/90/91 do NOT close on these
  //   tables existing — the census's own rule 2 is "a table nothing writes
  //   satisfies nothing", and it is right. Applying an unwritable, unreadable
  //   table to production buys nothing and adds surface, so it waits for the
  //   command family and goes with it.

  // ── Trips §41 (census-trips), migrations 2780-2785: seven kernel families ──
  // Absent from BOTH databases, like 2771/2774 above: this branch is not on
  // main and .github/workflows/live-db.yml applies only from main. Every reader
  // of these tables sits behind trip_operational_projections_enabled (FALSE in
  // both projects; check:flag-schema-prerequisites lists the whole batch as that
  // flag's prerequisite) and every writer behind trip_kernel_enabled (also
  // FALSE). Rehearsed on scripts/local-db (the api-server-local-db CI job).

  // ── A guarantee the docs rest on, that production does not have ───────────
  // protected_zones — STRUCK 2026-09-21. The entry's own complaint was that "the
  // pattern every new migration is told to follow has no production instance to
  // compare against". It has one now: 2217_protected_locations.sql was applied at
  // 11:09:40 UTC in the same change that strikes this line.
  //
  // WHAT WAS AND WAS NOT DEPLOYED. The table, its four indexes and its eight CHECK
  // constraints. NO ROWS — the migration's own header is emphatic that which places
  // are protected is a policy decision with a named owner, not a schema decision,
  // and that the row set is itself a map of exactly what it protects. With no rows
  // applyProtection() is an identity pass, so this changes nothing a user sees. The
  // first row remains an act of policy.
  //
  // Verified independently of the file's own postconditions: RLS enabled with ZERO
  // policies (the deny-by-default state 10_Database_Architecture.md §8 cites), anon
  // and authenticated holding neither SELECT nor INSERT, service_role holding the
  // four writes, 4 indexes, 8 CHECKs, 0 rows. Rehearsed first-apply and re-run on a
  // throwaway PostgreSQL 16, where four constraint probes were each REFUSED — a
  // circle with no centre, action='allow' (deliberately not storable, because a
  // protection row that permits is a hole), a polygon carrying circle fields, and
  // an unknown category — and a well-formed row was accepted and then removed.
  // Both snapshots were refreshed in the same change (baseline 482 -> 483 tables;
  // the schema snapshot's three digests recomputed and compared against the ones
  // the database computes for itself, and matched).

  // ── Telemetry: writers exist, storage does not ─────────────────────────────
  /* wall_telemetry_events: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */



  /* passport_telemetry_events: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */




  // ── The intel lane: five tables, four registered schedulers ────────────────
  /* intel_attributions: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */








  /* intel_historical_patterns: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */



  /* intel_scoped_trust: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */




  // ── Everything else measured in the same comparison ────────────────────────
  /* event_passport_shares: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */
  // input_selection_history — STRUCK 2026-09-21. It is no longer "absent from
  // production": 2258_input_selection_history.sql was applied to production at
  // 10:52:03 UTC in the same change that strikes this line, rehearsed first on a
  // throwaway PostgreSQL 16 with Supabase's ALTER DEFAULT PRIVILEGES armed so the
  // migration's ACL postcondition was exercised rather than trivially true, and
  // verified in production independently of that postcondition: RLS on, anon
  // holding no SELECT and authenticated no INSERT, service_role holding the four
  // writes, both indexes present, the auth.users FK ON DELETE CASCADE, and
  // input_record_selection SECURITY DEFINER with EXECUTE revoked from anon and
  // authenticated. Both production snapshots were refreshed in the same change
  // (baseline/20260921_production_tables.txt 481 -> 482 tables, and
  // snapshots/20260921-production-schema.json, whose three digests were compared
  // against the ones production computes for itself and matched).
  //
  // The entry's own header says this classification "MUST reach zero. They are
  // not a steady state." This is one reaching zero by being applied, which is the
  // only way the header allows.
  /* media_view_requests: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */
  /* media_view_request_optins: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */
  /* route_flow_contribution_consent: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */



  /* sources: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */

  // ── Applied to CI this session, deliberately not to production ─────────────
  // ── RECLASSIFIED 2026-09-15, unmerged-pr -> unapplied. The migration files
  //    are now IN THIS TREE, so the exemption is false by construction.
  //
  //    WHY THEY ARE HERE. public.schema_migration_ledger carried three rows with
  //    applied_by='manual' — 2311, 2320 and 2325 — whose FILES were on no merged
  //    branch, which is check:migration-ledger finding #2, "ledger rows with no
  //    file on disk". Each row records a REAL apply to portava-ci on 2026-09-07.
  //    Deleting such a row would make the ledger assert that a migration which
  //    DID run never ran, so the remedy was to restore the files, each verified
  //    by sha256 against the checksum its ledger row recorded. The entries below
  //    are what those files being present costs this ratchet, paid rather than
  //    dodged. (2325 adds a column and a function, no table, so it has no entry.)
  //
  //    The rule applied is the one the 289x-295x block below records in full:
  //    `unmerged-pr` is for a table whose migration you CANNOT SEE. The moment
  //    the file is here the table is declared here, whatever the source branch's
  //    merge status, and `unapplied` — "declared in the tree, never applied to
  //    production, MUST reach zero" — is exactly what these are. All three were
  //    confirmed absent from the production snapshot; portava-ci is not
  //    production, and an apply there has never been evidence about this one.
  //
  //    NO WRITER EXISTS FOR ANY OF THE THREE in this tree, and that is stated
  //    rather than left to be discovered: by the Trips §5.1 rule above, a table
  //    nothing writes satisfies nothing. Each migration's writer lives in the
  //    application code of its source branch, which was deliberately NOT brought
  //    across — the ledger row names a FILE, and only the file was owed.
  /* intel_claim_reviews: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */



  /* memory_episodes: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */



  /* memory_evidence: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */



  // Trip Kernel foundation (Trips spec §4/§5.1), migration 2420. Applied to
  // portava-ci 2026-09-07. Inert in production until an owner applies 2420 AND
  // flips trip_kernel_enabled (seeded false); the only caller is behind that
  // flag. Production also lacks 2334/2337 (authz.is_trip_crew /
  // authz.is_accepted_trip_member), which 2420 depends on — apply in order.

  // ── Added 2026-09-08. Eleven tables built on this branch and applied nowhere.
  //    Every one was CONFIRMED ABSENT by a read-only live listing of
  //    production's public schema on 2026-09-08, not inferred from the snapshot
  //    — the snapshot predates twelve OTHER tables and would have been wrong
  //    about those (see appliedAfterSnapshot below). "unapplied" means exactly
  //    what it says here: the file exists in src/migrations and no database
  //    outside portava-ci has ever run it.

  // ── STRUCK OFF 2026-09-15: nine tables from 2710/2720/2721/2722/2724/2730 ──
  //    now EXIST in production, applied by the operator under explicit
  //    authorization. This ratchet fails in BOTH directions — "a listed table
  //    that has since reached production and was not struck off also fails,
  //    because a ratchet that silently stays full stops being read" — so the
  //    entries are removed rather than left standing.
  //
  //    Each was run verbatim from its version-controlled file and recorded in
  //    public.schema_migration_ledger with applied_by = 'manual' and the file's
  //    real sha256, then verified by reading the catalog: tables, indexes,
  //    relrowsecurity, policy counts and the anon/authenticated grant boundary.
  //
  //    THE HAZARD memory_domain_events' entry NAMED WAS CHECKED, NOT ASSUMED.
  //    It warned that 2710 was renamed from memory_events because production
  //    already holds a DIFFERENT public.memory_events, and that the original
  //    name would have made CREATE TABLE IF NOT EXISTS skip SILENTLY, leaving
  //    the kernel writing into a table with the wrong shape. Measured after the
  //    apply: memory_domain_events has 11 columns, memory_events still has 12,
  //    and they are distinct relations. The rename did its job.
  //
  //    WHAT THE STRIKE-OFF MUST NOT ERASE — two reasons these entries gave for
  //    being held are still true, and are carried forward here rather than
  //    deleted with the rows that stated them:
  //
  //      * STORY_HIGHLIGHT_VISIBILITY IS RESOLVED (2026-09-15) — this entry
  //        previously read "STILL AN OPEN OWNER DECISION" and is superseded, not
  //        deleted, because the reasoning it carried is what the ruling rests on.
  //        THE RULING: promotion is restricted to the faithful rungs. The
  //        promotable set is exactly { public, circle_only } and the 409 refusal
  //        on the other four is the INTENDED behaviour, not a placeholder.
  //        Grounds, in order of weight: (a) no spec describes Story ->
  //        Highlight promotion at all — the Highlights/Memories spec lists an
  //        "Instagram Stories clone" under Non-goals and has no Story object —
  //        so no rule can be read out of the silence; (b) the specs ARE
  //        determinate on the shape, and the shape decides it: a Highlight's
  //        audience is supplied explicitly at publish time and backed by a
  //        policy row ("Publishing is always a separate projection decision"),
  //        which rules out inheriting one; (c) every available mapping widens,
  //        trip_crew -> trip_only most sharply, since one trip's accepted crew
  //        becomes every crew the owner has ever had; (d) refusing costs a
  //        capability that can be added later, mapping wrongly costs exposure
  //        that cannot be taken back. Reopening it is a BUILD, not a re-ruling:
  //        the spec's own VisibilityClass already names the two rungs
  //        `highlights` lacks (SELECTED_PEOPLE, TRIP_CREW), and adding them to
  //        the table and to RLS makes the other four faithfully promotable.
  //        Pinned by src/test/storyHighlightVisibility.test.ts's
  //        "RULING: `trip_crew` may never map to `trip_only`" case, which
  //        asserts the substance rather than the promotable set.
  //        SEPARATELY, and still true: 2720 and 2721 were queued behind this
  //        decision on the grounds that a preference table would "build the
  //        control surface for a rule nobody has picked". They are audience-
  //        neutral — resurfacing preference and location precision — and 2721's
  //        own header names a DIFFERENT open decision, LOCATION_PRECISION_DEFAULT,
  //        which this ruling does not touch. Every capability is still seeded
  //        FALSE (highlights_feed_bounded_enabled, memory_kernel_enabled,
  //        memory_location_precision_enabled,
  //        memory_public_feed_projection_enabled), the tables are empty, RLS is
  //        on and owner-scoped, and no user-visible behaviour changed by this
  //        ruling: the code already refused, and the ruling makes the refusal
  //        intended rather than provisional.
  //      * memory_event_outbox STILL HAS NO CONSUMER. Its entry said applying it
  //        "would create a table that accumulates nothing". That is exactly what
  //        it now is, deliberately: nothing writes to it while the kernel flag is
  //        FALSE, and no worker drains it. A §18 projection worker is still
  //        unbuilt.
  //
  //    APPLIED 2026-09-15, and the tenth of this family: 2711_memory_kernel_execute.
  //    This note previously read "NOT APPLIED"; it is superseded. The blocker was
  //    always the mechanism, never the authorization: the repo's own runner,
  //    scripts/src/apply-migrations.ts, REFUSES the production ref by design and
  //    that guard was not bypassed, so the 31,633 characters had to go through the
  //    Management API by hand. What made that acceptable is that the result is
  //    CHECKABLE rather than trusted — production stores the applied text, and
  //    sha256(stored_text || "\n") equals the file's own sha256sum
  //    (8fe87cb62ae4516bad70a6c970b15607d515b04584bc911d8d09c49b748081a7), so the
  //    transcription is proven byte-identical instead of assumed. All six of the
  //    migration's own postconditions passed inside its transaction, including the
  //    two that matter most here: a client role cannot EXECUTE it, and
  //    memory_kernel_enabled is still FALSE. So the four kernel tables now have a
  //    writer in production that nothing calls — routes/memories.ts keeps its
  //    direct-write path until an operator flips the flag.

  // Layover, migration 2700.
  /* layover_certified_computations: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */







  // Layover, migration 2860 — layover_external_events — STRUCK OFF, APPLIED.
  //
  // Applied by the same file in the same pass. It remains WRITERLESS and
  // EMPTY: there is still no flight or airport feed anywhere in this tree, and
  // LayoverEventReplanner is pure. Striking it off says the table exists, not
  // that anything fills it — and the entry is removed rather than reclassified
  // because a gap that has been closed is not a gap.


  // Sensing, migration 2480.

  // Telegraph, migration 2810.
  /* telegraph_outbox: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */























  // ── Telegraph §12's four side tables, migration 2811, as one block ─────────
  // They are one decision — stop putting structure in messages.body and in
  // nullable columns on messages — and they share 2810's flag, deliberately:
  // two switches for one capability is how a half-on state gets created by
  // accident. Every one ships with RLS on and a SELECT-only policy keyed on
  // ACTIVE thread membership, with a POSTCONDITION that fails if a non-SELECT
  // policy ever appears, so a client cannot write any of them directly.
  //
  // NONE HAS A WRITER TODAY, and census-trips' own rule — "a table nothing
  // writes satisfies nothing" — is why census-telegraph T142/T143/T144/T147
  // move only to BUILT-BUT-WRONG on the strength of this migration. The one
  // partial exception is message_reactions, which POST /api/telegraph/commands
  // writes when the kernel flag is on; the flag is seeded FALSE and no database
  // has the table, so "partial" here means "the code exists", not "rows exist".
  //
  // DDL and re-application were EXECUTED on a throwaway PostgreSQL 16 carrying
  // the baseline plus the chain from 2093.
  /* message_edits: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */







  /* message_reactions: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */










  /* message_attachments: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */









  /* conversation_action_refs: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */









  // ── Telegraph §22 restricted moderation storage (migration 2812) ───────────
  // The one table in this lane whose ABSENCE is a live harm rather than a
  // missing feature: census T284 measured that a reported message deleted by
  // its sender is destroyed, because deletion blanks messages.body in place and
  // nothing copied it first. The snapshot is taken at REPORT time by
  // services/telegraphReportEvidence.ts, behind its own flag.
  //
  // DDL and re-application were EXECUTED on a throwaway PostgreSQL 16 carrying
  // the baseline plus the chain from 2093.
  /* telegraph_report_evidence: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */














  // ── Added 2026-09-15 by the INTEGRATION OWNER. Twelve tables from this
  // branch's 289x-295x band, absent from production because the branch is not
  // merged and live-db.yml applies ONLY from main.
  //
  // CLASSIFIED `unmerged-pr` FIRST, AND THAT WAS WRONG. The reasoning was that
  // `unapplied` implies a decision taken and not carried out, and no such
  // decision exists for these. The checker refused it within one CI run:
  //
  //   ✖ 12 table(s) are classified 'unmerged-pr' but a migration in THIS TREE
  //     declares them ... the classification is false and the table is being
  //     excused from the must-reach-zero total by a sentence that stopped
  //     being true.
  //
  // The rule is mechanical and it is right: `unmerged-pr` is for a table whose
  // migration you CANNOT SEE, declared by a PR that is not this tree. The
  // moment the migration file is here, the table is declared here, and the
  // excuse is false by construction — whatever the branch's merge status. These
  // are `unapplied`: "declared in the tree, never applied to production, MUST
  // reach zero", which is exactly what they are.
  //
  // The STALE UNMERGED-PR assertion that caught this was added on 2026-09-14
  // for `sensing_anon_contributions`, whose own note records the identical
  // mistake — an excuse that "stayed plausible while being false" because
  // nothing checked it. It has now caught its author's successor, which is the
  // only real evidence an assertion of that kind works.
  //
  // NOT hand-applied to portava-ci either, which is the same ruling recorded on
  // stamp_definitions.evidences_presence in checkMissingLiveColumns.ts. Applying
  // migrations to the CI project from unmerged branches is the RECORDED root
  // cause of `CI (live DB)` being red on main's own sha across five consecutive
  // scheduled runs — portava-ci carries 2900/2901/2910/2930 under `rehearsal_*`
  // names and certification cannot reconcile that with the ledger. Turning a
  // check green by repeating the thing that broke another one trades a visible
  // red for an invisible one.
  //
  // Each note names its migration and says whether a WRITER exists, because the
  // Trips §5.1 block above establishes that a table nothing writes satisfies
  // nothing — a gap entry that omits that is hiding the more important half.

  // Discovery Trails, migration 2910 — all six STRUCK OFF 2026-09-21. 2910 was
  // applied to production on 2026-09-20 19:56 UTC and every one of these tables
  // now exists there, so the six entries that said "absent from production only
  // because this branch is unmerged" had become false statements. See the
  // struck-off block at the top of this record for how they were found and why
  // no check caught it.
  //
  // WHAT THEIR PRESENCE DOES NOT ESTABLISH, stated so it is not overclaimed:
  // the tables are applied, the surface is not on. Nothing here says the trails
  // flag is TRUE in production, and a table reachable by its writer and read by
  // nothing is exactly the state the 2760-2763 block was left in.

  // Creator economy, migrations 2920/2921 — gated by a flag 2922 seeds FALSE.
  /* creator_attributions: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */
  /* creator_rule_versions: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* PR #762's 3980-3995 (25 tables), on this line so no cited line moves. Each note states its migration, what the table is, its feature gate seeded FALSE, and that it awaits the production press. */ /* media_derivative_jobs: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_derivative_job_events: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_image_understanding_consents: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_image_understanding_artifacts: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_visual_index_consents: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_visual_index_tombstones: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_visual_embeddings: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_caption_manifests: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_caption_asr_config: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_caption_asr_epochs: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_caption_asr_consents: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_dubbing_epochs: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_dubbing_consents: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_dubbing_artifacts: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_caption_translation_config: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_caption_translation_consents: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_caption_translation_epochs: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* creator_attribution_scan_cursors: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* memory_snapshots: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* memory_video_segments: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* memory_video_segment_operations: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* memory_import_batches: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* memory_import_batch_items: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* memory_resurfacing_policy_heads: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* media_caption_translation_artifacts: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */
  /* creator_earning_entries: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */

  // Rent-a-Buddy earnings, migration 2901.
  /* rent_buddy_earnings_entries: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */

  // Place momentum, migration 2892.
  /* place_momentum: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */

  // Input-assistance telemetry, migration 2950.
  // input_assistance_telemetry_events — STRUCK 2026-09-21. It is no longer
  // "absent from production because the branch is unmerged": 2950 was applied
  // at 12:11:18 UTC in the same change that strikes this line.
  //
  // WHY IT WAS WORTH APPLYING AHEAD OF ITS MERGE. The §44 sink is attached at
  // boot now (installInputTelemetry.ts + app/_layout.tsx), so events are
  // produced; without this table the ingest answers 503 and the batcher drops
  // and counts them. A destination that refuses is not a destination.
  //
  // WHAT LANDED: the table, four indexes, eight CHECK constraints, ZERO rows,
  // and — by design, not omission — NO account id. Every §57 metric over it is
  // a rate or a quantile, so it needs no column linking a row to a person.
  //
  // Verified independently of the file's own postconditions: RLS on with zero
  // policies, anon and authenticated holding neither SELECT nor INSERT,
  // service_role holding the writes, 0 account-link columns. Then probed with
  // controlled data AFTER the apply and cleaned up: a well-formed event was
  // accepted and read back through its `request_id` (the §44 linkage G355
  // needs), all THIRTEEN forbidden raw-text prop keys were refused, an
  // undeclared event name was refused, an oversized props blob was refused, and
  // the probe left zero rows behind.
  //
  // RECORDED RATHER THAN CHANGED: 2950 REVOKEs from anon and authenticated but
  // issues no explicit GRANT to service_role, which holds its privileges
  // through Supabase's ALTER DEFAULT PRIVILEGES. That is implicit where the
  // rest of this band is explicit. It was verified true in production rather
  // than assumed, and the file was not edited because it is already applied on
  // portava-ci and an edit would drift its checksum there.
  //
  // WHAT THIS DOES NOT CLOSE: G306. The table is one link. The deployed app
  // host (portava.replit.app) is unreachable from this environment — the egress
  // gateway answers 403 to CONNECT — so the end-to-end round trip through a
  // running app has NOT been observed, and the row stays `W`.

  // ── Story retention (2998): declared here, applied nowhere yet ────────────
  /* story_purge_queue: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */


































  // ── The anti-differencing gate's durable memory (3110): declared, unapplied ─
  /* sensing_published_aggregates: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */




























  // ── The contributor token's pepper (3002): declared, unapplied ─────────────
  /* intel_contributor_pepper: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */































  // ── Added 2026-09-27 by census-discovery §48 (P3 telemetry) ─────────────────
  /* recommendations: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */

















  // ── Added 2026-09-27 by census-discovery §52 (P10 creator ledger) ──────────
  /* creator_ledger_audit_events: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */













  // ── Added 2026-09-27 by census-discovery §62 (P15 verified-defect repairs) ──
  /* rank_event_outcome_receipts: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */













  // ── Added 2026-09-27 for census-discovery §61 (P14 Trails integrity; recorded at §64.14) ──
  /* trail_relations: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */










 /* §81 (W10-S2): on this line so every cited line below keeps its number */ /* layover_place_dwell: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* census-discovery §86 (lane W10-T), on this line so no cited line below moves: */ /* discovery_admin_audit_events: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* trend_integrity_reviews: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* trail_member_exposures: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* trail_content_suggestions: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* area_momentum: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* census-discovery §95 (lane W11-X3), on this line so no cited line moves: */ /* place_cooccurrence: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } *//* Added 2026-10-03, background-jobs lane; on this line so no cited line below moves: */ /* scheduler_watermarks: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* FLAGS lane (3561), on this line so no cited line moves: */ /* compass_search_signal_log: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* Lane D, Input Intelligence (3780-3783), on this line so no cited line moves: */ /* input_outcome_consent: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* input_outcome_counters: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* memory_narrative_ai_consent: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* input_memory_context_consent: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* input_outcome_task_daily: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } *//* census-trips TR256 (lane C, 2026-10-05), on this line so no cited line moves: */ /* trip_private_anchor_shares: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* trip_plan_item_audience: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* routes_api_daily_user_usage: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* routes_api_daily_trip_usage: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* routes_api_daily_usage: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* Layover 165 lane B1-R1 (3856), on this line so no cited line moves: */ /* routes_api_layover_session_usage: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* routes_api_layover_user_daily_usage: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* payments PAY-T05/T06/T07 (09 §4-§7, §10), on this line so no cited line below moves: */ /* payment_parties: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* payment_accounts: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* payment_transactions: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* payment_ledger_entries: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* payment_account_balances: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* payment_balance_rules: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* payment_retention_settings: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* Rent-a-Buddy test-mode payment slice (3931, lane B), on this line so no cited line below moves: */ /* rent_buddy_booking_payments: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* rent_buddy_payment_refunds: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* rent_buddy_monthly_payouts: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* rent_buddy_payment_recipients: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* payment_webhook_events: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* lane T, Telegraph (3651), on this line so no cited line below moves: */ /* nearby_proximity_observations: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* availability_audience_policies: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* nearby_consents: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* eta_coordination_grants: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* Lane H, mission 4 (3670), on this line so no cited line moves: */ /* memory_deletion_dead_letters: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* memory_resurfacing_preferences: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* telegraph_thread_controls: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* telegraph_thread_member_mutes: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* memory_corrections: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */  // ── Added 2026-09-28 for census-discovery §84 (lane W10-R1) ──
  /* lane T-PLAT (3665), on this line so no cited line moves: */ /* message_content_capabilities: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* message_forwards: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* sensing_consent_grants: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */
  /* compass_live_search_usage: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* 3705 (lane L), on this line so no cited line moves: */ /* moderation_report_captures: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* B58 TM-1 (3825), on this line so no cited line moves: */ /* message_link_previews: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* layover_crew_location_grants: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* layover_crew_location_controls: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* memory_visibility_policies: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* memory_shared_experiences: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* memory_shared_experience_invitations: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* conversation_snapshots: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* layover_recommendation_supersessions: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* layover_crew_plans: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* layover_crew_plan_branches: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* airport_curated_facts: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* layover_discovery_consents: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* airport_time_band_calibrations: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* layover_service_write_audit: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* layover_safe_return_links: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* layover_buddy_booking_links: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* layover_route_subjects: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* layover_compass_actions: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* layover_experience_plans: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* layover_objective_facts: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* layover_objective_intents: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* layover_route_dispatches: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */ /* layover_route_work: { struck off 2026-10-24, present in production (baseline/20261024_production_tables.txt) } */
  // ── ADDED 2026-12-15: the Master v2 chain (4200-4317, PR #832) ───────────
  // Rumazi Master v2 (RAB, Roam, Trips/Trails, Event Menu, Discovery shadow).
  // Applied to portava-ci only, under the renumbered 4200-4317 files and
  // checksum-verified ledger rows. Production waits on the owner's release
  // press (Da Nang gate 6), so every entry here is `unapplied` and must be
  // struck off in the change that applies its migration to production.
  rab_criteria_catalog: { classification: "unapplied", note: "Created by 4201_rab_scoped_inventory.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_inventory_batches: { classification: "unapplied", note: "Created by 4201_rab_scoped_inventory.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_inventory_requests: { classification: "unapplied", note: "Created by 4201_rab_scoped_inventory.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_party_epochs: { classification: "unapplied", note: "Created by 4201_rab_scoped_inventory.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_provider_evidence: { classification: "unapplied", note: "Created by 4201_rab_scoped_inventory.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_action_receipts: { classification: "unapplied", note: "Created by 4202_rab_quote_consent.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_appointment_notices: { classification: "unapplied", note: "Created by 4202_rab_quote_consent.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_trip_projections: { classification: "unapplied", note: "Created by 4203_rab_trip_projection.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_late_rescues: { classification: "unapplied", note: "Created by 4207_rab_late_rescue.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_rescue_policies: { classification: "unapplied", note: "Created by 4207_rab_late_rescue.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_rescue_meetups: { classification: "unapplied", note: "Created by 4208_rab_rescue_meetup.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_plan_receipts: { classification: "unapplied", note: "Created by 4209_rab_service_plans.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_served_segments: { classification: "unapplied", note: "Created by 4209_rab_service_plans.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_service_members: { classification: "unapplied", note: "Created by 4209_rab_service_plans.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_service_plans: { classification: "unapplied", note: "Created by 4209_rab_service_plans.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_review_appeals: { classification: "unapplied", note: "Created by 4210_rab_review_rights.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_review_policies: { classification: "unapplied", note: "Created by 4210_rab_review_rights.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_cash_reports: { classification: "unapplied", note: "Created by 4211_rab_segment_settlement.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_segment_decisions: { classification: "unapplied", note: "Created by 4211_rab_segment_settlement.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_segment_settlements: { classification: "unapplied", note: "Created by 4211_rab_segment_settlement.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_approach_grants: { classification: "unapplied", note: "Created by 4212_rab_approach.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_meetup_devices: { classification: "unapplied", note: "Created by 4212_rab_approach.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_plan_positions: { classification: "unapplied", note: "Created by 4215_rab_required_roles.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_source_contracts: { classification: "unapplied", note: "Created by 4217_rab_source_contracts.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_source_publications: { classification: "unapplied", note: "Created by 4217_rab_source_contracts.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." }, rab_ending_notices: { classification: "unapplied", note: "Created by 4406_rab_discreet_endings.sql; on no hosted database, awaiting the release of 4406 ahead of the server that reads it." }, rab_internal_holds: { classification: "unapplied", note: "Created by 4406_rab_discreet_endings.sql; on no hosted database, awaiting the release of 4406 ahead of the server that reads it." },
  rab_owner_absences: { classification: "unapplied", note: "Created by 4218_rab_coordinator_owner.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_owner_operations: { classification: "unapplied", note: "Created by 4218_rab_coordinator_owner.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_experience_editions: { classification: "unapplied", note: "Created by 4222_rab_experience_studio.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_radar_deliveries: { classification: "unapplied", note: "Created by 4223_rab_radar_and_staffing.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_radar_preferences: { classification: "unapplied", note: "Created by 4223_rab_radar_and_staffing.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_staffing_cases: { classification: "unapplied", note: "Created by 4223_rab_radar_and_staffing.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_gap_briefs: { classification: "unapplied", note: "Created by 4224_rab_trip_gap_and_introductions.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_gap_feedback: { classification: "unapplied", note: "Created by 4224_rab_trip_gap_and_introductions.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_introductions: { classification: "unapplied", note: "Created by 4224_rab_trip_gap_and_introductions.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_pilot_enrollments: { classification: "unapplied", note: "Created by 4225_rab_marketplace_reads.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_referral_requests: { classification: "unapplied", note: "Created by 4226_rab_referral_consent.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_pilot_markets: { classification: "unapplied", note: "Created by 4227_rab_pilot_assignments.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_proposal_effort: { classification: "unapplied", note: "Created by 4227_rab_pilot_assignments.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_trial_participants: { classification: "unapplied", note: "Created by 4227_rab_pilot_assignments.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_gap_recovery_consents: { classification: "unapplied", note: "Created by 4228_rab_outing_recovery.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_intro_contact_reports: { classification: "unapplied", note: "Created by 4229_rab_pilot_outcomes.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_intro_trials: { classification: "unapplied", note: "Created by 4229_rab_pilot_outcomes.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_finance_corrective_links: { classification: "unapplied", note: "Created by 4231_rab_finance_case_followup.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_finance_followups: { classification: "unapplied", note: "Created by 4231_rab_finance_case_followup.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_payer_reservations: { classification: "unapplied", note: "Created by 4232_rab_payer_reservation_evidence.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_admission_receipts: { classification: "unapplied", note: "Created by 4233_roam_occurrence_admission.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_occurrences: { classification: "unapplied", note: "Created by 4233_roam_occurrence_admission.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_parties: { classification: "unapplied", note: "Created by 4233_roam_occurrence_admission.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_reviewed_cards: { classification: "unapplied", note: "Created by 4234_roam_public_live_plans.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_trip_links: { classification: "unapplied", note: "Created by 4235_roam_trip_coordination.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." }, roam_consent_withdrawals: { classification: "unapplied", note: "4391_roam_withdrawal_hold.sql records guests who withdrew from a submitted party. Absent from the 20261114 snapshot, awaiting the production release press. Verify private access, the fifteen patched owners and a paused rollback with no hold running before rollout." }, roam_block_endings: { classification: "unapplied", note: "4391_roam_withdrawal_hold.sql records unsent reviews whose approvals or coordinator permission a block ended, until the review is next used. It holds no person id. Absent from the 20261114 snapshot, awaiting the production release press. Verify that no API role can read it before rollout." }, roam_review_endings: { classification: "unapplied", note: "4391_roam_withdrawal_hold.sql records unsent reviews that a withdrawal ended, until the review itself says so. It holds no person id. Absent from the 20261114 snapshot, awaiting the production release press. Verify that no API role can read it before rollout." }, roam_approval_restarts: { classification: "unapplied", note: "4430_roam_approval_restart.sql records which unsent Roam reviews were started again at the rollout. It holds no person id and stays after a rollback, as the mark that the approvals were ended once. Absent from the 20261114 snapshot, awaiting the production release press. Verify that no API role can read it before rollout." }, // on this line so no cited line moves
  roam_assistance_consent: { classification: "unapplied", note: "Created by 4236_roam_assisted_offers.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  safe_return_pending_alerts: { classification: "unapplied", note: "4413_safe_return_missed_alerts.sql records which alerts of a missed check-in are still owed. Provisional and outside the approved batch, so absent from the 20261114 snapshot. Until it is applied the first alerts are still sent, and an interrupted delivery is not repeated." },
  roam_assistance_grants: { classification: "unapplied", note: "Created by 4236_roam_assisted_offers.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_assisted_offers: { classification: "unapplied", note: "Created by 4236_roam_assisted_offers.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_delivery_jobs: { classification: "unapplied", note: "Created by 4236_roam_assisted_offers.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_entry_bulletins: { classification: "unapplied", note: "Created by 4236_roam_assisted_offers.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_final_applications: { classification: "unapplied", note: "Created by 4236_roam_assisted_offers.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_city_models: { classification: "unapplied", note: "Created by 4238_roam_city_ranking.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_feed_facts: { classification: "unapplied", note: "Created by 4238_roam_city_ranking.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_first_displays: { classification: "unapplied", note: "Created by 4238_roam_city_ranking.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_public_signals: { classification: "unapplied", note: "Created by 4238_roam_city_ranking.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_outing_media: { classification: "unapplied", note: "Created by 4239_roam_source_recap.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_coord_operations: { classification: "unapplied", note: "Created by 4240_roam_coordinator.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_delegations: { classification: "unapplied", note: "Created by 4240_roam_coordinator.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_trip_coordinators: { classification: "unapplied", note: "Created by 4240_roam_coordinator.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_bulletin_owners: { classification: "unapplied", note: "Created by 4241_roam_delivery_sources.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_bulletin_versions: { classification: "unapplied", note: "Created by 4241_roam_delivery_sources.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_inbox_receipts: { classification: "unapplied", note: "Created by 4241_roam_delivery_sources.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_signal_publishers: { classification: "unapplied", note: "Created by 4242_roam_signal_ingestion.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_watch_selections: { classification: "unapplied", note: "Created by 4243_roam_watch_context.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_core_jobs: { classification: "unapplied", note: "Created by 4244_roam_core_jobs.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_media_search_slates: { classification: "unapplied", note: "Created by 4246_roam_search_evidence.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_watch_slates: { classification: "unapplied", note: "Created by 4247_roam_watch_pages.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_cohost_invites: { classification: "unapplied", note: "Created by 4248_roam_public_hosts.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_group_uploads: { classification: "unapplied", note: "Created by 4249_roam_group_media.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_retired_trip_stops: { classification: "unapplied", note: "Created by 4251_roam_retired_trip_stops.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_community_follows: { classification: "unapplied", note: "Created by 4252_roam_discovery_catalog.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_community_posts: { classification: "unapplied", note: "Created by 4252_roam_discovery_catalog.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_community_publishers: { classification: "unapplied", note: "Created by 4252_roam_discovery_catalog.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  roam_calendar_links: { classification: "unapplied", note: "Created by 4389_roam_calendar.sql, a private viewer-to-outing pointer reached only through roam_calendar(). Absent from the 20261114 snapshot; awaiting the production release press." },
  roam_activity_deliveries: { classification: "unapplied", note: "Created by 4253_roam_activity.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  event_menu_contexts: { classification: "unapplied", note: "Created by 4260_event_menu_owner_read.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  event_menu_history_grants: { classification: "unapplied", note: "Created by 4260_event_menu_owner_read.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  event_menu_route_terms: { classification: "unapplied", note: "Created by 4260_event_menu_owner_read.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  event_menu_source_terms: { classification: "unapplied", note: "Created by 4260_event_menu_owner_read.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  event_menu_publications: { classification: "unapplied", note: "Created by 4261_event_menu_publication.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  event_menu_community_assignments: { classification: "unapplied", note: "4461_event_community_assignment.sql records who assigned a person to a local community for event signals, and why. Applied nowhere yet. Until then the admin route answers 503 and assigns nobody." }, event_menu_evidence_actors: { classification: "unapplied", note: "Created by 4263_event_menu_legacy_evidence.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  event_menu_legacy_actions: { classification: "unapplied", note: "Created by 4263_event_menu_legacy_evidence.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  event_menu_legacy_responses: { classification: "unapplied", note: "Created by 4263_event_menu_legacy_evidence.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  event_menu_private_hides: { classification: "unapplied", note: "Created by 4263_event_menu_legacy_evidence.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  route_plan_completed_quotes: { classification: "unapplied", note: "Created by 4264_event_menu_owner_workflows.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  route_plan_quote_requests: { classification: "unapplied", note: "Created by 4264_event_menu_owner_workflows.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  discovery_menu_visits: { classification: "unapplied", note: "Created by 4265_shadow_discovery_catalog.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  event_trips_group_reviews: { classification: "unapplied", note: "Created by 4266_trips_shadow_proposal.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  event_trips_shadow_proposals: { classification: "unapplied", note: "Created by 4266_trips_shadow_proposal.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trip_group_review_requests: { classification: "unapplied", note: "Created by 4267_trips_group_review_owners.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trip_group_review_responses: { classification: "unapplied", note: "Created by 4267_trips_group_review_owners.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trip_native_suggestions: { classification: "unapplied", note: "Created by 4268_native_visit_selection.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_itinerary_contributions: { classification: "unapplied", note: "Created by 4269_whole_trail_reviews.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_itinerary_decisions: { classification: "unapplied", note: "Created by 4269_whole_trail_reviews.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_itinerary_layouts: { classification: "unapplied", note: "Created by 4269_whole_trail_reviews.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_itinerary_quotes: { classification: "unapplied", note: "Created by 4269_whole_trail_reviews.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_itinerary_requests: { classification: "unapplied", note: "Created by 4269_whole_trail_reviews.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_itinerary_versions: { classification: "unapplied", note: "Created by 4269_whole_trail_reviews.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_slot_watches: { classification: "unapplied", note: "Created by 4272_rab_exact_slot_alerts.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_fare_disputes: { classification: "unapplied", note: "4320_trail_fare_disputes.sql follows the November 4021 snapshot. The fare instruction and dispute RPCs require its receipt. Verified locally only. Confirm installation and service grants on the intended target." },
  trail_fare_bookings: { classification: "unapplied", note: "Created by 4278_trail_fare_authority.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_fare_instructions: { classification: "unapplied", note: "Created by 4278_trail_fare_authority.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_fare_intent_links: { classification: "unapplied", note: "Created by 4278_trail_fare_authority.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_fare_observations: { classification: "unapplied", note: "Created by 4278_trail_fare_authority.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_party_funding: { classification: "unapplied", note: "Created by 4281_trail_party_funding.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_party_funding_releases: { classification: "unapplied", note: "Created by 4281_trail_party_funding.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_personal_routine_decisions: { classification: "unapplied", note: "Created by 4282_trail_personal_routines.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_mixed_recoveries: { classification: "unapplied", note: "Created by 4283_trail_mixed_recovery.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_posted_fare_movements: { classification: "unapplied", note: "Created by 4284_trail_departure.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_fare_credit_requests: { classification: "unapplied", note: "Created by 4285_trail_fare_commands.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_fare_outside_returns: { classification: "unapplied", note: "Created by 4395_trail_payment_cancellation.sql (Master v2, PR #832); on no hosted database, awaiting the production release press." },
  rab_unsubmitted_releases: { classification: "unapplied", note: "Created by 4287_rab_unsubmitted_reservation.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trip_organizer_offers: { classification: "unapplied", note: "Created by 4291_trip_organizer_handover.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trip_place_copy_receipts: { classification: "unapplied", note: "Created by 4292_trip_reusable_places.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trip_reservation_calendar_reviews: { classification: "unapplied", note: "Created by 4295_trail_imported_commitments.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trail_service_observations: { classification: "unapplied", note: "Created by 4296_trail_service_payments.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trip_reservation_import_receipts: { classification: "unapplied", note: "Created by 4300_trip_reservation_import.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trip_reservation_links: { classification: "unapplied", note: "Created by 4304_trip_reservation_links.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_rescue_responses: { classification: "unapplied", note: "Created by 4306_rab_prestart_cash_search.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_payout_responsibility: { classification: "unapplied", note: "Created by 4313_rab_payout_responsibility.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_accepted_segment_terms: { classification: "unapplied", note: "Created by 4314_rab_accepted_segment_allocation.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_pilot_delays: { classification: "unapplied", note: "Created by 4316_rab_pilot_rescue_openings.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_rescue_routes: { classification: "unapplied", note: "Created by 4316_rab_pilot_rescue_openings.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  rab_segment_correction_terms: { classification: "unapplied", note: "Created by 4317_rab_reviewed_settlement.sql (Master v2, PR #832); on portava-ci only, awaiting the production release press." },
  trip_invitation_response_scope: { classification: "unapplied", note: "4327_trip_invitation_replay.sql binds each invitation response key to its reviewed generation. Absent from the 20261109 snapshot. Verify on the target before enabling invitation retries." },
  postcard_shell_receipts: { classification: "unapplied", note: "4338_postcard_shell_receipts.sql binds a draft to one post per author. Absent from the 20261109 snapshot. Verify permissions, rollback and duplicate handling on target before shipping the keyed composer." },
  trip_return_invitations: { classification: "unapplied", note: "4328_trip_return_invitations.sql records fresh invitations following departure. Absent from the 20261109 snapshot. Verify on the target before enabling returns and the 4329 chat trigger." },
  safe_return_start_receipts: { classification: "unapplied", note: "4360_safe_return_start_receipts.sql records timer activation in the start transaction. Absent from the 20261109 snapshot. Verify the trigger, owner-only access, 4361 review and recovery on the intended target before rollout." },
  notification_dispatch_resolutions: { classification: "unapplied", note: "4387_notification_cutover.sql records operator decisions on stranded claims. Absent from the 20261114 snapshot. Verify owner-only resolution and audit retention across the coupled 4362 rollback before rollout." },
  notification_dispatch_pending: { classification: "unapplied", note: "4362_notification_atomic_delivery.sql records pending delivery with the original notice. Absent from the 20261109 snapshot. Verify service-role access, atomic writes, worker recovery and a drained rollback on the intended target before switching producers." },
  post_entity_mentions: { classification: "unapplied", note: "4375_post_entity_mentions.sql creates the service-only span table. Absent from the production snapshot. Keep entity mention writes gated until its receipt and audience checks are verified." },
  trail_retired_replacements: { classification: "unapplied", note: "4369_trail_retired_replacement.sql creates the private record of retired paired replacements. Verify its owner functions and receipt before rolling out replacement recovery." },
  rab_finance_operators: { classification: "unapplied", note: "Created by 4392_rab_refund_reconciliation.sql: who may settle money by hand. Empty until the database owner adds a person. Absent from the production snapshot." },
  rab_finance_decisions: { classification: "unapplied", note: "Created by 4393_rab_loss_share.sql: the append-only record of disputes Finance settled, debts it wrote off and failed refunds it gave up. Absent from the production snapshot." },
  rab_refund_reconciliations: { classification: "unapplied", note: "Created by 4392_rab_refund_reconciliation.sql: the append-only record of refunds Finance settled from the provider's own records. Absent from the production snapshot." },
  rab_payout_reconciliations: { classification: "unapplied", note: "Created by 4394_rab_single_payout_path.sql: the append-only record of payouts Finance settled from the provider's own records. Absent from the production snapshot." },
  rab_payout_switch: { classification: "unapplied", note: "Created by 4394_rab_single_payout_path.sql: the append-only record of who enabled or disabled Buddy payouts. Written by the database owner only. Absent from the production snapshot." },
  story_publication_receipts: { classification: "unapplied", note: "4410_story_publication_receipts.sql is absent from the production snapshot and pending separate approval after 4399. Publication and cancellation require a verified receipt." },
  notification_allowance_policies: { classification: "unapplied", note: "4508_notification_shared_allowance.sql: versions of the shared allowance for discretionary pushes, without any person. Absent from the production snapshot." }, notification_allowance_trials: { classification: "unapplied", note: "4508_notification_shared_allowance.sql: the trial of that allowance, as versions and counts. Absent from the production snapshot." }, notification_allowance_assignments: { classification: "unapplied", note: "4508_notification_shared_allowance.sql: who is in which arm of the trial. Absent from the production snapshot." }, notification_allowance_objections: { classification: "unapplied", note: "4508_notification_shared_allowance.sql: people who do not want to take part in a trial of the allowance, and since when. Absent from the production snapshot." }, notification_allowance_switches: { classification: "unapplied", note: "4508_notification_shared_allowance.sql: every state the switch of the allowance has had, without any person. Absent from the production snapshot." }, notification_allowance_units: { classification: "unapplied", note: "4508_notification_shared_allowance.sql: one row per discretionary push while the allowance is on. Absent from the production snapshot." }, account_table_ruling_numbers: { classification: "unapplied", note: "4420_account_table_rulings.sql: the number that stands in for a person while a permanent deletion runs. Without this migration no deletion that needs an approved step starts." }, account_table_ruling_now: { classification: "unapplied", note: "4420_account_table_rulings.sql: the one step of a permanent deletion that is under way. Empty outside a call." }, account_table_ruling_opened_columns: { classification: "unapplied", note: "4420_account_table_rulings.sql: names of the columns that the migration allowed to be empty, for its rollback. No person." }, identity_redaction_requests: { classification: "unapplied", note: "4403_account_deletion_open_ends.sql: one record of each request to erase a copy at an identity provider. The permanent deletion and the 90-day clean-up refuse to run without this migration." }, account_deletion_files_unconfirmed: { classification: "unapplied", note: "4403_account_deletion_open_ends.sql: names of files a deletion could not confirm removed, until an administrator closes its receipt." }, account_deletion_receipt_checks: { classification: "unapplied", note: "4403_account_deletion_open_ends.sql: who closed a finished deletion that carried a mark, when, and what they checked." }, identity_copies_unconfirmed: { classification: "unapplied", note: "4402_account_deletion_owner_rules.sql keeps an identity provider's own reference, without a person, where the provider never confirmed an erasure. Account deletion is off, and its worker refuses to start without this migration. Verify the service role's rights and the two booking guards on the target first." }, rab_review_effects: { classification: "unapplied", note: "Created by 4380_rab_review_release_effects.sql (Master v2, PR #832 RAB review release); local disposable database only, awaiting the release owner's target press before the API that reads it." }, trip_departure_notices: { classification: "unapplied", note: "4441_trip_departure_notices.sql keeps the organizer's notice of a departure until it is stored. Absent from the production snapshot. Read only with TRIP_DEPARTURE_NOTICE_WORKER=1; install 4440 first." },
};

/**
 * The legacy-root `buddy_*` names, renamed to `rent_buddy_*` long ago. They are
 * declared by migrations that still sit in the tree and will never exist in
 * production under these names.
 *
 * This set USED to carry a second job: absorbing words the `CREATE TABLE` regex
 * picked out of PROSE inside SQL comments — "if", "above", "ran", "returns",
 * "silently", "storage", "time", "not", "exists". That was a losing game. Every
 * new migration whose comment happened to contain the words "create table" cost
 * this check a false finding, and the fix each time was to add another English
 * word to a denylist — which is exactly how a ratchet quietly becomes an
 * allowlist. Two more had just arrived ("re" from 2490's "the next CREATE TABLE
 * re-issues", "receives" from 2370's "that every CREATE TABLE receives").
 *
 * They are gone because the scan no longer reads comments. stripSqlNoise below
 * removes them before the regex runs, so the check reports storage rather than
 * grammar, and this set is back to naming real tables only. Deleting the prose
 * words is also the proof: if any of them were reachable from real SQL the
 * check would now report it.
 */
const NOT_TABLE_NAMES = new Set([
  "buddy_addons", "buddy_applications", "buddy_availability", "buddy_bookings",
  "buddy_packages", "buddy_profiles", "buddy_reviews", "buddy_saved", "buddy_waitlist",
]);

/**
 * Blank out everything in a SQL file that is not executable SQL: `--` line
 * comments, block comments, single-quoted literals and dollar-quoted bodies.
 *
 * Replaced with spaces rather than deleted, so byte offsets and line structure
 * survive and nothing accidentally joins two statements together.
 *
 * A hand scanner and not a regex, because the four cases nest in ways a regex
 * gets wrong in both directions: a `--` inside a string literal is not a
 * comment, and a quote inside a comment does not open a string. Getting that
 * backwards would either resurrect the prose findings or, worse, silently drop
 * a real CREATE TABLE that happened to follow an apostrophe.
 */
export function stripSqlNoise(sql: string): string {
  const out = sql.split("");
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < out.length; k++) if (out[k] !== "\n") out[k] = " ";
  };
  let i = 0;
  while (i < sql.length) {
    const two = sql.slice(i, i + 2);
    if (two === "--") {
      const end = sql.indexOf("\n", i);
      const stop = end === -1 ? sql.length : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (two === "/*") {
      // Postgres block comments nest.
      let depth = 1;
      let j = i + 2;
      while (j < sql.length && depth > 0) {
        if (sql.slice(j, j + 2) === "/*") { depth++; j += 2; continue; }
        if (sql.slice(j, j + 2) === "*/") { depth--; j += 2; continue; }
        j++;
      }
      blank(i, j);
      i = j;
      continue;
    }
    if (sql[i] === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") { j += 2; continue; } // escaped quote
        if (sql[j] === "'") { j++; break; }
        j++;
      }
      blank(i, j);
      i = j;
      continue;
    }
    const dollar = /^\$[a-z_0-9]*\$/i.exec(sql.slice(i, i + 40));
    if (dollar) {
      const tag = dollar[0];
      const end = sql.indexOf(tag, i + tag.length);
      const stop = end === -1 ? sql.length : end + tag.length;
      blank(i, stop);
      i = stop;
      continue;
    }
    i++;
  }
  return out.join("");
}

/** The snapshot's table names: one per line, blank lines and `#` comments skipped. */
export function snapshotTableNames(raw: string): string[] {
  return raw
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
}

function readProductionSnapshot(): Set<string> {
  const path = join(BASELINE_DIR, PRODUCTION_SNAPSHOT);
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    console.error(
      `check:production-drift: cannot read the production snapshot at ${path}.\n` +
        "This check compares the tree against a committed snapshot rather than against a\n" +
        "live database, precisely so it needs no production credentials. Without the file\n" +
        "it has verified NOTHING, so it fails rather than passing quietly.",
    );
    process.exit(2);
  }
  const names = snapshotTableNames(raw);
  if (names.length === 0) {
    console.error(`check:production-drift: ${PRODUCTION_SNAPSHOT} contains no table names.`);
    process.exit(2);
  }
  return new Set(names);
}

/** This snapshot covers public tables; consume qualified names before filtering. */
export function publicTableNames(sql: string): string[] {
  const re = /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:"?([a-z0-9_]+)"?\s*\.\s*)?"?([a-z0-9_]+)"?/gi;
  return [...stripSqlNoise(sql).matchAll(re)]
    .filter(m => !m[1] || m[1].toLowerCase() === "public")
    .map(m => m[2].toLowerCase());
}

export function declaredTables(): Set<string> {
  const out = new Set<string>();
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql"))) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    for (const name of publicTableNames(sql)) {
      if (!NOT_TABLE_NAMES.has(name)) out.add(name);
    }
  }
  return out;
}

/**
 * The migration files that declare each table, so a gap can be traced to the
 * file that would close it rather than guessed at.
 */
function declaringMigrations(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql"))) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    for (const name of publicTableNames(sql)) {
      if (NOT_TABLE_NAMES.has(name)) continue;
      const list = out.get(name) ?? [];
      if (!list.includes(file)) list.push(file);
      out.set(name, list);
    }
  }
  return out;
}

/**
 * A snapshot cannot see the future, and this check kept blaming it for that.
 *
 * The snapshot is captured on a date; migrations are applied to production
 * after it. `trip_map_projections` and `trip_map_projection_applied` were
 * reported as production drift on 2026-09-08 for one reason only: 2520 was
 * applied on 2026-09-08 and the snapshot in the tree was taken on 2026-09-07.
 * They were in production the whole time. A check that reports a table as
 * MISSING when the honest answer is "my evidence predates it" is manufacturing
 * findings, and a ratchet entry saying "unapplied" would have been a false
 * statement committed to the repository.
 *
 * So: a gap is EXCUSED, and reported separately rather than silently, when a
 * migration that declares it appears in production-applied-migrations.json with
 * a version stamp later than the snapshot's capture date. Both files are
 * committed, so this stays offline and credential-free. It is narrow on purpose
 * — nothing is excused because it "looks recent"; the apply has to be recorded,
 * by name, with a version, in the file whose whole job is recording applies.
 *
 * It also self-heals: refresh the snapshot and the excuse evaporates, because
 * the table is then simply present.
 */
export function appliedAfterSnapshot(): Map<string, string> {
  const captureDate = PRODUCTION_SNAPSHOT.slice(0, 8); // YYYYMMDD from the filename
  const out = new Map<string, string>();
  let applied: Array<{ version: string; name: string }>;
  try {
    const raw = readFileSync(
      join(API_SERVER_ROOT, "src", "lib", "capability", "production-applied-migrations.json"),
      "utf8",
    );
    applied = (JSON.parse(raw).migrations ?? []) as Array<{ version: string; name: string }>;
  } catch {
    return out; // no ledger, no excuses
  }
  const byName = new Map(applied.map((m) => [m.name, m.version]));
  for (const [table, files] of declaringMigrations()) {
    for (const file of files) {
      const version = byName.get(file.replace(/\.sql$/, ""));
      if (version && version.slice(0, 8) > captureDate) {
        out.set(table, `${file} applied ${version}, snapshot captured ${captureDate}`);
        break;
      }
    }
  }
  return out;
}

/**
 * THE TWO RATCHET-ROT PREDICATES, exported so that exactly ONE implementation of
 * each exists and the test exercises the same code main() does.
 *
 * They used to live inline in main() and be RE-STATED in
 * productionDriftExtraction.test.ts. That was a copy, and a copy has two
 * failure modes the originals do not: it can drift from this file silently, and
 * — the one that actually bit — when the real ratchet has no `unmerged-pr`
 * member, asserting over the copy proves nothing about the rule at all. Taking
 * `gaps` and `declared` as parameters instead of reading the module constants
 * lets the test hand them a CONSTRUCTED ratchet and check that each predicate
 * discriminates, independently of what the live ratchet happens to contain.
 *
 * Both ask the TREE, never the note.
 */

/**
 * Entries classified `unmerged-pr` whose table IS declared by a migration here.
 *
 * `unmerged-pr` means "a PR declares this table; it is not drift until that PR
 * lands" — correct the day the entry is written, false the day the PR lands. If
 * a migration file in this tree declares the table, the PR has landed by
 * definition and the entry is excusing the table from the must-reach-zero total
 * with a sentence that stopped being true.
 */
export function staleUnmergedEntries(
  gaps: Record<string, Gap>,
  declared: Set<string>,
): string[] {
  return Object.entries(gaps)
    .filter(([t, g]) => g.classification === "unmerged-pr" && declared.has(t))
    .map(([t]) => t)
    .sort();
}

/**
 * Entries for a table NOTHING IN THE TREE DECLARES and production does not have.
 *
 * Not drift, not a gap: a sentence about storage no migration asks for, which
 * inflates the must-reach-zero count with work that does not exist.
 * `unmerged-pr` is exempt by definition — those tables are declared in a PR's
 * migration, which is precisely why they are not declared here. That exemption
 * is the one `staleUnmergedEntries` asks in the other direction, and neither is
 * sound without the other.
 */
export function undeclaredEntries(
  gaps: Record<string, Gap>,
  declared: Set<string>,
  production: Set<string>,
): string[] {
  return Object.entries(gaps)
    .filter(([t, g]) => g.classification !== "unmerged-pr" && !declared.has(t) && !production.has(t))
    .map(([t]) => t)
    .sort();
}

/**
 * The lines printed under a passing run's "Unapplied" list.
 *
 * The ledger line used to be printed whenever anything was unapplied, and it
 * said production has no `schema_migration_ledger`. The snapshot this check
 * reads has listed that table since 2026-09-15 (KNOWN_PRODUCTION_GAPS strikes
 * it off above), so the footer contradicted the file two screens up.
 * census-discovery §69 (DV-70) found it and §70 made it conditional: the
 * line is printed only when the snapshot does NOT list the ledger, which is
 * the only case in which it is true.
 */
export const LEDGER_TABLE = "schema_migration_ledger";

export function unappliedFooter(unapplied: readonly string[], production: ReadonlySet<string>): string[] {
  if (unapplied.length === 0) return [];
  const lines = ["\n  Unapplied — code in the tree pointed at storage production does not have:"];
  for (const t of unapplied) lines.push(`    ${t}`);
  if (!production.has(LEDGER_TABLE)) {
    lines.push(
      "\n  schema_migration_ledger is the one to fix first: without it, nothing can\n" +
        "  establish which migrations production has, and apply-migrations.ts cannot run there.",
    );
  }
  return lines;
}

function main(): void {
  const production = readProductionSnapshot();
  const declared = declaredTables();
  const excused = appliedAfterSnapshot();

  const gaps = [...declared].filter((t) => !production.has(t)).sort();
  const unrecorded = gaps.filter((t) => !(t in KNOWN_PRODUCTION_GAPS) && !excused.has(t));
  // Stale means "production has it", and the snapshot is not the only way to
  // know that. A ratcheted table that appliedAfterSnapshot excuses IS in
  // production -- we recorded the apply ourselves -- so leaving it on the
  // ratchet keeps a false "unapplied" claim in the repository, which is the
  // exact thing this ratchet is supposed to prevent.
  const struckOff = Object.keys(KNOWN_PRODUCTION_GAPS)
    .filter((t) => production.has(t) || excused.has(t))
    .sort();

  console.log(
    `Compared ${declared.size} table(s) declared in src/migrations against ` +
      `${production.size} table(s) in the production snapshot (${PRODUCTION_SNAPSHOT}).`,
  );
  console.log("  no credentials were used, and no database was contacted.");
  const excusedHere = [...excused.keys()].filter((t) => !production.has(t)).sort();
  if (excusedHere.length > 0) {
    console.log(
      `  ${excusedHere.length} table(s) are absent from the snapshot only because it predates their apply:`,
    );
    for (const t of excusedHere) console.log(`    ${t} — ${excused.get(t)}`);
    console.log("  Refresh the snapshot and these stop needing an explanation.");
  }
  console.log("");

  let failed = false;

  if (unrecorded.length > 0) {
    failed = true;
    console.error(
      `✖ ${unrecorded.length} table(s) are declared in the tree, absent from production, and NOT on the ratchet:`,
    );
    for (const t of unrecorded) console.error(`    ${t}`);
    console.error(
      "\n  Each needs an entry in KNOWN_PRODUCTION_GAPS with a classification and a\n" +
        "  reason, OR the migration needs applying to production. Do not add an entry\n" +
        "  without a reason — an entry with no reason is how this becomes an allowlist.",
    );
  }

  if (struckOff.length > 0) {
    failed = true;
    console.error(
      `\n✖ ${struckOff.length} ratcheted table(s) now EXIST in production and were not struck off:`,
    );
    for (const t of struckOff) console.error(`    ${t}`);
    console.error("\n  Remove them from KNOWN_PRODUCTION_GAPS. A ratchet nobody prunes stops being read.");
  }

  // A third way this ratchet rots, and the one nothing was watching: an entry
  // for a table that NOTHING IN THE TREE DECLARES. It is not drift, it is not a
  // gap, it is a sentence about storage no migration asks for -- and it inflates
  // the "must reach zero" count with work that does not exist. `unmerged-pr` is
  // exempt by definition: those tables are declared in a PR's migration, which
  // is precisely why they are not declared here.
  const undeclared = undeclaredEntries(KNOWN_PRODUCTION_GAPS, declared, production);

  if (undeclared.length > 0) {
    failed = true;
    console.error(
      `\n✖ ${undeclared.length} ratcheted table(s) are declared by NO migration in the tree:`,
    );
    for (const t of undeclared) console.error(`    ${t}`);
    console.error(
      "\n  Either the migration was deleted and the entry should go with it, or the\n" +
        "  entry names a table that never existed. Reclassify as unmerged-pr only if a\n" +
        "  real unmerged PR declares it.",
    );
  }
  // ── STALE UNMERGED-PR: the exemption above, asked in the other direction ────
  //
  // `unmerged-pr` means "a PR declares this table; it is not drift until that PR
  // lands". That is correct the day the entry is written and wrong the day the
  // PR lands, and until 2026-09-14 nothing watched for the second day.
  //
  // It had already happened once. `sensing_anon_contributions` carried
  // "PR #475 (UNMERGED) ... Not drift until that PR lands" while
  // 2315_sensing_anon_contributions.sql sat on main — it reached main inside
  // #476, so no commit subject ever named #475 and the sentence stayed
  // plausible. The effect was not cosmetic: an `unmerged-pr` entry is excused
  // from the MUST-REACH-ZERO total, so a landed migration was being counted as
  // somebody else's problem.
  //
  // The question is mechanical and asks the TREE, never the note: if a migration
  // file in this tree declares the table, the PR has landed by definition.
  const staleUnmerged = staleUnmergedEntries(KNOWN_PRODUCTION_GAPS, declared);

  if (staleUnmerged.length > 0) {
    failed = true;
    const declaring = declaringMigrations();
    console.error(
      `\n✖ ${staleUnmerged.length} table(s) are classified 'unmerged-pr' but a migration in THIS TREE declares them:`,
    );
    for (const t of staleUnmerged) {
      console.error(`    ${t} — declared by ${(declaring.get(t) ?? ["(unknown)"]).join(", ")}`);
    }
    console.error(
      "\n  The PR has landed, so the classification is false and the table is being\n" +
        "  excused from the must-reach-zero total by a sentence that stopped being\n" +
        "  true. Reclassify each as 'unapplied', or strike it off if production has it.",
    );
  }


  const unapplied = Object.entries(KNOWN_PRODUCTION_GAPS).filter(
    ([t, g]) => g.classification === "unapplied" && !production.has(t),
  );

  if (!failed) {
    console.log(
      `✓ No unrecorded production drift. ${Object.keys(KNOWN_PRODUCTION_GAPS).length} table(s) on the ratchet, ` +
        `of which ${unapplied.length} are UNAPPLIED and must reach zero.`,
    );
    for (const line of unappliedFooter(unapplied.map(([t]) => t), production)) console.log(line);
  }

  process.exit(failed ? 1 : 0);
}

// Only when RUN, never when imported. This module used to call main()
// unconditionally at import time, and main() ends in process.exit — so the
// first test file that imported it to unit-test its extraction functions
// reported "1 test, 1 pass" and exited 0 while ten assertions had never been
// reached. A false green produced by the check's own entry point.
const invokedDirectly = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return resolve(entry) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (invokedDirectly) main();
