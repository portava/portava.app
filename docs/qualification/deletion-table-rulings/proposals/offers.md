# Buddy pages, offers and trials

**Suggestion:** They go: the page, the calendar, tours, requests, applications and who took part in a trial. An empty page without a name stays only where an old booking of somebody else needs it.

**Why:** An offer is worth nothing without the person who makes it.

44 tables: 20 go already, 23 would go, 1 would stay without the person. **Not approved.**

[All groups](../proposals.md). Digest `8fdcc5c3674f33c86d2f6f57257156704b7a95d7536d0c0a1a61699834e6e83c`.

Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.

## `rab_introductions`

Would stay without the person.

- **Holds:** Which Buddy recommended which colleague to a traveller, and what the traveller shared.
- **Why:** An introduction that came to nothing goes. An accepted one stays without your name, because the other person can still report unwanted contact.
- **What is done:**
  1. The rows go where `traveler` is the person, only where `state` is `suggested` or `requested` or `declined` or `withdrawn`, and `rab_intro_contact_reports` has no row whose `intro` is its `id`.
  2. The rows go where `recipient` leads to a row of `rent_buddy_profiles` whose `user_id` is the person, only where `state` is `suggested` or `requested` or `declined` or `withdrawn`, and `rab_intro_contact_reports` has no row whose `intro` is its `id`.
  3. `traveler` is emptied, and `shared` is emptied there.
  4. `recipient` is emptied where it leads to a row of `rent_buddy_profiles` whose `user_id` is the person.
  5. `sponsor` is emptied.
  6. Only once the database says that the change it needs is installed: `account_booking_records_ready()`.
- **Who else notices:** The traveller, the Buddy who recommended and the Buddy who was recommended share this record. An open suggestion stays when only the Buddy who made it leaves. When the recommended Buddy leaves, the traveller no longer sees the introduction. The private chat that came out of it stays.
- **Not certain:** The key to the chat refuses to let that chat go (src/migrations/4224_rab_trip_gap_and_introductions.sql:16). The app needs the link for the report button, so it stays. A chat like that is therefore kept, even when both people have left.
- **Shown by:** measured: traveler and sponsor left; booking_id and recipient (attached) held (src/services/accountDeletion/erasureHolds.ts:74, 81). Written at src/migrations/4224_rab_trip_gap_and_introductions.sql:92-115 and src/migrations/4226_rab_referral_consent.sql:20. NOT measured: shared holds the name, the goal and the languages the traveller typed (src/services/rentBuddy/MarketplaceForms.ts:87, travel-buddy-standalone/app/(rent-a-buddy)/marketplace-tools.tsx:722), and it stays filled once the introduction is accepted (src/migrations/4224_rab_trip_gap_and_introductions.sql:115). A report of unwanted contact can only be made about an accepted introduction (src/routes/rentBuddyProducts.ts:563-567), and its key refuses to let the introduction go (src/migrations/4229_rab_pilot_outcomes.sql:8). The three columns with a person may not be empty today; they are loosened with the steps. The list in the app copes with an empty one (src/routes/rentBuddyProducts.ts:612-619). The earlier list wanted to keep both names. Runs before the request for a recommendation is deleted. Rulings R3, R4 and MOD-1. With booking_records_without_person.sql the guard lets somebody be taken out who is leaving, and nothing else, and the booking stays.

## `rab_experience_editions`

Would go.

- **Holds:** A Buddy's own experiences, every version, with the review by an administrator.
- **Why:** The offer is yours and goes with you. An administrator who leaves is taken off the reviews they made.
- **What is done:**
  1. The rows go where `buddy_id` leads to a row of `rent_buddy_profiles` whose `user_id` is the person.
  2. `reviewed_by` is emptied.
- **Who else notices:** Travellers who booked the experience keep its text in their booking (src/migrations/4222_rab_experience_studio.sql:82).
- **Not certain:** The step for the administrator works in this table, but their deletion still breaks at its last step, after the content is gone. The package made from an approved version carries the same name (src/migrations/4222_rab_experience_studio.sql:46-49). Its key empties that column when the identity goes (src/migrations/2138_profiles_fk_convergence_prep.sql:123), and a guard refuses every such change to a package with a version (src/migrations/4222_rab_experience_studio.sql:66-69). No check before the start sees that. The guard has to let the name go, see rent_buddy_packages. Read in the code, not run.
- **Shown by:** measured: reviewed_by left (state and review note still filled); buddy_id (attached) held (src/services/accountDeletion/erasureHolds.ts:73); package_id (attached) held, but such a row always belongs to the same Buddy. Written at src/migrations/4222_rab_experience_studio.sql:39, :50 and :52 from src/routes/rentBuddyProducts.ts:132 and :206. Has to run before the identity goes: a published package refuses to be deleted while its version is there (src/migrations/4222_rab_experience_studio.sql:66-67). Rulings R1 and MON-11 (own offers go), and ADM-1 for the administrator.

## `rab_gap_briefs`

Would go.

- **Holds:** What a traveller wanted in a free window of a trip, including accessibility needs.
- **Why:** It is your own wish, and it can say something about your health. It goes with your request.
- **What is done:**
  1. The rows go where `request_id` leads to a row of `rent_buddy_requests` whose `traveler_id` is the person.
  2. After `rab_proposal_effort`.
- **Who else notices:** Buddies who are writing or have sent a proposal for this request. It goes with the request.
- **Not certain:** 1. Between this step and the end of the deletion, no offer for this brief can be changed (src/migrations/4224_rab_trip_gap_and_introductions.sql:49). The job that ends old offers changes many in one go (src/lib/rentBuddyRequestSweeper.ts:469, 522-527), so one such offer would stop it for everybody, for as long as the deletion stands still. The request with its offers should therefore be deleted by a step of its own right after this one. 2. The key to the trip refuses (src/migrations/4224_rab_trip_gap_and_introductions.sql:3). The step for trips looks at this table and is therefore carried out before this one (src/services/accountDeletion/approvedRulings.ts:64-71). A trip of the person alone then still has their own brief on it and stays, without its organizer. Only a key that lets the brief go with its trip would avoid that.
- **Shown by:** measured: request_id (attached) held (src/services/accountDeletion/erasureHolds.ts:89). Written at src/migrations/4224_rab_trip_gap_and_introductions.sql:42 from src/routes/rentBuddyProducts.ts:415 and :426. NOT measured: the document holds areas, goal, budget, language, transport and accessibility needs, most of it as free text (src/services/rentBuddy/MarketplaceForms.ts:50-75). Buddies who may answer the request can read it (src/routes/rentABuddyMarketplace.ts:1360). A booking that came out of it has its own copy (src/migrations/4224_rab_trip_gap_and_introductions.sql:76), and the proposal for the booking empties that one. Has to run after the time a Buddy spent on a proposal. Ruling R1.

## `rab_gap_feedback`

Would go.

- **Holds:** Whether an outing reached its goal and ended on time, as the traveller answered.
- **Why:** These are your own optional answers for a trial. The team only sees totals.
- **What is done:** The rows go where `booking_id` leads to a row of `rent_buddy_bookings` whose `traveler_id` is the person.
- **Who else notices:** The team loses these answers in the totals of the trial.
- **Shown by:** measured: booking_id (attached) held (src/services/accountDeletion/erasureHolds.ts:80). Written at src/routes/rentBuddyProducts.ts:476, only by the traveller of the booking. Read for the totals of the trial (src/migrations/4229_rab_pilot_outcomes.sql:25, 35-37). The Buddy cannot read it. Rulings R1 and LOC-2.

## `rab_gap_recovery_consents`

Would go.

- **Holds:** That a traveller asked again after a cancelled outing, and in which trial.
- **Why:** You asked for a new search after a cancellation. That ends with your request.
- **What is done:**
  1. The rows go where `traveler` is the person.
  2. The rows go where `enrollment` leads to a row of `rab_pilot_enrollments` whose `traveler` is the person.
- **Who else notices:** The team loses this participant in the totals of the trial.
- **Shown by:** measured: traveler left; booking_id (attached) held (src/services/accountDeletion/erasureHolds.ts:81). Written at src/migrations/4228_rab_outing_recovery.sql:29, by the traveller's own request. It links the new request to the cancelled booking, for the trial and to show the traveller the old terms (src/routes/rentABuddyMarketplace.ts:1613). It is no proof of a payment and no decision of somebody else. A new booking has its own confirmation. The earlier list wanted to keep it. Runs before the trial entry it points to. Rulings R1 and LOC-2.

## `rab_intro_trials`

Would go.

- **Holds:** Which booking of a trial participant counts for the trial about introductions.
- **Why:** Taking part in a trial ends with the account.
- **What is done:**
  1. The rows go where `participant` leads to a row of `rab_trial_participants` whose `traveler` is the person.
  2. The rows go where `booking_id` leads to a row of `rent_buddy_bookings` whose `traveler_id` is the person.
- **Who else notices:** The team loses this participant in the totals. It may count that somebody left, but not who.
- **Shown by:** measured: booking_id (attached) held (src/services/accountDeletion/erasureHolds.ts:81). It names the traveller only through the participant and the booking. Written at src/routes/rentBuddyProducts.ts:704. The owner decided for another trial that taking part must not outlive the person (src/lib/d6Classifications.ts:234-242). Runs before the participant it points to. Rulings R1 and LOC-2.

## `rab_inventory_batches`

Would go.

- **Holds:** Buddies found for a traveller's search, with names, free times, distance and price.
- **Why:** Your own search results go. In the results of other travellers, your name, free times and prices as a Buddy are not needed any more.
- **What is done:** The rows go where `candidates` names somewhere inside a row of `rent_buddy_profiles` whose `user_id` is the person, only where `rent_buddy_bookings` has no row whose `rab_terms_digest` is its `terms_digest`.
- **Who else notices:** Another traveller whose open search had found this Buddy. The search counts as open again and has to be refreshed (src/migrations/4201_rab_scoped_inventory.sql:127-134).
- **Not certain:** The step works without one. But a result that belongs to a booking keeps the names of all Buddies that were found, also long after the booking is over. A job has to delete expired results whose booking is over.
- **Shown by:** measured: viewer_id gone, the key cascades (src/migrations/4201_rab_scoped_inventory.sql:92). NOT measured: each row holds a list of Buddies with the number of their page, name, free and busy times, distance, arrival estimate, price and number of failures (src/services/rentBuddy/AppointmentMatcher.ts:39-78). Written at src/migrations/4201_rab_scoped_inventory.sql:119, from src/routes/rentABuddyMarketplace.ts:452 and src/migrations/4217_rab_source_contracts.sql:45. When a Buddy leaves, this stays in the rows of other travellers, and nothing ever deletes an expired row. The step finds the number of the Buddy's page inside the list and removes that result as a whole, because a change to an old row is refused once one of its search criteria was retired (src/migrations/4201_rab_scoped_inventory.sql:29-31, 99). It leaves every result with a booking alone (any booking counts, so 'by' is its own number): the start of an agreed booking and a replacement are checked against it (src/migrations/4209_rab_service_plans.sql:422-424, src/migrations/4316_rab_pilot_rescue_openings.sql:350-352). Ruling R1; see GEN-17.

## `rab_pilot_enrollments`

Would go.

- **Holds:** Which free window of a trip was part of a trial, and in which group.
- **Why:** Taking part in a trial ends with the account.
- **What is done:**
  1. The rows go where `traveler` is the person.
  2. The rows go where `participant` leads to a row of `rab_trial_participants` whose `traveler` is the person.
  3. The rows go where `request_id` leads to a row of `rent_buddy_requests` whose `traveler_id` is the person.
  4. After `rab_gap_recovery_consents`.
- **Who else notices:** The team loses this participant in the totals. It may count that somebody left, but not who.
- **Not certain:** The key to the trip refuses (src/migrations/4225_rab_marketplace_reads.sql:33). The step for trips looks at this table and is therefore carried out before this one (src/services/accountDeletion/approvedRulings.ts:64-71). A trip of the person alone then still has their own entry on it and stays, without its organizer. Only a key that lets the entry go with its trip would avoid that.
- **Shown by:** measured: traveler left (window and group still filled); request_id (attached) held (src/services/accountDeletion/erasureHolds.ts:89). Written at src/migrations/4227_rab_pilot_assignments.sql:42, src/migrations/4228_rab_outing_recovery.sql:19 and src/routes/rentBuddyProducts.ts:348. The owner decided for another trial that taking part must not outlive the person (src/lib/d6Classifications.ts:234-242). Runs after the entries about a new search and before the participant. Rulings R1 and LOC-2.

## `rab_proposal_effort`

Would go.

- **Holds:** How many seconds a Buddy spent on a proposal, and whether it was sent.
- **Why:** This was measured for a trial only. Nobody needs it once you have left.
- **What is done:**
  1. The rows go where `buddy_id` leads to a row of `rent_buddy_profiles` whose `user_id` is the person.
  2. The rows go where `request_id` leads to a row of `rent_buddy_requests` whose `traveler_id` is the person.
- **Who else notices:** The team loses the entry in the totals of the trial.
- **Shown by:** measured: buddy_id (attached) held (src/services/accountDeletion/erasureHolds.ts:74). Written at src/routes/rentBuddyProducts.ts:546. Names the Buddy through their page and the traveller through the request. Has to run before the brief of the same request, because its key refuses (src/migrations/4227_rab_pilot_assignments.sql:15). Only the order of the list makes sure of that. Rulings R1 and LOC-2.

## `rab_provider_evidence`

Would go.

- **Holds:** What was checked about a Buddy: account, identity, city, services, passenger transport.
- **Why:** It only says whether you can be booked now. Without your profile it has no use.
- **What is done:** The rows go where `buddy_id` leads to a row of `rent_buddy_profiles` whose `user_id` is the person.
- **A lawyer has to confirm:** Whether the company must be able to show later that a Buddy was allowed to carry passengers, and for how long. This table could not show it, because it holds the last state only.
- **Shown by:** measured: buddy_id (attached) held (src/services/accountDeletion/erasureHolds.ts:74), because the key to the Buddy's page refuses (src/migrations/4201_rab_scoped_inventory.sql:64). Written at src/migrations/4201_rab_scoped_inventory.sql:83 from src/routes/rentABuddyMarketplace.ts:433 and src/migrations/4217_rab_source_contracts.sql:43. There is one row for each Buddy, overwritten with every check. It shows the last state only and says nothing about an earlier booking. A row can only open doors: without one a Buddy is not offered in the checked search and gets no request alerts (src/migrations/4202_rab_quote_consent.sql:445-447, src/migrations/4222_rab_experience_studio.sql:13-19). So a new account does not get around a refusal by losing it. Rulings R1 and MON-22.

## `rab_radar_deliveries`

Would go.

- **Holds:** Which Buddy was told about which request of a traveller, and when.
- **Why:** It only keeps a Buddy from getting too many alerts a day.
- **What is done:**
  1. The rows go where `buddy_id` leads to a row of `rent_buddy_profiles` whose `user_id` is the person.
  2. The rows go where `request_id` leads to a row of `rent_buddy_requests` whose `traveler_id` is the person.
- **Who else notices:** The Buddy could get one more alert on that day.
- **Shown by:** measured: buddy_id and request_id (attached) held (src/services/accountDeletion/erasureHolds.ts:75, 89). Written at src/migrations/4223_rab_radar_and_staffing.sql:58. Read to count the alerts of a day (src/migrations/4223_rab_radar_and_staffing.sql:56-57) and at src/routes/rentBuddyProducts.ts:534. Nothing ever deletes a row. So a single alert stops the deletion of the traveller and of the Buddy for good. Ruling R1.

## `rab_radar_preferences`

Would go.

- **Holds:** How a Buddy wants to be told about requests: radius, hours, services, daily limit.
- **Why:** These are your own settings. Nobody else needs them.
- **What is done:** The rows go where `buddy_id` leads to a row of `rent_buddy_profiles` whose `user_id` is the person.
- **Shown by:** measured: buddy_id (attached) held (src/services/accountDeletion/erasureHolds.ts:75), because the key to the Buddy's page refuses (src/migrations/4223_rab_radar_and_staffing.sql:3). Written at src/routes/rentBuddyProducts.ts:231. No other person in it. Rulings R1 and NOT-3.

## `rab_referral_requests`

Would go.

- **Holds:** That a traveller asked their Buddy to recommend somebody, for which city and service.
- **Why:** It is your own request, and it says where you wanted to go next.
- **What is done:**
  1. The rows go where `traveler` is the person.
  2. After `rab_introductions`.
- **Who else notices:** The Buddy who was asked no longer sees the request.
- **Shown by:** measured: traveler left (city, service and kind still filled); booking_id (attached) held (src/services/accountDeletion/erasureHolds.ts:84). Written at src/migrations/4226_rab_referral_consent.sql:21 from src/routes/rentBuddyProducts.ts:715. No other person in it. Runs after the introductions, which are checked against it (src/migrations/4226_rab_referral_consent.sql:29-30). Ruling R1.

## `rab_rescue_responses`

Would go.

- **Holds:** Which Buddies could step in for a late or cancelled booking, and their answers.
- **Why:** The question was open for minutes only. Afterwards nobody needs the answer.
- **What is done:**
  1. The rows go where `responded_by` is the person.
  2. The rows go where `buddy` leads to a row of `rent_buddy_profiles` whose `user_id` is the person.
  3. The rows go where `offer` leads to a row of `rent_buddy_bookings` whose `traveler_id` is the person.
- **Who else notices:** Buddies who were asked no longer see the question when the traveller leaves. A traveller who is still looking no longer sees a Buddy who left.
- **Shown by:** measured: responded_by left (digest and proof still filled); buddy (attached) held, the deletion stops at src/services/accountDeletion/erasureHolds.ts:75. Written at src/migrations/4306_rab_prestart_cash_search.sql:56 and :84, called from src/services/rentBuddy/AppointmentInventory.ts:433. Only the Buddy can answer for themselves (src/migrations/4306_rab_prestart_cash_search.sql:84-85), so the whole row goes, not just one name as the earlier list proposed. The proof is a hash made with the number of the Buddy's page (src/services/rentBuddy/AppointmentInventory.ts:427), so emptying one column would leave a trace. A replacement that was booked has a consent of its own (src/migrations/4306_rab_prestart_cash_search.sql:226-229). An old row is removed only when the same case is searched again (src/migrations/4306_rab_prestart_cash_search.sql:54), so one alert stops the deletion of that Buddy for good. Rulings R1 and GEN-2.

## `rab_trial_participants`

Would go.

- **Holds:** Who takes part in a trial, and in which of the two groups.
- **Why:** Taking part in a trial ends with the account. No number stands in for you.
- **What is done:**
  1. The rows go where `traveler` is the person.
  2. After `rab_pilot_enrollments` and `rab_intro_trials`.
- **Who else notices:** The team loses this participant in the comparison of the two groups. It may count that somebody left, but not who.
- **Shown by:** measured: traveler left (experiment and group still filled), there is no key to the account (src/migrations/4227_rab_pilot_assignments.sql:7-10). Written at src/migrations/4227_rab_pilot_assignments.sql:38. The owner decided for another trial that taking part must not outlive the person and that no stand-in may stay (src/lib/d6Classifications.ts:234-242). Runs last of the trial tables, because two others point to it. Rulings R1 and LOC-2.

## `rent_buddy_applications`

Would go. One of the 312 undecided tables.

- **Holds:** An application to become a Buddy: motivation, links, consent to the rules, and the decision
- **Why:** Your application is about you and goes with your account. If a staff member leaves, only the staff member's name goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **A lawyer has to confirm:** Whether the platform must be able to prove for some time why it refused somebody, and that a Buddy agreed to the rules and finished the safety training.
- **Not certain:** A refusal is forgotten with the account, so the person can apply again with a new one. That belongs to the question about limits, see rent_buddy_user_limits.
- **Shown by:** measured: user_id gone, reviewed_by unnamed. Written at src/routes/rentABuddy.ts:5570, 6356, 6395. No code fills id_verification_ref. Staff names: src/migrations/2138_profiles_fk_convergence_prep.sql:109. The staff note is also copied into rent_buddy_admin_actions, which has a step for it. The database does it.

## `rent_buddy_beta_access`

Would go. One of the 312 undecided tables.

- **Holds:** Who may try Rent a Buddy in a city early, with staff notes
- **Why:** Your place in the trial goes with your account. If a staff member leaves, only the staff member's name goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: user_id gone, invited_by and revoked_by unnamed. Written at src/routes/rentABuddyRollout.ts:975, 1013, 1036. Staff names: src/migrations/2138_profiles_fk_convergence_prep.sql:110-111. A copy of the person's number stands in the launch log, see rent_buddy_launch_audit_logs. The database does it.

## `rent_buddy_landmark_photos`

Would go.

- **Holds:** Which pictures a Buddy uploaded for a tour, until the files are removed
- **Why:** Your tour pictures are yours and go with your account. The files go first, then the list that names them.
- **Needed first:** The table can stay as it is. What is missing is code: the clean-up of pull request 827, or a deletion that removes the files in the storage area rent-buddy-landmarks itself. Only then may a step remove the rows by owner_id. It has to be there before a picture can be uploaded.
- **Not certain:** Where a picture lies cannot be seen from this version, because the code that uploads it is not here.
- **Shown by:** measured: owner_id left. No code of this version writes or removes these rows; the table came with pull request 827 (src/migrations/4045_rent_buddy_landmark_photos.sql:17-25). When the route of a tour goes, a trigger marks its pictures as due (src/migrations/4045_rent_buddy_landmark_photos.sql:41-43). Only the server of that pull request removes them (docs/qualification/migration-crosswalk-dec18/make-verifier.mjs:109). There is no step here on purpose. The row is the only record of a picture, and the deletion does not know the storage area (src/services/accountDeletion/accountFiles.ts:169-190). A step that removes the row first would leave a picture that nobody can find.

## `rent_buddy_marketplace_analytics_events`

Would go. One of the 312 undecided tables.

- **Holds:** What people did in the Buddy marketplace: searches, requests, offers, bookings and tips, with amounts
- **Why:** These entries show step by step what you did. Taking off your name is not enough, because time, city and amount stay.
- **What is done:** The rows go where `user_id` is the person.
- **Who else notices:** Staff see a slightly smaller number of searches for the last 30 days.
- **Not certain:** The 30 days were decided for recommendations, and this table was not named. No job removes old rows here.
- **Shown by:** measured: user_id unnamed, but type, city, category, amount and time stay. In rows of others buddy_id is unnamed, which is right and needs no step. Written at src/routes/rentABuddyMarketplace.ts:169, called at src/routes/rentABuddyMarketplace.ts:821, 928, 1226, 1447, 1637, 1930, 2069, 2127, 2293. Read only for the number of searches of the last 30 days (src/routes/rentABuddyMarketplace.ts:2661, 2734). Rulings: an emptied number does not make a row anonymous (src/lib/d6Classifications.ts:23-24); raw entries of what a person did go after 30 days (docs/ops/owner-decisions-20261004.md:231).

## `rent_buddy_package_itineraries`

Would go.

- **Holds:** The full route of a Buddy's tour, stop by stop
- **Why:** The route is your own work and goes with your tour.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: gone with the tour; author_user_id unnamed together with author_revision. The author is always the Buddy who owns the tour (src/migrations/4087_rent_buddy_itinerary_revision_authorship.sql:29-37) and is emptied as soon as the profile is anonymised (src/migrations/4087_rent_buddy_itinerary_revision_authorship.sql:45-56). No code of this version writes it; the table came with pull request 827 (src/migrations/4044_rent_buddy_package_itineraries.sql:4). The database does it.

## `rent_buddy_packages`

Would go. One of the 312 undecided tables.

- **Holds:** A Buddy's tours and offers with text, stops, price and rules
- **Why:** Your offers are yours and go with your account. If a staff member leaves, only the staff member's name goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** Travellers who booked a tour keep a copy of what was agreed in their booking (src/migrations/4222_rab_experience_studio.sql:82-88). A booking from before these copies existed has none, so its traveller loses the description.
- **Shown by:** measured: gone with the Buddy's page, admin_reviewed_by unnamed; held while a booking or a studio version names the tour. Written at src/routes/rentABuddy.ts:6141, 6173, src/routes/rentABuddyMarketplace.ts:1680, 1749 and by a database function, which also stores the staff member who approved a studio tour (src/migrations/4222_rab_experience_studio.sql:46-49). For such a tour the measurement is not true: the trigger rab_protect_studio_package refuses every change but switching it off (src/migrations/4222_rab_experience_studio.sql:64-71). So today the deletion of a staff member who approved one breaks at the last step, after the content is gone, and no check before the start sees it (src/services/accountDeletion/erasureHolds.ts:28). The studio versions have a step of their own (rab_experience_editions), which has to run before the page goes. Staff names: src/migrations/2138_profiles_fk_convergence_prep.sql:123. With booking_records_without_person.sql all tours go with the page, also when the page itself stays as an empty shell. A booking keeps its own copy, and the name of the staff member goes from a studio tour. The database does it.

## `rent_buddy_profiles`

Would go. One of the 312 undecided tables.

- **Holds:** A Buddy's page: name, photos, prices, area, birth date, checks, and approval or suspension
- **Why:** Your Buddy page is about you and goes with your account, with your photos and your birth date. If somebody else's booking points to it, an empty page stays for that booking, without anything about you.
- **What is done:**
  1. `user_id` is emptied.
  2. After `rab_radar_deliveries` and `rab_radar_preferences` and `rab_experience_editions` and `rab_provider_evidence` and `rab_proposal_effort` and `rab_rescue_responses` and `rab_introductions`.
  3. Only once the database says that the change it needs is installed: `account_booking_records_ready()`.
- **Who else notices:** A traveller with a finished booking no longer sees who the Buddy was.
- **A lawyer has to confirm:** Whether tax rules for platforms require the name and birth date of somebody who earned money here for some more years, and whether a traveller may still need the name for a claim.
- **Not certain:** A suspension and a risk mark go with the page. That belongs to the question about limits, see rent_buddy_user_limits.
- **Shown by:** measured: gone, but only for a Buddy nobody ever booked. One booking of somebody else refuses (rent_buddy_bookings.buddy_id), and so does something as small as the saved radar settings (src/routes/rentBuddyProducts.ts:231, src/services/accountDeletion/erasureHolds.ts:72-75). Written by the Buddy at src/routes/rentABuddy.ts:5610, 5692, 5960, 6041 and src/routes/rentABuddySpec.ts:2062, and by staff at src/routes/rentABuddy.ts:6410, 6477, 8401. Photos and video are removed from storage first (src/services/accountDeletion/accountFiles.ts:175). user_id may not be empty today and takes the page along; it is loosened with the step. The step only takes the person off the page. The separate change does the rest in the same moment (buddy_page_lost_person): the page goes with everything that hangs on it. Only if a booking still needs it, the page itself stays, set back to an empty new one and switched off. The newer records that refuse to lose the page have proposals of their own, which run first. That old bookings hold a Buddy for good is an open question (docs/qualification/claude-erasure-reconciliation/README.md:378). The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.

## `rent_buddy_requests`

Would go. One of the 312 undecided tables.

- **Holds:** What kind of Buddy a traveller is looking for, when, where and for how much
- **Why:** Your request goes with your account. If you were told about somebody else's request as a Buddy, you are taken off that list.
- **What is done:** What leads to the person is taken out of `notified_buddy_ids` where it leads to a row of `rent_buddy_profiles` whose `user_id` is the person.
- **Who else notices:** Buddies who sent an offer lose it together with the request.
- **Not certain:** Today a request that even one Buddy was told about stops the traveller's deletion, because rab_radar_deliveries, rab_gap_briefs and rab_pilot_enrollments refuse to lose it (src/services/accountDeletion/erasureHolds.ts:88-89). They have proposals of their own, which have to be approved as well. A made-up row with the account number in the list will still show it as left; no code writes it that way.
- **Shown by:** measured: traveler_id gone, notified_buddy_ids left. The list holds the number of the Buddy's page, not of the account (src/routes/rentABuddyMarketplace.ts:1272-1276, from src/migrations/4223_rab_radar_and_staffing.sql:59), so the step goes through the page. Looking for the account number, as src/lib/deletion/leftoverIds.ts:90 proposed, would find nothing. Taking a number out does not change the terms of the request, so open price offers stay valid (src/migrations/4220_rab_market_offer_revision.sql:7-8). No code reads the list. Written at src/routes/rentABuddyMarketplace.ts:1195 and by a database function (src/migrations/4224_rab_trip_gap_and_introductions.sql:38). The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.

## `rent_buddy_search_events`

Would go. One of the 312 undecided tables.

- **Holds:** Each search for a Buddy: city, wishes, language, group size and safety wishes
- **Why:** What you searched for is about you. Without your name it would still describe you, so it goes.
- **What is done:** The rows go where `user_id` is the person.
- **Not certain:** The 30 days were decided for recommendations, and this table was not named. No job removes old rows here.
- **Shown by:** measured: user_id unnamed, but city, category and filters stay. Written at src/routes/rentABuddyMarketplace.ts:806-812. filters holds every wish of the search, such as women only, and the safety wishes (src/routes/rentABuddyMarketplace.ts:714-729). Nothing reads the table, and no code fills session_id. Rulings: src/lib/d6Classifications.ts:23-24 and docs/ops/owner-decisions-20261004.md:231.

## `buddy_availability_exceptions`

Goes already. One of the 312 undecided tables.

- **Holds:** Days a Buddy is not available, sometimes with a private reason
- **Why:** Your days off and your reasons are yours and go with your account.
- **Shown by:** measured: gone with the Buddy's page. That stays so when the page is kept as an empty shell for somebody's booking: the separate change for the bookings (booking_records_without_person.sql) removes what hangs on it. Written at src/routes/rentABuddy.ts:6058, src/routes/rentABuddySpec.ts:300, 343, 2201. An agreed booking stops the deletion first (src/migrations/4402_account_deletion_owner_rules.sql:20-36), so nobody is left waiting.

## `buddy_services`

Goes already. One of the 312 undecided tables.

- **Holds:** Services a Buddy offers, with description and prices
- **Why:** What you offer is yours and goes with your account.
- **Who else notices:** Somebody who got the offer as a card in a chat sees that it is no longer there.
- **Shown by:** measured: gone with the Buddy's page. That stays so when the page is kept as an empty shell for somebody's booking: the separate change for the bookings (booking_records_without_person.sql) removes what hangs on it. Written at src/routes/rentABuddySpec.ts:122, 185, 209; staff approve or switch off at src/routes/rentABuddySpec.ts:225 and 242 and are not named. A card shared in a chat is looked up each time and then says that the offer is gone (src/services/telegraph/shareables.ts:1294). Owner's rule of 23 August 2026: own things go (src/lib/d6Classifications.ts:15).

## `creator_pilot_invitations`

Goes already.

- **Holds:** The invitation of a creator to a trial, with its dates.
- **Why:** The invitation was only for you. It goes with your account.
- **Shown by:** measured: gone. A trigger removes it as soon as the profile is anonymised (src/migrations/4085_creator_pilot_invitations.sql:18-32). Entered by hand. See MON-18.

## `creator_pilot_reviews`

Goes already.

- **Holds:** Results of the fraud and rules checks for a creator in the trial.
- **Why:** The result was only about your place in the trial. It goes with the invitation.
- **Who else notices:** The team loses the note that a check held somebody back. A new account needs a new invitation and new checks.
- **Shown by:** measured: gone with the invitation. Only the result and its dates, no notes (src/migrations/4091_creator_pilot_review_decisions.sql:9-18). Ruling R1; see MON-18.

## `discovery_booking_referral_approvals`

Goes already.

- **Holds:** Who may recommend which Buddy in a small trial, and until when.
- **Why:** The permission is for you alone. It ends with your account.
- **Who else notices:** When the Buddy leaves, the member who recommended them loses the permission.
- **Shown by:** measured: recipient_id gone, buddy_id gone. Entered by hand in the database, no request of the app writes it (src/migrations/4072_booking_referral_provenance.sql:6-8). Ruling 1.

## `discovery_booking_referral_attributions`

Goes already.

- **Holds:** Which member's recommendation led to a Buddy booking.
- **Why:** The trial pays nothing, and the note ends after 30 days anyway. It goes with your account.
- **Who else notices:** The member who recommended the Buddy loses the note when the booking goes with the traveller or the Buddy. No money depends on it.
- **Not certain:** If the trial is ever paid, the note becomes a record of money. Then ruling 6 applies, and it must not simply go with somebody else's account.
- **Shown by:** measured: recipient_id gone, approval_id gone, booking_id gone. Written by a trigger when a booking is made (src/migrations/4077_booking_referral_activity_expiry.sql:101). The migration says of the trial: "No earnings or settlements" (src/migrations/4072_booking_referral_provenance.sql:1). A job deletes entries after 30 days (src/lib/discoveryHistoryRetention.ts:25). Ruling 1.

## `discovery_booking_referral_links`

Goes already.

- **Holds:** Links to a recommended Buddy that a member of the trial passes on.
- **Why:** The link belongs to your permission in the trial and goes with it.
- **Who else notices:** Travellers who still have the link can no longer use it.
- **Shown by:** measured: approval_id gone, exposure_id gone. No column names a person, the row hangs on the permission of the member and on what was shown to them. Written by the database function issue_discovery_booking_links (src/migrations/4077_booking_referral_activity_expiry.sql:63), called at src/routes/rentABuddy.ts:9837. A job deletes entries after 30 days (src/lib/discoveryHistoryRetention.ts:25). Ruling 1.

## `discovery_booking_referral_taps`

Goes already.

- **Holds:** When the person tapped on a recommended Buddy.
- **Why:** It shows what you looked at. It goes with the account.
- **Shown by:** measured: traveler_id gone, link_id gone, package_id gone. Written by the database function record_booking_referral_tap (src/migrations/4077_booking_referral_activity_expiry.sql:82), called at src/routes/rentABuddy.ts:9861. A job deletes entries after 30 days (src/lib/discoveryHistoryRetention.ts:25). Ruling 1.

## `rab_inventory_requests`

Goes already.

- **Holds:** When, where and for what a traveller looked for a Buddy, with their wishes.
- **Why:** Your search belongs to you alone. It goes with the account.
- **Shown by:** measured: viewer_id gone, the key cascades (src/migrations/4201_rab_scoped_inventory.sql:12). Written at src/routes/rentABuddyMarketplace.ts:527 and src/migrations/4270_rab_flexible_times.sql:9. The wishes can include accessibility (src/services/rentBuddy/AppointmentMatcher.ts:10), and the meeting place is free text. Names no Buddy. Ruling R1.

## `rab_slot_watches`

Goes already.

- **Holds:** A reminder to tell a traveller when a Buddy is free at a certain time.
- **Why:** This is your own alert. Nobody else needs it.
- **Who else notices:** A traveller who waited for a free time with a Buddy who leaves. The alert ends without a message. That Buddy can no longer be booked anyway.
- **Shown by:** measured: viewer_id gone; buddy_id (attached) gone. Both keys cascade (src/migrations/4272_rab_exact_slot_alerts.sql:3-4). Written at src/migrations/4272_rab_exact_slot_alerts.sql:27, called from src/routes/rentABuddyMarketplace.ts:616. The notice made from it names no Buddy (src/migrations/4272_rab_exact_slot_alerts.sql:50-53). No other person in the row. If a Buddy's page stays as an empty shell for somebody else's booking, another traveller's alert for that page stays too. It then leads to nobody and never fires, because the search leaves out a page without a person (src/migrations/4202_rab_quote_consent.sql:449). Ruling R1.

## `rent_buddy_addons`

Goes already. One of the 312 undecided tables.

- **Holds:** Extras that a Buddy offers for a price.
- **Why:** Your offer belongs to you. It goes with your account.
- **Shown by:** measured: gone with the Buddy's page. Written at src/routes/rentABuddy.ts:6217 and src/routes/rentABuddyMarketplace.ts:1974. An extra that a booking names refuses to go today (rent_buddy_booking_addons_addon_id_fkey), so a step of its own would stop the deletion there, after the content is gone. No step is needed: when the Buddy is taken off the page, the separate change for the bookings lets go of the booked extras and removes what hangs on the page (buddy_page_lost_person). The booking carries its own copy of title and price (src/migrations/4412_rab_attach_booking_addons.sql:53). Decided under ruling R1 (MON-11). With booking_records_without_person.sql all extras go with the page, also when the page itself stays as an empty shell (buddy_page_lost_person). A booked one is taken off the booking first, which keeps its own title and price. So no step is needed.

## `rent_buddy_availability`

Goes already. One of the 312 undecided tables.

- **Holds:** A Buddy's calendar with free days, hours and private notes
- **Why:** Your calendar is yours and goes with your account. Bookings have a record of their own.
- **Shown by:** measured: gone with the Buddy's page. That stays so when the page is kept as an empty shell for somebody's booking: the separate change for the bookings (booking_records_without_person.sql) removes what hangs on it. Written at src/routes/rentABuddy.ts:5711, 6088 and src/routes/rentABuddySpec.ts:2159. The settings at src/routes/rentABuddyMarketplace.ts:1060 name a unique key that the table does not have, so they are never stored. Listed to go under the owner's rulings of 23 August 2026 (src/lib/d6Classifications.ts:55-62).

## `rent_buddy_match_preferences`

Goes already. One of the 312 undecided tables.

- **Holds:** What somebody wants in a Buddy: mood, language, budget, group size, safety wishes
- **Why:** These answers are only about you and go with your account.
- **Shown by:** measured: user_id gone. Written at src/routes/rentABuddyMarketplace.ts:362, read only for the person's own search (src/routes/rentABuddyMarketplace.ts:708). Owner's rule of 23 August 2026: own things go (src/lib/d6Classifications.ts:15).

## `rent_buddy_match_scores`

Goes already. One of the 312 undecided tables.

- **Holds:** How well a Buddy fits the wishes of one person, worked out for one hour
- **Why:** This is a short-lived calculation about you. Nobody else needs it.
- **Shown by:** measured: user_id gone; rows of others about a Buddy who leaves are gone too, with the Buddy's page. In real use the table stays empty: its only write (src/routes/rentABuddyMarketplace.ts:802) names a unique key that does not exist (baseline/20260819_baseline_structure.sql:19585 is an ordinary index), and the error is not looked at. A row would hold the wishes of the search (src/routes/rentABuddyMarketplace.ts:794-800). Nothing reads the table, and no job removes a row after its hour.

## `rent_buddy_offers`

Goes already. One of the 312 undecided tables.

- **Holds:** Offers that Buddies sent on a traveller's request, with price, place and message.
- **Why:** An offer is of no use once one of the two has left. What was accepted is copied into the booking.
- **Who else notices:** The other side of an open offer: it vanishes from their list.
- **Shown by:** measured: gone when the Buddy leaves and when the traveller who asked leaves. Written at src/routes/rentABuddyMarketplace.ts:1424. The accepted terms stand on the booking (src/routes/rentABuddy.ts:2421). No ruling of its own (MON-20), so ruling R1.

## `rent_buddy_package_stops`

Goes already. One of the 312 undecided tables.

- **Holds:** The stops of a Buddy's tour, with a hint where each one is
- **Why:** The stops belong to your tour and go with it.
- **Shown by:** measured: gone with the tour. No code and no database function writes the table; it is read at src/routes/rentABuddyMarketplace.ts:1782.

## `rent_buddy_saved`

Goes already. One of the 312 undecided tables.

- **Holds:** Buddies a person has saved, with a private note about each
- **Why:** Your saved list is only yours, so it goes with your account. If you are a Buddy, you also disappear from the lists of others.
- **Who else notices:** Whoever saved a Buddy loses the entry and their own note when that Buddy leaves. That is so today.
- **Shown by:** measured: user_id gone; rows of others about a Buddy who leaves are gone too, because they hang on the Buddy's page. That stays so when the page is kept as an empty shell for somebody's booking: the separate change for the bookings (booking_records_without_person.sql) removes what hangs on it. Written at src/routes/rentABuddy.ts:5769, src/routes/rentABuddyMarketplace.ts:2144, src/routes/rentABuddySpec.ts:1251. A database function only counts the rows (rb_sync_favorites_count). Owner's rule of 23 August 2026: a person's own things go (src/lib/d6Classifications.ts:15).

## `rent_buddy_training_checklist`

Goes already. One of the 312 undecided tables.

- **Holds:** Which safety rules an applicant has confirmed, and when
- **Why:** These confirmations are yours and go with your application.
- **Shown by:** measured: user_id gone, and gone with the application. Written at src/routes/rentABuddy.ts:8218. Set to go under the owner's rulings of 23 August 2026 (src/migrations/2138_profiles_fk_convergence_prep.sql:137).

## `rent_buddy_trip_shares`

Goes already.

- **Holds:** Which of their own trips a Buddy shows on the Buddy page
- **Why:** You chose to show the trip on your page. Without the page there is nothing to show.
- **Shown by:** measured: owner_id gone, and gone with the Buddy's page. Written only by a database function (src/migrations/4046_rent_buddy_host_trip_sharing.sql:45), which takes only the Buddy's own trips and tours. The trip itself is not touched.

## `rent_buddy_waitlist`

Goes already. One of the 312 undecided tables.

- **Holds:** Who waits for a Buddy in a city, with date, budget, place and notes
- **Why:** Your place on the list is only about you and goes with your account.
- **Shown by:** measured: user_id gone. Written at src/routes/rentABuddy.ts:5831, src/routes/rentABuddyMarketplace.ts:2273, 2322, src/routes/rentABuddyRollout.ts:1450. Staff see only counts per city (src/routes/rentABuddyMarketplace.ts:2662, src/routes/rentABuddyRollout.ts:849), and Buddies only from five people on (src/migrations/4223_rab_radar_and_staffing.sql:62-71).
