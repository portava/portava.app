# Trips

**Suggestion:** A trip that others are on, or left something on, stays for them without the name. A trip that was only theirs goes with everything in it, and so do private notes.

**Why:** The others still travel with it. Today a trip that nobody else was on stays for ever, and shared lists and meeting points vanish with whoever started them.

44 tables: 11 go already, 9 would go, 24 would stay without the person. **Not approved.**

[All groups](../proposals.md). Digest `b82bcdbc24e61818f0842e66623e61f135cbf40d0ab8ae6399c9fa6f7cc93591`.

Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.

## `plan_geofences`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** The meeting point of a trip, with place, time and rules for arriving.
- **Why:** The meeting point belongs to the trip and stays for the others. Your name goes.
- **What is done:** `created_by` is emptied.
- **Who else notices:** The other members of the trip.
- **Not certain:** src/lib/locationPurposes.ts:153 says of the same table that it is deleted with the account. If nobody else is on the trip, the meeting point should go with the trip; that is decided with the trips.
- **Shown by:** measured: created_by left, it has no key; written at src/routes/geofence.ts:588 and :594. There is one for each trip, and it goes when the trip goes. The record of 23 August 2026 gives it this fate (src/lib/d6Classifications.ts:152-158); ruling 3, TRI-5.

## `trip_budget`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** The budget of a trip: currency, total, spent, by category.
- **Why:** It is about the trip and names nobody. The hosts of a shared trip keep it, and it goes when the trip goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** The database does it: no column names a person, and the row goes with its trip (measured: untouched while the trip stays). Written at src/routes/trips-expansion.ts:2258; the app writes categories and amounts only (travel-buddy-standalone/src/components/trip/TripBudgetSection.tsx:358). Ruling TRI-1: a shared trip stays.

## `trip_checklist_items`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** One entry of a shared trip list: text, date, done, for whom.
- **Why:** The entry stays on the shared list. That it was meant for you is removed.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** The text of an entry can contain a name. Nobody can tell.
- **Shown by:** The database does it: assigned_to unnamed (measured). Written at src/routes/trips-expansion.ts:2947, changed at src/routes/trips-expansion.ts:3036. Ruling TRI-11. No column names an author. The entry disappears only when the list goes with its author, and the step for the lists ends that.

## `trip_checklists`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** The title of a shared list for a trip, and who started it.
- **Why:** The list belongs to everybody on the trip, so it stays for them. Only your name as its author goes.
- **What is done:** `created_by` is emptied.
- **Who else notices:** Today the whole crew loses the list with everything they wrote on it.
- **Shown by:** measured: created_by gone, and with the row every entry of the list, also those of others (trip_checklist_items, attached gone). Written at src/routes/trips-expansion.ts:2842; everybody on the trip sees and changes it (src/routes/trips-expansion.ts:2787, 2871). The column may not be empty today; it is loosened together with this step. Ruling R3; no ruling of its own (NOT-4).

## `trip_commitment_recurrences`

Would stay without the person.

- **Holds:** A fixed point that repeats, such as a class every weekday.
- **Why:** It is part of the shared trip and names nobody. It goes when the trip goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** The label can describe the routine of one person, and no column says whose. On a shared trip it stays.
- **Shown by:** The database does it: no column names a person, and the row goes with its trip (measured: untouched while the trip stays). Written by trip_kernel_execute (ADD_RECURRING_COMMITMENT, 2798). Ruling TRI-1: a shared trip stays.

## `trip_commitments`

Would stay without the person.

- **Holds:** A fixed point of a trip: kind, place and time.
- **Why:** It is about the trip and names nobody. It goes when the trip goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** The database does it: no column names a person, and the row goes with its trip (measured: untouched while the trip stays). Written by trip_kernel_execute (ADD_COMMITMENT). Ruling TRI-1: a shared trip stays.

## `trip_decision_tasks`

Would stay without the person.

- **Holds:** A decision a trip waits for, its deadline and who takes it.
- **Why:** The task stays for the others. That it was given to you is removed.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** The database does it: assigned_user_id unnamed (measured). Written by trip_kernel_execute (ADD_DECISION_TASK). Ruling TRI-11.

## `trip_destinations`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** The cities of a trip, with dates and order.
- **Why:** They are about the trip and name nobody. They go when the trip goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** The database does it: no column names a person, and the row goes with its trip (measured: untouched while the trip stays). Written at src/routes/trips-expansion.ts:1983. Ruling PLA-5.

## `trip_disruptions`

Would stay without the person.

- **Holds:** Something that went wrong on a trip, who reported and who ended it.
- **Why:** The others need to know that the trip was disturbed. Your name and what you wrote about it go.
- **What is done:**
  1. `resolved_by` is emptied.
  2. `declared_by` is emptied, and `note` is emptied there.
- **Who else notices:** Today a disturbance disappears for the whole crew when the person who reported it leaves.
- **Not certain:** Whoever ends a disturbance can replace the note. Where this person ended one that somebody else had reported, their words may stay.
- **Shown by:** measured: declared_by gone, so the report disappears for everybody, also while it is active; resolved_by left. Written by trip_kernel_execute (DECLARE_DISRUPTION, RESOLVE_DISRUPTION; src/migrations/2785_trip_disruptions_and_derived_events.sql:58), called at src/server/trips/readRoutes/tripProjections.ts:651. An active one changes the state of the trip for the whole crew (src/domain/trips/projections/TripHealthProjection.ts:134). The note can be about health or a lost passport, and no page shows it: only kind, severity and state are read. declared_by may not be empty today; it is loosened together with this step. Rulings R3, GEN-3.

## `trip_documents`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** A text kept on a trip, such as a packing list, visa or insurance.
- **Why:** Documents you kept private go. What you shared with the crew stays for them, without your name.
- **What is done:**
  1. The rows go where `creator_id` is the person, only where `is_private` is `true`.
  2. `creator_id` is emptied.
- **Who else notices:** The organizer can read private documents today and loses them.
- **Not certain:** The owner has not decided about documents (TRI-3). Shared visa and insurance texts stay in this proposal; the owner may want them gone as well. The private mark is a yes or no column, compared as the text true.
- **Shown by:** measured: creator_id unnamed, title and text stay. Written at src/routes/trips-expansion.ts:2337, private unless the person says otherwise. A private one is shown to its author and to the organizer (src/routes/trips-expansion.ts:2291), so without the step a visa or insurance text stays, for the organizer or for nobody. Rulings R1, R3; TRI-3 is open.

## `trip_events`

Would stay without the person.

- **Holds:** A log of every change to a trip, with the details.
- **Why:** A shared trip needs its log, so it stays for the others. Your name is taken out of it.
- **What is done:**
  1. `actor_user_id` is emptied.
  2. A number that leads to nobody takes the place of the person in `payload_json` where it has the person somewhere inside.
  3. Only once the database says that the change it needs is installed: `account_table_doors_ready()`.
- **Who else notices:** An open Trail request on the same trip may have to be looked at again, because it is compared with this log.
- **Not certain:** The doors only take out the id. Texts of this person stay inside the details: title and note of a private entry whose place was not marked private, the name of a private place in the entry about how a plan turned out, the booking code of a flight, and the note about a disturbance. The same door should empty them. How long this log is kept is nowhere decided. The main switch is off in production, so there is little in it yet. Once the person is out of it, a cover they left on a trip they handed over no longer opens, and it goes in any case.
- **Shown by:** measured: actor_user_id left; the log goes with the trip. Written by trip_kernel_execute for every command (src/migrations/2420_trip_kernel_foundation.sql:419). Stages, rides, groups, goals and proposals go this way also while the main switch is off; the trip itself, its plan entries and its members only when it is on (src/server/trips/commandRoute.ts:23). The details hold whole rows with ids: owner_id, creator_id, added_by, user_id, successor, member_ids, participant_ids, assigned_user_id, travelers, also in entries of other people. Read for links after a handover (src/domain/trips/policies/inviteLinkAuthority.ts:54), for covers (src/lib/mediaPathOwnership.ts:128) and for appeals (src/services/appeals/roleAtRemoval.ts:89). Deleting single entries would block the map version of the trip (trip_map_projection_drain expects every version). The table refuses every UPDATE except one fixed redaction (src/migrations/3976_trip_events_private_place_minimised.sql:188), so both steps need the change in src/test/db/proposals/account_table_doors.sql. Rulings GEN-3, R5.

## `trip_legs`

Would stay without the person.

- **Holds:** The way between two parts of a trip, with times.
- **Why:** It is about the trip and names nobody. It goes when the trip goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** The database does it: no column names a person, and the row goes with its trip (measured: untouched while the trip stays). Written by trip_kernel_execute (ADD_LEG). Ruling TRI-1: a shared trip stays.

## `trip_meeting_checkpoints`

Would stay without the person.

- **Holds:** A place where a group agreed to meet, with time and reason.
- **Why:** A meeting point that others agreed on stays for them, without your name and without the calculation of who needs how long. One that only you were expected at goes.
- **What is done:**
  1. The rows go where `created_by` is the person, only where no row of `trip_meeting_checkpoint_participants` whose `checkpoint_id` is its `id` names somebody else in `user_id`.
  2. `created_by` is emptied.
  3. `explanation` is emptied where it has the person somewhere inside.
  4. Only once the database says that the change it needs is installed: `account_table_doors_ready()`.
- **Who else notices:** The group that agreed to meet there. Today the point and all their arrivals vanish when the person who made it leaves.
- **Not certain:** With an empty creator every member can close the meeting point, because the check compares with the creator (src/migrations/2794_trip_meeting_checkpoints.sql:295). That helps when the host has left too, but nobody planned it. The server would also give the word "null" as the creator (src/domain/trips/services/TripMeetingCheckpoints.ts:92).
- **Shown by:** measured: created_by gone, so the meeting point of the whole group goes, with the arrivals of everybody; written by the command function of trips (src/migrations/2794_trip_meeting_checkpoints.sql:226), which always counts the creator among the people expected (:219). The calculation holds the id of every member with the minutes to each place, or why no position was known (src/domain/trips/services/TripMeetingCheckpoints.ts:160-171 and :198, src/domain/trips/services/TripMeetingPoint.ts:97 and :129), also in points that others made. It is emptied and not only renumbered, because the minutes still point at whoever left. The app does not show the stored one (travel-buddy-standalone/src/features/trips/crew/tripRegroup.ts:28-31). created_by may not be empty today and its key takes the row along (:80 of the migration): the step empties it first, and the column is loosened with it. Ruling 3, as for trip plans in 2135 (TRI-2).

## `trip_notes`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** A note on a trip: title, text and who wrote it.
- **Why:** Private notes go. Notes you shared with the crew stay for them, without your name.
- **What is done:**
  1. The rows go where `author_id` is the person, only where `is_private` is `true`.
  2. `author_id` is emptied.
- **Who else notices:** The organizer can read private notes today and loses them.
- **Not certain:** The private mark is a yes or no column, compared as the text true.
- **Shown by:** measured: author_id unnamed, title and text stay. Written at src/routes/trips-expansion.ts:2553. Private notes are shown to the author and the organizer (src/routes/trips-expansion.ts:2510) and stay today (docs/qualification/claude-erasure-reconciliation/README.md:434). Rulings TRI-1, TRI-8.

## `trip_plan_items`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** One entry of a trip plan: title, time, place, notes and who added it.
- **Why:** What you added for everybody stays on the shared plan, without your name. Private entries and plans only for you go, and a place you kept private is emptied.
- **What is done:**
  1. The rows go where `creator_id` is the person, only where `privacy_scope` is `private`.
  2. The rows go where `creator_id` is the person, only where `plan_scope` is `solo`, and no row of `trip_plan_participants` whose `plan_id` is its `id` names somebody else in `user_id`, and no row of `trip_plan_item_audience` whose `plan_item_id` is its `id` names somebody else in `member_id`.
  3. The rows go where `creator_id` is the person, only where `privacy_scope` is `selected_participants`, and no row of `trip_plan_item_audience` whose `plan_item_id` is its `id` names somebody else in `member_id`.
  4. `creator_id` is emptied, and `title`, `location_name`, `lat`, `lng`, `notes`, `description`, `city`, `country`, `place_id`, `source_id`, `route_stop_id` are emptied there, only where `location_is_private` is `true`.
  5. `creator_id` is emptied.
  6. `added_by` is emptied.
- **Who else notices:** The crew keeps the plan. Of a private place it sees only that the time is taken, as today. People the author chose for an entry keep it, but on a trip that loses its organizer they cannot see it at the moment.
- **Not certain:** Entries that were already taken off the plan stay as well, without the name. A step cannot pick them out, and nothing brings them back. The private mark of a place is a yes or no column, so the step compares it as the text true. If the owner prefers, the empty time slots of private places go as well.
- **Shown by:** measured: creator_id unnamed, added_by left, title, place and notes stay. Written at src/routes/trips.ts:1941, src/routes/compass.ts:2524, src/routes/plan.ts:120 and 223, src/routes/airport.ts:390 and 1311, src/routes/telegraphChat.ts:520, src/routes/events.ts:6830, src/routes/tripReservations.ts:616, src/routes/hiddenGems.ts:1386 and src/services/hiddenGems/HiddenGemService.ts:168; the last two also fill added_by. A private entry is shown to its author only. A plan for one person can be seen by the crew, and joining does not ask for whom it was meant (JOIN_PLAN in trip_kernel_execute), so it stays when somebody else joined it. Of an entry with a private place the crew sees 'Private plan' and the time, and no title, place or note (src/domain/trips/policies/privateAnchorAccess.ts:133), so emptying it takes nothing from them. Many entries are of this kind: what is added from a place, a meetup, a chat or a suggestion starts with a private place (src/routes/plan.ts:106, src/routes/plan.ts:209, src/routes/compass.ts:2512, src/routes/telegraphChat.ts:504). Rulings TRI-2, TRI-8.

## `trip_proposals`

Would stay without the person.

- **Holds:** A proposed change to a trip, its reason and who proposed it.
- **Why:** The proposal stays for the people who vote on it, without your name.
- **What is done:** A number that leads to nobody takes the place of the person in `payload_json` where it has the person somewhere inside.
- **Not certain:** An open proposal that names this person as a traveller cannot be accepted any more, today as well. Title and reason of a proposal are free text. They stay and can contain a name.
- **Shown by:** measured: proposed_by unnamed. Written by trip_kernel_execute (CREATE_PROPOSAL). Ruling TRI-11 (src/migrations/2774_trip_proposal_governance.sql:86). A proposal for a new plan also carries a list of travellers by id inside the stored change (src/server/trips/readRoutes/tripProjections.ts:565), and the proposal can be somebody else's. The step puts a random number there.

## `trip_readiness_snapshots`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** How well prepared a trip was on one day, as a number.
- **Why:** It is a number about the trip and names nobody. It goes when the trip goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** The database does it: no column names a person, and the row goes with its trip (measured: untouched while the trip stays). Written at src/routes/tripReadiness.ts:171. Ruling TRI-7 sets 30 days, and old numbers go only when a new one is saved (src/routes/tripReadiness.ts:190).

## `trip_reservation_events`

Would stay without the person.

- **Holds:** What was changed on a booking, when, and by whom.
- **Why:** The history of somebody else's booking stays with that booking, without your name.
- **What is done:**
  1. `actor_user_id` is emptied.
  2. Only once the database says that the change it needs is installed: `account_table_doors_ready()`.
- **Not certain:** The note about money that came back is free text. It stays with the booking of the other person and can contain a name.
- **Shown by:** measured: actor_user_id left; the history of the person's own bookings goes with them. Written by the trigger trip_reservations_history (src/migrations/2796_trip_reservation_history_security_definer.sql:118) and by trip_reservation_record_compensation. An ordinary entry keeps only the names of the changed fields. An entry about money that came back also keeps the kind, the amount, the currency and a note of up to 500 characters (src/routes/tripReservations.ts:796). On the booking of somebody else only the organizer or a co-host can be named (canManageReservation in src/routes/tripReservations.ts). The table refuses every UPDATE (trip_reservation_events_append_only), so the step needs the change in src/test/db/proposals/account_table_doors.sql. Rulings GEN-3, TRI-9.

## `trip_risks`

Would stay without the person.

- **Holds:** What could go wrong on a trip, and what to do then.
- **Why:** It is about the trip and names nobody. It goes when the trip goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** The description is free text (travel-buddy-standalone/src/features/trips/planning/tripDecisionEntries.ts:109), and no column says who wrote it. It can contain a name and stays with the trip.
- **Shown by:** The database does it: no column names a person, and the row goes with its trip (measured: untouched while the trip stays). Written by trip_kernel_execute (ADD_RISK). Ruling TRI-1: a shared trip stays.

## `trip_stages`

Would stay without the person.

- **Holds:** The parts of a trip: kind, place, time zone and times.
- **Why:** They are about the trip and name nobody. They go when the trip goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** The database does it: no column names a person, and the row goes with its trip (measured: untouched while the trip stays). Written by trip_kernel_execute (ADD_STAGE). Ruling TRI-1: a shared trip stays.

## `trip_subgroups`

Would stay without the person.

- **Holds:** A small group within a trip: name, state and who made it.
- **Why:** The others in the group keep it. Only your name as its founder goes. A group that only you were in goes.
- **What is done:**
  1. The rows go where `created_by` is the person, only where no row of `trip_subgroup_members` whose `subgroup_id` is its `id` names somebody else in `user_id`, and `trip_plan_items` has no row whose `subgroup_id` is its `id`.
  2. `created_by` is emptied.
  3. Only once the database says that the change it needs is installed: `account_table_doors_ready()`.
- **Who else notices:** Today the other members lose their group.
- **Not certain:** The name of a group can contain the name of a person, and nobody can tell.
- **Shown by:** measured: created_by gone, and with the row the membership of everybody else (trip_subgroup_members, attached gone). A plan only for that group then stops the whole deletion (docs/qualification/claude-erasure-reconciliation/README.md:383). Written by trip_kernel_execute (CREATE_SUBGROUP; src/migrations/2780_trip_subgroups.sql:66). The first step removes a group that nobody else was ever in. A group that a plan still names stays, because a plan for a group has to name it (trip_plan_items_subgroup_scope_named). The column may not be empty today; it is loosened together with the second step. Rulings R3, TRI-13.

## `trip_transport_policies`

Would stay without the person.

- **Holds:** Which means of transport a trip does not use, and why.
- **Why:** The choice stays for the trip, without the name of who made it.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** The reason is free text of up to 300 characters, written by the organizer for the crew (src/routes/tripFeasibility.ts:471). It stays.
- **Shown by:** The database does it: updated_by unnamed (measured). Written at src/routes/tripFeasibility.ts:500. Ruling GEN-3.

## `trip_transport_segments`

Would stay without the person.

- **Holds:** A ride or flight of a trip: times, places, status, booking code.
- **Why:** Flights you entered are your own journey, so they go. Other rides stay for the people on the trip, without your name and the booking code.
- **What is done:**
  1. The rows go where `created_by` is the person, only where `mode` is `flight`, and no row of `layover_sessions` whose `arrival_segment_id` is its `id` names somebody else in `user_id`, and no row of `layover_sessions` whose `departure_segment_id` is its `id` names somebody else in `user_id`.
  2. `created_by` is emptied, and `booking_ref` is emptied there.
- **Who else notices:** The crew no longer sees the flights this person entered, as today. Today it also loses every other ride, and a layover of somebody else loses its flight.
- **Not certain:** Somebody can have entered one flight for the whole crew, and the app does not store for how many people a flight is. If the owner prefers, flights stay for the crew as well, without name and booking code.
- **Shown by:** measured: created_by gone, so the ride or flight disappears for the whole crew. Written by trip_kernel_execute (ADD_TRANSPORT_SEGMENT; src/migrations/2782_trip_transport_segments.sql:65). The route of the app for it takes only flights (src/server/trips/flightSegmentRoute.ts:150); other rides can come only through the general commands (src/server/trips/commandRoute.ts:91). The code treats a flight as the itinerary of the person who entered it (src/server/trips/flightSegmentRoute.ts:2) and joins the flights of one person to a journey (src/services/airport/LayoverConnectionDetection.ts:119), so without names the flights of two people who are gone would become one journey. A flight that the layover of somebody else uses stays, without name and code. The plan of the day uses the other rides (src/domain/trips/projections/TripTodayProjection.ts:381). With the code and a name an airline lets anybody change a flight (src/server/trips/bookingAnswer.ts:8). created_by may not be empty today; it is loosened together with the second step. Rulings R1, R3, TRI-9.

## `trips`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** A trip: title, destination, dates, notes, cover picture, settings and who organizes it.
- **Why:** A trip that others are on, or left something on, stays for them, without your name and your cover photo. A trip that is only yours goes with everything in it.
- **What is done:**
  1. The rows go where `owner_id` is the person, only where no row of `trip_members` whose `trip_id` is its `id` names somebody else in `user_id`, and `message_threads` has no row whose `trip_id` is its `id`, and `posts` has no row whose `trip_id` is its `id`, and `reports` has no row whose `target_id` is its `id`, and no row of `rab_gap_briefs` whose `trip_id` is its `id` names somebody else in `request_id`, and `rab_pilot_enrollments` has no row whose `trip_id` is its `id`, and no row of `trip_plan_items` whose `trip_id` is its `id` names somebody else in `creator_id`, and no row of `trip_notes` whose `trip_id` is its `id` names somebody else in `author_id`, and no row of `trip_documents` whose `trip_id` is its `id` names somebody else in `creator_id`, and no row of `trip_checklists` whose `trip_id` is its `id` names somebody else in `created_by`, and no row of `trip_reservations` whose `trip_id` is its `id` names somebody else in `user_id`, and no row of `trip_saved_places` whose `trip_id` is its `id` names somebody else in `user_id`, and no row of `trip_goals` whose `trip_id` is its `id` names somebody else in `owner_user_id`, and no row of `trip_proposals` whose `trip_id` is its `id` names somebody else in `proposed_by`, and no row of `trip_subgroups` whose `trip_id` is its `id` names somebody else in `created_by`, and no row of `trip_transport_segments` whose `trip_id` is its `id` names somebody else in `created_by`, and no row of `trip_disruptions` whose `trip_id` is its `id` names somebody else in `declared_by`, and no row of `trip_meeting_checkpoints` whose `trip_id` is its `id` names somebody else in `created_by`, and no row of `plan_geofences` whose `trip_id` is its `id` names somebody else in `created_by`, and no row of `plan_checkins` whose `trip_id` is its `id` names somebody else in `user_id`, and no row of `trail_itinerary_requests` whose `trip` is its `id` names somebody else in `attendees`, and `shared_moments` has no row whose `trip_id` is its `id`, and no row of `appeals` whose `target_id` is its `id` names somebody else in `appellant_id`, and no row of `trail_itinerary_requests` whose `trip` is its `id` names somebody else in `payers`.
  2. `cover_url` is emptied where it has the person somewhere inside, and `cover_media_type`, `cover_image_width`, `cover_image_height` are emptied there.
  3. `owner_id` is emptied, and `home_timezone` is emptied there.
  4. Only once the database says that the change it needs is installed: `account_table_doors_ready()`.
- **Needed first:** The file of the cover has to be collected before these steps run (src/services/accountDeletion/AccountDeletionService.ts:79). Otherwise no row names it any more, and it stays in storage.
- **Who else notices:** The people who stay keep the trip, but nobody can change its title, dates or settings, invite or cancel any more, because only the organizer may. If only the organizer could change the plan, nobody can add to it. People who were chosen to see an entry no longer see it. They all lose the cover photo if the person uploaded it.
- **Not certain:** Every trip gets a chat when it is made (src/routes/trips.ts:428), and a trip with a chat refuses its own delete (src/migrations/3770_trip_hard_delete_thread_guard.sql:84). So the owner has to say yes to the chats and the trips together (OD-1012-DEL-1). Without a yes for the chats almost every trip stays, and the second sentence of the reason is not true. Somebody who left the trip still counts as somebody else, because a condition cannot look at the state of a membership; such a trip stays without its organizer. Whether the cover goes was left open by the owner (TRI-13). Title and notes can contain a name, and nobody can tell. When the last person leaves a trip whose organizer is already gone, the trip stays with nobody.
- **Shown by:** measured: owner_id unnamed and everything else stays, also when nobody else was ever on the trip. Written at src/routes/trips.ts:381 and by trip_kernel_execute (CREATE_TRIP). Rulings TRI-1, TRI-4, TRI-13. The list of the first step comes from the keys to trips(id): it names every table where somebody else wrote, booked, saved or checked in something that would go with the trip, also somebody who is no longer on it. Where 'by' is the row's own number, any row counts: a chat and the two Buddy tables refuse the delete; a post that is left carries comments of others (src/migrations/2141_post_tombstones.sql:14) and would go with the trip; a report needs its trip; and a shared moment that hangs only on the trip may not lose it (shared_moments_check), so the whole deletion would stop. An appeal of somebody who was removed asks for their place on this trip (src/routes/appeals.ts:592), and that person has no row among the members any more. People who pay for a Trail need not be the ones who come along (src/migrations/4275_trail_review_parties.sql:88). Left out on purpose, because they are only traces, settings or requests that nobody can answer any more: logs, receipts, briefs, reminders, free days, presence, suggestions, links and requests to join. With the trip go its plans, stages, rides, groups, lists, notes, documents, budget, bookings with history, saved places and check-ins. Meetups, stories, memories, stamps, layovers, routes and assistant chats only lose the link. Events, Buddy bookings, Safe Return sessions and Trail fares have no key, so they keep the number of a trip that is gone. The trips are done after every table of that list (goesBefore in src/services/accountDeletion/approvedRulings.ts), so a chat, a plan or a note that has gone or has lost its name by then no longer keeps the trip. The address of an uploaded cover contains the person's id, and after the deletion nobody on the trip can open the picture (tripCoverOpens, src/lib/mediaAccess.ts:1164). home_timezone is the time zone of the person's home. The notes of the trip are shown to everybody on it, so they stay. Only the organizer may change a trip, invite or cancel (src/domain/trips/policies/tripPolicy.ts). If only the organizer could edit the plan, nobody can add to it any more (src/lib/http.ts:622), and without an organizer the list of members cannot be read for entries that were shared with chosen people (src/server/trips/privateAnchorShares.ts:66).

## `plan_attendance_events`

Would go. One of the 312 undecided tables.

- **Holds:** The history of arrivals at a meeting point, and who changed them.
- **Why:** Your own arrivals go. Where you changed the arrival of somebody else, the change and its reason stay for them, without your name.
- **What is done:** `actor_id` is emptied.
- **Who else notices:** The member whose arrival was changed. A no-show can count against them, and the note explains it.
- **Shown by:** measured: user_id gone; actor_id left, it has no key; written at src/routes/geofence.ts:263. A change by the host stores the new status and a note (:1135-1142). TRI-6 for the own rows, ruling 3 for the change. The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.

## `plan_checkins`

Would go. One of the 312 undecided tables.

- **Holds:** Who arrived at the meeting point of a trip, and corrections by the host.
- **Why:** Your own arrivals go. Where you corrected the arrival of somebody else, the result stays for them without your name. The reason you gave stays only in the history of that correction.
- **What is done:** `override_by` is emptied, and `override_note` is emptied there.
- **Who else notices:** The member whose arrival was corrected keeps the result.
- **Shown by:** measured: user_id gone; override_by left, with override_note; written at src/routes/geofence.ts:306 and :1111. No code reads the note here, and the same note stands a second time in the history of the change (:1141), where it stays. TRI-6 for the own rows, ruling 3 for the correction. The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.

## `trip_activity_log`

Would go. One of the 312 undecided tables.

- **Holds:** What people did on a trip, such as joining or cancelling it.
- **Why:** Entries about what you did go. The entry that somebody let you in stays for the hosts, without you.
- **What is done:** A number that leads to nobody takes the place of the person in `metadata` where it has the person somewhere inside.
- **Who else notices:** The hosts no longer see what this person did on the trip.
- **Not certain:** The log is meant to end after a year (TRI-10). The owner has not confirmed that period, and the job that ends it is off.
- **Shown by:** measured: actor_id gone. What stays today: the entry that a request to join was approved names the one who asked inside its details (src/routes/trips-expansion.ts:1146), and it belongs to the organizer. The app shows this line without reading the details (travel-buddy-standalone/src/features/trips/sharedContent/tripSharedContent.ts:222). Written at src/routes/trips-expansion.ts:150, src/routes/trips.ts:2141 and src/domain/trips/events/tripActivityLog.ts:27. Rulings TRI-10, GEN-3. The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.

## `trip_join_requests`

Would go. One of the 312 undecided tables.

- **Holds:** A request to join a trip: message, answer and who answered.
- **Why:** Your own requests go. Where you answered somebody else's request, only your name goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** When a Buddy leaves, requests that travellers sent to a trip shared on the Buddy's page go too. Nobody could answer them any more.
- **Shown by:** The database does it: user_id gone, reviewed_by unnamed (measured). Written at src/routes/trips-expansion.ts:1019, answered at src/routes/trips-expansion.ts:1139, and by request_rent_buddy_shared_trip (4046). Ruling TRI-11.

## `trip_members`

Would go. One of the 312 undecided tables.

- **Holds:** Who is on a trip, with role, status and joining date.
- **Why:** Your place on a trip is your own record. It ends with your account, and so do open invitations to trips you organize.
- **What is done:** The rows go where `trip_id` leads to a row of `trips` whose `owner_id` is the person, only where `role` is `invited`, and no row of `trip_return_invitations` whose `trip_id` is its `trip_id` names somebody else in `traveler_id`.
- **Who else notices:** The others on the trip see one person less. People who have not answered an invitation to a trip of this person lose the invitation. They could not accept it any more.
- **Not certain:** On a trip to which somebody was once invited back, unanswered invitations stay, and nobody can accept them.
- **Shown by:** measured: user_id gone; the row of somebody else only loses the link it joined with (invite_link_id unnamed). Written at src/routes/trips.ts:1297, src/routes/trips.ts:2372, src/routes/trips-expansion.ts:1128 and by trip_kernel_execute. The delete also ends the seat in the trip chat and closes open group questions (trip_members_end_thread_membership, retire_member_group_reviews). The step is for people who were invited to a trip of this person and have not answered: without an organizer nobody can accept, decline or cancel an invitation (trip_legacy_invitation_response), and one of the two lists of invitations still shows it (src/routes/trips-expansion.ts:298; the other leaves it out, src/routes/trips.ts:733). An open invitation has the role invited; its status can also be accepted, from an old default. Declining deletes the same row. Where somebody who had left was invited back, the invitations of that trip are left alone, because that row is also the record of their first time on the trip (trip_open_return_invite). The step runs before the trips, so an unanswered invitation no longer keeps a trip that nobody else was ever on. No ruling of its own (NOT-4), general rule R1.

## `trip_organizer_offers`

Would go.

- **Holds:** An open offer to take over the organizing of a trip.
- **Why:** An offer needs both people. When one of them leaves, it is over.
- **What is done:**
  1. The rows go where `organizer` is the person.
  2. The rows go where `successor` is the person.
- **Who else notices:** The other person loses the open offer. A trip without an organizer cannot be handed over any more.
- **Shown by:** measured: organizer and successor left. Written by trip_kernel_execute (ORGANIZER_HANDOVER, src/migrations/4291_trip_organizer_handover.sql:48), which accepts an offer only from the organizer of the moment. The stored copy of the membership is that of the successor. Ruling R1.

## `trip_outcomes`

Would go.

- **Holds:** What became of a plan: done, skipped, missed or replaced, and who said so.
- **Why:** What became of plans you made goes, because it can repeat a place you kept private. Where you answered about somebody else's plan, only your name goes.
- **What is done:**
  1. The rows go where `plan_id` leads to a row of `trip_plan_items` whose `creator_id` is the person.
  2. A number that leads to nobody takes the place of the person in `evidence_json` where it has the person somewhere inside.
- **Who else notices:** The crew no longer sees how plans of this person turned out, also where somebody else had answered. The plan itself keeps its state, and the app may ask them again.
- **Not certain:** Answers of others about shared plans of this person go as well, because a step cannot see whether the plan is private.
- **Shown by:** measured: untouched while the trip stays. No column names a person, but two things stand inside the details. An answer after the trip stores who gave it (answered_by, src/routes/tripPostTrip.ts:107). And when a trip is ended, the name of the place of every finished plan is copied, for the one who ends the trip also the names of their own private places (src/domain/trips/services/TripCloseoutService.ts:242). The page that shows it hides the place and the time only by looking at the plan entry (src/routes/tripStructure.ts:247 and 250). So once a private entry is deleted, the crew would see what was hidden before (against TRI-8). No key leads from here to the plan, so nothing goes by itself. The steps run before the plan entries go, because the rows are found through them. Rulings R1, TRI-8.

## `trip_plan_item_audience`

Would go.

- **Holds:** Which people on a trip may see one plan entry.
- **Why:** That you may see somebody's entry ends with your account. People you chose keep what you shared with them, without your name.
- **What is done:**
  1. The rows go where `member_id` is the person.
  2. A number that leads to nobody takes the place of the person in `added_by`.
- **Who else notices:** People the author chose keep the entry.
- **Not certain:** On a trip that has lost its organizer the list of members cannot be read (src/server/trips/privateAnchorShares.ts:66), so nobody who was chosen sees the entry until that is repaired.
- **Shown by:** measured: member_id and added_by left. In real rows a trigger already removes what lets this person see something when their membership ends (trip_members_clear_plan_audience). Written by trip_plan_item_audience_replace (src/migrations/3727_trip_plan_item_audience.sql:156). Readers ask only for the member (src/server/trips/planItemAudience.ts:66, authz.plan_item_audience_admits), so another number for the author changes nothing for the others. Rulings TRI-8, GEN-2.

## `trip_return_invitations`

Would go.

- **Holds:** That somebody who left a trip was invited back, and by whom.
- **Why:** It decides which chat messages the returning person may read, so it stays for them. Your name as the host goes.
- **What is done:** A number that leads to nobody takes the place of the person in `host_id`.
- **Who else notices:** The returning person notices nothing.
- **Shown by:** measured: host_id left, traveler_id gone with the traveller. (The first measurement called both gone, because a row with a time in its key was not found again. That is repaired.) Written by trip_open_return_invite (src/migrations/4328_trip_return_invitations.sql:59). Nothing reads host_id, and trip_chat_return_visible needs the row (src/migrations/4329_trip_chat_departure.sql:128). Ruling GEN-2. The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.

## `availability_nudges`

Goes already. One of the 312 undecided tables.

- **Holds:** That somebody on a trip is free on a day and asks the others.
- **Why:** The reminder only says that you are free. Without you it has no meaning.
- **Who else notices:** The others on the trip lose the reminder that this person is free on that day.
- **Shown by:** measured: sender_id gone; recipient_id gone; written at src/routes/availability.ts:439; shown only to the recipient (availability.ts:554); NOT-3, rule 1.

## `plan_editors`

Goes already. One of the 312 undecided tables.

- **Holds:** Who may change the plan of a trip.
- **Why:** It is only your permission. The trip does not need it once you are gone.
- **Shown by:** measured: user_id gone. Written at src/routes/trips.ts:1018 and src/routes/trips-expansion.ts:585. The row holds the trip and the person, nothing else. Permissions of other people on the same trip stay. Ruling 1.

## `route_plan_members`

Goes already. One of the 312 undecided tables.

- **Holds:** Who joined somebody's planned route, and when.
- **Why:** That you joined a route is your own record. It ends with your account.
- **Who else notices:** When the planner leaves, the others lose their place together with the route.
- **Shown by:** measured: user_id gone, and gone with the route. Written at src/routes/routePlan.ts:773. Ruling TRI-12.

## `trip_goals`

Goes already.

- **Holds:** What a trip should be about, for everybody or one person.
- **Why:** Your personal goals go with your account. Goals of the whole crew never named anybody.
- **Shown by:** measured: owner_user_id gone; only personal goals name somebody (trip_goals_personal_has_owner), shared ones stay with the trip. Written by trip_kernel_execute (ADD_GOAL). Ruling R1.

## `trip_invite_links`

Goes already. One of the 312 undecided tables.

- **Holds:** A link that lets people join a trip, and who made it.
- **Why:** The link lets people join because you may invite them, so it ends with your account.
- **Who else notices:** The link stops working, also one that an earlier organizer left behind when they handed the trip over.
- **Shown by:** measured: created_by gone. Written at src/routes/trips-expansion.ts:1339 by the organizer only; a link without its maker lets nobody in (inviteLinkCreatorMayInvite in src/domain/trips/policies/inviteLinkAuthority.ts). People who joined with it stay on the trip (trip_members.invite_link_id unnamed). Ruling R1.

## `trip_meeting_checkpoint_participants`

Goes already.

- **Holds:** Whether the person arrived at an agreed meeting point, and when.
- **Why:** It says where you were and when. The others keep their own entries.
- **Who else notices:** Today the arrivals of everybody go when the person who made the meeting point leaves. The proposal for the meeting point ends that.
- **Shown by:** measured: user_id gone; checkpoint_id gone when the person made the meeting point. Written by the command function of trips (src/migrations/2794_trip_meeting_checkpoints.sql:234 and :262). Ruling 1.

## `trip_plan_participants`

Goes already.

- **Holds:** Whether somebody goes to one plan of a trip.
- **Why:** Your answer is your own.
- **Who else notices:** The others see one answer less.
- **Shown by:** measured: user_id gone. Written by trip_kernel_execute (JOIN_PLAN, SET_PLAN_ATTENDANCE), only for oneself. Ruling R1.

## `trip_presence`

Goes already.

- **Holds:** What somebody says they are doing right now on a trip.
- **Why:** It is about you, and it runs out by itself.
- **Shown by:** measured: user_id gone. Written by trip_kernel_execute (SET_PRESENCE), only for oneself. Ruling R1.

## `trip_private_anchor_shares`

Goes already.

- **Holds:** Who may see somebody's private place on a trip.
- **Why:** A private place belongs to the person who added it. When you go, the permission goes, in both directions.
- **Who else notices:** People who could see the place lose it.
- **Shown by:** measured: owner_id and member_id gone. Written at src/routes/tripAnchorShares.ts:116. Ruling TRI-8.

## `trip_proposal_votes`

Goes already.

- **Holds:** How somebody voted on a proposed change to a trip.
- **Why:** Your vote is your own.
- **Shown by:** measured: user_id gone. Written by trip_kernel_execute (VOTE_ON_PROPOSAL). Only votes of people who are still on the trip count (trip_proposal_crew_tally), so no result changes. Ruling R1.

## `trip_subgroup_members`

Goes already.

- **Holds:** Who is or was in a small group within a trip.
- **Why:** Your place in the group ends with your account.
- **Who else notices:** The others see one person less in the group.
- **Shown by:** measured: user_id gone. Written by trip_kernel_execute (JOIN_SUBGROUP). The places of others go only when the founder goes (attached gone), and the step for the groups ends that. Ruling R1.
