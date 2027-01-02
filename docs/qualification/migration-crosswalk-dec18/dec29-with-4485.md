# Owner approval and local qualification of the 144-file migration list

**Production and beta remain on hold.** On December 29, 2026, the owner approved the [ordered 144-file migration list](dec29-with-4485.csv) qualified at `133f80dcb6`. Its SHA-256 is `4279c72076706aeb29a6f0bdb3b5046a4b771b64bfa441a8ce1a223109fc3657`.

The [151-file approval](dec29-through-4496.md) supersedes this record. This decision replaced the [143-file approval](dec29-through-4492.md) for the release check. The only addition is the corrected 4485 at position 142, between 4484 and 4491. The approval covers only the exact ordered list. The [deployment proposal](dec29-proposal-with-4485.csv) remains on hold. No push, application of SQL to a target, deployment or beta release is authorized. Live counts remain unread.

## Buddy application decisions

[4485](../../../artifacts/api-server/src/migrations/4485_rab_application_decision.sql) installs `public.rab_decide_application(uuid,jsonb,jsonb)`. Installation changes no application data. The service first reads the application, public page and decision record. On submission the function locks the account, application and existing page in that order, compares the observed state and saves the changes together. A stale decision returns `changed`. If an audit write fails, the application and page writes roll back too.

The server remains responsible for validating the administrator and deciding what to write. The function runs with the caller’s privileges and a fixed search path. It revokes execution from the public and client roles and grants it to the service role. The migration checks column types, unique keys, the function body and execution privileges. It requests a schema reload after the change. An earlier server can continue to use its separate writes, so check the serving versions during any handover.

### Concurrent page creation

The draft at `8c8cd3cc4f` read the page again after checking the decision. When a second session inserted a suspended page after that check, the first session could pick it up and activate it. The qualified version writes only to a page it locked. If there was no page, it tries an insert and returns `changed` when another writer got there first.

The [two-session regression](../../../artifacts/api-server/src/test/db/rentBuddyAdminDecisions.db.test.ts) adds a test-only pause after the comparison in a disposable copy. It checks that the other session’s suspension, city and categories survive, that the application stays pending and that no action is recorded. The same suite covers retries, concurrent reviewers, incomplete earlier decisions, a missing key or column, changed function text and loss of permission.

| Artifact | SHA-256 of the qualified file |
| --- | --- |
| 4485 | `c1e3214061461cce1fe0f4668359964de2ec81ba730176890595fe41df246483` |
| [Rollback](../../../db/rollback/2026-12-29-4485-rab-application-decision-rollback.sql) | `5bddd53aff77118c095fda53afbeb9b65b73479a5d2fee0b205d11b46007069b` |

### Recovery and compatibility

The earlier draft has a different checksum and function body. If that version is found on any target, stop and reconcile its receipt and installed definition before proceeding. The revised guard refuses to overwrite it. The [143 earlier inputs](dec29-through-4492.csv) retain all fields except shifted positions. This includes the original 4467 receipt. November 4490 is outside this qualification.

The 4485 reversal requires the exact revised function body. It removes the function and its own ledger receipt, preserves application, profile and audit rows, and requests a schema reload. Pause decision writers and drain retries first. Confirm that the serving version handles the absent function. The older write sequence can again leave an approval without its page or record. Inspect incomplete decisions before resuming.

## Synthetic rehearsal

Both engines applied 118 earlier release files and 53 PR 827 files in shared CI order. Each took a physical backup before applying all 144 pending migrations. Each kept the 1,072 existing receipts unchanged, added a backfill marker for the withheld 4383 and left trial commission off. The 1,217 final ledger entries include that marker. PostgreSQL 16.15 skipped baseline 2490 because MAINTAIN was unavailable. Both it and 17.11 skipped baseline 3982 because vector was unavailable.

The [143 rollback scripts](dec29-rollback-with-4485.sha256) include the shared 4362 and 4387 reversal. The [16.15](evidence/rollback-approved-144.csv) and [17.11](evidence/pg17/rollback-approved-144.csv) records begin with 4492, 4491, 4485 and 4484. Reversing 4485 left zero changed catalog facts and removed its receipt. In each rehearsal 139 scripts ran, four older scripts refused and eight receipts remained. The prior refusals still concern 4394, 4393, 4392 and 4386. Reversing SQL alone left 1,964 differences on 16.15 and 1,962 on 17.11.

[Restoring the backup and reapplying](dec29-with-4485-rehearsal.jsonl) reproduced the receipts, 36 populated tables and 26,442 catalog facts. The independent read-only comparison found zero differences in 3,275 facts across 560 objects on each restored database. The [61 controls](dec29-controls-with-4485.json) included hiding the new function. Each verifier detected the missing object and returned to its earlier result after restoration. Two review items for synthetic ranking debug access and a sample naming a viewer remain.

## Repeat the local checks

From the repository root, run the following commands with Node 24 and Python 3.

```sh
x=docs/qualification/migration-crosswalk-dec18
node --test "$x"/verify-qualification-plan.test.mjs "$x"/verify-release-plan.test.mjs "$x"/propose-plan.test.mjs
python3 -B docs/qualification/reliability-dec28/preflight.py
```

These commands now check the [151-file approval](dec29-through-4496.md) and preserve the 144-file list as history. The approval check rejects the prior list, a modified list and the deployment proposal. Hosted checks, current target inventory, a tested target backup and a separate release decision remain outstanding.
