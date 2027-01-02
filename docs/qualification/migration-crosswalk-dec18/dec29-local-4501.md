# Local rehearsal of 160 migrations through 4501

The [151-file list](dec29-through-4496.csv) remains the approved list. The [160-file local proposal](dec29-local-4501.csv) adds 4486, 4487, 4488, 4490, 4497, 4498, 4499, 4500 and 4501 in filename order. Its SHA-256 is `4734ba059a3999302042abaa3fc3d1db4cc5e30ebea7b4409ac3dffc9f8d6034`. The existing 4485 and rollback files retain their approved bytes. The separate booking proposals 4435 and 4436 have no place in this list.

## What was exercised

PostgreSQL 16.15 and 17.11 replayed the local shared CI history with synthetic data. The stages applied 118, 53 and 160 files. The superseded 4383 stayed out. The [control results](dec29-controls-4501.json) include a deliberate fault for each addition. On each version, the intact and restored checks reported zero stops and two review items. These reviews must be considered against the actual target. Passing the local controls grants no permission to install files.

Of 159 reverse scripts, 155 ran. Four refused the rollback under their data guards (4386 and 4392–4394). File 4387 shares the reversal for 4362. Eight receipts remained. See the [PostgreSQL 16 results](evidence/rollback-local-160.csv) and [PostgreSQL 17 results](evidence/pg17/rollback-local-160.csv). For each version a separate backup restoration matched the earlier catalog, data checks and 1,072 receipts. Reapplying the 160 files reproduced the final catalog, data checks and receipts. Preserve a verified backup before considering any target change.

## Verification and release boundary

The [server behavior table](server-behavior.json) covers the current API with the
Buddy decision guard from `ca0e6161e5`. Both ordered plans carry original
`4485_rab_application_decision.sql`. The nine extra files of the 160 proposal do
not change that contract. The [plan checks](verify-release-plan.mjs) match the
API's required receipts against the two prerequisite stages and the selected list,
including their checksums. They reject a new dependency on an unlisted file,
including 4435, 4436 or the isolated Buddy companion.

| Database fixture | New decision and exact retry | Changed note on an unchanged decision |
| --- | --- | --- |
| Legacy without 4482 and 4485 | Existing legacy path | Saved, no new notice |
| Original 4485 in the 151 or 160 plan | Atomic decision | Retryable 503 before writing |
| 4485 with the isolated notice proposal | Atomic decision | Saved, original reviewer and time retained |

The [database tests](../../../artifacts/api-server/src/test/db/rentBuddyAdminDecisions.db.test.ts)
compare the installed function body with the table for each disposable copy before
exercising the routes. An incomplete dated decision also waits for the upgrade on
original 4485. If a pairing fails, keep the affected operation disabled or restore
the compatible API. Keep the [notice SQL](../buddy-decision-notices/README.md) and
[booking recovery proposals](../booking-recovery/candidate/README.md) out of both
ordered plans. A new dependency needs its own qualification and owner decision.

`verifyLocalCandidate` in [the plan verifier](verify-release-plan.mjs) checks the local evidence separately. `verifyReleasePlan` and `verifyQualificationPlan` continue to pin 151 files. The [proposal inventory](dec29-proposal-4501.csv) and [reverse checksums](dec29-rollback-4501.sha256) describe only these rehearsal inputs.

Before a target run, obtain approval for the ordered file list and the specific target, refresh the live inventory, resolve every stop and review item, verify backup restoration and confirm an idle maintenance window. Earlier permissions for specific shared CI changes do not extend to these additions. Production and beta remain on hold.
