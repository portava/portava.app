# A new public trip is shown in Discover: review of 2026-12-26

A separate review of the proposal `artifacts/api-server/src/test/db/proposals/trip_shown_in_discovery.sql`: `trips.show_in_discovery` starts as true instead of false. The owner's decisions of 2026-12-24 stand: a public trip is found until its owner switches that off, strangers may find its plans, and trips that exist keep their setting. The proposal still needs a migration number.

Tested on the migrated local database, through the real routes, with the flags that production had on when they were last recorded (2026-10-24).

## When a trip becomes visible

- A trip is private unless the request says otherwise. The app always creates it private, and a copied itinerary is private too.
- Only the organizer can change who sees a trip. An administrator can only hide it. A handover keeps the setting.
- Every reader of the setting asks for a public trip as well. "Buddies" and "invite" trips are not found.

## What a stranger reads

| | Signed in | Not signed in |
| --- | --- | --- |
| Search and suggestions | name, city, country, cover, state (planned, upcoming, under way), the organizer's id | nothing (401) |
| A plan in search | its name | nothing |
| The trip page | the same as search, and the organizer's name | the same without the organizer |
| The plan, the crew, the notes, the map | refused | refused |

Plans marked "Only me", places kept private, plans for chosen people and layovers are never found. People in a block in either direction find nothing, and nobody finds the trips of an owner who is deactivated, waiting for deletion or restricted by age.

## What was wrong, and is repaired here

1. **Search told the start date that the trip page hides.** While `trip_absence_guard_enabled` is on, the trip page gives no dates before a trip begins, so that nobody learns when a home is empty. Search gave the start date all the same, a search for "tomorrow" found exactly the trips of tomorrow, and the list was sorted by the date. Search now follows the same rule (`artifacts/api-server/src/domain/trips/contracts/tripDiscoveryProjection.ts:160#absenceGuard`). The price: a stranger who searches for "Tokyo next week" finds no trip that is still ahead, and no plan of one; the name or the place alone finds them. The owner still finds their own by time, with the date. While the guard is on, the newest trip stands first.
2. **Trips of banned and suspended people stayed in search.** Their trip page was closed. The rule for owners now reads bans and suspensions as well (`artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:501#async function fetchActiveOwnerSet(`). Events, posts, circles and hidden gems in search use the same function. A plan that a banned person added to somebody else's trip is not found either.
3. **One tap in the Passport published a trip without a word about Discover.** The Plans screen now asks first.
4. **The edit form did not say that the names of the plans are found too.** It says so beside the choice "Public", before anything is saved.
5. **"Seen by: Trip crew" was not the whole truth** on a trip that is shown in Discover. The card now says so, also to members who did not publish the trip.

## Open

- **The Passport still shows the dates** of a public trip ahead to everybody, also without signing in (`artifacts/api-server/src/services/passport/PassportProjectionService.ts:1737#const showDates`). So does the older list of a person's trips, which the app does not call, even when the owner hides the dates (`artifacts/api-server/src/routes/profileTabs.ts:276#/users/:username/trips`). This does not depend on the setting, but search now leads more people there. "You'll both be in Bangkok" needs these dates, so this is for the owner to decide.
- The Passport of a person with a public profile also lists "buddies" and "invite" trips, with dates, to every signed-in person. That is older than this change and not part of it.
- The name of a place to stay is the name of a plan like any other: "Hotel Astoria" is found.
- A place that a banned person submitted, and the person, are still found in search. That is older than this change.
- An app installed before this change has neither the question in the Passport nor the new words. Its edit form shows the switch, already on.

## The database change

Only a default changes: no row is written, applying it twice is the same as once, and the way back is exact. Trips made in between keep the setting they got. No other function, trigger or type names the default. A server without the change works as before.
