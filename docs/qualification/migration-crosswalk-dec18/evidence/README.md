# Evidence provenance

## December 31 approval through 4501

The [160-file decision](../dec31-through-4501.md) uses [PostgreSQL 16 results](rollback-local-160.csv) and [PostgreSQL 17 results](pg17/rollback-local-160.csv). The older records below retain their original scope.

## Local comparison of January 1, through 4505

All eight orders ran again on new local servers, PostgreSQL 16.15 and 17.11, with [162 files](../jan01-local-4505.md) in the last batch: the 160 files below and 4466 and 4505. The comparison files in this folder and the two current records of the reversals come from this comparison. No hosted run has confirmed these results, and nobody has approved the two files. The sections below keep the numbers of their own dates.

| Order | Receipts | Final checks, failed / checked | Last apply, failed / checked |
| --- | --- | --- | --- |
| `release` | 1,103 | 1 / 910 | 0 / 41 |
| `pr827` | 954 | 3 / 841 | 0 / 3 |
| `pr827-first` | 1,235 | 1 / 1,005 | 0 / 133 |
| `shared-ci` | 1,235 | 1 / 1,005 | 0 / 133 |
| `release-first` | 1,235 | 5 / 1,005 | 0 / 92 |
| `merged` | 1,235 | 1 / 1,005 | 0 / 132 |
| `shared-ci-4383`, the control | 1,235 | 3 / 1,005 | 0 / 133 |

The table is that of both histories together, on 16. PostgreSQL 17 checks one more on every order and fails as many. Neither new file carries a check of its own, so only the receipts grew. The failures are the known ones of the section below.

- **[overlaps.csv](overlaps.csv) grew from 3,117 to 3,209 rows.** All 92 belong to the two files: 19 objects of 4466 and four of 4505 on each of the four mixed orders, and the orders agree. No other row changed.
- **[verifier.csv](verifier.csv) has a control for each of the 79 files from 4407 on,** and the check noticed each one. The two controls of 4466 and 4505 are new. The other changed lines carry the new range in their text or count more files and functions.
- **[final-checks.csv](final-checks.csv)** changed only in the five lines that count the files of the last apply.
- **[rollback.csv](rollback.csv)** and [the record of 17](pg17/rollback.csv) have one row for each of the 162 pending files and are the same as [the results through 4505](rollback-local-162.csv). The two new reversals ran, left no difference and removed their receipts. The other 160 rows changed only in their position.
- **Every other comparison file came out as it was.** [verify-target.sql](../verify-target.sql) was made again from both versions, with the two files in it, and came out the same.

## Local comparison of January 1, through 4501

All eight orders ran on new local servers, PostgreSQL 16.15 and 17.11, with the migrations through 4501 and PR 827 at `6417cb3cc`. Until then [overlaps.csv](overlaps.csv), [verifier.csv](verifier.csv) and [final-checks.csv](final-checks.csv) still held the comparison through 4472, and [rollback.csv](rollback.csv) the reversals through 4496. No hosted run has confirmed these results, and `shared-ci` is only the name of an order here. The comparison files that this section and the sections below describe are in the history of this repository.

| Order | Receipts | Final checks, failed / checked | Last apply, failed / checked |
| --- | --- | --- | --- |
| `release` | 1,103 | 1 / 910 | 0 / 41 |
| `pr827` | 954 | 3 / 841 | 0 / 3 |
| `pr827-first` | 1,233 | 1 / 1,005 | 0 / 133 |
| `shared-ci` | 1,233 | 1 / 1,005 | 0 / 133 |
| `release-first` | 1,233 | 5 / 1,005 | 0 / 92 |
| `merged` | 1,233 | 1 / 1,005 | 0 / 132 |
| `shared-ci-4383`, the control | 1,233 | 3 / 1,005 | 0 / 133 |

The final checks are those of both histories together, on 16. PostgreSQL 17 checks one more on every order and fails as many. The eighth order, `planner-command`, ran the planner's own command and ended like `merged`.

- **The failures are the known ones.** 3675 meets a synthetic row. On `release-first` 4047 runs after 4399 and opens two media descriptions again. The control with 4383 breaks two retention checks. `pr827` alone misses files of release.
- **[overlaps.csv](overlaps.csv) grew from 2,261 to 3,117 rows.** 868 rows are new, for 217 objects on each of the four mixed orders, and the four orders agree on every one. Twelve rows are gone, for three objects that come back with the same verdict and a longer list of files: `trip_kernel_execute` is now changed by 4473 and 4474 as well, `trail_departure_facts` by 4491 and `rab_decide_booking_change` by 4492. Some of the new rows belong to 4467, 4469, 4470 and 4472, because the earlier file was made with older texts of these.
- **[verifier.csv](verifier.csv) has a control for each of the 77 files from 4407 on,** and the check noticed each one. 31 of them are new. The other changed lines carry the new range in their text or count more files and functions.
- **[final-checks.csv](final-checks.csv)** changed only in the five lines that count the last apply. They have 31 files more and 34 checks more: 35 checks came with the new files, and the first check of 4468 no longer counts, because it is a check before the change and not after it.
- **[rollback.csv](rollback.csv)** and [the record of 17](pg17/rollback.csv) had one row for each of the 160 pending files and were the same as [the results through 4501](rollback-local-160.csv). The nine new reversals ran, left no difference and removed their receipts. The other 151 rows changed only in their position.
- **Every other comparison file came out as it was,** and so did [verify-target.sql](../verify-target.sql).

## December 29 local reversals through 4496

The [approved 151-file list](../dec29-through-4496.md) uses the shared CI order and disposable data. Its reversal records are [rollback-through-4496.csv](rollback-through-4496.csv) on PostgreSQL 16 and [pg17/rollback-through-4496.csv](pg17/rollback-through-4496.csv) on PostgreSQL 17. The prior approvals keep their own records. Production and beta remain on hold.

## December 29 local reversals with 4485

The [previously approved 144-file list](../dec29-with-4485.md) was rehearsed on both engines. Its original results remain in [the 16.15 record](rollback-approved-144.csv) and [the 17.11 record](pg17/rollback-approved-144.csv). The earlier 143-file approval uses the [PostgreSQL 16](rollback-approved-143.csv) and [PostgreSQL 17](pg17/rollback-approved-143.csv) records. No hosted evidence was refreshed.

## December 29 local reversals through 4492

The [qualification](../dec29-through-4492.md) produced [the 143-file record](rollback-approved-143.csv) for PostgreSQL 16.15 and [the corresponding record](pg17/rollback-approved-143.csv) for 17.11. The earlier 136-file list retains its original [16.15](rollback-through-4484.csv) and [17.11](pg17/rollback-through-4484.csv) records. This run used only the shared CI order. The other order comparisons keep their original dates.

## Local comparison on December 28 through 4472

The [combined plan](../dec28-combined.md) adds six migrations. The two clean histories have the same inputs as the comparison at `414209b085`. The five mixed histories were replayed locally on PostgreSQL 17.11. The shared order also ran on PostgreSQL 16.15. A local order named `shared-ci` describes the sequence of files and supplies no hosted CI result.

| PostgreSQL 17 order | Last batch passed | Failures across the ledger with the release list | Failures across the ledger with both lists |
| --- | ---: | ---: | ---: |
| PR 827 first | 99/99 | 1 | 1 |
| Shared CI order | 99/99 | 1 | 1 |
| Release first | 58/58 | 6 | 5 |
| Merged | 98/98 | 1 | 1 |
| Control with 4383 | 99/99 | 3 | 3 |

The existing 3675 check still finds an extra synthetic memory edge. In release-first order, 4047 restores media access after 4399. The isolated 4383 control changes four privileges and breaks the two retention checks. Keep 4383 out of mixed histories. The [comparison](final-checks.csv) retains failed checks. For 3363, 3520 and 3801 it sorts the reported role and column pairs because their aggregation order varies. The comparison retains duplicates, changed permissions and different error messages.

[Overlaps](overlaps.csv) grew from 2,085 to 2,261. All 176 additions come from 4467–4472, with one existing trip function also updated in each of four orders. [Verifier results](verifier.csv) include all 46 follow-up controls. Both PostgreSQL versions passed all 99 last-batch checks after backup restoration and reapplication. Run the verifier against the intended deployment database before drawing conclusions about that database.

[written-orders.csv](written-orders.csv) was recorded again on December 29 with 4474, 4473 and 4471 in both orders, on the `merged` order through 4485 and PostgreSQL 16.15 only. Updates after 4485 were not in that run. The record of December 27, from `shared-ci` and `pr827-first` on 16 and 17 and without 4471, is in the history of this repository. `run-again.csv` still ends at 4462.

## December 21 combined replay through 4406

[Run 50736556022](https://github.com/portava/portava.app/actions/runs/50736556022) at `f607dfe6c` applied 201 release files and 53 PR 827 files on PostgreSQL 16 and 17. The mixed histories, including the planner command, reached 254. The control that also applies 4383 reached 255. The trial commission flag stayed off. The payout probes passed with 4394 on all mixed orders.

The comparison tables and target verifier now include Finance, withdrawal, client permissions, account deletion and delayed notice migrations. The generated target SQL agreed byte for byte on both servers. The version-specific release inventory and indirect table records preserve the two extra relation grants removed on PostgreSQL 16. The updated records describe the tested databases. They do not authorize a deployment.

* Order still matters. Applying 4047 after 4399 restores direct access to two media description columns. Applying 4082 after 4394 restores the older function grant, although the release trigger still blocks its dispatch. Use the approved release order and recheck the actual target.
* The earlier verifier did not recognize the latest receipts and functions. Do not copy those failures into the expected verifier output. Regenerate that evidence after the corrected verifier runs.
* The older full-ledger assertions also need another run with the updated media and private sequence checks. Keep those results separate from the successful application of all files.
* Of the rollback scripts, 78 ran and four stopped. The 4394 guard found a potentially sent payout. Its dependencies prevented reversing 4393, 4392 and 4386. The rehearsal retained 46 receipts and left 1,867 catalog differences on PostgreSQL 16 and 1,865 on 17. The backup restore matched 25,507 and 25,505 catalog facts respectively, 36 populated tables and 1,072 receipts on each version. Repeat after the 4392 dependency guard changes.

### December 21 replay after the verifier update

[Run 50744031519](https://github.com/portava/portava.app/actions/runs/50744031519) at `02ba40a95` supplied the updated final checks and rollback records. Both versions agreed on all 245 final-check rows and the same 125 verifier rows, ignoring row order. The merged tree passed the release and combined whole-ledger checks. Running the older PR 827 assertions alone against the merged tree still produced 43 conflicting checks. The 4383 control still stopped on four restored grants. The four Finance rollback refusals remain visible, including the explicit 4392 dependency refusal. Backup restoration matched 25,507 facts on PostgreSQL 16 and 25,505 on 17, all 36 populated tables and all 1,072 receipts.

One expected result in `verifier.csv` deliberately tightens the hosted result. The original release-first report said REVIEW even though the catalog and final assertions showed that 4047 had restored caption and alternative text access. The new 4399 check stopped on those grants in focused PostgreSQL 16 and 17 tests. It also stopped on anonymous access and missing service updates. The next hosted replay must independently reproduce that STOP and leave the supported orders unchanged.

### Local replay of December 27, through 4462

The CSV files in this folder now come from the eight orders on local PostgreSQL 16.15, and those in `pg17/` from PostgreSQL 17.11, at release `eb05f581e` and PR 827 `6417cb3cc`. The comparison on 17 found no other difference. No hosted run has confirmed them yet. The sections below keep the numbers of their own dates, and the CSV files they describe are in the history of this repository.

| Order | Receipts | Final checks, failed / checked | Last apply, failed / checked |
| --- | --- | --- | --- |
| `release` | 1,103 | 1 / 910 | 0 / 41 |
| `pr827` | 954 | 3 / 841 | 0 / 3 |
| `pr827-first` | 1,196 | 1 / 960 | 0 / 88 |
| `shared-ci` | 1,196 | 1 / 960 | 0 / 88 |
| `release-first` | 1,196 | 5 / 960 | 0 / 47 |
| `merged` | 1,196 | 1 / 960 | 0 / 87 |
| `shared-ci-4383`, the control | 1,196 | 3 / 960 | 0 / 88 |

- The one failure on every order is 3675, which meets a synthetic row. `release-first` fails four more, because 4047 runs after 4399 there and opens two media description columns again. `pr827` alone fails two of release's assertions about files that it does not have.
- `overlaps.csv` grew from 81 to 2,085 rows. `release` ends at 4406, so every object of 4407 and later counts as "changed only in the hybrid". For the new rows all four mixed orders agree.
- `files-release.csv` changed only in the row of 4395, which was revised on purpose after December 21.
- `rollback.csv` has one row for each of the 123 pending files. The record of December 21 is [rollback-through-4406.csv](rollback-through-4406.csv), and the plan of that day is still tested against it.
- [run-again.csv](run-again.csv) comes from [run-again-and-return.mjs](../run-again-and-return.mjs). It is the same for `shared-ci` and `pr827-first` on both versions, apart from one number in the row of 4399: 676 table rights stay closed on 16, as recorded, and 674 on 17. The last three columns name what a rollback leaves in place: what its file had added, what its file had changed or removed, and what the script itself did beyond that. Nine scripts leave something. A list of more than 100 facts is given as counts.
- `written-orders.csv` came from the same runs and was the same in all four. It had every step of the two orders that guides write down.
- [run-again-without-rows-2026-12-27.csv](run-again-without-rows-2026-12-27.csv) is the same script with `--from 4318`, on `shared-ci` without the synthetic rows, on PostgreSQL 16.15. All 121 files went back, 4387 together with 4362. The last row holds what differed after the planner had put 117 files back.

### Earlier local records through 4390

The local replay of December 18 follows [decision D1](#decision-d1-through-4390). It used PostgreSQL 17.11 with a scheduler stand-in, the release migrations through 4390 at `4981b4ecf` with 4383 left out, PR 827 at `6417cb3cc` and reference rows from `047fbd3dc`. Before that decision the same orders ran on PostgreSQL 16.15 with pg_cron, through 4390 and with 4383 included. [compare.mjs](../compare.mjs) and [rehearse-rollback.mjs](../rehearse-rollback.mjs) check the recorded rows. The historical files at the end of the table are separate. [GitHub Actions passed that earlier set](https://github.com/portava/portava.app/actions/runs/50307635779) on PostgreSQL 16 and 17. The set recorded here has not run there yet.

| File | What it holds | Also confirmed on |
| --- | --- | --- |
| `files-release.csv`, `files-pr827.csv`, `overlaps.csv`, `between-orders.csv`, `shared-tables.csv`, `indirect-tables.csv`, `readiness.csv`, `behaviour.csv` | What each file did, and where the two histories meet | PostgreSQL 16.15 locally, without the newest rows of `behaviour.csv`. Through 4384 or 4385 also in GitHub Actions on 16 and 17 |
| `final-checks.csv` | Every migration's final check, run again at the end | PostgreSQL 16.15 locally |
| `rollback.csv` | One row per pending file: did its rollback script run, and what did not come back | PostgreSQL 16.15 locally |
| `proposals.csv`, `data-differences.csv`, `verifier.csv` | What the proposals change, which tables' rows differ, and what the target check prints | PostgreSQL 16.15 through 4390, before D1 |
| `control-4383.csv` | The only facts that running 4383 may change. The control order `shared-ci-4383` has to show exactly these | Both versions, locally, before D1. It was called `proposal-g.csv` then |
| `service-boundary.csv`, `service-dependants.csv` | What the server role can and cannot do on every order, and the code that uses the limited tables (decision D1) | PostgreSQL 17.11 only so far |
| `final-checks-before-successors.csv` | The final checks before release's planner knew PR 827's files. Kept for comparison. Nothing reads it | PostgreSQL 17.11 only |
| `rollback-through-4496.csv`, also in `pg17/` | The rehearsal of December 29 with the 151 files through 4496. The tests of that list read it | PostgreSQL 16.15 and 17.11 locally |
| `rollback-through-4462.csv`, also in `pg17/` | The rehearsal of December 27 and 28 with the 123 files through 4462. The test of the proposal of December 27 reads it | PostgreSQL 16.15 and 17.11 locally |
| `rollback-through-4406.csv`, also in `pg17/` | The rehearsal of December 21. The test of the December 21 plan reads it | GitHub Actions on 16 and 17 |
| `rollback-through-4384.csv` | An older rehearsal, kept for comparison. Nothing reads it | PostgreSQL 16.15 locally |

The comparison captures disagreements. It does not approve deployment. `between-orders.csv` now shows only two tables whose columns stand in a different order. The four service role grants that used to depend on the order are settled by [decision D1](../README.md#decision-d1-the-four-server-permissions).

## Decision D1 through 4390

I ran this on December 18 on local PostgreSQL 17.11 servers. Every order leaves 4383 out, except the control.

| Order | Receipts | Final checks, failed / checked | Last apply, failed / checked | Target check |
| --- | --- | --- | --- | --- |
| `release` | 1,090 | 1 / 869 | 0 / 29 | 0 stop |
| `pr827` | 954 | 2 / 843 | 0 / 3 | 1 stop |
| `pr827-first` | 1,143 | 1 / 873 | 0 / 29 | 1 stop |
| `shared-ci` | 1,143 | 1 / 873 | 0 / 29 | 1 stop |
| `release-first` | 1,143 | 1 / 873 | 0 / 3 | 1 stop |
| `merged` | 1,143 | 1 / 873 | 0 / 28 | 1 stop |
| `shared-ci-4383`, the control | 1,143 | 3 / 873 | 0 / 29 | 5 stop |

- The final checks use both branches' lists of replaced checks. The one failure on every order is 3675, which meets a synthetic row. Checks 4059 and 4075 pass on all four mixed orders. On the control both fail, and no other check does.
- The one stop is the pair of synthetic payouts that the two servers read differently. The other four on the control are the four privileges of D1, and each names proposal A.
- Running 4383 changes exactly the four rows in [control-4383.csv](control-4383.csv), no data row and no other receipt.
- [service-boundary.csv](service-boundary.csv): the server's own paths answer the same with and without the four privileges. Only the four direct accesses differ.
- All 18 drift controls and 12 Roam controls rejected their change on `pr827-first`.
- All 69 rollback scripts ran on `shared-ci` and none refused. 272 facts did not return and 41 receipts stayed. The restored backup matched all 25,504 facts, 36 populated tables and 1,072 receipts. I started it without the real pg_cron library, which this machine does not have.
- The suite results are [in the report](../README.md#release-tests-that-fail-on-a-mixed-database).

## Final checks, behaviour and release suites on mixed databases

These notes describe the files. The numbers in the last two entries belong to the set they name.

- [final-checks.csv](final-checks.csv) comes from [recheck-postconditions.mjs](../recheck-postconditions.mjs) on all seven orders. It ran between 841 and 873 final checks on each order, once with each branch's list of replaced checks and once with both. The database refused none of them. With release's list one check fails on a clean release, because of a fixture row. It is the only one on the mixed databases too, and the control fails two more. For the two clean orders the file names every failing check. For the mixed orders it lists each check that passes on at least one clean order, and two columns say what it does there. A check that fails on both clean orders is left out, so one that fails there for one reason and on a mixed database for another would not show. The columns for the clean orders give only pass or fail, not the message. The `last apply` rows repeat the run that certification makes after an apply, which covers only the files just applied, and name how many checks ran.
- [proposals.csv](proposals.csv) records what each SQL proposal changed on each order, from the transaction that was rolled back afterwards.
- [data-differences.csv](data-differences.csv) records every table whose rows differ between a mixed order and a clean release. Its third column, rows written by a branch and lost, counts versions of rows, so a row changed twice can count twice. The two in `rank_events` are `trail_open` rows that 4055 deletes.
- [verifier.csv](verifier.csv) records the target check's STOP, REVIEW and RESULT lines for the end of every order, for every stage of `shared-ci` and `shared-ci-4383`, and for each controlled change. Times are left out. For the role that cannot read the receipts, the lines about triggers, functions, privileges and readiness are left out too, because they all follow from that.
- [behaviour.csv](behaviour.csv) has rows for allocation, lost disputes, held commission, older servers' notices and push claims, and a payout whose amount changes after its clock has started.
- The release entries in [known-suite-failures.csv](../known-suite-failures.csv) come from release suites run on copies of `shared-ci`, `pr827-first`, the control, and `shared-ci` with proposals C to F. Nothing fails on `release`. The replay's own receipts were removed from the copies first, because one suite checks that it left none behind. The last column holds part of the error each test gave.
- [rollback.csv](rollback.csv) had one row for each of the 70 files on December 18. Apart from the row for 4383, which is gone, it is identical to the one from PostgreSQL 16.15.

## Roam through 4390

This and the next section were recorded on PostgreSQL 16.15 before decision D1, with 4383 still in the chain.

The first release replay exposed an obsolete 4350 assertion after 4390 replaced two delivery functions. The [updated planner](../../../../artifacts/api-server/src/scripts/lib/migrationSqlBlocks.ts) requires the recorded successor and reviewed migration bytes. On the proposal G database all 12 [Roam controls](../check-successors.mjs) rejected changed definitions or grants, alongside 18 existing controls. The target verifier checks six Roam functions.

With writers paused, 70 rollback scripts ran without refusal. All three Roam receipts were removed. The private calendar retained 11 facts, bringing the total differences to 272 with 41 receipts left. Restoring the backup reproduced all 25,507 catalog facts, 36 populated tables and 1,072 receipts. Applying the 71 pending files again reproduced the final catalog byte for byte and all 1,143 ledger rows apart from timestamps.

The clean release passed 867 of 867 release assertions and 29 of 29 last-apply checks. On a disposable copy, `rabPlanWriteDeadline`, `rabQuoteWriteDeadline` and `rentBuddyBookingsWriteBoundary` ran in sequence after integrating `b046bfd1a`. All 62 tests passed without skips. After the historical replay restored the current database, `auth.users`, `rab_lock_active_schedule()` and all 1,090 ledger rows were present.

## Recheck after integrating the mixed history

These final checks used PostgreSQL 16.15 with the reference data from `047fbd3dc`, the release migrations through 4390 and PR 827 at `6417cb3cc`. [The CSV](final-checks.csv) records each branch's failures on its own database. Mixed rows show only failures of checks that passed on at least one single-branch database. A mixed entry of `none` therefore excludes the 3675 failure common to both datasets.

| Replay order | Release list, failed / checked | Last apply, failed / checked |
| --- | --- | --- |
| `release` | 1 / 867 | 0 / 29 |
| `pr827` | 2 / 840 | 0 / 3 |
| `pr827-first` | 3 / 870 | 0 / 29 |
| `shared-ci` | 3 / 870 | 0 / 29 |
| `release-first` | 1 / 870 | 0 / 3 |
| `merged` | 3 / 870 | 0 / 28 |
| `shared-ci-g` | 1 / 870 | 0 / 29 |

PR 827 alone has 73 trip commands where the release expects 74. Its own list detects only the extra legacy relation. The three orders ending with the release grants still fail the 4059 and 4075 access checks. The release-first order and proposal G each leave only the extra relation. All seven last applies had zero failures and zero refusals.

The [18 drift controls](../check-successors.mjs) passed on a disposable PR 827-first database. Each transaction changed one grant or switch, ran the specific assertion that should reject it, rolled back and verified the restored state. The generated target verifier and the rollback CSV matched their checked-in versions. The backup restore matched 25,507 catalog facts, 36 populated tables and 1,072 receipts. No shared database was used.

## Earlier rehearsals

These sections are kept as they were written. Each describes the migration set it names, and its numbers belong to that set.

### First comparison through 4384

The eight comparison CSVs were first derived from [the two PostgreSQL jobs on 0d7dd44cb](https://github.com/portava/portava.app/actions/runs/50268675530). They cover 53 PR 827 files and 183 release files through 4384. The release migration files are identical at f65e455f8. The rollback scripts are different and require their own rehearsal.

Both jobs failed. The recorded CSVs were missing at the time. Their generated comparisons agreed across PostgreSQL 16 and 17 after sorting the per-table writes for migration 4053. Sorting preserves each table name and all three write counts. Replaying the comparator on the full PostgreSQL 16 artifact against the integrated release and PR 827 at 6417cb3cc reproduced all eight CSVs. Removing one row from a temporary copy of between-orders.csv made it exit 1.

The plan-only schema comparison failed separately. Tool version 1.0.10 could not process the function-dependent constraint map_telemetry_events_no_raw_location_check. The PostgreSQL 16 catalogs show the same validated expression in the clean release and all three mixed orders. No plan was produced or applied. The automated plan check remains required.

### Integrated rollback through 4384

The PostgreSQL 16.15 rehearsal for f65e455f8 used the shared CI ordering on an isolated local server. It applied the 118 release files, 53 PR 827 files and 65 remaining release files, with no ledger checksum drift. The input predated the addition of 4385. The [historical rollback table](rollback-through-4384.csv) is kept separate from the required current rollback.csv to avoid using the previous migration set as the new baseline.

Of 65 pending files, 45 rollback scripts ran, 11 refused and 9 had no script. There were 49 receipts left and 324 catalog differences. The only changed CSV field versus the hosted rehearsal was the 4362 receipt, now removed on rollback. Restoring the backup instead matched all 25,505 catalog facts, all 35 populated tables measured and all 1,071 ledger entries. This verifies the disposable restore mechanism only. It does not authorize an operation on shared CI.

### Payment fence at 4385

The independent PostgreSQL 16.15 release replay of 4a73ec0c3 applied all 184 release files. Every one of the previous 183 rows in files-release.csv matched, including the recorded write counts. The final row records 4385 with seven catalog facts added and three changed. The other reports above describe the earlier run through 4384 until the mixed orders complete.

The verifier at 5f6f48c21 checks the new receipt and four payment and review function bodies. On an isolated copy of the release replay it reported zero stops and four reviews for synthetic data affected by PR 827. Renaming the pending-capture function in that copy made verification exit 3 with a missing-function stop. This result covers the release order only.

The local PostgreSQL 16.15 shared CI replay through 4385 applied 118 release files, 53 from PR 827 and another 66 from the release with zero checksum drift. With the dispatchers paused on this disposable copy, the rehearsal from b6756fc15 ran 57 scripts, none refused and nine were absent. The 66 individual outcomes matched the rehearsal JSON. Reverse scripts left 48 receipts and 282 catalog differences. Restoring the backup matched 25,505 catalog facts, 35 populated tables and 1,071 receipts. A shared deployment still requires a verified backup and a separate drain.

### Proposal G, now the rule

Decision D1 adopted this proposal. Its file is called `control-4383.csv` now, and the order `shared-ci-g` has become the normal `shared-ci`. proposal-g.csv was the one file here that was written before its replay ran. It states the expected difference between the `shared-ci` order and the same order finished with proposal G: the four privileges that 4383 grants back, and nothing else. The replay workflow compares its own result with it, and also fails if any data row differs or if 4383 is not recorded as `backfill`.

### Seven-order comparison through 4385

At 13a4015f4, two fresh PostgreSQL 16.15 copies ran the shared CI order with and without 4383. They applied 237 and 236 files respectively. Both used the planner's backfill record for 3974. The backup now contains 1,072 receipts, one more than the earlier rehearsal. All matched on restore, along with the same 25,505 catalog facts and 35 populated tables. Two base and twelve pending synthetic row checks all increased their expected counts.

The [four grant differences](control-4383.csv) were the only changes to the final catalog. All 37 populated tables had identical normalized rows. The order in which the database listed three tables differed, which caused the initial comparison to fail. Comparing by table name and keeping all row occurrences fixed that error. The final ledgers had 1,138 entries each. Only 4383 changed from an applied migration to an explicit backfill. Both verifiers still stopped on the ambiguous synthetic payout.

The comparison used the other five local histories from the earlier 4385 rehearsal. All nine comparison CSVs matched the committed evidence, as did rollback.csv. A separate copy with a duplicate payment party, a missing rank_events table, reordered pending files, the wrong 4383 writer, another changed checksum and a short apply count produced six errors. No shared database or deployment override changed.

### Event admission rollback

On a disposable PostgreSQL 16.15 release replay through 4385, the API package passed all 24 tests in `node --import tsx/esm --test --test-concurrency=1 src/test/db/{eventCapacityCutOffers,eventWaitlistSeatLock}.db.test.ts` with LOCAL_DB_URL defined. These include simultaneous claims, capacity cuts, acceptances, a withdrawn offer and notification delivery claims.

The [round trip](../event-roundtrip.mjs) runs on a new clone of the release plan copy before any constraints are removed. It checks 11 service-only functions, 11 enabled triggers and 21 policies across seven tables with row security enabled. It rolled back 4364, 4359 through 4356, 4337 and 3906, then reapplied all seven in ascending order with runPlan. The full catalog and ledger checksums matched. A synthetic Going RSVP, live offer and attendance record remained unchanged. These checks count policies and compare their definitions. They do not simulate every client or deployed permission.

The [4337 rollback](../../../../db/rollback/2026-12-18-4337-event-admission-rollback.sql) refused a missing writer pause, later event migrations, changed receipt and changed function. Stop admission, attendance and queue writers before setting `SET rumazi.event_writers_paused = 'on'` in the rollback session. Keep them paused until replacement guards are active. The setting records an operator assertion and does not itself stop clients.

The fresh shared CI rehearsal applied 237 files. With 4337 included, 58 scripts ran, none refused and eight were missing. The report shows zero residual facts for both 4337 and 4357. Overall 268 catalog differences and 47 receipts remained. Backup restoration matched 25,505 facts, 35 populated tables and 1,072 receipts. No shared database was changed.

On the same checkout, all 391 API and documentation checks passed with zero skips using `node --import tsx/esm --test --test-concurrency=2 src/test/{docCitations,eventAdmissionAuthority,eventWaitlist*,eventsWaitlist*}.test.ts`. The local rehearsal of prepare-plan-copy.sh restored the function-dependent constraints after the event clone closed. Both the original database and its plan copy returned the original constraint definitions.

On December 27 the same way back and return ran on the whole chain through 4462, now with 4418 as the first to come off: 4418, 4364, 4359 through 4356, 4337 and 3906, then all eight again through the planner. The seat, the live offer, the queue place, the attendance record, the receipts and the full catalog were the same afterwards, and the holder of the offer still got the last seat. 3906 also comes off and goes back alone, with 4337 and the later files in place: they then still refuse a second offer for the last seat. This is kept in `eventAdmissionReturn.db.test.ts`. It is a local rehearsal. No target was changed.

### Memory, postcard and group call recovery

On the PostgreSQL 16.15 release clone through 4385 the [rehearsal](../event-roundtrip.mjs) tested four more migrations before the seven event migrations. Each pause setting records an operator assertion. Stop callers and disable automated applies before setting it. Confirm the two memory signatures were absent before installation. The scripts cannot tell whether an identical function once existed outside the migration ledger.

| Migration | Session setting after stopping traffic | Recovery verified locally |
| --- | --- | --- |
| [4367](../../../../db/rollback/2026-12-18-4367-compass-memory-commit-rollback.sql) | `SET rumazi.memory_callers_paused = 'on'` | Remove only the commit function and its receipt. Reapply 4367 with the planner. |
| [4377](../../../../db/rollback/2026-12-18-4377-memory-public-feed-scoped-rollback.sql) | `SET rumazi.memory_callers_paused = 'on'` | Remove only the scoped feed and its receipt. Reapply 4377 with the planner. An installation that skipped function creation needs review. |
| [4338](../../../../db/rollback/2026-12-18-4338-postcard-shell-receipts-rollback.sql) | `SET rumazi.postcard_writers_paused = 'on'` | Suspend service execution and preserve request tombstones. Use the [resume script](../../../../db/rollback/2026-12-18-4338-postcard-shell-receipts-resume.sql) before restoring callers. |
| [4339](../../../../db/rollback/2026-12-18-4339-group-call-presence-rollback.sql) | `SET rumazi.group_call_writers_paused = 'on'` | Drain live rooms first. Suspend both group operations and preserve joins and membership policy. Use the [resume script](../../../../db/rollback/2026-12-18-4339-group-call-presence-resume.sql) before restoring callers. |

Attempts without a pause, with an absent receipt or with an unexpected anonymous grant failed. The memory scripts also refused absent functions and changes to security mode. The group scripts refused an active room. The postcard tombstone, ended call and participant join ID survived both transitions. The full catalog and ledger checksums matched after each recovery. The separate PostgreSQL 17.11 check used minimal table definitions and disabled function body validation to test the script guards and grant changes. Full hosted replay remains open.


The shared CI simulation used the 5771e157c migration set plus these four rollback scripts. All 62 available scripts ran, with four absent. The two memory functions left zero residual facts. Postcards retained 19 and group calls retained eight by design. Across all migrations, 259 catalog facts differed and 45 applied receipts remained. Backup restoration matched every one of 25,505 catalog facts, 35 populated tables and 1,072 receipts. See rollback.csv for the current results.

### Payout balance at 4386

All seven orders completed on disposable PostgreSQL 16.15 with the migration files in 29d37d3ed. Release alone applied 185 files. The mixed orders applied 238, except the proposed exclusion of 4383 which applied 237. The regenerated verifier includes the payout balance, credit, dispatch and posting function bodies. No shared ledger was changed.

The shared CI simulation applied 67 remaining files. The rollback rehearsal ran 63 scripts and refused none. Four scripts are absent. The 4386 rollback removed its receipt and left zero residual catalog facts on this disposable data. It refuses when qualifying payout history exists. The aggregate still had 259 differences and 45 receipts. The backup restore matched 25,505 facts, 35 populated tables and 1,072 receipts.

The USD fixture now stops two cross-version dispatch probes on a changed balance. A [separate control](../payout-unreserved.sql) ran inside rolled-back transactions on merged, release-first, PR 827-first and the proposed shared CI order without 4383. Both servers can still accept a first claim under the other server's marker. Keep older payout workers stopped. Resolve mixed ownership and reconcile provider evidence before switching.

#### Fare dispute and service grant rollbacks

On the PostgreSQL 16.15 shared CI replay through 4386, 65 of 67 steps ran and none refused. The two missing scripts are 4075 and 4076. The remaining differences fell from 259 to 230 catalog facts and from 45 to 43 receipts. The backup still restored all 25,505 facts, 35 populated tables and 1,072 receipts. A full recovery still requires that backup.

4320 restored the preceding 4285 function and removed the empty dispute table and the 4320 receipt. Seven refusal tests cover an unconfirmed drain, a changed receipt, missing grant, altered function, later owner, linked intent and stored dispute. 4383 preserved prior permissions when all, some or none of the four grants already existed. It refused a missing snapshot, an unconfirmed pause, a missing grant and unrelated permission drift. These probes run in rolled-back transactions on the disposable database.

#### Distribution and contributor stamps

The PostgreSQL 16.15 shared CI rehearsal on the release migration set through 4386 applied 238 files across three stages. All 67 rollback scripts ran. The two new steps left zero catalog differences attributed to them and removed their own receipts. The remaining 227 catalog differences and 41 receipts belong to other steps. Restoring the pre-apply backup matched all 25,505 catalog facts, 35 populated tables and 1,072 migration receipts.

4075 refused an unconfirmed writer pause, missing snapshot, populated distribution table, changed writer permission and changed enum metadata. 4076 refused an unconfirmed pause, missing snapshot, edited tier, earned stamp, award event and stamp progress. A separate transaction retained an earlier bronze tier while removing the new silver and gold tiers. The positive run used empty statistics and no awards on the seeded tiers. Do not delete existing data to satisfy those conditions.

### Notification cutover through 4387

The disposable PostgreSQL 16.15 replay used the migrations in `746b29612`. Release alone applied 186 files. All four mixed orders applied 239 files. In each mixed order both guarded writers returned `duplicate` for the withheld mention and the permitted dispatch returned `created`. See [behaviour.csv](behaviour.csv).

The shared CI simulation had 68 pending migrations. The 67 rollback scripts ran without refusals. The [paired step](rollback.csv) verifies that the 4362 transaction also removed the 4387 receipt. It retained the write gates and resolution history. Across all scripts, 261 catalog differences and 41 receipts remained. The separate backup restore matched all 25,505 catalog facts, 35 populated tables and 1,072 receipts. This rehearsal used synthetic data and does not establish hosted rollback readiness.

### Historical assertions with baseline reference data

On PostgreSQL 16.15, `047fbd3dc` restores 60 stamp definitions and the flag seeds before the default local replay. Through 4043, 617 migrations applied in order, including 2970. The two known local exceptions are 2490 (PostgreSQL 17 privilege) and 3982 (pgvector). Thirteen stamp definitions had the presence marker. The seven replay orders agreed with the recorded comparison and rollback CSVs. The backup restore with reference data matched 25,507 catalog facts, 36 populated tables and 1,072 ledger rows.

For the two release runs below, the stage 4 runner was `recheck-postconditions.mjs` and its local database guard from Claude’s migration crosswalk work, using the release tree for the SQL and amendment planner and `6417cb3cc` for the PR 827 inputs. Both runs applied 186 release files after the common history. This measures postconditions only. It does not certify the hosted ledger or resolve the grant conflict with PR 827.

| Release database | Release list | Last apply | Refused |
| --- | --- | --- | --- |
| Without synthetic rows (`CROSSWALK_FIXTURE=off`) | 867/867 passed | 29/29 passed | 0 |
| With [fixture.sql](../fixture.sql) | 866/867 passed | 29/29 passed | 0 |

The fixture inserts two legacy person relations but only one approved tag. Check 3675 correctly reported the extra relation. No exception was added for the fixture. The focused planner, postcondition, and stamp suites passed 404 tests including negative controls for the retired KYC override, the memory ownership trigger and private SQL helpers.
