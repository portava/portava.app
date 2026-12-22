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
