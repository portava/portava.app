# Account deletion under concurrent control

> **Historical evidence only.** This file records the retired scheduled-worker experiment through `b7d160feed5274160532d88137a0b58f237fe343`. Its relative source links and replay script refer to that exact revision, including migrations 4365 and 4366 together. Reuse its recorded results. Historical reproduction requires an isolated export of that revision with the original dependencies.
>
> The combined candidate uses main's migrations 4040 and 4043. Owners can recover for 90 days. Permanent deletion requires an explicit admin decision. The scheduler is retired. Never apply the two historical migrations to fill a number gap. Check the actual target ledger and active receipts before rollout. If either historical migration was applied or a prior worker still holds a claim, stop rollout and reconcile those existing requests with the deployment owner before any change. Preserve original receipts and keep ambiguous outcomes on hold.

The existing admin action, due scheduler and internal worker share the same deletion service. The old manual recheck left time for a cancellation or new request before the first erasure. A later update qualified only by user could complete a different cycle. The control in [replay.mjs](replay.mjs) reproduces that stale write against synthetic rows.

## What changed

- [Migration 4365](../../../artifacts/api-server/src/migrations/4365_account_deletion_transition.sql) adds one service-role function with invoker permissions. It locks the profile and the current request, including when the request has yet to be created. Scheduling, cancellation, reactivation, visibility and account state are committed together. An incomplete visibility write used to leave these records out of agreement. A new cycle retains the previous anonymous cancellation receipt and has its own ID, including when both timestamps repeat.
- [The existing execution paths](../../../artifacts/api-server/src/services/accountDeletion/deletionRequests.ts) pass the reviewed request ID and both timestamps. The manual path rechecks active admin status. Automatic paths require the worker flag and a due time at or before the database clock. A 60-second technical reservation keeps a request pending. This duration is a local implementation choice for a worker that stops before erasure. It leaves the existing 30-day hold and admin timing rules intact.
- Cancellation or reactivation can win until the database grants the unique start. An expired reservation is replaceable only while pending. After the start, an expired lease never authorizes a second execution. A missing start acknowledgement prevents erasure. The [deletion service](../../../artifacts/api-server/src/services/accountDeletion/AccountDeletionService.ts) verifies the completed anonymous receipt against the same cycle, timestamps, versions and counts. An uncertain Auth reply requires provider-confirmed absence. Neither an ambiguous reply nor elapsed time establishes completion.
- The account status endpoint distinguishes a cancellable hold from a cycle that cannot be restored. The mobile gate and Settings offer a status check after execution begins. A stale cancel or reactivation conflict requires another read. Within this session an offline retry preserves the last status or blocking error. The existing offline startup rule still applies before a response in a new session. No personal status is persisted across sessions.

## Run the local replay

From the checkout with its existing API dependencies, Node and Homebrew PostgreSQL 17, run

```sh
sh docs/qualification/deletion-worker-claims/run.sh
```

[The runner](run.sh) starts a temporary cluster under a private directory with a Unix socket and no TCP listener. It verifies the data directory, database, server version and four independent connections. It loads the relevant baseline table definitions, synthetic roles and profile shape, then 2073, 2178, 2140 and 4002 in repository order. It tests the production SQL and a temporary controlled-clock variant at equality before restoring the original definition. A local adapter connects the actual TypeScript service to the transition and receipt queries. Storage, Auth and unrelated cleanup are fixtures.

The initial three runs each passed 21 checks. Under contention one of three service calls received the start, with one simulated storage removal, one simulated Auth deletion and one anonymous receipt. The other two callers were refused. The HTTP transports and native media barrier ran in the separate API suite. See the [local raw log index](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/deletion-worker-claims-dec17/README.md) for commands, failed controls and individual results.

## Recovery after a worker stops

[Migration 4366](../../../artifacts/api-server/src/migrations/4366_account_deletion_receipt_recovery.sql) adds a nullable check time to the same receipt. The current worker verifies that this call is available before starting. After mandatory cleanup and anonymisation, it saves the counts and versions before the only Auth deletion attempt. A lost checkpoint reply withholds that attempt. This changes the worker version to `2026-12-17.1`. The deletion policy version is unchanged.

Both automatic owners check outstanding receipts with the existing worker flag on. The local choices are up to ten lookups per poll, a 15-minute delay before the first check, and the same interval before retry. This matches the scheduler interval. Neither cutoff releases a claim. Existing holds and manual timing remain unchanged.

| Observed state | Action |
| --- | --- |
| Lost worker during media cleanup or no usable checkpoint | Keep execution isolated. The recovery report sets `needsReview` for failures and for uncheckpointed executions older than 15 minutes. Check the original media and storage evidence before any operator action. |
| Checkpoint saved and Auth still present, malformed or unavailable | Defer. A recovery worker can only look up the user. It cannot repeat the deletion. |
| Matching checkpoint, confirmed Auth absence and empty media | Recheck the original claim, cycle, flag, tombstone, versions, counts and poll in SQL. Preserve any existing bookkeeping and complete the same receipt anonymously in one transaction. A lost response requires the persisted receipt. |
| Recovery report unavailable | Keep qualification open. Verify the target method, grants and schema cache before interpreting the backlog. |

[Three expanded replays](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/deletion-receipt-recovery-dec17/README.md) passed 34 checks each. Separate subprocesses stopped after simulated Storage acceptance, checkpoint persistence and Auth acceptance. Only the last had sufficient proof to close. The parent used the real scheduler with a local SQL adapter and synthetic providers. Each run also tested a stale polling response, two simultaneous readers and rollback with existing receipts.

## Deployment and recovery limits

1. Verify the deployment identity, migration order, function signature and grants, exact unique keys, visibility tables, worker flag and existing claim state on the authorized target. Exercise the real API adapter and client compatibility first. This local fixture covers a selected schema. It cannot establish deployed access or compatibility.
2. Drain **all** old writers, including self-service account changes, admin execution, scheduled workers and internal jobs. Keep execution stopped through cutover. Apply 4365 followed by 4366 under the existing change process and verify each owner uses the reviewed cycle before resuming traffic. An old worker could bypass the new function. No flag change is part of this work.
3. After a lost acknowledgement, compare the original receipt and the provider outcome. Keep an uncertain execution isolated. Do not clear its token, replay deletion or promise restoration. A crash after start may leave the request executing indefinitely. Recovery after earlier content or storage effects still requires evidence from those owners. Verify provider error shapes and account recreation behavior before enabling recovery on a target.
4. For rollback, stop and drain the same owners. Run [the 4366 rollback](recovery.down.sql) before [the 4365 rollback](reviewed.down.sql) when reverting both. Each locks the request table and refuses executing, failed or token-bearing rows. Resolve those cases first. The replay verifies refusal and a populated down/up cycle preserving ordinary pending and historical receipts. Removing the function cannot reverse an erasure. Keep older unsafe writers stopped until a compatible recovery version is ready.

Local qualification only. No deployment, provider, physical device, shared CI or release approval is implied. RAB and Payments are unchanged. Live rescue stays off and ranking stays in shadow.
