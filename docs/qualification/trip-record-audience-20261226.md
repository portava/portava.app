# The record of an ended trip is no place among its people, in the database's rules too

Branch `claude/serene-darwin-xqmkio`, on the release branch at `a5309d9ad`. Prepared on 26 December 2026. **Nothing changes until the release gives it a number and it is applied.** No server or app code changes with it, and the server does not need it.

## What it is for

After an appeal about a trip that has ended, a person's place comes back only as a record: they read the trip and are not one of its people now. The server asks for that already (census-trips, December 26). This file makes the database's own rules ask the same question, as a second lock behind the server and behind 4399.

## What the change does

`artifacts/api-server/src/test/db/proposals/trip_record_audience.sql`, its way back `artifacts/api-server/src/test/db/proposals/trip_record_audience.rollback.sql`.

- One new question, `authz.holds_only_trip_record(trip, person)`.
- `public.is_accepted_trip_member` asks it. Exactly three functions ask that one: `can_see_post`, `can_see_postcard`, `can_post_to_trip`.
- `authz.shares_accepted_trip` asks it for both people.
- The two rules on `posts` and `post_media` ask it beside `authz.is_trip_crew`.

The trip itself stays readable to them. `authz.is_trip_crew`, `accepted_trip_ids`, `is_accepted_trip_member(trip, person)`, `accepted_trip_role` and `can_see_trip` are not touched, because the trip's own tables and the trip kernel ask them.

It replaces four exact passages and refuses when they are not there once each. A second run changes nothing. It changes no row. It locks `posts` and `post_media` until it commits, and waits at most three seconds for them.

## Evidence

`artifacts/api-server/src/test/db/tripRecordAudience.db.test.ts`, 20 cases on the whole migrated chain: real reads as each person, before and after, with a full place as the control. Each case is one transaction that is rolled back. Twelve deliberate mistakes in the SQL were each noticed: three of the passages left out, each of the two people not asked, the question asked too widely in three ways, asked with the reader's rights, not open to a visitor, a right lost, and an unknown rule overwritten.

It was also tried as migration 4424 in a separate copy: the static checks, 2,613 tests that read the migrations, and the database suites that touch these rules (516 tests) passed with the registrations below.

## For the release

- Number it after 3985 and 4399, and after the last migration that changes one of the four passages.
- `artifacts/api-server/src/test/db/clientAccessList.ts`: add `authz.holds_only_trip_record(t_id uuid, u_id uuid)`, beside the other questions that rules ask. Without it `clientDatabaseAccess.db.test.ts` fails.
- `artifacts/api-server/src/scripts/generateTelegraphInventory.ts`: run it again, it counts the migrations.
- The two paths in `tripRecordAudience.db.test.ts`, and the paths in `CENSUS_STALENESS_ACKNOWLEDGED.json`.
- The rollback goes to `db/rollback`. It restores the rules as they were.
