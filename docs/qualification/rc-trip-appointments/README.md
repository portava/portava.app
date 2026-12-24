# A Buddy appointment that overlaps another plan of its trip

A confirmed Rent a Buddy appointment that belongs to a trip is copied to that trip's plan by
`public.rab_repair_trip_projection`. The route that confirms a booking calls it at once, and the Buddy sweep calls it for
whatever is still queued. When another confirmed plan of the trip overlapped, the appointment never arrived.

Shown with synthetic people on the throwaway database of
[scripts/local-db](../../../artifacts/api-server/scripts/local-db/README.md). Nothing was deployed, no shared database was
touched, and no message or payment left the machine.

| | |
| --- | --- |
| The change to the database (a proposal, not numbered) | [rab_trip_projection_overlap.sql](../../../artifacts/api-server/src/test/db/proposals/rab_trip_projection_overlap.sql) |
| Its rollback | [rab_trip_projection_overlap.rollback.sql](../../../artifacts/api-server/src/test/db/proposals/rab_trip_projection_overlap.rollback.sql) |
| The database test | [rabTripProjectionOverlap.db.test.ts](../../../artifacts/api-server/src/test/db/rabTripProjectionOverlap.db.test.ts), O1 to O9 |

## What went wrong

A boat tour from 09:00 to 12:00 UTC, confirmed, and an appointment from 11:00 to 13:00 UTC, accepted and confirmed (O1):

| Run | Answer | Plans for the appointment | `last_error` | Due again |
| --- | --- | --- | --- | --- |
| First | `retry` | 0 | `P0001` | After a minute |
| Second | `retry` | 0 | `P0001` | After a minute, and so on without an end |

So every pass of the sweep (every 15 minutes, unless configured otherwise) asked again. It also ended there: whatever was
queued behind the stuck appointment waited for the next pass.

The kernel had said why: `TRIP_TEMPORAL_CONFLICT`, with the id of the tour. The function turned that into an exception and
kept only its code.

The same happened to an appointment that was already in the plan, when a second Buddy took over and somebody had planned
something for those hours meanwhile. The plan went on saying "Buddy replacement needed", without hours, although a Buddy
was coming (O2).

**It did not take a real overlap.** The kernel compares stored digits. An hour that a person typed is stored as if it were
UTC, an appointment is stored as an instant. In Lisbon in summer an appointment that begins just as the tour ends was
refused as well (O8).

## What the proposal does

1. Both commands carry `override_conflicts: true`. The appointment is booked, so it stands beside whatever else is planned.
   The other plan is not touched. The kernel writes on the event which plan or deadline was overlapped.
2. A refusal for any other reason keeps the kernel's reason in `last_error`, for example `TRIP_AUTH_NOT_CREW`. It is asked
   again every hour, because some reasons go away (the traveller returns to the trip, a release changes a rule), and no
   more once the appointment is over. A change of the booking queues it again.
3. An unexpected error, such as a lock, is as before: its code, and again after a minute.

## Who reads the kernel's record

Nobody. `temporal_conflict` is on the event and on the receipt of the command. The replay of a trip (2773) picks its fields
by name and passes over it, and no route, worker or notification reads it. The timeline works out by itself which plans
overlap, from the times on the clock of the trip. That is as well: by the digits, the record names overlaps that are none,
and can miss some that are.

## What the traveller sees

| The appointment and | Timeline |
| --- | --- |
| A plan on the same day | The conflicts card names both, and both have the conflict badge |
| A plan that began on an earlier day and is still on | **Nothing until now.** The same marks, on both days, with the change to the server below |
| A hotel stay | No mark after the first day: going out during a stay is no conflict. On the day of arrival it is compared like any other plan, as before |
| Two plans, of which the longer one also covers the appointment | All three have the badge. The card marks the day but names only the first two |
| A plan with a typed hour, on a trip through several time zones | No mark. The app claims nothing about an hour that it cannot place, for any plan |

The appointment is private. Other people on the trip see neither it nor that something is there (O8).

## What changed on the server

Neither change needs the proposal, and the proposal needs neither.

- `daysInTheWay` (`domain/trips/services/PlanItemTime.ts`): a plan is compared with what is on each day that it runs into,
  not only with what is on its first day. A stay is not. Two plans that share several days are one conflict.
- The Buddy sweep goes on to the next appointment after one that was refused. Without the proposal the function never gives
  that answer.

## For the release

1. Give the proposal a number, anywhere after 4209, which defined the function last. Nothing else in the chain has to come
   first. It checks the definition that it replaces and refuses any other.
2. Put the rollback in `db/rollback` under the same number.
3. **Do not add `rab_repair_trip_projection()` for the new file to `v2MigrationContracts.ts`.** The call stays bound to 4203
   and 4209. Bound to the new file too, the server would stop calling the function on a database that does not have it yet.
4. No preparation, no repair of rows and no switch. Appointments that are stuck are still queued, and the next sweeps add
   them, also those that are over by then. As before, the function does nothing while `trip_kernel_enabled` is off.
5. The server and the migration can go out in either order.

This finds the appointments that are stuck before, and what the kernel refuses afterwards:

```sql
SELECT request_id, trip_id, active, pending, last_error, retry_at
  FROM public.rab_trip_projections WHERE last_error IS NOT NULL ORDER BY retry_at;
```

## Left as it is

A traveller who takes the appointment off the plan by hand does not get it back when the booking changes. The kernel answers
`TRIP_PLAN_NOT_FOUND`, and that is now readable.
