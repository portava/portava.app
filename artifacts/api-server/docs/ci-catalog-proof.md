# Inverse audit of portava-ci

The 29 December 2026 check compares a PostgreSQL 17 project with the ordered [144-file qualification](../../../docs/qualification/migration-crosswalk-dec18/dec29-with-4485.csv). It attributes existing objects. It cannot show that every planned migration ran. The independent forward audit, target verifier, backup and release hold remain necessary.

## Scope

The project reference in [the nonproduction guard](../../../.github/scripts/assert-nonprod-supabase.sh) selects the additional checks. All other projects keep the original ledger and disposition manifest. No extra permissions, mutations, migration installs or schema exclusions are involved. A failed read exits 2. Mismatched evidence exits nonzero. Run the existing `audit:live-unexplained` command with its normal CI guard and a read-only connection to the named project.

## Evidence captured for the 770 findings

| Count | Source | Check |
| ---: | --- | --- |
| 559 | Managed schemas | Compare the complete column and index inventories and definitions. Bind schema and object owners, extension membership, RLS, type, defaults, generation, identity, index validity and readiness. Only the exact component keys in the matching inventory enter the model. |
| 94 | Clean PostgreSQL 17 replay | Compare 40 constraints, 28 functions, 17 indexes, eight view columns and one trigger with PostgreSQL's rendering. Check full signatures before normalizing keys. |
| 91 | Clean replay of 84 public and seven storage policies | Match command, mode, exact roles, USING and WITH CHECK. Predicate literal case is significant. Keep the original restrictive-policy protections. |
| 21 | Hosted migration history | Bind the three original statement digests and each current object definition. The older highlights objects and publication state enter the CI ledger with provenance. Stale ledger checks still apply. |
| 2 | Publication state | Require RLS, zero policies, no client table or column privileges, no extra triggers and closed routine access. The two privileged functions require empty search paths. |
| 2 | Migration 3982 | PostgreSQL omits the vector dimension from identity arguments. The local replay lacks pgvector. Verify both function bodies against 3982 and pin the full installed definitions with owner and signatures. |
| 1 | Extension scope | Production's unaccent entry remains intact. Its unexpected appearance on this CI project fails verification. |

## Reproducing the reference

* Start with the approved file list digest `4279c72076706aeb29a6f0bdb3b5046a4b771b64bfa441a8ce1a223109fc3657`. Compare the baseline and all 1,217 migration inputs using `sourceFingerprint` in [the checker](../src/scripts/lib/ciCatalogProof.ts). A change requires another review. Updating only the source digest would invalidate the evidence.
* Run the [shared CI replay](../../../docs/qualification/migration-crosswalk-dec18/replay.mjs) on an isolated PostgreSQL 17 database with the PR 827 inputs and `--must-complete`. Check the 144-file stage and verifier controls. On 17.11 the canonical `catalog-3-release.tsv` SHA-256 was `5ddfbfabfe74129d81cad1e03c3611dc85f77702544862c7396b7d72f051dafe` on both the original qualification and a fresh replay. The local harness omits the known MAINTAIN and vector cases where unsupported.
* On that local replay, use [catalog.sql](../../../docs/qualification/migration-crosswalk-dec18/catalog.sql) in full mode with the search path set to public, extensions for the second export. Decode the COPY text fields. The replay section of [the reference](../src/scripts/lib/ciCatalogProof.json) records SHA-256 of the UTF-8 definition field per exact kind and identity. Use the same search path for pg_policies. Sort role names and preserve every predicate string and null. Confirm any new difference by inspecting the underlying DDL.
* Compare managed definitions with an independent empty Supabase project using the checker's platform query. Auth, storage, realtime, extensions and vault matched across both. Storage already had 74 components in the source model. The cron tables and their indexes were traced to pg_cron, and the schema_migrations table and its indexes to Supabase's migration system. Inspect changes in the provider schema before replacing either digest. The names digest uses the JSON serialization of the ordered key array.
* For history, inspect versions `20260907024317`, `20260916193206` and `20260916193211` against the actual highlights and publication objects. Verify the routine access checks, body provenance and the documented [original CI differences](audit-live-unexplained-implementation.md). For 3982 compare the text between the function body delimiters to pg_proc.prosrc and inspect the complete signature, return type, privileges and configuration. Do not generate expected canonical values from the project under test.
* Run `src/test/auditLiveVsCanonical.test.ts` and the guarded live check. Review the independent migration receipt inventory separately. This reference carries neither permission to apply a plan nor evidence of production state.

## Local replay with 4508 and 4509

Two inputs came after the fingerprint above: `4508_notification_shared_allowance.sql` and `4509_retention_task_report.sql`. Without them the fingerprint is still the earlier one, so the baseline and the other 1,217 SQL sources have the same bytes. No approved list holds the two files. They were installed on the CI database on January 2, after this replay. The [record of the upgrade](../../../docs/qualification/retention-upgrade-implementation.md) says what was exercised.

On January 2, 2027 a new PostgreSQL 17.11 shared-history replay without pgvector installed 118, 53 and 146 files in order. The target verifier then stopped on the receipts of 4508 and 4509 and on nothing else. That is the answer it should give for files outside the approval.

The full catalog holds 26,630 facts, 188 of them about the objects of the two files. Without those 188 it gives `5ddfbfabfe74129d81cad1e03c3611dc85f77702544862c7396b7d72f051dafe`, the digest from above. With them it gives `56edf4d7ca7880867be71d61910b495855137ac664f22b76b14f4f012e830261`. Four roles are left out of both numbers (`pgbouncer`, `supabase_read_only_user`, `supabase_realtime_admin`, `supabase_replication_admin`). A test suite had made them on the same server before, and the snapshot taken before the first migration holds them too. The 94 pinned definitions and all 91 policies were read again from that database, with the search path set to public and extensions, and match.

The pins for the managed schemas, the hosted migration history and migration 3982 do not come from this replay. They were not read again and have not changed.
