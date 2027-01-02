# Owner approval of the 151-file migration list through 4496

**Production and beta remain on hold.** On December 29, 2026, the owner approved the [ordered 151-file migration list](dec29-through-4496.csv) qualified at `0d603d75c0`. Its SHA-256 is `6a6ca3966ef599cffe68c7371832f623dd70b194c13fa4993593105ece0f244c`.

This decision supersedes the [144-file approval](dec29-with-4485.md) for the file check. The seven additions are the six files from `41b239e5ff` and the stamp permissions correction. The approval covers these exact files in this order. The [deployment proposal](dec29-proposal-4496.csv) remains on hold. No push, target migration, deployment or beta release is authorized.

The approval check and the qualification check each verify the list against a separate digest. Before the decision, the saved PostgreSQL 16.15 and 17.11 rehearsals passed qualification and failed approval at 151 files against 144. Both now pass the file checks. This rerun used the recorded local rehearsals and read no hosted inventory.

## Order and compatibility

The [source map](dec29-stamp-discovery-sources.csv) gives the original names, new names, SHA-256 values and owners of conflicting numbers. All seven SQL bodies are unchanged. The approved list preserves the order and contents of all 144 previous entries. Only position numbers shift. The Buddy decision migration 4485 now sits at position 145.

| Original | Candidate | Review |
| --- | --- | --- |
| 4463 | 4463 | Each earned stamp owns one optional style. The invoker function locks the award, checks ownership and rejects stale saves. A reset keeps its revision. Removing the award deletes the style. |
| 4464 | 4464 | The constraint allows print editions, bounded inscriptions and dates. It validates existing styles. Check for invalid older rows before attempting a change. |
| 4465 | 4465 | The companion removes extra default service grants, including MAINTAIN on PostgreSQL 17. It rejects inherited excess privileges. Enable stamp writes only after all three migrations and their effective permissions are verified. |
| 4467 | 4493 | Adds a partial index for behavioral observations. Excludes impressions and analytics. |
| 4468 | 4494 | Serializes competing service calls for the current five-minute bucket. The advisory lock key remains 4468 so overlapping scheduler versions coordinate. Direct and historical rebuilds still work. |
| 4469 | 4495 | Adds an item and time index for Discovery events, excluding analytics. |
| 4470 | 4496 | Reduces repeated window scans and checks unmerged places against the expected visibility rule. Changed rules use the original visibility function. Protected locations and withheld places remain excluded. |

Use the exact filename and digest when comparing receipts. Matching proven stamp receipts skip in order. A mismatch or backfilled receipt needs review. The earlier Discovery names are distinct from the four existing 4467–4470 migrations. A receipt under an earlier Discovery name appears as an orphan and the new name remains pending. Stop and reconcile both the receipt and the installed object before any replay. Never infer equivalence from a number or create a replacement receipt to silence a warning.

Both index builds can block writers. Each limits lock acquisition to 250 ms and execution to four seconds. Check available time and load before any future application. An existing index name alone does not prove its definition. Inspect definitions and validity even when an index build reports that the name exists. The scheduler and query changes each use a 500 ms lock timeout. The local fixtures do not measure hosted build times.

## Recovery

Pause writers and drain retries before reversing. For the 151-file list, start with 4496, 4495, 4494 and 4493, then follow the [earlier rollback sequence](README.md#what-stops-a-rollback-on-a-database-in-use). After 4467, insert 4465, 4464 and 4463 before continuing to 4462. Check the [rollback hashes](dec29-rollback-4496.sha256) and actual receipts first. Never reverse a pre-existing receipt as part of backing out a newer deployment.

The new scripts require an explicit pause acknowledgement for the affected writers and verify their own receipts. Discovery reversal checks the installed definitions, restores the previous functions and removes only the two new indexes. Stamp reversal refuses any saved style or reset revision. Keep the schema and receipts if styles exist. Reversing 4465 retires its receipt without widening grants. Reversing 4464 restores the earlier constraint. Only 4463 removes the empty table and its save function.

The older reversals 4386, 4392, 4393 and 4394 still refuse. Migration 4362 shares a reversal with 4387. Keep a verified pre-change backup and a recovery window. The scripts alone cannot return the full database to its starting state.

## Local evidence

The PostgreSQL 16.15 and 17.11 rehearsals used disposable databases and the shared CI order. They applied 118 release files, 53 from PR 827 and the 151 approved files. The merged PostgreSQL 17 run independently regenerated the [receipt verifier](verify-target.sql). The [catalog check](verify-target-catalog.sql) matched 3,441 facts on 589 objects. Both engines detected all 68 [follow-up controls](dec29-controls-4496.json) and returned to zero stops and two reviews. The synthetic reviews cover service access to ranking debug samples and one sample that still names a viewer.

On each engine, 146 reversal scripts ran and four refused. Eight receipts remained. All seven new reversals removed their own receipts with zero residual catalog differences. The stamp pause is scoped to those three scripts so the four older refusal locations stay reproducible. The [restore results](dec29-through-4496-rehearsal.jsonl) compare the backup with 36 populated tables and 1,072 receipts. Reapplying all 151 files matched 26,460 catalog facts on each engine, with identical table contents and receipt identities. The [original PostgreSQL 16](evidence/rollback-approved-144.csv) and [PostgreSQL 17](evidence/pg17/rollback-approved-144.csv) rollback evidence remains available for the approved list.

The permission checks exercise client grants, service updates, column references and the version-specific MAINTAIN restriction. The deletion test verifies that removing one account erases its stamp inscription while preserving a second account’s stamp. The Discovery tests cover concurrent scheduler commits and rollbacks, previous buckets, policy fallback, protected places and window results.

The local baseline lacked the vector extension for 3982. PostgreSQL 16 also skipped the PostgreSQL 17 privilege in 2490. Migration 4383 stayed withheld and trial commission stayed off. These checks do not establish hosted permissions, contents, rollback capacity or release readiness.

## Repeat the offline checks

Run from the repository root with Node.js 24 and Python 3.

```sh
x=docs/qualification/migration-crosswalk-dec18
node --test "$x"/verify-release-plan.test.mjs "$x"/verify-qualification-plan.test.mjs "$x"/propose-plan.test.mjs
python3 -B docs/qualification/reliability-dec28/preflight.py
```

The expected preflight has 151 approved migrations, 150 rollback scripts and no qualification-only files. Both the backup requirement and the release hold remain in force.
