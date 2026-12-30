# The local record of the 147 pending updates through 4492 (December 30, 2026)

**Release held. Nobody has approved this list.** [dec28-reconciled.csv](dec28-reconciled.csv) records what rehearsals on disposable local servers gave. It is not a plan and not a proposal. The only approved plan is that of [December 21](dec21-plan.csv), with 83 files, and it [no longer fits the files](README.md#the-approved-plan-no-longer-fits-the-files). The file names still say December 28, because tests and other pages use them.

The [record of 129 files through 4472](dec28-reconciled-through-4472.md) is kept as history, with its rows, its rehearsal and its rollback files. So are the records before it: the [first reconciliation](dec28-reconciled-first.csv), the [combined 129 files](dec28-combined.md) and the 123 files of December 27.

## What is new since the record through 4472

- **18 updates joined, with 18 rollback scripts:** 4473 to 4488, 4490 and 4492. The numbers 4489 and 4491 are not used. [The note on each file](../../migrations.md) says what it repairs.
- **Two updates have newer texts.** In 4467 a new price also sets what is due in cash and in the app, a price that is paid or being paid is refused, and the file may run on its own earlier texts. In 4471 only the header changed: it says when the file may run twice.
- **Two rollback scripts have newer texts.** That of 4467 knows both texts of the two functions that changed with the update. That of 4469 refuses while 4475 or 4479 is installed.
- **Nothing else in the first 129 rows changed.** Order, shape, rollback script, result, receipt and the numbers of differences are the same as before.

In the replays below every update ran, and every rollback script was started, with the text that it has now, on both versions. So no text here is newer than the runs.

## Counts

| Counted | Number | How |
| --- | ---: | --- |
| Pending updates | 147 | the files in the migrations folder from 4318 on, with release 4075 and 4076 and without 4383; the planner found the same 147 on both servers |
| Rollback scripts | 146 | the scripts that the rehearsals started; 4362 and 4387 share one |
| Scripts that ran | 142 | rehearsal, both versions |
| Scripts that refused | 4 | 4394, 4393, 4392 and 4386: the replay holds a synthetic payout that may have been sent |
| Receipts that stayed | 8 | those four, and 4336, 4338, 4339 and 4341, whose scripts only suspend a feature |

## Local results

New servers applied 118 release files, the 53 files of PR 827 and then the 147 pending files, in the order of shared CI. The hosted service was not used. The local servers have no `vector`, so 3982 is left out, and PostgreSQL 16 also leaves out 2490, which uses `MAINTAIN`. 4383 stays withheld and the trial commission switch stayed off.

| Local check | PostgreSQL 16.15 | PostgreSQL 17.11 |
| --- | ---: | ---: |
| Facts the same after restoring the backup | 25,517 | 25,515 |
| Populated tables the same | 36 | 36 |
| Receipts the same | 1,072 | 1,072 |
| Facts the same after applying the 147 files again | 26,461 | 26,461 |
| Catalog differences after all rollback scripts, one by one | 1,964 | 1,962 |
| Final checks of the 147 files, passed / checked | 131 / 131 | 131 / 131 |
| Deliberate changes that `verify-target.sql` noticed, one for each file from 4407 on | 64 / 64 | 64 / 64 |

- The [rehearsal](dec28-reconciled-rehearsal.jsonl) has no difference on either version after the restore and after the second apply. The scripts of the 24 files from 4467 on all ran, took their receipt away and left no catalog difference. Those of 4476, 4483 and 4492 drop columns together with what was stored in them.
- [verify-target.sql](verify-target.sql) came out byte for byte the same from the replays of each version. It ends with two reviews on this order: the access to `ranking_debug_samples` that decision D1 leaves off, and a synthetic sample that still names a viewer.
- [verify-target-catalog.sql](verify-target-catalog.sql) was made on each version from a new database with every migration, and the two files are the same. It now compares 3,336 facts of 575 objects, against 2,120 of 361 through 4472, because 4473 to 4492 joined it. On a target with the extension `vector` it compares [one more](target-check-reference.md#one-fact-more-where-the-extension-vector-is). The restored database, with the 147 files applied again, had no difference either.
- The planner's own command gave the same end as the replay: 26,461 facts, 38 tables, 1,220 receipts and 318 files in the same order.
- Across the whole ledger the old check of 3675 still meets a synthetic row. When the release files run before those of PR 827, 4047 opens the two media descriptions again that 4399 had closed. [The evidence page](evidence/README.md) has the numbers for every order.

A rollback is still no way back for a database in use. That needs the verified backup, and payments have to be compared with the provider.

## A second run, and the way back

[run-again-and-return.mjs](run-again-and-return.mjs) worked on copies of a `merged` replay, on both versions with the same result:

- 4263 and the 73 files from 4395 on ran a second time by hand. 44 ran and 30 refused. One of them changed something, 4406, [as known](README.md#replay-of-december-27-through-4462). Of the 24 files from 4467 on only 4471 refuses, because 4473 and 4474 have changed its function since.
- All 73 rollback scripts from 4492 down to 4395 ran, newest first. The planner then put the 73 files back with no difference in the catalog, the rows or the receipts.
- [The two orders that guides write down](README.md#the-two-written-orders-with-4471-december-28) ran to the end, 8 and 17 scripts, and gave what is recorded.

These copies hold no rows that make one of these scripts refuse. A database in use may hold them.

### 4482 where the older key has another name

4482 replaces the key `rent_buddy_city_restrictions_city_category_key`, the name that the committed files give it. On copies of the same replay the older key got another name first. Both versions gave the same result:

- **The update runs, and the older key stays beside the new one.** The new key works: a second restriction for a whole city is refused, and the `ON CONFLICT (city, category)` of the earlier server still finds its row.
- **Neither target check reports the key that stayed.** They look for the name that the committed files use.
- **A second run by hand refuses** with `PRECONDITION FAILED (4482)`, because the file then finds two keys. It changes nothing.
- **The rollback script runs and leaves two keys on the same two columns.** 4482 then refuses with the same message until somebody removes one of the two.

With the name of the committed files the update, a second run, the rollback and the next apply all went through. So read the keys of `rent_buddy_city_restrictions` on a target before 4482 is applied there. Nobody has looked at a target for this page.

## Order

Apply in filename order. Take the files back newest first. [What the scripts refuse, and which orders they do not enforce](README.md#what-stops-a-rollback-on-a-database-in-use), is in the main report. Do not replace a receipt on a target to fit this list. A target that has an earlier text of a file needs a decision of its own.

## What this record does not say

It gives no permission to deploy and answers no question about a real target. Its column `missing_claims` says `not read` in every row, because only a read of the target can fill it. Before a release somebody still has to:

- compare the history and the permissions of the target, including 4365, 4366 and the claims that were missing earlier;
- leave 4463 to 4466 to the owners of the stamps and of Discovery;
- have the approved payment drain, the evidence of the provider, complete green suites on one common revision, hosted CI and the owner's approval of a plan.

The [earlier booking rehearsal](../booking-recovery/candidate/dec28-reconciled-chain.json) used other texts of these files. The two reserved recovery candidates stay outside the migration folder. On December 30 they ran before the files from 4440 to 4492, with the present texts, on [clones of both versions](../booking-recovery/candidate/dec30-chain.json). That comparison starts from a database that ends at 4434 and holds no bookings or payments, so it says nothing about a target.
