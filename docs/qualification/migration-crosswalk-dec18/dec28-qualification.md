# December 28 qualification of the 123 pending files

The December 21 plan remains the historical record. The initial December 28 plan was the comparison target for disposable rehearsals only. It authorizes no deployment or payment. The shared hold, the pause requirements, and the exclusion of 4383 all remain in force.

The release tree at `4ea3e68d53` and the migration directory of PR 827 at `6417cb3cceb` were replayed locally in the shared CI order. Each server applied the three stages of 118, 53, and 123 files. The last stage matches the December 27 proposal byte for byte after removing the proposal status column. The first 83 positions retain their order. Only 4395 has a different digest in those positions. The remaining 40 positions extend the batch through 4462. Every value under missing_claims says “not read”. A release still requires a fresh inventory of the actual target.

| Local PostgreSQL | Facts checked after restoring | Populated tables | Receipts | Files reapplied | Differences after reapplying |
| --- | ---: | ---: | ---: | ---: | ---: |
| 16.15 | 25,517 | 36 | 1,072 | 123 | 0 |
| 17.11 | 25,515 | 36 | 1,072 | 123 | 0 |

Both versions exactly reproduced their [16](evidence/rollback-through-4462.csv) and [17](evidence/pg17/rollback-through-4462.csv) rollback rows. The [rehearsal summary](dec28-rehearsal.jsonl) records each version separately. The local bootstrap omitted 3982 on both versions because the vector extension was unavailable and 2490 on 16 because that server lacks MAINTAIN. PostgreSQL 16 resumed the restore portion from its own backup on the original local port after the initial restore port was busy.

The individual rollback scripts leave eight receipts and 1,964 catalog differences on 16 or 1,962 on 17. Four guards refused reversal. Migration 4394 detected a possible payout, which also prevents reversing 4393, 4392 and 4386. The backup restored the original state. Keep these refusals visible and restore from the verified backup when necessary. A database restore cannot reverse an external payment.

The comparison accepts only the exact qualification file, the complete ordered batch, the expected transaction shapes and matching rollback evidence. Rehearse from an isolated server with the trial fee disabled. Wait for the replay process to exit successfully before beginning rollback. Its intermediate result file appears before the final probes have run. Pass the evidence directory to the rollback runner using `--recorded` to check the pin. None of the separate booking candidates or later GitHub branches are covered by these receipts.
