# A new public trip is shown in Discover: review of 2026-12-26

A separate review of `artifacts/api-server/src/migrations/4424_trip_shown_in_discovery.sql`, which was a proposal without a number then: `trips.show_in_discovery` starts as true instead of false. The owner's decisions of 2026-12-24 stand: a public trip is found until its owner switches that off, strangers may find its plans, and trips that exist keep their setting. It is applied nowhere yet.

Tested on the migrated local database, through the real routes, with the flags that production had on when they were last recorded (2026-10-24).

## When a trip becomes visible

- A trip is private unless the request says otherwise. The app always creates it private, and a copied itinerary is private too.
- Only the organizer can change who sees a trip. An administrator can only hide it. A handover keeps the setting.
- Every reader of the setting asks for a public trip as well. "Buddies" and "invite" trips are not found. Media's search follows the same setting for the trips it names beside a photo; whoever is on a trip sees its name there.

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

## The Passport, decided by the owner on 2026-12-26

The Passport withholds the dates of a trip until it begins, as the trip page does (`artifacts/api-server/src/lib/privacy/absenceDisclosure.ts:64#export async function tripsWithoutDates(`). This holds for the plans, the journeys, the featured journey, the yearbook and the older list of a person's trips, signed in or not. A Passport lists a trip for whoever may open the trip's page, and for nobody else (`artifacts/api-server/src/domain/trips/policies/tripView.ts:57#export async function openTrips(`). The people of a journey are named to whoever is on the trip, as on its page. A city that the page does not tell a visitor is told by neither the plans nor a journey; its memories and stamps then stand without their city, and its events and recommendations stay out. Trips that are not over are told to others while the person shows their coming trips. The older list has the public trips that are planned and kept on the profile, and tells of each what its page tells a visitor. The person and everybody on the trip still see the dates. The year, the length and the events of such a journey are left out too, because they would tell the date. It follows the same switch, `trip_absence_guard_enabled`.

The app used to say "You'll both be in Bangkok" for any two trips to one city. It now says so only with a common day that it knows, otherwise "You both have a trip to Bangkok". An app installed before still says the old sentence, without the days.

## Open

- The name of a place to stay is the name of a plan like any other: "Hotel Astoria" is found.
- A place that a banned person submitted, and the person, are still found in search. That is older than this change.
- An app installed before this change has neither the question in the Passport nor the new words. Its edit form shows the switch, already on.

## The database change

Only a default changes: no row is written, applying it twice is the same as once, and the way back is exact. Trips made in between keep the setting they got. No other function, trigger or type names the default. A server without the change works as before.
