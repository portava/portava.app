# Migration crosswalk: PR 827 and PR 832, December 18

**Production and beta held.** The owner approved the [ordered 160-file list](dec29-local-4501.csv) through 4501. See [the December 31 decision](dec31-through-4501.md) and [rollback order](#what-stops-a-rollback-on-a-database-in-use).

The [December 29 rehearsal](dec29-local-4501.md) records the proposal before approval. Every target still requires a fresh inventory, recovery evidence and a separate decision.

**Two files came later and have no approval:** 4466 and 4505. The [January 1 rehearsal](jan01-local-4505.md) covers the 160 files together with these two.

Roadmap 36 and 387. This compares the 53 migrations that exist only in PR 827 (`6417cb3cc`, files 4044 to 4096) with the 189 that exist only in the release branch (`9d4f743c2`, files 4075, 4076 and 4200 to 4390). Both trees share the same 901 migrations through 4043. On December 18 the owner decided D1: PR 827's limits on four server permissions stay. `ORDER_OVERRIDES.json` therefore leaves release 4383 out, so 188 of the 189 files run.

Replays use disposable PostgreSQL clusters and synthetic rows, locally and in GitHub Actions. The runs table distinguishes the tested revisions. Those replays did not access a shared or production database. The SQL under `proposals/` is not a migration, claims no number and has been applied to nothing. Release migration 4387 has since adopted proposal C.

## Shared CI preflight on December 21

The [ordered plan](dec21-plan.csv) matched all 83 entries in the [GitHub dry run](https://github.com/portava/portava.app/actions/runs/50879523657) at `ab3193a9d` and the disposable replay. Each SHA-256 matched the release file and the verifier on December 21. [4395 has changed since](#approved-file-list-and-release-hold). The last two numeric columns count catalog facts that failed to return in the rollback rehearsal, separately for PostgreSQL 16 and 17. Do not sum these overlapping counts. Run the planner again before scheduling work.

The separate read-only check of `portava-ci` returned **STOP**. All 53 PR 827 receipts and 118 early release receipts matched. Of 84 later receipts absent, 83 files are pending and 4383 remains excluded. Twenty applicable row counts were zero. The disputed-payment evidence check lacked its prerequisite and must run again after application. The single review concerned ranking debug samples. Keep the restricted grant unchanged.

The four STOP findings are exact function body differences. Compared with the replay after PR 827, the shared CI erasure function lacks 14 comment lines and the Memory kernel has a space on 35 empty lines. Two readiness functions pin the resulting definitions. Both returned true. The [disposable rehearsal](rehearse-memory-definitions.mjs) reconstructs those four definitions from the replay, compares every full SHA-256 with the observed definition, verifies readiness and restores the originals inside a transaction that rolls back. It never changes the target or the verifier. Reconcile the differences on an isolated restored copy and repeat the verifier before approving any target change.

## Replay of December 27, through 4462

All eight orders ran again on local PostgreSQL 16.15 and 17.11 servers, both with pg_cron, from release `eb05f581e` (files through 4462) and PR 827 at `6417cb3cc`. GitHub Actions has not run this set. Everything under "Result" and in the older sections keeps the numbers of its own date.

- **Every order finishes.** `shared-ci` applied 118 early release files, PR 827's 53 and the 123 that are pending there. `pr827-first` applied 53 and 241. `merged`, `release-first` and the planner's own command also end at 294 files. `release` ends at 4406 with 201, because 4407 needs PR 827's tables.
- **Files 4407 to 4462 install the same way in every order with both histories.** The four mixed databases differ from each other only in what [between-orders.csv](evidence/between-orders.csv) already listed on December 21.
- **A second run by hand is safe for all but one file.** 4263 and the 49 files from 4395 on ran a second time on a copy of `shared-ci` and of `pr827-first`: 21 ran and 29 refused, and a refusal left nothing behind. 4406 is the exception. It puts back its own `rab_show_followup`, which fires on every change of a follow-up, after 4419 had limited it to `next_update`. The planner never runs a recorded file again. Do not run 4406 by hand once 4419 is installed. Of the older pending files, 4347, 4362, 4369, 4370, 4372 and 4387 put back an earlier version of a function in the same way. [run-again.csv](evidence/run-again.csv) has the answer for 4263 and the files from 4395 on. [The table of the run without synthetic rows](evidence/run-again-without-rows-2026-12-27.csv) has it for every pending file from 4318 on.
- **On this replay the rollbacks from 4462 down to 4395 all ran, newest first,** and the planner then put the 49 files back to the same catalog, rows and receipts. The replay holds none of the rows that make them refuse. A database in use will: [this table](#what-stops-a-rollback-on-a-database-in-use) lists them. Nine scripts [leave something in place](#what-a-rollback-leaves-in-place).
- **Two guides ask for another order, and both ran.** (Both now start above 4440 with 4474, 4473 and 4471: [the present record](#the-two-written-orders-with-4471-december-28).) [DRAIN.md](../rc-capture-withdrawal/DRAIN.md) takes back 4411, 4403, 4441, 4440 and then 4395. The [guide for trip invitations](../trip-invitations/README.md) takes back 4443 to 4440, runs `2026-12-27-4440-return-to-previous-server.sql` and goes on with 4427 and 4329 to 4325, since December 29 with one more script for the trip chat before 4325. Each ran on a copy with every other file still installed, and the planner then put the files back. After the second, one thing differed: the column order of `message_thread_members`, because 4329 drops a column and adds it again. [written-orders.csv](evidence/written-orders.csv) has every step.
- **The whole set still has no SQL rollback.** The replay [stops at 4394](#rollback), and a database in use can stop at many scripts before that. 4394 differs from most of them: once a payout was sent, nothing clears its refusal. The backup restore was exact, and applying all 123 files to the restored copy ended exactly where the first apply had.
- **Certification after an apply would have failed, and is repaired.** Eight files (4405, 4407, 4418, 4427, 4450, 4451, 4455 and 4462) open with a guard that refuses a second apply. `certify:migrations` runs a file's checks again after the apply, and those guards then fail although nothing is wrong. The files are locked by their checksums, so [the certification planner](../../../artifacts/api-server/src/scripts/lib/migrationSqlBlocks.ts) now asks each guard the other way round: what it refused to find must be there. All 88 checks of the last apply pass. The number of Trips commands is also counted as it is without 4440, for the order that ends at 4406.
- **Money and trip suites.** On `shared-ci` and `pr827-first`, without the synthetic rows, 21 database suites passed all 740 tests on PostgreSQL 16.15: seven for the present 4395, disputes, refunds and credits, one for 4460, eight for 4440 to 4443, and five for rollback order, Roam's rollout, the Trail drain, the release contracts and the second target check. None of them has an entry in [known-suite-failures.csv](known-suite-failures.csv).
- **All 400 release suites, on both mixed histories.** That was the first part. On December 28 every release suite ran on both, and [no test failed](#every-release-suite-on-both-mixed-histories-december-28).
- **The six suites that only PR 827 still has.** Of its eleven, five are in this tree now. `discoveryOsmBookmark`, `discoveryRequestEventClock`, `memoryRelationTagVisibility`, `mentionNotificationConsent`, `tagMentionTokenBinding` and `verifiedTourUse` are not, so `run-suites.sh` still runs them. On PR 827 alone all 18 tests pass. On `shared-ci` and on `pr827-first`, through 4462, 14 pass and four fail:
  - `verifiedTourUse` fails with the listed error of N6.
  - The two tests of `memoryRelationTagVisibility` and the one of `mentionNotificationConsent` read `memory_relations` and `notifications` as a signed-in client. 4399 closed those tables to clients on purpose, so PostgreSQL refuses. The product is right and the fixtures are older than that rule. The three are **not** in the list, and an unchanged run stays red for them.
  - With [the reviewed fixtures for mixed histories](candidate.md), which the workflow uses with `candidate=true`, all 18 pass on both orders. They ask the consent rules themselves and first check that the tables are closed.
  - The entries for PR 827's copy of `creatorBookingRates` are gone from the list. That suite is in this tree now, with separate booking dates, and passes on both orders.

### Every release suite on both mixed histories, December 28

Run on one Mac with PostgreSQL 16.15, pg_cron and PostgREST 16.6, from release `dc570f4db` (files through 4462) and PR 827 at `6417cb3cc`. `run-suites.sh` replayed each order without the synthetic rows, gave each file a fresh copy of that database and ran three files at a time. GitHub Actions has not run this set.

| Suites | Order | Files applied | Suite files | Tests passed | Failed, skipped or todo |
| --- | --- | --- | --- | --- | --- |
| release | `shared-ci` | 118, 53, then 123 | 400 | 7,428 | 0 |
| release | `pr827-first` | 53, then 241 | 400 | 7,428 | 0 |
| release | `merged`, the control | 294 | 400 | 7,428 | 0, after one repeat described below |
| PR 827 | `pr827`, the control | 53 | 6 | 18 | 0 |
| PR 827, reviewed fixtures | `shared-ci` | 118, 53, then 123 | 6 | 18 | 0 |
| PR 827, reviewed fixtures | `pr827-first` | 53, then 241 | 6 | 18 | 0 |

`compare-suites.mjs --control merged`, with the rules of `candidate=true` and so without the list of known failures, reports no finding: the same tests ran and passed on all three release orders. [The mixed-state check](candidate-state.sql) passed before the suites on both mixed orders. No migration and no server code needed a change for a mixed history, and no release fixture assumed the clean one. [known-suite-failures.csv](known-suite-failures.csv) is unchanged.

Two results needed a second look, and neither came from a migration order:

- **`discoveryAudience.http` was judged as missing on `shared-ci`** although its 24 tests passed. It defines them in another module, and Node reports that module's name. The reporter now names the suite that was started. I repeated this one file on a new copy of the same replay. The two later orders ran with the corrected reporter.
- **`accountDeletionInterruption` failed once on the control**, after all 242 of its tests had passed. Its last block dropped its database when its connection pool said it had ended, which can be before the server has let the session go. The error then arrives after the last test. The run did not keep the text of that error, so this is the likely cause. Holding the session for a second gave the same failure without the repair and none with it. The block now waits for the session, as the first block of that file already did. No assertion changed. The repaired file passed all 242 tests on all three orders, and the control's row counts that repeat. The reporter now writes such an error to the shard's log.

**The `release` order can no longer be the control for the whole tree.** It ends at 4406. Of eight suites tried there, `releaseContractGaps`, `targetCatalogCheck`, `tripLeave`, `roamRolloutWindow` and `rollbackOrderGuards` fail, because they need later files or PR 827's tables. The [suites workflow](../../../.github/workflows/migration-crosswalk-suites.yml) ran that order and compared with it, so it could not have become green. It uses `merged` now, also with `candidate=true`. GitHub has not run it since.

### The two written orders with 4471, December 28

4471 changes the function that 4440 left, so the script of 4440 asks for 4471 to be gone. The two guides name it, and the rehearsal did not know it yet: it stopped at 4440 in both orders. 4473 and 4474 changed the same function once more, and the script of 4471 accepts only its own text, so 4474 and 4473 come off before it. The guides and the rehearsal did not say so until December 29. On that day [run-again-and-return.mjs](run-again-and-return.mjs) ran again with all three in both lists, on local PostgreSQL 16.15, on the `merged` order through 4485:

- The way back of 4395 is 4411, 4403, 4474, 4473, 4471, 4441, 4440 and 4395. All 8 scripts ran, and the planner put the 8 files back to the same end.
- The way back of the trip invitations is 4474, 4473, 4471, 4443, 4442, 4441 and 4440, then `2026-12-27-4440-return-to-previous-server.sql`, 4427, 4329 to 4326, `2026-12-29-4329-return-to-previous-server.sql` and 4325, and before the files return `2026-12-27-4440-rows-back-after-previous-server.sql`. Once they are back, `2026-12-29-4329-chat-starts-after-previous-server.sql` gives whoever came back to a trip in between the start of their chat. All 17 ran. 13 files went back to the same end, apart from the column order of `message_thread_members` as before.
- Newest first, all 68 files from 4485 to 4395 went back, and the planner put them on again with no difference in the catalog, the rows or the receipts. The rehearsal had the synthetic rows, and none that makes one of these scripts refuse.

[written-orders.csv](evidence/written-orders.csv) has every step, and a test holds it to the two lists. PostgreSQL 17 and the `shared-ci` order have not run these two orders with 4471, 4473 and 4474.

### Approved file list and release hold

On December 31, 2026, the [160-file decision](dec31-through-4501.md) superseded the 151-file list. The release hold remains in place. The tree now holds 162 files for this batch. `verify-release-plan.mjs` therefore refuses a run of this tree at its last step and names 4466 and 4505, until the owner has decided about the [ordered 162 files](jan01-local-4505.csv).

On December 29, 2026, the owner approved the [ordered 151-file list](dec29-through-4496.csv) with SHA-256 `6a6ca3966ef599cffe68c7371832f623dd70b194c13fa4993593105ece0f244c`. The [decision and rehearsals](dec29-through-4496.md) cover the earlier 144 entries, stamp migrations 4463–4465 and Discovery migrations 4493–4496. The [deployment proposal](dec29-proposal-4496.csv), production and beta remain on hold.

Earlier on December 29, 2026, the owner approved the [ordered 144-file list](dec29-with-4485.csv) with SHA-256 `4279c72076706aeb29a6f0bdb3b5046a4b771b64bfa441a8ce1a223109fc3657`. The [decision and local rehearsals](dec29-with-4485.md) cover the revised Buddy decision migration at position 142. This list replaced the earlier 143-file list for the release check. The [expanded deployment proposal](dec29-proposal-with-4485.csv), production and beta remain on hold.

Earlier on December 29, the owner approved the [ordered 143-file list](dec29-through-4492.csv) with SHA-256 `06e80b26d15cf2e4e4a790a6f9f94fd61895c0c03c320b27cab2449f89a779ca`. That decision replaced the 136-file list for the release check. The [seven additions and recovery limits](dec29-through-4492.md) are recorded separately. The [deployment proposal](dec29-proposal-4492.csv), production and beta remain on hold.

On December 28 the owner approved the **ordered file list only** after local PostgreSQL 16 and 17 rehearsals. The [list](dec28-through-4484.csv) has SHA-256 `6adf9ff97d7f20167c124ee5fd1be66ebc0fbab4dff5c5a42ee3b8c991bba555`. The [deployment proposal](dec28-proposal-4484.csv) remains held. Neither file replaces live inventory or authorizes release.

The [December 21 plan](dec21-plan.csv) recorded 83 files with a previous checksum for 4395. The [December 27 proposal](dec27-plan-proposal.csv) ended at 4462. Both retain their original rollback records. The [earlier reconciliation](dec28-reconciled.md) covers 129 files through 4472. The [previous 130-file list](dec28-through-4475.csv) and its [rehearsals](dec28-through-4475-rehearsal.jsonl) remain available. The December 28 plan inserts 4473 and 4474 before 4475 and adds 4478, 4479, 4481 and 4484. All 130 earlier inputs retain their hashes.

The [December 28 restore results](dec28-through-4484-rehearsal.jsonl) cover PostgreSQL 16.15 and 17.11. Each backup restored 36 populated tables and 1,072 receipts. Reapplying 136 files reproduced 26,387 catalog facts with zero differences. Both versions detected 53 of 53 deliberate changes. Each of the six new reversals removed its receipt with zero residual catalog changes. The independent read-only check covered 3,066 facts on 515 objects.

The local replay used synthetic rows and the shared CI order. It withheld 4383 and kept trial commission off. Both engines lacked vector for 3982. PostgreSQL 16 omitted 2490 because MAINTAIN was unavailable. The fixture retained two review items for ranking debug access and a synthetic sample with a viewer. A live inventory, the payment drain, target checks, hosted CI and deployment approval remain separate requirements.

The plan job checks the file list and the proposal. The qualification job independently checks the rehearsal and rollback pins. The replay compares both records after saving recovery evidence. A new qualification cannot change the approved digest.

## Result

This section describes the December 18 baseline through 4390. Read [the December 21 results](https://github.com/portava/portava.app/blob/664f674672230734b342578289f86f6c717124ab/docs/qualification/dec21-integration.md#mixed-database-results) before using the test counts or planning a release.

- **The two histories apply together.** With 4383 left out, all six orders apply through 4390 on local PostgreSQL 17.11. Before that decision, [GitHub Actions passed the same replay](https://github.com/portava/portava.app/actions/runs/50307635779) on PostgreSQL 16 and 17, through 4390. One of its orders already left 4383 out. A seventh order runs 4383 anyway, as a control.
- **The one schema conflict is settled.** Release 4383 gave the server role back four privileges that PR 827 removes on purpose, wherever it ran after PR 827's files. It is now left out of every order. The four stay removed, and the final checks of 4059 and 4075 pass on every mixed order. Neither check was changed.
- **No running release feature needs the four privileges.** Two other things need attention before a merge: an admin page that needs a fifth privilege, and deletion code that nobody starts yet. [Both are described here](#decision-d1-the-four-server-permissions). I gave no access back for either.
- **The planner accepts shared CI's 70 remaining files,** and records 4383 as left out. Since D2 it also accepts the two pairs of files that share 4075 and 4076, and so does `check:migration-prefixes`. The [release hold](#rollback) still stops every merged checkout. The planner would refuse 4383 again if its entry were ever removed.
- **Some tests of each branch fail on a mixed database. D1 causes none of them now.** Of the 26 tests that only PR 827 has, 2 fail there instead of 5, and both wait for D6. Of release's tests, 12 in six files fail there, because of 4047, 4050, 4054, 4055 and 4067. All 257 of release's database suite files now have a result on a clean release and on `shared-ci`, partly from GitHub Actions and partly from my own computer. One test in them can never finish. No single hosted job has finished all 257 yet, [because of that test and a fault in these jobs](#what-stopped-the-next-hosted-run). [The causes are below](#pr-827-tests-that-fail-on-a-mixed-database).
- **The larger risk is in the server code.** Both sides built payout, refund, dispute, tagging, tour route and Trail visibility rules separately. Three of these are rated high and all three concern money. See [findings.csv](findings.csv).
- **There is no SQL rollback for the whole set.** The 70 pending files share 69 rollback scripts because 4362 and 4387 roll back together. Running all 69 on the paused disposable database left 272 catalog differences and 41 receipts. A restore is the only complete way back. [The ordered plan is below](#rollback).
- **The ledger check and `certify:migrations` stay red on shared CI until PR 827's files are in the tree.** Applying the 70 files does not fix either. [Details below](#what-keeps-the-ledger-check-red).
- **The release files need release's server.** With 4387 applied, PR 827's server and the one on `main` cannot store any notice, safety alerts included (N20).
- **Do not apply the remaining files to shared CI yet.** [D2 and D3 are decided](#d2-and-d3-decided-on-december-19), and that alone does not lift the hold. The [steps before it](#rollback) come first, and the owner approves the apply separately. CI applies whatever is pending as soon as a tree reaches `main`, so [switch that off first](#rollback).

## Decision D1: the four server permissions

On December 18 the owner decided to keep PR 827's restrictions. Where PR 827's files have run, the server role has none of these four:

| Privilege the server role does not have | Removed by | What the server uses instead |
| --- | --- | --- |
| SELECT on `discovery_admin_audit_events` | 4053 | `read_trail_admin_audit()`, for administrators with a Trail assignment |
| SELECT on `recommendations` | 4059 | the view `recommendations_visible` |
| SELECT on `discovery_shadow_serves` | 4075 | the view `discovery_shadow_serves_visible` |
| INSERT on `creator_rule_versions` | 4076 | `manage_creator_booking_rate()`, with two signers |

**What changed.** One entry in `ORDER_OVERRIDES.json` leaves 4383 out, because 2093, 2920, 3376 and 3486 already make the same four grants. On a release-only database nothing changes. The first real planner run records 4383 as `backfill` and runs none of it. The planner's own refusal of 4383 beside those four files stays as a second guard. But 4383 is never pending now, so that refusal no longer stops a batch. [It used to keep all pending files off shared CI](#rollback), and an explicit hold now does that instead. The final checks of 4059 and 4075 are unchanged.

**Where 4383 has already run beside PR 827's files**, leaving it out does nothing: its receipt stays and the four privileges are open. Such a database needs [proposal A](proposals/a-keep-pr827-boundaries.sql), applied as a new migration. The target check finds this case. It prints one STOP line for each open privilege and names proposal A. No logged run shows 4383 on shared CI, so run the target check there first.

**Does anything in the release need them?** I checked in four ways, on every order, with [check-service-boundary.mjs](check-service-boundary.mjs) and the suites:

1. Every database function, trigger, view and policy that runs with the server's own privileges and names one of these tables. Each was read, and none needs a withheld privilege. One that nobody has reviewed now stops the check. [service-dependants.csv](evidence/service-dependants.csv) says what each does.
2. What the server does with these tables, run as the server role: logging and purging requests, shadow comparisons, the Discovery reports, Trail audit and moderation, creator rates, stop measurements and event signals. Every answer is the same with and without the four privileges. See [service-boundary.csv](evidence/service-boundary.csv).
3. Every query in the server's source that names one of these tables. The direct reads of `discovery_admin_audit_events` and `discovery_shadow_serves` run only on a database without PR 827's files.
4. The tests. I ran 45 release suite files, 771 tests, through 4390 on a clean release, on `shared-ci`, and on the control that has the four privileges back. They include all 34 files that name one of the four tables. No test passes on the control and fails on `shared-ci`. The other way round there are three, as there should be: R6 in `discoveryRlsExplicitPolicies`, and both `serviceGrantRepair` tests. The hosted comparison now fails if a test ever needs one of the four.

**Dependencies to settle. Neither is a reason to give access back.**

| | What depends on it | Today | What to do |
| --- | --- | --- | --- |
| One of the four (N23) | `services/accountDeletion/DeletionDryRun.ts` counts a person's rows in `discovery_shadow_serves` as the server role. `verification.ts` and `DeletionExecutor.ts` use it. | Only its own tests start it. If it is switched on, it reports that table as not verified, so a deletion would not be confirmed as complete. | Before switching planned deletion on, count those rows through a function that runs as the table's owner. |
| A fifth privilege, not part of D1 (F01) | The admin page `GET /admin/ranking/debug-samples` and the ranking sample writer use `ranking_debug_samples` directly. 4054 removed that access, and 4383 never gave it back. | On a mixed database the page answers with a database error, no sample is stored, and the purge reports `no_flag`. Four tests in `discoveryVerifyExplain` fail, with or without 4383. | Carry over PR 827's versions of `adminRankingConfig.ts`, `DiscoveryRankingService.ts` and `rankingDebugSamplePurgeScheduler.ts`. They use 4054's functions and need no direct access. Proposal B would give the access back, and the owner has not decided that. |

`audit:schema` expects this decision since December 27. Until then it read the grants in 2092, 2093, 2920, 3376, 3486 and 4383 as promises for good, so on shared CI it reported the four as missing and stage 5 of `certify:migrations`, which runs it, failed. Now it leaves out a file that `ORDER_OVERRIDES.json` skips. It stops asking for a grant on a table once the ledger records the file that takes it back. Where one of the four files is recorded and its privilege is open all the same, it fails and names it. Where none of them is recorded, it asks for all four as before. It was tried on a local PostgreSQL 16 replay of the whole chain (`auditSchemaDecisionOne.db.test.ts`), not on a hosted database. There 24 claims in four files that have nothing to do with D1 stay red once the later files are recorded. Three are changes that the audit does not model: 4079's function, which 4407 drops, 4082's right to run a function, which 4394 takes back inside a `DO` block, and 4306's trigger, which 4374 renames. The other 21 are all of 3982, which a local server without pgvector cannot run. The target check shows an open limit too. On an open limit the final checks of 4059 and 4075 fail too, and `audit:shadow-append-only` notices the one on `discovery_shadow_serves`. `certify:migrations` asks for all four in stage 3 now, on every run, wherever the file that removes the privilege is recorded, and fails if one is open (`lib/serverPrivilegeLimits.ts`). It gets that far only once the ledger check in stage 1 is green, so [not before PR 827's files are in the tree](#what-keeps-the-ledger-check-red).

## What ran

The following counts include 4390. The hosted runs listed below identify their own migration sets. Stop every older payout worker before upgrading, and do not start it again. Review [the payout recovery procedure](../../../artifacts/api-server/src/scripts/resolve-payout.md) before the merged server's payout worker starts.

| Order | Files applied | Why it was tested |
| --- | --- | --- |
| `release` | 188 | Clean replay of the candidate. The control. |
| `pr827` | 53 | PR 827 alone. The second reference. |
| `pr827-first` | 53, then 188 | The candidate on top of the other branch's history |
| `shared-ci` | 118 (4200 to 4317), 53, then 70 | The order the CI logs show for the shared CI project |
| `release-first` | 188, then 53 | The other way to apply a merged tree to a fresh target |
| `merged` | 241 in filename order | What `local-db/up.sh` runs from a merged checkout |
| `shared-ci-4383` | 118, 53, then 71 | The control for D1: `shared-ci` with 4383 run anyway. The planner has to refuse it, and the four privileges have to come back |

Both branches' database suites are meant to run on the clean orders, on `shared-ci` and on `pr827-first`. What has run so far:

- **PR 827's suites.** The 11 files that only PR 827 has. All 26 tests pass on PR 827 alone, and 24 pass on `shared-ci` and on `pr827-first`. I ran them on local PostgreSQL 17.11, through 4390. [GitHub Actions ran them](https://github.com/portava/portava.app/actions/runs/50277212864) before D1 was decided.
- **Historical release suites.** At this checkpoint all hosted orders were incomplete. Later GitHub runs include the [shared-ci replay](https://github.com/portava/portava.app/actions/runs/50948325391) and the [candidate matrix](https://github.com/portava/portava.app/actions/runs/50968911565). The [last hosted run](#what-stopped-the-next-hosted-run) reported 241 of the 257 files on a clean release and on `shared-ci+cdef`, 177 on `shared-ci` and on `pr827-first`, and 113 on the control. I then ran the missing files for the clean release and for `shared-ci` locally, so those two have a result for every file. An [earlier job](#the-hosted-job-that-was-cut-off) got through 228 files on `pr827-first`.
- **The 24 suite files PR 827 changed that both trees have.** Release's versions of seven of them now cover both histories. PR 827's versions have not run on a mixed database.

### PR 827 tests that fail on a mixed database

All 26 pass on PR 827 alone. Two fail on `shared-ci` and on `pr827-first`, and both stop at the booking overlap rule. Before D1 was decided, five failed there. The same five still fail on the control, which runs 4383.

| Test file | Failing check | Cause | Now |
| --- | --- | --- | --- |
| `discoveryRequestEventClock` | the server role must not read `recommendations` directly | 4383 granted it back | Passes since D1 |
| `discoveryRequestEventClock` | the server role must not read `discovery_shadow_serves` directly | 4383 granted it back | Passes since D1 |
| `trailRetentionBoundaries` | the server role must not read `discovery_admin_audit_events` | 4383 granted it back | Passes since D1 |
| `creatorBookingRates` | first: the server role must not insert into `creator_rule_versions` | 4383 granted it back | Passes this check since D1 |
| the same test | then: two confirmed bookings for one host on one day, with no start time, are accepted | `rab_active_booking_no_overlap` from 4200 and 4202 refuses the second | Fails. D6, finding N6 |
| `verifiedTourUse` | three tour bookings for one host on one day are accepted | `rab_active_booking_no_overlap` from 4200 and 4202 refuses the second | Fails. D6, finding N6 |

The [December 18 hosted run on `pr827-first`](https://github.com/portava/portava.app/actions/runs/50277212864/job/155074073737) applied 237 files, still with 4383, and failed those five tests and no others. With proposals A, C, D, E and F on `shared-ci`, [the same suites](https://github.com/portava/portava.app/actions/runs/50277212864/job/155074073821) gave 24 passes and the 2 failures that remain now. Neither the two tests nor the rule should change before D6 is decided. Keep the mixed database release on hold.

D6 belongs to the Rent a Buddy product owner. I changed none of these tests.

#### D6 booking dates checked separately on December 18

[Compare booking dates](compare-booking-dates.mjs) reads the two original suites and their database helper from commit `6417cb3cc`. It runs each original, then repeats every assertion with the same host and bookings spaced two days apart. Only the fixture dates change. Approval, publication, admission, confirmation and revision clocks stay intact. The pinned suites and their CI results remain unchanged.

| Disposable PostgreSQL 16.15 replay through 4387 where applicable | Original tour / rates | Separate dates tour / rates |
| --- | --- | --- |
| PR 827 alone | pass / pass | pass / pass |
| Release first, then PR 827 | overlap / overlap | pass / pass |
| Shared CI with 4383 left out | overlap / overlap | pass / pass |

All four rejections named `rab_active_booking_no_overlap`. Both mixed histories here keep the limit on creator rates. On a disposable replay set `LOCAL_DB_URL` and the expected `PORTAVA_TEST_CLUSTER_ID` from the harness, then run `node docs/qualification/migration-crosswalk-dec18/compare-booking-dates.mjs mixed` from the repository root. Use `pr827` for the control. The pinned commit must be available locally.

The mounted API suites `rabLifecycleTransitions.test.ts` and `rentABuddy.test.ts` passed 241 tests. Injecting SQLSTATE 23P01 at the final write returned HTTP 409 with `schedule_conflict` on open-request acceptance, appointment acceptance and plan confirmation. D6 still needs a product decision on simultaneous group tours. Until then the release retains its occupancy constraint and the original same-day tests remain red on those mixed histories.


### Release tests that fail on a mixed database

On a mixed database the [runner](run-suites.sh) tells the tests where PR 827's migrations are, so they expect what the replayed history should give. My first local runs, through 4390 on PostgreSQL 17.11, covered the files that looked most exposed:

| Database | Files | Passed | Failed |
| --- | --- | --- | --- |
| `release` | 45 | 771 | 0 |
| `shared-ci` | 45 | 760 | 11 |
| `pr827-first` | 18 | 524 | 11 |
| `shared-ci-4383`, the control | 45 | 757 | 14: the same 11, and the 3 that check D1 |

The remaining files added one more failure, W3a in `notificationCutover`. The 12 failures are the same on all three mixed orders, so D1 causes none of them:

| Failures | Suite | Cause |
| --- | --- | --- |
| 4 | `discoveryVerifyExplain` X0, X1, X2 and X5 | 4054 closes `ranking_debug_samples`, [the fifth privilege](#decision-d1-the-four-server-permissions) |
| 4 | `discoveryOutcomeMeasurement` B2, B3 and B5, `discoveryTrailOpen` W1 | 4055 refuses their rows as private viewing |
| 2 | `postMediaModerationDesign3909` | 4047 stops direct inserts into `post_media` |
| 1 | `discoveryVerifyPhase03` P2 | 4050 refuses a tag the recipient does not allow |
| 1 | `notificationCutover` W3a | 4067 withholds a "you were tagged" notice when the tag does not exist. The test stores such a notice without a tag, so the route answers 503. This difference comes from PR 827 and is not a fault of the release |

Finding N16 says how to reconcile them. [known-suite-failures.csv](known-suite-failures.csv) tracks those that still fail. Each listed failure keeps the job red.

Two files needed a second run. `trailsService` lost its connection to its own test server once on each mixed copy, under load. Three repeats on every copy passed 14 of 14. `layoverTimingEvidence` met my seven-minute limit on the mixed copies and passed alone with a longer one. The table counts the repeats.

One test failed only on a clean release, and this branch fixes it. `discoveryEcosystemReport` E1 fails there on every run; it is not an unstable test. Since `787eb26f5` its query has read `recommendations_visible`, a view that only PR 827's 4059 creates, so on a clean release the read fails and `duplicate_saturation` has no value. The report script in that commit already asked the database which source it has, but the test did not. `eee51478b` and `66eab4cd1` make the test ask too, and it passes on both. In CI it fails on the release at [`03b549b62`](https://github.com/portava/portava.app/actions/runs/50356243129) and passes on this branch at [`ea0690e76`](https://github.com/portava/portava.app/actions/runs/50373281780). Both runs are red for other failures that the release has too.

My first commit for D1, `eee51478b`, broke one test that I had not run: `rentBuddyBookingsWriteBoundary` WH. It rebuilds the database as it was before 4200 by leaving out every later file in the folder, and it stopped because the chain no longer holds 4383. It now asks the planner for the chain, and all 33 tests in that file pass on a clean release. [CI found this](https://github.com/portava/portava.app/actions/runs/50362054883), and the suite run on that commit shows the same failure.

Eight suites were reconciled earlier: `placeCopiesClientColumnGrants`, `postMediaWriteBoundary`, `postsClientColumnGrants`, `postsReleaseTimingColumns`, `clientSequencePrivileges`, `discoveryRlsExplicitPolicies`, `postconditionAmendments` and `serviceGrantRepair`. Until `151fe9a52` they gave 17 failures on `shared-ci` and on `pr827-first`: 12 because of what 4047 does to `post_media`, 3 because three PR 827 functions are closed to the server role, 1 because two of its sequences are, and 1 because of a policy from 4052.

### Release replay after reconciliation

The production planner checks the SQL digests when reasserting the historical media and private helper rules. The tests preserve the original media attachment checks on release, require the restricted author edits on mixed copies and check migration 4355's refusal of saves to pending places on both. The expected permissions come from the selected replay history.

On PostgreSQL 16.15, all 71 amendment tests passed on release, merged, PR 827 first and shared-ci-g. The merged and shared-ci-g copies previously failed five each. At `151fe9a52` the six related suites passed 47 of 47 on both release and shared-ci-g. On merged and PR 827 first, 46 passed on each and R6 refused the restored raw read. On a separate merged copy with proposals A, C, D, E and F, all eight suites together passed 118 of 119. Only the 4383 repair test failed because A had removed the four grants. That copy was a simulation, and no proposal was deployed. These runs came before D1, so they still include 4383 everywhere except on shared-ci-g, which is now the normal `shared-ci`.

### The hosted job that was cut off

[The release suites on `pr827-first`](https://github.com/portava/portava.app/actions/runs/50277212864/job/155074073811) ran on `5705d5a7f`, before the suites were reconciled. The job reached its limit of 90 minutes with 228 of 257 files reported: 2,416 tests passed and 97 failed. I raised the limit to three hours, which did not help: [time was not the cause](#what-stopped-the-next-hosted-run). No clean release job has finished to compare with, so this sorts the 97 by their own messages:

| Failures | Suites | Cause |
| --- | --- | --- |
| 14 | Seven of the eight above | The ones already reconciled |
| 4 | `discoveryVerifyExplain` | 4054 closes `ranking_debug_samples` to the server role |
| 4 | `discoveryOutcomeMeasurement`, `discoveryTrailOpen` | 4055 refuses their rows as private viewing |
| 2 | `postMediaModerationDesign3909` | 4047 stops direct inserts into `post_media` |
| 1 | `discoveryVerifyPhase03` | 4050 refuses a tag the recipient does not allow |
| 1 | `trailsModeration` | 4053 drops the detail the test reads. `59b39c6f3` has since reconciled this suite |
| 69 | Nine suites on one shard | Not a migration fault. `rentBuddyBookingsWriteBoundary` could not restore its own snapshot, because an earlier suite had left accepted terms without their booking. Every later suite on that server then found an empty database |
| 2 | `rentBuddyBookingsWriteBoundary`, `postcardCanonicalLifecycle` | Not established: a row security refusal, and a queue timeout |

So 12 failures in six more suites come from PR 827's migrations. The one in `trailsModeration` is fixed, and the other 11 are [the ones above](#release-tests-that-fail-on-a-mixed-database). [PR 854](https://github.com/portava/portava.app/pull/854) traced the 69 to rows that `rabPlanWriteDeadline` left behind, and fixes that. No hosted run has confirmed it yet.

### What stopped the next hosted run

[Run 50362054567](https://github.com/portava/portava.app/actions/runs/50362054567) tested `eee51478b`. PR 827's suites finished and gave the expected results. All five release jobs were cancelled at their three-hour limit. Two things stopped them, and neither is a migration order or one of the four privileges:

- **A test that can never finish.** `trailCompetingFunds` C4 takes the trip's claim lock, withdraws an approval while it holds the lock, and lets go only afterwards. Since 4385 a withdrawal waits for that same lock, so the test waits for itself, on a clean release too. The fault is in the test, not in 4385. Its seven other tests pass. The 16 files behind it on the same server never ran.
- **Servers that did not start.** The disposable servers use ports 54340 to 54344. Linux also gives such ports to outgoing connections, which is the likely reason that up to two servers per job could not open theirs. Their logs were not kept, so this is not proven. The earlier "second server did not start" failures fit the same cause.

The jobs now reserve their ports, print the server's log if it does not start, and give each file its own process with a limit of 20 minutes. Each file also gets a fresh copy of the replayed database. Until now the files on one server shared a database, and a suite that restores the schema changed the results of the files behind it (N24).

I ran the files that never reported on local PostgreSQL 16.15, at `85e1e0191`: 16 for the clean release and 80 for `shared-ci`. Together with the hosted results, this is every file once:

| Database | Files | Passed | Failed | Never finished | Marked todo |
| --- | --- | --- | --- | --- | --- |
| clean release | 257 | 2,841 | 3 | 1, C4 above | 1, V5 below |
| `shared-ci` | 257 | 2,848 | 13 | 1, C4 above | 1, V5 below |

These are all the failures, with those of `shared-ci+cdef`:

| Failure | Where | Cause |
| --- | --- | --- |
| The 12 above | every mixed order | PR 827's migrations |
| `rabAppointmentBridge`, one test | `shared-ci+cdef` only | Proposal E refuses the payout that the test inserts. It is in the list of known failures |
| `rentBuddyBookingsWriteBoundary` WH | clean release and `shared-ci+cdef` | My own fault in `eee51478b`, described above. Fixed in `66eab4cd1` |
| `bookingOwnerBuddy`, the test through the mounted route | every order | The test expects "queued for retry". `20a200819` changed the message to "retry requested" |
| `tripInviteResponse`, "refuses legacy cancel after an organizer transfer while waiting" | once, on the clean release | The test reads a child process's output when the process ends, which can be before all of it has arrived. It passed on `shared-ci+cdef` |
| `trailCompetingFunds` C4 | every order | Described above |

Four more files failed in my first local run on `shared-ci`, and none of it came from PR 827. An earlier suite had restored the schema from a dump, so `tripContinuity` could not delete its trips (N24). The people it left behind then stopped `tripsDoorsAuthorizationPressed` and `visualAcceptance`. On a database with the original key order all three pass. `postcardCanonicalLifecycle` missed three limits of a fraction of a second while the computer was busy, and passed all 313 tests when I repeated it.

The last three rows belong to the release branch, and I changed none of them. Commit `711abd811` on `claude/rc-ci-green` corrects C4 and the `bookingOwnerBuddy` message. I have read that change and not run it, and it is not in this base yet. The `tripInviteResponse` failure is still open.

The table above records an older run. In the [December 21 replay](https://github.com/portava/portava.app/actions/runs/50756111988), V5 ran as a passing test in every release order. Both postMediaModerationDesign3909 cases passed in every mixed release order. Their 13 obsolete entries have been removed. The newer clean release ran all 282 files. See [the current results](https://github.com/portava/portava.app/blob/664f674672230734b342578289f86f6c717124ab/docs/qualification/dec21-integration.md#mixed-database-results) for the remaining failures.

### How each order is replayed

Each order starts from its own new cluster, and the job stops if the starting points differ. The repository's planner decides what is pending, in which order, and writes each receipt. After every file the job fingerprints tables, columns, constraints, indexes, functions, triggers and whether each is enabled, policies, row security, views, enums and all grants. It records rows and ledger entries separately.

The shared CI order comes from CI logs only: 4200 to 4317 were recorded on December 15, and the 53 PR 827 files on December 16. [Run 49758949763](https://github.com/portava/portava.app/actions/runs/49758949763/job/153291356502) at `6417cb3cc` reported 0 pending and 0 drifted, so the checksums recorded for all 53 files match that commit. Who applied them is not established.

## Exact differences

Counts are catalog facts: one column, one grant or one function definition each.

The seeded common base holds 20,796 facts on PostgreSQL 16.15. The earlier structure-only replay held 20,794. Through 4384, release alone adds, changes or removes 4,265 facts there, and PR 827 alone 1,083. 4385 adds seven more on the release side. The hosted PostgreSQL 17 replay through 4385 gives 20,792, 4,272 and 1,083. Almost all of them are additions. Through 4390, 4,348 facts differ only on release, 1,082 only on PR 827 and two on both sides. Both sides change column order in `rent_buddy_bookings` and `rent_buddy_monthly_payouts`.

Compared with a clean release, a mixed database has:

| Kind | Only in the mixed database | Missing | Different |
| --- | --- | --- | --- |
| Tables, and row security on them | 27 | 0 | 0 |
| Columns | 247 | 0 | 2 |
| Constraints | 131 | 0 | 0 |
| Indexes | 68 | 0 | 0 |
| Views | 10 | 0 | 0 |
| Sequences | 3 | 0 | 0 |
| Functions | 113 | 0 | 9 |
| Triggers | 64 | 0 | 1 |
| Policies | 9 | 0 | 0 |
| Enums | 0 | 0 | 1 |
| Grants on tables and views | 56 | 3 | 7 |
| Grants on columns | 3 | 0 | 14 |
| Grants on functions | 186 | 0 | 0 |

Every extra object comes from PR 827. All four mixed orders give these same counts. The ledger holds 1,090 receipts after a clean release and 1,143 in every mixed order, including skip records. No replay changed a receipt that was already there.

The full lists are in [evidence/](evidence/).

### Objects both sides act on

| Table | PR 827 | Release |
| --- | --- | --- |
| `rent_buddy_bookings` | 4072, 4074, 4076, 4079 | 4200, 4202, 4207, 4209, 4214, 4222, 4224, 4271, 4315, 4317 and later triggers |
| `rent_buddy_booking_payments` | 4072, 4076, 4079 | 4204, 4207, 4209, 4211, 4232, 4287, 4317, 4344 |
| `payment_transactions` | 4074 | 4344 |
| `rent_buddy_monthly_payouts` | 4079, 4082 | 4386 |
| `notifications` | 4067, 4071 | 4387 |
| `profiles` | 4056, 4058, 4067, 4071, 4085, 4087, 4089 | 4205 |
| `blocks` | 4056 | 4202, 4212, 4352, 4355 |
| `rank_events` | 4055 | 4297, 4355 |

No function, policy, enum, index or constraint is defined by both sides. Release 4386 also updates the earlier payment posting function. The two branches replace different functions. Every trigger from both sides is present and enabled in every mixed order. [shared-tables.csv](evidence/shared-tables.csv) lists the files for each kind of object.

### Tables one side changes and the other only uses

A list of shared objects misses these. A trigger or rule from one branch can refuse, or quietly change, a write from the other branch's server. There are 52 such tables, listed in [indirect-tables.csv](evidence/indirect-tables.csv) with the files and writes involved. Each was read in both trees.

### Payout dispatch across versions

Both sides now change `rent_buddy_monthly_payouts`. Each server keeps its own note that a payout may already have been sent, and neither reads the other's:

| | Mark | 23 hours counted from |
| --- | --- | --- |
| PR 827, 4082 | `first_dispatch_attempted_at` | that column, which cannot be changed later |
| Release | `failure_code = 'no_answer_recorded'` | `updated_at`. Since 4386 no release worker sends such a payout again, and Finance may settle it once the 23 hours are over |

The limit exists because the provider forgets a request's key after about a day, and a repeat after that can pay twice. Four things go wrong when the servers alternate on one database:

1. PR 827's claim answers `first` for a payout release already asked for days ago, and starts a new 23 hours.
2. The same claim moves `updated_at`, so Finance has to wait another 23 hours before it can settle that payout.
3. Release reads a payout PR 827 sent without an answer as never sent. It can hold it, allow a refund of its bookings, or send it again at any age.
4. PR 827's claim does not set release's mark, so the balance check that 4386 makes when release claims does not run.

One more thing goes wrong with release's server alone. 4082 fixes a payout's amount once its clock runs, and it started a clock for every payout that was planned or held at the time. Since 4386 release works out the amount again just before sending. If a debt, a dispute or a credit has changed it, the database refuses the update, the worker reports `write_failed` each time, and the payout is never sent (N21). A clean release sends the corrected amount. [Every mixed order refuses it](evidence/behaviour.csv).

Through 4385 the behaviour checks reproduced the first three on every mixed order. With 4386 the USD fixture has a prior paid payout and no matching earnings, so the balance check stops two of those probes early. The [additional clock control](payout-unreserved.sql) uses EUR and GBP to keep them independent, and still shows that the two marks disagree. These checks observe the claim in the database. No payment is sent.

**Do not number proposal F.** It makes either mark set the other and refuses any send once the clock is 23 hours old. That is not enough. [payout-clock-check.sql](payout-clock-check.sql) shows three cases that stay open with F applied:

| Case | What happens | Outcome |
| --- | --- | --- |
| Unsafe | Release marks a payout, the provider answers 429, and release clears its mark. PR 827's server claims it next. The clock is already set, so F writes no mark, and the reply is lost. | Release reads the payout as never sent. It allows a hold or a refund, and it takes a later refusal as final, which frees the charges for another payout. |
| Stuck | Release clears its mark in the same way, and 23 hours pass. | F refuses the next mark for good and 4082 refuses its claim. The worker reports only `write_failed`, Finance cannot settle a payout without the mark, and the verifier counts the row as a STOP. |
| Overpaid | A person owes money, and PR 827's server claims a payout that was not reduced by it. | F writes the mark after 4386's balance check has run, so the payout goes out in full. Without F that check does not run for this claim either. |

The unsafe and the overpaid case could be closed in two ways: one server sends payouts and the other's claim is closed, or every claim through 4082 writes release's mark and checks the balance, whatever the clock says. On December 18 the owner chose the first, with release's worker as the sender. Neither closes the stuck case. It needs only one sender, and it happens wherever 4082's clock decides: with F, or when every claim goes through 4082. Migration 4394 answers it as well: it marks every unsent payout that has a clock, and an administrator can then settle it. Keep both workers stopped until 4394 is applied and [every old payout is settled](#what-is-left-of-d2-and-d3). [payout-pause.sql](payout-pause.sql) rehearses a trigger that blocks both.

F has two more costs. On a database with 4386 it does not apply at all if a person PR 827 has tried to pay has a balance that differs from the payout's. No replay had such a row. And a payout that was planned or held when 4082 ran has a clock from its creation, so its first send can be refused too. A 4082 backfill that equals the creation time stays ambiguous. Reconcile those records before switching servers (step 10 under [Rollback](#rollback)).

The checks that F does pass: a planned payout from three days ago that carries only release's mark is refused, a clock in the future is refused, a new claim sets both marks, and a retry in time keeps its clock. They ran inside rolled-back transactions on every mixed order.

### Allocation, lost disputes and commission

These checks post real ledger transactions inside rolled-back transactions on every order. All mixed orders gave the same answers.

| Case | Clean release | Mixed database |
| --- | --- | --- |
| Release books a capture for a booking on PR 827's cumulative allocation | booked | Refused: `Booking requires a v2 allocation transition` (F34) |
| A full loss of 2,000 after a capture of 2,000 with a 200 fee | host -200, platform 200 | The same. The allocation record does not move, and release reports no open finding |
| A loss of 500, then a refund of 1,000 | host 400, platform 100 | The same, with the refund allocated once |
| Held commission is earned, then the dispute is lost | does not apply | The platform keeps the 200 and the host owes 200. The host is charged the whole disputed amount (N17) |
| The dispute is lost in full, then the traveler confirms | does not apply | The 200 stays in reserve and nothing can release it (N17) |
| The dispute is won | does not apply | The commission is earned if release's worker handled the webhook, and never if PR 827's did (N17) |

So the two ledgers work together as long as one server writes PR 827's allocation keys and release's dispute evidence. All three of PR 827's switches for this are off in every replay that has them. The first three checks turn the allocation switch on, and the commission checks insert a held booking by hand, inside the rolled-back transaction.

## Order dependencies

1. **4383 against 4053, 4059, 4075 and 4076.** Whichever runs last decides four `service_role` privileges: SELECT on `discovery_admin_audit_events`, `recommendations` and `discovery_shadow_serves`, and INSERT on `creator_rule_versions`. Decision D1 settles it: no order runs 4383 any more, and the four stay removed. The control order `shared-ci-4383` still runs it, and there all four come back. On a clean release 4383 changes nothing.
2. **The two 4075 and 4076 pairs.** Their SQL touches different objects, and the results match in either order. Only the planner and the prefix gate object to them.
3. **Files that refuse to apply while certain rows exist.** 4200 refuses while one host has two overlapping active bookings, which PR 827's database allows. 4380 refuses while reviewer credits are repeated, 4381 while a person holds two live copies of a stamp that may be held once, and 4384 while a refused Roam request also has an admission. 4385 refuses while a Trail payment was claimed and has no outcome on record, and an ordinary open hold counts as claimed. All of them stop cleanly, and the verifier counts the rows first.
4. **Column position in `rent_buddy_bookings` and `rent_buddy_monthly_payouts`.** It differs by order. It matters only to code that inserts without naming columns.

The two column orders are the only difference left between the mixed orders. [between-orders.csv](evidence/between-orders.csv) lists them.

**Where a target took its files in another order**, compare the receipts one by one, and rehearse on a copy that has the target's own function texts, rules and switches, not only the same file names. Four things came up in such a rehearsal on December 28:

- Where 4399 ran before 4047, 4047 gives signed-in clients the direct rights on `caption` and `alt_text` of `post_media` back, against D7. Run the text of 4399 once more directly after 4047. It takes these four rights away and changes no other right or policy. The check above stops until that is done.
- 4428, 4430, 4431, 4432 and 4434 refuse while `shared_moments_enabled` is on. Pause Roam first, as [the Roam steps](../roam/apply-4428-4432.md) say. Otherwise the run ends in the middle of the list.
- The check compares function bodies as text. A body that differs only in spaces or comments is a STOP too, and then `memory_item_source_ready()` and `postcard_canonical_lifecycle_ready()` hold other fingerprints. Such a STOP is explained when both functions answer true and the text without comments and spaces is the same.
- About half of the files set no `lock_timeout`. Set one in the session, over a direct connection: a transaction pooler does not keep it.

## Operations that cannot be undone by SQL

| File | Effect |
| --- | --- |
| 4053 | Reduces the detail of existing Trail audit rows to an outcome and clears their request keys |
| 4054 | Removes all direct access to `ranking_debug_samples` and deletes its purge flag |
| 4055 | Deletes every `trail_open` row in `rank_events` |
| 4057 | Deletes the tag consent copy flag |
| 4067, 4071 | Dismiss tag and mention notices that lack consent, and overwrite the text of old digests that quoted such notices |
| 4077, 4082 | Set expiry times on referral rows, and mark every unsent payout as already attempted |
| 4213 | Hides public reviews that are still in their blind period or not approved, and recalculates host ratings |
| 4223 | Drops the policy that let clients read `rent_buddy_requests` |
| 4330, 4343, 4363 | Retire competing Roam reviews, and withdraw the consent and delegations of people who lost access to the trip or never finished the review. Pending on shared CI |
| 4344 | Sets a payment whose dispute loss is booked to `reversed`, or to `disputed` when the loss is held for a person. Pending on shared CI |

4054, 4057 and 4223 remove only access, a flag or a policy, and SQL can put those back (proposal B does it for 4054). For the other rows, plan on a restore.

In the replays, with a few synthetic rows, a mixed database differed from a clean release like this:

| Rows | Difference |
| --- | --- |
| `rank_events` | Both `trail_open` rows are gone |
| `discovery_admin_audit_events` | The old Trail audit row keeps only its outcome, and its request key is gone |
| `notifications` | Four of seven changed: two notices without consent were dismissed, and two digests were replaced with neutral text |
| `feature_flags` | 11 more flags, all off, and two fewer |
| `tag_display_revision`, `discovery_admin_replay_receipts` | One and two new rows, in tables only PR 827 has |
| six other tables | Same values, with PR 827's extra columns added |

No row that either history added on its own was lost in a mixed order, and no row either one deletes came back. The replays held no Roam request and no booked dispute loss, so they do not show what 4330, 4343, 4344 and 4363 do to existing rows.

All 53 PR 827 files are already recorded on shared CI, so their effects there have happened. Count the affected rows first on any other target, and for 4330, 4343, 4344 and 4363 on shared CI as well. The verifier prints those counts.

`post_media` is a related case. Signed-in clients can insert rows directly in the shared base and in a clean release. PR 827's 4047 removes that, which accounts for the missing INSERT grants Codex recorded in [ci-ledger-dec18.md](../ci-ledger-dec18.md). The server writers I found use the service client. Do not grant it back to satisfy the contract check.

## The findings that matter most

[findings.csv](findings.csv) lists 63 findings: 3 high, 15 medium and 45 low. Its last column says how each was checked. The high and medium ones are here.

| | What goes wrong | What a merge must do |
| --- | --- | --- |
| **F27, high** | After 4344, PR 827's payment worker cannot record a first dispute, a win that ends one, or a new loss. | Keep release's dispute code. Carry over PR 827's dispute proof, its account check and its hold for a loss with no usable amount. |
| **F28, high** | Only release's `payouts.ts` respects a Finance settlement hold. Keep PR 827's version, and a held booking can be paid in full. | Combine both eligibility checks, at planning and again just before sending. Proposal E adds a database rule. |
| **N1, high** | PR 827's webhook worker marks Trail fare payments, refunds and disputes as handled without recording them. Release then skips them as duplicates. | Use release's `webhookProcessor.ts` as the base. Never run PR 827's worker where Trail fares exist. |
| F26 | Each server marks a possibly sent payout differently and counts a different 23 hours. | Decided: only release's worker sends, with its own 23 hours. Migration 4394 in the December 21 candidate, closes PR 827's claim and marks what it may have sent. |
| N2 | PR 827 sends a refund while its row still says `requested`, and does not put the request key on the provider's refund. Release reads `requested` as never sent and cannot find the first refund, so it may send it again once the provider has forgotten the key. | Reconcile every such refund that has no provider reference before release's code runs. |
| N3 | An unreadable loss needs a durable Finance hold. | 4393 holds the whole charge without inventing a loss amount. Check the [recovery procedure](../rab-finance-reconciliation/README.md#recovery-and-verification) and verify the hold on each mixed history. |
| F30 | The two sides reverse held commission on a refund by different rules. | Keep release's exact-fee step. Decide which rule applies to held commission. |
| N7 | 4383 undoes four of PR 827's access limits wherever it runs after them. | Settled by D1: the planner leaves 4383 out. Use proposal A only on a database where 4383 has already run. |
| F01 | 4054 closes a fifth table, `ranking_debug_samples`, that the release server still reads and writes directly. | [Carry over PR 827's admin page, sample writer and purge](#decision-d1-the-four-server-permissions). Giving the access back with proposal B needs its own decision. |
| F02 | 4053 permanently reduces old Trail audit detail. | Accept the loss, or export the rows, before 4053 runs on another target. |
| F10 | Release shows trip crew a route that PR 827's SQL and owner decision 9 keep private. | Decision D4. |
| F12 | Approving a studio edition leaves the tour route on the old package. | Decision D5. |
| N6 | Release's database refuses a host's active bookings when their hours overlap, set-up time included. A booking with no start time counts as at least 24 hours. PR 827's database has no such rule; its server compares hours only when a host accepts. | Decision D6. |
| N16 | The earlier release tests assumed a single history for media grants, sequences and Trail policies. | The reconciled checks now use the replay history. Twelve tests in six suites [still need it](#release-tests-that-fail-on-a-mixed-database). |
| N20 | With 4387 applied, PR 827's server and the one on `main` cannot store any notice, safety alerts included, or retry a push. | Run only the merged server on such a database, with release's way of storing notices and PR 827's consent checks added to it. Stop the old retry workers first. |
| N21 | 4082 fixes a payout's amount once its 23 hours start. Release corrects the amount just before it sends. On a database with both, a payout whose amount has changed is never sent. | Settle such a payout from the provider's records, then plan it again. 4394 is in the release and pending on portava-ci. Review [the remaining case](#d3-the-trial-fee-rule-stays-off). |
| F21 | Release accepts mentions that PR 827's trigger then refuses, so they vanish without notice. | Keep PR 827's tagging rule and its error mapping in `routes/tags.ts`. |
| F22 | Merging both caption features as written would draw links on the wrong characters and expose a withheld handle. | Redact first, then shift the saved ranges by the same amount. |

## Decisions needed

| | Decision | Choices |
| --- | --- | --- |
| **D1, decided** | Who may read raw expired Discovery rows and Trail audit rows, and publish creator rates alone? | **December 18: PR 827's limits stay.** 4383 is left out of the combined order. [Details and dependencies](#decision-d1-the-four-server-permissions). |
| **D2, decided** | How does a merged tree reach beta or a fresh database? | **December 19: every file keeps its name.** The planner accepts exactly the two pairs numbered 4075 and 4076. [Details](#d2-two-files-numbered-4075-and-two-numbered-4076). |
| **D3, decided** | Which payment server is the base, and which payout clock? | **December 18:** release's payout worker and its 23-hour rule stay, and PR 827's payout path is disabled. Old unclear payouts are reconciled before payouts are enabled, and a payout that may have succeeded is never sent again automatically. **December 19:** [PR 827's trial fee rule](#d3-the-trial-fee-rule-stays-off) stays off in this release. |
| D4 | May trip crew see a route inside a Trail? | PR 827's SQL and owner decision 9 say no. Release's server says yes. |
| D5 | Which store holds the approved tour route? | `rent_buddy_package_itineraries` (PR 827) or `included_stops` (release studio) |
| D6 | May one host have tour bookings that overlap, or several on one day with no start time? Does referral credit need a recorded view? Does a two-person event chat count as having messaged someone? | Each side answers differently. Release refuses overlapping active bookings. |
| D7 | May every signed-in person who can see a post read its photo captions and alt text straight from the database? | PR 827's 4047 allows it, and lets authors edit both there. Owner decision 8 of December 2 approves the editing and does not mention the reading. Migration 4399 closes direct access. A target that applied 4047 later must reconcile these grants before rollout (N19). |

### Release decisions confirmed after the December 21 review

The comparison above records the original differences. D1 through D3 remain in effect.

* D4 limits routes in a Discovery Trail to the route owner. Membership in the underlying trip gives no additional Trail access. Commit `724137d4a` changes the shared read and attachment check.
* D5 keeps the release Studio edition’s `included_stops` as the approved tour itinerary. Existing package data must be reconciled before any retirement.
* D6 keeps the single-host overlap restriction, requires a recorded view for referral credit and requires actual message activity for chat eligibility. A two-person event roster alone does not qualify.
* D7 keeps direct client access to captions and alt text restricted. Migration 4399 is still pending on shared CI.

Start with `portava-ci` only. The owner requires a verified backup before applying the [83-file batch](dec21-plan.csv). Synthetic restoration evidence does not establish recovery of that target. The hold remains until the [rollback prerequisites](#rollback) are met. Do not include new migration files in that batch. Today's tree would, because [the planner applies everything that is pending](#approved-file-list-and-release-hold).

### D2 and D3, decided on December 19

Neither decision lifts the release hold. [Steps 1 to 6](#rollback) and a reviewed commit come first, and the owner approves the apply to shared CI separately.

#### D2: two files numbered 4075, and two numbered 4076

In each pair one file is PR 827's and one is release's. They touch different objects. The owner decided to keep all four names. Renumbering release's two would have changed 18 files, and nothing had run under new names.

[SHARED_PREFIXES.json](../../../artifacts/api-server/src/migrations/SHARED_PREFIXES.json) is now the only list of files that may share a number. `check:migration-prefixes` and the planner both read it. The planner applies the two files of a pair in one batch, in filename order, so PR 827's goes first. It still refuses:

- a third file numbered 4075 or 4076, whether it is pending, only on disk, or only in the ledger, and whatever follows its number (`4075-third.sql` counts too)
- one of the four files under another name, also when it is the only one pending
- the two files of a pair in the other order
- any other two pending files with one number. That includes 2059 and 2089, which the list excuses only on disk.
- any pending file whose name does not start with digits and an underscore

| Target | What the planner does with a merged tree once the hold is lifted |
| --- | --- |
| Shared CI | PR 827's two files are recorded there, so only release's two are pending ([dry run of December 19](https://github.com/portava/portava.app/actions/runs/50452333573)). |
| Beta | All four should be pending: the [last run that applied files](https://github.com/portava/portava.app/actions/runs/46469425582) used a tree that ends at 4022. Its ledger could not be read on December 19, because the access token was refused. |
| Fresh database | All four are pending and run in one batch. |

**The planner's own command, run on December 19.** [planner-command.mjs](planner-command.mjs) started the real program from a tree with both histories (release `9cf0f95f6` and PR 827), on an empty local database that held only the shared history through 4043 and the synthetic rows. I did this on PostgreSQL 16.15 and 17.11, in this order:

1. With the hold in place, the dry run listed all 244 files in filename order and then stopped. The real run stopped before its first write.
2. From here a temporary copy ran without the hold's two calls, as the commit that lifts it will leave them. It refused when a third file numbered 4075 was added, and again when the trial fee rule was on. Neither wrote anything to the ledger.
3. It applied all 244 files in one batch, with both pairs in it. A second run found nothing to do.

Then [compare-command.mjs](compare-command.mjs) compared the result with the `merged` replay. On both versions these were the same: all catalog facts (26,249 on 16 and 26,246 on 17), every row of the 37 populated tables, 1,146 receipts, 12 readiness answers, 47 behaviour checks, and the order of the files. Only the connection differed from a real run: each query went to the local database as one message, the way the Management API sends it. PostgreSQL 17 had a stand-in for the pg_cron scheduler. No hosted run has done this yet. The replay workflow now includes it.

**Changed after the review of December 19.** The review found no way past the hold, the pairs or the switch, and repeated the run above on release `de32f4ebf` with 248 files. It listed eight small points. The runs above were made before these changes:

- The copy without the hold can only reach `127.0.0.1`, whoever starts it. Its folder is also removed when the program is interrupted.
- The planner counts a file by its leading digits, as `check:migration-prefixes` does.
- On a database without a ledger, the planner checks the pairs before it writes the ledger migration. After that write its messages say that this one file was applied.
- A run that stops half-way also reads the trial fee switch and reports it as a second error.
- Each file's transaction first takes one lock that all planners share. A second planner stops at once, and a file that another run has applied in the meantime is not applied again.

I ran the new rehearsal on PostgreSQL 16.15 with 17 small files that stand in for the real ones, and it passed every step. It has not been run with the full history. That comes with the final evidence.

The [current file list](#approved-file-list-and-release-hold) preserves the historical 83-file plan and records the later revision of 4395.

Do not start `beta-db.yml` with `RESET-BETA` from a merged tree while the hold is in place. It empties beta, and the planner then refuses to fill it again.

#### D3: the trial fee rule stays off

With `rab_verified_booking_commission` on, the platform's fee counts as earned only after the traveller confirms the service. PR 827's migration 4079 calls itself a rehearsal and refuses to pay out any booking made under the rule. The owner decided on December 19 to keep it off in this release. Release's payment, refund and dispute code is then the base as it is, and PR 827's fee code is not needed yet. F29, F30 and F31 concern only bookings made while the rule is on.

No migration was needed, because 4079 adds the switch as off. These checks watch it:

- **The planner** reads the switch before its first write, and again after its last file or where it stopped. If the switch is on, or if it cannot be read, the run stops with an error and the planner changes nothing about it. This check is separate from the release hold and stays when the hold is lifted.
- **The replay** reads it after every stage of every order and fails if it is on. On December 19 I ran all eight orders on PostgreSQL 16 with release `9cf0f95f6`. The switch was off wherever 4079 had run, and not there where it had not. A ninth run started with the switch already on and failed, because 4079 leaves an existing setting alone.
- **[verify-target.sql](verify-target.sql)** prints STOP if it is on.
- **PR 827's `beta-flag-policy.json`** lists it as off. The policy test fails on a merged tree until that entry is carried over.

None of these stops an administrator from switching it on between two runs. The admin route can change this flag once 4079 has run. The next planner run then fails, but the damage is done by then. With only this switch on, 4079 refuses every new booking. With the two switches below on as well, it marks each new booking as held, and that mark cannot be removed. Read the switch on each target before its server starts. No target was read for this.

F34 is about two other PR 827 switches, `creator_booking_rate_publication` and `rab_cumulative_booking_allocation`. The target check reports those too. Keep them off as well, because release's server cannot finish the payment for a booking that was made while one of them was on.

**The payout part, decided on December 18:**

| Question | Answer |
| --- | --- |
| Which clock counts? | Release's. 4082's column only shows that PR 827 may have sent a payout. Its claim is not carried over. |
| How is a payout settled once its 23 hours are over? | An administrator settles it from the provider's records. If the provider has no such payout, it ends as cancelled and a later month pays its bookings under a new key. |
| May a payout's amount change after its clock started (N21)? | No. It is cancelled and planned again as above. A new payout gets no 4082 clock, so release can still correct its amount. |
| Can payouts start too early? | No. 4394 keeps them off until the database owner enables them, and refuses that while an old payout is unclear, unless the owner sets it aside by name. It then stays blocked. |

These answers come from Finance migration 4394, which needs 4392 and 4393. The December 21 candidate includes all three. Mixed-order verification remains open. [The release payout check](payout-release-check.sql) exercises the API role with the older claim grant present. Both first and repeat claims must fail, the release switch must remain off and an earlier receipt must still be accepted. Its own tests apply 4082 before and after it, without PR 827's other 52 files. They show that PR 827's claim is refused in both orders and that release can correct the amount of a new payout.

Follow-up checks before rollout

1. The [shared-ci run](https://github.com/portava/portava.app/actions/runs/50948325391/job/157281235056) passed all 95 tests in `rabSinglePayoutPath.db.test.ts`, including both migration orders. Repeat for the final candidate. The cases check an actual 4082 claim and a backfilled clock, both waiting periods, one recorded decision and an unchanged dispatch time on replay.
2. Verify the 4393 unreadable dispute hold (N3) and its recovery after 4344 reversal on each supported history. Include contradictory updates, later readable events and final settlement.
3. Verify the December 21 account check and retry cases on the combined database (F27). Release's `payouts.ts` already checks the Finance hold when it plans and again before it sends, so F28 closes with release's worker. Proposal E stays optional.
4. Before release's refund worker first runs on a database that PR 827's server used, list every refund that is still `requested` without a `refund_ref`, and compare each with the provider (N2). 4392 can settle one once somebody has found it.

## Forward-only reconciliation

1. Stop if [verify-target.sql](verify-target.sql) prints any STOP line you have not explained.
2. Add the 53 PR 827 files to the release tree under their existing names and bytes. Their receipts then match, and the number of pending files on shared CI stays the same (70 through 4390, 73 at `9cf0f95f6`). Keep every existing ledger row. The 4075 and 4076 pairs are already in `SHARED_PREFIXES.json` under [D2](#d2-two-files-numbered-4075-and-two-numbered-4076), so `check:migration-prefixes` passes. Bring PR 827's 11 entries, all off, into `scripts/src/beta-flag-policy.json` with their lines in `check-flag-polarity.mjs`, and remove `ranking_debug_samples_purge_enabled` and `tag_permission_consent_copy_enabled`, which PR 827 retires. The policy test names exactly these on a merged tree. Never rename a PR 827 file, because its receipt is recorded under that name. Merge the suites in the same change. PR 827 changed 24 database suite files that release also has. A normal git merge takes PR 827's version of 20 of them. `creatorLedgerRoutes`, `discoveryRlsExplicitPolicies`, `postconditionAmendments` and `trailsMemberVisibility` need a merge by hand, and so do `creatorLedgerPsqlClient.ts` and `certifyPostconditionAmendments.test.ts`. Bring `historicalPostMediaGrants.ts` and `creatorBookingCaptureFixture.ts` too. Keep the release planner and its `postconditionAmendments.ts`, without PR 827's four entries, and exercise the [mixed checks](#what-keeps-the-ledger-check-red) after merging the files. The reconciled tests must then recognize the files in the tree, because the variable they read is set only here (N22).
3. Merge the server code under D3 before any server from either branch runs against a database that holds both histories.
4. Keep the entry for 4383 in `ORDER_OVERRIDES.json`. It carries decision D1, needs no migration number, and is described in `docs/migrations.md`. Removing it later does not bring 4383 back, because the planner has recorded it. Only a new owner decision and a new migration can give one of the four privileges back. Proposals B, D and E are SQL. Any that are adopted need new numbers, taken from the latest migration inventory, and must sort after the latest release migration. C is already in 4387, and F gets no number, because D3 chose release's worker as the only sender.
5. Replay `shared-ci`, `merged` and `planner-command` again with those changes included. The replay scripts accept a release tree that already holds PR 827's files. The suite jobs do not: they compare the two trees and stop once PR 827's suites are in the release tree. From then on run the merged tree's own suites.

The merged server has to go live together with the release files. Four of them (4329, 4337, 4356 and 4358) break trip chat or event seating for an older server. 4387 stops an older server from storing any notice, and its push retry worker from claiming a push. The server on `main` has the same code as PR 827 there (findings N12 to N14 and N20).

### What keeps the ledger check red

`check:migration-ledger` fails while any recorded file is missing from the tree. Shared CI records 53 such files, so the check stays red even if all 83 pending files through 4406 are applied. `certify:migrations` runs that check first, so it fails too.

Step 2 above is the way forward: add the 53 files from `6417cb3cc` with the same names and bytes. Their recorded checksums already match that commit. Do not delete, edit or re-mark the 53 receipts, and do not relax the check.

The current release planner checks the exact successor SQL and its receipt before changing a historical assertion. Migration 4047 limits authenticated media updates to captions and alt text. Once 4399 is recorded, the API handles edits and the checks reject direct client access. Migration 4059 moves reads to the bounded view. The checks for 4054 and 4057 require the old switches to be absent. The sequences introduced by 4072, 4079 and 4394 must remain private, as must the three internal functions in 4059 and 4079. The [drift tests](check-successors.mjs) run against a disposable mixed database. They do not change production grants.

| History with synthetic rows | Whole-history failures with the release list |
| --- | --- |
| Release alone | 3675 detects the deliberately unmatched memory relation. The [separate clean replay](evidence/README.md#historical-assertions-with-baseline-reference-data) passed all 867 checks. |
| Every mixed order | The same 3675 fixture failure. |
| The control, which runs 4383 anyway | The same 3675 fixture failure plus 4059 and 4075. This is what decision D1 prevents. |

Using PR 827's list alone on a mixed database also fails 2401, 2402 and the trip command count because that list predates the release changes. The ordinary last-apply check on the 70 remaining shared CI files passes all 29 assertions. This does not clear the full ledger or authorize an apply.

That is new. Until 8b49c0fd2 nine of the 29 failed, in eight of release's own files, with or without PR 827. Certification now checks the installed functions, triggers and index instead, and only for the exact bytes of those eight files. So keep those files unchanged. If a later migration replaces the one function checked for 4323, 4364, 4373 or 4376 and keeps its grants, add its digest as the first entry for that file in `laterOwners` in `migrationSqlBlocks.ts`, in the same change. One digest stands for the whole file, so this does not work for 4336, 4341, 4374 or 4384, or when a grant changes. The later migration must then name the old file in a `-- certify:supersedes-postconditions` line and bring its own check of everything the old one covered (N18).

[Current replay messages](evidence/final-checks.csv) use the release planner with successor checks. The [earlier comparison](evidence/final-checks-before-successors.csv) from `5b8678e76` used the branch lists before reconciliation. A test that loads only the release migration directory still lacks PR 827's SQL on a mixed database, even when the planner itself supports both histories.

### Discovery report compatibility

Release commit `787eb26f5` carries the original serve time through all three shadow paths. The request and divergence reports use the filtered views on PR 827 installations. A missing view alone cannot authorize a raw read. The migration receipt also blocks a legacy fallback if both shadow views disappear from the API schema cache.

From `artifacts/api-server`, set `LOCAL_DB_URL` to a disposable database copy and run `node --import tsx/esm --test src/test/db/discoveryReportSources.db.test.ts`. On December 18 both tests passed on each of the release, merged and shared-ci-g copies through 4387. They checked both reports as the service role, seeded fresh and expired records, paused cleanup, and exercised a partial install. The release test applied byte-identical SQL from `6417cb3cc` within a transaction that rolled back. No grants or migration receipts changed on a shared target. The filtered reads do not resolve D1. The older release still has unclocked historical rows, and the raw grants in the merged order still fail the privilege checks.

### Trail audit and trend access

Commit `59b39c6f3` uses the authenticated administrator's Trail assignment on mixed installations. The database filters the audit before returning up to 200 rows. The trend route checks the assignment again after collecting its results. Neither route returns stored review evidence or caller-supplied replay keys.

The legacy administrator path requires both procedures to be absent from PostgREST, the original 3486 checksum and no 4048, 4053 or 4066 receipts. It labels events as recorded and omits the original detail. Missing or ambiguous evidence returns unavailable. The replay runner clears synthetic receipts before the general suites, so a release copy without a receipt should refuse that path.

On December 18, all 12 tests in `trailsModeration.db.test.ts` passed on each disposable PostgreSQL 16.15 copy of release, shared-ci-g and merged through 4387. The HTTP test checked a real 3486 receipt on release, simulated missing API functions, and exercised assignment expiry, a held event, release of the hold, a different administrator and a place sharing the Trail's identifier on the mixed copies. The merged copy still had the conflicting raw grant then. These results verify the server behavior only. The separate creator-rate work remains open.

| Proposal | What it does | Tested result |
| --- | --- | --- |
| [A](proposals/a-keep-pr827-boundaries.sql) | Removes the four privileges again. Needed only on a database where 4383 has already run. Changes nothing on a release-only database, and refuses where PR 827 is only partly applied | On the control exactly the four privileges change. On every other order nothing does |
| [B](proposals/b-restore-release-access.sql) **Not decided** | Restores direct access to `ranking_debug_samples`, the fifth privilege, and the purge flag switched off | Both come back. Nothing else changes |
| [C](proposals/c-withheld-notice-outcome.sql) **Adopted as 4387** | Makes 4362 report a notice withheld for consent instead of an empty "created" | It changes nothing any more, because 4387 already contains it |
| [D](proposals/d-erase-mention-author.sql) | Lets account deletion clear a mention author's id and dismisses the notice | The id is cleared. The notice was already dismissed without D |
| [E](proposals/e-refuse-held-payout.sql) | Refuses to link a payout to a booking under Finance hold, whichever server runs | The link is refused with `segment_settlement_review` |
| [F](proposals/f-one-payout-clock.sql) **Do not number** | Gives a payout one clock for both servers, and refuses any send once that clock is 23 hours old | Not safe: one case stays unsafe and one overpays while PR 827's server can send, and one gets stuck even with a single sender. [Details above](#payout-dispatch-across-versions) |
| G **Adopted** | Leaves 4383 out of the chain | It is now the fifth entry in `ORDER_OVERRIDES.json`, and every order above is replayed with it |

Each SQL proposal ran twice in a transaction that was rolled back, followed by every behaviour check. PR 827's Trail audit reader refuses everyone until a database administrator adds a row with an expiry date to `trail_audit_staff_assignments` for each admin and Trail. The release server already uses that reader where it exists.

Release 4387 implements proposal C. On all four mixed orders a withheld notice returned `duplicate` with no id and no stored row. The dispatching overload also returned `duplicate` and an allowed notice returned `created`. Restore 4362 and 4387 together after rollback. See the [cutover procedure](../rc-notification-cutover/README.md).

F gets no number. Release's worker and its 23 hours stay, so the two servers never share a clock. PR 827's suites also ran with A, C, D, E and F applied, with the result [given above](#pr-827-tests-that-fail-on-a-mixed-database). The eight release suites above ran with the same five, and one test failed.

`pg-schema-diff` 1.0.10 ran in plan mode only, from each mixed database to a clean release. In the first run it produced no plan, because it cannot read a CHECK constraint that calls one of our functions. It now gets a separate copy of each database without those constraints, which are compared on their own, and [it produced a plan for all three mixed orders](https://github.com/portava/portava.app/actions/runs/50274838957/job/155066025392) on PostgreSQL 17. Each plan would drop the same 27 tables. PR 827 created every one of them. Its output would remove PR 827's work. Do not run it.

The [plan runner](plan-diffs.sh) keeps the release copy running and starts one mixed copy at a time. It restores and compares the function-backed checks on each copy and its original before retiring that copy. A failed or empty plan fails the step even if the other plans succeed. The shared CI source remains available for the independent rollback rehearsal.

## Checking a target

```bash
psql "$TARGET_URL" -X -v ON_ERROR_STOP=1 -f docs/qualification/migration-crosswalk-dec18/verify-target.sql
```

It opens one read-only transaction with a 60 second limit, prints no row contents and rolls back. The last line starts with `RESULT` and says `STOP`, `REVIEW` or `OK`. `psql` exits 0 for OK or REVIEW, and 3 for STOP or an SQL error. Any other exit code means the check did not run. Anything the role may not see or ask is a STOP, including rows and feature flags hidden by row security. Continue only on exit 0 with a `RESULT` line, or on exit 3 when every STOP line is explained.

A function can be replaced several times within one history. The check therefore expects the body that belongs to the last group of files recorded on the target. The December 21 shared CI preflight also used this read-only check. On the replay that matches shared CI today it prints STOP once, for two synthetic payouts that the two servers read differently. On the control it also stops once for each of the four D1 privileges.

**Release files from 4407 on follow both histories.** 4407 reads commission tables that only PR 827 creates, so the `release` order ends at 4406, `release-first` applies them after PR 827, and the check knows them as a group of their own. A target that has both histories through 4406 and none of this group is a recognised state. The group must be applied in full or not at all. For every table, view, column, constraint, index, policy, sequence and enum that these files add, change or remove, the check compares the definition with the `merged` replay. It does the same for the permissions of `PUBLIC`, `anon`, `authenticated` and `service_role`, and for every function body and trigger that these files change. The definitions come from [catalog.sql](catalog.sql), which the replay uses too. The PostgreSQL 17 `MAINTAIN` privilege is not compared, because PostgreSQL 16 does not have it. The CSV files in [evidence](evidence/README.md) describe the history through 4462 since December 27, from local servers. The [ordered plan](dec21-plan.csv) still describes the history through 4406. `verify-target.sql` came out byte for byte the same from the local replays on PostgreSQL 16.15 and 17.11. The hosted replay on both versions has not confirmed any of this yet.

Four things test the check itself. It must not report a new STOP after a correct apply, and it must stop for exactly the four D1 privileges where 4383 has run. It must catch six changes made to that database, each undone afterwards: an altered receipt, an unknown receipt, a disabled trigger, a changed function body, a changed grant and a switched-on flag. For each file from 4407 on, the verifier must identify a missing or changed object. Files 4428 and 4432 only change rows, so the replay alters and restores each file’s own receipt instead. Checking a receipt does not prove the outcome of the original data repair. The reconciliation and handover suites check those outcomes separately. A new file without a control fails the test. It must stop for two roles with too little access: one that can read neither the receipts nor the rows, and one that can read the receipts but not the rows. The second must be told which rows it could not count. And each row count must rise when [verifier-rows.sql](verifier-rows.sql) plants the problem it looks for. The planted rows have also been tried on a small local database, where every count rose and returned to normal.

**Stop, and apply nothing, when:**

- a receipt's checksum differs, is unproven, or names a file in neither tree
- either history is only partly recorded, or the mix is not one of the orders tested here
- one of the five privileges does not match what the receipts imply, or cannot be read
- 4399 is recorded but clients can access post_media directly, the service cannot update it, or either permission check is inconclusive
- an expected trigger is missing or disabled, or a replaced function has an unexpected body
- an object or a permission from a file after 4406 is missing, changed, or present when it should not be
- a PR 827 feature flag is on while a release-only server is in use
- a disputed payment has no evidence, or an unsent payout counts as possibly sent for one branch's server and as never sent for the other
- bookings carry PR 827 commission terms, or host-trip requests are pending, while a release-only server is in use
- a readiness function answers false
- the role running the check cannot see the ledger, the feature flags or a row count, or cannot call a readiness function
- the transaction is not read only

4383 recorded as `backfill` counts as left out, not as applied. Where 4383 has really run beside PR 827's files, the check stops and points to proposal A. It does not know proposal B. If that is adopted, its result prints as a privilege mismatch until the new file is added to the privilege rule in `make-verifier.mjs` and the check is generated again.

### The objects that some roadmap rows need

`verify-target.sql` reads the receipts of every file, but it compares bodies and permissions only for some objects, mainly those that 4407 and later files change. Rows 98, 99, 129, 147, 166, 169, 195 and 200 also need the functions and tables of 4335 to 4382, and row 393 those of 4467 to 4472 with the four older booking rules that 4468 relies on. [verify-target-catalog.sql](verify-target-catalog.sql) compares those, and every function, table and view that they use, directly or through another function. Run it second, on a target that has every migration:

```bash
psql "$TARGET_URL" -X -v ON_ERROR_STOP=1 -f docs/qualification/migration-crosswalk-dec18/verify-target-catalog.sql
```

It is read-only in the same way, and reads system catalogs only. It prints one `STOP` line for each difference and then one `RESULT` line, `OK` or `STOP`. `psql` exits 0 for OK, and 3 for STOP or an SQL error. Each line names the object and the roadmap row. For a function it compares the body digest, the names and defaults of its arguments, `SECURITY DEFINER` or `INVOKER`, `search_path`, owner and grants, and for a table the owner, row security, grants, policies and every trigger, with its state and a digest of its function. Before the migrations are applied it says which earlier file left the body that is still there.

It also stops when a rule that a migration retires is still there: 4468 takes the earlier booking rule `rb_accepted_slot_overlap` away where a database has one, and no committed file makes it, so both checks have it in a list written by hand. A database that carries the earlier design of the Buddy reviews keeps [three objects that the check reports](target-check-reference.md#three-lines-that-are-expected-beside-the-earlier-design-of-the-reviews).

It does not compare what a trigger function in turn uses, columns, constraints and indexes that no row names, the platform's schemas such as `auth` and `storage`, or any row. The header of the file has the whole list.

[target-check-reference.md](target-check-reference.md) holds the output of both checks on a complete local database, and how that was made. The expected values come from a local replay of the committed migrations through 4505. A migration that changes one of these objects makes `targetCatalogCheck.db.test.ts` fail, and so does a change to `make-catalog-check.mjs` without a new `verify-target-catalog.sql`. Then run `make-catalog-check.mjs` again on a migrated local database.

## Rollback

**There is no SQL rollback for this set on a database in use.** Through 4484, 136 pending files share 135 rollback scripts. On December 28, on local PostgreSQL 16.15 and 17.11 servers, 131 ran, 4387 was paired with 4362, and the same four refused as the day before ([the record](dec28-through-4484-rehearsal.jsonl)). The thirteen newest removed their receipts without leaving catalog changes. The numbers that follow are of December 27, through 4462, when 123 files shared 122 scripts. On that day, on disposable PostgreSQL 16.15 and 17.11 servers, 118 scripts ran, 4387 was paired with 4362, and four refused. From 4462 down to 4395 every script ran. 4394 refuses because the replay holds a synthetic payout that may have been sent, and 4393, 4392 and 4386 refuse because 4394 is still there. The files below them went back. Eight receipts stayed: those four, and 4336, 4338, 4339 and 4341, whose scripts only suspend a feature. 1,964 catalog facts did not return on 16 and 1,962 on 17. Most of them belong to 4399, whose script gives no client rights back. The restored backup matched in every fact, row and receipt, and the 123 files then applied to it again with the same end. On December 21, with the 83 files through 4406, 78 scripts ran, the same four refused and 46 receipts stayed ([that record](evidence/rollback-through-4406.csv)). Use a tested full restore for recovery. Nothing exists for 4200 to 4317 or for PR 827's 53 files, which shared CI already has. [rollback-through-4484.csv](evidence/rollback-through-4484.csv) lists the result for every pending file through 4484, and [rollback-through-4462.csv](evidence/rollback-through-4462.csv) that of December 27.

**Without such rows the scripts do run.** On December 27 the same `shared-ci` order ran on PostgreSQL 16.15 without the synthetic rows, so with no payout that may have been sent. There all 121 files from 4462 down to 4318 went back, newest first, 4394 and the three behind it included. The planner then applied 117 of them again. Thirteen catalog facts differed at the end: the column order of two tables, and the server's right to call eleven functions of the four suspended features. Those four keep their receipt, so the planner leaves them alone, and only their resume scripts give the right back. [The table of that run](evidence/run-again-without-rows-2026-12-27.csv) has every file, and those thirteen in its last row. This does not make the scripts a way back for a database in use. There many of them refuse long before 4394.

### What stops a rollback on a database in use

**Rollback for a fresh local replay in filename order.** Reverse 4505, 4501, 4500, 4499, 4498, 4497, 4496, 4495, 4494, 4493, 4492, 4491, 4490, 4488, 4487, 4486, 4485, 4484, 4483, 4482, 4481, 4480, 4479, 4478, 4477, 4476, 4475, 4474, 4473, 4472, 4471, 4470, 4469, 4468, 4467, 4466, 4465, 4464, 4463 and then 4462. Take off 4479 before 4469 and 4475 before 4469. Take off 4486 before 4440. For an incremental installation, follow the actual ledger order in reverse.

The December 31 approval added the following nine files to the previous 151. For a database that has all nine, undo them in reverse installation order before reverting their prerequisites. Restore compatible application code first. Each of 4497 through 4500 requires its exact ledger checksum. Stop and inspect any different function, view, trigger or default before reversing it.

| Proposal | Conditions for reversal |
| --- | --- |
| 4501 | The switch-off function must still match. Export the timestamps first if they are needed. Reinstallation cannot recover them. |
| 4500 | Restore the former trigger and index only after resolving conflicting private copies. The script refuses to choose a member’s copy. |
| 4499 | The host selection function must have a recognized body and the restored permissions must pass verification. |
| 4498 | Both momentum defaults must match. Undo later default changes first. Existing identifiers remain. |
| 4497 | Undo later edits to the graph observations view first. Reversal verifies the restored view definition. |
| 4490 | The disruption procedure must match this version. Reversal removes the atomic operation and keeps past reports. |
| 4488 | The snapshot function must still match. Previous copies keep their contents. |
| 4487 | The invitation slot reconciliation function must still match. Restore it before backing out its prerequisites. |
| 4486 | The removal function must still match. Reversing the function does not reinstate removed travellers. |

For the [earlier 151-file list](dec29-through-4496.md#recovery), first reverse 4496, 4495, 4494 and 4493. Insert 4465, 4464 and 4463 after 4467 in the sequence below. Pause the affected writers and check which receipts predate the change. Each reversal checks its receipt and refuses a mismatch.

| Candidate addition | What stops reversal or survives it |
| --- | --- |
| 4496 | Changed context or window functions. Restore both prior definitions together. |
| 4495 | Changed Discovery event index. Event rows remain. |
| 4494 | Changed scheduler function. Existing momentum rows remain. |
| 4493 | Changed behavioral observation index. Rank events remain. |
| 4465 | Saved styles, reset revisions or unexpected grants. Broad service grants stay revoked. |
| 4464 | Any style row, an outstanding 4465 receipt or a changed constraint. Restore the original style check. |
| 4463 | Any style row, later stamp receipts or a changed save function or table. Remove the empty schema only. |

**Earlier December 29 sequence.** The [144-file rehearsal](dec29-with-4485.md) adds 4485 and preserves the original 4467 receipt.
The 4485 reversal and the seven additions in the [143-file rehearsal](dec29-through-4492.md) ran on both engines. The same four older scripts refused. Full backup recovery remains necessary.
On the disposable combined database,
the reverse order starts with 4492, 4491, 4485, 4484, 4483, 4482, 4481, 4480, 4479, 4478, 4477, 4476, 4475,
4474, 4473, 4472, 4471, 4470, 4469, 4468, 4467 and then 4462. Back out 4492 before 4467.
The following checks apply in addition to those in the older list.

| File | What stops reversal or survives it |
| --- | --- |
| 4492 | Unknown or mixed booking change functions, settings or grants. Accepted prices and payment records stay in place. |
| 4491 | Unexpected charge or departure guards. The previous guards can refuse tax on confirmed bookings. |
| 4485 | Refuses a missing or changed function body. Existing decisions, pages and actions stay in place. Earlier servers can again write only part of an approval. |
| 4483 | A missing or changed tip function. Past tips stay in place and the repeat protection for those tips is lost. |
| 4482 | Missing city restriction constraint. Deleted duplicates stay deleted. |
| 4480 | Missing or changed meetup or event functions. Existing duplicate sources can prevent restoring the old unique index. |
| 4477 | Missing or changed layover functions, or multiple Safe Return timers for one layover. |
| 4476 | Missing or changed Telegraph functions, or an edit that cannot be reversed exactly once. |

**Order for the December 28 list only.** Apply in filename order, and take back newest first, starting with 4484, 4481, 4479, 4478, 4475, 4474, 4473, 4472, 4471, 4470, 4469, 4468, 4467 and then 4462. Whoever takes back a single older file has to keep to the part of that order which the scripts enforce themselves:

- 4474 and 4473 before 4471: its script refuses while either changes the trip kernel (`trip_kernel_execute is not the text of 4471`). Take 4474 back first.
- 4471 before 4440, and 4441 before 4440. All five are in the way back of 4395 ([DRAIN.md](../rc-capture-withdrawal/DRAIN.md)) and in that of the [trip invitations](../trip-invitations/README.md). Take 4471 back before 4441 as well, as both guides do. The script of 4441 does not ask for it. 4417 and 4421 change other passages of the same function and may come off before or after 4471.
- 4467 before 4372.

Put the server that belongs to the older files back first where [the note on a file](../../migrations.md) says so, as for 4469: the newer one answers every friend request with an error once the function is gone. Close Rent a Buddy (`rent_buddy_enabled` off) while 4467 or 4472 is off.

Besides asking for the newer files to come off first, the scripts from 4395 on refuse for the reasons below. Read from each script on December 27, on December 28 for 4467 to 4484, on December 29 for 4473 to 4501 and on January 1 for 4466 and 4505. For those marked * one of the reasons was also set up on a disposable copy, and the script refused with it. The others have a test in the database suites. A refusal changes nothing, but the scripts that ran before it have already taken their files off.

| Script | It refuses while | Can that be cleared? |
| --- | --- | --- |
| 4505 * | The receipt of exactly this file is missing, or its function or trigger has changed | Undo later changes first. Leave it installed when only the server goes back |
| 4466 * | Its function is missing or has changed. It does not ask for a receipt | Undo the later change first. The stored map tiles go with it. They are public map data and come back once the file is applied again |
| 4484 | A required function is absent or has changed | Reconcile later stamp, notification and place edits before reversal. |
| 4481 | A function, a protected passage or a readiness check has changed | Reconcile later changes and verify photo readiness after reversal. |
| 4479, 4478 | Missing installation or a changed function | Undo later changes first. Row decisions, including lifted restrictions, persist. |
| 4474, 4473 | The trip kernel or guarded functions have changed | Undo 4474 before 4473, then 4471. Use the tested backup for data recovery. |
| 4475 | the helper is missing or a later change has replaced a passage or readiness check needed by the reversal | Undo later changes first. The reversal restores the older behavior, including the stale tag approval race. |
| 4472 | the database carries the earlier design of the Buddy reviews and a review policy is on record | **No.** With the earlier trigger back, the second review would end the blind period of the first. Repair forward. Without that design it refuses only when one of its functions was changed since |
| 4468 | 4468 retired the earlier booking rule here, and two active bookings of one Buddy share clock times without overlapping (a repeated hour, or two time zones) | Only by waiting until one of them is over. Do not cancel or move a booking for this. Keep 4468 and repair forward |
| 4462 * | `layover_server_return_reminders_enabled` is on | Yes, switch it off |
| 4461 * | an assignment is on record | No. The rollback would delete who assigned whom, and why. Take the right to call the function away instead |
| 4455 * | a deletion request has unknown earlier counts | Only by recording them elsewhere first |
| 4441 * | a departure notice waits | Yes, let the worker send it |
| 4440 | somebody who left a trip has an unfinished Trail payment | Yes, settle it |
| 4434 * | Roam is on, a worker holds an unsent request, or a sent request is not on its job yet | Yes, pause Roam and let a worker finish |
| 4431 * | Roam is on, or a paired request waits for its host | Yes, have it answered or withdrawn |
| 4432 *, 4428 * | Roam is on | Yes, pause it |
| 4427 * | the holder of a trip's record has an unanswered invitation | Yes, cancel it or give the record back |
| 4422 * | `ban_return_enabled` is on | Yes, switch it off |
| 4421, 4419 | a deletion has kept a row without its person | No. Somebody has to decide about those rows |
| 4420 | the same, or a deletion of somebody who paid for a Trail fare is not finished | The second only, by finishing it |
| 4414 * | writers are not paused, a push is being sent, or a device has its session on record | Not the last: restore the backup |
| 4413 * | a Safe Return alert waits | Yes, let it be sent |
| 4408 * | the referral pilot is not off, or a referral link, tap or booking exists | Not the rows |
| 4407 * | the trial fee is not off, or a booking, proof or entry of the trial exists | Not the rows |
| 4405 * | a booking chat exists | No. What becomes of the chats has to be decided |
| 4399 *, 4396 * | clients have one of the closed rights again | Yes, run the file again first |
| 4395 | a Trail payment is not settled: a capture under way, a withdrawal that is paused, an open case, a refund without an answer or an end, money still to go back, or a hold without an outcome | Yes, as [DRAIN.md](../rc-capture-withdrawal/DRAIN.md) says |
| 4394 * | a payout was settled, may have been sent or needs proof, or payouts were ever enabled | **No.** One payout is enough, for good, and 4393, 4392 and 4386 stay with it |

4400, 4416, 4417, 4418, 4426, 4429, 4430, 4442, 4443, 4450 to 4454, 4460, 4467, 4469, 4470, 4471, 4473 to 4475, 4478, 4479, 4481 and 4484 refuse only when the function or check they would replace is not the expected one, whatever the rows say. 4397, 4402, 4403, 4406, 4410, 4411, 4412, 4415, 4423, 4424, 4425 and 4433 have no refusal of this kind.

### What a rollback leaves in place

Seen on December 27 by comparing every fact a file had touched with its state before that file. [run-again.csv](evidence/run-again.csv) names each one in its last three columns.

| Script | What stays |
| --- | --- |
| 4395 | 26 columns of the Trail payments and refunds with their comments and order, the table `trail_fare_outside_returns`, and a guard the script itself adds: the trigger `refuse_refund_after_operator` and its function |
| 4396 | Invite links and trips stay closed to clients, and the comment on `trip_invite_links` |
| 4399 | Clients get none of their earlier rights back. The new policies, narrow column rights and helper functions stay |
| 4400 | `resolve_notification_dispatch` keeps the rule for an accepted, unconfirmed push |
| 4410 | `story_publication_receipts` |
| 4427 | The wider check on `trip_return_invitations` |
| 4430 | `roam_approval_restarts` |
| 4440 | `trip_snapshot_fold` still knows the event of a departure |
| 4443 | The stricter `authz.trip_chat_return_visible` |

4402 and 4403 also leave their tables behind while these hold rows that an administrator needs. They were empty here.

For release 4075 and 4076, save the individual JSON results of the [distribution](../../../db/rollback/2026-12-18-4075-distribution-before.sql) and [stamp](../../../db/rollback/2026-12-18-4076-stamps-before.sql) queries immediately before their respective files. Check the full migration names because PR 827 uses the same numbers. Keep the snapshots with the backup.

- [4075](../../../db/rollback/2026-12-18-4075-distribution-rollback.sql) requires an empty statistics table and the reviewed four-label baseline. It recreates the enum, default and partial index. Recycle connections after the type changes. The old classifier fails at the threshold, so leave writers stopped until the repair is reapplied.
- [4076](../../../db/rollback/2026-12-18-4076-stamps-rollback.sql) preserves prior definitions. It removes only unchanged tiers created in the same transaction as the receipt. If references, award history or uncertain ownership prevent removal, keep the migration and the history.

[4320](../../../db/rollback/2026-12-18-4320-trail-fare-disputes-rollback.sql) can be undone only on an empty fare installation. Drain workers, retain queued webhooks and remove 4385 and 4347 first. A linked intent or a dispute stops the rollback. Never discard either to make it pass.

4383 is left out, so it has nothing to roll back. For a database where it has already run, retain the single JSON row from the [pre-apply query](../../../db/rollback/2026-12-18-4383-service-grants-before.sql) with the backup from before that apply. The [rollback](../../../db/rollback/2026-12-18-4383-service-grants-rollback.sql) requires that trusted record, the same cluster and database, the real receipt and matching table identities. It removes only new grants. A skip receipt cannot authorize it. The [mixed-history hold](../ci-ledger-dec18.md#release-hold-for-4383-on-mixed-histories) still applies.

The only complete way back is to restore a backup. On the disposable copy of shared CI, the restored backup matched in every catalog fact (25,504 on PostgreSQL 17 and 25,507 on 16), all 36 populated tables and all 1,072 receipts including the 3974 backfill.

**Before applying**

1. Disable the workflow "CI (live DB)" (`live-db.yml`) before this tree or the merged one reaches `main`. A push to `main`, the daily run at 06:17 UTC and a manual run on `main` each apply every pending file to shared CI, with no backup and with writers running. Enable it again only in step 11. After a restore, keep it disabled until the cause is fixed.

   Do not run `clean-build-proof.yml` by hand with `REBUILD-CI` either, and leave its secret `CLEAN_BUILD_DATABASE_URL` unset. It drops the schema `public` on the same database, with the ledger and PR 827's history, and applies every file with `psql` in plain byte order. It never asks the planner, so neither the hold nor `ORDER_OVERRIDES.json` counts there, and it would run 4383 too. Its script now refuses before the DROP while the hold is in the checkout, and wherever it finds a table or a receipt of PR 827. The second refusal stays after the hold is lifted. Erasing that history needs its own decision.

   The planner also holds every batch on a database with PR 827's history (`releaseHold` in `scripts/src/apply-migrations.ts`). It asks the ledger, and the catalog where the ledger does not settle it, and stops before it writes anything. One exception: without a ledger table the dry run only says `BOOTSTRAP REQUIRED`, and the real run is what stops. It replaces the refusal that depended on 4383, which cannot fire any more because 4383 is left out. The hold is a second line of defence and no reason to skip this step: whoever merges the commit that lifts it opens the way for the next run.
2. Name the person who may stop the work and the person who may restore. Agree how long writers can stay stopped.
3. Run the verifier. Continue only if every STOP and REVIEW line is explained. Save its output.
4. Settle Trail payments that are on their way, as [DRAIN.md](../rc-capture-withdrawal/DRAIN.md) describes. 4385 refuses to apply while one is open, and it is near the end of the batch, so finding out then leaves the other files applied.
5. Stop the API server, the workers and the scheduler. Also disable every other CI workflow that uses this database, block direct client access (Data API and sign-up), and pause the pg_cron job `intelligence-system-monitor-hourly`. For notifications follow rollout step 1 of the [cutover procedure](../rc-notification-cutover/README.md#rollout): check `push_retry_queue` for `processing` rows, and keep expiry paused. Check `pg_stat_activity` for remaining writers. Payments, notifications and account deletion matter most.
6. With writers stopped, run the verifier and [catalog.sql](catalog.sql) (`psql -X -At -v full=true`), and save both. Take a backup that covers every schema, the ledger, owners and grants. Save roles separately if the backup tool leaves them out. Note the time. Restore it to a separate database with pg_cron jobs off and run both there. Continue only if they match, apart from the `target` line and the counts that depend on the current time.

**While applying**

7. Lift the hold on purpose, once steps 1 to 6 are done and the owner has approved the apply. On a separate branch of the merged tree, remove `releaseHold`, `PR827_MARKS`, `PR827_OBJECTS_SQL`, `stopIfHeld` with its two calls, and the hold's own tests in one commit, and have it reviewed. Leave the check of the trial fee rule in, with its constants and its tests. The same commit must update `docs/migrations.md` and `docs/qualification/ci-ledger-dec18.md`, which describe the hold. Work from a checkout of that commit. Do not merge it before step 11, so that no workflow on `main` runs without the hold. Then run the planner without applying:

   ```bash
   pnpm --filter @workspace/scripts run db:apply-migrations:dry-run
   ```

   It needs `SUPABASE_URL`, `SUPABASE_PROJECT_TOKEN` (or `SUPABASE_ACCESS_TOKEN`), `CI_SUPABASE_PROJECT_REF` and `KNOWN_PROD_PROJECT_REF`, and refuses any project except the sanctioned CI one. It must exit 0. With the hold still in place it prints the same list, says `RELEASE HOLD` and exits 1. For the December 21 shared CI snapshot, expect exactly 83 pending files through 4406 and 4383 listed as skipped. Today's tree lists 129 through 4472, which [nobody has approved](#approved-file-list-and-release-hold). Stop and reconcile any change in the list or checksums before applying. The planner has no option to apply only some of them.

   ```bash
   pnpm --filter @workspace/scripts run db:apply-migrations
   ```

8. If a file fails, the planner stops, and the earlier files stay applied and recorded. If the database rejected the file, it and its receipt leave nothing behind. If the message is a timeout, a lost connection or a 5xx reply, or says `postcondition-failed`, the file may be applied and recorded. Check that no session is still running it, then run the dry run again and see whether it is still pending. While a session still is, another start stops with `another apply-migrations run is applying a file`. That lock covers one file at a time and not the moments between files, so only one person may apply. Do not edit the ledger. Then either fix the cause and run the planner again, or restore and start the server that [step 6 below](#after-a-restore) names.

**After applying, with writers still stopped**

9. Run the verifier again and compare it with the output from step 6. Restore the backup if there is a STOP line that was not there and explained before. One exception: payments that were disputed before 4344 now show as "disputed payments without evidence". Settle those in step 10 instead. No user writes are lost at this point, so this is the cheapest moment to go back. After a restore, start the server that [step 6 below](#after-a-restore) names.
10. Settle payments before any server starts. Compare every row in `rent_buddy_payment_refunds` that is `requested` and has no `refund_ref` with the provider, and record what the provider shows (N2). Then, as the database owner, run the first query, settle every line it lists as the header of 4344 describes, and run the second. It must not raise an error.

    ```sql
    SELECT * FROM public.rab_dispute_findings();
    SELECT public.rab_require_settled_disputes();
    ```

    On a target where 4320 ran before 4347, also run `recoverTrailChargebacks.ts` as 4347 describes.

    Then settle payouts. List every `planned` or `held` payout without a `payout_ref` that has `failure_code = 'no_answer_recorded'` or a `first_dispatch_attempted_at`. Compare each with the provider and record the result. Release's [reconciliation query](../../../artifacts/api-server/sql/rab-dispute-payout-reconciliation.sql) finds only those with release's mark, so it does not replace the list. Payouts stay off until 4394 is applied, each of these is settled, and the database owner enables them.
11. Merge the commit from step 7 that lifts the hold. Then enable "CI (live DB)" again and run it once on `main`. Its dry run must say `0 pending`. This comes after step 10 because the workflow's own tests write to the database. Do not leave it out: while the hold is on `main`, the next ordinary migration is refused with `RELEASE HOLD`, although the release is already applied.
12. Start only the merged server from step 3 of the reconciliation. Do not start the unmerged release server, PR 827's server or any older one on this database. PR 827's server and the one on `main` would keep running, but they cannot record a dispute (F27), can pay out a booking under a Finance hold (F28), mark Trail fare payments and disputes as handled without recording them (N1), and store no notice, safety alerts included (N20). PR 827's server also has N8 to N14. The unmerged release server fails on bookings with PR 827's terms (F34) and can push mention text that was withdrawn (N5). Payouts could be sent twice if both kinds of server have run (F26). Before opening access, confirm one guarded notice, the retirement of its claim and one push retry, as rollout step 3 of the [cutover procedure](../rc-notification-cutover/README.md#rollout) says. A refused notice is only logged, so nothing else would show the fault.

**If a fault appears once writers are running**, use the first of these that fits:

1. Switch the feature's flag off.
2. Deploy a corrected merged server.
3. Suspend one feature with its pair of scripts in `db/rollback/`, if the fault is in one of the four below. The file that ends in `-rollback.sql` suspends and the one that ends in `-resume.sql` resumes. The rule in step 5 does not apply to these four, because they leave the objects in place on purpose. They take away the server's right to call the feature's functions and give it back later. The schema, the history and the receipt stay, so the planner does not apply the file again.

   | Migration | Feature | Before suspending | Before resuming |
   | --- | --- | --- | --- |
   | 4336: [suspend](../../../db/rollback/2026-12-16-4336-event-menu-audience-rollback.sql), [resume](../../../db/rollback/2026-12-16-4336-event-menu-audience-resume.sql) | Event menus | Pause and drain event menu actions. Until the resume, the app's Pulse events list and a trip's nearby events are unavailable as well: `event_menu_legacy_list` is suspended with the actions | The script checks the function bodies, and that clients cannot call them |
   | 4338: [suspend](../../../db/rollback/2026-12-18-4338-postcard-shell-receipts-rollback.sql), [resume](../../../db/rollback/2026-12-18-4338-postcard-shell-receipts-resume.sql) | Postcard creation | Stop its writers, then `SET rumazi.postcard_writers_paused='on'` | The same |
   | 4339: [suspend](../../../db/rollback/2026-12-18-4339-group-call-presence-rollback.sql), [resume](../../../db/rollback/2026-12-18-4339-group-call-presence-resume.sql) | Group voice calls | Stop its writers and keep new group calls blocked until the resume has finished. End all live group voice rooms, then `SET rumazi.group_call_writers_paused='on'` | The same. The script also refuses while a group room is open, so wait until `SELECT count(*) FROM public.call_sessions WHERE call_type='group_voice' AND status IN ('active','ringing')` returns 0 |
   | 4341: [suspend](../../../db/rollback/2026-12-16-4341-event-menu-qualified-signals-rollback.sql), [resume](../../../db/rollback/2026-12-16-4341-event-menu-qualified-signals-resume.sql) | Event menu signals | Pause the shadow readers and new opt-ins | The script checks nothing. Check the receipt, the function bodies and the grants first |

   The two scripts for 4338 and 4339 refuse if the receipt, a function body or a permission is not exactly as expected. The `SET` records your word that writers have stopped. It stops nobody. Run the resume script before the callers start again, and never run the original migration again. The replay workflow suspends and resumes 4338 and 4339 on a clone ([event-roundtrip.mjs](event-roundtrip.mjs)). I ran the pairs for 4336 and 4341 once by hand on a local copy of the clean release through 4386. In all four cases the catalog and the receipts came back unchanged. Nobody has tried any of them on a hosted database.
4. Write a new forward migration, and replay it here first.
5. Use a single rollback file from `db/rollback/` only if [rollback.csv](evidence/rollback.csv) shows that it ran, that every fact returned and that it drops nothing, and only for the newest applied file. Then look at the receipt column. If the receipt stays, the planner will not apply that file again. If the script removes it, as happens for 154 of the 162 files through 4505, the next planner run applies the file again and undoes the rollback. Hold every apply run, including "CI (live DB)", for as long as the rollback must last. The verifier prints STOP for a partly recorded history until then.
6. <a id="after-a-restore"></a>Stop all writers and restore. Everything written since the backup is lost, so deal with four things by hand:
   - **Money.** A restore does not undo what already happened at the payment provider. Compare every payment, refund, payout and dispute since the backup with the provider before payment workers start again. The provider does not know what was returned or settled by hand, for a Trail or for a Buddy booking. For that, follow ["Money returned by hand"](../rc-capture-withdrawal/DRAIN.md#money-returned-by-hand) before any API process starts.
   - **Erased accounts.** They come back with the backup. Before the restore, export the list of accounts erased since then, and erase them again before opening access.
   - **Notifications.** Before the workers start, remove the entries in the restored `push_retry_queue` that were sent after the backup. If the backup was taken after 4362, check `notification_dispatch_pending` too.
   - **The server.** Start the build that ran before the apply, not the merged one. Without the receipts of 4362 and 4387 the merged server stores no notice, safety alerts included. Start it only after the release files are applied and recorded again. Payout workers stay stopped until 4394 is applied and every listed payout is settled.

Never delete receipts by hand and never drop the other branch's objects. Of the operations listed under [Operations that cannot be undone by SQL](#operations-that-cannot-be-undone-by-sql), only 4054, 4057 and 4223 can be reversed with SQL.

This plan and the rest of this report were reviewed before they were first published. The changes for decision D1 came later and have not had that review. Four AI reviewers looked for mistakes in the rollback plan, the money statements, the facts and the repository rules. Four others then checked each objection against the source. They confirmed 49 of 50, and every one is corrected here. No person has rehearsed the plan on a hosted database.

## What is not established

- How the release suites do in one complete hosted run. Every file has a result on `shared-ci`, `pr827-first` and `merged`, [from one Mac](#every-release-suite-on-both-mixed-histories-december-28). The changed suite jobs have not run in GitHub Actions yet, nor has their new `merged` control.
- The live state of any shared target. Grants, triggers, function bodies and row counts there must be read with the verifier by someone with access.
- Who applied the 53 files to shared CI, and whether servers from both branches run against one database.
- Behaviour with real data. The rows here are synthetic and few.
- With the local baseline reference rows, 2970 now runs in order. PostgreSQL 16.15 still lacks the PostgreSQL 17 MAINTAIN privilege required by 2490. The CI image lacks the vector extension for 3982.
- Merge results for the 236 server and app files both sides changed. Statements about a merge come from reading both versions.
- Mobile screens and devices. Nothing here was tested on a phone.

## Run it again

One command repeats everything: all seven orders on PostgreSQL 16 and 17, the planner's own command on a merged tree, the target verifier, the proposals, the rollback rehearsal and both branches' database suites.

```bash
gh workflow run migration-crosswalk.yml --repo portava/portava.app --ref <branch>
```

`<branch>` must hold this directory and the final set of migrations. Pushes to the release candidate that change migrations, rollback scripts, this directory or the replay workflow run the seven orders and comparisons on PostgreSQL 16 and 17. So do changes to the planner, the replay base and the scripts that build it. A red `indirect-tables.csv` can also come from an earlier server change, because the comparison reads the server code and server changes do not start the replay. On the release branch the full suite matrix requires manual dispatch. On `claude/rc-migration-crosswalk`, a push that changes the suites workflow or a `*suite*` file in this directory starts it too. The suites workflow works only while the release tree lacks at least one of PR 827's suites. Six are left. New release files enter the replay automatically. If PR 827 moves, change `PR827_SHA` in both workflow files.

The suites also run on one computer, Linux or macOS. Put PR 827's tree with its packages in `pr827/`, apply [the fixture patch](mixed-fixtures.patch) there before its suites run on a mixed order, and have PostgreSQL 16 with PostGIS and pg_cron on the `PATH`. `TRIPS_LOCAL_POSTGREST` names the PostgREST program. On macOS also set `LC_ALL=en_US.UTF-8`. `SUITES_PORT` and `SUITES_LIMIT` replace the ports and the time limit of each file. `rabDuplicateDecisions` alone needed about 40 minutes here, twice the normal limit.

```bash
CROSSWALK_CANDIDATE=yes OUT=<folder> SUITES_LIMIT=150m bash docs/qualification/migration-crosswalk-dec18/run-suites.sh pr827-first release 3
CROSSWALK_CANDIDATE=yes node docs/qualification/migration-crosswalk-dec18/compare-suites.mjs --in <folder> --control merged
```

`merged`, the control, runs the same way.

A rerun on a changed set is meant to fail the first time, because the committed evidence is the record:

1. Read every `::error::` line. Each is a result that is new or gone, a file nobody recorded, or work that did not run.
2. Review both summary artifacts. If the changes are correct, use the CSV files and `verify-target.sql` from `crosswalk-summary-pg16` for the common record. Keep the PostgreSQL 17 copies of `files-release.csv`, `indirect-tables.csv` and `rollback.csv` in `evidence/pg17/`. The rehearsal must match both the local record and the [approved file list](#approved-file-list-and-release-hold). Each check remains independent. Migration 2490 requires PostgreSQL 17. The PostgreSQL 16 baseline retains two extra relation grants on `user_stamps` before 4399, so the files affected by their removal must match each version exactly. In the 3520 failure message, compare the same role and column pairs in sorted order, preserving duplicates. Review any new verifier stops before replacing verifier output.
3. Run the command again, because the first run tested the old verifier. Both replay jobs and the release suites on the clean order must then pass. The separate plan check must also pass. A suite job with an entry in [known-suite-failures.csv](known-suite-failures.csv) stays red, and so does the final suite comparison. In those jobs, check that the log has no `::error::` line.

The replay rejects an unknown, drifted or unproven receipt for the two input trees. The six controlled changes, the control for each file from 4407 on and the two limited roles must produce their specific stop reasons and the original verdict must return after undo. Expected findings about the mixed permissions and payout fixture remain visible.

A suite job fails when a suite file is missing or reports nothing, when a test is skipped or is marked todo without being in the list, when the runner is cut short or stops without naming a failure, and on any failed test. It also fails when the replay underneath did not finish. A failure listed in [known-suite-failures.csv](known-suite-failures.csv) still leaves the job red, but prints no `::error::` line. The list also holds the expected error text. Entries with `todo` in the finding column are tests that their authors marked as unfinished. The job prints each by name and says whether its checks pass, and that alone does not make it red. An entry for a test that is no longer marked is an error. A listed test that fails with a different error is an error, and so is an entry that no longer fails. Two causes that raise the same text look alike, which matters for the two `discoveryRequestEventClock` entries. A behaviour check on every order therefore records that signed-out and signed-in clients still have none of that access. Nothing in that list is waived. Each entry names the finding or decision that explains it. The job check and the final comparison use the same rules and the same list. Both end with 0 when everything passed, 3 when only listed failures remain, and 1 for anything else, including a script that stops before the suites were judged.

Earlier versions of these jobs could pass with failed suites inside. [Run 50263372673](https://github.com/portava/portava.app/actions/runs/50263372673) is an example: two of its green jobs hold five failed tests each.

The [replay workflow](../../../.github/workflows/migration-crosswalk.yml) and the [suites workflow](../../../.github/workflows/migration-crosswalk-suites.yml) use no secrets. The scripts accept only `postgresql://<user>@127.0.0.1:<port>/<database>` with nothing added, and they ignore every `PG*` variable, because either can send `psql` to another server.

| File | Purpose |
| --- | --- |
| `replay.mjs`, `run-arm.sh` | Replay one order and record what each file did |
| `trees.mjs` | Reads both migration trees, also after PR 827's files have been added to the release tree |
| `catalog.sql`, `fixture.sql`, `scenarios.sql` | Fingerprint, synthetic rows and behaviour checks |
| `verifier-rows.sql`, `verifier-evidence.mjs` | Test the target check itself |
| `function-checks.sql`, `prepare-plan-copy.sh`, `plan-diffs.sh` | Give the plan-only schema differ a separate copy it can read |
| `compare.mjs`, `evidence-rows.mjs`, `plan-merged-tree.mjs` | Three-way comparison, the rows it records, and the planner's answer for a merged tree |
| `planner-command.mjs`, `compare-command.mjs` | Run the planner's own program on a merged tree, and compare the result with the `merged` order |
| `local-database.mjs` | The only way a script here may open a database |
| `recheck-postconditions.mjs` | Run every migration's own final check again at the end, with each branch's list of replaced checks |
| `check-successors.mjs` | Check on a mixed database that the replaced final checks still reject 21 wrong grants and switches |
| `check-service-boundary.mjs`, `service-boundary.sql` | Decision D1: list the database code that runs with the server's own privileges on the limited tables, run what the server does with them, and scan the server source |
| `compare-booking-dates.mjs` | Run PR 827's two booking suites with the bookings two days apart, to isolate D6 |
| `event-roundtrip.mjs` | Roll back or pause eleven event, Memory, postcard and group call migrations on a clone, then bring them back |
| `*.test.mjs` | Tests for the scripts, the target check's controls and this report |
| `run-suites.sh`, `suite-results.mjs`, `check-suites.mjs`, `compare-suites.mjs` | Run both branches' own database suites on replayed databases, and judge them |
| `make-verifier.mjs`, `verify-target.sql` | Generate the target check. CI fails if the committed copy is stale |
| `make-catalog-check.mjs`, `verify-target-catalog.sql` | Generate the second target check, for the objects that roadmap rows 98, 99, 129, 147, 166, 169, 195, 200 and 393 need. The database suite `targetCatalogCheck.db.test.ts` runs the script and fails if the committed copy differs |
| `target-check-reference.md` | What both target checks print on a complete local database |
| `payout-pause.sql`, `payout-pause-check.sql` | Rehearse a temporary dispatch pause during D3. On four local mixed orders through 4386, both workers' first claims and attempts against an existing clock were blocked, a receipt could settle, and removing the pause restored the first claim. This runs only inside a rolled-back transaction. It cannot stop requests already in flight or replace draining workers and choosing one sender. |
| `payout-clock-check.sql` | Test proposal F, and show the three cases it leaves open |
| `rehearse-rollback.mjs`, `data-snapshot.mjs` | Run the repository's rollback files on a disposable replay, then restore a backup, compare it and apply the pending files to it again |
| `rollback-files.mjs` | Which rollback script belongs to a migration, the settings that say its writers are paused, and the two orders that guides write down |
| `run-again-and-return.mjs` | On a copy of a replay: run the newest files a second time, then take them back newest first, and in each order a guide writes down, and let the planner put them back. It says what each rollback leaves behind. Not part of the workflow. Start the server with `cron.database_name=postgres`, or it cannot be copied |
| [Proposal generator](propose-plan.mjs) | Rebuild the held [deployment proposal](dec29-proposal-with-4485.csv) from a completed rehearsal |
| [Plan verifier](verify-release-plan.mjs) | Compare the run with the separate pin of the [162-file qualification](jan01-local-4505.csv), and then with the approved 160-file list |
| [Qualification tests](verify-qualification-plan.test.mjs) | Hold the current files and both local rehearsals to the [162-file qualification](jan01-local-4505.csv), and the approved rows to the [160 files](dec29-local-4501.csv) |

## Runs

| Run | Tree | Result |
| --- | --- | --- |
| [50255175040](https://github.com/portava/portava.app/actions/runs/50255175040/job/155000768462) | release, December 18 | The shared evidence this work started from: 53 recorded files missing from the tree, 65 pending |
| [50268675530](https://github.com/portava/portava.app/actions/runs/50268675530) | `0d7dd44cb`, through 4384 | All six orders applied on PostgreSQL 16 and 17, and the restore matched. The jobs are red because no evidence had been recorded yet and the schema differ gave no plan |
| [50263372673](https://github.com/portava/portava.app/actions/runs/50263372673) | `9c2835c2d` | An early run of the suites, cancelled. Its green jobs hid failed tests, as described under [Run it again](#run-it-again) |
| [50268675663](https://github.com/portava/portava.app/actions/runs/50268675663) | `0d7dd44cb`, through 4384 | The suites, cancelled before all jobs ended. PR 827's five failures on `shared-ci`, and the two `postconditionAmendments` failures there |
| [50274838957](https://github.com/portava/portava.app/actions/runs/50274838957) | `c88363d32`, through 4385 | On PostgreSQL 16 and 17 all six orders applied and matched the recorded evidence, and the target check came out unchanged. On 17 the schema plan, the rollback rehearsal and the restore also passed: 57 rollback scripts ran, 282 facts did not return, and the restore matched all 25,503 facts and 1,071 receipts |
| [50277011546](https://github.com/portava/portava.app/actions/runs/50277011546) | `5705d5a7f`, through 4385 | Passed on PostgreSQL 16: all seven orders applied, proposal G gave exactly the four recorded grant differences, every comparison matched the evidence of that commit, and the restore matched all 25,505 facts and 1,072 receipts. On PostgreSQL 17 the seven orders, the comparison, the target check and the planner passed too. The schema plan and the restore then failed, because the extra database servers they need did not start |
| [50285605944](https://github.com/portava/portava.app/actions/runs/50285605944) | `ee9b7b9a6`, through 4386 | All seven orders applied on both versions. All 67 rollback steps ran on each and left 227 catalog differences and 41 receipts. The restores matched 25,505 facts on PostgreSQL 16 and 25,503 on 17, plus 35 populated tables and 1,072 receipts on each. PostgreSQL 17 passed. The PostgreSQL 16 plan step failed starting its second copy after the event round trip. This run did not retain the startup cause. The dependent suites were skipped. |
| [50278635491](https://github.com/portava/portava.app/actions/runs/50278635491) | `5969a1b71`, through 4385 | Failed on PostgreSQL 17 in the same step: a second server did not start. The seven orders and the restore passed. The server's own log was not kept, so the cause is not proven. Too many servers running at once is the likely one. The workflow now stops the three that no later step reads, and prints the log if a server does not start |
| [50307635779](https://github.com/portava/portava.app/actions/runs/50307635779) | `cf3aba34f`, through 4390 | Passed on PostgreSQL 16 and 17, before D1. All seven orders applied and matched the evidence of that commit. `shared-ci-g`, the order without 4383, applied 241 files. All 70 rollback steps ran and left 272 catalog differences and 41 receipts. The restores matched 25,507 facts on 16 and 25,505 on 17 |
| [50277212864](https://github.com/portava/portava.app/actions/runs/50277212864) | `5705d5a7f`, through 4385 | Failed. The four jobs with PR 827's suites finished. They pass on PR 827 alone. They fail the five listed tests on `pr827-first` and on `shared-ci`, and two of them on `shared-ci` with the proposals. All four release suite jobs were [cut off at their 90-minute limit](#the-hosted-job-that-was-cut-off), the clean release included |

| [50362054567](https://github.com/portava/portava.app/actions/runs/50362054567) | `eee51478b`, through 4390 | The suites after D1. PR 827's suites finished: 26 of 26 on PR 827 alone, and 24 with the two D6 failures on the three mixed orders. All five release jobs were [cut off at three hours](#what-stopped-the-next-hosted-run) |
| [50373281903](https://github.com/portava/portava.app/actions/runs/50373281903) | `ea0690e76`, through 4390 | Passed on PostgreSQL 16 and 17 with 4383 left out: all seven orders, the comparisons, the target check, the rollback rehearsal and the restore |

The [evidence notes](evidence/README.md) say where each recorded file comes from.

## Trip chat recovery and media checks

If a server older than 4326 has run, use the procedure in [the earlier server recovery file](../../../db/rollback/2026-12-29-4329-chat-starts-after-previous-server.sql) in place of the ordinary 4329 departure resume script. The latter can hide messages written after a traveler returned. The rehearsed files remain unchanged. See [the catalog check](target-check-reference.md) for the extension and trigger from 3982.
