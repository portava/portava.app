# Trip invitations and chats: rollout and way back with two server versions

**Local rehearsal of 27 December 2026. Nothing here ran on a hosted database**, and the hosted run stays open. It covers
4325 to 4329, 4427 and 4440 to 4443, with an older server beside today's on one copy of the full chain through 4462.

| Server | Commit | Writes invitations |
| --- | --- | --- |
| Older | `6b5401d127`, before 4325 | directly, or through the kernel of that time |
| Before 4326 | `81b4b640a4` | needs 4325 |
| Today | this tree | needs 4325 to 4328 and their receipts |

## Replay across the December 28 main revision

A writer on unmodified `9cb623a50e` can consume an invitation without recording its reviewed generation.
Its Requests handler also returns 404 before looking up a completed decline. Keep that version out of
invitation traffic during rollout and rollback. Drain in-flight writes using the procedure below.
A generic command receipt cannot verify which invitation a guest answered. Reconcile any outstanding
unscoped answers before retrying. Never manufacture scope from the current membership.

[The compatibility patch](9cb623a50e.patch) targets exactly `9cb623a50e2b8a7e01a7134c730f1c721cf6a599`.
It gives that older API the reviewed invitation protocol on both screens. It requires the invitation
functions through 4327 on the shared database. Apply it only to that older source for a separate build.
The joined source already uses the protocol. Keep the database functions and receipts available for both.

For a local check, use a disposable PostgreSQL database with the full chain, a loopback PostgREST binary
and the test cluster ID. With `LOCAL_DB_URL`, `TRIPS_LOCAL_POSTGREST` and `PORTAVA_TEST_CLUSTER_ID`
set, run `bash docs/qualification/trip-invitations/replay-bridge.sh` at the repository root.
The script patches a temporary Git archive, runs the current and older APIs with each taking a turn
as the writer, and removes the archive. The writer exits after commit and before the HTTP reply.
Two new workers must reject a changed revision, return identical saved answers and versions on the
correct retry, and leave the database snapshot intact. Check the actual serving builds separately.

## Stopping a server

No version of the API has a handler for SIGTERM. The signal ends the process at once and drops the requests it is working
on. PostgREST does not notice: a statement that has reached it goes on and is saved **after the process has ended**. "The
process is gone" therefore does not mean that nothing writes. Stop servers in this order:

1. Stop new traffic to them.
2. After the last request was let in, wait at least as long as the longest request may take. Then repeat the query below
   until it returns no row several times in a row, some seconds apart. One empty answer proves nothing: a request makes
   several database calls, and between two of them the query is empty.
3. Stop the processes. Their background work ends with them.
4. Repeat the query until it returns no row, twice, some seconds apart. Only then run a file.

```sql
SELECT pid, application_name, state, wait_event_type, left(query, 80) FROM pg_stat_activity
 WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid() AND state IS DISTINCT FROM 'idle';
```

A row that stays is somebody else's session or a waiting statement. Find out which before you go on.

## The steps

1. Leave the older server running. Today's server may already run beside it: it refuses invitation answers and changes nothing.
2. **Stop every server, the older ones and today's, as above.**
3. Apply 4325, 4326, 4327, 4328, 4329, 4427, 4440, 4441, 4442, 4443, 4471. Then `NOTIFY pgrst, 'reload schema';`.
4. Start today's server and let traffic in. **Never start an older one again on this database.**

The way back:

1. While traffic still runs, start today's server again with `TRIP_DEPARTURE_NOTICE_WORKER=1`. Wait until
   `SELECT count(*) FROM trip_departure_notices;` is 0. The worker takes 16 rows at the start and 16 more every 30
   seconds, so 1,000 rows need about half an hour. A row that a stopped server had already taken is free again after two
   minutes. Without this setting nobody takes the rows, and each departure leaves one.
2. Look for the refusals in the table below and settle them, as long as there is a server to do it with.
3. Stop every server as above. Count the notices once more. If the count is not 0, start that server again without traffic
   until it is, and stop it.
4. The rollback files of 4471, 4443, 4442, 4441 and 4440.
5. `2026-12-27-4440-return-to-previous-server.sql`: a server from before 4440 takes a person who left for a traveler.
6. The rollback files of 4427, 4329, 4328, 4327 and 4326. From here a server from before 4326 can run.
7. The rollback file of 4325. From here a server from before 4325 can run.
8. `NOTIFY pgrst, 'reload schema';`, then start that server.

Each file is one transaction. One that refuses has changed nothing, but the files before it are already off:

| File | It refuses while | What to do |
| --- | --- | --- |
| 4441 | a departure notice waits (`Drain departure notices before rollback`) | Step 1 |
| 4440 | 4471 is installed (`Roll back 4471 before 4440`), or somebody who left has an unfinished Trail payment | Take 4471 back first. Settle that payment |
| 4427 | the holder of a trip's record has an unanswered invitation | Cancel it, or `trip_close_return_invite(trip, traveler)` |
| 4329 | somebody who returned is not in the trip chat yet | Open that trip's chat once |
| 4329 | somebody who returned, or was removed and is back, still waits for the chat | Turn the history protection on while 4442 and 4443 are installed. The head of 4442 has the three steps |
| 4328 | a return invitation is pending | Have it answered, or cancel it |
| any | `could not obtain lock` or `lock timeout`: somebody still writes | Back to the query above |

The rehearsal met only the first of these.

## What came out

Every row was run with `trip_kernel_enabled` on and off.

| Moment | Result |
| --- | --- |
| Before the files | The older server accepts. Today's answers 500 "Please try again" and the invitation stays pending |
| Stopped too early (control) | The older process ended at once and the person got no answer. The statement still waited, and the acceptance was saved after the process had ended |
| Stopped as above | The running answer was finished, then the older server was stopped, and the database stayed quiet |
| After the files | Today's server accepts and declines invitations the older one had sent. A decline keeps its 48 hours |
| Notices before the way back | With four rows waiting the 4441 rollback refused. Today's server with its worker took them. The organizer had heard of each departure exactly once |
| 4326 and later taken off, with the unchanged files | The server from before 4326 accepts a pending invitation |
| 4325 taken off | The older server accepts and declines pending invitations. Whoever left the trip stays out of its chat |

### The chat, and why an older server must be gone

Without 4329 the older server opens a closed chat again in two cases: for somebody who closed the chat themself, at the
next sync, and for somebody who leaves the trip while a sync is running. Both are controls of this rehearsal.

With 4329 and 4440 the database refuses both. No field of the closed row changes, and the person who left gets 403 for the
messages. But the older server then answers **500 to everybody who opens that trip's chat**, because its sync writes all
members in one statement. So a forgotten older server opens nothing, and it breaks chats.

## Run it again

From `artifacts/api-server`, with a disposable database that has the full chain, and the two older versions unpacked with
`git archive <commit> artifacts/api-server lib` into a folder of their own that links to this package's `node_modules`:

```sh
LOCAL_DB_URL=postgresql://postgres@127.0.0.1:PORT/portava_local TRIPS_LOCAL_POSTGREST=/path/to/postgrest \
BEFORE_4325=/path/to/6b5401d127/artifacts/api-server/src BEFORE_4326=/path/to/81b4b640a4/artifacts/api-server/src \
  node --import tsx/esm ../../docs/qualification/trip-invitations/rehearse.mjs
```

It works in a copy of that database and drops the copy at the end. `VERBOSE=1` shows what the servers log. `server.mjs`
loads the routes of a version without the rest of `src/index.ts`. So that file was also started by itself in all three
versions, without a database: SIGTERM ended each within 30 ms and cut the request that was open.

## Still open

The approved older build is not named: the two commits stand for it. PostgREST ran alone here, so the hosted schema reload
and a deployment that replaces servers one by one were not tried. "Stop new traffic" was only this: the rehearsal sent
nothing more. How the hosted front does that has to be settled before the window.
