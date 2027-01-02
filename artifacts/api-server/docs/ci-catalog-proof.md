# Inverse audit of portava-ci

The 29 December 2026 check compares a PostgreSQL 17 project with the ordered [151-file qualification](../../../docs/qualification/migration-crosswalk-dec18/dec29-through-4496.csv). It attributes existing objects. It cannot show that every planned migration ran. The independent forward audit, target verifier, backup and release hold remain necessary.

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

* Start with the approved file list digest `6a6ca3966ef599cffe68c7371832f623dd70b194c13fa4993593105ece0f244c`. Compare the baseline and all 1,224 migration inputs using `sourceFingerprint` in [the checker](../src/scripts/lib/ciCatalogProof.ts). A change requires another review. Updating only the source digest would invalidate the evidence.
* Run the [shared CI replay](../../../docs/qualification/migration-crosswalk-dec18/replay.mjs) on an isolated PostgreSQL 17 database with the PR 827 inputs and `--must-complete`. Check the 151-file stage and verifier controls. On 17.11 the canonical `catalog-3-release.tsv` SHA-256 was `e5d1fa3029540799b9dcdabd12f07731d9ec7504fb796d4491716d4ff28325e5` on both the original qualification and a fresh replay. The local harness omits the known MAINTAIN and vector cases where unsupported.
* On that local replay, use [catalog.sql](../../../docs/qualification/migration-crosswalk-dec18/catalog.sql) in full mode with the search path set to public, extensions for the second export. Decode the COPY text fields. The replay section of [the reference](../src/scripts/lib/ciCatalogProof.json) records SHA-256 of the UTF-8 definition field per exact kind and identity. Use the same search path for pg_policies. Sort role names and preserve every predicate string and null. Confirm any new difference by inspecting the underlying DDL.
* Compare managed definitions with an independent empty Supabase project using the checker's platform query. Auth, storage, realtime, extensions and vault matched across both. Storage already had 74 components in the source model. The cron tables and their indexes were traced to pg_cron, and the schema_migrations table and its indexes to Supabase's migration system. Inspect changes in the provider schema before replacing either digest. The names digest uses the JSON serialization of the ordered key array.
* For history, inspect versions `20260907024317`, `20260916193206` and `20260916193211` against the actual highlights and publication objects. Verify the routine access checks, body provenance and the documented [original CI differences](audit-live-unexplained-implementation.md). For 3982 compare the text between the function body delimiters to pg_proc.prosrc and inspect the complete signature, return type, privileges and configuration. Do not generate expected canonical values from the project under test.
* Run `src/test/auditLiveVsCanonical.test.ts` and the guarded live check. Review the independent migration receipt inventory separately. This reference carries neither permission to apply a plan nor evidence of production state.

## Local replay with the nine additional files

The approved 151 and the hosted receipts above are unchanged. The additional inputs in the [local proposal](../../../docs/qualification/migration-crosswalk-dec18/dec29-proposal-4501.csv) remain held.
The candidate fingerprint covers the baseline and all 1,233 SQL sources. Its PostgreSQL 17 shared-history replay installed 118, 53 and 160 files in order.
The full catalog digest was `ee2386f51fe291f89d6bd352970267b40cf445d9f9236c249ba36408c1a0e0f1`. A second export with the search path set to public and extensions produced `9de71f0e60a336c42dd060e08c6a01e33fe77a4f772fdade69d381d0849577ef`.
The 94 pinned definition hashes and all 91 policies matched, including predicate text and role sets. Both snapshots used the identical catalog state. The prior reference is available on the approved branch.
These local checks confer no permission to install the additional files on a hosted target.

## Local replay with 4466 and 4505

Two inputs came after the fingerprint above: `4466_discovery_osm_catalog.sql` and `4505_safe_return_cancel_deadline.sql`. The baseline and the other 1,233 SQL sources have the same bytes. Nobody has approved the two files. Since January 2 they are [held outside the chain](../../../docs/qualification/migration-crosswalk-dec18/held/README.md), and the fingerprint above applies again. The [local rehearsal](../../../docs/qualification/migration-crosswalk-dec18/held/jan01-local-4505.md) says what was exercised.
That day the fingerprint covered the baseline and all 1,235 SQL sources. A PostgreSQL 17.11 shared-history replay installed 118, 53 and 162 files in order.
The full catalog digest was `36917c2e691a88580a3c3774799806fa816c25c2ba08ffa453185fe847de6015`. The second export, with the search path set to public and extensions, produced `62e39b4e0c91eef12b7f4b8956a20062884d86b85f6c148b8fa45704b4551ec5`.
Both exports hold 26,503 facts, 24 of them about the objects of the two files. Without those 24, each export is the earlier one byte for byte and gives the digest from above. The 94 pinned definition hashes and all 91 policies matched again, each compared with the new export.
The pins for the managed schemas, the hosted migration history and migration 3982 do not come from this replay. They were not read again and have not changed.

An independent comparison on the combined branch reproduced both catalog digests.
The earlier 160-file verifier stopped on both additional receipts, as expected.
The updated catalog comparison recognizes the proposed files separately from approval.
A matching catalog grants no permission to apply migrations or release.
