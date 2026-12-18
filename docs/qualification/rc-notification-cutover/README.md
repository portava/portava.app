# Task 4: mixed-version notification delivery and the 4362 rollback

Roadmap lines 76 and 255. Branch `claude/rc-notification-cutover`, draft PR
[portava/portava.app#838](https://github.com/portava/portava.app/pull/838) against
`rumazi/master-v2-upgrade`. Codex owns integration and merged the branch as it
stood at `9099147d0` into the release branch (`58b66df70`), then hardened the
worker and the gateway shutdown there. Everything after `5705d5a7f` on this
branch is not yet integrated.

## Status and results

**Run locally, not in CI.** GitHub Actions was backed up for the whole
session: every run for this branch was still queued or was cancelled by a later
push, and none started the database jobs. So there is no hosted result yet,
and nothing here is evidence about a deployed system.

Local run, 2026-12-18, on a private throwaway cluster:

- PostgreSQL 16.15 with PostGIS and pg_cron; schema built by
  `scripts/local-db/up.sh` (baseline, then 800 migrations applied in order,
  3 known-unreplayable).
- PostgREST 16.6 (CI downloads 16.8).
- `notificationCutover.db.test.ts`: **28 of 28 pass, five runs in a row**,
  about 12.5 s each, no skipped case, no clone left behind.
- Static and unit checks: `check:guard-coverage` and `check:test-registration`
  pass; 368 of 368 pass across the nine tree-scanning and notification unit
  files most likely to notice the new files.

What the suite recorded, beyond pass and fail:

| Observation | Value |
| --- | --- |
| P0 alert: 3 requests stored plus 1 retry of an unconfirmed store | 4 alerts stored, 4 pushes accepted |
| Push retry after a sign-out the API never saw | Delivered to 2 of 2 addresses, the signed-out phone included |
| Two devices registered through `POST /me/devices`, same platform | Answers 201 and 201; 1 address remains |
| Provider accepted a push and its reply was lost | Device sent the notice 2 times |

Before and after:

| Situation | Base (`e124fac18`) | This branch |
| --- | --- | --- |
| Rollback with 1 send waiting and 1 started | Exit 0. Writers dropped, both rows left with nothing to dispatch or explain them | Refused, exit 3, nothing changed |
| Rollback while a session is inside the writer | Not checked | Refused |
| Rollback by a role that cannot see other sessions | Not checked | Refused unless explicitly waived |
| Ledger after a rollback | Receipt stays; the planner never offers 4362 again | Receipt removed; the planner offers 4362, alone |
| Started send after a worker death | No way to classify it | `waiting`, `recorded`, `retrying` or `uncertain` |
| Offset client, dismissal between pages | Skips one notice | Same by default. With the grace window set: none skipped (P6) |
| Old writer writes last during cutover | Two notices | Two notices. Not repairable without a migration; see drains |

The first row was run by hand against one clone with each version of the
script; the rest are suite cases.

## What changed

| File | Change |
| --- | --- |
| `artifacts/api-server/src/test/db/notificationCutover.db.test.ts` | New suite: 28 cases over two-plus API processes, PostgREST and a throwaway clone of the harness database. |
| `artifacts/api-server/src/test/db/notificationCutoverWorker.ts` | One API process for the suite. Mounts the real `notifications` router; can be held, killed or have a reply dropped at a named step. |
| `artifacts/api-server/src/test/db/fixtures/legacyNotificationInbox.ts` | The inbox route as it was before cursors (before `a1602c863`), for the "old API" column. |
| `artifacts/api-server/src/test/db/fixtures/legacyPushRetryQueue.ts` | `main`'s push retry worker at `9cb623a50`, unchanged apart from four import paths. |
| `artifacts/api-server/package.json` | Registers the suite in the curated `test` list. |
| `db/rollback/2026-12-17-4362-notification-atomic-delivery-rollback.sql` | Refuses to run while it can see the rollback is unsafe, and removes 4362's ledger receipt. The drops themselves are unchanged. |
| `artifacts/api-server/scripts/check-guard-coverage.mjs` | One written exemption, for the suite's worker process (it builds a client, from loopback values its parent passes). |
| `artifacts/api-server/src/services/notifications/NotificationService.ts` | Opt-in grace window for offset pages, off by default. No change to first pages or cursor pages. |
| `docs/qualification/rc-notification-cutover/reconcile-started-deliveries.sql` | Read-only: every unretired send and what Rumazi recorded about it. |
| `docs/qualification/rc-notification-cutover/overlap-duplicate-candidates.sql` | Read-only: notices stored more than once inside an overlap window. |

No migration number is claimed and no migration is edited. The Telegraph
observer harness is untouched. No second queue is introduced: delivery still
goes through `dispatchStoredNotice`, `recoverNotificationDispatches`,
`NotificationRouter` and `PushRetryQueue`.

## How the suite is built

- **Database.** `CREATE DATABASE … TEMPLATE` from the harness database, dropped
  afterwards. PostgREST v16.8 (the binary CI already downloads) serves the clone.
- **Workers.** Separate Node processes, each with its own supabase-js client
  behind the service client's readiness check (`withV2SchemaCapability`), so a
  call that needs 4362 is refused unless 4362's receipt is in the ledger.
  `G1`, `G2` are current code. `U1`, `U2` stand for old processes (see
  "Versions"). `GRACE` is current code with the grace window set to 300 s.
- **Receipts.** The harness replays migrations without ledger rows, so the
  suite records them on its clone, and applies 4362 with the planner's own
  statement (`scripts/src/apply-migrations.ts`), which writes the receipt.
- **Steering.** The test can hold a worker, drop a reply, or kill the process
  at: the guarded store, the plain store, the claim, the cleanup, the router's
  preference read, the dismissal write, and the provider call.
- **Sink.** A local HTTP server in place of the push provider. It appends one
  fsynced line per accepted message with its own attempt id, and can refuse.
  It survives every worker death, so "what did the device receive" is read from
  it and not from Rumazi's own records.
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

Every "old" cell in the tables below is one of these approximations, except
the retry worker. No old API process was checked out and run.

## Reproductions

Both defects named in the assignment reproduce, and they stay in the suite as
assertions about today's behaviour.

**Offset paging skips a notice (P1).** 45 notices at one timestamp. A phone
reads page one (20 rows, `offset=0`); a tablet dismisses the newest; the phone
reads `offset=20`. Row 21 has moved into place 20, which the phone already
counted, and is never shown. Pages come back as 20, 20, 4. Same result against
the old inbox route and against the current API's offset path.

**Old writer duplicates a notice (W3).** Two producers hold the same event for
the same person. The new writer stores it; the old writer's duplicate check ran
before that commit and its plain insert goes last. Two rows, two deliveries.
Two old writers do the same. `overlap-duplicate-candidates.sql` lists exactly
those pairs, and is not thrown off when the same source notifies again
45 minutes later.

**Rollback under traffic duplicates a notice (R4).** A request that has passed
its duplicate check but not yet called the database is invisible to the
rollback. The rollback runs, the guarded writer disappears, and the upgraded
process falls back to the plain insert: two rows.

## Matrix

### Inbox: client × API

| Client | API process | Concurrent dismissal | Case |
| --- | --- | --- | --- |
| Old (offset) | Old | Skips one notice | P1 |
| Old (offset) | New | Skips one notice. With the grace window set: none skipped | P1, P6 |
| New (cursor) | New, two processes | Complete, each once, no refusals | P2 |
| New (cursor) | Old (rolled back) | Falls back to offsets and skips one | P4 |
| New (cursor) | Mixed fleet | Refuses the old process's page, retries, completes | P5 |

A new arrival on its own costs an offset client no notice (P3): rows shift
down and one row is served twice. `main`'s client appends each page to its
list, so that row is shown twice. A dismissal whose reply is lost
answers 503, and the retry confirms without stamping it again (P7).

### Producers: who writes first × who writes last

| First to commit | Second | Stored | Delivered | Case |
| --- | --- | --- | --- | --- |
| New | New (either order, or together) | 1 | 1 | W1 |
| Old | New | 1 | 1 | W2 |
| New | Old | 2 | 2 | W3 |
| Old | Old | 2 | 2 | W3 |
| New, guarded writer rolled back mid-request | New | 2 | not asserted | R4 |

Different events for one person, and one event for two people, are all stored
(W4): the guard is per recipient and per event, not a global lock.

P0 safety alerts are a deliberate exception (W5). The duplicate rule skips
them, so two concurrent alerts for the same source are both stored, and a
producer's retry after an unconfirmed store adds another. That is the existing
policy ("never suppress"), now with a number on it.

### Dispatch: where a worker stops

| What happens | Result | Case |
| --- | --- | --- |
| Store commits, reply lost | 503 `notification_unconfirmed`; retry is a duplicate; two recovery workers deliver once | D1 |
| Claim commits, reply lost | Same invocation asks again with its claim id; delivers once | D2 |
| Worker dies before its claim | Row is still `waiting`; another worker delivers once | D3 |
| Worker dies after its claim, before the provider call | Never replayed. Device got nothing. Row is `uncertain` | D4 |
| Worker dies after its claim, after the provider accepted | Never replayed. Device got one. Row is `uncertain` | D4 |
| Send finishes, cleanup lost | Row is `recorded`; retired by its claim | D5 |
| First push fails, retry queued, cleanup lost | Row is `retrying` while the retry queue holds it; `uncertain` if the retry row is missing | D6 |
| 4362 installed, its receipt missing or wrong | Sends are stored and queued, none dispatched. Delivered once each when the receipt is right | V1 |
| Provider refuses once; phone signs out before the retry | Retry goes to the tablet only, once | S1 |
| Same, but the retry is run by `main`'s retry worker | Goes to the signed-out phone too | S3 |
| Provider accepts, reply lost | Retried: the device got it twice | S2 |
| Provider refuses with 429 | Retried through the existing queue, delivered once. Before the fix: recorded as `sent`, never retried, nobody reached | D7 |
| Provider refuses with 400 | Recorded as `failed`, not retried. Before the fix: recorded as `sent` | D7 |

The two D4 rows look identical in Rumazi's tables. Only the sink tells them
apart. That is the reconciliation problem in one line: Rumazi does not store
the provider's ticket, and writes no attempt row before it calls the provider.

## Repairs

**Rollback refusal (implemented).** The rollback script now takes a lock on the
handoff table and raises SQLSTATE 55000, changing nothing, when it finds:

1. a send still waiting (only an upgraded recovery worker can dispatch it);
2. a started send that was never retired (uncertain, and nobody will repeat it);
3. another session inside the guarded writer (producers are not quiesced);
4. sessions this role cannot inspect, which make check 3 impossible. This one
   can be waived for the session with
   `SET rollback_4362.accept_uninspected_sessions = 'on'` (R3).

Earlier wording was "roll back, then drain". The script is now stricter than
that. If Codex prefers the earlier order, checks 1 and 2 are the ones to relax;
check 3 should stay.

**Ledger receipt (implemented).** The rollback now deletes 4362's row from
`schema_migration_ledger`, as the 4347 and 4364 rollbacks delete theirs. This
matters more for 4362 than it looks:

- The planner only offers a file that has no receipt. With the receipt left
  behind it would never bring the writers back, and every process would write
  unguarded with nothing reporting it.
- The service client checks that receipt before it calls the claim or touches
  the handoff table. So once it is gone, processes stop using both (within
  30 s). That is safe because the script has just proved the table empty.
- The reverse state is the dangerous one (V1): 4362's functions present and
  its receipt absent. The writer is not behind the check, so sends are stored
  and queued; the claim is, so none is dispatched. Piping the file through
  `psql` creates exactly that state. Bring 4362 back through the planner.

**Grace window for offset pages (implemented, off by default).** With
`NOTIFICATION_LEGACY_OFFSET_GRACE_SECONDS` set, a row dismissed or expired
within the window keeps its place on pages after the first and is left out of
the answer. An offset walker then keeps its position (P6: pages of 20, 19, 5,
nothing skipped). Costs, which is why it is a decision and not a default:

- `total` on later pages counts retired places (45, where the first page says 43);
- a page can come back short;
- a walk slower than the window is unprotected, and rows hard-deleted on expiry
  hold no place;
- the server cannot tell when a walk began, so a dismissal from before the
  walk holds a place too. Later pages then repeat a row the client already has
  (P6), and `main`'s client shows it twice;
- if such a row ages out of the window between two pages of one walk, that
  walk skips a row. Not run here: it needs a clock the suite does not control.
  It is rarer than the skip the window closes, but it is a skip the window
  introduces. Only a minimum client version removes the problem.

**Not implemented, and why.** A writer gate that makes old producers fail
closed during the overlap would close W3 and R4. It needs a database object,
so a migration number from Codex's inventory; none was claimed here. A "guard
required" mode in the service was rejected: in-process producers would lose
notices outright when the function is missing.

## Minimum versions, drains and reconciliation

**Clients.** Any build that pages by offset (before `a1602c863`) can skip a
notice during a concurrent dismissal, against any API. The server cannot fully
repair that; the grace window narrows it. Cursor builds are safe only while the
API they reach supports cursors: rolling the API back below cursor support
brings the skip back for every client (P4). In a mixed API fleet a cursor
client is safe but one page stalls until a current process answers (P5).

**Before switching traffic to guarded producers.** In this order:

1. Stop every old push retry worker. It shares `push_retry_queue` with the
   upgraded router and sends to every token on a row without asking whether
   the device is still registered, so it will push to a phone that has signed
   out (S3).
2. Check `push_retry_queue` for rows left in `processing` by those workers.
   A current retry worker puts them back to `queued` once they are stale.
3. Stop every old producer and let its requests finish. An old producer that
   writes last duplicates the notice (W3), and nothing in the database stops
   it. Its dispatch is inline, so it leaves nothing else behind.

**Before rolling 4362 back.**

1. Stop intake on every producer (API processes serving
   `/internal/notifications/send` and anything calling `NotificationService`
   in-process). R4 shows why the script cannot check this for you. Pause the
   expiry job (`/internal/notifications/expire`) as well: deleting a notice
   deletes its handoff row and its delivery attempts with it, which is the
   evidence the next two steps read.
2. Keep one upgraded recovery worker running until no row has
   `started_at IS NULL`.
3. Run `reconcile-started-deliveries.sql`. `recorded` and `retrying` rows:
   retire by claim. `uncertain` rows: decide each against the provider, write
   the decision down, then retire by claim. Never clear `started_at` or
   `claim_id` to make a worker send again.
4. Hold migration apply runs. The rollback removes 4362's receipt, so the
   next apply run would put 4362 back.
5. Run the rollback. A refusal names what is left and changes nothing.
6. Run the reconciliation query again. It must return no rows.
7. The push retry queue is independent of 4362 and keeps running.
8. To undo the rollback, let the planner apply 4362. Do not pipe the file.
9. If the reconciliation query in step 6 does show a waiting row (a writer
   the script could not see), no process will dispatch it while the receipt
   is gone. Let the planner apply 4362, drain with a recovery worker, and
   start again from step 1.

The rollback keeps notices, read and dismiss state, delivery attempts, the
handoff table and the claim function. It removes the two writer overloads and
4362's ledger receipt. The planner then offers 4362, alone, and applying it
restores both overloads and the receipt (R5).

**Started deliveries that need a person.** Every row the query calls
`uncertain`. After a worker death there is one per notice that worker had
claimed and not finished.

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

Two things pg-boss does that this dispatcher does not, both relevant to D4:
it expires a stuck claim on its own, and it has a place for jobs that ran out
of retries. Adopting either here means accepting a second push to a device
when the first one did arrive, because a push send is not idempotent without
the provider's ticket. That trade is listed under decisions, not taken.

## Decisions left open

1. **Offset clients.** Set a minimum client version, turn the grace window on
   (and for how long), or accept the skip. The window changes what `total`
   means on later pages.
2. **Uncertain started sends.** Who decides them, against what provider
   evidence, and within what time. Today the only tool is the query.
3. **Recording enough to reconcile.** Store the provider ticket, or write an
   attempt row before the provider call, so D4's two cases can be told apart.
   Needs a schema change.
4. **Writer gate for the overlap and the rollback.** Needs a migration number.
5. **Rollback order.** Refuse-until-drained (this branch) or the earlier
   roll-back-then-drain.
6. **At-least-once on a lost provider reply (S2).** A device can receive the
   same push twice. Accept, or deduplicate on the device.
7. **Sign-out that never reaches the API.** The device row stays, and a queued
   retry still goes to that phone. S1 covers only a sign-out the API saw.
8. **`POST /me/devices` removes the user's other addresses on the same
   platform when a device registers.** Two phones registered through the route leave one address, so
   "a second still-authorized device" only exists across platforms, or when
   rows are written another way. Observed, not changed.
9. **Rollback file overlap.** Task 6 (migration crosswalk) may also touch
   `db/rollback/`; reconcile before integrating.
10. **Migration ledger after the rollback.** Chosen on this branch: delete
    the receipt, following 4347 and 4364 and the independent review. The cost
    is that an unattended apply run undoes the rollback, so apply runs must be
    held. The alternative (keep the receipt) lets a recovery worker keep
    draining after a rollback, which the original "roll back, then drain"
    order needed and this branch's order does not. Codex to confirm; flipping
    it is one statement in the script and two assertions in R4 and R5.
11. **Stale `processing` rows in the push retry queue.** `recoverStaleProcessing`
    puts a row stuck in `processing` back to `queued`. If that worker died
    after the provider accepted the message, the device gets it twice. This is
    the opposite choice from the dispatcher's (D4), and it is not exercised by
    this suite; S2 covers only the lost reply.
    Related, and covered by D6: the router records a pending attempt before
    it enqueues the retry, and a failed enqueue is only logged. That push is
    never sent and nothing reports it.
15. **A refused push recorded as sent (D7): fixed in a separate PR.** The
    router wrote a `sent` attempt and queued no retry when the provider
    answered 4xx. With the fix a 429 goes through the existing retry queue and
    any other refused request is recorded as `failed`. Still open: the queue
    waits a fixed 5 and then 15 seconds and cannot carry the provider's
    `Retry-After`; rows written before the fix can still say `sent` for a
    refused request; and `sent` is never proof of delivery, because Rumazi
    stores no provider ticket.
16. **A missing receipt fails quietly (V1).** With 4362's functions present
    and its receipt absent or mismatched, a producer gets 201 and the person
    gets nothing. Nothing alerts. Either alert on rows in
    `notification_dispatch_pending` that stay unstarted for more than a
    minute or two, or put the writer behind the same readiness check so the
    producer is refused instead.
17. **Old push retry workers (S3).** `main`'s retry worker sends to signed-out
    devices. Draining it first is a rule in this document, not something the
    system enforces.
12. **Withheld notices and the guarded writer (Task 6, proposal C).** Where a
    `BEFORE INSERT` trigger drops a notice by returning no row (4067 and 4071,
    not on this base), 4362 answers `created` with an empty row, and its
    dispatching overload then fails in a way the service treats as retryable.
    Proposal C answers `duplicate` with a reason instead, which the service
    already handles as a final refusal. Read against 4362 here: the proposal's
    description of 4362 is correct, it pins the function body this branch
    leaves untouched, and it does not conflict with anything in this PR. One
    interaction: re-applying 4362 after a rollback removes the patch, so if C
    is adopted it should be a numbered migration after 4362 whose receipt the
    4362 rollback also removes, so the planner runs both again.
13. **Repeated P0 alerts (W5).** A producer that retries an unconfirmed store
    sends a safety alert again. Accept as the price of never suppressing one,
    or give P0 producers an idempotency key.
14. **Census acknowledgement.** The comment and code added to
    `NotificationService.ts` age `census-telegraph`. The acknowledgement file
    is left to Codex.

## Not covered

Everything above ran against a disposable PostgreSQL and a local sink. None of
it is evidence about a deployed system.

- Hosted delivery: real Expo/APNs/FCM tickets and receipts, and their timing.
- Real Auth: how fast a revoked session stops being accepted by each worker.
- Devices: native push on iOS and Android, sign-out with the app offline, two
  physical devices on one account.
- Hosted event delivery between workers (the suite's workers share only the
  database).
- 4362 on the sanctioned CI target and on any hosted database. It was applied,
  rolled back and re-applied only on the clone.
- `pg_stat_activity` visibility under the role that will run the rollback in a
  hosted project. The script refuses when it cannot see other sessions; whether
  the hosted role can is not known.
- GitHub Actions. No hosted run of this suite has finished.
- Real old binaries. See "Versions": every old role is an approximation.
- The grace window's aging-out skip, and the retry queue's stale `processing`
  replay. Both are read from the code, not run.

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
