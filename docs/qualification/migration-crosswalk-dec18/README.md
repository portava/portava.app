# Migration crosswalk: PR 827 and PR 832, December 18

Roadmap 36 and 387. This compares the 53 migrations that exist only in PR 827 (`6417cb3cc`, files 4044 to 4096) with the 189 that exist only in the release branch (`9d4f743c2`, files 4075, 4076 and 4200 to 4390). Both trees share the same 901 migrations through 4043 and the same `ORDER_OVERRIDES.json`, byte for byte.

Replays use disposable PostgreSQL clusters and synthetic rows, locally and in GitHub Actions. The runs table distinguishes the tested revisions. No shared or production database was read or written. The SQL under `proposals/` is not a migration, claims no number and has been applied to nothing. Release migration 4387 has since adopted proposal C.

## Result

- **The two histories apply together.** All seven orders apply through 4390 on local PostgreSQL 16.15 and through 4387 on PostgreSQL 17.11. GitHub Actions confirmed all seven applies and backup restores through 4386 on PostgreSQL 16 and 17. The PostgreSQL 16 comparison job failed during plan preparation. The seventh order separately tests the planner’s handling of 4383.
- **One real schema conflict.** Release 4383 gives the server role back four privileges that PR 827 removes on purpose. Which side wins depends only on whether 4383 runs after the PR 827 files. On shared CI it would, so PR 827's protection would be lost. The release branch's planner now refuses that, using this comparison's first results.
- **The planner refuses three situations, and all are right.** It refuses shared CI's 71 pending files while 4383 is among them. It refuses a target that has PR 827's files and still waits for release's, for the same reason. It refuses a merged checkout on a fresh database, because of 4383 and because two pending files share prefix 4075 and two share 4076. `check:migration-prefixes` refuses the prefixes too.
- **Each branch's own tests fail on a mixed database.** 5 of the 26 tests in the 11 suite files that only PR 827 has fail there, and pass on PR 827 alone. Of the 119 release tests in the eight suites I ran, one fails on each mixed database, because of D1. Until those suites were reconciled it was 17. No job that runs all 257 release suite files has finished yet, on any order. One of those jobs got through 228 files before its time limit and shows 12 more failures caused by PR 827's migrations. [The causes are below](#pr-827-tests-that-fail-on-a-mixed-database).
- **The larger risk is in the server code.** Both sides built payout, refund, dispute, tagging, tour route and Trail visibility rules separately. Three of these are rated high and all three concern money. See [findings.csv](findings.csv).
- **There is no SQL rollback for the whole set.** The 71 pending files share 70 rollback scripts because 4362 and 4387 roll back together. Running all 70 on the paused disposable database left 272 catalog differences and 41 receipts. A restore is the only complete way back. [The ordered plan is below](#rollback).
- **The ledger check and `certify:migrations` stay red on shared CI until PR 827's files are in the tree.** Applying the 71 files does not fix either. [Details below](#what-keeps-the-ledger-check-red).
- **The release files need release's server.** With 4387 applied, PR 827's server and the one on `main` cannot store any notice, safety alerts included (N20).
- **Do not apply the 71 pending files to shared CI yet.** Decisions D1 to D3 below come first. CI applies whatever is pending as soon as a tree reaches `main`, so [switch that off first](#rollback).

## What ran

The following counts include 4390. The hosted runs listed below identify their own migration sets. Stop every older payout worker before upgrading, and do not start it again. Review [the payout recovery procedure](../../../artifacts/api-server/src/scripts/reconcile-payout.md) before the merged server's payout worker starts.

| Order | Files applied | Why it was tested |
| --- | --- | --- |
| `release` | 189 | Clean replay of the candidate. The control. |
| `pr827` | 53 | PR 827 alone. The second reference. |
| `pr827-first` | 53, then 189 | The candidate on top of the other branch's history |
| `shared-ci` | 118 (4200 to 4317), 53, then 71 | The order the CI logs show for the shared CI project |
| `release-first` | 189, then 53 | The other way to apply a merged tree to a fresh target |
| `merged` | All 242 in filename order | What `local-db/up.sh` runs from a merged checkout |
| `shared-ci-g` | 118, 53, then 70 | What proposal G does on shared CI: one tree with both sets of files, and 4383 left out |

Both branches' database suites are meant to run on the clean orders, on `shared-ci` and on `pr827-first`. What has run so far:

- **PR 827's suites.** The 11 files that only PR 827 has ran in GitHub Actions. [All 26 tests pass on PR 827 alone](https://github.com/portava/portava.app/actions/runs/50277212864). The same five fail on [`pr827-first`](https://github.com/portava/portava.app/actions/runs/50277212864/job/155074073737) and on [`shared-ci`](https://github.com/portava/portava.app/actions/runs/50277212864/job/155074073891).
- **Release's suites.** No job has completed on any order, the clean release included. Eight of the 257 files have a full result on every order, from my own machine. One hosted job got through 228 files on `pr827-first` before its 90-minute limit, [described below](#the-hosted-job-that-was-cut-off).
- **The 24 suite files PR 827 changed that both trees have.** Seven of them are among those eight, and release's versions now cover both histories. The other 17 need the API packages. Release's versions of them have run on a mixed database only in that hosted job, and PR 827's versions have not.

### PR 827 tests that fail on a mixed database

Each passes on PR 827 alone and fails in `pr827-first` and `shared-ci`, the two mixed orders the suites ran on. Four of the five stop at a D1 privilege, which needs 4383 to run last. So three of them should pass in `release-first`. `creatorBookingRates` has a second cause, and it stays red on every mixed order until D6 is settled as well.

| Test file | Failing check | Cause | Decided by |
| --- | --- | --- | --- |
| `discoveryRequestEventClock` | the server role must not read `recommendations` directly | 4383 grants it back | D1 |
| `discoveryRequestEventClock` | the server role must not read `discovery_shadow_serves` directly | 4383 grants it back | D1 |
| `creatorBookingRates` | first: the server role must not insert into `creator_rule_versions` | 4383 grants it back | D1 |
| the same test | then: two confirmed bookings for one host on one day, with no start time, are accepted | `rab_active_booking_no_overlap` from 4200 and 4202 refuses the second | D6, finding N6 |
| `trailRetentionBoundaries` | the server role must not read `discovery_admin_audit_events` | 4383 grants it back | D1 |
| `verifiedTourUse` | three tour bookings for one host on one day are accepted | `rab_active_booking_no_overlap` from 4200 and 4202 refuses the second | D6, finding N6 |

The [December 18 hosted PR 827-first run](https://github.com/portava/portava.app/actions/runs/50277212864/job/155074073737) applied 237 files and reported all 11 expected test files. Its five failing tests are the ones in this table, and no others. With proposals A, C, D, E and F applied to `shared-ci`, [the same suites](https://github.com/portava/portava.app/actions/runs/50277212864/job/155074073821) gave 24 passes and 2 failures. Proposal A settles D1, so `creatorBookingRates` gets past its first cause and stops at the overlap rule, like `verifiedTourUse`. Neither the tests nor the rule should change before D6 is decided. Keep the mixed database release on hold.

D1 belongs to whoever owns Discovery retention and creator rates. D6 belongs to the Rent a Buddy product owner. I changed none of these tests.

#### D6 booking dates checked separately on December 18

[Compare booking dates](compare-booking-dates.mjs) reads the two original suites and their database helper from commit `6417cb3cc`. It runs each original, then repeats every assertion with the same host and bookings spaced two days apart. Only the fixture dates change. Approval, publication, admission, confirmation and revision clocks stay intact. The pinned suites and their CI results remain unchanged.

| Disposable PostgreSQL 16.15 replay through 4387 where applicable | Original tour / rates | Separate dates tour / rates |
| --- | --- | --- |
| PR 827 alone | pass / pass | pass / pass |
| Release first, then PR 827 | overlap / overlap | pass / pass |
| Shared CI with proposal G | overlap / overlap | pass / pass |

All four rejections named `rab_active_booking_no_overlap`. Both mixed histories here preserve the creator privilege boundary. The comparison cannot clear D1 in an order where 4383 restores direct inserts. On a disposable replay set `LOCAL_DB_URL` and the expected `PORTAVA_TEST_CLUSTER_ID` from the harness, then run `node docs/qualification/migration-crosswalk-dec18/compare-booking-dates.mjs mixed` from the repository root. Use `pr827` for the control. The pinned commit must be available locally.

The mounted API suites `rabLifecycleTransitions.test.ts` and `rentABuddy.test.ts` passed 241 tests. Injecting SQLSTATE 23P01 at the final write returned HTTP 409 with `schedule_conflict` on open-request acceptance, appointment acceptance and plan confirmation. D6 still needs a product decision on simultaneous group tours. Until then the release retains its occupancy constraint and the original same-day tests remain red on those mixed histories.


### Release tests that fail on a mixed database

I ran eight release suites on local PostgreSQL 17 copies of six databases. On a mixed database the [runner](run-suites.sh) tells the tests where PR 827's migrations are, so they expect what the replayed history should give.

| Database | Passed | Failed | What fails |
| --- | --- | --- | --- |
| `release` | 119 | 0 | |
| `shared-ci` and `pr827-first` | 118 | 1 | `discoveryRlsExplicitPolicies` R6: the server role can read `discovery_shadow_serves` directly, because 4383 ran last |
| `release-first`, `shared-ci-g`, and `shared-ci` with proposals A, C, D, E and F | 118 | 1 | `serviceGrantRepair`: it expects 4383's four grants, which PR 827's limits or proposal A took away |

Both causes are D1. Whichever side wins, one of the two tests has to change with it. [known-suite-failures.csv](known-suite-failures.csv) lists them, and each still counts as a failure.

The eight files are `placeCopiesClientColumnGrants`, `postMediaWriteBoundary`, `postsClientColumnGrants`, `postsReleaseTimingColumns`, `clientSequencePrivileges`, `discoveryRlsExplicitPolicies`, `postconditionAmendments` and `serviceGrantRepair`. Until `151fe9a52` the same eight gave 17 failures on `shared-ci` and on `pr827-first`: 12 because of what 4047 does to `post_media`, 3 because three PR 827 functions are closed to the server role, 1 because two of its sequences are, and 1 because of a policy from 4052.

### Release replay after reconciliation

The production planner checks the SQL digests when reasserting the historical media and private helper rules. The tests preserve the original media attachment checks on release, require the restricted author edits on mixed copies and check migration 4355's refusal of saves to pending places on both. The expected permissions come from the selected replay history.

On PostgreSQL 16.15, all 71 amendment tests passed on release, merged, PR 827 first and shared-ci-g. The merged and shared-ci-g copies previously failed five each. At `151fe9a52` the six related suites passed 47 of 47 on both release and shared-ci-g. On merged and PR 827 first, 46 passed on each and R6 refused the restored raw read. On a separate merged copy with proposals A, C, D, E and F, all eight suites together passed 118 of 119. Only the 4383 repair test failed because A had removed the four grants. That copy was a simulation, and no proposal was deployed. The checks do not settle the rollout decision.

### The hosted job that was cut off

[The release suites on `pr827-first`](https://github.com/portava/portava.app/actions/runs/50277212864/job/155074073811) ran on `5705d5a7f`, before the suites were reconciled. The job reached its limit of 90 minutes with 228 of 257 files reported: 2,416 tests passed and 97 failed. The limit is now three hours. No clean release job has finished to compare with, so this sorts the 97 by their own messages:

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

So 12 failures in six more suites come from PR 827's migrations. They are not in [known-suite-failures.csv](known-suite-failures.csv), because they have not run on the current tree.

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
| Grants on tables and views | 56 | 3 | 3, or 7 in `release-first` |
| Grants on columns | 3 | 0 | 14 |
| Grants on functions | 186 | 0 | 0 |

Every extra object comes from PR 827. All four mixed orders give these same counts, except for the four grants in D1. The ledger holds 1,090 receipts after a clean release and 1,143 in every mixed order, including skip records. No replay changed a receipt that was already there.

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

A list of shared objects misses these. A trigger or rule from one branch can refuse, or quietly change, a write from the other branch's server. There are 54 such tables, listed in [indirect-tables.csv](evidence/indirect-tables.csv) with the files and writes involved. Each was read in both trees.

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

The unsafe and the overpaid case can be closed in two ways, and both belong to D3. Either one server sends payouts and the other's claim is closed. Or every claim through 4082 writes release's mark and checks the balance, whatever the clock says. Neither closes the stuck case. It needs only one sender, and it happens wherever 4082's clock decides: with F, or when every claim goes through 4082. Until D3 is settled, keep both workers stopped. [payout-pause.sql](payout-pause.sql) rehearses a trigger that blocks both.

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

1. **4383 against 4053, 4059, 4075 and 4076.** Whichever runs last decides four `service_role` privileges: SELECT on `discovery_admin_audit_events`, `recommendations` and `discovery_shadow_serves`, and INSERT on `creator_rule_versions`. In `pr827-first`, `shared-ci` and `merged`, 4383 ran last and gave them back. In `release-first` it ran first, and they stayed removed. On a clean release 4383 changes nothing.
2. **The two 4075 and 4076 pairs.** Their SQL touches different objects, and the results match in either order. Only the planner and the prefix gate object to them.
3. **Files that refuse to apply while certain rows exist.** 4200 refuses while one host has two overlapping active bookings, which PR 827's database allows. 4380 refuses while reviewer credits are repeated, 4381 while a person holds two live copies of a stamp that may be held once, and 4384 while a refused Roam request also has an admission. 4385 refuses while a Trail payment was claimed and has no outcome on record, and an ordinary open hold counts as claimed. All of them stop cleanly, and the verifier counts the rows first.
4. **Column position in `rent_buddy_bookings` and `rent_buddy_monthly_payouts`.** It differs by order. It matters only to code that inserts without naming columns.

Those four grants and the two column orders are the only differences between the mixed orders. [between-orders.csv](evidence/between-orders.csv) lists them.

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

[findings.csv](findings.csv) lists 61 findings: 3 high, 15 medium and 43 low. Its last column says how each was checked. The high and medium ones are here.

| | What goes wrong | What a merge must do |
| --- | --- | --- |
| **F27, high** | After 4344, PR 827's payment worker cannot record a first dispute, a win that ends one, or a new loss. | Keep release's dispute code. Carry over PR 827's dispute proof, its account check and its hold for a loss with no usable amount. |
| **F28, high** | Only release's `payouts.ts` respects a Finance settlement hold. Keep PR 827's version, and a held booking can be paid in full. | Combine both eligibility checks, at planning and again just before sending. Proposal E adds a database rule. |
| **N1, high** | PR 827's webhook worker marks Trail fare payments, refunds and disputes as handled without recording them. Release then skips them as duplicates. | Use release's `webhookProcessor.ts` as the base. Never run PR 827's worker where Trail fares exist. |
| F26 | Each server marks a possibly sent payout differently and counts a different 23 hours. | Let one server send payouts, with one clock. Decision D3. Proposal F alone is not enough. |
| N2 | PR 827 sends a refund while its row still says `requested`, and does not put the request key on the provider's refund. Release reads `requested` as never sent and cannot find the first refund, so it may send it again once the provider has forgotten the key. | Reconcile every such refund that has no provider reference before release's code runs. |
| N3 | Release ignores a lost dispute with no readable amount, and both appeal statuses. | Carry over PR 827's dispute parsing, and decide how 4344 stores a loss with no amount. Its evidence requires one, and it refuses PR 827's hold as written. |
| F30 | The two sides reverse held commission on a refund by different rules. | Keep release's exact-fee step. Decide which rule applies to held commission. |
| N7, F01 | 4383 undoes four of PR 827's access limits and misses a fifth, on `ranking_debug_samples`. | Decision D1: proposal G, or A where 4383 has already run. Or keep release's access with proposal B. |
| F02 | 4053 permanently reduces old Trail audit detail. | Accept the loss, or export the rows, before 4053 runs on another target. |
| F10 | Release shows trip crew a route that PR 827's SQL and owner decision 9 keep private. | Decision D4. |
| F12 | Approving a studio edition leaves the tour route on the old package. | Decision D5. |
| N6 | Release's database refuses a host's active bookings when their hours overlap, set-up time included. A booking with no start time counts as at least 24 hours. PR 827's database has no such rule; its server compares hours only when a host accepts. | Decision D6. |
| N16 | The earlier release tests assumed a single history for media grants, sequences and Trail policies. | The reconciled checks now use the replay history. Run the remaining suites and settle D1. |
| N20 | With 4387 applied, PR 827's server and the one on `main` cannot store any notice, safety alerts included, or retry a push. | Run only the merged server on such a database, with release's way of storing notices and PR 827's consent checks added to it. Stop the old retry workers first. |
| N21 | 4082 fixes a payout's amount once its 23 hours start. Release corrects the amount just before it sends. On a database with both, a payout whose amount has changed is never sent. | Decide under D3: allow a new amount while nothing has been sent, or cancel the payout and plan it again. |
| F21 | Release accepts mentions that PR 827's trigger then refuses, so they vanish without notice. | Keep PR 827's tagging rule and its error mapping in `routes/tags.ts`. |
| F22 | Merging both caption features as written would draw links on the wrong characters and expose a withheld handle. | Redact first, then shift the saved ranges by the same amount. |

## Decisions needed

| | Decision | Choices |
| --- | --- | --- |
| D1 | Who may read raw expired Discovery rows and Trail audit rows, and publish creator rates alone? | Keep PR 827's limits: merge its bounded readers, then leave 4383 out with proposal G. Or keep release's access: remove the planner's refusal, apply 4383, then proposal B. Until one is chosen, none of the 68 files can be applied to shared CI. |
| D2 | How does a merged tree reach a fresh database? | Apply release from a checkout without the PR 827 files, then PR 827 from the merged checkout. That works today and leaves PR 827's limits in force. PR 827 first is refused until D1 is settled. Or renumber the release 4075 and 4076, but only after every target's ledger shows they were never applied. Without renumbering, `check:migration-prefixes` needs both pairs recorded (step 2 below). |
| D3 | Which payment server is the base, and which payout clock? | The evidence supports release's webhook, refund and dispute code as the base, with PR 827's held commission checks, dispute parsing and dispatch claim carried over. If 4082's claim is carried over, the clock is 4082's column, because the claim enforces it and moves `updated_at` on every retry. Release's use of `updated_at` is a choice only without that claim. The claim also needs 4386's balance check. Two more questions follow from 4082's clock. How is a payout that the provider turned away sent or settled once its clock is 23 hours old? And may a payout's amount still change after its clock has started, while nothing was sent, or is the payout cancelled and planned again (N21)? The owner decided on 18 December: release's worker and its 23-hour policy stay, and 4082's claim is not carried over. Migration 4394 refuses that claim and marks every payout that PR 827's server may have sent. Finance settles those from the provider's records with [reconcile-payout](../../../artifacts/api-server/src/scripts/reconcile-payout.md), and nothing is sent until payouts are enabled. |
| D4 | May trip crew see a route inside a Trail? | PR 827's SQL and owner decision 9 say no. Release's server says yes. |
| D5 | Which store holds the approved tour route? | `rent_buddy_package_itineraries` (PR 827) or `included_stops` (release studio) |
| D6 | May one host have tour bookings that overlap, or several on one day with no start time? Does referral credit need a recorded view? Does a two-person event chat count as having messaged someone? | Each side answers differently. Release refuses overlapping active bookings. |
| D7 | May every signed-in person who can see a post read its photo captions and alt text straight from the database? | PR 827's 4047 allows it, and lets authors edit both there. Owner decision 8 of December 2 approves the editing and does not mention the reading. Since `304fb8b72` release's checks 3363 and 3365 accept both wherever 4047 is recorded, so no check will remind anyone that this is open. If the reading may stay, nothing more is needed. If not, a later migration must take it back, and the replacement for 3363 in `migrationSqlBlocks.ts` must go in the same change (N19). |

I have not chosen any of these.

## Forward-only reconciliation

1. Stop if [verify-target.sql](verify-target.sql) prints STOP for anything other than the known D1 grant conflict.
2. Add the 53 PR 827 files to the release tree under their existing names and bytes. Their receipts then match, and shared CI still has exactly 71 pending files. Keep every existing ledger row. `check:migration-prefixes` then fails on the 4075 and 4076 pairs. Under D2, either record both exact pairs in `DOCUMENTED_COLLISIONS` (`src/scripts/checkMigrationPrefixes.ts`) and in `docs/migrations.md`, or renumber only the two release files. Never rename a PR 827 file, because its receipt is recorded under that name. Merge the suites in the same change. PR 827 changed 24 database suite files that release also has. A normal git merge takes PR 827's version of 20 of them. `creatorLedgerRoutes`, `discoveryRlsExplicitPolicies`, `postconditionAmendments` and `trailsMemberVisibility` need a merge by hand, and so do `creatorLedgerPsqlClient.ts` and `certifyPostconditionAmendments.test.ts`. Bring `historicalPostMediaGrants.ts` and `creatorBookingCaptureFixture.ts` too. Keep the release planner and its `postconditionAmendments.ts`, without PR 827's four entries, and exercise the [mixed checks](#what-keeps-the-ledger-check-red) after merging the files. The reconciled tests must then recognize the files in the tree, because the variable they read is set only here (N22).
3. Merge the server code under D3 before any server from either branch runs against a database that holds both histories.
4. Settle D1. Proposal G is one entry in `ORDER_OVERRIDES.json` and needs no migration number. With it the planner accepts shared CI's other 70 files. The same change must update the five tests in `scripts/src/migration-order-overrides.test.ts` that fix the list at four entries, and describe the entry in `docs/migrations.md`. The `_rule` text in `ORDER_OVERRIDES.json` does not allow a skip for a policy choice, so its owner must agree to the exception first. Proposals A, B, D and E are SQL. Any that are adopted need new numbers, taken from the latest migration inventory, and must sort after the latest release migration. C is already in 4387, and F gets no number before D3.
5. Replay `shared-ci` and the order chosen in D2 again with those changes included. The replay scripts accept a release tree that already holds PR 827's files or proposal G. The suite jobs do not: they compare the two trees and stop once PR 827's suites are in the release tree. From then on run the merged tree's own suites.

The merged server has to go live together with the release files. Four of them (4329, 4337, 4356 and 4358) break trip chat or event seating for an older server. 4387 stops an older server from storing any notice, and its push retry worker from claiming a push. The server on `main` has the same code as PR 827 there (findings N12 to N14 and N20).

### What keeps the ledger check red

`check:migration-ledger` fails while any recorded file is missing from the tree. Shared CI records 53 such files, so the check stays red after all 71 pending files are applied. `certify:migrations` runs that check first, so it fails too.

Step 2 above is the way forward: add the 53 files from `6417cb3cc` with the same names and bytes. Their recorded checksums already match that commit. Do not delete, edit or re-mark the 53 receipts, and do not relax the check.

The current release planner checks the exact successor SQL and its receipt before changing a historical assertion. Migration 4047 limits authenticated media updates to captions and alt text. Migration 4059 moves reads to the bounded view. The checks for 4054 and 4057 require the old switches to be absent. The booking sequences introduced by 4072 and 4079 must remain private, as must the three internal functions in 4059 and 4079. The [drift tests](check-successors.mjs) run against a disposable mixed database. They do not change production grants.

| History with synthetic rows | Whole-history failures with the release list |
| --- | --- |
| Release alone | 3675 detects the deliberately unmatched memory relation. The [separate clean replay](evidence/README.md#historical-assertions-with-baseline-reference-data) passed all 867 checks. |
| Release first or proposal G | The same 3675 fixture failure. |
| PR 827 first, shared CI simulation or merged filename order | The same 3675 fixture failure plus 4059 and 4075. Migration 4383 restored raw reads after PR 827 restricted them. This is decision D1. |

Using PR 827's list alone on a mixed database also fails 2401, 2402 and the trip command count because that list predates the release changes. The ordinary last-apply check on the 71 pending shared CI files passes all 29 assertions. This does not clear the full ledger or authorize an apply.

That is new. Until 8b49c0fd2 nine of the 29 failed, in eight of release's own files, with or without PR 827. Certification now checks the installed functions, triggers and index instead, and only for the exact bytes of those eight files. So keep those files unchanged. If a later migration replaces the one function checked for 4323, 4364, 4373 or 4376 and keeps its grants, add its digest as the first entry for that file in `laterOwners` in `migrationSqlBlocks.ts`, in the same change. One digest stands for the whole file, so this does not work for 4336, 4341, 4374 or 4384, or when a grant changes. The later migration must then name the old file in a `-- certify:supersedes-postconditions` line and bring its own check of everything the old one covered (N18).

[Current replay messages](evidence/final-checks.csv) use the release planner with successor checks. The [earlier comparison](evidence/final-checks-before-successors.csv) from `5b8678e76` used the branch lists before reconciliation. A test that loads only the release migration directory still lacks PR 827's SQL on a mixed database, even when the planner itself supports both histories.

### Discovery report compatibility

Release commit `787eb26f5` carries the original serve time through all three shadow paths. The request and divergence reports use the filtered views on PR 827 installations. A missing view alone cannot authorize a raw read. The migration receipt also blocks a legacy fallback if both shadow views disappear from the API schema cache.

From `artifacts/api-server`, set `LOCAL_DB_URL` to a disposable database copy and run `node --import tsx/esm --test src/test/db/proposals/discoveryReportSources.test.ts`. On December 18 both tests passed on each of the release, merged and shared-ci-g copies through 4387. They checked both reports as the service role, seeded fresh and expired records, paused cleanup, and exercised a partial install. The release test applied byte-identical SQL from `6417cb3cc` within a transaction that rolled back. No grants or migration receipts changed on a shared target. The filtered reads do not resolve D1. The older release still has unclocked historical rows, and the raw grants in the merged order still fail the privilege checks.

### Trail audit and trend access

Commit `59b39c6f3` uses the authenticated administrator's Trail assignment on mixed installations. The database filters the audit before returning up to 200 rows. The trend route checks the assignment again after collecting its results. Neither route returns stored review evidence or caller-supplied replay keys.

The legacy administrator path requires both procedures to be absent from PostgREST, the original 3486 checksum and no 4048, 4053 or 4066 receipts. It labels events as recorded and omits the original detail. Missing or ambiguous evidence returns unavailable. The replay runner clears synthetic receipts before the general suites, so a release copy without a receipt should refuse that path.

On December 18, all 12 tests in `trailsModeration.db.test.ts` passed on each disposable PostgreSQL 16.15 copy of release, shared-ci-g and merged through 4387. The HTTP test checked a real 3486 receipt on release, simulated missing API functions, and exercised assignment expiry, a held event, release of the hold, a different administrator and a place sharing the Trail's identifier on the mixed copies. The merged copy still has the conflicting raw grant. These results verify the server behavior only. D1 and the separate creator-rate work remain open.

| Proposal | What it does | Tested result |
| --- | --- | --- |
| [A](proposals/a-keep-pr827-boundaries.sql) | Removes the four privileges again, for a database where 4383 already ran. Changes nothing on a release-only database, and refuses where PR 827 is only partly applied | On `shared-ci` exactly the four privileges change, and release's admin console can no longer read Trail audit history |
| [B](proposals/b-restore-release-access.sql) | Restores the fifth privilege 4383 misses, and the purge flag switched off | Both come back. Nothing else changes |
| [C](proposals/c-withheld-notice-outcome.sql) **Adopted as 4387** | Makes 4362 report a notice withheld for consent instead of an empty "created" | It changes nothing any more, because 4387 already contains it |
| [D](proposals/d-erase-mention-author.sql) | Lets account deletion clear a mention author's id and dismisses the notice | The id is cleared. The notice was already dismissed without D |
| [E](proposals/e-refuse-held-payout.sql) | Refuses to link a payout to a booking under Finance hold, whichever server runs | The link is refused with `segment_settlement_review` |
| [F](proposals/f-one-payout-clock.sql) **Do not number** | Gives a payout one clock for both servers, and refuses any send once that clock is 23 hours old | Not safe: one case stays unsafe and one overpays while PR 827's server can send, and one gets stuck even with a single sender. [Details above](#payout-dispatch-across-versions) |
| [G](proposals/g-leave-out-4383.json) | Leaves 4383 out of the chain. Its four grants already come from 2093, 2920, 3376 and 3486 | The planner no longer refuses any target because of 4383, and drops only that file. The `shared-ci-g` order has to end where `shared-ci` does, apart from the four privileges in [proposal-g.csv](evidence/proposal-g.csv). A merged checkout on a fresh database is still refused for prefixes 4075 and 4076 (D2). The first real planner run records 4383 as `backfill` without applying it. After that, removing the entry does not bring 4383 back; only a new migration can |

B is the alternative to A and G. Each SQL proposal ran twice in a transaction that was rolled back, followed by every behaviour check. A and G need more than that. The merged server must first read Trail audit rows through PR 827's reader (`services/trails/trailAdmin.ts`). That reader refuses everyone until a database administrator adds a row with an expiry date to `trail_audit_staff_assignments` for each admin and Trail. PR 827's changes to `auditMigrationsVsLive.ts`, `auditShadowAppendOnly.ts` and `reportDiscoveryDivergence.ts` must come too, or `audit:schema` reports the removed privileges as missing. `serviceGrantRepair.db.test.ts` expects the four privileges to be present, so it has to change as well.

Release 4387 implements proposal C. On all four mixed orders a withheld notice returned `duplicate` with no id and no stored row. The dispatching overload also returned `duplicate` and an allowed notice returned `created`. Restore 4362 and 4387 together after rollback. See the [cutover procedure](../rc-notification-cutover/README.md).

F gets no number before D3 is decided. PR 827's suites also ran with A, C, D, E and F applied, with the result [given above](#pr-827-tests-that-fail-on-a-mixed-database). The eight release suites above ran with the same five, and one test failed.

`pg-schema-diff` 1.0.10 ran in plan mode only, from each mixed database to a clean release. In the first run it produced no plan, because it cannot read a CHECK constraint that calls one of our functions. It now gets a separate copy of each database without those constraints, which are compared on their own, and [it produced a plan for all three mixed orders](https://github.com/portava/portava.app/actions/runs/50274838957/job/155066025392) on PostgreSQL 17. Each plan would drop the same 27 tables. PR 827 created every one of them. Its output would remove PR 827's work. Do not run it.

The [plan runner](plan-diffs.sh) keeps the release copy running and starts one mixed copy at a time. It restores and compares the function-backed checks on each copy and its original before retiring that copy. A failed or empty plan fails the step even if the other plans succeed. The shared CI source remains available for the independent rollback rehearsal.

## Checking a target

```bash
psql "$TARGET_URL" -X -v ON_ERROR_STOP=1 -f docs/qualification/migration-crosswalk-dec18/verify-target.sql
```

It opens one read-only transaction with a 60 second limit, prints no row contents and rolls back. The last line starts with `RESULT` and says `STOP`, `REVIEW` or `OK`. `psql` exits 0 for OK or REVIEW, and 3 for STOP or an SQL error. Any other exit code means the check did not run. Anything the role may not see or ask is a STOP, including rows and feature flags hidden by row security. Continue only on exit 0 with a `RESULT` line, or on exit 3 when every STOP line is explained.

A function can be replaced several times within one history. The check therefore expects the body that belongs to the last group of files recorded on the target. It has run only on disposable databases. On the replay that matches shared CI today it prints STOP five times: once for each D1 privilege, and once for two synthetic payouts that the two servers read differently.

Four things test the check itself. It must not report a new STOP after a correct apply, with or without proposal G. It must catch six changes made to that database, each undone afterwards: an altered receipt, an unknown receipt, a disabled trigger, a changed function body, a changed grant and a switched-on flag. It must stop for two roles with too little access: one that can read neither the receipts nor the rows, and one that can read the receipts but not the rows. The second must be told which rows it could not count. And each row count must rise when [verifier-rows.sql](verifier-rows.sql) plants the problem it looks for. The planted rows have also been tried on a small local database, where every count rose and returned to normal.

**Stop, and apply nothing, when:**

- a receipt's checksum differs, is unproven, or names a file in neither tree
- either history is only partly recorded, or the mix is not one of the orders tested here
- the PR 827 removals are recorded, 4383 is still pending, and the tree you will apply does not settle D1. This is the state of shared CI
- one of the five privileges does not match what the receipts imply, or cannot be read
- an expected trigger is missing or disabled, or a replaced function has an unexpected body
- a PR 827 feature flag is on while a release-only server is in use
- a disputed payment has no evidence, or an unsent payout counts as possibly sent for one branch's server and as never sent for the other
- bookings carry PR 827 commission terms, or host-trip requests are pending, while a release-only server is in use
- a readiness function answers false
- the role running the check cannot see the ledger, the feature flags or a row count, or cannot call a readiness function
- the transaction is not read only

It accepts proposal G: 4383 recorded as `backfill` counts as left out, not as applied. It does not know proposals A or B. If one is adopted, its result prints as a privilege mismatch until the new file is added to the privilege rule in `make-verifier.mjs` and the check is generated again.

## Rollback

**There is no working SQL rollback for this set.** With writers paused, all 70 rollback steps ran locally. Afterwards 272 catalog facts still differed from the earlier state and 41 receipts still said the files were applied. Nothing exists for 4200 to 4317 or for PR 827's 53 files, which shared CI already has. [rollback.csv](evidence/rollback.csv) lists the result for every pending file.

For release 4075 and 4076, save the individual JSON results of the [distribution](../../../db/rollback/2026-12-18-4075-distribution-before.sql) and [stamp](../../../db/rollback/2026-12-18-4076-stamps-before.sql) queries immediately before their respective files. Check the full migration names because PR 827 uses the same numbers. Keep the snapshots with the backup.

- [4075](../../../db/rollback/2026-12-18-4075-distribution-rollback.sql) requires an empty statistics table and the reviewed four-label baseline. It recreates the enum, default and partial index. Recycle connections after the type changes. The old classifier fails at the threshold, so leave writers stopped until the repair is reapplied.
- [4076](../../../db/rollback/2026-12-18-4076-stamps-rollback.sql) preserves prior definitions. It removes only unchanged tiers created in the same transaction as the receipt. If references, award history or uncertain ownership prevent removal, keep the migration and the history.

[4320](../../../db/rollback/2026-12-18-4320-trail-fare-disputes-rollback.sql) can be undone only on an empty fare installation. Drain workers, retain queued webhooks and remove 4385 and 4347 first. A linked intent or a dispute stops the rollback. Never discard either to make it pass.

For an authorized 4383 installation, retain the single JSON row from the [pre-apply query](../../../db/rollback/2026-12-18-4383-service-grants-before.sql) with the backup before applying that file. The [rollback](../../../db/rollback/2026-12-18-4383-service-grants-rollback.sql) requires that trusted record, the same cluster and database, the real receipt and matching table identities. It removes only new grants. A skip receipt cannot authorize it. The [mixed-history hold](../ci-ledger-dec18.md#release-hold-for-4383-on-mixed-histories) still applies.

The only complete way back is to restore a backup. On the disposable copy of shared CI, the restored backup matched in every catalog fact (25,504 on PostgreSQL 17 and 25,507 on 16), all 36 populated tables and all 1,072 receipts including the 3974 backfill.

**Before applying**

1. Disable the workflow "CI (live DB)" (`live-db.yml`) before the merged tree reaches `main`. A push to `main`, the daily run at 06:17 UTC and a manual run on `main` each apply every pending file to shared CI, with no backup and with writers running. Enable it again only after step 9 passes. After a restore, keep it disabled until the cause is fixed.
2. Name the person who may stop the work and the person who may restore. Agree how long writers can stay stopped.
3. Run the verifier. Continue only if every STOP and REVIEW line is explained. Save its output.
4. Settle Trail payments that are on their way, as [DRAIN.md](../rc-capture-withdrawal/DRAIN.md) describes. 4385 refuses to apply while one is open, and it is near the end of the batch, so finding out then leaves the other files applied.
5. Stop the API server, the workers and the scheduler. Also disable every other CI workflow that uses this database, block direct client access (Data API and sign-up), and pause the pg_cron job `intelligence-system-monitor-hourly`. For notifications follow rollout step 1 of the [cutover procedure](../rc-notification-cutover/README.md#rollout): check `push_retry_queue` for `processing` rows, and keep expiry paused. Check `pg_stat_activity` for remaining writers. Payments, notifications and account deletion matter most.
6. With writers stopped, run the verifier and [catalog.sql](catalog.sql) (`psql -X -At -v full=true`), and save both. Take a backup that covers every schema, the ledger, owners and grants. Save roles separately if the backup tool leaves them out. Note the time. Restore it to a separate database with pg_cron jobs off and run both there. Continue only if they match, apart from the `target` line and the counts that depend on the current time.

**While applying**

7. Run the planner without applying, from the merged checkout:

   ```bash
   pnpm --filter @workspace/scripts run db:apply-migrations:dry-run
   ```

   It needs `SUPABASE_URL`, `SUPABASE_PROJECT_TOKEN` (or `SUPABASE_ACCESS_TOKEN`), `CI_SUPABASE_PROJECT_REF` and `KNOWN_PROD_PROJECT_REF`, and refuses any project except the sanctioned CI one. It must exit 0. On shared CI expect 67 files with proposal G, or 68 if D1 keeps release's access, plus one for each of A, B, D and E that is adopted. Then apply. The planner has no option to apply only some of them.

   ```bash
   pnpm --filter @workspace/scripts run db:apply-migrations
   ```

8. If a file fails, the planner stops, and the earlier files stay applied and recorded. If the database rejected the file, it and its receipt leave nothing behind. If the message is a timeout, a lost connection or a 5xx reply, or says `postcondition-failed`, the file may be applied and recorded. Check that no session is still running it, then run the dry run again and see whether it is still pending. Do not edit the ledger. Then either fix the cause and run the planner again, or restore and start the server that [step 6 below](#after-a-restore) names.

**After applying, with writers still stopped**

9. Run the verifier again and compare it with the output from step 6. The four D1 STOP lines must be gone. Restore the backup if there is a STOP line that was not there and explained before. One exception: payments that were disputed before 4344 now show as "disputed payments without evidence". Settle those in step 10 instead. No user writes are lost at this point, so this is the cheapest moment to go back. After a restore, start the server that [step 6 below](#after-a-restore) names.
10. Settle payments before any server starts. Compare every row in `rent_buddy_payment_refunds` that is `requested` and has no `refund_ref` with the provider, and record what the provider shows (N2). Then, as the database owner, run the first query, settle every line it lists as the header of 4344 describes, and run the second. It must not raise an error.

    ```sql
    SELECT * FROM public.rab_dispute_findings();
    SELECT public.rab_require_settled_disputes();
    ```

    On a target where 4320 ran before 4347, also run `recoverTrailChargebacks.ts` as 4347 describes.

    Then settle payouts. List every `planned` or `held` payout without a `payout_ref` that has `failure_code = 'no_answer_recorded'` or a `first_dispatch_attempted_at`. Compare each with the provider and record the result. Release's [reconciliation query](../../../artifacts/api-server/sql/rab-dispute-payout-reconciliation.sql) finds only those with release's mark, so it does not replace the list. Payouts stay off until the design chosen under D3 is live.
11. Start only the merged server from step 3 of the reconciliation. Do not start the unmerged release server, PR 827's server or any older one on this database. PR 827's server and the one on `main` would keep running, but they cannot record a dispute (F27), can pay out a booking under a Finance hold (F28), mark Trail fare payments and disputes as handled without recording them (N1), and store no notice, safety alerts included (N20). PR 827's server also has N8 to N14. The unmerged release server fails on bookings with PR 827's terms (F34) and can push mention text that was withdrawn (N5). Payouts could be sent twice if both kinds of server have run (F26). Before opening access, confirm one guarded notice, the retirement of its claim and one push retry, as rollout step 3 of the [cutover procedure](../rc-notification-cutover/README.md#rollout) says. A refused notice is only logged, so nothing else would show the fault.

**If a fault appears once writers are running**, use the first of these that fits:

1. Switch the feature's flag off.
2. Deploy a corrected merged server.
3. Suspend one feature with its pair of scripts in `db/rollback/`, if the fault is in one of the four below. The file that ends in `-rollback.sql` suspends and the one that ends in `-resume.sql` resumes. The rule in step 5 does not apply to these four, because they leave the objects in place on purpose. They take away the server's right to call the feature's functions and give it back later. The schema, the history and the receipt stay, so the planner does not apply the file again.

   | Migration | Feature | Before suspending | Before resuming |
   | --- | --- | --- | --- |
   | 4336: [suspend](../../../db/rollback/2026-12-16-4336-event-menu-audience-rollback.sql), [resume](../../../db/rollback/2026-12-16-4336-event-menu-audience-resume.sql) | Event menus | Pause and drain event menu actions | The script checks the function bodies, and that clients cannot call them |
   | 4338: [suspend](../../../db/rollback/2026-12-18-4338-postcard-shell-receipts-rollback.sql), [resume](../../../db/rollback/2026-12-18-4338-postcard-shell-receipts-resume.sql) | Postcard creation | Stop its writers, then `SET rumazi.postcard_writers_paused='on'` | The same |
   | 4339: [suspend](../../../db/rollback/2026-12-18-4339-group-call-presence-rollback.sql), [resume](../../../db/rollback/2026-12-18-4339-group-call-presence-resume.sql) | Group voice calls | Stop its writers, end all live group voice rooms, then `SET rumazi.group_call_writers_paused='on'` | The same |
   | 4341: [suspend](../../../db/rollback/2026-12-16-4341-event-menu-qualified-signals-rollback.sql), [resume](../../../db/rollback/2026-12-16-4341-event-menu-qualified-signals-resume.sql) | Event menu signals | Pause the shadow readers and new opt-ins | The script checks nothing. Check the receipt, the function bodies and the grants first |

   The two scripts for 4338 and 4339 refuse if the receipt, a function body or a permission is not exactly as expected. The `SET` records your word that writers have stopped. It stops nobody. Run the resume script before the callers start again, and never run the original migration again. The replay workflow suspends and resumes 4338 and 4339 on a clone ([event-roundtrip.mjs](event-roundtrip.mjs)). I ran the pairs for 4336 and 4341 once by hand on a local copy of the clean release through 4386. In all four cases the catalog and the receipts came back unchanged. Nobody has tried any of them on a hosted database.
4. Write a new forward migration, and replay it here first.
5. Use a single rollback file from `db/rollback/` only if [rollback.csv](evidence/rollback.csv) shows that it ran, that every fact returned and that it drops nothing, and only for the newest applied file. Then look at the receipt column. If the receipt stays, the planner will not apply that file again. If the script removes it, as 26 of them do, the next planner run applies the file again and undoes the rollback. Hold every apply run, including "CI (live DB)", for as long as the rollback must last. The verifier prints STOP for a partly recorded history until then.
6. <a id="after-a-restore"></a>Stop all writers and restore. Everything written since the backup is lost, so deal with four things by hand:
   - **Money.** A restore does not undo what already happened at the payment provider. Compare every payment, refund, payout and dispute since the backup with the provider before payment workers start again.
   - **Erased accounts.** They come back with the backup. Before the restore, export the list of accounts erased since then, and erase them again before opening access.
   - **Notifications.** Before the workers start, remove the entries in the restored `push_retry_queue` that were sent after the backup. If the backup was taken after 4362, check `notification_dispatch_pending` too.
   - **The server.** Start the build that ran before the apply, not the merged one. Without the receipts of 4362 and 4387 the merged server stores no notice, safety alerts included. Start it only after the release files are applied and recorded again. Payout workers stay stopped until D3 is settled.

Never delete receipts by hand and never drop the other branch's objects. Of the operations listed under [Operations that cannot be undone by SQL](#operations-that-cannot-be-undone-by-sql), only 4054, 4057 and 4223 can be reversed with SQL.

This plan and the rest of this report were reviewed before publication. Four AI reviewers looked for mistakes in the rollback plan, the money statements, the facts and the repository rules. Four others then checked each objection against the source. They confirmed 49 of 50, and every one is corrected here. No person has rehearsed the plan on a hosted database.

## What is not established

- How the release suites do on any mixed database as a whole. Only eight of the 257 files have a full, current result there.
- The live state of any shared target. Grants, triggers, function bodies and row counts there must be read with the verifier by someone with access.
- Who applied the 53 files to shared CI, and whether servers from both branches run against one database.
- Behaviour with real data. The rows here are synthetic and few.
- With the local baseline reference rows, 2970 now runs in order. PostgreSQL 16.15 still lacks the PostgreSQL 17 MAINTAIN privilege required by 2490. The CI image lacks the vector extension for 3982.
- Merge results for the 236 server and app files both sides changed. Statements about a merge come from reading both versions.
- Mobile screens and devices. Nothing here was tested on a phone.

## Run it again

One command repeats everything: all seven orders on PostgreSQL 16 and 17, the target verifier, the proposals, the rollback rehearsal and both branches' database suites.

```bash
gh workflow run migration-crosswalk.yml --repo portava/portava.app --ref <branch>
```

`<branch>` must hold this directory and the final set of migrations. Pushes to the release candidate that change migrations, rollback scripts, this directory or the replay workflow run the seven orders and comparisons on PostgreSQL 16 and 17. So do changes to the planner, the replay base and the scripts that build it. A red `indirect-tables.csv` can also come from an earlier server change, because the comparison reads the server code and server changes do not start the replay. On the release branch the full suite matrix requires manual dispatch. On `claude/rc-migration-crosswalk`, a push that changes the suites workflow or a `*suite*` file in this directory starts it too. It works only while PR 827's suites are not yet in the release tree. New release files enter the replay automatically. If PR 827 moves, change `PR827_SHA` in both workflow files.

A rerun on a changed set is meant to fail the first time, because the committed evidence is the record:

1. Read every `::error::` line. Each is a result that is new or gone, a file nobody recorded, or work that did not run.
2. If the change is right, copy the CSV files and `verify-target.sql` from the `crosswalk-summary-pg16` artifact over the committed ones.
3. Run the command again, because the first run tested the old verifier. Both replay jobs and the release suites on the clean order must then pass. A suite job with an entry in [known-suite-failures.csv](known-suite-failures.csv) stays red, and so does the final suite comparison. In those jobs, check that the log has no `::error::` line.

The replay rejects an unknown, drifted or unproven receipt for the two input trees. The six controlled changes and the two limited roles must produce their specific stop reasons and the original verdict must return after undo. Expected findings about the mixed permissions and payout fixture remain visible.

A suite job fails when a suite file is missing or reports nothing, when a test is skipped, when the runner is cut short or stops without naming a failure, and on any failed test. It also fails when the replay underneath did not finish. A failure listed in [known-suite-failures.csv](known-suite-failures.csv) still leaves the job red, but prints no `::error::` line. The list also holds the expected error text. A listed test that fails with a different error is an error, and so is an entry that no longer fails. Two causes that raise the same text look alike, which matters for the two `discoveryRequestEventClock` entries. A behaviour check on every order therefore records that signed-out and signed-in clients still have none of that access. Nothing in that list is waived. Each entry names the finding or decision that explains it. The job check and the final comparison use the same rules and the same list. Both end with 0 when everything passed, 3 when only listed failures remain, and 1 for anything else, including a script that stops before the suites were judged.

Earlier versions of these jobs could pass with failed suites inside. [Run 50263372673](https://github.com/portava/portava.app/actions/runs/50263372673) is an example: two of its green jobs hold five failed tests each.

The [replay workflow](../../../.github/workflows/migration-crosswalk.yml) and the [suites workflow](../../../.github/workflows/migration-crosswalk-suites.yml) use no secrets. The scripts accept only `postgresql://<user>@127.0.0.1:<port>/<database>` with nothing added, and they ignore every `PG*` variable, because either can send `psql` to another server.

| File | Purpose |
| --- | --- |
| `replay.mjs`, `run-arm.sh` | Replay one order and record what each file did |
| `trees.mjs` | Reads both migration trees, also after PR 827's files or proposal G have been added to the release tree |
| `catalog.sql`, `fixture.sql`, `scenarios.sql` | Fingerprint, synthetic rows and behaviour checks |
| `verifier-rows.sql`, `verifier-evidence.mjs` | Test the target check itself |
| `function-checks.sql`, `prepare-plan-copy.sh`, `plan-diffs.sh` | Give the plan-only schema differ a separate copy it can read |
| `compare.mjs`, `evidence-rows.mjs`, `plan-merged-tree.mjs` | Three-way comparison, the rows it records, and the planner's answer for a merged tree |
| `local-database.mjs` | The only way a script here may open a database |
| `recheck-postconditions.mjs` | Run every migration's own final check again at the end, with each branch's list of replaced checks |
| `check-successors.mjs` | Check on a mixed database that the replaced final checks still reject 18 wrong grants and switches |
| `compare-booking-dates.mjs` | Run PR 827's two booking suites with the bookings two days apart, to separate D6 from D1 |
| `event-roundtrip.mjs` | Roll back or pause eleven event, Memory, postcard and group call migrations on a clone, then bring them back |
| `*.test.mjs` | Tests for the scripts, the target check's controls and this report |
| `run-suites.sh`, `suite-results.mjs`, `check-suites.mjs`, `compare-suites.mjs` | Run both branches' own database suites on replayed databases, and judge them |
| `make-verifier.mjs`, `verify-target.sql` | Generate the target check. CI fails if the committed copy is stale |
| `payout-pause.sql`, `payout-pause-check.sql` | Rehearse a temporary dispatch pause during D3. On four local mixed orders through 4386, both workers' first claims and attempts against an existing clock were blocked, a receipt could settle, and removing the pause restored the first claim. This runs only inside a rolled-back transaction. It cannot stop requests already in flight or replace draining workers and choosing one sender. |
| `payout-clock-check.sql` | Test proposal F, and show the three cases it leaves open |
| `rehearse-rollback.mjs`, `data-snapshot.mjs` | Run the repository's rollback files on a disposable replay, then restore a backup and compare it |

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
| [50277212864](https://github.com/portava/portava.app/actions/runs/50277212864) | `5705d5a7f`, through 4385 | Not finished when this was written. All four jobs with PR 827's suites had ended. They pass on PR 827 alone. They fail the five listed tests on `pr827-first` and on `shared-ci`, and two of them on `shared-ci` with the proposals. One release suite job had ended, on `pr827-first`, [cut off at its time limit](#the-hosted-job-that-was-cut-off) |

The [evidence notes](evidence/README.md) say where each recorded file comes from.
