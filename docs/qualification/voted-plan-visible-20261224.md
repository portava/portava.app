# A plan the group voted for is the group's

Branch `claude/voted-plan-visible-20261224`, made from the release branch at `10b464e31`. **Nothing changes until the release gives the proposal a migration number and applies it.** No server or app code changes, so a server without it works as today.

## The fault

`ACCEPT_PROPOSAL` for a proposal of type `add_plan` stores the plan without naming `location_is_private` (`artifacts/api-server/src/migrations/2775_trip_kernel_proposal_governance_and_apply.sql:278#coalesce(v_prop_payload->'plan'->>'status','tentative'),`). The column's default is true and the accepting person becomes `creator_id`, so everybody else on the trip reads "Private plan". 4307 does the same for a plan that replaces another (`artifacts/api-server/src/migrations/4307_trip_link_and_replacement_lifecycle.sql:47#ELSE actor END`). Reproduced through the real routes on the migrated local database (test A1).

On `claude/layover-trip-leg-20261224` (`c243ca600`) neither the trip's owner nor the proposer could change such a plan either (403).

## What the proposal does

Files in `artifacts/api-server/src/test/db/proposals/`: `voted_plan_visible.sql`, its `.rollback.sql`, and `.report.sql`, which only reads.

- **The crew reads it.** Only the title, the status and the times are taken from a proposal, and `GET /trips/:id/decisions` shows the whole payload to every member while they vote. So nothing becomes known that was not.
- **Less stays less.** `privacy_scope` `private` or `selected_participants`, or a `location_is_private` that is anything but false, keeps the place private.
- **It is the proposer's.** They wrote it; accepting only closes the vote. If they are no longer on the trip or their account is gone, it goes to whoever accepted, as before. The trip's owner can change it either way.
- **Replacements.** One for a solo plan stays with the owner of the original. One whose original has become private is refused, as before.

## Who creates such proposals

The replan of a day (`artifacts/api-server/src/server/trips/readRoutes/tripProjections.ts:556#proposal_type:`), `POST /trips/:id/commands` and the offline queue, which issues the same commands, and the Compass tool `create_proposal`. The replan leaves out private plans and plans for chosen people (`artifacts/api-server/src/domain/trips/services/TripReplan.ts:279#restrictedPlans`). The app's own form does not offer the type.

Compass passes the change on in the shape of `simulate_plan`, with the title at the top. The kernel wants it under `plan`, so accepting such a proposal is refused unless the model nested it. Seen while reading, not changed.

## Plans that were accepted earlier

They can be recognised for certain: the acceptance wrote the plan's id into its own `trip.proposal_accepted` event. The report sorts them into five states.

| State | Meaning | Suggested |
| --- | --- | --- |
| `hidden` | the fault; the row holds only what the proposal said and was not changed since | show it, and give it to the proposer |
| `hidden_since` | the fault, but changed afterwards | leave it: the holder may have written something private, and only they can show it |
| `readable`, `as_proposed`, `gone` | no fault left | nothing |

The report also says whether it was a replacement and whether it belongs to the person who accepted. Nothing is corrected. Production was not read, so how many there are is not known.

## For the release

- Number it after 4307 and after the last migration that changes `trip_kernel_execute`. It swaps three exact passages and refuses if any is not there exactly once.
- Once it is a migration, test A1 still shows the fault, because the suite takes the change back first and leaves the function as it found it.
- `artifacts/api-server/package.json` gains one test file. The layover branch changes the same line, so the pinned blob in `CENSUS_STALENESS_ACKNOWLEDGED.json` has to be renewed when both are in.
