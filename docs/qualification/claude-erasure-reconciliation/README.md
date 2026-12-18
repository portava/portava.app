# Interrupted account deletion without a repeated erasure

Roadmap 53 and 36. Branch `claude/rc-erasure-reconciliation`. 18 December 2026. Synthetic accounts and disposable databases only. No provider contacted. No migration added.

## Answer

**Keep account deletion off.** Nothing here makes it ready to turn on. The [decisions](#decisions-for-the-owner), the [two open defects](#open-defects-outside-the-deletion) that lose a provider's copy, the [records this service cannot read](#what-the-service-cannot-check) and the [Storage reply](#storage-says-an-object-is-gone-in-a-way-the-code-does-not-accept) all come first.

An interrupted deletion can be replayed, by the same worker or a competing one, without sending any outside erasure twice. What an attempt could not confirm stays on the receipt through every later attempt. An administrator can read what is proved about one request without changing it.

Two things stay **blocked** until the owner decides:

- Releasing a claim that never reported back. Nothing stored proves the worker that took it has stopped.
- Finishing a deletion whose identity provider never answered, or keeps refusing. The sign-in identity stays, and so does everything that is only cleared when it goes: trips, highlights, events, location history, emergency contacts, the e-mail address and more. **This trades a delay in erasing the person's own data for keeping the one record that names the provider's copy.** The merged version made the opposite trade. Decision 6 asks which one is right, and it has to be answered before deletion is turned on.

**Use this version, not an earlier one.** Codex merged a first version in `7b0f09d58` and a corrected one in `522635a7c` and `18673bcab` ([PR 850](https://github.com/portava/portava.app/pull/850)). A review of that one found more, and this follow-up fixes it:

| Found in the merged version | Now |
|---|---|
| A provider that refused, was down or was not configured lost the only record that names its copy, because the deletion went on to remove it | The deletion stops just before the sign-in identity, and keeps that record |
| A verification the provider never reported on was skipped, with no warning, although its session id names the copy | It is asked for by its session id |
| A verification started while the provider was being asked was deleted without being asked for, and the deletion finished as confirmed | Only the verifications that were read are deleted. A later one stops the deletion before the sign-in identity, and the next attempt asks for it |
| An open Rent-a-Buddy dispute vanished with the traveller's account | It stops the deletion before the claim |
| A stop just after the claim did not say that recovery was closed | The reply and the report both say so |
| A failed attempt returned none of its warnings | It returns them, as a finished one does |

## What was wrong

[before-after.test.mts](before-after.test.mts) runs the same fourteen cases on any version. The code before this work passes none, the first version (`746b29612`) passes 7, the merged one (`ad229d2e4`) passes 10, and this one passes all 14. "Before" describes the code before any of this work, at `6b60c992b`.

| Case | Before | Now |
|---|---|---|
| A step fails after the identity vendor accepted, then a retry | Vendor asked to erase twice | Asked once |
| The vendor's answer is lost, then a retry | Completes with no warning | Not asked again; the sign-in identity stays, with the record that names the copy |
| The vendor refuses, then a retry | Completes; nothing names the copy any more | Asked again, then completes |
| A verification with a session id and no report yet | Completes; the vendor is never asked | Asked by its session id |
| An open dispute on a booking they made | Completes; the dispute is gone | Refused before anything is erased; still recoverable |
| Post and story objects refused by Storage, then a retry | Completes with objects left and nothing recorded | Completes with a warning, receipt marked |
| Counts missing from an early attempt, then two more | Last receipt reads as a full total | Marked `earlier-counts-unknown` |
| Result confirmed just before the identity deletion runs | Deadlock; the identity deletion is cancelled and never sent again | Answers "not yet"; the deletion goes through |
| The person has a creator ledger row | All content erased, then the identity deletion refused; stuck for good | Refused before anything is erased; still recoverable |
| A Buddy with another traveller's booking | Same stuck result | Same early refusal |
| The default "Saved" collection | Same stuck result | Completes |
| The chat of the person's own circle | Same stuck result | Same early refusal |
| A post shared into a moment without a caption | Same stuck result | Completes |
| A post shared to the profile that somebody replied to | Same stuck result | Completes |

The Saved collection is the widest. The app creates it for anyone who saves something, and a trigger from 0071 refuses to delete it.

## How it works now

**Outside effects.** A request to the identity vendor is written to the admin audit table before it is sent and again when it is answered.

- Recorded and never answered: not sent again.
- Proved never sent, or refused by the vendor: may be sent again.
- Could not be recorded: not sent, the attempt stops, and the row that names the reference is kept.

An answer that cannot be stored at once is tried again, and once more before the identity deletion and at the end of the attempt. If it never goes through, the reply names the reference and the answer the vendor gave. A later attempt knows only that the vendor was asked, so somebody has to keep that reply.

Canonical media already worked this way. The single Auth deletion is unchanged.

**Before the sign-in identity goes.** Removing it also removes the last records that name a vendor's copy. So the last step before it reads those records again, and stops unless the vendor is known to have accepted each one. The named steps before that point have all run by then: posts, messages, media, the profile's own fields. Most other tables have no step. They are cleared by the cascade from the identity, so they wait with it.

- Refused, or never sent: the next attempt asks again. Fix the provider or its configuration first.
- Never answered: it is not asked again. The request stays `failed` until the owner decides (decision 6).

Until then the person can still sign in, to an account whose named content is gone. Another attempt is always safe: it repeats nothing, and it erases what they added or what a failed step left behind. So the report keeps offering one, next to the decision that is needed.

The code used to say that a vendor never holds back the erasure of what is kept here. V-7 in the [trust plan](../../trust/verified-foundation-plan.md) does not say that: it only says to ask the vendor and then delete our rows. The rule was an engineering choice, and it no longer holds in full. Decision 6 asks the owner to settle it.

**Receipts.** `worker_version` now carries what the receipt cannot vouch for, such as `2026-12-18.4+storage-unconfirmed`. Every receipt owner already writes that text in the same transaction as its counts. It holds no identifier. The marks are:

| Mark | Meaning |
|---|---|
| `earlier-counts-unknown` | An earlier attempt's removals were not counted. The totals are a minimum. |
| `storage-unconfirmed` | An object may remain, and no row names it any more. |
| `identity-copy-unconfirmed` | The vendor may still hold its copy. |
| `identity-requests-unrecorded` | An earlier worker may have asked the vendor and kept no record. It is not asked again. |

Every erasing step follows one marker row in the database. Where it is missing, no attempt reached such a step, so there is nothing to be unsure of. The next attempt and the report then ignore the marks of earlier ones.

**Holds.** The service reads the records the database would refuse to lose before the claim, again just after it, and again before the one Auth deletion. If there are any, or one cannot be read, it stops. It decides nothing about them. One hold goes further than the schema: an unresolved Rent-a-Buddy dispute on the person's own booking. The database would let it go, but the other party's case goes with it and cannot be brought back. It also stops, with nothing erased, if it cannot read what the last attempt left unconfirmed.

**Rows that only needed letting go.** None of these is a retention decision; the schema had already made it.

- The default Saved collection loses its default flag, so the existing cascade can remove it.
- A moment contribution with no caption is deleted with the post or photo it pointed to. The schema does not allow an empty one. A captioned one in somebody else's moment stays without the name, as 2139 ruled.
- The person's own contributions to a moment they own are deleted first. The whole moment goes with the account anyway. On a database restored from a dump, an approved caption there used to leave the deletion stuck after everything was erased.
- A profile share kept for somebody's reply lets go of its reference row.

**Settlement.** It asks whether the identity is still there before it locks the receipt, so it can no longer cancel a deletion that is running.

**Report.** `GET /admin/deletion-requests/:id/reconciliation`, where `:id` is the request. It returns the phase, whether the account can still be recovered, what each count means (`total`, `at_least` or `unknown`), the open reasons, the next safe action, and the decision needed if there is one. It writes nothing to the request, calls no provider, and leaves out tokens, people, paths and vendor references. Opening it adds the usual admin access-log row. That row is filed under `profile` with the request id, because a type of its own needs a migration.

## Every interruption

[accountDeletionInterruption.db.test.ts](../../../artifacts/api-server/src/test/db/accountDeletionInterruption.db.test.ts) kills a real worker process with SIGKILL at each point, over real PostgreSQL. A synthetic provider keeps its own file, written to disk before it replies, so what it did survives the worker. Two new workers then replay at the same time. Each case also checks which effects had happened at the kill, and which had not been asked for.

| Stopped at | Receipt after it | Two competing replays |
|---|---|---|
| Before the claim | pending, untouched | One completes |
| After the claim | held; proved nothing erased | Refused until released |
| Canonical object: recorded, not sent | held, partly erased | Not sent again; stays unfinished (decision 3) |
| Canonical object: removed, not recorded | held, partly erased | One completes; removed once |
| Canonical object: recorded as absent | held, partly erased | One completes; removed once |
| Draft upload and remaining objects: before, after, after their rows | held, partly erased | One completes; removed once |
| Vendor erasure: recorded, not sent | held, vendor outcome unknown | Not sent; the identity stays until there is an answer (decision 6) |
| Vendor erasure: sent, answer not recorded | held, vendor outcome unknown | Sent once; the identity stays until there is an answer (decision 6) |
| Vendor erasure: answer recorded | held | One completes; sent once |
| Before the identity fence | held | One completes |
| Identity deletion: recorded, or about to be sent | held, identity present | Never sent (decision 2) |
| Identity deletion: sent, before or after settlement, at the finish | confirm the result | Two confirmations, one completion |

"Until released" matters. The product cannot release a claim or record a vendor's answer. The suite does both by hand, to prove that a replay would be safe if it could.

A worker holding an old request, or waking after another finished, changes nothing. An old token cannot finish or release a newer claim. The original token, replayed, counts nothing twice and gets no second dispatch.

## Decisions for the owner

1. **Releasing a claim that never reported back.** Who may do it, one administrator or two, and on what proof that the worker has stopped? The earlier [proposal](../account-deletion-recovery/README.md) waits 15 minutes. It should also name the single attempt it releases, not only the request. The report shows when an attempt started and whether anything was erased, which is enough to decide one case by hand. A claim also closes recovery for good, even where nothing was erased. Should a release that proves nothing was erased open it again? That needs a migration.
2. **An identity deletion that was sent and did not happen.** It is never sent again. May an administrator send it again, and on what proof that the first has finished? Accounts already stuck by the Saved collection need this answer.
3. **A canonical object whose removal was never confirmed.** It may have been sent, refused or lost. May an operator send it again after checking that the object is still there?
4. **A refused removal of post and story objects.** Should it stop the deletion, or should the paths be kept for a later sweep? Today the paths are lost, and the receipt says so. Who closes a finished deletion that carries such a mark?
5. **Records the database refuses to lose.** For each: erase it, keep it without the name, or keep the account open?
   - Creator and Buddy ledger rows (C-11; [PR 592](https://github.com/portava/portava.app/pull/592) proposes one answer).
   - Rent-a-Buddy booking, payment, support, safety and studio records.
   - Evidence on a report the person filed.
   - Recaps of a shared moment they own.
   - Trust restrictions.
   - The chat of their own circle. **This stops everyone who owns a circle chat.**
   - A plan that belongs only to a subgroup they made.
   - Two captions in somebody else's moment that would become the same nameless row.
   - An unresolved dispute on a booking they made. This one stops the deletion only because nobody has ruled on it. **Some can never clear today.** Either person can report a booking, which opens a dispute and leaves the booking as it was. The only way to resolve one refuses a booking that is not `disputed`. The same tool refuses a `disputed` booking with two open disputes, or with none until one of them reports it. One such report holds the traveller's account until somebody corrects the record.
6. **An identity vendor that never answered, or keeps refusing.** Who checks with the vendor, and how is the answer recorded? Nothing in the product can record one today. May an operator ask again? And may a deletion finish without an answer? Two ways are open:
   - Keep the sign-in identity until there is an answer, as now. It can be undone, and it needs no migration. The cost is that everything cleared only with the identity stays as long as the vendor is silent.
   - Move the vendor's name and reference to a record that names no person, linked to the request, and let the deletion finish. The cost is that a reference to an identity check outlives the account, so the owner has to say for how long. It needs a migration: the audit table allows a row without a person only for the receipt of a finished deletion (4043).

   A refusal can also be permanent, for instance because the vendor no longer has the copy. Who may close that?
7. **Old receipts.** May one with no confirmed result be closed by hand after checking the identity provider? And is a finished one from a worker that kept no record checked, or accepted as it is? The report holds both until you say.
8. **Open commitments this service cannot read** (next section). What should happen to each when the person leaves?

Codex owns whether the marks should move to a column of their own. That needs a migration, so none was added.

## What the service cannot check

Some private tables give the service role no read access. Two effects:

- **Trail fares, shared trip funding, Roam outings, parties and trip links, and trip reservation links.** An open one disappears with the account or is left naming a person who is gone. The report lists these under `notChecked` and asks for a look before anyone executes. [target-check.sql](target-check.sql) counts them for open deletions.
- **`rab_rescue_responses` (4306).** This one would refuse the deletion, so it cannot be skipped. Where the table exists, **nobody with a Buddy profile can be deleted**. Every attempt stops before the claim with `erasure_hold_not_permitted`. [rescue-response-read.proposal.sql](rescue-response-read.proposal.sql) opens the one column that is needed, to the service role alone. A test applies it and then deletes such an account. It is a proposal without a number.

Both need a migration, which is Codex's to number.

## Open defects outside the deletion

Both have the same effect: **a verification at the provider that nothing in our database points to**. A later deletion reads no row for it, asks for nothing, and finishes as confirmed while the provider still holds the copy. This work cannot see or report either one. Both were found by reading the code, and no test reproduces them yet. They are not fixed here, and both have to be fixed before deletion is turned on.

1. **A second verification while one is open** (`routes/verification.ts`). The route opens a session at the provider first and stores it second. The database allows one open verification for each person, so the second insert is refused (`23505`). The route then answers with the link of the **new** session and the id of the **old** one, and the new id is stored nowhere. The person can send their document and selfie through that link. The provider's report on it finds no row, is dropped and is answered with 200, so it is not sent again. The person is not verified either. The app hides the button while a check is open, so this takes a second device, an old screen or a direct call. This is certain for a provider that opens a new session on each call. What Sumsub does with a second applicant for the same person has not been checked.
2. **The 90-day clean-up** (`identityVerification/retention.ts`). Every six hours, unless configured otherwise, it deletes `failed` and `expired` verifications that have not changed for 90 days, and does not ask the provider first. The row holds the only reference. A failed check can have a document behind it just like a successful one. A deletion request can wait for 90 days before it runs, so the row can also go while a request is waiting.

All three providers receive the account id when a session is opened, so such a copy can still be looked up there by that id. Nothing in the product does it.

## Known limits

- A hold written after the second read and before the third is met only once the content is gone. Two people with captions on one moment can reach this: when the first is deleted, their caption takes the nameless place, and the second can no longer lose their name. Closing the gap needs a lock or a fence in a migration. Relaxing the unique key instead would let a moment collect nameless duplicates, so do not do that.
- A verification started between the last vendor check and the identity deletion is not seen. The same lock would close that.
- A stop just after the claim erases nothing and still closes recovery. Undoing that needs a migration (decision 1).
- A receipt stamped exactly `2026-12-18.3` cannot vouch for a verification that had only a session id. None should exist, because deletion is off. [target-check.sql](target-check.sql) lists the versions it finds.
- If Storage refuses a removal and the post list then cannot be read, the rows are kept and a retry removes every object, but the `storage-unconfirmed` mark stays. It asks for a check that is not needed. It never hides a leftover.
- PostgreSQL rechecks a row that loses two references in one deletion, and refuses if its parent has already gone. Which goes first depends on the order the keys were created in. Eleven tables have that shape. The moment contributions were the only ones an ordinary person could reach, and they are fixed. A test lists the other ten with the reason each is safe, and fails if a new one appears.

## Storage says an object is gone in a way the code does not accept

Not caused by this change, and not changed here.

Canonical media cleanup accepts an object as gone only when Storage answers HTTP 404 with `statusCode: "NoSuchKey"` (`retainedObjectIdentity` in `MediaLifecycleService.ts`). Supabase's published source answers HTTP 400 with `statusCode: "404"` and `code: "NoSuchKey"`, and the installed client drops `code`. With that reply in the synthetic provider, the object is removed, its absence is never accepted, and the deletion stays unfinished at `erase_canonical_account_media`. It fails safely: nothing repeats and nothing is reported as done.

Record one real reply for a missing key from a sandbox bucket before relying on either shape. That function is shared with media retention, so it belongs with its owner.

## Retired proposals

4365 and 4366 stay retired. Neither is in this branch and nothing was taken from them. [target-check.sql](target-check.sql) reports `blocked` if any function, column or ledger row of either is found on a target.

## Before release

1. Run [target-check.sql](target-check.sql) on each target as the database owner. It is a read-only transaction that returns counts and object names. It stops with an error rather than count under row-level security. Open every receipt it counts in the report.
2. Fix the two [open defects](#open-defects-outside-the-deletion), and settle the two grants and the Storage reply above. Configure the identity provider that issued the stored verifications. Without it, every deletion of a verified person stops before the identity. Only one provider can be configured at a time, so a person checked by two needs an attempt under each.
3. Deploy one version at a time, and no older worker beside it, the merged version included. That one goes on after a vendor refuses, and erases an open dispute. Start no new attempt, wait until no request is `executing`, then stop the older workers. Stopping one in the middle leaves a claim that nothing can release (decision 1).
4. Still unverified with real services: how Stripe, Persona and Sumsub answer a second erasure request, or one for a session that was opened and never used (a refusal would stop that person's deletion every time), Supabase Auth error shapes and timing, and the report on a device. The admin deletion screen on the release branch now shows this report (`travel-buddy-standalone/app/admin/deletion-requests.tsx`). It was read against this version: it accepts every phase, next action and reason the report can send.
5. `intel_evidence.media_asset_id` would also refuse to be emptied, because that table is append-only. No application code writes the column today.

## Rollback

Turn deletion off first, and open the report of every unfinished request before anything is reverted. The report goes with the code.

- To undo this follow-up only, revert its merge. That returns to the version in PR 850, with the faults listed at the top.
- To undo all of it, revert the changes under `src/services/accountDeletion`, in `providerErasure.ts`, and in `routes/admin.ts`, `routes/adminDeletionReconciliation.ts` and the lines of `routes/index.ts` that mount it. They go together: `admin.ts` does not load without the new files. The release merges also carry other work, so do not revert those whole.

There is no schema to undo. The vendor records stay in the admin audit table, older code ignores them, and they go with the profile.

**Run no deletion on an older worker, neither a first attempt nor a retry.** The protections stop with the code:

- It erases without looking for holds, or without looking for disputes. A dispute is then gone for good. Before PR 850, a ledger row left the account erased and stuck.
- It overwrites a marked version with its own and gives no warning, so the mark is lost. This was checked by running the older worker on a marked receipt. Find them first: `SELECT deletion_request_id FROM user_deletion_requests WHERE worker_version LIKE '%+%'`.
- It can ask the identity vendor a second time, or remove the last record that names the vendor's copy.

## Commands and results

From `artifacts/api-server`, on disposable PostgreSQL 17 databases with the migrations through 4390. `LOCAL_DB_URL` used the `localhost` host that CI uses. CI runs PostgreSQL 16.

```bash
node --import tsx/esm --test src/test/db/accountDeletionInterruption.db.test.ts
```

| Check | Result |
|---|---|
| `accountDeletionInterruption.db.test.ts` | 81 pass. It also passed six repeats in a row, two at a time |
| `accountDeletionTargetCheck.db.test.ts` | 10 pass, two of them from the release branch |
| `accountDeletionRecovery.db.test.ts` and `accountRecovery.db.test.ts` | 82 and 58 pass |
| The deletion, media, identity and admin unit files | 24 files, 396 pass |
| 193 unit files that scan the source, among them those that read a changed file | 5,054 pass, 2 fail. `docCitations` and `frozenDirCheck` run two of the guards below and fail on the same files |
| The failing case of `schemaColumnProductionScan`, run alone | Passes. The whole file was not run; it spins when a case fails |
| Source typecheck | Clean |
| Test typecheck | 860 errors. Two are in `adminProfileActions.test.ts` and were there before |
| `before-after.test.mts` | 0 of 14 at `6b60c992b`, 7 at `746b29612`, 10 at `ad229d2e4`, 14 now |

To check that the tests can fail, the code behind a protection was removed in a throwaway copy. All 19 removals for this follow-up made the test for that protection fail. One had survived at first, so a test was added for it.

53 of 61 repository guards pass. The other eight:

- `check:census-freshness` names `accountDeletionInterruption.db.test.ts`. That one is from this change, and the acknowledgement is Codex's to renew.
- `check:doc-citations`: nine citations of `portavaRoutes.ts`, whose lines moved on the release branch.
- `check:production-drift`: `roam_calendar_links` (4389) is not on its list.
- `check:frozen-dir`, `check:test-registration`, `check:writerless-reads` and `check:silent-supabase-writes` name files of other work.
- `check:layover-stored-replay` needs an argument, so it was not run.

**Changes to existing tests.** Each one follows a rule that changed, and no threshold moved.

- `accountDeletionRecovery.db.test.ts`: the attempt from before counts were recorded now carries the erasure marker, as every worker that could claim a request wrote it first. Its assertions are the same. A new case covers the same attempt without the marker.
- `accountDeletionInterruption.db.test.ts` and `accountDeletionReconciliation.test.ts`: earlier attempts that had erased something carry the marker too. A vendor that did not answer now stops the deletion before the identity, so the cases that expected a finished deletion expect that stop. The report offers another attempt there instead of telling the reader to wait.
- `adminProfileActions.test.ts`: its fake can hold a verification and refuse one database function.

**MSW was not added.** It is not installed, and CI installs from a frozen lockfile. Every worker process installs the same local handlers before it loads the service, and any other host is refused.

**Not run.** `telegraphLinkPreviews.db`, `accountDeletionMediaBoundary.native` and `memoryLifecycleLive`. No real provider, shared database, device or deployment was used.

## Buddy deletion preflight on December 18

The [read-only target check](target-check.sql) used to say `clear` for an open deletion held by a Buddy with no rescue replies. The [worker](../../../artifacts/api-server/src/services/accountDeletion/erasureHolds.ts) still has to read the Buddy reference column to establish that there are no replies. On the release schema, 4306 withholds that read.

The report now counts distinct affected owners under `buddy_owners_with_uncheckable_rescue_hold`. A positive count requires receipt review. Retired objects and failed protocol checks still take precedence. The check requires schema usage, effective read permission on the Buddy column and, when row security is enabled, a role able to bypass it. It leaves a pre-feature database alone. A zero count does not establish that the worker can handle future requests or that an identity provider completed an erasure.

The new regression reproduced the false clear on a disposable PostgreSQL 16.15 copy through 4390. All ten [target tests](../../../artifacts/api-server/src/test/db/accountDeletionTargetCheck.db.test.ts) passed after the correction. The tests cover no replies, a different column grant, the exact column grant, an absent table, open versus closed requests and a simultaneous retired scheduler marker. All simulated grants were rolled back. This change grants no access and does not run a deletion.
