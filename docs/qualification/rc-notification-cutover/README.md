# Notification cutover and rollback

This is the release procedure for [4362](../../../artifacts/api-server/src/migrations/4362_notification_atomic_delivery.sql)
and [4387](../../../artifacts/api-server/src/migrations/4387_notification_cutover.sql).
The original qualification work came from [PR 838](https://github.com/portava/portava.app/pull/838).
The receipt checks, writer and retry gates, and consent patch below supersede
the [original overlap results](https://github.com/portava/portava.app/blob/14e2bbb4d6b5b3d73ec2c6610f32d5231d7bb9e3/docs/qualification/rc-notification-cutover/README.md).

## Owner decisions

| # | Decision | Evidence |
| --- | --- | --- |
| 1 | Support offset clients with a five-minute grace period. Prefer cursors and keep cursor support on all API processes. | P1–P7 |
| 2 | Notification on-call reviews stranded starts within 24 hours and before rollback. The database owner records each disposition by exact claim. No automatic replay. | D4–D6b, R1 |
| 3 | Keep accepted provider ticket IDs on the push attempt, including retries. A crash before saving the response still requires independent evidence. | D4, D5, D7 |
| 4 | Require the guarded writer. Migration 4387 refuses direct PostgREST inserts even during rollback. Appeals, memory tags and event prompts use the storage-only overload. | W1–W4, R4 |
| 5 | Drain and reconcile before dropping either writer. Refuse rollback while sends or visible writers remain. | R1–R3 |
| 6 | Retry lost provider replies. Accept possible duplicate alerts rather than silently dropping an alert when acceptance is unknown. | S2 |
| 7 | Attempt to unregister the outgoing installation before logout. Retry once after 200 ms within the same four-second budget. Never delay logout indefinitely or persist outgoing credentials. A fully offline phone can still receive a push until its registration is removed, transferred or invalidated. | S1, mobile sign-out tests |
| 8 | Keep other installations on the same platform. Ownership transfer still detaches the same token from other accounts. | S1, push delivery tests |
| 9 | Use the existing [4362 rollback](../../../db/rollback/2026-12-17-4362-notification-atomic-delivery-rollback.sql) for both migrations. No independent rollback of the consent patch or removal of the safety gates. | R4, R5 |
| 10 | Delete both receipts in the rollback transaction. Pause unattended apply jobs until restoration is intended. | R4, R5 |
| 11 | Recover retry claims older than two minutes. A fresh claim nonce prevents a late worker from overwriting its successor. A provider acceptance before a crash can repeat. If enqueue is unconfirmed, log the error and keep the started dispatch for review. | S4, S5, D6, D6b |
| 12 | Adopt crosswalk proposal C in 4387. A consent trigger returning no row produces a final duplicate refusal with reason `consent_withheld`, no dispatch and no retry. | W3b |
| 13 | Preserve each unkeyed P0 safety alert, including producer retries after a lost store response. The same source can represent two real emergencies. | W5 |
| 14 | Refresh the reviewed file hashes and record the effects on the Telegraph, Trips, Trust and Layover censuses. | `check:census-freshness` |
| 15 | Respect provider waits, reject permanent refusals and retain old records as unverified where ticket evidence is absent. | D5b, D7, D8 |
| 16 | Require matching receipts for both migrations before the service calls the writer. A failed readiness check returns a retryable refusal to the send endpoint. | V1, R5, capability registry tests |
| 17 | Stop old retry workers before cutover. The database also refuses a queued-to-processing change without a new claim nonce. It cannot recall an already claimed request. | S3, S4 |

## Rollout

1. Pause producers and let outstanding writes finish. Stop old retry workers
   and check for `processing` rows. A worker that already has the addresses
   can still send. Pause expiry while reviewing handoffs.
2. Use the migration planner to install 4362 and 4387 in order. Check both
   checksums against [the service contracts](../../../artifacts/api-server/src/lib/capability/v2MigrationContracts.ts).
   Piping SQL without recording receipts leaves the service unavailable.
3. Start updated API, dispatch and retry workers. Allow the readiness cache
   to refresh (up to 30 seconds), or restart the workers. Confirm a guarded
   send, its claim retirement and the retry worker's ability to claim rows
   before resuming producers. Check the reports below and resume expiry.
4. For any historical overlap, run [the candidate report](overlap-duplicate-candidates.sql)
   with the overlap bounds. Begin 30 minutes early to catch a pair crossing
   the boundary. Review candidates individually. Never bulk-delete P0 events.

`NOTIFICATION_LEGACY_OFFSET_GRACE_SECONDS` defaults to 300 when unset or
blank. Zero, negative and invalid values disable it. The maximum is 3600.
Only later offset pages count recently retired positions in `total`. They omit
the retired notices, so a page can be short or empty. A prior dismissal or a
new arrival can cause a repeat. A position aging out mid-walk or an expiry
sweep can still cause a skip. P6b simulates aging by moving the timestamp.
First pages and cursor requests keep their existing counts.

## Reconcile a stranded send

Run [the read-only claim report](reconcile-started-deliveries.sql) after the
affected workers have stopped or finished. Check the notification ID, claim,
timestamps, attempt statuses, ticket batches and live retry count. Leave
`waiting` rows for a current dispatcher. For each started row, use the
following outcomes.

| Report | Operator action |
| --- | --- |
| `retrying` | Confirm the live queue row and record `retry_owned`. The retry queue remains responsible. |
| `recorded` | Check the completed attempt, then record `recorded`. Suppression and failure are also completed outcomes. |
| `uncertain` | Match provider evidence to the notice and destination. Use `accepted` or `refused` only with affirmative evidence. If unresolved after review, use `unknown_no_replay` and retain the incident reference. |

Run as the database owner in psql using the two UUIDs from the report.
Set `evidence_ref` to an opaque incident or provider reference, without a
payload, device address, credentials or personal details.

```sql
SELECT public.resolve_notification_dispatch(
  :'notification_id'::uuid, :'claim_id'::uuid, :'outcome', :'evidence_ref'
);
```

The function locks the started claim, checks retry ownership, writes the
outcome, evidence reference, database login and timestamp to
`notification_dispatch_resolutions`, and retires that exact claim atomically.
A first resolution returns true. An identical repeat returns false. A
conflicting resolution, stale claim, waiting row or invalid reference fails.
Never reset a claim or manually delete it to bypass review. A worker dying
immediately before the provider request and one dying immediately after
acceptance can leave identical records. Missing evidence cannot settle D4.

## Rollback and restoration

1. Hold migration apply jobs. Stop intake, in-process producers and expiry.
   Keep an upgraded dispatcher until no waiting handoff remains. Let active
   dispatches finish and pause retry workers before adjudicating claims.
2. Reconcile every started handoff as above. Run the report again and
   require zero rows. Leave live retries in the queue.
3. Run the [coupled rollback](../../../db/rollback/2026-12-17-4362-notification-atomic-delivery-rollback.sql)
   with visibility into other sessions. Investigate any refusal before retrying.
   The script cannot detect a request still in transit to the database.
4. Recheck the empty report, absent writer overloads and absent receipts.
   Notices, dismissals, attempts, the claim operation, audit history and
   safety gates remain. Keep writers and retry workers paused. While rolled
   back, guarded sending and new retry claims are unavailable.
5. Restore through the planner. It offers both files. 4362 alone restores
   the original writer without the consent fix. Apply 4387 too, verify both
   receipts, then follow rollout step 3. If the report unexpectedly shows a
   waiting send, restore both receipts before attempting to drain it.

## Provider timing and historical evidence


Retry scheduling now uses the longer of the existing delay (5 or 15 seconds)
and a valid provider `Retry-After` on HTTP 429 or 5xx. Both the notification
router and the direct push helper persist the wait on the existing queue.
A retry reads the new response independently. Integer seconds and standard
GMT HTTP dates are supported. Missing, malformed and expired values keep
the local schedule. The three-attempt limit and registration checks remain.
D7 advances the worker clock across two consecutive refusals with 120 and
180 second waits. Neither worker sends early and the sink accepts one push.

Run [unverified-push-attempts.sql](unverified-push-attempts.sql) as a read-only
audit of retained attempts, including those whose handoffs have been retired.
A new `metadata.pushTicketAccepted` value of true means at least one Expo
ticket reported success. It says nothing about delivery to a device. A
legacy `sent` attempt, or one with an unreadable response, lacks that evidence.
The [claim report](reconcile-started-deliveries.sql) classifies such a started
send as `uncertain` for individual review. D5b checks both reports. Keep the
original history and do not resend or mark failed based on missing evidence.

Accepted provider IDs are in `metadata.pushTicketIds` when supplied. A partial
batch can have only some addresses accepted. The ticket is evidence of that
provider response only.

## Local verification

On December 18, PostgreSQL 16.15 and PostgREST 16.6 passed 36 cutover and
eight dispatch tests with a local provider sink. The suite covers interrupted
requests, mixed workers, consent refusal, failed enqueue, stale claims,
conflicting resolutions and planner rollback and restoration. The related
API tests passed 1,243 cases and the mobile push service passed 17 cases.

## How the suite is built

- **Database.** `CREATE DATABASE … TEMPLATE` from the harness database, dropped
  afterwards. PostgREST (16.8 in CI) serves the clone.
- **Workers.** Separate Node processes, each with its own supabase-js client
  behind the service client's readiness check (`withV2SchemaCapability`), so a
  call that needs 4362 is refused unless 4362's receipt is in the ledger.
  `G1`, `G2` are current code. `U1`, `U2` stand for old processes (see
  "Versions"). `GRACE` is current code with the grace window set to 300 s.
- **Receipts.** The harness replays migrations without ledger rows, so the
  suite records them on its clone, and applies 4362 and 4387 with the planner's own
  statement (`scripts/src/apply-migrations.ts`), which writes the receipt.
- **Steering.** The test can hold a worker, drop a reply, or kill the process
  at the guarded store, the plain store, the claim, the cleanup, the router's
  preference read, the dismissal write, and the provider call.
- **Sink.** A local HTTP server in place of the push provider. It appends one
  fsynced line per accepted message with its own attempt id, and can refuse.
  Its log survives worker death and records acceptance at the sink.
- **Auth.** Synthetic sessions in a file the workers read; ending a session is
  visible to every worker at once. This is not Supabase Auth (see "Not covered").

## Versions

| Role | New | Old | How "old" is stood up |
| --- | --- | --- | --- |
| Mobile client | Hook at `e124fac18` (cursor, with its refusal rules) | Hook before `a1602c863` (`offset += limit`) | Both re-typed as walkers in the suite. Approximation: no device, no app. |
| Inbox API | Route at this branch's base | Route before `a1602c863` | Re-typed in `fixtures/legacyNotificationInbox.ts`. Approximation. |
| Producer | Guarded writer, from `4b5491749` (4362) | Read-then-insert, before `4b5491749` | Current code with the guarded call answered "function not found". The fallback it takes is real code; the rest of the old process is not reproduced. Approximation. |
| Dispatcher | Claim from the handoff table, with recovery | Inline route after the insert | The same fallback path. Approximation. |
| Push retry worker | Current: asks whether each queued token is still registered | `main` at `9cb623a50`: sends to every token on the row | `main`'s own file, run as is (S3). Not an approximation. |

## Comparison with pg-boss

Read from the pg-boss documentation (pgboss.io, 12.43.0); not run here.

| | pg-boss | Rumazi dispatcher |
| --- | --- | --- |
| Enqueue with the business write | `send`/`insert` take a `db` option (`executeSql`), so the job commits or rolls back with the caller's transaction | The guarded writer inserts the notice and its handoff row in one function call |
| Claim | `SKIP LOCKED`; a fetched job is `active` | `notification_dispatch_start` stamps `started_at` and a claim id |
| Worker dies while active | Job expires (15 minutes by default, sooner with heartbeats), then is retried while `retryLimit` allows (default 2) | Never retried by anyone. It waits for reconciliation |
| Guarantee | A job can run twice; the docs tell handlers to be idempotent | At most one start per notice; a lost start is a person's decision |
| Duplicate suppression | Queue policies and `singletonKey` | Per-recipient lock and a re-check inside the writer |
| After retries | `deadLetter` queue | `uncertain` rows in the handoff table |

## Not covered

Everything above ran against a disposable PostgreSQL and a local sink. None of
it is evidence about a deployed system.

- Hosted delivery: real Expo/APNs/FCM tickets and receipts, and their timing.
- Real Auth: how fast a revoked session stops being accepted by each worker.
- Devices: native push on iOS and Android, sign-out with the app offline, two
  physical devices on one account.
- Hosted event delivery between workers (the suite's workers share only the
  database).
- 4362 and 4387 on the sanctioned CI target and on any hosted database. They were applied,
  rolled back and re-applied only on the clone.
- `pg_stat_activity` visibility under the role that will run the rollback in a
  hosted project. The script refuses when it cannot see other sessions; whether
  the hosted role can is not known.
- GitHub Actions. The hosted suite remains unverified for this revision.
- Real old binaries. The old API and app are approximations. The old retry worker uses the original source.

## Running it

```bash
cd artifacts/api-server && pnpm run test:db-local
```

```bash
cd artifacts/api-server && LOCAL_DB_URL=postgresql://postgres@127.0.0.1:54341/portava_local TRIPS_LOCAL_POSTGREST=/path/to/postgrest node --import tsx/esm --test --test-concurrency=1 src/test/db/notificationCutover.db.test.ts
```

The local cluster needs `shared_preload_libraries=pg_cron` while `up.sh`
replays the chain, and then a restart with `cron.database_name=postgres`, or
the suite cannot clone the template (CI does the same in
`prepare-ci-template.sh`).

Without `LOCAL_DB_URL` the suite skips, and the database runner counts a skip
as a failure. In CI it runs in one of the four
`api-server · kernel SQL executed on a throwaway database` jobs.
