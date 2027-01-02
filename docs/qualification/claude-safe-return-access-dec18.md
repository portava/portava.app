# Safe Return: access withdrawal, simultaneous requests and old locations (18 December 2026)

Base `cb1ed848c`. Local only: synthetic users, a local PostgreSQL 17, no device, no push provider, no hosted project.

## What was there

The recipient view already checked its grant twice (before and after reading the area), every session transition
was one conditional update, and the mobile recipient screen already cleared itself on refusal, expiry, background,
account change and a late reply. Those tests were reused. What was missing was a database run in which requests
really overlap, and any check of blocks, trip departure or the age of the area.

New: `artifacts/api-server/src/test/db/safeReturnAccess.db.test.ts` (33 tests). Mounted routes, the real
supabase-js client, the migrated schema, one pooled connection per request, and a hold that stops one named
statement so that a change lands exactly between a check and a later read.

## Defects reproduced and fixed

| # | Observed on the base | Cause | Now |
|---|---|---|---|
| 1 | A block in either direction did not end a live share | the grant check never read blocks | refused with the same text as any other refusal; unreadable blocks are a retryable 503 |
| 2 | An area of any age, or a city picked by hand, was shown with only the refresh time | the view had no observation time | `areaObservedAt` and `areaFreshness` (Trips §10.2 classes); the screen says "Last seen here 3 days ago · not a live location" |
| 3 | A replayed older fix kept the newer coordinates but replaced the city, which is what a contact sees | the place was treated as separate from its fix | the place goes with its fix; permission and a hand-picked city still apply |
| 4 | Of two fixes sent together, the older could land last | compare and write were two statements | the write itself requires that no newer fix is held |
| 5 | People who had left the trip received its missed check-in alert, with the area | crew were selected by role; leaving changes only the status | accepted members only |
| 6 | Host and crew of a trip the traveler had left, and contacts across a block, received the area | no check at alert time | the alert still goes out, with "an unknown area" |
| 7 | A traveler who checked in while an alert was being prepared was still reported missing | status was not read again | status is read last; closed means no alert, unreadable means the alert goes out |
| 8 | The trip map kept the Safe Return point of someone who left, or across a block | sessions were selected by trip only | current crew and no block; an unreadable roster or block list is `unread` |
| 9 | The area was still served after an account was marked deleted but before its sign-in record was removed | the cascade runs last and can fail | not found |
| 10 | The recipient answer carried no cache instruction | header missing | `private, no-store` on answers and refusals |

Two statements of the old behavior of row 3 were changed with it: one assertion in
`tripPresenceNewestObservation.test.ts` and the TR351 text in `census-trips.md`. Please confirm that reading of
§18.3. No SQL or migration is needed for any fix.

## Scenarios

Ended at the next read, and when the change landed between the check and the last read: stop, expiry, safe
confirmation, cancellation, contact removed, contact permission withdrawn, sharing turned off, block either way,
traveler's account removed. Also settled: suspended contact; a location saved after a stop; sender status, history,
share list, contacts and the contact's inbox carry no location; row security on the share and location tables.

Simultaneous: six creates (one timer), six starts (one receipt, one event), start against cancel, six stops, a new
share after a stop, a share start held across the close of its session, stop against two expiry sweeps, an
extension held between the missed sweep's read and write, extensions against two sweeps, six first fixes at once.

## Recorded, not changed (owner decisions)

- Two simultaneous shares to one contact both stand; each is stopped by its own id. A test records this.
- Starting an overdue timer, including Layover's deliberate start of an overdue linked timer, is as it was.
- Whether a missed check-in alert should go at all to a blocked contact, or to the host and crew of a trip the
  traveler has left. Only the place is withheld.
- Contacts without live-location permission still get the approximate area in a missed check-in alert.
- Whether a suspended traveler's open share should continue.

## Seen while reading, not changed or tested

- A share with no expiry is served until it is stopped or its session closes.
- Text already delivered in a notification is not recalled when a session closes.
- Trip lifecycle and impact counts include sessions of people who left (no location is exposed).
- Crew alerts select the roles owner and member, so a co-host is not alerted.
- The subgroup alert path relies on the subgroup's own `left_at`.

## Results

| Check | Result |
|---|---|
| `safeReturnAccess.db.test.ts` on base product code | 14 fail, 19 pass |
| the same, fixed | 33 pass, 0 fail, 0 skip |
| `safeReturnTimerRecovery.db.test.ts`, `layoverSafeReturnProduct.db.test.ts` | 15 and 13 pass |
| Neighbouring unit suites | 147 files: 4206 pass, 2 fail (both on the base), 0 skip |
| Mobile: `app/safe-return`, `liveShareRecipient.test.ts` | 26 and 11 pass |
| api-server typecheck | clean |

Guards proved by breaking them: no final grant check (10 red), closed session still carries a share (3), stop
ignoring current status (2), missed ignoring a new deadline (1), write condition removed (2).

Failing identically on the base: `blockReadCatchGuard`, `failedReadFabricatesSafety` (2), `stateMachineWriters` (3),
`flagSchemaPrerequisites`, `telegraphConversationMemoryBoundary`; `check:citation-targets` (131 against a ceiling
of 130). `check:doc-citations` gives the same output as the base. `check:census-scope-coverage` and
`check:guard-coverage` pass. `check:census-freshness` asks for renewed acknowledgements for the changed Safe Return
files and the new test; that is left to the integrator.

## Commands

```
cd artifacts/api-server
LOCAL_DB_URL=<local database> SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
  node --import tsx/esm --test src/test/db/safeReturnAccess.db.test.ts
pnpm run typecheck
cd ../../travel-buddy-standalone
npx jest app/safe-return
node --import tsx/esm --test src/lib/__tests__/liveShareRecipient.test.ts
```

## Limits

- The local schema came from a scratch copy of the migration harness: 2970 and 3982 are not applied, and pg_cron is
  a stub, so the sweeps were called directly rather than by a schedule.
- PostgREST is stood in for by the repository's SQL bridge.
- No Safe Return, location or notification table is in a realtime publication in the local schema. The hosted
  publication was not checked, and the notification stream was not driven.
- The account withdrawal tests change rows directly; the deletion service was not run.
- The mobile results are component tests. A real device's background, push delivery and lock screen were not seen.
