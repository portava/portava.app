# Venue schedules: accuracy, changes, withdrawal and unavailable hours

December 18 · branch `claude/q-venue-schedules-20261218` · base `cb1ed848c`

Covers the reviewed hours described in [reviewed-venue-hours.md](pulse-trips/reviewed-venue-hours.md): migration 4335, the compiler, the opportunity projection, acceptance, and the two mobile cards that show the result. Local databases and synthetic places only. This does not close the roadmap item "Qualify 4335 and venue reviews on the intended deployment".

## What already held

The validator, the compiler's boundaries, the overnight and DST rules, the opportunity accept route's reread, the trip-local date, and view 4335 all did what the December 16 note says. The new tests certify them and each was shown to fail when its rule was broken.

## Defects found and fixed

Each was reproduced with a failing test on the base code.

| # | Defect | Cause | Fix |
| --- | --- | --- | --- |
| 1 | A failed review read let a park, viewpoint or other open-air place be offered and **accepted**, even if its review said closed | The projection ignored every read error except a missing view, so a failure looked like "nobody reviewed this place", which the open-air exception allows | Failed reads mark their places unread. They compile as `EXPERIENCE_HOURS_UNKNOWN`, with the words "could not be read", and cannot be accepted |
| 2 | Same result when a stored schedule did not validate | Invalid was treated as absent | Invalid is unread |
| 3 | On a trip with more than 128 saved places, the review of every later place was never read. A closed park there was still offered | `slice(0, 128)` with no second batch | All places are read, 128 at a time. One failed batch affects only its own places |
| 4 | A saved place whose id was stored in upper case lost its schedule | The saved id is free text; PostgreSQL returns lower case | Compared in lower case |
| 5 | A replan's fallback venue could be accepted after it had closed or its review was withdrawn | Hours were checked when the proposal was made. Accepting it applied the old times with no second look | `ACCEPT_PROPOSAL` on `/trips/:id/commands` rereads the venue first. Changed or unknown: 409 `TRIP_PROPOSAL_VENUE_CHANGED`. Unreadable: 503 `TRIP_PROPOSAL_VENUE_UNREAD`. Neither reaches the kernel |
| 6 | The free-time and replan cards showed windows and visits in the phone's zone with no label. A phone in New York showed a Tokyo evening visit as morning | `Date#getHours()` | Both cards use the trip's zone and name it when the phone is elsewhere. `/bored` and `/replan` now return `timezone`; the freedom projection already did |

## Scenarios

| Area | Result |
| --- | --- |
| Open inclusive, close exclusive; queue and minimum stay fit to the second | Pass |
| Lunch gap, touching windows | Pass |
| Overnight across the spring gap and fall fold in New York; Lord Howe's half-hour gap | Pass |
| Trip-local day behind UTC (Pago Pago); ahead of UTC was already covered (Kiritimati) | Pass |
| Before the review, at its end, or a visit its end cuts off: unknown, not closed | Pass |
| Closure, later opening, earlier closing, withdrawal, expiry, lost permission between listing and acceptance: 409 and no write | Pass |
| Accepted after the closing time moved: the plan gets the current times, not the displayed ones | Pass |
| No review, failed read, partial batch failure: never called open or closed | Pass after fixes 1 to 3 |
| A neighbour's schedule or a bookable slot supplies no hours | Pass |
| View 4335: place edited, temporarily closed, withheld, merged, non-public gem, deleted; review expired or marked unsafe | Pass on PostgreSQL 17 |
| Grants: service role reads only; `anon` and `authenticated` cannot | Pass on PostgreSQL 17 |
| Rollback keeps access and stored terms; reapplying gives the same definition, grants and schedule | Pass on PostgreSQL 17 |

## Reproduce

From `artifacts/api-server`, with `SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy`:

```sh
node --import tsx/esm --test src/test/venueSchedules.test.ts
LOCAL_DB_URL=<disposable full-chain database> node --import tsx/esm --test src/test/db/venueSchedules.db.test.ts
```

From `travel-buddy-standalone`: `npx jest --forceExit src/features/trips/opportunities`.

- `venueSchedules.test.ts`: 26 pass, of which 12 are new and 14 belong to the imported health fixture. On the base code 6 of the 12 fail.
- `venueSchedules.db.test.ts`: 6 pass, 0 skipped. Replacing the view with one that skips 4319's checks fails 3.
- Every server test file that mentions trips: 32,523 tests, 26 failures. Two came from this branch (unregistered refusal codes and a moved schema read) and are fixed. The other 24 also fail without it; several need a live database.
- Mobile: 14 pass. With the old cards, 4 of the 5 new tests fail.
- Compiler and date mutations: end of review inclusive, closing inclusive, opening exclusive, queue ignored, UTC date instead of local. Each failed at least one test.

## Limits

- The database had 795 of 797 migrations from 2093 onward. 2970 and 3982 do not replay, and `pg_cron` was a stub. `psql` stood in for PostgREST, so schema-cache refresh was not exercised.
- The acceptance tests use a stub for the trip kernel. They show that refused requests never reach it.
- The check and the kernel write are separate steps. A closure published in the moment between them is not caught. Closing that needs SQL inside the kernel, which this branch does not propose.
- The proposal recheck covers reviewed hours. It does not reread live closure, queue or crowd reports.
- The mobile result is from component tests, not a device.
- No deployed review, permission or rollback was checked.

## Open decisions

1. An open-air place with no current review stays `EXECUTABLE`, by the recorded exception. That includes one whose review was withdrawn or expired, and one the place registry itself marks closed, withheld or merged. Should those registry states block it?
2. 4319 returns a review only when availability and safety are `PASS` and capacity is a number that covers the party. If an admin records a closure as `availability: FAIL`, or leaves capacity open, the venue's hours disappear from view and become unknown. Admins must currently publish closures with `PASS` terms and an empty window list. Changing this needs SQL.
