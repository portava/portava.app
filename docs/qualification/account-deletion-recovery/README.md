# Release an interrupted account deletion (migration 4455)

`artifacts/api-server/src/migrations/4455_release_interrupted_account_deletion.sql`, applied nowhere except a disposable local database. It was the unnumbered proposal of this folder until 27 December 2026.

It turns nothing on. Permanent deletion stays behind `ACCOUNT_DELETION_ENABLED`, which nothing here reads or changes.

## Why

When a worker stops after the claim commits and before the Auth dispatch, the request stays `executing` under a token nobody holds. Retry, restore and cancel are refused, and settlement answers `terminal_dispatch_unverified`. The account is partly erased and no product path continues it. No earlier SQL owner can release that claim, so application code could not fix this safely.

## What the owner decided, 27 December 2026

- An administrator may release a stuck deletion. One is enough.
- 15 minutes after the attempt began. The wait only avoids competing with a healthy worker; the token provides the safety. A healthy run longer than that could be released, and would then stop with partial counts recorded.

## What it adds

1. `release_interrupted_account_deletion(p_actor, p_request, p_generation, p_reason)`, service role only. It checks for an active admin, takes the same locks as the claim owner, and returns an undispatched attempt to `failed`. It erases nothing. A new attempt still needs the reviewed admin claim. The old token stops working in the same commit, so a late worker cannot change a fenced row or obtain the Auth dispatch. It is audited once and idempotent.
2. `earlier_counts_unknown` on the receipt. `{}` on a receipt that no counting worker stamped means "not recorded". The marker keeps that visible after a later attempt. No number is inferred.
3. `mark_unknown_deletion_counts`, a trigger at the claim. It sets the marker on a later receipt of that kind, by the rule the service uses for its warning: from before 4040, or an unstamped earlier attempt that got as far as the erasure fence.

It refuses a dispatched deletion. Only `settle_account_auth_deletion` may finish that.

Late writes that carry no token (storage removal, story rows, profile anonymisation) are idempotent removals for the same account. A worker that is still running after its claim was released can therefore still do some of those.

## How an administrator uses it

`POST /admin/deletion-requests/:id/reconcile` with the generation and a reason. It asks for the settlement first. Only when that answers `terminal_dispatch_unverified` does it ask for the release, and then it answers `completed: false, released: true`. A refusal says why: too early, changed, or not an active administrator. When the answer of the database was lost, it says that the release could not be confirmed; asking again is safe. Everything else stays on hold as before.

The queue says `can_release` for such an attempt, and the admin screen has a button for it. The report names the next step: wait during the first 15 minutes, then release.

Without 4455, or with another text of it, the server asks for no release, the queue offers none, and the report says that this database cannot do it. An older app does not show the button.

A release does not open recovery again, even where nothing had been erased.

## Order and rollback

Requires 4040, 4043, 4370, 4376 and 4378. Independent of 4450 to 4454. Server and database can go in either order.

`db/rollback/2026-12-27-4455-release-interrupted-account-deletion-rollback.sql` drops all three objects. It refuses while any receipt carries the unknown marker: record those receipts first. Released rows stay `failed`, which the claim owner accepts, and their audit rows stay.

## Evidence

- `artifacts/api-server/src/test/db/accountDeletionRelease.db.test.ts`, 6 tests: the stuck attempt without 4455, install, second install, both refusals of the rollback, rollback and reinstall, the route, the marker at the claim, and a worker that comes back late. With deletion switched off, a digest of every row in the `public`, `auth` and `storage` schemas shows that a release changes `user_deletion_requests` and `moderation_actions` and nothing else, and that no attempt starts or finishes after it.
- `artifacts/api-server/src/test/accountDeletionRelease.test.ts`: the answers of the route, the queue and the report.
- `artifacts/api-server/src/test/db/accountDeletionInterruption.db.test.ts` uses the release wherever a killed worker process is replayed.
- `proposal.test.mts` in this folder. It takes 4455 back first and then runs the numbered files. It stops the real executor before and after each write of one deletion. The run of 27 December against the numbered files: 4 pass, 115 writes and 230 stops:

| State after the stop | Runs | Outcome |
|---|---|---|
| Never claimed | 13 | One reviewed attempt completes |
| Claimed, not dispatched | 208 | Release, then one reviewed attempt completes |
| of those, media object claimed for removal but not sent | 2 | Completes only after the object is confirmed absent |
| Dispatched, account absent | 4 | Reconcile completes |
| Dispatched, account present | 2 | Release refused; stays held |
| Already complete | 3 | Reconcile reports it once |

Every run that completed kept its original request, had exact totals and sent one Auth deletion.

From `artifacts/api-server`, with `LOCAL_DB_URL` naming a disposable, fully migrated `portava_local`:

```
SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
  node --import tsx/esm --test ../../docs/qualification/account-deletion-recovery/proposal.test.mts
```

Permanent deletion is switched off in every environment. The test switches it on for its own process and sets the owner's rulings on single tables aside, as `accountDeletionRecovery.db.test.ts` does.
