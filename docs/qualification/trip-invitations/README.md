# Trip invitations and chats: rollout and way back with two server versions

**Local rehearsals of December 27 and 30, 2026. The hosted run stays open.** The original run covered
4325 to 4329, 4427 and 4440 to 4443 on a copy of the chain through 4462. The December 30 run also
included 4471, 4473 and 4474, with both server versions on a disposable database.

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

The [current API](../../../artifacts/api-server/src/lib/apiShutdown.ts) handles SIGTERM and SIGINT.
Use `GET /api/healthz/ready` for routing. During a drain it returns 503 and the live probe
`GET /api/healthz` continues to return 200. New application requests receive 503, including
those on reused connections. Scheduled passes stop taking new work. Already admitted requests,
tracked effects and active jobs have 25 seconds by default to finish. Set `API_SHUTDOWN_TIMEOUT_MS`
to an integer from 1 through 300000 below the platform termination limit. A clean drain exits 0.
On expiry the API reports `api_shutdown_timeout` with counts on stderr and exits 1.

Older servers drop active responses immediately. After either an abrupt stop or a timeout,
PostgREST can still commit a waiting statement. Preserve the original invitation revision
and idempotency key for a retry. Keep the independent database check before migrations.

1. Stop new traffic to the servers.
2. After the last request was let in, wait at least as long as the longest request may take. Then repeat the query below
   until it returns no row several times in a row, some seconds apart. One empty answer proves nothing: a request makes
   several database calls, and between two of them the query is empty.
3. Signal the processes and wait for exit. Check the drain logs and reconcile unfinished work.
4. Repeat the query until it returns no row, twice, some seconds apart. Only then run a file.

```sql
SELECT pid, application_name, state, wait_event_type, left(query, 80) FROM pg_stat_activity
 WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid() AND state IS DISTINCT FROM 'idle';
```

A row that stays is somebody else's session or a waiting statement. Find out which before you go on.

## The steps

1. Leave the older server running. Today's server may already run beside it: it refuses invitation answers and changes nothing.
2. **Stop every server, the older ones and today's, as above.**
3. **If step 5 of the way back ran on this database**, run `2026-12-27-4440-rows-back-after-previous-server.sql` first, now
   that no older server is left. No file below asks for it: without it whoever had left a trip stays out of `trip_members`,
   and their right to edit the plan stays away too. Then apply 4325, 4326, 4327, 4328, 4329, 4427, 4440, 4441, 4442, 4443,
   4471, 4473 and 4474. **If step 7 of the way back ran on this database**, run
   `2026-12-29-4329-chat-starts-after-previous-server.sql` now, before any server starts, and repeat it until it reports
   0: it takes at most 500 rows a run. Without it whoever came back to a trip on the older server goes on seeing the
   chat messages from their absence, and the co-hosts and viewers stay out of the trip chats. Do not use the older
   script that ends in `-chat-departure-resume.sql` for it: it would also hide what others wrote after that person came
   back. Then `NOTIFY pgrst, 'reload schema';`.
4. Start today's server and let traffic in. **Never start an older one again on this database.**

The way back:

1. While traffic still runs, start today's server again with `TRIP_DEPARTURE_NOTICE_WORKER=1`. Wait until
   `SELECT count(*) FROM trip_departure_notices;` is 0. The worker takes 16 rows at the start and 16 more every 30
   seconds, so 1,000 rows need about half an hour. A row that a stopped server had already taken is free again after two
   minutes. Without this setting nobody takes the rows, and each departure leaves one.
2. Look for the refusals in the table below and settle them, as long as there is a server to do it with.
3. Stop every server as above. Count the notices once more. If the count is not 0, start that server again without traffic
   until it is, and stop it.
4. The rollback files of 4474, 4473, 4471, 4443, 4442, 4441 and 4440.
5. `2026-12-27-4440-return-to-previous-server.sql`: a server from before 4440 takes a person who left for a traveler. It
   moves these people to `trip_left_members`. Going forward again starts with the script that brings them back (step 3 above).
6. The rollback files of 4427, 4329, 4328, 4327 and 4326.
7. `2026-12-29-4329-return-to-previous-server.sql`: an older server opens closed trip chats again. For a traveler who had
   come back to the trip before, the database refuses that, and with it that server's whole write: **nobody** could open
   the chat of that trip. After this script the write succeeds, and that traveler's chat starts at the moment it is opened
   again. From here a server from before 4326 can run. It gives a traveler who comes back now no start in the trip chat.
   - **The older server keeps to a start only while `telegraph_history_bound_enabled` is on.** While it is off, everybody
     who left and came back sees there what was written while they were away. Turning it on before step 3, by the three
     steps in the head of 4442, prevents that. It then limits all chats, so the owner decides about it beforehand.
   - **On the older server co-hosts and viewers have no trip chat.** The first time anybody opens it, that server closes
     their seats. The script notes who has one. Going forward again ends with the script that opens these seats as they
     were, and gives a traveler who came back meanwhile their start (step 3 above).
8. The rollback file of 4325. From here a server from before 4325 can run.
9. `NOTIFY pgrst, 'reload schema';`, then start that server.

Each file is one transaction. One that refuses has changed nothing, but the files before it are already off:

| File | It refuses while | What to do |
| --- | --- | --- |
| 4471 | 4474 or 4473 is installed (`trip_kernel_execute is not the text of 4471`) | Take 4474 back first, then 4473 |
| 4441 | a departure notice waits (`Drain departure notices before rollback`) | Step 1 |
| 4440 | 4471 is installed (`Roll back 4471 before 4440`), or somebody who left has an unfinished Trail payment | Take 4471 back first. Settle that payment |
| 4427 | the holder of a trip's record has an unanswered invitation | Cancel it, or `trip_close_return_invite(trip, traveler)` |
| 4329 | somebody who returned is not in the trip chat yet | Open that trip's chat once |
| 4329 | somebody who returned, or was removed and is back, still waits for the chat | Turn the history protection on while 4442 and 4443 are installed. The head of 4442 has the three steps |
| 4328 | a return invitation is pending | Have it answered, or cancel it |
| any | `could not obtain lock` or `lock timeout`: somebody still writes | Back to the query above |

The rehearsal met only the waiting departure notice.

## Shutdown regression on the December 30 integration

The [rehearsal](rehearse.mjs) runs the original `6b5401d127` immediate-exit control and
uses the current Express app with its production admission and shutdown handlers.
The loopback gateway supplies synthetic identities. The harness waits for an invitation
to block on the guest's row, signals the writer, checks both probes and sends another POST.
The following results held for both kernel and direct writes on disposable PostgreSQL 16.

| Writer | Result while locked | After release |
| --- | --- | --- |
| Older control | Connection lost, SQL still waiting | Membership committed |
| Current, 15 s budget | Ready 503, live 200, new POST 503 | Original HTTP 200, clean exit |
| Current, 1.5 s budget | Same refusals, one unfinished request, exit 1 | SQL committed after exit |

For both current paths another server rejected a changed revision with 409. Two matching
retries returned the saved response without changing membership, event, receipt, outbox
or notification state. There was one scoped decision. The HTTP tests in
[apiShutdown.test.ts](../../../artifacts/api-server/src/test/apiShutdown.test.ts)
also cover client disconnects, repeated signals, reused connections and active workers.

## Earlier rollout results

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

`artifacts/api-server/src/test/db/tripInvitationWayBack.db.test.ts` reads steps 4 to 8 of the way back and step 3 of the
steps from this page and runs their files, and nothing else, on a copy of a test database through 4484. Somebody who had
left a trip is back at their place at the end. Somebody who came back in between sees everything written since, however
often the chat was opened, and nothing from their absence. The chat also opens on the older server when a returned traveler
has closed it or was removed and taken in again. A co-host and a viewer are out of the chat there. After going forward they
see what they saw before and everything since. No server takes part in it: the test makes the older one's two writes to the
chat itself. The two-server rehearsal below also runs the return script in step 7.

From `artifacts/api-server`, with a disposable database that has the full chain, and the two older versions unpacked with
`git archive <commit> artifacts/api-server lib` into a folder of their own that links to this package's `node_modules`:

```sh
PORTAVA_TEST_CLUSTER_ID=DISPOSABLE_CLUSTER_ID LOCAL_DB_URL=postgresql://postgres@127.0.0.1:PORT/portava_local TRIPS_LOCAL_POSTGREST=/path/to/postgrest \
BEFORE_4325=/path/to/6b5401d127/artifacts/api-server/src BEFORE_4326=/path/to/81b4b640a4/artifacts/api-server/src \
  node --import tsx/esm ../../docs/qualification/trip-invitations/rehearse.mjs
```

Use the cluster identifier from the local test harness. The script checks the identifier
before creating a copy and drops the copy at the end. `VERBOSE=1` shows server errors.
`server.mjs` starts only the departure worker from the normal job list. The older processes
load their archived routes. The current process uses the full HTTP middleware and router.

## Still open

The approved older build is not named: the two commits stand for it. PostgREST ran alone here, so the hosted schema reload
and a deployment that replaces servers one by one were not tried. Verify the hosted router's
readiness configuration, termination budget, serving builds and both client screens separately.

The older server keeps to a start only while `telegraph_history_bound_enabled` is on. Whether to turn it on before the way
back is not decided (step 7 of the way back).

A co-host or viewer who closes the trip chat on the older server, before anybody has opened it there, is back in it after
going forward: the database cannot tell that from the seats which that server closes.

The last script of step 3 finds a traveler by their return invitation. Somebody who left, never got one, and came back on the
older server by an ordinary invitation is not found. They see the messages from their absence while
`telegraph_history_bound_enabled` is off. No file here gives them a start.

Both older servers write the chat members when somebody joins, but do not wait for it. If that write is lost and nobody
opens the chat before the way forward, a person who was removed and taken in again there stays out of the chat. Their row
looks like that of somebody who closed the chat themself, and that one stays closed.
