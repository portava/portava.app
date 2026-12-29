# Local migration qualification through 4492

**Production and beta remain on hold.** On December 29, 2026, the owner approved the [ordered 143-file migration list](dec29-through-4492.csv) through 4492, as qualified at `35d4c0fde4`. Its SHA-256 is `06e80b26d15cf2e4e4a790a6f9f94fd61895c0c03c320b27cab2449f89a779ca`.

This decision expands the [December 28 list](dec28-through-4484.csv) by 4476, 4477, 4480, 4482, 4483, 4491 and 4492 in the order selected by the planner at `d82fc9018d`. Approval covers only the exact ordered file list. The [deployment proposal](dec29-proposal-4492.csv) stays on hold. No push, deployment, live database change or beta release is authorized. All live counts remain unread.

The previously approved files retain their order relative to one another, checksums, transaction shapes and rollback results. The numbers 4491 and 4492 belong to this local integration. Recheck names, order and receipts if another branch allocates either number. Preserve the original 4467 migration and receipt.

## Review of the seven changes

| Migration | Behavior and recovery limits |
| --- | --- |
| 4476 · Telegraph | Repeated forwards and group creation use request IDs. Group repair assigns a host where needed. Reversal keeps the assigned hosts and forward IDs but drops `formation_request_id`. Drain group creation retries first or the same request can create a second group. |
| 4477 · Layover | Serializes starts, stops and disruption updates. Safe Return can keep several timer links per layover. Reversal refuses when any layover has more than one link. Preserve that history and check older readers before switching writers. |
| 4480 · Meetups | Refuses positive responses to a cancelled meetup. Private plan items can share a source across makers. Allow a quiet window for the index rebuild. If the old unique index would conflict, reversal preserves the items and the new index, warns and removes the shared-item guard. Concurrent shared additions then need protection. |
| 4482 · City restrictions | Locks the table against writers, keeps the newest row for each city and category, breaks ties by more restrictions then ID, and enforces `UNIQUE NULLS NOT DISTINCT`. Review the duplicates and preserve a backup first. Restoring the old constraint cannot recover deleted rows. |
| 4483 · Tips | The service records operation IDs with each increment. Reversal drops `applied_operations` and keeps totals. Drain retries and reconcile outstanding operations first. A delayed repeat can increment the total again even after reinstalling the migration. |
| 4491 · Confirmed payments | Checks the approved service amount against the reservation. A coordinated charge may add tax only. Departure checks the service allocation separately from gross capture and refunds and excludes supplements. Reversal restores guards that can refuse taxed payments after confirmation. Preserve payment history and drain attempts first. |
| 4492 · Booking changes | Applies after the original 4467. Validates the installed functions and privileges, rejects mixed versions and protects a price already being paid. Updates cash or in-app amounts on future decisions. Close price changes first and reverse 4492 before 4467. Accepted prices and existing payments stay in place. |

## Rehearsal

Both local servers used synthetic data and the `shared-ci` order. Each applied 118 release files followed by 53 PR 827 files, took a physical backup and then applied 143 pending migrations. Each withheld 4383 and kept trial commission off. The local baseline skipped 3982 on both versions because vector was unavailable and skipped 2490 on PostgreSQL 16 because it lacks MAINTAIN.

The seven new reversals ran in reverse dependency order on both servers. Each removed its receipt and left zero differences in the catalog facts it touched. Across the full batch, 138 scripts ran and four refused. SQL reversal alone left 1,964 catalog differences on PostgreSQL 16.15 and 1,962 on 17.11.

The [backup and reapply results](dec29-through-4492-rehearsal.jsonl) show zero differences. Each backup restored all 36 populated tables and 1,072 receipts. Reapplying all 143 files reproduced the data, receipts and 26,439 catalog facts from the first run. The independent read-only comparison checked 3,258 facts across 557 objects on each restored server.

Both engines detected all 60 deliberate changes for migrations from 4407 onward. The [verifier controls](dec29-controls-4492.json) show the exact findings for each of the seven additions. Both versions also exercised the existing receipt, grant, role and feature controls. The verifier returned to its original verdict after the changes were undone. The two synthetic reviews concern ranking debug access and a debug sample that names a viewer.

Use a tested backup for recovery. The [142 rollback hashes](dec29-rollback-4492.sha256) cover 143 files because 4362 also reverses 4387. The [PostgreSQL 16](evidence/rollback.csv) and [PostgreSQL 17](evidence/pg17/rollback.csv) results show that 4394 refused for a possibly sent payout and 4393, 4392 and 4386 refused behind it. Eight receipts remained, including four for suspended features. A successful rollback of the seven additions on synthetic rows cannot undo lost data on a populated target.

## Repeat the offline checks

From the repository root, run the following commands with Node 24 and Python 3.

```sh
x=docs/qualification/migration-crosswalk-dec18
node --test "$x"/verify-qualification-plan.test.mjs "$x"/verify-release-plan.test.mjs "$x"/propose-plan.test.mjs
python3 -B docs/qualification/reliability-dec28/preflight.py
```

The qualification check compares the files and both recorded rehearsals. The approval check independently verifies the December 29 digest and rejects the earlier 136-file list, a changed list or a deployment proposal. A recorded replay checks both after saving restore evidence. This local review provides no hosted CI result, live inventory, authorization to apply SQL or release approval.
