# A plan the group voted for is the group's

Branch `claude/voted-plan-visible-20261224`, made from the release branch at `10b464e31`. Joined into the release as migration 4417 on 24 December 2026. **Nothing changes until 4417 is applied.** No server or app code changes, so a server without it works as today.

## The fault

`ACCEPT_PROPOSAL` for a proposal of type `add_plan` stores the plan without naming `location_is_private` (`artifacts/api-server/src/migrations/2775_trip_kernel_proposal_governance_and_apply.sql:278#coalesce(v_prop_payload->'plan'->>'status','tentative'),`). The column's default is true and the accepting person becomes `creator_id`, so everybody else on the trip reads "Private plan". 4307 does the same for a plan that replaces another (`artifacts/api-server/src/migrations/4307_trip_link_and_replacement_lifecycle.sql:47#ELSE actor END`). Reproduced through the real routes on the migrated local database (test A1).

On `claude/layover-trip-leg-20261224` (`c243ca600`) neither the trip's owner nor the proposer could change such a plan either (403).

## What the proposal does

`artifacts/api-server/src/migrations/4417_voted_plan_visible.sql`, its way back `db/rollback/2026-12-24-4417-voted-plan-visible-rollback.sql`, and `artifacts/api-server/src/test/db/proposals/voted_plan_visible.report.sql`, which only reads.

- **The crew reads it.** Only the title, the status and the times are taken from a proposal, and `GET /trips/:id/decisions` shows the whole payload to every member while they vote. So the crew learns nothing new. The app's ballot shows only the title beside the plan, not the one in it or its scope (`travel-buddy-standalone/src/features/trips/planning/tripBallots.ts:98#export function proposalTitle(`). The replan writes both titles alike.
- **Less stays less.** `privacy_scope` `private` or `selected_participants`, or a `location_is_private` that is anything but false, keeps the place private. So do those wishes in camelCase or beside the plan, which the kernel does not read as a scope. A replacement that asks for a narrower scope now keeps it, where 4307 gave it the scope of the original.
- **It is the proposer's.** They wrote it; accepting only closes the vote. If they are no longer on the trip or their account is gone, it goes to whoever accepted, as before. The trip's owner can change it either way.
- **Replacements.** One for a solo plan stays with the owner of the original. One whose original has become private is refused, as before.

## Search on public trips

On a public trip that is shown in Discover, `GET /api/discovery/search` finds the crew's plans for any signed-in person, title included (`artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:970#async function searchPlans(`). That holds today for every plan somebody adds, and `discoverySearch.test.ts` expects it. A voted plan was missing there only because of the fault; with the proposal it is found like the others (test B2). It is never found on a private trip, or when it is private.

**Decided by the owner on 2026-12-24:** strangers may still find them, unless the trip has opted out. Search is not changed. The opt-out is the trip setting `show_in_discovery`: only the trip's owner can change it, and while it is off a stranger finds none of the trip's plans, voted or added (test B2). Today it is off when a trip is created (`artifacts/api-server/src/migrations/0077_trips_expansion.sql:27#show_in_discovery`).

**Also decided on 2026-12-24:** it is on until the owner turns it off. That is a second, independent change, `4424_trip_shown_in_discovery.sql` with its rollback and `tripShownInDiscovery.db.test.ts`: a new trip starts with the setting on. It has no effect while the trip is private, and the app creates every trip private; when its owner makes it public, the edit form shows the switch already on. The same setting also shows the trip itself in search. Pulse reads it for its ranking only and serves no trip. Reviewed on 2026-12-26: `docs/qualification/trip-shown-in-discovery-20261226.md`.

Trips that exist keep what they have. The edit form writes the setting whenever anything else is saved, so a stored `false` does not tell whether the owner chose it. Switching those on would show trips to strangers without their owners having done anything, so the owner decided to leave them as they are.

## Who creates such proposals

The replan of a day (`artifacts/api-server/src/server/trips/readRoutes/tripProjections.ts:556#proposal_type:`), `POST /trips/:id/commands` and the offline queue, which issues the same commands, and the Compass tool `create_proposal`. The replan leaves out private plans and plans for chosen people (`artifacts/api-server/src/domain/trips/services/TripReplan.ts:279#restrictedPlans`). The app's own form does not offer the type.

Compass passes the change on in the shape of `simulate_plan`, with the title at the top. The kernel wants it under `plan`, so accepting such a proposal is refused unless the model nested it. Seen while reading, not changed.

## Plans that were accepted earlier

They can be recognised for certain: the acceptance wrote the plan's id into its own `trip.proposal_accepted` event. The report sorts them into five states.

| State | Meaning | Suggested |
| --- | --- | --- |
| `hidden` | the fault; the row holds only what the proposal said and was not changed since | show it (on a public trip search then finds it too), and give it to the person named in `give_to` |
| `hidden_since` | the fault, but changed afterwards, or shared with chosen people | leave it: the holder may have written something private, and only they can show it |
| `readable`, `as_proposed`, `gone` | no fault left | nothing |

The report also says whether it was a replacement and, in `give_to`, whose it should be when that is not whose it is. It is empty when the proposer has left, and for what replaced a solo plan. Nothing is corrected. Production was not read, so how many there are is not known.

## For the release

- Number it after 4307 and after the last migration that changes `trip_kernel_execute`. It swaps three exact passages and refuses if any is not there exactly once.
- Once it is a migration, test A1 still shows the fault, because the suite takes the change back first and leaves the function as it found it.
- `artifacts/api-server/package.json` gains one test file. The layover branch changes the same line, so the pinned blob in `CENSUS_STALENESS_ACKNOWLEDGED.json` has to be renewed when both are in.
