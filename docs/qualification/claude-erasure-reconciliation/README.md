# Interrupted account deletion without a repeated erasure

Roadmap 53 and 36. Branch `claude/rc-erasure-reconciliation`. 18 December 2026. Synthetic accounts and disposable databases only. No provider contacted. No migration added.

## Answer

An interrupted deletion can now be replayed, by the same worker or a competing one, without sending any outside erasure twice. What an attempt could not confirm stays on the receipt through every later attempt. An administrator can read what is proved about one request without changing it.

Releasing a claim that never reported back is still **blocked**. Nothing stored proves the worker that took it has stopped.

**The code is already on the release branch.** Codex merged a first version in `7b0f09d58` and the corrected one in `522635a7c` and `18673bcab`. Do not release or test deletions from a commit between them. The first version still had these faults:

- The last three cases in the table below left an account stuck, with its content erased. So did a subgroup-only plan and an approved caption in the person's own moment.
- A request to the identity vendor that could not be recorded lost the only row that names its reference.
- The interruption suite could not run on CI. It did not accept `localhost`, the host CI uses, so all 44 of its cases were cancelled.

Three things need an answer before release: the [decisions](#decisions-for-the-owner), the [records this service cannot read](#what-the-service-cannot-check), and the [Storage reply](#storage-says-an-object-is-gone-in-a-way-the-code-does-not-accept) that may stop every deletion with a canonical photo.

## What was wrong

[before-after.test.mts](before-after.test.mts) runs the same eleven cases on any version. The code before this work passes none, the first version (`746b29612`) passes 8, and the corrected one passes all 11. "Before" describes the code before any of this work, at `6b60c992b`.

| Case | Before | Now |
|---|---|---|
| A step fails after the identity vendor accepted, then a retry | Vendor asked to erase twice | Asked once |
| The vendor's answer is lost, then a retry | Completes with no warning | Completes, reference named, receipt marked |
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

Canonical media already worked this way. The single Auth deletion is unchanged.

**Receipts.** `worker_version` now carries what the receipt cannot vouch for, such as `2026-12-18.3+storage-unconfirmed`. Every receipt owner already writes that text in the same transaction as its counts. It holds no identifier. The marks are:

| Mark | Meaning |
|---|---|
| `earlier-counts-unknown` | An earlier attempt's removals were not counted. The totals are a minimum. |
| `storage-unconfirmed` | An object may remain, and no row names it any more. |
| `identity-copy-unconfirmed` | The vendor may still hold its copy. |
| `identity-requests-unrecorded` | An earlier worker may have asked the vendor and kept no record. It is not asked again. |

**Holds.** The service reads the records the database would refuse to lose before the claim, again just after it, and again before the one Auth deletion. If there are any, or one cannot be read, it stops. It decides nothing about them. It also stops, with nothing erased, if it cannot read what the last attempt left unconfirmed.

**Rows that only needed letting go.** None of these is a retention decision; the schema had already made it.

- The default Saved collection loses its default flag, so the existing cascade can remove it.
- A moment contribution with no caption is deleted with the post or photo it pointed to. The schema does not allow an empty one. A captioned one in somebody else's moment stays without the name, as 2139 ruled.
- The person's own contributions to a moment they own are deleted first. The whole moment goes with the account anyway. On a database restored from a dump, an approved caption there used to leave the deletion stuck after everything was erased.
- A profile share kept for somebody's reply lets go of its reference row.

**Settlement.** It asks whether the identity is still there before it locks the receipt, so it can no longer cancel a deletion that is running.

**Report.** `GET /admin/deletion-requests/:id/reconciliation`, where `:id` is the request. It returns the phase, what each count means (`total`, `at_least` or `unknown`), the open reasons, the next safe action, and the decision needed if there is one. It writes nothing to the request, calls no provider, and leaves out tokens, people, paths and vendor references. Opening it adds the usual admin access-log row. That row is filed under `profile` with the request id, because a type of its own needs a migration.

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
| Vendor erasure: recorded, not sent | held, vendor outcome unknown | One completes; not sent; receipt marked |
| Vendor erasure: sent, answer not recorded | held, vendor outcome unknown | One completes; sent once; receipt marked |
| Vendor erasure: answer recorded | held | One completes; sent once |
| Before the identity fence | held | One completes |
| Identity deletion: recorded, or about to be sent | held, identity present | Never sent (decision 2) |
| Identity deletion: sent, before or after settlement, at the finish | confirm the result | Two confirmations, one completion |

"Until released" matters. The product cannot release a claim, so the suite releases it by hand to prove that a replay would be safe if it could.

A worker holding an old request, or waking after another finished, changes nothing. An old token cannot finish or release a newer claim. The original token, replayed, counts nothing twice and gets no second dispatch.

## Decisions for the owner

1. **Releasing a claim that never reported back.** Who may do it, one administrator or two, and on what proof that the worker has stopped? The earlier [proposal](../account-deletion-recovery/README.md) waits 15 minutes. It should also name the single attempt it releases, not only the request. The report shows when an attempt started and whether anything was erased, which is enough to decide one case by hand.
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
6. **An identity vendor that never answered.** How long is its reference kept once the account is gone, and who checks it? May an operator ask the vendor again?
7. **Old receipts.** May one with no confirmed result be closed by hand after checking the identity provider? And is a finished one from a worker that kept no record checked, or accepted as it is? The report holds both until you say.
8. **Open commitments this service cannot read** (next section). What should happen to each when the person leaves?

Codex owns whether the marks should move to a column of their own. That needs a migration, so none was added.

## What the service cannot check

Some private tables give the service role no read access. Two effects:

- **Trail fares, shared trip funding, Roam outings, parties and trip links, and trip reservation links.** An open one disappears with the account or is left naming a person who is gone. The report lists these under `notChecked` and asks for a look before anyone executes. [target-check.sql](target-check.sql) counts them for open deletions.
- **`rab_rescue_responses` (4306).** This one would refuse the deletion, so it cannot be skipped. Where the table exists, **no Buddy profile can be deleted** until a migration grants the service role `SELECT (buddy)`.

Both need a migration, which is Codex's to number.

## Known limits

- A hold written after the second read and before the third is met only once the content is gone. Closing that gap needs a database lock.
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
2. Settle the two grants and the Storage reply above.
3. Deploy one version at a time. A worker from before this change does not read the vendor records or the holds. Let it finish, or stop it, before any retry runs on the new one.
4. Still unverified with real services: how Stripe, Persona and Sumsub answer a second erasure request, Supabase Auth error shapes and timing, and the report on a device. The admin screens do not show it yet.
5. `intel_evidence.media_asset_id` would also refuse to be emptied, because that table is append-only. No application code writes the column today.

## Rollback

Revert the changes to the files under `src/services/accountDeletion`, `providerErasure.ts` and the report route. The release merges also carry other work, so do not revert those whole. There is no schema to undo. The vendor records stay in the admin audit table, older code ignores them, and they go with the profile.

Two protections stop with it, so do not retry a failed deletion on the older worker until a person has read its report:

- It overwrites a marked version with its own and gives no warning, so the mark is lost. This was checked by running the older worker on a marked receipt. Find them first: `SELECT deletion_request_id FROM user_deletion_requests WHERE worker_version LIKE '%+%'`.
- It can ask the identity vendor a second time.

## Commands and results

From `artifacts/api-server`, on disposable PostgreSQL 17 databases with the migrations through 4387. `LOCAL_DB_URL` used the `localhost` host that CI uses. CI runs PostgreSQL 16.

```bash
node --import tsx/esm --test src/test/db/accountDeletionInterruption.db.test.ts
```

| Check | Result |
|---|---|
| `accountDeletionInterruption.db.test.ts` | 63 pass. The same suite with 61 cases also passed four repeats in a row on a loaded machine |
| `accountDeletionTargetCheck.db.test.ts` | 8 pass |
| `accountDeletionRecovery.db.test.ts` and `accountRecovery.db.test.ts` | 81 and 58 pass |
| `accountDeletionReconciliation.test.ts` | 32 pass |
| Those 32, the other deletion, media, identity and admin unit files, and two citation scans | 30 files, 559 pass |
| 186 test files that scan the source | Pass. `schemaColumnProductionScan` failed on payments names until `18673bcab`; its failing case was run again there and passes |
| Source typecheck | Clean |
| Test typecheck | 867 errors, none in these files |
| `before-after.test.mts` | 0 of 11 at `6b60c992b`, 8 of 11 at `746b29612`, 11 of 11 now |

To check that the tests can fail, the code behind a protection was removed in a throwaway copy. Each of 33 removals made the test for that protection fail, 14 of them on the final code.

58 of 61 repository guards pass. The other three are not caused by this work:

- `check:telegraph-inventory`: its migration count is one short since 4386.
- `check:silent-supabase-writes`: its baseline still counts a write in `routes/events.ts` that has been fixed.
- `check:layover-stored-replay` needs an argument, so it was not run.

**For Codex.** The release branch already has the census acknowledgement for the two database suites. Nothing else is owed for this change.

**Changes to existing tests.** Seven older fakes gained one `.is()` builder method. Two ordering assertions now say exactly what may come before the first erasure: reading the receipt and the holds. One warning list in `accountDeletionRecovery.db.test.ts` is fuller. The fake in `mediaEventPrivacy.test.ts` also answers the second hold read. `routesIndexMounting.test.ts` counts the report route. The two schema scans have a ceiling for the new `erasureHolds.ts` file; no existing ceiling moved.

**MSW was not added.** It is not installed, and CI installs from a frozen lockfile. Every worker process installs the same local handlers before it loads the service, and any other host is refused.

**Not run.** `telegraphLinkPreviews.db`, `accountDeletionMediaBoundary.native` and `memoryLifecycleLive`. No real provider, shared database, device or deployment was used.

## Buddy deletion preflight on December 18

The [read-only target check](target-check.sql) used to say `clear` for an open deletion held by a Buddy with no rescue replies. The [worker](../../../artifacts/api-server/src/services/accountDeletion/erasureHolds.ts) still has to read the Buddy reference column to establish that there are no replies. On the release schema, 4306 withholds that read.

The report now counts distinct affected owners under `buddy_owners_with_uncheckable_rescue_hold`. A positive count requires receipt review. Retired objects and failed protocol checks still take precedence. The check requires schema usage, effective read permission on the Buddy column and, when row security is enabled, a role able to bypass it. It leaves a pre-feature database alone. A zero count does not establish that the worker can handle future requests or that an identity provider completed an erasure.

The new regression reproduced the false clear on a disposable PostgreSQL 16.15 copy through 4390. All ten [target tests](../../../artifacts/api-server/src/test/db/accountDeletionTargetCheck.db.test.ts) passed after the correction. The tests cover no replies, a different column grant, the exact column grant, an absent table, open versus closed requests and a simultaneous retired scheduler marker. All simulated grants were rolled back. This change grants no access and does not run a deletion.
