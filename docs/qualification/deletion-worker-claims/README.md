# Account deletion under concurrent control

> **Superseded in the merge with origin/main (2026-12-17).** origin/main's account recovery model (migrations 4040 and 4043: owner recovery for 90 days, admin-only permanent deletion, no automatic deadline) replaced the scheduled-deletion flow this replay qualified. Migration 4365, `deletionRequests.ts` and the test fixture are not in that merged tree, so the replay below does not run there. It still describes `7aa86c8fd`.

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

Three runs each passed 21 checks. Under contention one of three service calls received the start, with one simulated storage removal, one simulated Auth deletion and one anonymous receipt. The other two callers were refused. The HTTP transports and native media barrier ran in the separate API suite. See the [local raw log index](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/deletion-worker-claims-dec17/README.md) for commands, failed controls and individual results.

## Deployment and recovery limits

1. Verify the deployment identity, migration order, function signature and grants, exact unique keys, visibility tables, worker flag and existing claim state on the authorized target. Exercise the real API adapter and client compatibility first. This local fixture covers a selected schema. It cannot establish deployed access or compatibility.
2. Drain **all** old writers, including self-service account changes, admin execution, scheduled workers and internal jobs. Keep execution stopped through cutover. Apply the migration under the existing change process and verify each owner uses the reviewed cycle before resuming traffic. An old worker could bypass the new function. No flag change is part of this work.
3. After a lost acknowledgement, compare the original receipt and the provider outcome. Keep an uncertain execution isolated. Do not clear its token, replay deletion or promise restoration. A crash after start may leave the request executing indefinitely. Durable recovery after partial work and a real process-death rehearsal remain open.
4. For rollback, stop and drain the same owners. [The reviewed rollback](reviewed.down.sql) locks the request table and refuses executing, failed or token-bearing rows. Resolve those cases first. The replay verifies refusal and a populated down/up cycle preserving ordinary pending and historical receipts. Removing the function cannot reverse an erasure. Keep older unsafe writers stopped until a compatible recovery version is ready.

Local qualification only. No deployment, provider, physical device, shared CI or release approval is implied. RAB and Payments are unchanged. Live rescue stays off and ranking stays in shadow.
