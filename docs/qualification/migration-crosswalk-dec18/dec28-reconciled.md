# 28 December 2026 · Reconciliation of the late SQL changes

**Release held.** The [reconciled plan](dec28-reconciled.csv) is a local qualification record. The [earlier 129-file record](dec28-combined.md), the 123-file plan and the December 21 release plan remain historical evidence.

## Files and receipts

**Five texts are newer than the runs below.** 4467, 4468, 4469, 4470 and 4472 were repaired after an independent review, and with them the reversals of 4440, 4467, 4469, 4470, 4471 and 4472. The [plan](dec28-reconciled.csv) and the [rollback inventory](../reliability-dec28/rollback.sha256) hold the digests of the present texts. The result columns, the numbers on this page and the evidence files are those of the texts before that repair. A later run of the present texts is needed for every number here.

The file order agrees with the earlier 129-file record. At the recorded run 126 of 129 forward digests agreed as well, and the three changes were at positions 125–127.

- 4468 changes the guard delimiter and comments. The temporary reference table is used only during installation. The durable slot constraints are checked after commit.
- 4469 guards direct friendship writes against an intervening block, normalizes the pair order and updates the friend decision function. Its reversal now checks and removes the added trigger and function. Review the migration's post-cutover repair requirement for requests left by older writers.
- 4470 provides the service-only event share counter. The updated reversal checks the function body before removing it.

The two changed reversals are pinned in the [rollback inventory](../reliability-dec28/rollback.sha256). The fresh reversal results match the recorded [PostgreSQL 16](evidence/rollback.csv) and [PostgreSQL 17](evidence/pg17/rollback.csv) rows byte for byte. The reversal of 4440 changed after this rehearsal: it refuses while 4471 is installed. Nothing else in it changed, its pin is renewed, and the present text [ran on PostgreSQL 16](README.md#the-two-written-orders-with-4471-december-28), newest first and in both written orders. Take the six new files back in the order 4472, 4471, 4470, 4469, 4468, 4467. Take 4471 back before 4441 and 4440, and 4467 before 4372. [What makes them refuse](README.md#what-stops-a-rollback-on-a-database-in-use) is in the main report. Do not replace a deployed receipt to fit this plan. A target with a previously issued digest requires a separate upgrade decision.

## Local results

Isolated clusters applied 118 release files, 53 PR 827 files and the 129-file batch in the shared CI order. The hosted service did not participate. The local harness lacks vector for 3982. PostgreSQL 16 also omits 2490, which uses MAINTAIN. Both runs withheld 4383 and kept the trial commission switch off.

| Local check | PostgreSQL 16.15 | PostgreSQL 17.11 |
| --- | ---: | ---: |
| Facts matched after restoring the backup | 25,517 | 25,515 |
| Populated tables matched | 36 | 36 |
| Receipts matched | 1,072 | 1,072 |
| Facts matched after reapplying 129 migrations | 26,307 | 26,307 |
| Checks on the final batch | 98/98 | 98/98 |
| Deliberate changes caught by the receipt verifier | 46/46 | 46/46 |

The [restore evidence](dec28-reconciled-rehearsal.jsonl) records zero differences on both versions. Each revised reversal ran, removed its own receipt and left zero catalog differences. Across the whole batch there were 124 successful scripts, one shared reversal and four refusals. The accounting protections in 4386 and 4392–4394 must stay in place. Individual reversals retained eight receipts and left 1,964 or 1,962 catalog differences. Recovery still needs the verified backup and payment reconciliation.

Both versions produced the same catalog check covering 2,040 facts on 341 objects. (It has grown since, to 2,069 facts on 349 objects. The added ones were read on PostgreSQL 16 only.) The receipt comparison raised two reviews for ranking debug access and a retained sample viewer in the synthetic fixture. The combined historical checks still find the intentionally unmatched memory relation at 3675. In a clean local database the same 3675 check passed, along with 4468–4470. The clean catalog matched both restored catalogs. The catalog tests caught a disabled friendship trigger, an unexpected authenticated grant on the share counter and the loss of its service role grant. Retain those signals when examining a target. The release-first ordering still needs its separate media-permission review.

The [booking rehearsal](../booking-recovery/candidate/dec28-reconciled-chain.json) used separate clones for the two reserved recovery candidates and all 19 later migrations. Both versions agreed on all 21 receipts and left zero pending on retry. Those two recovery candidates stay outside the shared migration directory.

## Acceptance boundary

This plan does not authorize a deployment or settle any target-specific question. Reconcile the target history and permissions, including 4365, 4366 and the earlier missing claims, against the actual deployment inventory. Respect the separate stamp and Discovery owners for 4463–4466. Require the approved payment drain, provider evidence, complete passing suites on a common release revision, hosted CI and owner sign-off.
