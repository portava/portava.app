# Trip invitations and chats: rollout and way back with two server versions

**Local rehearsal of 27 December 2026. Nothing here ran on a hosted database**, and the hosted run stays open. It covers
4325 to 4329, 4427 and 4440 to 4443, with an older server beside today's on one copy of the full chain through 4462.

| Server | Commit | Writes invitations |
| --- | --- | --- |
| Older | `6b5401d127`, before 4325 | directly, or through the kernel of that time |
| Before 4326 | `81b4b640a4` | needs 4325 |
| Today | this tree | needs 4325 to 4328 and their receipts |

## The steps

1. Leave the older server running. Today's server may already run beside it: it refuses invitation answers and changes nothing.
2. **Stop every older server and wait until each process has ended.** A stopped server takes no new request but finishes
   the running ones, and those still write.
3. Apply 4325, 4326, 4327, 4328, 4329, 4427, 4440, 4441, 4442, 4443. Then `NOTIFY pgrst, 'reload schema';`.
4. Start today's server. **Never start an older one again on this database.**

The way back, again with every server stopped, newest first:

1. The rollback files of 4443, 4442, 4441 and 4440.
2. `2026-12-27-4440-return-to-previous-server.sql`: a server from before 4440 takes a person who left for a traveler.
3. The rollback files of 4427, 4329, 4328, 4327 and 4326. From here a server from before 4326 can run.
4. The rollback file of 4325. From here a server from before 4325 can run.
5. `NOTIFY pgrst, 'reload schema';`, then start that server.

## What came out

Every case ran with `trip_kernel_enabled` on and off.

| Moment | Result |
| --- | --- |
| Before the files | The older server accepts. Today's answers 500 "Please try again" and the invitation stays pending |
| Draining | An answer that waited for a row was finished after the stop, then the older process ended by itself |
| After the files | Today's server accepts and declines invitations the older one had sent. A decline keeps its 48 hours |
| 4326 and later taken off | The server from before 4326 accepts a pending invitation |
| 4325 taken off | The older server accepts and declines pending invitations. Whoever left the trip stays out of its chat |

### The chat, and why an older server must be gone

Without 4329 the older server opens a closed chat again in two cases: for somebody who closed the chat themself, at the
next sync, and for somebody who leaves the trip while a sync is running. Both are the controls of this rehearsal.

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

It works in a copy of that database and drops the copy at the end. `VERBOSE=1` shows what the servers log.

## Still open

The approved older build is not named: the two commits stand for it. PostgREST ran alone here, so the hosted schema reload
and a deployment that replaces servers one by one were not tried.
