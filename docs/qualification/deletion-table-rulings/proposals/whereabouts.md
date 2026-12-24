# Places somebody has been

**Suggestion:** They go: positions, live sharing and check-ins.

**Why:** Where somebody was is the most private thing the app knows, and nobody else has a right to keep it.

28 tables: 18 go already, 7 would go, 3 would stay without the person. **Approved on 2026-12-24.**

[All groups](../proposals.md). Digest `cf5bb06b5c5a0363ccf894248abdf780389110882213674231e761bc9a4c7bd9`.

Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.

## `airport_fact_observations`

Would stay without the person.

- **Holds:** What travellers and services report about queues and gates at an airport.
- **Why:** The app promises that these reports are anonymous and expire. The report stays a short time as a fact about the airport, and nothing in it may lead to you.
- **Needed first:** A job that deletes the reports of travellers 48 hours after they end, as proposed in docs/ops/layover-retention-proposal-L261-20261012.md:192 and not approved yet. No step can find these rows, because only the server can work out the hash. With that job a deletion needs no step here.
- **Shown by:** NOT measured, because no column names a person: observer_id is a keyed hash of the airport and the account (src/services/layover/LayoverObservationService.ts:264-271, 465). Whoever has the key and a list of accounts can work out who it was, so by GEN-2 it still counts as personal data. The app says: "Reports are anonymous and expire on their own" (travel-buddy-standalone/src/components/layover/AirportConditionsCard.tsx:350). A row is only hidden after 45 minutes, and no job deletes it. docs/ops/layover-165-final-verification.md:255 last counted no rows in production.

## `layover_external_events`

Would stay without the person.

- **Holds:** News from outside services about flights, gates and queues, and whom it was about.
- **Why:** The news about the flight stays. Your number in it is replaced by one that leads to nobody.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `subject_refs` where it has the person somewhere inside.
  2. A number that leads to nobody takes the place of the person in `payload` where it has the person somewhere inside.
- **Not certain:** No job deletes these events. docs/ops/layover-retention-proposal-L261-20261012.md:195 proposes 48 hours and is not approved.
- **Shown by:** NOT measured, because no column names a person: subject_refs can name an account, a layover, a flight or an airport (src/services/airport/LayoverEventReplanner.ts:93), and payload is stored as it arrives (src/services/layover/LayoverExternalEventService.ts:191-203, src/routes/layoverEvents.ts:150). layover_event_ingest_enabled is off in the production record of 2026-11-14, so the table is probably empty.

## `locate_friends_sessions`

Would stay without the person.

- **Holds:** A shared live map for a group, 12 hours at most, with an optional title.
- **Why:** A map that nobody else joined goes. One that others joined stays for them without your name and your title, and it ends by itself after 12 hours at the latest.
- **What is done:**
  1. The rows go where `created_by` is the person, only where no row of `locate_friends_members` whose `session_id` is its `id` names somebody else in `user_id`.
  2. `created_by` is emptied, and `label` is emptied there.
- **Who else notices:** The others on that map. A running one goes on for them, only its title disappears.
- **Not certain:** SAF-9 and src/lib/deletion/leftoverIds.ts:72 speak for deleting every map the person started. That would end a running one for the whole group, while they look for each other. No job removes maps that have ended (src/migrations/2219_locate_friends_sessions.sql:54-58), so an entry without a name stays behind. A job that deletes ended maps would be better than both.
- **Shown by:** measured: created_by left, it has no key; written at src/routes/locateFriends.ts:343. The person who started it has no special right anywhere in the code, so the map works without them. Everybody who ever joined has a row among its members, also after leaving (src/routes/locateFriends.ts:317 and :363, src/lib/locateFriendsSession.ts:1554), and only a member can store a place. created_by may not be empty today; the column is loosened with the step. The title is optional (travel-buddy-standalone/src/services/locateFriends.ts:513). Ruling 3, SAF-9.

## `canonical_events`

Would go.

- **Holds:** Who went to a place the app reported on, when, and how it was.
- **Why:** It says where you were and when, so it goes with the account. Where the credit of another contributor rests on your visit, only an empty entry stays.
- **What is done:**
  1. The rows go where `actor_id` is the person, only where no row of `intel_attributions` whose `outcome_event_id` is its `id` names somebody else in `actor_id`.
  2. `actor_id` is emptied, and `subject_kind`, `subject_id`, `payload` are emptied there.
  3. The rows go where `subject_id` is the person.
  4. The rows go where `payload` has the person somewhere inside.
  5. Only once the database says that the change it needs is installed: `account_table_doors_ready()`.
- **Who else notices:** Contributors whose report this person confirmed. Their credit stays.
- **Not certain:** 1. Since migration 3002 an entry about a recorded report holds a changing number instead of the account. No step can find that number. Only erase_intel_for_actor knows it (src/migrations/3003_intel_identity_bridges.sql:281-300), so it should remove those entries as well. 2. The migration wants an end date instead of a removal (src/migrations/2120_canonical_events.sql:45-46). No job carries that out, and the owner has not chosen between the two (DIS-5).
- **Shown by:** measured: actor_id and subject_id left, neither has a key. Written with the account at src/lib/experienceSessionStore.ts:129 when somebody sets out, and at src/lib/intelOutcomes.ts:300 when they tell how it was (called at src/routes/intelOutcomes.ts:117 and src/routes/experienceSessions.ts:413). The subject is always a place today (src/lib/intelOutcomes.ts:215). Credits of others point at such a row and do not go with it (src/migrations/2277_intel_outcomes_attribution.sql:176), so removing every row would be refused and the deletion would stop. An entry about a recorded report repeats the number of the contributor in payload (src/lib/intelDomainEvents.ts:93). For reports from before src/migrations/3002_intel_contribution_identity.sql that is the account itself, and the last step finds it. An entry of somebody else never holds this account (src/lib/intelOutcomes.ts:191-204, src/lib/experienceSession.ts:145), so nothing is taken from others. The table refuses every change today (src/migrations/2120_canonical_events.sql:131), so this needs the change in src/test/db/proposals/account_table_doors.sql: for a DELETE by actor_id, subject_id or payload, and for the one UPDATE that empties actor_id, payload, subject_id and subject_kind. No job deletes rows after their end date. Ruling 1, PLA-4, DIS-5.

## `compass_graph_edges`

Would go.

- **Holds:** Who was in which city, at what time of day, and on which trip.
- **Why:** It is a picture of where you were and what you liked. It goes with the account. What is known about a city as a whole stays.
- **What is done:**
  1. The rows go where `src_key` is the person.
  2. The rows go where `dst_key` is the person.
- **Not certain:** If the daily job runs between this step and the end of the deletion, it writes the lines again. Its next run would drop them.
- **Shown by:** measured: src_key and dst_key left, neither has a key. Written by a daily job at src/compass/CompassGraphEngine.ts:1055: cities from stamps (:739), times of day (:749), trips (:769), answers to suggestions (:829, :849). A card that showed a person is filed as a place, with the account in dst_key (:830, :850). The same job drops a line that has lost its source (:2741), but only on its next run. COM-6, ruling 1.

## `compass_graph_nodes`

Would go.

- **Holds:** The list of people, cities, events and trips that the assistant connects.
- **Why:** The entry only says that your account exists. Nobody needs it once you are gone.
- **What is done:** The rows go where `node_key` is the person.
- **Not certain:** If the daily job runs between this step and the end of the deletion, it writes the entry again, and nothing removes it later.
- **Shown by:** measured: node_key left, it has no key. Written by a daily job at src/compass/CompassGraphEngine.ts:1023, for a person only the account and no name (:718). The job drops trips, events and circles that are gone (:2628), but never a person. COM-6, ruling 1.

## `locate_friends_audit`

Would go.

- **Holds:** When the person joined such a map or updated their place, without the place.
- **Why:** It shows that you had agreed while the map was running. Nobody needs that proof after you have left.
- **What is done:** The rows go where `actor_id` is the person.
- **Not certain:** The owner allows a log about the map to stay under a random number for twelve months at most (ADM-4). This proposal is stricter, because no purpose for keeping it is written down.
- **Shown by:** measured: actor_id left, it has no key; written at src/lib/locateFriendsSession.ts:1249, never with coordinates. It carries an end date of 90 days, and no job acts on it (src/migrations/2219_locate_friends_sessions.sql:273). Ruling 1, SAF-9.

## `locate_friends_members`

Would go.

- **Holds:** Who joined such a shared map, when and how.
- **Why:** It only says that you took part. On a map that is still running, the others no longer see you.
- **What is done:** The rows go where `user_id` is the person.
- **Shown by:** measured: user_id left, it has no key; written at src/routes/locateFriends.ts:317 and :363. Leaving a map only marks the row (src/lib/locateFriendsSession.ts:1554), and no job removes it. Ruling 1, SAF-9.

## `locate_friends_positions`

Would go.

- **Holds:** The last place of the person on such a shared map.
- **Why:** Where you were is yours alone. It goes with the account.
- **What is done:** The rows go where `user_id` is the person.
- **Shown by:** measured: user_id left, it has no key; written at src/routes/locateFriends.ts:473, at the finest level as an exact point. It may be shown for 60 minutes, and nothing deletes it afterwards unless the person leaves the map by hand (src/lib/locateFriendsSession.ts:1547). Ruling 1, SAF-1, SAF-9.

## `trip_crew_location_sessions`

Would go. One of the 312 undecided tables.

- **Holds:** Live sharing on a trip: for how long, how exact, and with whom.
- **Why:** Your own sharing goes with the account. Where somebody shared with you, you are taken off their list.
- **What is done:** The person is taken out of `allowed_member_ids`.
- **Who else notices:** The traveller who shared. If nobody is left on a running share, a job ends it and tells them (src/domain/trips/services/TripCrewSharingStanding.ts:155-163).
- **Shown by:** measured: user_id gone; allowed_member_ids left; subgroup_id unnamed. Written at src/domain/trips/services/TripCrewLiveShareService.ts:120 and :136. Ended shares keep the list, and no job removes them. Leaving a trip takes a person off running shares in the same way (:269). SAF-2 for the own rows, ruling 3 for the list. The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.

## `circle_checkins`

Goes already. One of the 312 undecided tables.

- **Holds:** Short messages to a trip or event, such as arrived or needs help.
- **Why:** These are your own messages about where you are and how you are. They go with the account.
- **Shown by:** measured: user_id gone; written at src/routes/circle.ts:1243 and :1717, always for the signed-in person. The context is a trip or an event and never a person (rule of the table). No code reads the log. CIR-5.

## `circle_presence`

Goes already. One of the 312 undecided tables.

- **Holds:** The current status and area of the person within a trip or event.
- **Why:** It says where you are right now. It goes with the account.
- **Shown by:** measured: user_id gone; written at src/routes/circle.ts:1137, :1245 and :1700, always for the signed-in person. A job ends old rows. It is delivered switched off, and production had it on (src/lib/capability/snapshots/20261114-post-4033-production-schema.json). It never ends a row without an end date, such as one that only a check-in made (src/routes/circle.ts:1245). CIR-5.

## `hidden_gem_visits`

Goes already. One of the 312 undecided tables.

- **Holds:** When and where exactly the person checked in at a hidden gem.
- **Why:** It says where you were. It goes with the account.
- **Who else notices:** If the person added the gem, everybody else's visits to it go as well, because the gem goes. They lose that line in their own memories.
- **Not certain:** Whether others lose their visits depends on the open question whether a hidden gem stays without the member who added it (PLA-2).
- **Shown by:** measured: user_id gone, by a step of its own (src/services/accountDeletion/AccountDeletionService.ts:1206) and by its key. gem_id gone, because the gem is deleted before that (:1203). Written at src/services/hiddenGems/HiddenGemVerificationService.ts:94 with the position of the phone. Other people see their visits in their own memories (src/services/media/MyWorldMemoryService.ts:428). Ruling 1, POS-4.

## `journey_observations`

Goes already. One of the 312 undecided tables.

- **Holds:** Single points of a journey, from a test that has ended.
- **Why:** The test never ran with real people. The list is empty and is being removed for everybody.
- **Not certain:** Whether 4003 has run in production. src/lib/capability/production-applied-migrations.json did not list it when this was written.
- **Shown by:** not measured: no migration here creates this table, it only exists in production. It was empty there on 2026-11-04, and nothing in this repository reads or writes it. The owner approved on 2026-11-05 that the whole test is retired; src/migrations/4003_journey_shadow_programme_retired.sql removes the table, and refuses if a row is there.

## `journey_revocation_jobs`

Goes already. One of the 312 undecided tables.

- **Holds:** Orders to delete such points after somebody said no.
- **Why:** The test never ran with real people. The list is empty and is being removed for everybody.
- **Not certain:** Whether 4003 has run in production. src/lib/capability/production-applied-migrations.json did not list it when this was written.
- **Shown by:** not measured: no migration here creates this table, it only exists in production. It was empty there on 2026-11-04, and nothing in this repository reads or writes it. The owner approved on 2026-11-05 that the whole test is retired; src/migrations/4003_journey_shadow_programme_retired.sql removes the table, and refuses if a row is there.

## `journey_segment_revisions`

Goes already. One of the 312 undecided tables.

- **Holds:** Parts of a journey worked out from such points.
- **Why:** The test never ran with real people. The list is empty and is being removed for everybody.
- **Not certain:** Whether 4003 has run in production. src/lib/capability/production-applied-migrations.json did not list it when this was written.
- **Shown by:** not measured: no migration here creates this table, it only exists in production. It was empty there on 2026-11-04, and nothing in this repository reads or writes it. The owner approved on 2026-11-05 that the whole test is retired; src/migrations/4003_journey_shadow_programme_retired.sql removes the table, and refuses if a row is there.

## `journey_shadow_cohort_assignments`

Goes already. One of the 312 undecided tables.

- **Holds:** Who was to take part in that test, and in which group.
- **Why:** The test never ran with real people. The list is empty and is being removed for everybody.
- **Not certain:** Whether 4003 has run in production. src/lib/capability/production-applied-migrations.json did not list it when this was written.
- **Shown by:** not measured: no migration here creates this table, it only exists in production. It was empty there on 2026-11-04, and nothing in this repository reads or writes it. The owner approved on 2026-11-05 that the whole test is retired; src/migrations/4003_journey_shadow_programme_retired.sql removes the table, and refuses if a row is there.

## `journey_shadow_ground_truth`

Goes already. One of the 312 undecided tables.

- **Holds:** What really happened on a journey, to check the test.
- **Why:** The test never ran with real people. The list is empty and is being removed for everybody.
- **Not certain:** Whether 4003 has run in production. src/lib/capability/production-applied-migrations.json did not list it when this was written.
- **Shown by:** not measured: no migration here creates this table, it only exists in production. It was empty there on 2026-11-04, and nothing in this repository reads or writes it. The owner approved on 2026-11-05 that the whole test is retired; src/migrations/4003_journey_shadow_programme_retired.sql removes the table, and refuses if a row is there.

## `journey_shadow_qa_reports`

Goes already. One of the 312 undecided tables.

- **Holds:** Reports about how well that test worked.
- **Why:** The test never ran with real people. The list is empty and is being removed for everybody.
- **Not certain:** Whether 4003 has run in production. src/lib/capability/production-applied-migrations.json did not list it when this was written.
- **Shown by:** not measured: no migration here creates this table, it only exists in production. It was empty there on 2026-11-04, and nothing in this repository reads or writes it. The owner approved on 2026-11-05 that the whole test is retired; src/migrations/4003_journey_shadow_programme_retired.sql removes the table, and refuses if a row is there.

## `journey_shadow_session_issuances`

Goes already. One of the 312 undecided tables.

- **Holds:** Keys for a phone that took part in that test.
- **Why:** The test never ran with real people. The list is empty and is being removed for everybody.
- **Not certain:** Whether 4003 has run in production. src/lib/capability/production-applied-migrations.json did not list it when this was written.
- **Shown by:** not measured: no migration here creates this table, it only exists in production. It was empty there on 2026-11-04, and nothing in this repository reads or writes it. The owner approved on 2026-11-05 that the whole test is retired; src/migrations/4003_journey_shadow_programme_retired.sql removes the table, and refuses if a row is there.

## `location_sessions`

Goes already. One of the 312 undecided tables.

- **Holds:** Older live sharing sessions, with city and exact point.
- **Why:** It says where you were. It goes with the account.
- **Shown by:** measured: user_id gone; the only writer (src/services/location/LocationSessionService.ts:64) is called by nobody today. The details column is never written. SAF-2.

## `location_snapshots`

Goes already. One of the 312 undecided tables.

- **Holds:** Exact positions from the phone, used to notice faked ones.
- **Why:** They may stay for one day only and go with the account.
- **Not certain:** The job that deletes them after 24 hours is delivered switched off (src/migrations/2129_location_snapshot_purge_flag.sql:56). Production had it on (src/lib/capability/snapshots/20261114-post-4033-production-schema.json). On a server without it they stay until the account goes.
- **Shown by:** measured: user_id gone; written at src/services/location/LocationSafetyService.ts:165, with every new position the phone sends (src/routes/location.ts:314), with a check-in at a meeting point (src/routes/geofence.ts:746) and with a visit to a hidden gem. SAF-8.

## `passport_stamps`

Goes already. One of the 312 undecided tables.

- **Holds:** Stamps for cities, countries and places somebody visited.
- **Why:** Your stamps are treated like your posts. They go with the account.
- **Shown by:** measured: user_id gone. Written at src/services/passport/PassportStampService.ts:147 and by upsert_city_stamp (src/migrations/0187_upsert_city_stamp_reconcile.sql:56). POS-3: a stamp is a post. How often a stamp was earned stays as a plain number.

## `trip_crew_location_events`

Goes already. One of the 312 undecided tables.

- **Holds:** When the person started, stopped or lost live sharing on a trip.
- **Why:** It is the log of your own sharing and holds no place. Nobody needs it after you have left.
- **Shown by:** measured: user_id gone; written at src/domain/trips/services/TripCrewLiveShareService.ts:46 and :477 and src/domain/trips/services/TripCrewSharingStanding.ts:174. Two more writes, for hiding on the map of the group (src/routes/tripCrewLocation.ts:396 and :432), are refused, because the rule of the table does not know their words (baseline/20260819_baseline_structure.sql:10481). The details hold ids of shares, reasons and numbers, and no other person; a removal is filed under the person who was removed (src/domain/trips/services/TripCrewLiveShareService.ts:359). SAF-2.

## `trip_nearby_observations`

Goes already.

- **Holds:** That two phones on a trip were near each other, for one minute.
- **Why:** It is removed after a minute, and it goes as soon as one of the two people leaves.
- **Shown by:** measured: observer_session_id gone, subject_session_id gone; written by a function (src/migrations/4013_trip_nearby_checkpoints.sql:104), a rough distance without a place. A job removes ended rows every minute (src/lib/tripNearbyRetention.ts:12). SAF-6.

## `trip_nearby_sessions`

Goes already.

- **Holds:** That others on a trip may notice the person by Bluetooth, 15 minutes at most.
- **Why:** It ends by itself after minutes and goes with the account.
- **Shown by:** measured: user_id gone; written by a function (src/migrations/4013_trip_nearby_checkpoints.sql:86). A job removes ended rows every minute (src/lib/tripNearbyRetention.ts:12). SAF-6.

## `user_location_state`

Goes already. One of the 312 undecided tables.

- **Holds:** The current place of the person, one entry that is always overwritten.
- **Why:** It says where you are. It goes with the account.
- **Shown by:** measured: user_id gone; written at src/routes/location.ts:366, :369, :374 and :376, only for the signed-in person. LOC-1.

## `user_locations`

Goes already. One of the 312 undecided tables.

- **Holds:** An older entry for the rough place of the person.
- **Why:** It says where you were. It goes with the account.
- **Shown by:** measured: user_id gone; no code writes it today, only a check inside the database still reads it (moved in src/migrations/2182_close_authz_rpc_oracle.sql:97). SAF-2.
