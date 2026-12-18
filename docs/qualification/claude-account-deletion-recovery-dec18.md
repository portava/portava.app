# Interrupted account deletion: recovery evidence, 18 December 2026

Base `cb1ed848c`, branch `claude/q-account-deletion-recovery-20261218`. Live execution flags and retention policy are unchanged. No migration was added.

## Answer

An interrupted deletion never reported a false completion, sent a second Auth deletion or touched a second account in any run here. Two defects were reproduced and fixed. One gap remains: a worker that stops after the claim and before the Auth dispatch leaves the account partly erased with no product path forward. That needs SQL, so it is an unapplied [proposal](account-deletion-recovery/README.md).

## What already existed

Only `POST /admin/deletion-requests/:id/execute` erases an account. The scheduler and the internal `execute-due` route are retired. Each removal of a post, comment, media row or event commits with its count on the receipt, under the attempt's token. `prepare_account_auth_deletion` records the dispatch, one Auth deletion is sent, and `settle_account_auth_deletion` completes only when the identity is absent. `accountRecovery.db.test.ts` (58 tests) covers these SQL owners and contention between sessions. It passed 58 of 58 on the base.

## Defects fixed

Both are in `AccountDeletionService.ts`.

1. **A lost claim reply wedged the request.** If the claim committed but its reply was lost, the row stayed `executing` under a token only that call held, with nothing erased. The service now returns its own row to `failed` through the existing finish owner. It never continues on an unconfirmed claim. If the release is also uncertain, the claim stays held.
2. **Unknown earlier counts looked like real totals.** An attempt from before counts were recorded leaves `{}`. A later attempt then reported its own totals as if complete. The result now warns that earlier removals are unknown. No number is inferred.

On the base service, 4 of the 81 new tests fail: the lost claim, its failed release, and two unknown-count cases.

## Interleavings

Each account holds 1 canonical media asset, 2 media events, 2 posts (one with another person's reply), a draft upload, a story and 4 stored objects. A complete receipt reads deleted `{posts 1, media_assets 1, media_events 2}`, tombstoned `{posts 1}`.

"Steps" are media events, canonical bytes, canonical row, draft bytes, draft row, post and story bytes, each post, comments, stories, derived memory, profile and account state.

| Interruption | Auth deletions | Receipt after it | Way forward | Final receipt |
|---|---|---|---|---|
| Stop before the claim commits | 0 | pending | Reviewed attempt | complete, exact |
| Claim committed, reply lost | 0 | failed, nothing erased (was: stuck executing) | Reviewed attempt | complete, exact |
| Claim refused with 503 | 0 | pending | Reviewed attempt | complete, exact |
| Stop before or after any step (26 cases) | 0 | executing, counts equal committed removals | None in the product; proposal | stays executing |
| Reply lost at any step | 0 at failure | failed, or continues | At most one reviewed attempt | complete, exact |
| Step refused with 503, except the next two rows | 0 at failure | failed, or continues | At most one reviewed attempt | complete, exact |
| Canonical media removal refused | 0 | failed; every retry fails | Confirm the object absent, then retry | complete, exact |
| Post and story bytes refused | 1 | completed, with a warning | None: 2 objects remain and no row names them | complete, exact |
| Stop before the dispatch record | 0 | executing | None in the product; proposal | stays executing |
| Stop after the dispatch record, or its reply lost | 0 | executing, dispatched | Operator removes the identity, then reconcile | complete, exact |
| Auth 404, 500 or 504, account absent | 1 | completes at once | None needed | complete, exact |
| Auth 404, 500 or 504, account still present | 1 sent, none done | executing, dispatched | As above; never sent again | held |
| Stop after Auth, before or after settlement, or at the finish; settlement or finish reply lost | 1 | executing or completed; caller told not complete | Reconcile | complete, exact, same receipt |
| Late worker after its claim was replaced (4 points) | 1 in total | unchanged by the late worker | None needed | complete, exact |
| Lease timestamp already expired | 0 | executing | A second claim is still refused | held |
| Three admin commands, one stale, one without an admin, and the scheduler | 1 | one execution | None needed | complete, exact |
| Cancelled, then an old confirmation arrives | 0 | refused; the new request is untouched | None needed | pending |

In every held state a second admin attempt, a restore, a cancellation, a reactivation, the scheduler and reconcile were each tried. None changed the receipt, the content or the number of removals. A null count is refused by the receipt owner. The bystander account was compared before and after the whole suite.

## Tests and commands

From `artifacts/api-server`. Database suites also need `LOCAL_DB_URL` for a disposable, fully migrated `portava_local`.

```
SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy node --import tsx/esm --test <files>
```

| Files | Result |
|---|---|
| `src/test/db/accountDeletionRecovery.db.test.ts` | 81 pass, 0 fail, 0 skip |
| Same, base service | 77 pass, 4 fail |
| `src/test/accountDeletion*.test.ts` and eight neighbours | 316 tests: 313 pass, 3 fail, 0 skip |
| `account-deletion-recovery/proposal.test.mts` | 4 pass, 0 fail, 0 skip |

The eight neighbours are `failOpenAccountDeletionReads`, `intelEvidenceReference`, `adminProfileActions`, `memoryImportBatches.pglite`, `verificationProviderErasure`, `mediaEventPrivacy`, `diagnosticPrivacy` and `failedReadFabricatesSafety`.

The 3 failures also fail with the base service: two in `failedReadFabricatesSafety` (hard-delete wording and a clean-read case) and one in `mediaEventPrivacy` (a fake whose `from` always throws). They are left alone.

Removing a guard turns the new suite red: sending Auth without a confirmed dispatch record (2 fail), treating an unsettled Auth deletion as complete (1), ignoring a failed memory erase (1).

Two existing test files changed. The cascade test now expects the receipt read that follows the claim. The shared fake now stores the worker version, as the real finish owner does.

## Limits

- The process stop is simulated: every later call from that worker fails. No process was killed.
- Auth and Storage are in-memory fakes. Real provider error shapes and timing are unverified.
- The database was PostgreSQL 17 with the chain from 2093 onward, 795 of 797 files applied. 2970 and 3982 are the known unreplayable files. `pg_cron` was a stub schema, and the chain was applied by a scratch copy of the harness.
- A scratch loader replaced `pressedPostgres.ts` with a direct connection to that database. The suites have not run through the unmodified CI harness.
- `accountRecovery.db.test.ts` ran on the base only. Free disk fell below the 1 GB stop line before its rerun with this change.
- After the last database run, the shared helper gained one return type and nothing else.
- Settlement needs the profile row to go with the Auth identity. The chain has that cascade; a target without it would never settle. Check this on the target.
- If a claim commits after the service has already looked for it, the request still stays held.
- After a lost claim is released, the account owner still cannot cancel, although nothing was erased. The recovery owner refuses any request whose execution has started.
- The unknown-count warning is on the attempt's result, not stored. It is lost once a later attempt records a version. The proposal stores it.

## Decisions for the owner

1. Accept the release proposal, with its authority and 15-minute wait?
2. Canonical media removal is sent once by design. One provider 503 therefore blocks the deletion until someone confirms the object is absent. Should an operator be able to send it again?
3. A failed removal of post and story bytes does not stop the deletion, by an existing test. The paths are then lost. Should it stop, or should the paths be kept for a later sweep?
4. A dispatched deletion whose Auth call failed is never sent again. The only route is removing the identity at the provider, then reconcile. Is that acceptable?

## Integrated follow-up on December 18

The release candidate reproduced the three failures above. The post fixture now routes permanent removal through the existing 4378 test helper. It verifies that each failed interest read leaves the post intact and the deletion incomplete, and that clean reads still allow removal. The media test injects its failure before the generic fixture can acknowledge erasure. The only table read permitted in this case is the claim evidence lookup.

The same 316 local tests passed with zero skips. The integrated database suite remains a separate GitHub check. The interrupted-worker proposal stays outside the migration chain. No live erasure or provider operation was run.
