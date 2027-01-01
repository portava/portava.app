# December 28 combined qualification

The [129-file plan](dec28-combined.csv) is for disposable rehearsal. The [December 21 plan](dec21-plan.csv) and [earlier 123-file rehearsal](dec28-qualification.md) remain available. The first 123 names, hashes and transaction shapes match the earlier qualification, which included the reviewed 4395.

The six additions cover Buddy changes (4467), repeated local times (4468), friend decisions (4469), meetup and invitation decisions (4470), expired trip proposals (4471) and Buddy reviews (4472). Another branch already uses 4466 for Discovery. Neither that branch's migration nor stamps 4463–4465 are included here. The separate [booking rehearsal](../booking-recovery/candidate/README.md) inserts locally reserved 4435 and 4436 into a disposable template.

The local servers replayed 118 release migrations, 53 from PR 827 and the remaining 129 in the recorded shared CI order. They kept 4383 out and the trial commission switch off. The local harness skipped 3982 without pgvector and skipped 2490 on PostgreSQL 16 because that version lacks MAINTAIN.

| Server | Backup facts matched | Populated tables | Receipts | Facts matched after reapplying 129 |
| --- | ---: | ---: | ---: | ---: |
| PostgreSQL 16.15 | 25,517 | 36 | 1,072 | 26,300 |
| PostgreSQL 17.11 | 25,515 | 36 | 1,072 | 26,300 |

Both [restore comparisons](dec28-combined-rehearsal.jsonl) had zero differences. Individual reversals alone left eight receipts and 1,964 or 1,962 differences respectively. The payout and accounting guards refused 4394, 4393, 4392 and 4386. Preserve the backup and reconcile money before any recovery. See [16](evidence/rollback-through-4472.csv) and [17](evidence/pg17/rollback-through-4472.csv).

The receipt checker detected the missing object or changed receipt for each of 46 follow-up migrations. The catalog check compared 2,022 facts on 337 objects on both versions. A rollback rehearsal writes a separate receipt note for its restored batch. The postcondition checker now uses that note so it tests the restored 129 instead of the earlier 53. Migration 4468 checks the temporary reference table during installation. Its durable overlap checks still run after commit.

The release hold stays in force. This exercise supplies no live inventory, missing-claim count, payment drain, provider reconciliation, signed build, hosted CI result or permission to deploy. The ranking debug access and retained viewer records still need review.
