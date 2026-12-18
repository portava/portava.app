# Proposal: release an interrupted account deletion

Not a migration. Unnumbered, applied nowhere except a disposable local database. It needs an owner decision.

## Why

When a worker stops after the claim commits and before the Auth dispatch, the request stays `executing` under a token nobody holds. Retry, restore and cancel are refused, and `/reconcile` answers `terminal_dispatch_unverified`. The account is partly erased and no product path continues it. No existing SQL owner can release that claim, so application code cannot fix this safely.

## What `up.sql` adds

1. `release_interrupted_account_deletion(p_actor, p_request, p_generation, p_reason)`, service role only. It checks for an active admin, takes the same locks as the claim owner, and returns an undispatched attempt to `failed`. It erases nothing. A new attempt still needs the reviewed admin claim. The old token stops working in the same commit, so a late worker cannot change a fenced row or obtain the Auth dispatch. It is audited once and idempotent.
2. `earlier_counts_unknown` on the receipt. `{}` on a receipt that no counting worker stamped means "not recorded". The marker keeps that visible after a later attempt. No number is inferred.

It refuses a dispatched deletion. Only `settle_account_auth_deletion` may finish that.

Late writes that carry no token (storage removal, story rows, profile anonymisation) are idempotent removals for the same account.

## If accepted

- Requires 4040, 4043, 4370, 4376 and 4378. Give it the next free number.
- `/admin/deletion-requests/:id/reconcile` would call it when settlement answers `terminal_dispatch_unverified`. The admin screen already names this state but offers no action.
- The claim owner should set the marker for any later legacy row. The service warns about such rows today.

## Owner decisions

- Who may release, and whether one admin is enough.
- The 15-minute wait. It only avoids competing with a healthy worker; the token provides the safety. A healthy run longer than that could be released and would then stop with partial counts recorded.

## Rollback

`down.sql` drops both objects. It refuses while any receipt carries the unknown marker. Released rows stay `failed`, which the current claim owner accepts.

## Evidence

`proposal.test.mts`: 4 pass, 0 fail, 0 skip, in 12 minutes. It stops the real executor before and after each of the 87 writes in one deletion (174 runs):

| State after the stop | Runs | Outcome |
|---|---|---|
| Never claimed | 3 | One reviewed attempt completes |
| Claimed, not dispatched | 164 | Release, then one reviewed attempt completes |
| of those, media object claimed for removal but not sent | 2 | Completes only after the object is confirmed absent |
| Dispatched, account absent | 2 | Reconcile completes |
| Dispatched, account present | 2 | Release refused; stays held |
| Already complete | 3 | Reconcile reports it once |

Every run that completed kept its original request, had exact totals and sent one Auth deletion.

From `artifacts/api-server`, with `LOCAL_DB_URL` naming a disposable, fully migrated `portava_local`:

```
SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
  node --import tsx/esm --test ../../docs/qualification/account-deletion-recovery/proposal.test.mts
```

The recorded run used the database substitution described in `../claude-account-deletion-recovery-dec18.md`.
