# 28 December 2026 · Reconciliation of the late SQL changes

**Release held.** The [reconciled plan](dec28-reconciled.csv) is a local qualification record. The [earlier 129-file record](dec28-combined.md), the 123-file plan and the December 21 release plan remain historical evidence.

## Files and receipts

The [first reconciliation](dec28-reconciled-first.csv) and [its rehearsal](dec28-reconciled-first-rehearsal.jsonl) are historical. The joined plan retains the file order, shapes and reversal assignments. Exactly five forward digests changed since that record.

- 4467 rechecks booking changes and their deadlines under lock.
- 4468 verifies the older slot constraints before retiring the extra local-clock rule.
- 4469 protects friendship decisions and preserves a longer interaction pause. The catalog check covers the cooldown trigger and the friendship functions.
- 4470 coordinates approval with seating, waitlisting and departure. The additional catalog checks cover the service procedures and the invitation guard.
- 4472 aligns the review release rules and supports the earlier review design.

The [rollback inventory](../reliability-dec28/rollback.sha256) includes the revised reversals of 4440, 4467, 4469, 4470, 4471 and 4472. Both versions reproduced the recorded rollback results. All new SHA-256 values describe local inputs only.

## Local results

Isolated clusters applied 118 release files, 53 PR 827 files and the 129-file batch in the shared CI order. The hosted service did not participate. The local harness lacks vector for 3982. PostgreSQL 16 also omits 2490, which uses MAINTAIN. Both runs withheld 4383 and kept the trial commission switch off.

| Local check | PostgreSQL 16.15 | PostgreSQL 17.11 |
| --- | ---: | ---: |
| Facts matched after restoring the backup | 25,517 | 25,515 |
| Populated tables matched | 36 | 36 |
| Receipts matched | 1,072 | 1,072 |
| Facts matched after reapplying 129 migrations | 26,329 | 26,329 |
| Checks on the final batch | 98/98 | 98/98 |
| Deliberate changes caught by the receipt verifier | 46/46 | 46/46 |

The [restore evidence](dec28-reconciled-rehearsal.jsonl) records zero differences on both versions. Each revised reversal ran, removed its own receipt and left zero catalog differences. Across the whole batch there were 124 successful scripts, one shared reversal and four refusals. The accounting protections in 4386 and 4392–4394 must stay in place. Individual reversals retained eight receipts and left 1,964 or 1,962 catalog differences. Recovery still needs the verified backup and payment reconciliation.

Both versions produced an identical catalog check covering 2,120 facts on 361 objects. The receipt comparison raised two reviews for ranking debug access and a retained sample viewer in the synthetic fixture. The combined history ran on an isolated PostgreSQL 17 instance. The shared CI order was exercised locally on both versions.

The [earlier booking rehearsal](../booking-recovery/candidate/dec28-reconciled-chain.json) used the previous migration bytes. The two reserved recovery candidates remain outside the shared migration directory. Treat their combined history as a separate qualification.

## Acceptance boundary

This plan does not authorize a deployment or settle any target-specific question. Reconcile the target history and permissions, including 4365, 4366 and the earlier missing claims, against the actual deployment inventory. Respect the separate stamp and Discovery owners for 4463–4466. Require the approved payment drain, provider evidence, complete passing suites on a common release revision, hosted CI and owner sign-off.
