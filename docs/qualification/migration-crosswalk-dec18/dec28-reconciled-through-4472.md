# 28 December 2026 · The record of 129 files through 4472

**History, kept as it was written.** The [record through 4492](dec28-reconciled.md) of December 30 takes its place. Only this paragraph, the title and the links to the kept files are new. "Present" below means December 28. Two of the 129 updates (4467 and 4471) and two reversals (those of 4467 and 4469) have newer texts since then, so do not compare the files of this tree with this page. Its rollback rows are in [rollback-through-4472.csv](evidence/rollback-through-4472.csv) for PostgreSQL 16 and in [the same file in `pg17/`](evidence/pg17/rollback-through-4472.csv) for 17.

**Release held.** The [reconciled plan](dec28-reconciled-through-4472.csv) is a local qualification record. The [earlier 129-file record](dec28-combined.md), the 123-file plan and the December 21 release plan remain historical evidence.

## Files and receipts

**One text is newer than the runs below.** After the rehearsal, 4467 got one more condition: a package that is proposed must be active and approved, as for a new booking. Its digest and that of its reversal are renewed in the [plan](dec28-reconciled-through-4472.csv) and in the [rollback inventory](../reliability-dec28/rollback-through-4472.sha256). The other 128 forward files and 127 reversals are the ones that ran. On PostgreSQL 16.15 the present texts then gave every number of this page again. On PostgreSQL 17 that run is still to be made.

The [first reconciliation](dec28-reconciled-first.csv) and [its rehearsal](dec28-reconciled-first-rehearsal.jsonl) are historical. The plan retains the file order, shapes and reversal assignments. Exactly five forward digests changed since that record:

- 4467 rechecks booking changes and their deadlines under lock.
- 4468 verifies the older slot constraints before retiring the extra local-clock rule.
- 4469 protects friendship decisions and preserves a longer interaction pause. The catalog check covers the cooldown trigger and the friendship functions.
- 4470 coordinates approval with seating, waitlisting and departure. The additional catalog checks cover the service procedures and the invitation guard.
- 4472 aligns the review release rules and supports the earlier review design.

The [rollback inventory](../reliability-dec28/rollback-through-4472.sha256) includes the revised reversals of 4440, 4467, 4469, 4470, 4471 and 4472. The reversal of 4440 refuses while 4471 is installed; the present text ran [newest first and in both written orders](README.md#the-two-written-orders-with-4471-december-28). Take the six new files back in the order 4472, 4471, 4470, 4469, 4468, 4467. Take 4471 back before 4441 and 4440, and 4467 before 4372. [What makes them refuse](README.md#what-stops-a-rollback-on-a-database-in-use) is in the main report. Do not replace a deployed receipt to fit this plan. A target with a previously issued digest requires a separate upgrade decision.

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

The [restore evidence](dec28-reconciled-through-4472-rehearsal.jsonl) records zero differences on both versions. Each revised reversal ran, removed its own receipt and left zero catalog differences. Across the whole batch there were 124 successful scripts, one shared reversal and four refusals. The accounting protections in 4386 and 4392–4394 must stay in place. Individual reversals retained eight receipts and left 1,964 or 1,962 catalog differences. Recovery still needs the verified backup and payment reconciliation.

Both versions produced the same catalog check covering 2,120 facts on 361 objects. For the present 4467 it was made again on PostgreSQL 16: one digest changed, that of `rab_change_refusal`. The receipt comparison raised two reviews for ranking debug access and a retained sample viewer in the synthetic fixture. The combined historical checks still find the intentionally unmatched memory relation at 3675. In a clean local database the same 3675 check passed, along with 4468–4470. The clean catalog matched both restored catalogs. The catalog tests caught a disabled friendship trigger, an unexpected authenticated grant on the share counter and the loss of its service role grant. Retain those signals when examining a target. The release-first ordering still needs its separate media-permission review.

The [earlier booking rehearsal](../booking-recovery/candidate/dec28-reconciled-chain.json) used the previous migration bytes. The two reserved recovery candidates remain outside the shared migration directory. Treat their combined history as a separate qualification.

## Acceptance boundary

This plan does not authorize a deployment or settle any target-specific question. Reconcile the target history and permissions, including 4365, 4366 and the earlier missing claims, against the actual deployment inventory. Respect the separate stamp and Discovery owners for 4463–4466. Require the approved payment drain, provider evidence, complete passing suites on a common release revision, hosted CI and owner sign-off.
