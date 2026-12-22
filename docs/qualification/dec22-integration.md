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

## December 22 follow-up through 2a6c33b81

The [six-suite comparison](https://github.com/portava/portava.app/actions/runs/51013637843) passed on `907bc8da0`. Across the three histories, each release job passed 4,272 tests and each PR 827 job passed 26. These counts include repeated tests. The two mixed PR 827 runs used the adjusted fixtures. The comparison predates the revised payment proposal.

The release includes one copy of the identical menu changes from `be2eb21ea` and `f5ef99dc3`. Six mounted suites passed 121 tests. Confirm the title focus and timing of spoken results on physical devices. The account deletion corrections from `563a95ffb` and historical Layover tooling from `dd5986572` passed a combined 207 API tests and 43 mobile admin tests. All 19 engine source digests matched their registered Git revisions. Eleven compatibility adapters still require independent review, and no authorized historical decisions were used. The API typecheck and documentation check passed.

## Revised payment proposal in isolation

The local PostgreSQL 17 rehearsal used the proposed 4395 with SHA-256 `514afd683e13ca7041ee4af65d1ac0a956be46a7225eb79273e43c607371ce77`. This proposal remains outside the published migration plan. The local environment lacks vector and cron support and ran without the hosted fixture.

A logical restore preserved all 1,072 receipts and matched all 15 populated tables checked, including the ledger. Thirteen constraint and four trigger definitions differed in text. A fresh PostgreSQL template clone matched all 25,503 catalog entries and those tables exactly. Neither exercise verifies a hosted backup.

The first local harness omitted the planner's skip receipt for 4383. The verifier stopped as expected. A fresh clone used the planner's skip record and applied the 83 ordered files with matching checksums. The resulting 1,156 receipts include one skip. The verifier returned zero stops and one review for withheld SELECT on ranking_debug_samples. The trial fee flag stayed off. Migration 4395 added 121 catalog facts and changed three. Fresh full PostgreSQL 16 and 17 CI comparisons remain required.

On another disposable clone, the preflight and rollback from `9648108fb` both refused to remove 4395 under 4403. The account deletion check still worked after refusal. Removing 4403 before 4395 and reinstalling in reverse order restored the check. Hosted deployment remains on hold.

## Offline follow-up through 9b726f860

The consolidated booking fixtures passed 38 tests including meeting changes, co-host reconfirmation and rollback. The strict Layover replay checks passed 124 tests across four suites. The API typecheck passed. Calendar values that JavaScript silently normalizes to a different day now fail validation. Neither suite certifies device behavior or a hosted cohort.

The payment proposal is still isolated. Its initial full cancellation run passed 123 tests. The later 4403 guard required changes to the rollback setup. Two focused runs passed 10 and 12 tests after that correction, including checks overlapping the original run. The earlier broader run used the old rollback setup. A fresh full run on a single revision is still required.

The provisional 4409 proposal was tested in isolation after 4407 and 4408. Rollback returned all 25,708 catalog entries to their original definitions, and reinstallation reproduced all 25,718 updated entries. The combined application tests passed 99 unit cases. The first database run exhausted the local lock table during cleanup. A dedicated PostgreSQL 17 instance with 512 locks per transaction completed all seven targeted cases after adding the referral attribution table to the reviewed cascade list. A declined unpaid booking loses its attribution on deletion while the separate referral approval survives. These results do not add 4407–4409 to the 83-file release plan.

## Interrupted replay and payment retest

At `98ecf9318`, all 127 local Layover tests passed. The new cases interrupt the offline runner during report writing and cleanup and check that a previous passing report cannot stand in for an interrupted run. This used synthetic data. Historical adapter acceptance and a real authorized cohort remain open.

The older five-suite payment run completed with 91 passes, 14 failures and six cancellations. Twelve errors named the dependency from 4403 to 4395. All failed and cancelled case names appeared among the subsequent focused passes, including the cases blocked by setup. The focused results overlap the earlier run and cannot certify the combined suite. The new six-suite run uses payment candidate `a8f9ec57f` with the revised 4395 checksum verified against its local ledger.

## Isolated integration checks on December 22

The PostgreSQL 17 run on payment candidate `a8f9ec57f` applied 118 release files, 53 PR 827 files and all 83 pending files. Commission stayed off. The verifier requested review of the withheld SELECT permission on `public.ranking_debug_samples`. The revised 4395 added 121 catalog facts and changed three. Its rollback left 30 differences. The existing release records 89 additions and 23 differences for its earlier SQL.

Restoring the local physical backup reproduced 25,499 catalog facts, 13 populated tables and 1,072 receipts exactly. This diagnostic omitted the full data fixture, pg_cron and vector. That matters because 82 SQL rollbacks ran and none refused, unlike the populated GitHub runs. The diagnostic cannot replace the populated rehearsal or establish recovery on portava-ci. Local PostgreSQL 16 lacked PostGIS for the full schema.

The combined deletion and Story proposal `02b307374` passed all 19 native Story tests on each of PostgreSQL 16 and 17 using synthetic accounts. The five registry entries are applied in the isolated proposal. The deletion inventory was regenerated from the combined source. Migration 4410, device checks and publication of the mobile changes remain outside the release.

The copied-itinerary payment case V6 failed during the full six-suite run and passed in isolation on the same revision. Its failure remains open until the cause is understood.

## Populated follow-up and application checks

The isolated PostgreSQL 17 replay on payment candidate `a8f9ec57f` accepted every fixture and applied 118 release files, 53 PR 827 files and the final 83 in plan order. All 83 checksums matched the candidate manifest. Only 4395 differed from the release SQL. Commission stayed off. The two review results matched the published PostgreSQL 17 fixture in [run 51029659543](https://github.com/portava/portava.app/actions/runs/51029659543). The service role lacks SELECT on ranking debug samples, and the fixture includes one viewer identifier.

The pre-batch physical backup restored all 25,499 catalog facts, 35 populated tables and 1,072 receipts exactly. The additional populated table on GitHub is `cron.job`. Local PostgreSQL lacked pg_cron and vector. SQL rollback ran 78 scripts, handled one paired change and refused 4394, 4393, 4392 and 4386. It left 46 receipts and 1,872 catalog differences. Neither local database establishes hosted recovery.

On a separate clone of that populated replay, candidate `79dba2943` applied 4407 through 4410 through the migration runner. All six Story verification checks and account deletion readiness passed before and after rolling back and reinstalling 4410. All 25,760 catalog entries matched after reinstallation. The Story composer passed 41 restart cases on each of PostgreSQL 16 and 17 against the local API. Physical device checks remain open. These four files remain outside the release batch.

The release passed 132 Layover checks and 144 menu, focus and Buddy checks. A new test reproduced a premature announcement on both platforms when dismissal shortened the delay for a removed row. The longer delay now wins. Physical screen reader verification remains open.

Profile analytics returned zero for a recent impression in a regression test. It now uses the existing creation timestamp, excludes other users and older rows, and still handles missing data. The release passed 67 profile and schema tests. The combined Story and deletion tree passed 149 including capability tests. No application writer for new impression events was identified.

## Co-host notice and payment holds

The [recovery rehearsal](../../artifacts/api-server/src/test/db/fixtures/bookingRoamExpiryRehearsal.sql) advances the checkpoint and starts a deadline for admitted parties after a co-host change. It writes no activity asking them to reconfirm. The [Roam inbox](../../travel-buddy-standalone/app/roam/activity.tsx) has a meeting update label but no co-host change label. The owner decision recorded in the local booking handoff at `d8add76e8` makes this a release blocker. A meeting update alone would misstate what changed.

Before rollout, prove that each affected member can receive and act on the correct request before expiry. Cover additions, removals, repeated changes, late delivery and stale responses. A previous checkpoint must never approve a newer change. Separately, prove that the booker receives a notice when a job closes for review. Check the installed client and a previous client during mixed deployment.

The local payment handoff at `24b6ea4f5` also requires a block on a second payment during an unresolved provider attempt, an auditable resolution of duplicate captures before releasing payouts or replacement holds, and a recorded cancellation cause for full refunds when changed terms are declined, including after the start. These are acceptance criteria. The isolated SQL rehearsal cannot certify provider or refund behavior.

## Mobile timing check

The rehearsal [mobile job](https://github.com/portava/portava.app/actions/runs/51034622941/job/157573994209) failed its zero-skip gate. The two timing suites now check compiler behavior even in ordinary Jest. All 11 tests passed in each of four local configurations (ordinary Jest, compiler off, compiler on, and the Trip Detail opt-out). This verifies the assertions only. Phone performance and a full mobile CI run remain open.

## Rehearsal results for 53adc4736

All four database jobs in [run 51034622941](https://github.com/portava/portava.app/actions/runs/51034622941) passed the baseline restore, chain replay and database suites. The mobile job failed on two skipped checks. The [API job](https://github.com/portava/portava.app/actions/runs/51034622941/job/157573994044) reported six failures covering Safe Return timezone error reporting, the Layover query inventory, the server and two client conversation boundaries, and the original time of a retried help request. This rehearsal cannot establish the state of the hosted database or certify another commit.

The [PostgreSQL 16 payment run on 33281c0fd](https://github.com/portava/portava.app/actions/runs/51036491004) passed its before, after and mixed worker checks. The separate local six-suite run on the proposed 4395 revision still needs investigation of V6. It passed alone and failed in the full run.

For release `b570db444`, local notification checks passed 241 unit tests and database cases K1 through K4. K4 exercised the two-minute cutoff and the history of 201 failed rows before an accepted push. These checks used synthetic recipients and a local sink. An interrupted worker can still retry a safety alert if the provider accepted it before the worker could write the outcome. This follows decision G.

## Booking attempts on the rehearsal branch

The [booking attempt suite](../../artifacts/api-server/src/test/db/bookingCaptureOutcomeProposal.db.test.ts) integrates the synthetic cases from `3e93c5256` with a case for a missing reference while provider cancellation is owed. The first clone demonstrates how a second attempt can be charged before the original provider confirms. The second clone combines the proposed opening rule with the existing capture rehearsal and exercises rollback. The third uses the opening rule alone. A passing reproduction on the first clone documents the outstanding problem in the earlier design.

The [proposed trigger](../../artifacts/api-server/src/test/db/fixtures/bookingCaptureOutcomeProposal.sql) checks only new attempts with zero captured money. A provider capture must still be recorded even if it arrives as a new row. Both new tests failed on the earlier proposal. With the correction the paired rehearsal reports a late duplicate, while the proposal alone retains both payments without providing reconciliation. These fixtures do not enable a hosted payment rule. Provider reconciliation, operator resolution, release ordering and a verified restore remain outstanding.

The [CI inventory request for b570db444](https://github.com/portava/portava.app/actions/runs/51046318618/job/157618215670) again returned HTTP 403 naming `backups_read`. The migration job reported a release hold and no pending file applied. Do not treat a successful disposable replay as proof of a hosted restore.

## Versioned booking replies

The [changed-terms rehearsal](../../artifacts/api-server/src/test/db/bookingMaterialChangePolicy.db.test.ts) combines the timing and Finance revisions through `9873bb28e` with the reply checks at `7aeb62c15`. A reply includes the change ID and step number the traveller saw. The booking lock serializes revisions and answers. An answer for an older step returns `terms_changed`. Repeating a reply for a closed window reads that decision without touching a newer window. A key reused with a different price, initiator, term flag, reference, Buddy agreement, supplied start or response window returns `change_key_conflict`.

The disposable PostgreSQL run passed 30 cases, including three regressions for delayed answers and conflicting keys. All 125 registration tests passed with 62 required database files. Separately, the booking attempt suite passed all 20 cases after extending only the database copy timeout. The original attempt stopped waiting for the first clone after 60 seconds and cancelled four cases.

A late sweep records cancellation at the response deadline. Each revision checks the service start. Moving it earlier can shorten the deadline, and a later revision cannot extend it. The fixture uses the earliest possible start for a local booking time without a supplied instant. The draft requires Buddy agreement before a platform price reduction. That policy remains subject to owner review.

An ordinary traveller cancellation during an imposed change records a decline in the same transaction. The database checks the deadline when processing the cancellation. A window already closed by time counts as expired even before the sweep runs. A traveller-initiated change retains the original cancellation policy. The fixture records the refund basis only.

A sequence of prices uses the latest accepted or applied price. A traveller request needs the Buddy’s agreement. A declined or expired imposed change after the booking started or ended goes to manual review. It cannot automatically establish a full refund.

The [recovery rollback](../../artifacts/api-server/src/test/db/fixtures/bookingRecoveryRollbackProposal.sql) now owns its transaction. All eight local rollback cases passed, including refusal under plain psql while a worker holds a lease and refusal after the co-host function was modified. The paired layer stays installed until the dependent layer is removed.

This rehearsal records the reason and amount basis for a refund. No provider was called. It does not implement payment collection, crediting the traveller, settling partially delivered service, or communicating a deadline. The application must send the version it displayed, show updated terms on a mismatch and collect an explicit new answer. No installed booking flow uses this fixture.
