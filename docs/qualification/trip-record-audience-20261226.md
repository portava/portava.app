# The record of an ended trip is no place among its people, in the database's rules too

Branch `claude/serene-darwin-xqmkio`, on the release branch at `a5309d9ad`. Prepared on 26 December 2026. **Nothing changes until the release gives it a number and it is applied.** No server or app code changes with it, and the server does not need it.

## The gap

After an appeal about a trip that has ended, a person's place comes back only as a record. The server counts it as no place among the trip's people (census-trips, December 26). The database's own rules counted every accepted row:

| What | Asked by | Whose record counted |
| --- | --- | --- |
| Posts for a trip's people | two rules, and either one opens a post: `posts_select_policy` (`artifacts/api-server/src/migrations/2337_trip_crew_rls_membership_convergence.sql:645#CREATE POLICY "posts_select_policy" ON public.posts`) and `posts_select`, through `can_see_post` (`artifacts/api-server/src/migrations/0200_backfill_unrecorded_live_objects.sql:97#CREATE OR REPLACE FUNCTION public.can_see_post(p_id uuid)`) | the reader's |
| Their photos | `post_media_public_select` | the reader's |
| Their postcards, and writing such a post | `can_see_postcard`, `can_post_to_trip` | the reader's |
| `trip_only` highlights, and who is free | `authz.shares_accepted_trip` (`artifacts/api-server/src/migrations/2337_trip_crew_rls_membership_convergence.sql:368#CREATE OR REPLACE FUNCTION authz.shares_accepted_trip(other_id uuid)`) | that of either person |

Postcards, writing and who is free were not asked for by name. They hang on the same two questions, and the server already answers them this way.

## Who could use it

Only a request that does not go through the server, made with the app's public key and somebody's own login. 4399 takes that away for all of these tables (`artifacts/api-server/src/migrations/4399_client_database_access.sql:24#-- Policies on the closed tables stay: without a right they admit nobody, and older checks name`). So where 4399 is applied nobody reaches these rules, and this is the second lock. Where it is not, this closes the gap. Production has it: read on 26 December 2026, its ledger names 4399 as applied on 19 December, no client role holds a right on any of these tables, and no place on a trip is only a record. So the gap is closed there today, and this change is not urgent.

## What the change does

`artifacts/api-server/src/test/db/proposals/trip_record_audience.sql`, its way back `artifacts/api-server/src/test/db/proposals/trip_record_audience.rollback.sql`.

- One new question, `authz.holds_only_trip_record(trip, person)`.
- `public.is_accepted_trip_member` asks it. Exactly three functions ask that one: `can_see_post`, `can_see_postcard`, `can_post_to_trip`.
- `authz.shares_accepted_trip` asks it for both people.
- The two rules on `posts` and `post_media` ask it beside `authz.is_trip_crew`.

The trip itself stays readable to them. `authz.is_trip_crew`, `accepted_trip_ids`, `is_accepted_trip_member(trip, person)`, `accepted_trip_role` and `can_see_trip` are not touched, because the trip's own tables and the trip kernel ask them. Among those tables are where the crew are (`trip_presence`) and who is free on a trip (`trip_availability`): their rules still count the record, and 4399 alone closes them.

It replaces four exact passages and refuses when they are not there once each. A second run changes nothing. It changes no row. It locks `posts` and `post_media` until it commits, and waits at most three seconds for them.

## Evidence

`artifacts/api-server/src/test/db/tripRecordAudience.db.test.ts`, 20 cases on the whole migrated chain: real reads as each person, before and after, with a full place as the control. Each case is one transaction that is rolled back. Twelve deliberate mistakes in the SQL were each noticed: three of the passages left out, each of the two people not asked, the question asked too widely in three ways, asked with the reader's rights, not open to a visitor, a right lost, and an unknown rule overwritten.

It was also tried as migration 4424 in a separate copy: the static checks, 2,613 tests that read the migrations, and the database suites that touch these rules (516 tests) passed with the registrations below.

## For the release

- Number it after 3985 and 4399, and after the last migration that changes one of the four passages.
- `artifacts/api-server/src/test/db/clientAccessList.ts`: add `authz.holds_only_trip_record(t_id uuid, u_id uuid)`, beside the other questions that rules ask. Without it `clientDatabaseAccess.db.test.ts` fails.
- `artifacts/api-server/src/scripts/generateTelegraphInventory.ts`: run it again, it counts the migrations.
- The two paths in `tripRecordAudience.db.test.ts`, and the paths in `CENSUS_STALENESS_ACKNOWLEDGED.json`.
- The rollback goes to `db/rollback`. It opens the gap again and says so.
