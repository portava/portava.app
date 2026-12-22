# Shared CI migration evidence, December 18

The [08:20 UTC job for e124fac18](https://github.com/portava/portava.app/actions/runs/50255175040/job/155000768462) verified the sanctioned CI project. The dry run listed 65 pending files. Both the schema audit and the independent shadow grant audit failed. No shared database changes were made during this review.

The [filename comparison](ci-ledger-dec18.csv) preserves the pending order, the five older files with missing claims and the 53 ledger entries absent from this candidate. The hashes identify repository blobs only. The [migration planner](../../scripts/src/apply-migrations.ts) keys on the full filename. Its reported 383 backfilled entries remain unproven.

## Branch history

All 53 extra ledger filenames, numbered 4044 through 4096, occur in [PR 827 at 6417cb3cc](https://github.com/portava/portava.app/tree/6417cb3cceb2af4a8c5bdc19c330153d2cf5c524/artifacts/api-server/src/migrations). None of those source blobs is identical to any migration in e124fac18. The log does not establish their deployed checksums or which branch applied them. Review the definitions and receipts before combining histories. Keep the existing records.

| Prefix | CI ledger entry from the other file set | Pending candidate file |
| --- | --- | --- |
| 4075 | discovery_shadow_event_retention | distribution_stats_classify_enum |
| 4076 | creator_booking_rate_publication | place_contributor_stamp_tiers |

The retired 4365 and 4366 account deletion files are absent from this checkout and the complete extra-filename list returned by this CI run. This narrows the shared CI question only. Check the intended deployment ledger, existing claims and worker state before rollout. Do not restore those files to fill numbering gaps.

## Missing claims and repair

The [188 missing claims](live-drift-dec18.csv) are unchanged from a009d5bf6. Of the 65 pending files, 51 account for 183 claims. Fourteen have no reported missing claim, so object checks alone cannot establish that these files ran. The other five claims come from 2092, 2093, 2920, 3376 and 3486. They repeat the four grants addressed by [4383](../../artifacts/api-server/src/migrations/4383_restore_service_grants.sql).

The [grant repair test](../../artifacts/api-server/src/test/db/serviceGrantRepair.db.test.ts) passed on disposable PostgreSQL 16.15 and 17.11. Each used four synthetic tables with row security enabled and extra grants. All 16 combinations of existing and absent grants were exercised per version. Each case compared the complete privilege sets and row security flags before removal, after repair, after replay, after rollback to the pre-repair savepoint and after transaction rollback.

This test covers transactional restoration in a fixture. For the deployment target, capture the initial grants, confirm the migration ledger and object definitions, verify the exact shadow privileges and append-only triggers, and run both audits again. A committed rollback must preserve any grants that already existed. No production or shared target is certified by these local runs.

## Shared API check at e124fac18

The [API contract check](https://github.com/portava/portava.app/actions/runs/50255175040/job/155002635934) also reports four absent relations (`notification_dispatch_pending`, `post_entity_mentions`, `trip_opportunity_access`, `trip_opportunity_place_access`) and 15 missing columns across ten other tables. The column declarations are in 4319, 4329, 4330, 4333, 4336, 4339, 4341, 4343, 4344 and 4348. Recheck these after ledger reconciliation. Counts from different checks overlap.

For authenticated users the job reports no INSERT columns on post_media and only caption and alt_text for UPDATE. [PR 827 migration 4047](https://github.com/portava/portava.app/blob/6417cb3cceb2af4a8c5bdc19c330153d2cf5c524/artifacts/api-server/src/migrations/4047_post_media_owner_descriptions.sql) is in the extra-filename list. Its UPDATE grant matches the observation. Its INSERT check sets a ceiling and does not require any INSERT grant. The receipt alone cannot establish why all INSERT grants are absent. Both branches still list descriptor writes in their authorization contracts. Reconcile the intended author editing policy, service upload path and direct client compatibility before changing either contract or grants. Do not regrant writes to satisfy this check.

## Release hold for 4383 on mixed histories

The [PostgreSQL 16](https://github.com/portava/portava.app/actions/runs/50261446962/job/155020889239) and [PostgreSQL 17](https://github.com/portava/portava.app/actions/runs/50261446962/job/155020889741) job logs agree on eight conflicting outcomes, four per mixed order. The migration tree acda00a8183ab906fea566e0690ea4f34cedd337 is identical at dbdc76758 and release 6b60c992b. The standalone branches applied 183 and 53 files respectively after their common history. Each mixed replay completed 236. Completion here means that SQL ran. All four prior service-role withdrawals were reversed in both mixed histories. The two comparison CSVs were byte-identical and attribute each reversal to 4383. None of the eight replays reported an altered prior receipt, ambiguous plan or checksum drift. Each initial stage still reported 381 unproven entries.

| PR 827 withdrawal | Direct access restored by 4383 | Intended path in PR 827 |
| --- | --- | --- |
| 4053_trail_audit_minimization.sql | SELECT discovery_admin_audit_events | read_trail_admin_audit and staff assignments |
| 4059_discovery_request_event_retention.sql | SELECT recommendations | recommendations_visible |
| 4075_discovery_shadow_event_retention.sql | SELECT discovery_shadow_serves | discovery_shadow_serves_visible |
| 4076_creator_booking_rate_publication.sql | INSERT creator_rule_versions | manage_creator_booking_rate |

All four filenames occur in the shared CI ledger comparison. Treat their missing direct privileges as an unresolved policy conflict. The earlier grant restoration fixture only establishes what that SQL changes. It cannot authorize restoring these privileges.

The migration CLI now refuses a pending 4383 batch when any of those four exact filenames is present in receipts or the pending set. Dry runs still print the ordered inventory. The offline planner can continue to model both histories. This guard does not detect an unrecorded manual change or repair a target that has already applied 4383. Review target receipts, runtime clients, mediated access paths and approved access contracts before any rollout. Preserve prior receipts and prepare a forward-only reconciliation. No shared database was modified.

The owner settled this on December 18: PR 827's four withdrawals stand. `ORDER_OVERRIDES.json` now leaves 4383 out, and the CLI guard above stays. With 4383 left out that guard can no longer fire, so `releaseHold()` in the same file now holds every pending batch on a database with PR 827's history until someone lifts it on purpose. The commit that lifts it must also update this paragraph. See [the crosswalk](migration-crosswalk-dec18/README.md#decision-d1-the-four-server-permissions).
