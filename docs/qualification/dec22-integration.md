# Rumazi integration checks on December 22

Release work through `923c958f3` extends `d046142d6` on PR 832. The checklist still has 57 open items. A successful synthetic test does not close a device, external service or live database requirement.

## Evidence reviewed locally

| Roadmap item | Claude revisions | What passed in the combined checkout | What remains |
| --- | --- | --- | --- |
| 39 | `1e2acedda`, `d8ed63e6a` | Focus return for Passport, Watch, photos and shared user menus. The additional report-sheet change clears a private draft before native dismissal finishes. | Physical VoiceOver and TalkBack traversal, especially rapid dismissal and reopening |
| 41 | `eed89bf76`, `74656801e` | Recursive reporting protection and iPhone bundle filenames in sanitized crash reports | Native release logs, SDK delivery and device breadcrumbs |
| 43 | `56bd5cd29` | Restart, thread cleanup, late replies and account changes in Telegraph | Real process termination and final-write races |
| 52 | `99e99c43a` and its passing predecessors | 62 existing booking tests plus 9 preservation tests passed on disposable PostgreSQL 17 | [Booking changes and unresolved cases](booking-recovery/owner-decisions-20261222.md), including [paired recovery](booking-recovery/paired-recovery-expiry-20261222.md) |
| 56 | `6155a975b` | 53 synthetic Layover tests, including changed outcomes, incompatible output and stale acceptances | Authorized historical cohort, target checks and physical alerts |

The focused mobile runs passed 142 tests in 12 mounted suites and 67 shared user menu tests, plus 11 Node tests for privacy and cache behavior. Both API and mobile typechecks passed. The required database suite registry passed 125 checks. These counts cover different test groups and should not be added to hosted totals.

## Booking release blockers

The tests in `1b61689a8` on the pending branch failed at all 12 intended assertions on the disposable mixed database. The earlier 83-file migration plan does not fix them.

- Three Roam cases cover expired jobs, lost replies on retry and removal followed by restoration of the same coordinator.
- Seven Buddy cases cover unused reservations after consent withdrawal, interrupted or concurrent execution, attestation expiry, revival after reactivation and fresh review.
- Two Buddy checkout cases show that sequential or simultaneous captures can both be recorded.

The [capture rehearsal](../../artifacts/api-server/src/test/db/bookingCaptureRehearsal.db.test.ts) installs [proposed SQL](../../artifacts/api-server/src/test/db/fixtures/bookingCaptureRehearsal.sql) only in an isolated test clone. Five tests passed, including both previously failing capture scenarios. A second provider intent creates a private report and affects zero payment rows. Raising an error on that path would undo the report. Provider reconciliation still needs end-to-end testing, operator resolution, handling of existing duplicates and previously claimed payouts, deployment ordering and rollback proof. The proposal has no migration number. No shared database has this protection.

## Release freeze

Keep item 55 open. Preserve the [shared Trail payment hold](rc-capture-withdrawal/DRAIN.md#release-hold-for-shared-payments-22-december). The [live check on d046142d6](https://github.com/portava/portava.app/actions/runs/51003776545/job/157463698023) refused rollout and reported a backup inventory denial naming `backups_read`. The [disposable replays](https://github.com/portava/portava.app/actions/runs/51003760496) matched all 83 ordered files on both PostgreSQL versions. The restored copies matched 36 populated tables and 1,072 receipts on each. These results cannot establish recovery of the hosted target. Keep all 83 pending until that recovery is demonstrated, the payment changes are integrated, and the revised plan passes on the actual release commit.

## Additional checks through 38e9c49e2

- Item 2 includes the notification repairs from `6924b8251`. The initial local runs passed 257 focused tests, 26 push retry tests and 61 database cases. The scheduler check then identified two time windows that could lose work after a day of downtime. The repair passed the scheduler check, 33 review tests and all 61 cutover tests on PostgreSQL 17, including a simulated three-day outage with 51 older unmatched records. Missing receipts remain unknown. A retry after a lost provider acknowledgement can still duplicate a safety alert under the approved delivery policy. A crash before the notice is written still requires recovery by the caller. Verify external receipts, actual alarms, worker rollout and phones before sign-off.
- Item 44 includes `27fd6658c`. Four mounted suites passed 44 tests covering Story restart and offline recovery. The cases use a simulated keychain. Verify native recording, interruption and real upload independently.
- Item 52 now has 19 passing rehearsal tests across three proposed SQL changes. The [Roam tests](../../artifacts/api-server/src/test/db/bookingRoamExpiryRehearsal.db.test.ts) include expiry after claim, no guessed age for queued jobs, restored permission, retries and committed receipts. The [Buddy tests](../../artifacts/api-server/src/test/db/bookingBuddyReleaseRehearsal.db.test.ts) check immediate release on permission removal, a ten-minute grace period after attestation expiry, interrupted execution, fresh approval and Buddy withdrawal. The expiry test replays the adjusted time stored by the fixture and separately verifies that a changed deadline still conflicts. The five capture tests above complete this total.

The three proposed changes also passed all 19 cases with all three SQL fixtures installed together on each isolated PostgreSQL 17 clone. They still require deadlock and rollout checks, paired recovery and notices, outstanding expiry causes, Finance resolution and migration registration. Keep the installed behavior tests and the 83-file plan unchanged pending that work.


## Finance projections, booking terms and mobile checks

At `fe5d3851a`, the shared schema extractor resolves the four previously opaque Finance selects and the second dispute snapshot. The columns remain covered by the shared store’s migration inventory. The local checks passed 158 tests across five files, including the production schema scan. The hosted schema comparison still needs its own result.

A PostgreSQL 17 run passed 181 tests with zero skips across booking decisions, refund reconciliation, dispute reconciliation and the single payout path. This included the price and currency tests from `fc8d4335f` and both rollout orders for the PR 827 payout path. The processor was simulated.

The focus and timing suites passed 110 component tests in the ordinary renderer. Both compiler checks passed separately with compiler mode enabled. The API and mobile typechecks and all 13 census freshness checks passed. The timing runner now rejects an existing export with differing files. Neither real-device accessibility nor production latency was measured.

## Interrupted deletions and alert recovery

The release through `26a0c7908` includes the changes from `028639461`, `04bbd3b09`, `5b64193dd` and `c3ea92331`. The first database attempt was invalid because local deletion workers lacked the fixture passfile setting and competing tests held the shared test database. After forwarding the existing setting only to local erasure workers and serializing the suites, 641 PostgreSQL tests passed with zero skips across interrupted deletion, account recovery, alert cutover, postcard lifecycle and capture upload.

The alert worker now follows the delivery history past a full page of interim attempts. The K3 test puts 51 pending records before a delivered result. Concurrent early claims keep one worker responsible. An accepted push can still be delivered twice if the worker dies before recording acceptance. A producer interrupted before storing its notice still needs caller recovery.

The changed API suites passed 341 tests, with the remaining offline media SQL test passing separately under PGlite. After the pagination change the two notification suites passed 91 tests. Three mobile suites passed 121 tests. Both typechecks passed. The 153 schema, capability and deletion receipt tests passed separately on the release and the PR 827 rehearsal. These checks use synthetic data. Hosted storage behavior, real devices, the historical Layover cohort and live database convergence remain unverified.
