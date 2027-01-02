# Compass memory commitment

This is local evidence and a deployment procedure for [Phase 6](../../compass/master-roadmap.md#phase-6--memory). It covers the existing [teaching, edit and forget routes](../../../artifacts/api-server/src/routes/compass.ts) and [memory service](../../../artifacts/api-server/src/compass/CompassMemoryService.ts).

## Reproduced failures

A membership read could precede another transaction's committed removal. Leaving and rejoining during interpretation could also authorize an old request. The service could delete an old preference before a failed insert, overwrite an intervening edit, discard an item at capacity after a failed save, or insert the same preference twice. The original conditional edit and forget paths respected a one-microsecond difference. The API now rejects more than six fractional digits because PostgreSQL can round such a condition onto the current timestamp.

## Existing owners and new transaction

The service retains text scrubbing, interpretation, confidence decay and its floor, and the 50-item long-term limit. Only the commit crosses into [migration 4367](../../../artifacts/api-server/src/migrations/4367_compass_memory_commit.sql). All creation paths use the same call, including personal replacements and conversation compression. A missing procedure fails the save. The service never retries with separate deletes and inserts.

- The initial check precedes interpretation. The service verifies the same membership again before comparing statements. The database locks the exact owner/member pair with its original creation timestamp through commit. The [invitation owner](../../../artifacts/api-server/src/routes/friends.ts) writes that pair on acceptance and refreshes its timestamp on rejoin. The legacy status column defaults to pending even for this writer. The circle owner continues to need no membership row.
- When withdrawal holds the row first the caller waits, then receives 403 on removal. When the commit holds it first the withdrawal waits. A changed comparison row yields 409 and requires review. The existing mobile screen already handles refusal and refresh after an uncertain outcome.
- A transaction lock per traveler and scope serializes first saves, duplicate lookup and capacity decisions. A retry of the same scrubbed preference returns its active row. The context includes the specific circle, trip and conversation. Interpreting a new request to different content is not an idempotency receipt. Reconcile uncertain outcomes with the list before trying again.
- The write checks each superseded row's owner, context, category and exact timestamp. A capacity eviction ranks after waiting for current edits and accounts for rows already superseded. A failed insertion rolls back all changes. Model calls take place before locks. Existing personal edit and forget permissions are unchanged.

## Full-schema rehearsal

The [required PostgreSQL suite](../../../artifacts/api-server/src/test/db/compassMemoryCommit.db.test.ts) exercises the database command on a disposable clone of the CI schema. Separate sessions check both withdrawal orders, a one-microsecond membership change, an intervening edit, deletion during duplicate recognition, simultaneous first saves and reranking at capacity. Each schedule checks the actual blocking process before releasing the lock.

The rollback case checks the invoker and execute grants, refusal while callers are active, removal of the receipt and restoration of the command without changing saved preferences. It supplies a synthetic ledger entry when the CI template contains only the DDL. This cannot verify the intended target's deployment history, API behavior or physical devices. Hosted execution is pending.

## Reproduce locally

Use the existing API dependencies, PostgreSQL 17 and the verified local PostgREST 16.6 fixture. From the repository root run

```sh
cd artifacts/api-server
env -i PATH="/opt/homebrew/opt/postgresql@17/bin:$(dirname "$(command -v node)"):/usr/bin:/bin" LC_ALL=C TZ=UTC NODE_ENV=test TSX_DISABLE_CACHE=1 NODE_DISABLE_COMPILE_CACHE=1 EVENT_MENU_RANKING_MODE=shadow LOG_LEVEL=silent SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy node --import tsx/esm "../../docs/qualification/compass-circle-commit/replay.mjs" "/Users/areyouok/build/rumazi-events-admission-lab/bin/postgrest"
```

[The replay](replay.mjs) uses the existing native PostgreSQL test cluster with the media seed disabled. It checks the PostgREST binary digest before launch. PostgreSQL and PostgREST use private Unix sockets. The app binds only to loopback. The service role is synthetic and limited to the disposable database. The app uses the real routes and Supabase query builder. Auth and interpretation are synthetic. The schema includes baseline membership and memory tables, their primary keys, the client revocation and a small profile fixture. The ledger is intentionally empty. [Results and historical controls](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-circle-commit-dec17/README.md) are separate from target qualification.

## Target and rollback

1. Confirm the project, environment and exact candidate. Check the target ledger and all incoming branches for version collisions, including the historical reservations of 4365 and 4366. Require migration file SHA-256 `a1ff711d53be01a45495d13a4e3b782f01bca7fb61ec1e9f6bb059bfe9f32d14`. An absent or different receipt needs operator reconciliation. Preserve all earlier receipts.
2. With approved access, capture [the read-only catalog](catalog.sql) before and after the authorized change. Check exact arguments, invoker rights, search path, triggers and constraints. Only the service may call the procedure. Check service reads and row locks on membership, writes on memories, RLS, and the client privilege revocations. Compare the function digest with a replay on the matching PostgreSQL major. The local PostgreSQL 17 digest is `a4c311e1cbf9da3a410932ab0ec3ac001bb80eb590728ed4313591a7ebac2e92`.
3. Drain old writers including compression. Install through the approved migration runner and refresh the PostgREST schema cache. Verify the procedure before enabling the API writers. Confirm exact revision handling before distributing the mobile client. Mixed old writers can still bypass the new commit.
4. To reverse 4367, pause every memory writer, including compression, and drain in-flight transactions. Confirm this function signature was absent before 4367. Reconcile any uncertain receipt or changed definition before proceeding. After confirming the pause, set `SET rumazi.memory_callers_paused = 'on'` in the rollback session and run [the guarded 4367 rollback](../../../db/rollback/2026-12-18-4367-compass-memory-commit-rollback.sql) in that same session. It checks the function, permissions and exact receipt, then removes the function and its receipt in one transaction. Verify both are absent and memory rows and other receipts are preserved. Keep writers paused until the planner has reapplied 4367, the schema cache has refreshed and the catalog and API checks pass.

The disposable replay uses a separate fixture with an empty ledger. Never use the fixture on a deployment target.

No target, live provider or phone was exercised. Keep the deployment, device, ranking and RAB decisions separate.

## How to drain writers for 4367

The API starts compression in the background on both answer paths of `POST /api/compass/ask`. An empty HTTP queue cannot prove that these writes have finished. A model call may still be waiting outside a database transaction.

1. The rollout owner records the target, time, active releases, replica and job identities, and the operator who can restore service. Pause new Compass asks, teaching, edits, forgetting and resets at ingress across all versions. Suspend any independent memory writers and automatic restarts of old releases. Keep reads available only if they cannot start a write.
2. Let accepted requests finish. Wait for pending compression and write calls on each replica to finish. If no per-task count exists, retire the drained old processes and verify that no old instance or job can start again. Include the old processes with zero open HTTP requests. Record any interrupted work for reconciliation.
3. With traffic still paused, have the database operator verify that no outstanding writer transaction, queued call or lock request remains for the memory and conversation tables. Check API and database logs for outstanding or ambiguous writes by request identifier. Reconcile uncertain commits against stored rows and progress before retrying. Do not copy transcripts or preferences into the evidence. If any old writer, pending call or uncertain outcome remains, hold the change.
4. Record the last completed write time, zero remaining old processes and outstanding writes, and the operator sign-off. Only then follow the approved install or rollback procedure above. The rollback session setting records the operator's confirmation and does not stop writers itself.
5. Check the catalog, receipt and grants again. Start only the compatible version. Verify a synthetic teach, exact-revision edit and compression retry on an isolated copy before reopening traffic. A failed or truncated request leaves the batch due. A completed empty result advances the counter. Never advance it by hand to clear a backlog.

This procedure does not certify a drain on any target.
