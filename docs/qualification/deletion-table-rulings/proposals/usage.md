# Records of use and suggestions

**Suggestion:** They go: what somebody was shown, searched for, tapped or opened, and their number in the suggestions of other people.

**Why:** Nobody else needs them. Today several of these lists keep the number of the account for ever.

138 tables: 72 go already, 51 would go, 10 would stay without the person, 5 would stay as they are. **Approved on 2026-12-24.**

[All groups](../proposals.md). Digest `7be1522a028dc4ca687f0d2f27a8c795f552f6ac43b14fd18c5f53e14a6bd983`.

Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.

## `compass_conversation_messages`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Questions to the assistant, its answers, and what it looked up for them.
- **Why:** Your own chats go with the account. In the chats of others, what the assistant had stored about you goes, also copies of your messages and memories. The words of those chats stay.
- **What is done:**
  1. `payload` is emptied where it has the person somewhere inside.
  2. `payload` is emptied where it names somewhere inside a row of `messages` whose `sender_id` is the person.
  3. `payload` is emptied where it names somewhere inside a row of `memories` whose `owner_id` is the person.
  4. Also right after the start of the deletion, before any content goes.
- **Who else notices:** The other traveller. The words of the answer stay. Its cards go, and an open proposal in the same answer can no longer be confirmed.
- **Not certain:** An answer can also name somebody in its text. No step can find that. These steps need nothing. But some lookups store only a handle or a name, sometimes with a rough area or a place (src/compass/CompassSocialEngine.ts:589, src/compass/CompassTools.ts:2073, :2345, src/compass/CompassStructuredContext.ts:206). No step can find those, and they stay in the chats of other people for good. To change that, what was looked up about other people must no longer be stored, because nobody reads it back, or a job has to empty old chats. The app continues a chat for six hours only (src/services/compass/CompassConversationService.ts:19).
- **Shown by:** measured: gone with the conversation. NOT measured: an answer given to somebody else stores what was looked up (src/routes/compass.ts:1574, :2253, :2330). For a trip crew that is the account, the name, the handle, a rough area and whether a Safe Return was running (src/compass/CompassTools.ts:1701-1709). A search in a chat stores the number of each message and a piece of its text (src/compass/TelegraphConversationTools.ts:611-614). A question about a shared memory stores its number, title and caption (src/compass/MemoryCompassTools.ts:305-308). These two carry no account, so the second and the third step look for the numbers of the messages and memories. They have to run before those are deleted (src/services/accountDeletion/AccountDeletionService.ts:1081, :1171). Nobody reads the stored lookups again. Only place cards, event cards and open proposals are read afterwards (src/compass/CompassTurnContext.ts:14, src/routes/compass.ts:2404). COM-1, CHA-1, rulings 1 and 3.

## `event_menu_source_terms`

Would stay without the person.

- **Holds:** Checked facts about an event for lists: safety, price, quality, and its host.
- **Why:** The facts are about the event and stay with it. That you were checked as its host goes.
- **What is done:** `reviewed_creator` is emptied, and `creator_review_revision` is emptied there.
- **Shown by:** measured: reviewed_creator left, because the column has no key to the profile; written by publish_menu_creator_review (src/migrations/4288_discovery_reviewed_creators.sql:31) after publish_event_menu (src/migrations/4261_event_menu_publication.sql:114). An empty host only means that nobody was checked. Goes with an event that goes. Rules 2 and 3, src/lib/deletion/leftoverIds.ts:89.

## `highlight_revocation_log`

Would stay without the person.

- **Holds:** Whether a highlight that was hidden or deleted was also removed everywhere else.
- **Why:** It shows that a removal was carried out. It stays without your name and gives only the number of a highlight that no longer exists.
- **What is done:** `actor_id` is emptied.
- **Shown by:** measured: actor_id unnamed; subject_id left, but this column holds the number of a highlight and not of a person (src/lib/memoryRevocationDeadLetter.ts:141, src/lib/deletion/leftoverIds.ts:57). The only writer is src/lib/memoryRevocationDeadLetter.ts:196; its one caller writes no person (:453), and nothing starts it today. The table was made to outlive the highlight (src/migrations/2724_highlight_revocation_log.sql:64). The step only says out loud what the key does anyway. Ruling 5: proof of a deletion names nobody.

## `place_cache_invalidation_queue`

Would stay without the person.

- **Holds:** Which places the server still has to work out again.
- **Why:** It is a list of tasks about places. There was never a name in it.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: the row stays, because it hangs on the place. No column for a person: locked_by is a random number of a running server (src/lib/places/placeCollectionsWorker.ts:43, :422). Written at src/lib/places/placeCollections.ts:251 and src/lib/places/placeCollectionsWorker.ts:962. It names nobody.

## `routes_api_daily_trip_usage`

Would stay without the person.

- **Holds:** How many route requests one trip used per day.
- **Why:** It is a count for a trip and names nobody.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: the row stays, because the trip stays. If the trip goes, it goes too. No column for a person. Written only by the database function routes_api_try_spend_scoped (src/migrations/3973_trip_routes_api_user_trip_shares.sql). It names nobody.

## `trail_member_exposures`

Would stay without the person.

- **Holds:** How often a Trail showed one of its entries on a day
- **Why:** It counts how often something was shown, not who saw it.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: somebody else's row that hangs on trails untouched; written at src/migrations/3487_trail_member_exposures.sql:93. It holds no viewer (line 21). The database does it: no column names a person, and the row goes with its Trail. Rows are meant to go after 30 days, and that job is switched off (src/migrations/4048_discovery_history_retention.sql:137).

## `trip_map_projection_applied`

Would stay without the person.

- **Holds:** Which changes of a trip the map has already used.
- **Why:** It holds numbers and names nobody. It goes when the trip goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** The database does it: no column names a person, and the row goes with the log entry it points at (measured: untouched while the trip stays). Written by trip_map_projection_drain and trip_map_projection_rebuild (src/migrations/2520_trip_map_projection_worker.sql:312, 383). Ruling TRI-1: a shared trip stays.

## `trip_map_projections`

Would stay without the person.

- **Holds:** A short version of a trip for the map: title, dates, counts.
- **Why:** It names nobody and is made again from the trip. It goes when the trip goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** The database does it: no column names a person, the stored body counts people without ids (trip_map_projection_body), and the row goes with its trip (measured: untouched while the trip stays). Written by trip_map_projection_drain and trip_map_projection_rebuild (src/migrations/2520_trip_map_projection_worker.sql:292, 368). Ruling TRI-1: a shared trip stays.

## `trip_nearby_epochs`

Would stay without the person.

- **Holds:** A random radio number for a trip, new every minute.
- **Why:** It names nobody. It belongs to the trip and is removed after a minute.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: trip_id untouched. The first measurement said gone, because it compared a time in two spellings; that is repaired. The row stays with the trip until a job removes it after a minute (src/lib/tripNearbyRetention.ts:12). Written by a function (src/migrations/4013_trip_nearby_checkpoints.sql:118), it holds no person. SAF-6. It names nobody.

## `trip_outbox`

Would stay without the person.

- **Holds:** Changes of a trip that other parts of the app still have to read.
- **Why:** It holds numbers and names nobody. It goes when the trip goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** The database does it: no column names a person, and the row goes with the log entry it points at (measured: untouched while the trip stays). Written by trip_kernel_execute (src/migrations/2420_trip_kernel_foundation.sql:431). Ruling TRI-1: a shared trip stays.

## `activity_events`

Would go. One of the 312 undecided tables.

- **Holds:** A log of what happened around a person, and who did it.
- **Why:** What you did is taken out of the log of others. The same already happens with notifications about you.
- **What is done:**
  1. The rows go where `actor_id` is the person.
  2. The rows go where `source_id` is the person.
  3. The rows go where `metadata` has the person somewhere inside.
- **Shown by:** measured: user_id gone; actor_id unnamed, but the kind, the source and free details stay. Written only at src/routes/notifications.ts:668. That route takes any source and any details (notifications.ts:655, 656), so both can hold the number of a person who is not named as the actor; two steps look there. Nothing calls the route (src/test/creatorActivitySafetyMultiplier.test.ts:305), and nothing reads the log any more (src/services/ranking/CreatorActivityScoreService.ts:174). Same treatment as step delete_notifications_actor (src/services/accountDeletion/AccountDeletionService.ts:1343).

## `compass_analytics_events`

Would go. One of the 312 undecided tables.

- **Holds:** Which cards of the assistant somebody saw or tapped, and where in the app.
- **Why:** Your own taps go with the account. So do the taps of others on a card that showed you.
- **What is done:** The rows go where `item_id` is the person.
- **Shown by:** measured: user_id gone. NOT measured: a card can show a person, and then item_id is that account (travel-buddy-standalone/src/components/compass/CompassPicksSection.tsx:43, :337, :576). Written at src/routes/compass.ts:3721, read nowhere. No job deletes by age. Ruling 1, no statement of its own (COM-9).

## `compass_eligibility_logs`

Would go. One of the 312 undecided tables.

- **Holds:** Whose post or profile did not qualify for somebody's suggestions, and why.
- **Why:** The entry says why something of yours was not suggested to somebody, for example because of your trust score. Nobody needs it once you are gone.
- **What is done:** The rows go where `author_id` is the person.
- **Shown by:** measured: viewer_id gone; author_id left, it has no key. Written at src/compass/CompassEligibilityEngine.ts:136, read nowhere. One of the reasons is a low trust score (:57). For a card that shows a person item_id is the same account, and such a card always carries it in author_id as well (src/compass/CompassItemHydrator.ts:162-164), so the one step finds both. No job deletes by age. Ruling 1, COM-7.

## `compass_feed_cache`

Would go. One of the 312 undecided tables.

- **Holds:** Ready-made pages of suggestions, kept for some minutes so that they load faster.
- **Why:** These are copies. Yours go with the account, and a copy made for somebody else goes if something of yours is in it. The app makes a new one.
- **What is done:**
  1. The rows go where `payload` has the person somewhere inside.
  2. The rows go where `payload` names somewhere inside a row of `notifications` whose `actor_id` is the person.
  3. The rows go where `payload` names somewhere inside a row of `events` whose `host_id` is the person.
  4. Also right after the start of the deletion, before any content goes.
- **Not certain:** Some notifications print a name and do not say whose it is, for example an alert about a Safe Return (src/services/safeReturn/SafeReturnNotificationService.ts:260, :357). No step finds a copy of those. A job that deletes pages after their end date would solve this for everybody.
- **Shown by:** measured: user_id gone. NOT measured: a page made for somebody else holds the text and the account of the author of a post, and the name and the account of a Buddy (src/compass/CompassItemHydrator.ts:121-127, src/compass/CompassFrontLoadEngine.ts:392, :497). Two things in it carry no account: the text of a notification, which can name whoever caused it (src/compass/CompassFrontLoadEngine.ts:434), and the title and words of an event (:485). So the second and the third step look for the numbers of those. Notifications are deleted early (src/services/accountDeletion/AccountDeletionService.ts:1343), so the steps have to run before that. Written at src/compass/CompassCacheEngine.ts:185. A page is valid for five minutes (:27), but no job deletes old ones. Only a change made by its reader does (:229). Ruling 1, no statement of its own (COM-9).

## `compass_feedback_events`

Would go. One of the 312 undecided tables.

- **Holds:** Each answer to a suggestion, with the preferences that changed because of it.
- **Why:** Your own answers go with the account. So do the answers of others to a card that showed you, and your place in their lists of hidden cards.
- **What is done:**
  1. The rows go where `item_id` is the person.
  2. The rows go where `item_id` leads to a row of `rent_buddy_profiles` whose `user_id` is the person.
  3. A number that leads to nobody takes the place of the person in `metadata` where it has the person somewhere inside.
  4. A number that leads to nobody takes the place of the person in `metadata` where it names somewhere inside a row of `rent_buddy_profiles` whose `user_id` is the person.
- **Shown by:** measured: user_id gone. NOT measured: a card can show a person, then item_id is the account (src/compass/CompassItemHydrator.ts:162). The Buddy cards of the directory send the number of the Buddy page instead (travel-buddy-standalone/src/components/BuddyCard.tsx:221, src/compass/CompassFeedbackEngine.ts:178). An answer also copies the whole list of cards that its author has hidden (src/compass/CompassFeedbackEngine.ts:156, :227, :348). Written at src/compass/CompassFeedbackEngine.ts:150, only counted at src/routes/adminCompass.ts:174. No job deletes by age, although the owner set 30 days for similar counters. Ruling 1, COM-2.

## `compass_memories`

Would go. One of the 312 undecided tables.

- **Holds:** What the assistant learned or was taught about a traveller, in short sentences.
- **Why:** What it learned about you goes with the account. A note that a member made for your circle stays theirs, without the link to you.
- **What is done:** A number that leads to nobody takes the place of the person in `circle_owner_id`.
- **Who else notices:** The member who wrote the note. It stays in their list. The assistant used it only inside that circle, so it is not used any more.
- **Not certain:** A note can name another person in its text. No step can find that.
- **Shown by:** measured: user_id gone, by a step of its own (src/services/accountDeletion/AccountDeletionService.ts:1223), and the deletion stops if that step fails (src/services/accountDeletion/accountFiles.ts:211); circle_owner_id left, it has no key. Written by compass_commit_memory (src/compass/CompassMemoryService.ts:261, src/migrations/4367_compass_memory_commit.sql:90). A note for a circle must name one (CHECK, src/migrations/20260724_compass_memories.sql:33). Emptying it would be refused, so a random number takes its place. COM-1, rulings 1 and 3. The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.

## `compass_outcome_events`

Would go. One of the 312 undecided tables.

- **Holds:** Whether somebody saved, visited or liked what the assistant had suggested.
- **Why:** What you did with suggestions goes with the account. What others did with a card that showed you goes too.
- **What is done:** The rows go where `item_id` is the person.
- **Shown by:** measured: user_id gone, and gone with the suggestion it belongs to. NOT measured: a card can show a person, then item_id is the account (src/compass/CompassItemHydrator.ts:162). Written at src/compass/CompassOutcomeEngine.ts:389. No job deletes by age, although the owner set 30 days for similar counters. Ruling 1, COM-2, COM-8.

## `compass_recent_context`

Would go. One of the 312 undecided tables.

- **Holds:** What somebody was doing in the last hours, the city, and cards put aside.
- **Why:** Yours goes with the account. If somebody put your card aside for now, a random number takes your place in their short list.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `signals` where it has the person somewhere inside.
  2. A number that leads to nobody takes the place of the person in `signals` where it names somewhere inside a row of `rent_buddy_profiles` whose `user_id` is the person.
- **Shown by:** measured: user_id gone. NOT measured: the list of cards put aside can hold the account of a person (src/compass/CompassFeedbackEngine.ts:328, src/compass/CompassItemHydrator.ts:162), or the number of a Buddy page when the card came from the directory (travel-buddy-standalone/src/components/BuddyCard.tsx:221, src/compass/CompassFeedbackEngine.ts:178). Written at src/compass/CompassFeedbackEngine.ts:330 and src/routes/compass.ts:3467. One row per person, valid for four hours. No job deletes it afterwards, the next use writes over it. Ruling 1, no statement of its own (COM-9). The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.

## `compass_recommendation_scores`

Would go. One of the 312 undecided tables.

- **Holds:** How well each suggestion fitted somebody, in points.
- **Why:** The points of your own suggestions go with the account. So do the points of others for a card that showed you.
- **What is done:** The rows go where `item_id` is the person.
- **Shown by:** measured: viewer_id gone. NOT measured: a card can show a person, then item_id is the account (src/compass/CompassItemHydrator.ts:162). Written at src/compass/CompassScoringEngine.ts:502 for every card, read nowhere. It was to be emptied after seven days (src/migrations/0052_compass_pipeline_logs.sql:84), and no job does that. COM-5, ruling 1.

## `compass_safety_filter_logs`

Would go. One of the 312 undecided tables.

- **Holds:** What the assistant did not show to somebody, who it came from, and why.
- **Why:** The entry says why something of yours was not shown to somebody, for example because one of you had blocked the other. Nobody needs it once you are gone.
- **What is done:**
  1. The rows go where `author_id` is the person.
  2. The rows go where `author_id` leads to a row of `rent_buddy_profiles` whose `user_id` is the person.
- **Shown by:** measured: viewer_id gone; author_id left, it has no key. Written at src/compass/CompassSafetyFilter.ts:175. The reasons include who blocked or muted whom (:58, :63, :161). A card that shows a person carries the account in author_id as well (src/compass/CompassItemHydrator.ts:162-164, src/compass/CompassFallbackFeedBuilder.ts:646-650), so item_id needs no step of its own. A chat carries the account of the other person (src/compass/CompassFallbackFeedBuilder.ts:465). A booking in the safe list carries the number of the Buddy page instead (src/compass/CompassFallbackFeedBuilder.ts:411), so the second step looks for that one. Only staff read it, as a count and a list (src/routes/adminCompass.ts:141, :962). No job deletes by age. Ruling 1, COM-7.

## `compass_served_recommendations`

Would go. One of the 312 undecided tables.

- **Holds:** Which suggestions somebody was shown, when, and for which reasons.
- **Why:** What was suggested to you goes with the account. So do the entries that say that you were suggested to somebody.
- **What is done:** The rows go where `item_id` is the person.
- **Shown by:** measured: user_id gone. NOT measured: a card can show a person, then item_id is the account (src/compass/CompassItemHydrator.ts:162), and recommendation_id in the same row holds it in readable form (src/compass/CompassExplanationEngine.ts:285). Written at src/routes/compass.ts:367, :2240 and :2317. What somebody did with such a suggestion goes along by its key. No job deletes by age. COM-8, DIS-4, ruling 1.

## `compass_user_preferences`

Would go. One of the 312 undecided tables.

- **Holds:** What somebody likes, what the assistant learned from it, and which cards they hid.
- **Why:** Yours go with the account. If somebody else hid your card, you are taken off their list.
- **What is done:**
  1. The person is taken out of `ignored_item_ids`.
  2. What leads to the person is taken out of `ignored_item_ids` where it leads to a row of `rent_buddy_profiles` whose `user_id` is the person.
- **Shown by:** measured: user_id gone, by a step of its own (src/services/accountDeletion/AccountDeletionService.ts:1225) and by its key. NOT measured: ignored_item_ids of others holds the account of a person whose card they hid (src/compass/CompassFeedbackEngine.ts:227, :348, :366; src/compass/CompassItemHydrator.ts:162). The Buddy cards of the directory put the number of the Buddy page into the same list (travel-buddy-standalone/src/components/BuddyCard.tsx:221, src/compass/CompassFeedbackEngine.ts:178), so the second step takes that one out. Written at src/compass/CompassFeedbackEngine.ts:132 and src/routes/compass.ts:2763. Ruling 1, COM-1. The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.

## `content_distribution_stats`

Would go. One of the 312 undecided tables.

- **Holds:** How often each post, place or person was shown in suggestions.
- **Why:** The counter about you goes. Counters about posts and places are only numbers and stay without a name.
- **What is done:**
  1. The rows go where `item_id` is the person.
  2. The rows go where `item_id` leads to a row of `rent_buddy_profiles` whose `user_id` is the person.
- **Shown by:** measured: creator_id is emptied by its key, and today's writers leave it empty anyway. NOT measured: item_id is the account when the assistant showed a traveller (src/routes/compass.ts:4561, src/lib/rankLog.ts:298) or a search showed a person (src/routes/discoverySearch.ts:260, src/lib/discoveryServeLog.ts:466), and the number of the Buddy page when the assistant showed a Buddy (src/routes/compass.ts:4123, :4145). Written by increment_distribution_stats, called at src/services/ranking/DiscoveryRankingService.ts:1454, numbers only. No job deletes by age. Ruling 1 for the counter about a person, R5 for the plain numbers; no statement of its own (DIS-12).

## `event_menu_contexts`

Would go.

- **Holds:** What they looked for in a list of events: city, time, budget, interests.
- **Why:** It is your own search. Nobody else sees it.
- **What is done:** The rows go where `viewer` is the person.
- **Who else notices:** If this person had asked the group of a trip about an event, that question goes, with the answers of the others.
- **Shown by:** measured: viewer gone. seen_ids and hidden_ids were left only because the made-up row had a person in them. They hold events: seen_ids is always written empty now (src/migrations/4263_event_menu_legacy_evidence.sql:159), hidden_ids comes with the search itself (src/migrations/4261_event_menu_publication.sql:108, src/lib/masterRanking/publish.ts:27), and src/lib/deletion/leftoverIds.ts:51 says the same. The key to the profile already removes the rows. The step does the same a little earlier, because the two lists cannot be measured as gone. Rule 1.

## `event_menu_legacy_actions`

Would go.

- **Holds:** What they did with an event in a list: seen, saved, added, hidden.
- **Why:** It is what you did with a list you were shown. It goes with that list.
- **What is done:** The rows go where `response` leads to a row of `event_menu_legacy_responses` whose `viewer` is the person.
- **Shown by:** measured: response gone, so the rows go with the list. owner_item was left only because the made-up row had a person in it: it holds the plan item an event became (src/migrations/4263_event_menu_legacy_evidence.sql:27, src/lib/deletion/leftoverIds.ts:52). Written by event_menu_legacy_action (src/migrations/4336_event_menu_audience.sql:104). The step does the same as the key a little earlier. Rule 1.

## `event_menu_legacy_responses`

Would go.

- **Holds:** Which events they were shown in a list, and who hosts each of them.
- **Why:** What you were shown goes with you. Your number as a host has to go from the lists of other people as well.
- **What is done:**
  1. The rows go where `viewer` is the person.
  2. A number that leads to nobody takes the place of the person in `source_bindings` where it has the person somewhere inside.
- **Not certain:** An answer ends after five minutes (src/migrations/4336_event_menu_audience.sql:65), but nothing ever deletes one, so they pile up. The count looks back seven days (src/migrations/4341_event_menu_qualified_signals.sql:54). A job that deletes older ones would be better than any step.
- **Shown by:** measured: viewer gone. The measurement cannot see the rest: each row also stores the host of every event in it, inside the details (source_bindings: number of the event, then host, version, audience and revision; src/migrations/4336_event_menu_audience.sql:11, 67). So the number of a host who left stays in the rows of everybody who was shown the event. The second step puts another number there. The others lose nothing by it: an event without its host is in no such list any more (4336:15). Not in src/lib/deletion/leftoverIds.ts. Rule 1.

## `event_trips_group_reviews`

Would go.

- **Holds:** A checked plan for a group and one event, with calendars and budgets.
- **Why:** It holds your calendar, budget and needs for one suggestion. Without you the group has to ask again anyway.
- **What is done:** The rows go where `scenario` has the person somewhere inside.
- **Who else notices:** The others on the trip lose this suggestion and can ask again.
- **Shown by:** measured: candidate is an event or place and no person. The people stand inside the scenario with id, budget, commitments and requirements, written by publish_trip_group_review (src/migrations/4267_trips_group_review_owners.sql:164). It goes with the person who opened it, and the trigger retire_member_group_reviews removes it when a membership ends (4267, line 281). The step makes sure. Ruling EVE-5.

## `input_outcome_counters`

Would go.

- **Holds:** How often somebody picked a certain place, person or Buddy in a search.
- **Why:** Whom somebody picked in a search is a trace of you in the lists of other people. It goes with your account.
- **What is done:**
  1. The rows go where `entity_id` is the person, only where `entity_type` is `user` or `buddy`.
  2. The rows go where `entity_id` leads to a row of `rent_buddy_profiles` whose `user_id` is the person, only where `entity_type` is `buddy`.
- **Shown by:** NOT measured, because entity_id does not say person: for the kinds user and buddy it is the person or the Buddy page that was picked (src/routes/inputAssistance.ts:809, src/lib/inputAssistance/entityMap.ts:61-62, src/migrations/4029_input_outcome_consent_fence.sql). It is the same answer as for input_selection_history. The rows of the person who searched go with their account.

## `input_selection_history`

Would go.

- **Holds:** Which places or people somebody picked in a search, with the name shown then.
- **Why:** Your own picks go with the account. If somebody else picked you, that entry goes too, because it holds your name.
- **What is done:** The rows go where `entity_id` is the person.
- **Who else notices:** Whoever picked this person. The entry only moved them up in that searcher's own list, where they can no longer appear.
- **Shown by:** measured: user_id gone; entity_id left. For a person it is the account (src/lib/inputAssistance/socialIdentity.ts:258), and label keeps the name that was shown. Written by input_record_selection, called at src/lib/inputAssistance/personalization.ts:520. No job deletes by age. Rulings 1 and 3.

## `map_telemetry_drops`

Would go.

- **Holds:** How many records of map use were lost on the way.
- **Why:** It only counts lost records of your own use of the map. It goes with the account.
- **What is done:** The rows go where `viewer_id` is the person.
- **Shown by:** measured: viewer_id left, it has no key; written at src/routes/mapTelemetry.ts:288, numbers only. 30 days, the job is on (src/lib/intelRetentionScheduler.ts:155). Ruling 1, LOC-7.

## `map_telemetry_events`

Would go.

- **Holds:** What the person tapped on the map, in which order and when.
- **Why:** It only says how you used the map. It would be deleted after 30 days anyway, and it goes with the account.
- **What is done:** The rows go where `viewer_id` is the person.
- **Shown by:** measured: viewer_id left, it has no key; written at src/routes/mapTelemetry.ts:300. The route and a rule of the table refuse coordinates, names and ids of others (src/routes/mapTelemetry.ts:80-89). 30 days: src/migrations/3701_map_telemetry_retention_30_days.sql:64, the job is on. Ruling 1, LOC-7.

## `media_ranking_snapshots`

Would go. One of the 312 undecided tables.

- **Holds:** What somebody was shown in the video feed, in which order and why.
- **Why:** It is a record of what you were shown. Nobody else needs it.
- **What is done:** The rows go where `viewer_id` is the person.
- **Shown by:** measured: viewer_id left, it has no key. Written at src/services/ranking/MediaFeedRankingService.ts:627; the reasons are fixed words. The owner's rulings as applied say erase, because the order of views shows one person even without the id (DIS-4, src/lib/d6Classifications.ts:104); src/lib/deletion/leftoverIds.ts:67 proposes the same. No job limits the age of the rows.

## `memory_command_audit`

Would go.

- **Holds:** Which change of a memory was asked for, when, and whether it was refused.
- **Why:** The log of what you did with your memories goes. A refused attempt to change something that belongs to somebody else stays, with a random number in your place, because it protects that person.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `actor_user_id`, and `idempotency_key` is emptied there, only where `reason` is `MEMORY_AUTH_NOT_OWNER` or `MEMORY_AUTH_NOT_PARTICIPANT` or `MEMORY_AUTH_NOT_MODERATOR` or `MEMORY_AUTH_BLOCKED` or `HIGHLIGHT_AUTH_NOT_OWNER`.
  2. The rows go where `actor_user_id` is the person.
  3. The rows go where `policy_owner_id` is the person.
- **Who else notices:** The person whose memory or highlight it was: the trace of the attempt stays.
- **Not certain:** The earlier list proposes to keep the whole log with the name, because it holds no content (src/lib/deletion/leftoverIds.ts:152). Every line names the person, so that line has to be corrected. If the refused attempts are not needed either, the first step can be left out, and then everything goes.
- **Shown by:** measured: actor_user_id left, policy_owner_id left, both without a key. Written only by the command functions (src/migrations/3913_memory_kernel_tag_block_gate.sql:584, src/migrations/3993_owner_resurfacing_policy.sql:218). It holds numbers, the kind of change and a reason code, no text, and no code reads it. Its purpose is written down: after an incident it has to show who tried to do what to a memory (src/migrations/2710_memory_command_kernel_tables.sql:112). That reason covers only attempts on things of other people. Such attempts are logged: somebody who asks for a change of a highlight of another person is refused by the database (src/routes/highlights.ts:1741, src/migrations/3001_highlight_kernel_admits_unhide.sql:198, src/lib/memoryCommandBus.ts:864), and so is somebody who agrees to a tag although one of the two has blocked the other (src/migrations/3913_memory_kernel_tag_block_gate.sql:513). So the first step puts a random number there and empties the number of the request, which the device of the person chose. The other steps remove every line that still names the person. The order matters. Ruling 4 and GEN-2 for the attempts, GEN-1 for the rest.

## `memory_command_receipts`

Would go.

- **Holds:** The answer to each change of a memory, so that nothing is done twice.
- **Why:** Your own receipts go. If somebody else's receipt lists you, for example among those who may see a memory, a random number takes your place.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `result_json` where it has the person somewhere inside.
  2. A number that leads to nobody takes the place of the person in `policy_intent` where it has the person somewhere inside.
- **Not certain:** An old receipt that belongs to no memory and no highlight would refuse the change, because that rule was never checked against old rows (src/migrations/3993_owner_resurfacing_policy.sql:27), and the deletion would stop there. No version of the functions in this repository ever wrote one, so this is only a precaution: a count in production before the approval settles it.
- **Shown by:** measured: actor_user_id, policy_owner_id, memory_id, highlight_id and event_id gone. Not measured: receipts of other owners hold the person inside result_json (the lists of who may and may not see a memory: src/routes/memories.ts:2028 with the columns at :894; and the person they hid) and inside policy_intent (src/migrations/3993_owner_resurfacing_policy.sql:216). Written by the command functions (src/migrations/3913_memory_kernel_tag_block_gate.sql:579). The key of a request is random or names a thing such as a message or a story, never a person (travel-buddy-standalone/src/services/memories.ts:85). No trigger refuses the change, and no job limits the age of the receipts. The person's own receipts go with the account: the database does it. The steps are about receipts of others. Ruling 1, GEN-2 for the random number.

## `memory_domain_events`

Would go.

- **Holds:** The log of changes to memories and highlights: numbers and kinds of change, no text.
- **Why:** Your own log goes with your memories. In the log of other people's memories the lines about you go, for example that you agreed to a tag.
- **What is done:**
  1. The rows go where `actor_user_id` is the person.
  2. The rows go where `payload_json` has the person somewhere inside.
- **Who else notices:** Owners of other memories lose single lines of a log that the app does not show, for example the first line of a memory in which they tagged this person.
- **Not certain:** With such a line two things of the owner go as well, by their keys: the receipt for that one change, and the note to the job that rebuilds copies, if it still waits. If the same request came again, it would be carried out twice, and a copy that was not rebuilt yet waits for the next change. The app uses the number of a request again for 90 seconds only (travel-buddy-standalone/src/services/memories.ts:69), so this should not happen in practice. The other way is a door in the trigger that lets a declared deletion take the number of the person out of the line. That needs a migration.
- **Shown by:** measured: policy_owner_id, memory_id and highlight_id gone; actor_user_id left. The actor is not always the owner: a tagged person who agrees or declines writes into the log of somebody else's memory (src/routes/memories.ts:2512, src/migrations/3913_memory_kernel_tag_block_gate.sql:532). Not measured: payload_json of other owners names the people they tagged (src/migrations/3913_memory_kernel_tag_block_gate.sql:557, :562) and a person they hid (src/migrations/3993_owner_resurfacing_policy.sql:213). The table refuses an UPDATE (src/migrations/2710_memory_command_kernel_tables.sql:186) and allows a DELETE, so the lines go. src/lib/deletion/leftoverIds.ts:37 says "gone", which is only true for the person's own memories. Two things read the log: the job that rebuilds copies (src/lib/memoryOutbox.ts:314), and the making of a snapshot, which only takes the running number (src/migrations/3990_memory_snapshots.sql:163). Neither needs an old line. Ruling 1.

## `memory_events`

Would go.

- **Holds:** The list of events the assistant remembers from, such as a visit or a follow.
- **Why:** When somebody followed you, your account number stands in their list. That entry goes with your account.
- **What is done:** The rows go where `subject_id` is the person, only where `subject_type` is `user`.
- **Shown by:** NOT measured, because src/lib/deletion/leftoverIds.ts said that subject_id holds no person. That is wrong: a follow is stored with subject_type user and the account of the person who is followed (src/migrations/2963_memory_projector_place_lane_union.sql:142-146). The table refuses an UPDATE, a DELETE is free. The person's own rows go with the account.

## `memory_feedback`

Would go.

- **Holds:** That somebody hid or corrected something the assistant remembers.
- **Why:** Where the assistant remembered that somebody follows you, and they hid it, that note goes too.
- **What is done:** The rows go where `subject_id` is the person, only where `subject_type` is `user`.
- **Who else notices:** Whoever hid such a note no longer needs it, because the note itself is gone.
- **Shown by:** NOT measured, because src/lib/deletion/leftoverIds.ts said that subject_id holds no person. That is wrong: for the sentence "Follows <name>" it is the account of the person who is followed (src/routes/compass.ts:3003-3013, 3177-3178, 3237-3238, src/migrations/2963_memory_projector_place_lane_union.sql:150-160). The person's own rows go with the account.

## `memory_projections`

Would go.

- **Holds:** What the assistant remembers about somebody, in short sentences.
- **Why:** Your followers have a sentence there such as "Follows" with your name. It goes with your account.
- **What is done:**
  1. The rows go where `subject_id` is the person, only where `subject_type` is `user`.
  2. After `memory_feedback`.
- **Who else notices:** The followers lose one sentence, about somebody who is gone.
- **Shown by:** NOT measured, because src/lib/deletion/leftoverIds.ts said that subject_id holds no person. That is wrong: for each follow the sentence "Follows <name or handle>" is stored with subject_type user and the account of the person who is followed (src/migrations/2963_memory_projector_place_lane_union.sql:150-160). When the follow goes, the next run only marks the row, and the text stays. The person's own rows go with the account.

## `notification_dispatch_pending`

Would go.

- **Holds:** Notices that still have to be sent, to whom and from whom.
- **Why:** A notice to you or from you that is still waiting has no purpose once you are gone.
- **What is done:**
  1. The rows go where `recipient_id` is the person.
  2. The rows go where `sender_id` is the person.
- **Shown by:** measured: recipient_id left, sender_id left, neither has a key; notification_id gone. In the app nearly all of them go with their notice: it is for the same recipient (src/services/notifications/NotificationDispatch.ts:173), and the deletion removes the notices to and about the person (src/services/accountDeletion/AccountDeletionService.ts:1342-1343). Written at src/migrations/4362_notification_atomic_delivery.sql:176 and deleted as soon as the notice was sent (src/services/notifications/NotificationDispatch.ts:73). The steps take what may be left. NOT-1, src/lib/deletion/leftoverIds.ts:84.

## `passport_telemetry_events`

Would go.

- **Holds:** What people did with a passport, and whose passport was opened, followed or shared.
- **Why:** Records of how you used the app only concern you. Where others opened your passport, your number goes with the record.
- **What is done:** The rows go where `payload` has the person somewhere inside.
- **Not certain:** An app that is still open can send an event with the number after the deletion. media_events has a guard against that, this table has none.
- **Shown by:** NOT measured, because no column names a person: payload holds actor_id, and in events from the app subject_id is the person whose passport it was. Written at src/lib/passportTelemetry.ts:223, src/routes/passport.ts:1848 and src/services/passport/StampAwardEngine.ts:780. No step of the deletion touches it. expires_at says 90 days, and no job acts on it. passport_telemetry_enabled is on in src/lib/capability/snapshots/20261114-post-4033-production-schema.json. DIS-1 asks for 30 days for raw records of use.

## `post_bucket_ledger`

Would go. One of the 312 undecided tables.

- **Holds:** Under which place and topic a post was counted.
- **Why:** It belongs to your post and goes with it, also when an empty remainder of the post has to stay for the replies of others.
- **What is done:**
  1. The rows go where `post_id` leads to a row of `posts` whose `author_id` is the person.
  2. Also right after the start of the deletion, before any content goes.
- **Shown by:** measured: post_id gone when the post is deleted. Not measured: when others replied to the post or reported it (src/migrations/4378_account_post_progress.sql:26), an empty remainder stays, and this entry still gives its place, because tombstone_post does not touch this table (src/migrations/2141_post_tombstones.sql:88). The step finds the entries through the posts of the person. So it has to run at the start of the deletion, while the posts still name their author ("first"). Written at src/lib/places/bucketClassifier.ts:188. It names no person. How many posts a place has stays as a plain number, today as well (src/migrations/2048_place_coverage_buckets.sql:55). Ruling 3 (as small as possible), POS-1.

## `profile_views`

Would go. One of the 312 undecided tables.

- **Holds:** Who looked at whose profile, and when.
- **Why:** That you looked at a profile only concerns you. It goes, and so do the visits to your own profile.
- **What is done:** The rows go where `viewer_id` is the person.
- **Who else notices:** Whoever was visited: their number of visits gets smaller. That happens today as well, as soon as the name is taken off.
- **Shown by:** measured: target_id gone; viewer_id unnamed, so the row stays although nobody can use it: the counts and the list of visitors both leave out a visit without a visitor (src/routes/profile.ts:232, :237, :316). Written at src/routes/passport.ts:289. No job removes old visits. No source names the table (DIS-12). Ruling 1.

## `push_retry_queue`

Would go. One of the 312 undecided tables.

- **Holds:** Push messages that could not be sent at once, with their text.
- **Why:** What was to be sent to you goes with the account. A text that names you and was sent to somebody else should go as well.
- **What is done:**
  1. The rows go where `notification_id` leads to a row of `notifications` whose `actor_id` is the person.
  2. The rows go where `payload` names somewhere inside a row of `notifications` whose `actor_id` is the person.
  3. A number that leads to nobody takes the place of the person in `payload` where it has the person somewhere inside.
  4. Also right after the start of the deletion, before any content goes.
- **Who else notices:** Somebody who was about to be told something about this person: a push that is still waiting is not sent any more. The notice itself goes too.
- **Not certain:** After how many days finished rows go is for the owner. Until that clean-up runs, a push keeps the name when its notice does not say whose account it is about, above all the alert that somebody missed a Safe Return check-in (src/services/safeReturn/SafeReturnNotificationService.ts:260).
- **Shown by:** measured: user_id gone, so the person's own rows go. In the rows of others only the link to the notice is emptied (notification_id unnamed), and the text stays. It names this person, for example as the writer of a chat message or a comment, and for a comment it also holds the beginning of what they wrote (src/lib/pushRetryQueue.ts:702, src/services/notifications/NotificationRouter.ts:427, src/services/notifications/NotificationTemplateService.ts:231, :465). The deletion removes the notices about the person before the ordinary steps run (src/services/accountDeletion/AccountDeletionService.ts:1343), so these steps also run first. They find the rows by their link to such a notice, and by its number in the details, because a row can be stored before its notice (src/lib/pushRetryQueue.ts:791, :794). An administrator who wrote a notice by hand stands in the details with the number of the account (src/routes/notifications.ts:737, src/services/notifications/NotificationRouter.ts:291); the last step puts a random number there. Finished rows are never deleted, only a claim that is no longer needed (src/lib/pushRetryQueue.ts:849). No job removes them after some days, and only that would reach pushes without a stored notice, which hold names too (src/routes/trips.ts:1418, src/routes/memories.ts:428). NOT-1 names no ruling; ruling 1.

## `rank_event_outcome_receipts`

Would go.

- **Holds:** Notes that a tap was already counted, so that it counts only once.
- **Why:** Yours go with the account. So do the ones about a card that showed you.
- **What is done:** The rows go where `item_id` is the person.
- **Shown by:** measured: user_id gone. NOT measured: a trigger copies item_id from the log of what was shown (src/migrations/3420_rank_events_outcome_receipts.sql:155), and there it is the account when a person was shown (src/lib/rankLog.ts:419, src/routes/discoverySearch.ts:260). Taps on suggestions of the assistant are not accepted here (src/routes/rankEvents.ts:234), so the number of a Buddy page cannot stand in this table. No job deletes by age. Ruling 1.

## `rank_events`

Would go. One of the 312 undecided tables.

- **Holds:** What somebody was shown in the app, in which order, and what they tapped.
- **Why:** What you were shown and what you did goes with the account. So do the entries that say that you were shown to somebody.
- **What is done:**
  1. The rows go where `item_id` is the person.
  2. The rows go where `item_id` leads to a row of `rent_buddy_profiles` whose `user_id` is the person.
- **Who else notices:** A creator whose earning rests on a view by this person. The earning stays, but the view behind it can no longer be shown (DIS-2). If this person is a Buddy, links to them that others passed on in a trial stop working.
- **Shown by:** measured: user_id gone. NOT measured: for a person item_id is the account: Buddies on Pulse (src/routes/pulse.ts:697, :1882, src/lib/rankLog.ts:419), travellers the assistant suggested (src/routes/compass.ts:4524, :4561), and everybody a search showed (src/routes/discoverySearch.ts:260, :549, src/routes/mapSearch.ts:289). Buddies the assistant suggested are written down with the number of the Buddy page instead (src/routes/compass.ts:4123, :4145), so the second step looks for that one. Written at src/lib/rankLog.ts:142, :288 and :557, src/routes/mediaFeed.ts:2012, src/lib/discoveryServeLog.ts:444, src/services/ranking/DiscoveryRankingService.ts:800, src/routes/rankEvents.ts:1021 and by admit_discovery_dwell. The stored details are points and coarse words, never an account. The owner set 30 days for such rows, and no job deletes them yet (DIS-1, DIS-2). Ruling 1.

## `ranking_debug_samples`

Would go. One of the 312 undecided tables.

- **Holds:** Samples that show staff why something was suggested to somebody.
- **Why:** They show what you were shown and in which visit. They go at once, and so do samples in which you were the card.
- **What is done:**
  1. The rows go where `viewer_id` is the person.
  2. The rows go where `item_id` is the person.
- **Shown by:** measured: viewer_id is only emptied by its key, while the visit, the item and the points stay. Newer samples go with the list of travellers they belong to. NOT measured: item_id and content_id are the account when a Buddy was shown (src/routes/pulse.ts:697, :753). Written at src/services/ranking/DiscoveryRankingService.ts:840. Samples since migration 4054 hold no item, only a fingerprint made of the item and the visit (src/migrations/4054_discovery_ranking_debug_incidents.sql:104). No step can find a card in that, and it goes after seven days. A job deletes all samples after seven days (:151). Before 4054, which the record of production does not list, that job is switched off (src/migrations/3922_ranking_debug_samples_purge_flag.sql:2). Ruling 1, R5 (an emptied id alone makes nothing anonymous), DIS-4, DIS-6.

## `recommendations`

Would go.

- **Holds:** What one search or list in Discovery showed, and to whom.
- **Why:** What was shown to you goes with the account. Where your profile was shown to others, a random number takes its place.
- **What is done:** A number that leads to nobody takes the place of the person in `item_ids`.
- **Not certain:** The 30 days are the owner's rule for the test phase (src/migrations/3501_discovery_recommendations_retention.sql:14). For later they are only the proposed period, until a lawyer has confirmed it (DIS-1).
- **Shown by:** measured: user_id gone. Not measured, read in the code: a search writes down the travellers and Buddies it showed by the number of their account (src/routes/discoverySearch.ts:260 and :549, src/routes/mapSearch.ts:289, the number itself at src/lib/inputAssistance/searchCandidates.ts:655 and src/lib/mapTravelers.ts:379). So the number stays in rows of other people. Only somebody with an account can search (src/routes/discoverySearch.ts:109 and :409, src/routes/mapSearch.ts:146), so rows of visitors without one name nobody. It is replaced and not taken out, because a rule compares the length of the list with a count (src/migrations/3376_discovery_recommendations_per_request.sql:140). Written by the database function record_discovery_serve_request, called at src/lib/discoveryServeLog.ts:707. A job deletes every row after 30 days (src/lib/discoveryServeLogRetentionScheduler.ts:50). Ruling 1, DIS-1. The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.

## `roam_delivery_jobs`

Would go.

- **Holds:** That a last-minute offer of a place was sent to one person
- **Why:** The offer was only for you.
- **What is done:** The rows go where `viewer` is the person.
- **Shown by:** measured: somebody else's row that hangs on roam_assisted_offers gone, viewer left. In practice the row goes already: it is always written for the person who got the offer (src/migrations/4236_roam_assisted_offers.sql:198, src/migrations/4390_roam_last_call.sql:71), and the offer goes with that person. The made-up row belonged to an offer to somebody else. The step only makes sure.

## `roam_media_search_slates`

Would go.

- **Holds:** Search results prepared for one person, and which account prepared them
- **Why:** Search results that were prepared for you go with your account. Results that your account prepared for others can no longer be opened, so they go too.
- **What is done:** The rows go where `publisher` is the person.
- **Who else notices:** People for whom the account prepared results see none until another account prepares new ones.
- **Shown by:** measured: publisher left, viewer gone; written at src/migrations/4255_roam_publisher_freshness.sql:54. Opening a result needs a valid permission of the account that prepared it (line 60). That permission goes with the account, so a name taken off would leave a row that serves nobody.

## `stamp_reconciliation_log`

Would go.

- **Holds:** Stamps for which no picture was found, for the team to look at.
- **Why:** An entry about your stamp has no use once the stamp is gone.
- **What is done:** The rows go where `source_id` leads to a row of `user_stamps` whose `user_id` is the person, only where `source_table` is `user_stamps`.
- **Not certain:** Without the step an entry stays with a number that leads nowhere. That would do no harm either.
- **Shown by:** measured: catalog_id untouched, no column for a person. source_id is the number of somebody's stamp when source_table says so (src/lib/stamps/reconcileStampCatalog.ts:401, :438). The stamps are still there when the step runs, so the entries can be found through their owner. The other entries give a city or a run and no person (:56, :299). Ruling 1.

## `story_purge_queue`

Would go.

- **Holds:** Files of old stories that still have to be deleted.
- **Why:** It is a list of story files that wait to be deleted. Your files are deleted with the account, so your entries go too.
- **What is done:** The rows go where `owner_id` is the person.
- **Shown by:** measured: owner_id left, it has no key. Written at src/services/stories/storyRetention.ts:471, taken out at :787 once file and story are gone. The address of the file contains the person's id as well. The story itself is only deleted after its file is settled (:765), so while a file waits, the deletion finds it through the story (src/services/accountDeletion/AccountDeletionService.ts:777), and it keeps the names of files it could not confirm in a list of its own. A file that the person still uses elsewhere keeps its entry after the story is gone (:803); the row that uses it names it, and it lies in the person's own folder, which the deletion clears (src/services/accountDeletion/ownFolders.ts). This entry is not the last trace of a file. src/migrations/2998_story_retention.sql:172 says that the deletion removes these entries, and no step does. src/lib/deletion/leftoverIds.ts:87. POS-8.

## `telegraph_chat_suggestions`

Would go. One of the 312 undecided tables.

- **Holds:** Suggestions the person got in a chat, such as a place or a meetup.
- **Why:** They were made for you alone, from your own messages. They go with the account.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: user_id gone; circle_id unnamed: a suggestion that somebody else got in the chat of this person's circle only loses the link to the circle, and nothing else in it leads to them. Written at src/routes/telegraphChat.ts:244, only from a message of the reader (:186), with fixed sentences and the name of a city (src/services/telegraphChatSuggestions.ts:351). source_message_id is never filled. So no step is needed. No source names the table (CHA-7). Ruling 1. The database does it.

## `trip_command_receipts`

Would go.

- **Holds:** That a change of a trip was carried out, with its result.
- **Why:** It only stops the same change from happening twice. Nobody but you could repeat your change.
- **What is done:**
  1. The rows go where `actor_user_id` is the person.
  2. A number that leads to nobody takes the place of the person in `result_json` where it has the person somewhere inside.
- **Who else notices:** An open Trail request on the same trip may have to be looked at again.
- **Not certain:** A receipt of somebody else's change holds the whole row that was changed, so it can still contain a text or the booking code of a flight of this person. Nothing deletes old receipts today. A short period for all of them, such as 30 days, would be cleaner.
- **Shown by:** measured: actor_user_id left. Written by trip_kernel_execute (src/migrations/2420_trip_kernel_foundation.sql:433); a repeated request counts only for the same person. The result holds the whole row that was changed, with coordinates, so a receipt of somebody else can name this person, for example when the organizer invited them. The second step puts a random number there. An open Trail request compares title changes with these receipts (trail_review_binding_matches). Ruling R1.

## `trip_decisions`

Would go.

- **Holds:** Why the app judged a trip or a suggestion the way it did.
- **Why:** It can hold that you were close to somebody on the trip. It is worked out anew whenever it is needed.
- **What is done:**
  1. The rows go where `inputs_json` has the person somewhere inside.
  2. The rows go where `result_json` has the person somewhere inside.
- **Who else notices:** The others can no longer read why an old suggestion was made.
- **Shown by:** measured: untouched while the trip stays. No column names a person, but the inputs list the ids of people who were nearby (src/domain/trips/projections/TripPulseProjection.ts:216, 343). The list of reasons can hold the same id as a text, but then it always stands in the inputs as well, so the first step finds the row. Written at src/domain/trips/services/TripDecisionLedger.ts:136. It is meant to be kept for 90 days, and nothing calls the function that ends it (trip_decisions_prune, src/migrations/2781_trip_decisions_ledger.sql:80). Rulings R1, SAF-1.

## `trip_group_review_requests`

Would go.

- **Holds:** A question to people on a trip: go together, who pays what.
- **Why:** The question names you and what you would pay. It cannot be answered any more once one of the people is gone.
- **What is done:**
  1. The rows go where `viewer` is the person.
  2. The rows go where `members` is the person.
- **Who else notices:** The others lose a question that was closed anyway, with their own answers to it.
- **Shown by:** measured: viewer and members left. In real rows the opener's questions go with the menu they were opened from. The people also stand inside the terms as attendees and shares, so taking the id out of the list is not enough. Written by trip_group_review_action_4090 (src/migrations/4267_trips_group_review_owners.sql:221). When a membership ends the question is closed (retire_member_group_reviews). Ruling EVE-5.

## `trip_group_review_responses`

Would go.

- **Holds:** One person's answer: calendar, budget, needs and agreement to an amount.
- **Why:** This is your own answer, with your calendar and budget.
- **What is done:** The rows go where `person` is the person.
- **Shown by:** measured: person left. Written by trip_group_review_action_4090 (src/migrations/4267_trips_group_review_owners.sql:223); already emptied when a membership ends (retire_member_group_reviews). Ruling R1.

## `trip_invitation_response_scope`

Would go.

- **Holds:** That an invitation to a trip was answered, by whom and how.
- **Why:** It only stops the same answer from counting twice. Nobody needs it afterwards.
- **What is done:**
  1. The rows go where `host_id` is the person.
  2. The rows go where `traveler_id` is the person.
- **Shown by:** measured: host_id and traveler_id left. Written by trip_invitation_response_once (src/migrations/4327_trip_invitation_replay.sql:105) and read only when the same request arrives again. Without the row a repeated answer is still refused, because the invitation is no longer open or the trip has no organizer. Both people stand in every row, so it goes when one of them leaves. Ruling R1.

## `trip_place_copy_receipts`

Would go.

- **Holds:** That somebody copied places of one trip into a new one.
- **Why:** It only stops the same copy from being made twice. Nobody needs it without you.
- **What is done:** The rows go where `actor` is the person.
- **Shown by:** measured: actor left. Written by trip_place_snapshot (src/migrations/4292_trip_reusable_places.sql:67) and read only for the same person and request. Ruling R1.

## `trip_reservation_import_receipts`

Would go.

- **Holds:** That somebody imported bookings: a fingerprint of the text and counts.
- **Why:** It only stops the same import from running twice. Nobody needs it without you.
- **What is done:** The rows go where `actor` is the person.
- **Shown by:** measured: actor left. Written by trip_write_reservation_import (src/migrations/4300_trip_reservation_import.sql:49) and read only for the same person and request. The fingerprint is made from the pasted confirmation. Rulings R1, R5.

## `trip_snapshots`

Would go.

- **Holds:** A saved state of a whole trip, to check the log.
- **Why:** The saved state holds who is on the trip and what is planned, also your private plans. It can be made again from the log.
- **What is done:**
  1. The rows go where `trip_id` leads to a row of `trip_members` by its `trip_id` whose `user_id` is the person.
  2. The rows go where `snapshot_json` has the person somewhere inside.
- **Not certain:** A new state made from the log holds the id again until the log itself is cleaned.
- **Shown by:** measured: untouched while the trip stays. No column names a person, but the stored state uses people's ids as its keys and names who a task was given to (trip_snapshot_fold, src/migrations/2773_trip_snapshot_fold_and_replay.sql:206). It lists only people who were invited or joined, so the organizer is not in it, and the titles of their private plans stand there without their id. That is why every saved state of a trip this person is or was on goes. Written by trip_snapshot_write (src/migrations/2773_trip_snapshot_fold_and_replay.sql:411), which nothing in the server calls today; read at src/server/trips/commandRoute.ts:302. Ruling R5.

## `user_suggestion_seen`

Would go. One of the 312 undecided tables.

- **Holds:** Which people were already suggested to somebody as new contacts.
- **Why:** Your own list goes with the account. You are taken out of the lists of others.
- **What is done:** The person is taken out of `seen_ids`.
- **Not certain:** A running server also keeps each list in memory and writes the whole list again with the next suggestion (src/lib/suggestionSeenCache.ts:193-211). So the id can come back after this step, until 200 newer ones push it out or the list is not used for 7 days.
- **Shown by:** measured: user_id gone, so the own list goes; seen_ids left, so the id stays in the lists of others. Written at src/lib/suggestionSeenCache.ts:95, called from src/routes/follows.ts:1531: ids of profiles only, at most 200. A list goes by itself after 7 days without use (src/lib/suggestionSeenCleanup.ts:84). NOT-5, src/lib/deletion/leftoverIds.ts:79. The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.

## `discovery_admin_audit_holds`

Would stay as it is.

- **Holds:** Written reasons why an entry of the Trail log must not be deleted yet.
- **Why:** The note only says which entry is protected and by which document. It does not name you.
- **Not certain:** The document is named by hand, and that name could contain a person's.
- **Shown by:** measured: the row is untouched. It hangs on discovery_admin_audit_events, which stays. It has no column for a person. Only the administrator of the database can place or release one (src/migrations/4048_discovery_history_retention.sql:22). ADM-3.

## `discovery_admin_replay_receipts`

Would stay as it is.

- **Holds:** Fingerprints that stop an administrator's change from being made twice.
- **Why:** Each one belongs to an entry in the log of what administrators changed in Trails and trends. It goes together with that entry after twelve months.
- **Not certain:** A fingerprint made from the number of an account can lead back to it (GEN-2). So if the log entry loses the name earlier, its fingerprint has to go at the same moment. The job that ends the twelve months is switched off (src/migrations/4048_discovery_history_retention.sql:6).
- **Shown by:** measured: the row stays with its log entry (audit_id). Written by a trigger at src/migrations/4053_trail_audit_minimization.sql:57 for every entry of that log. No role of the app can read the table (:26). If no key is sent along, the fingerprint is made from the number of the administrator and the change (src/services/trails/trailAdmin.ts:31). The log entry itself still names the administrator for twelve months, as the owner decided (ADM-3), so this tells nobody more.

## `discovery_daily_trend_counts`

Would stay as it is.

- **Holds:** How often a place or district was shown on a day.
- **Why:** Every number comes from at least 15 travellers. Nobody can be found in it.
- **Shown by:** measured: the row stays. subject_key is a place or a district and never a person, although the name of the column suggests one. Written by a database function at src/migrations/4048_discovery_history_retention.sql:86. A rule of the table refuses fewer than 15 travellers (:16), and the same function deletes a day after 30 days (:53). It is switched off until the owner turns it on (:5). Ruling 5, DIS-9, src/lib/deletion/leftoverIds.ts:26.

## `identity_copies_unconfirmed`

Would stay as it is.

- **Holds:** The number of an identity check at the outside provider whose deletion was not confirmed.
- **Why:** Without this number nobody could ask the provider again to delete the copy. It names nobody, and nothing beside it does.
- **A lawyer has to confirm:** How long the number may stay, and who asks the provider.
- **Not certain:** Nothing removes a row once the provider has confirmed (docs/qualification/claude-erasure-reconciliation/README.md:407).
- **Shown by:** decided by the owner on 2026-12-18: only the provider and its number, without a person and a time (docs/qualification/claude-erasure-reconciliation/README.md:42). The deletion writes it itself at src/services/identityVerification/providerErasure.ts:221.

## `roam_review_endings`

Would stay as it is.

- **Holds:** That one request for an outing ended another one
- **Why:** Nobody is named in it. Without this mark, a request that was ended would count again for the other people in it.
- **Not certain:** When a request goes with its booker, its mark can stay behind. It then holds two numbers that lead to nothing.
- **Shown by:** measured: ended_by left, but this column holds the number of a request and not of a person: src/migrations/4391_roam_withdrawal_hold.sql:114-115 writes two ids of roam_trip_links, and line 81 copies the second into retired_by_request. The comment at line 67 says the same. The earlier proposal to take a name off here (src/lib/deletion/leftoverIds.ts:137) rests on a misreading.

## `compass_active_user_badges`

Goes already. One of the 312 undecided tables.

- **Holds:** Badges for activity in the app, such as safety champion.
- **Why:** They are your own badges. They go with the account.
- **Shown by:** measured: user_id gone. Written at src/compass/CompassActiveUserRewardEngine.ts:375, taken back at :388. The end date is never set, and no job acts on it. Ruling 1, no statement of its own (COM-9).

## `compass_active_user_events`

Goes already. One of the 312 undecided tables.

- **Holds:** What the person did that counts for their activity score, such as posts and bookings.
- **Why:** It only feeds your own score. It goes with the account.
- **Shown by:** measured: user_id gone. Written at src/compass/CompassActiveUserRewardEngine.ts:447, called at src/routes/posts.ts:786, src/routes/rentABuddy.ts:3826 and :3828, src/routes/highlights.ts:2832 and src/routes/geofence.ts:1152. A row is a fixed word, a city and a category, and names nobody else. No job deletes by age; the score reads one year (src/compass/CompassActiveUserRewardEngine.ts:175). Ruling 1, no statement of its own (COM-9).

## `compass_active_user_scores`

Goes already. One of the 312 undecided tables.

- **Holds:** The person's activity score, and their own switch for extra visibility.
- **Why:** It is your own score and your own setting. Both go with the account.
- **Shown by:** measured: user_id gone. Written at src/compass/CompassActiveUserRewardEngine.ts:354 and :460, src/compass/CompassAbuseDefenseEngine.ts:433, src/routes/adminCompass.ts:878 and :905 and src/routes/compass.ts:1020. One row per person, numbers and switches only. Ruling 1, no statement of its own (COM-9).

## `compass_analytics`

Goes already. One of the 312 undecided tables.

- **Holds:** An unused second note of whether the person finished the introduction to the assistant.
- **Why:** It would only concern you, and nothing uses it.
- **Shown by:** measured: user_id gone. No code writes or reads it, and no migration creates it (src/migrations/3504_client_table_privilege_boundary.sql:320). The app keeps this in the settings instead (src/routes/compass.ts:3642). Ruling 1.

## `compass_cache_invalidations`

Goes already. One of the 312 undecided tables.

- **Holds:** When somebody's ready-made pages were thrown away, and why.
- **Why:** It only concerns your own pages. It goes with the account.
- **Shown by:** measured: user_id gone. Written at src/compass/CompassCacheEngine.ts:234. The reason is a fixed word. After a block it says that somebody blocked the person, but not who (src/routes/blocks.ts:143). Read nowhere, and no job deletes by age. Ruling 1, no statement of its own (COM-9).

## `compass_category_reputation`

Goes already. One of the 312 undecided tables.

- **Holds:** How active the person was with each kind of thing, as a score.
- **Why:** It only concerns you. It goes with the account.
- **Shown by:** measured: user_id gone. Written at src/compass/CompassActiveUserRewardEngine.ts:274 from the person's own activity, read nowhere. It names nobody else. No job deletes by age. Ruling 1, no statement of its own (COM-9).

## `compass_city_reputation`

Goes already. One of the 312 undecided tables.

- **Holds:** How active the person was in each city, as a score.
- **Why:** It says where you were active and only concerns you. It goes with the account.
- **Shown by:** measured: user_id gone. Written at src/compass/CompassActiveUserRewardEngine.ts:253 from the person's own activity, read nowhere. It names nobody else. No job deletes by age. Ruling 1, no statement of its own (COM-9).

## `compass_conversations`

Goes already. One of the 312 undecided tables.

- **Holds:** The list of somebody's chats with the assistant.
- **Why:** These are your own chats. They go with the account.
- **Shown by:** measured: user_id gone, by a step of its own (src/services/accountDeletion/AccountDeletionService.ts:1224) and by its key. Written at src/services/compass/CompassConversationService.ts:150. In the chats of others a link to a trip is emptied when the trip goes. No job deletes by age. COM-1.

## `compass_feed_sections`

Goes already. One of the 312 undecided tables.

- **Holds:** An unused copy of the sections of somebody's suggestions.
- **Why:** It would only concern you, and nothing uses it.
- **Shown by:** measured: user_id gone. No code writes or reads it, only src/migrations/0053_compass_feed_intelligence.sql:171 creates it. Ruling 1.

## `compass_live_sessions`

Goes already. One of the 312 undecided tables.

- **Holds:** Live help during a trip: the city, the current stop and the next one.
- **Why:** It shows your own day on a trip. It goes with the account.
- **Shown by:** measured: user_id gone. Written at src/compass/CompassLiveEngine.ts:395, :433 and :665. It holds the city and titles from the trip plan, never coordinates, and no other account. No job deletes ended ones. Ruling 1, no statement of its own (COM-9).

## `compass_media_preload_manifest`

Goes already. One of the 312 undecided tables.

- **Holds:** An unused list of pictures and videos to load ahead for somebody.
- **Why:** It would only concern you, and nothing uses it.
- **Shown by:** measured: user_id gone. No code writes or reads it, only src/migrations/0054_compass_cache.sql:139 creates it. The app gets such a list without storing it (src/compass/CompassFrontLoadEngine.ts:669). Ruling 1.

## `compass_notification_decisions`

Goes already. One of the 312 undecided tables.

- **Holds:** Which notifications the assistant sent or held back, and why.
- **Why:** It only concerns notifications to you. It goes with the account.
- **Shown by:** measured: user_id gone. Written at src/compass/CompassNotificationEngine.ts:480 with a kind, a rank and a reason, without the text and without anybody else. A column for a fingerprint of the text exists and is never filled. Counted at src/routes/adminCompass.ts:162. No job deletes by age. Ruling 1, no statement of its own (COM-9).

## `compass_preload_events`

Goes already. One of the 312 undecided tables.

- **Holds:** When the person opened which screen.
- **Why:** It only says how you used the app. It goes with the account.
- **Shown by:** measured: user_id gone. Written at src/compass/CompassFrontLoadEngine.ts:726 with the name of a screen, read nowhere. No job deletes by age. Ruling 1, no statement of its own (COM-9).

## `compass_preload_queue`

Goes already. One of the 312 undecided tables.

- **Holds:** An unused list of things to load ahead for somebody.
- **Why:** It would only concern you, and nothing uses it.
- **Shown by:** measured: user_id gone. No code writes or reads it (src/migrations/3504_client_table_privilege_boundary.sql:136). Ruling 1.

## `compass_privacy_guard_logs`

Goes already. One of the 312 undecided tables.

- **Holds:** Which private details were taken out of a suggestion before somebody saw it.
- **Why:** It only shows what was suggested to you. It goes with the account.
- **Shown by:** measured: viewer_id gone. Written at src/compass/CompassPrivacyGuard.ts:67, only when a card carries a private detail such as an exact position. No card is built with one today, and a post that is not published yet is held back earlier (src/compass/CompassSafetyFilter.ts:92), so no rows are expected. It lists the kinds of details, not the details. No code reads it, and no job deletes by age. Ruling 1, no statement of its own (COM-9).

## `compass_search_signal_log`

Goes already.

- **Holds:** Which kinds of things the person searched for, as a number.
- **Why:** It only tunes your own suggestions. It goes with the account.
- **Shown by:** measured: user_id gone. Written by upsert_compass_search_signal, called at src/compass/CompassSearchDecayService.ts:87, and only while a switch is on that is delivered off (src/migrations/2306_search_signal_decay_flag_row.sql:70). The searched words are not stored. A function that deletes by age exists, and nothing calls it, because the owner has not set the period (src/migrations/3561_compass_search_signal_log.sql:60). COM-4, ruling 1.

## `compass_sense_nudges`

Goes already. One of the 312 undecided tables.

- **Holds:** Hints the assistant sent, such as when to leave for the next stop.
- **Why:** They were about your own plans. They go with the account.
- **Shown by:** measured: user_id gone. Written at src/compass/CompassSenseEngine.ts:681 and src/compass/CompassLiveEngine.ts:608. The texts hold titles of events, stops and meetups and the numbers of those, never an account (src/compass/CompassSenseEngine.ts:270, :324, :405, :453, :493). No job deletes by age. Ruling 1, no statement of its own (COM-9).

## `compass_user_context_snapshots`

Goes already. One of the 312 undecided tables.

- **Holds:** An unused note of what somebody was doing when the assistant helped.
- **Why:** It would only concern you, and nothing uses it.
- **Shown by:** measured: user_id gone. No code writes or reads it, only src/migrations/0051_compass_foundation.sql:48 creates it. Ruling 1.

## `compass_user_navigation_patterns`

Goes already. One of the 312 undecided tables.

- **Holds:** How often the person opened which screen.
- **Why:** It only says how you used the app. It goes with the account.
- **Shown by:** measured: user_id gone. Written at src/compass/CompassFrontLoadEngine.ts:753 with the name of a screen, for example trips (travel-buddy-standalone/app/(tabs)/trips.tsx:362). No job deletes by age. Ruling 1, no statement of its own (COM-9).

## `compass_user_profiles`

Goes already. One of the 312 undecided tables.

- **Holds:** An unused summary of a traveller for the assistant: cities, languages, trust, trips.
- **Why:** It would only concern you. It goes with the account.
- **Shown by:** measured: user_id gone. No code writes it (src/scripts/checkWriterlessReads.ts:141), one page still looks into it (src/routes/pulse.ts:1790). The assistant makes its summary anew each time (src/compass/CompassProfileService.ts:64). Ruling 1, no statement of its own (COM-9).

## `compass_visibility_boosts`

Goes already. One of the 312 undecided tables.

- **Holds:** How often the post or profile of a new member got extra visibility.
- **Why:** It only concerns how often you were shown. It goes with the account.
- **Shown by:** measured: author_id gone. Written at src/compass/CompassFairExposureEngine.ts:93, always with the author, also when the card shows a person. No job deletes by age. Ruling 1, no statement of its own (COM-9).

## `composer_upload_intents`

Goes already.

- **Holds:** Files that were uploaded for a post still being written.
- **Why:** They belong to your own draft. The files go first, then this entry.
- **Shown by:** measured: owner_id gone, post_id unnamed. Written by reserve_composer_upload (src/migrations/4028_postcard_private_draft_publication.sql:187). A step of its own removes the files and then the rows (src/services/accountDeletion/composerUploads.ts:4-24). Ruling 1.

## `creator_activity_scores`

Goes already. One of the 312 undecided tables.

- **Holds:** How active a creator is, as numbers for the order of recommendations.
- **Why:** These numbers are only about you. They go with your account.
- **Shown by:** measured: gone (the key to the sign-in identity cascades). Written at src/services/ranking/CreatorActivityScoreService.ts:1455, numbers only. No ruling of its own (DIS-10), so ruling R1.

## `daily_briefs`

Goes already. One of the 312 undecided tables.

- **Holds:** A short overview for each day of a trip: plans, weather and suggestions.
- **Why:** It was written for you alone and goes with the account. Each one is deleted 60 days after its day anyway.
- **Shown by:** measured: user_id gone. Written at src/routes/dailyBrief.ts:159, one for each person and day. The text holds plans, meetups, weather and places, and the only person in it is its reader (src/lib/dailyBriefEngine.ts:75). A job removes each one 60 days after the day it is for (src/lib/dailyBriefCleanup.ts:219). A title this person gave to a shared plan can stand in the overview of somebody else on the trip until then. Ruling 1.

## `discovery_shadow_serves`

Goes already. One of the 312 undecided tables.

- **Holds:** Two versions of a list of places shown to the person, for comparison.
- **Why:** It shows what you were looking for. It goes with the account.
- **Shown by:** measured: user_id gone. Written at src/lib/discoveryShadow.ts:373. The lists hold numbers of places. About the members who added those places only shares are stored, no numbers of accounts (src/lib/discoveryShadow.ts:578-604). The table refuses every change, but its removal with the account is intended (src/migrations/2092_discovery_shadow_serves.sql:234). Ruling 1, DIS-3.

## `discovery_trail_open_history`

Goes already.

- **Holds:** Which Trails the person opened in the last 30 days.
- **Why:** It shows what interests you. It goes with the account.
- **Shown by:** measured: viewer_id gone. Written by the database function record_discovery_trail_open (src/migrations/4055_trail_open_consent.sql:84), called at src/lib/discoveryTrailOpen.ts:30, only after the person said yes. A job deletes entries after 30 days (src/lib/discoveryHistoryRetention.ts:17), as the app promises (PRO-19). Ruling 1.

## `event_menu_evidence_actors`

Goes already.

- **Holds:** Whether their use of event lists may be counted, and in which group.
- **Why:** It is only about you.
- **Shown by:** measured: viewer gone; nothing in the server writes it, it is assigned by hand (src/migrations/4263_event_menu_legacy_evidence.sql:4); rule 1.

## `event_menu_history_grants`

Goes already.

- **Holds:** Permission to use their past events for suggestions, with the interests found.
- **Why:** It is your own permission, and it ends with you.
- **Shown by:** measured: viewer gone; written by publish_event_menu (src/migrations/4261_event_menu_publication.sql:162) and ended by retire_event_menu_history; rule 1.

## `event_menu_private_hides`

Goes already.

- **Holds:** Events they do not want to see in lists.
- **Why:** It is your own choice.
- **Shown by:** measured: viewer gone; written by event_menu_legacy_action (src/migrations/4336_event_menu_audience.sql:95, 106); rule 1.

## `event_menu_publications`

Goes already.

- **Holds:** Receipts that keep a change to an event list from being made twice.
- **Why:** A receipt only protects against doing the same thing twice. Nobody needs it afterwards.
- **Not certain:** For an administrator it is also the only note of who published the facts about an event or a place. ADM-1 would keep such a note without the name, but the key deletes it. The receipt of an administrator who checked a host holds a hash of the whole command, the host's number included (src/migrations/4261_event_menu_publication.sql:71). Most other values of that command stand in the checked facts of the event, so somebody with the database and an old number could test whether it was this host. The receipt goes when that administrator leaves.
- **Shown by:** measured: actor gone; written by publish_event_menu (src/migrations/4261_event_menu_publication.sql:169) and publish_discovery_menu_visit (src/migrations/4265_shadow_discovery_catalog.sql:69). A receipt for a fare has no person in it and stays; it names only a search and a place. Rule 1.

## `event_menu_route_terms`

Goes already.

- **Holds:** Price and travel time of a way to an event and back.
- **Why:** It belongs to your own search and goes with it.
- **Shown by:** measured: gone through each of its six links (context_id, homeward, origin_stop, outward, quote_plan, visit_stop); no column names a person; written by publish_event_menu (src/migrations/4261_event_menu_publication.sql:138); rule 1.

## `event_trips_shadow_proposals`

Goes already.

- **Holds:** Suggested times for one event on one person's trip, valid for minutes.
- **Why:** It was made for you alone and is valid for five minutes.
- **Shown by:** measured: attached, gone with the answer it belongs to and with the group plan. Written by issue_event_trips_proposals (src/migrations/4266_trips_shadow_proposal.sql:31); it names only the person it was made for (src/lib/masterRanking/tripsHandoff.ts:28). Ruling R1.

## `intel_sensing_credentials`

Goes already.

- **Holds:** Short-lived keys with which the phone of the person may send such signals.
- **Why:** These are keys of your own phone. They end with the account.
- **Shown by:** measured: actor_id gone, deleted by a step (src/services/accountDeletion/AccountDeletionService.ts:1541). No server code writes it today; a job removes ended keys (src/lib/intelRetentionScheduler.ts:227). Ruling 1.

## `intel_sensing_device_eligibility`

Goes already.

- **Holds:** Which phone of the person may send signals about a place.
- **Why:** It is a permission for your own phone and ends with the account.
- **Shown by:** measured: actor_id gone, deleted by a step (src/services/accountDeletion/AccountDeletionService.ts:1541). No server code writes it today (table: src/migrations/2956_privacy_safe_sensing_credentials.sql:55). Ruling 1.

## `key_packages`

Goes already. One of the 312 undecided tables.

- **Holds:** Public keys of their devices for encrypted chats.
- **Why:** The keys belong to your devices. Without your account nobody can use them.
- **Shown by:** measured: device_id gone, together with the device. A step removes them first (src/services/accountDeletion/AccountDeletionService.ts:1285). Written at src/routes/keyPackages.ts:56, keys only. NOT-2.

## `media_dedup_groups`

Goes already. One of the 312 undecided tables.

- **Holds:** Groups of nearly identical photos of one place.
- **Why:** If your photo leads such a group, the group goes with the photo. It says nothing about you.
- **Who else notices:** Nearly identical photos of other people at that place are no longer grouped. The job does not group them again, because it has marked them as done (src/lib/media/mediaDedupWorker.ts:85, :302).
- **Shown by:** measured: representative_media_id gone. Written at src/lib/media/mediaDedupWorker.ts:203, changed at :169 and :276. It names photos and no person. In a group led by somebody else's photo the number of a deleted photo can stay in sample_media_ids; it leads nowhere. POS-17.

## `media_dedup_memberships`

Goes already. One of the 312 undecided tables.

- **Holds:** Which photo belongs to which group of nearly identical photos.
- **Why:** The entry goes with your photo.
- **Who else notices:** Photos of others lose their place in a group that was led by a photo of this person.
- **Shown by:** measured: media_id gone, group_id gone. Written at src/lib/media/mediaDedupWorker.ts:149, :258. It names photos and no person. POS-17.

## `media_events`

Goes already.

- **Holds:** Which photo or video somebody looked at, for how long, and whose it was.
- **Why:** Records of how you used the app only concern you, so they go with the account.
- **Shown by:** the deletion removes the rows where the person looked or was looked at, and the ones about their posts (step erase_account_media_events, src/services/accountDeletion/AccountDeletionService.ts:573, src/migrations/4031_media_event_erasure_and_retention.sql). The ids stand inside payload (src/lib/mediaAnalytics.ts:186 and 232). A guard refuses an event that comes late.

## `media_intent_signals`

Goes already.

- **Holds:** Which photos made somebody want to go there or do that.
- **Why:** It is your own wish and serves only your suggestions.
- **Shown by:** measured: user_id gone, media_id gone. Written at src/services/media/MediaActionResolver.ts:939. entity_id is a place, a hidden gem, a trip or a photo, never a person (a rule of the table). Ruling 1, COM-2 for the same kind of data.

## `media_upload_chunks`

Goes already.

- **Holds:** The parts of a large upload.
- **Why:** They belong to your own upload and go with it.
- **Not certain:** Each row holds the address of a part in storage. The deletion does not read these addresses before the rows go. That belongs to the work on files.
- **Shown by:** measured: session_id gone. Nothing in this repository writes it (src/migrations/4001_media_upload_store_codified.sql:13). It names no person.

## `media_upload_sessions`

Goes already.

- **Holds:** A large upload that was sent in parts, and how far it got.
- **Why:** It is a technical note about your own upload. It goes with the account.
- **Shown by:** measured: owner_user_id gone. Nothing in this repository writes it (src/migrations/4001_media_upload_store_codified.sql:13). Ruling 1.

## `memory_derivative_registry`

Goes already.

- **Holds:** Stored copies of memories, used for search and lists.
- **Why:** The copies of your memories go. In copies made for others you are taken off the list of people.
- **Shown by:** measured: owner_id gone. Written at src/services/memoryProjections/derivativeRegistry.ts:327. Copies of other owners can name the person in the list of people and in the key of the copy (src/services/memoryProjections/projectionRegistry.ts:601); erase_memory_for_user already deletes or cleans those (src/migrations/4403_account_deletion_open_ends.sql:107-117, called at src/services/accountDeletion/AccountDeletionService.ts:1467). POS-9.

## `memory_event_outbox`

Goes already.

- **Holds:** News about memories that still has to be passed on inside the system.
- **Why:** It only serves to bring copies up to date. News about your memories goes with them.
- **Shown by:** measured: policy_owner_id gone, event_id gone. Written together with the log (src/migrations/3913_memory_kernel_tag_block_gate.sql:566); erase_memory_for_user also deletes what still waits (src/migrations/4403_account_deletion_open_ends.sql:104). A line about somebody else's memory names no person, and the column for errors holds only a code (src/services/memoryProjections/outboxConsumer.ts:248). POS-9.

## `notification_delivery_attempts`

Goes already. One of the 312 undecided tables.

- **Holds:** How each notice was sent to the person, and whether it arrived.
- **Why:** It is the log of notices that were sent to you. Nobody needs it without your account.
- **Shown by:** measured: user_id gone; notification_id gone, so the attempts to tell somebody else about this person go with that notice too. Written at src/services/notifications/NotificationRouter.ts:851 and src/lib/pushRetryQueue.ts:1877: channel, result, an error text and numbers, no name. NOT-1, ruling 1.

## `post_destination_operations`

Goes already.

- **Holds:** A receipt, so that sharing a post is not done twice.
- **Why:** It is a technical receipt of your own sharing. It goes with the account.
- **Shown by:** measured: owner_id gone. Written by the same functions (src/migrations/4007_post_reference_destinations.sql:117, :137, src/migrations/4018_profile_post_references.sql:57, src/migrations/4020_uploaded_highlight_receipts.sql:63); the answer holds only the numbers of the person's own things. Ruling 1.

## `post_impressions`

Goes already. One of the 312 undecided tables.

- **Holds:** That a post was shown, and when. Nothing fills it today.
- **Why:** It belongs to your account only and goes with it.
- **Shown by:** measured: user_id gone. No code writes it (src/migrations/3504_client_table_privilege_boundary.sql:115); read at src/routes/profile.ts:261. DIS-1 would limit such rows to 30 days.

## `postcard_shell_receipts`

Goes already.

- **Holds:** A receipt, so that a postcard is not made twice.
- **Why:** It is a technical receipt of your own postcards. It goes with the account.
- **Shown by:** measured: author_id gone, post_id unnamed. Written by create_postcard_once (src/migrations/4338_postcard_shell_receipts.sql:24). Ruling 1.

## `ranking_debug_incident_subjects`

Goes already.

- **Holds:** Whose suggestions staff looked at to find a mistake.
- **Why:** It says that your suggestions were looked at. It goes with the account.
- **Shown by:** measured: viewer_id gone, and the samples with it. Written by open_ranking_debug_incident (src/migrations/4054_discovery_ranking_debug_incidents.sql:41). A job also deletes it seven days after the end (:154). Ruling 1, DIS-6.

## `roam_bulletin_owners`

Goes already.

- **Holds:** Which account may publish entry rules for a venue, until when
- **Why:** A permission ends with the account that holds it.
- **Who else notices:** The venue can publish nothing new until another account is named. Its latest rule stays.
- **Shown by:** measured: principal gone; created at src/migrations/4241_roam_delivery_sources.sql:3. No code writes it, so rows can only be entered by hand.

## `roam_feed_facts`

Goes already.

- **Holds:** How interesting a post is for one person, as numbers
- **Why:** These numbers only served to sort what you were shown.
- **Shown by:** measured: somebody else's row that hangs on roam_occurrences gone, somebody else's row that hangs on posts gone, viewer gone; written at src/migrations/4255_roam_publisher_freshness.sql:34. Ruling: what only concerns the person goes (owner, 23 August 2026).

## `roam_first_displays`

Goes already.

- **Holds:** Which outing was shown first in a city, and when
- **Why:** Nobody is named in it. It goes with the outing.
- **Shown by:** measured: somebody else's row that hangs on roam_occurrences gone; written at src/migrations/4238_roam_city_ranking.sql:94. It holds a city, an outing and a time, not who saw it.

## `roam_inbox_receipts`

Goes already.

- **Holds:** That an offer of a place reached somebody's inbox
- **Why:** The offer was only for you, so the proof that it arrived goes too.
- **Shown by:** measured: recipient gone, somebody else's row that hangs on roam_delivery_jobs gone; written at src/migrations/4350_roam_inbox_receipts.sql:59. Ruling: what only concerns the person goes (owner, 23 August 2026).

## `roam_public_signals`

Goes already.

- **Holds:** How well a public post fits one person, as numbers
- **Why:** These numbers only served to sort what you were shown.
- **Shown by:** measured: somebody else's row that hangs on posts gone, viewer gone; written at src/migrations/4255_roam_publisher_freshness.sql:23. Ruling: what only concerns the person goes (owner, 23 August 2026).

## `roam_reviewed_cards`

Goes already.

- **Holds:** Offers of outings that one person was shown for a city
- **Why:** What you were shown only concerns you.
- **Shown by:** measured: somebody else's row that hangs on roam_occurrences gone, viewer gone; written at src/migrations/4234_roam_public_live_plans.sql:103, src/migrations/4238_roam_city_ranking.sql:92 and src/migrations/4388_roam_upcoming_cards.sql:29. Ruling: what only concerns the person goes (owner, 23 August 2026).

## `roam_signal_publishers`

Goes already.

- **Holds:** Which account may sort outings and search results for a city, until when
- **Why:** A permission ends with the account that holds it.
- **Who else notices:** People in that city get no newly sorted results until another account is named.
- **Shown by:** measured: principal gone; created at src/migrations/4242_roam_signal_ingestion.sql:3. No code writes it, so rows can only be entered by hand.

## `roam_watch_selections`

Goes already.

- **Holds:** Which city or trip a person picked for suggestions, for fifteen minutes
- **Why:** What you picked only concerns you.
- **Shown by:** measured: viewer gone; written at src/migrations/4243_roam_watch_context.sql:13 and 22. Ruling: what only concerns the person goes (owner, 23 August 2026).

## `roam_watch_slates`

Goes already.

- **Holds:** The order of a list while somebody scrolls through it, for fifteen minutes
- **Why:** It only keeps your place in a list for a few minutes.
- **Shown by:** measured: viewer gone; written at src/migrations/4252_roam_discovery_catalog.sql:189 and src/migrations/4254_roam_activity_pages.sql:86. A job deletes it when the time is up (src/services/roam/SlateRetention.ts:15). Ruling: what only concerns the person goes (owner, 23 August 2026).

## `route_plan_completed_quotes`

Goes already.

- **Holds:** The travel times and fares found for a planned route.
- **Why:** They belong to a route you planned and are useless without it.
- **Shown by:** measured: attached, gone with the route. Written by complete_route_plan_quote (src/migrations/4264_event_menu_owner_workflows.sql:118). The publication it also hangs on names nobody for fares, so it never goes with a staff member. Ruling TRI-12.

## `route_plan_quote_requests`

Goes already.

- **Holds:** A request for travel times between two stops of a route.
- **Why:** It belongs to a route you planned and is useless without it.
- **Shown by:** measured: attached, gone with the route and with the menu it was made for. Written by request_route_plan_quote (src/migrations/4264_event_menu_owner_workflows.sql:55), which takes only the planner's own route. The stored details hold numbers of stops and places, and no person. Ruling TRI-12.

## `routes_api_daily_user_usage`

Goes already.

- **Holds:** How many route requests the person used per day.
- **Why:** It only guards a daily limit. It goes with the account.
- **Shown by:** measured: user_id gone. Written only by the database function routes_api_try_spend_scoped (src/migrations/3973_trip_routes_api_user_trip_shares.sql). A count and nothing else. Ruling 1.

## `routes_api_layover_session_usage`

Goes already.

- **Holds:** How many route requests one layover of the person used.
- **Why:** It only guards a limit. It goes with the layover and with the account.
- **Shown by:** measured: user_id gone, session_id gone. Written only by the database function routes_api_try_spend_layover (src/migrations/3856_layover_routes_session_budget.sql), called through src/services/airport/layoverRoutesSpendGate.ts:79. A count and nothing else. Ruling 1.

## `routes_api_layover_user_daily_usage`

Goes already.

- **Holds:** How many route requests the person's layovers used per day.
- **Why:** It only guards a daily limit. It goes with the account.
- **Shown by:** measured: user_id gone. Written only by the database function routes_api_try_spend_layover (src/migrations/3856_layover_routes_session_budget.sql). A count and nothing else. Ruling 1.

## `sensing_contribution_sessions`

Goes already.

- **Holds:** A short permission for a phone to send anonymous signals about an area.
- **Why:** It does not say whose phone it is, and it ends by itself after three days at the most.
- **Shown by:** measured: issued_to_profile_id gone. That column exists only where migration 2481 is installed, and production must never get it (src/lib/capability/production-applied-migrations.json:2; the columns are in src/lib/capability/snapshots/20261114-post-4033-production-schema.json). There a row names nobody. Written at src/routes/sensingSession.ts:127 with a hash of a random code and without the person. 72 hours at most (src/migrations/2480_sensing_contribution_sessions.sql:106), and a job removes ended ones (src/lib/intelRetentionScheduler.ts:485). The signals themselves lead to nobody (LOC-8).

## `shared_moment_suggestions`

Goes already. One of the 312 undecided tables.

- **Holds:** A suggestion to join such an album, with the reason.
- **Why:** It was a suggestion for you alone.
- **Not certain:** If something writes these one day, the reason could name somebody who was at the same place. That text would stay with the other person.
- **Shown by:** measured: recipient_id gone; moment_id gone; shown only to the recipient (src/routes/sharedMoments.ts:98); nothing in the server writes it today; rule 1.

## `telegraph_outcome_feedback`

Goes already.

- **Holds:** Their private answer whether a planned meetup really took place.
- **Why:** Your answer was private and goes with the account.
- **Shown by:** measured: user_id gone. Written by a function (src/migrations/4017_telegraph_outcome_feedback.sql:37): one of two fixed answers, no text. People are told that it stays private and expires (PRO-21), and a job removes it on its date. Ruling 1.

## `trip_autopilot_proposals`

Goes already. One of the 312 undecided tables.

- **Holds:** Changes to a plan that the assistant suggested to one person.
- **Why:** They were made for you alone.
- **Shown by:** measured: user_id gone. Written at src/compass/CompassAutopilotEngine.ts:744. Ruling R1 (NOT-4).

## `trip_invite_link_attempts`

Goes already. One of the 312 undecided tables.

- **Holds:** That somebody is just joining a trip with a link.
- **Why:** It is only needed for a few minutes.
- **Shown by:** measured: user_id gone, and gone with the link. Written by claim_invite_link_slot_for_user (0110, 0115); an attempt that never became a membership is removed after a day at the latest (src/lib/inviteSlotSweeper.ts:117). Ruling R1.

## `trip_native_suggestions`

Goes already.

- **Holds:** Suggested times for a place, Trail or outing on one person's trip.
- **Why:** It was made for you alone and is valid for five minutes.
- **Shown by:** measured: attached, gone with the answer it belongs to and with the group plan. Written by issue_event_trips_proposals (src/migrations/4268_native_visit_selection.sql:112); it names only the person it was made for (src/lib/masterRanking/tripsHandoff.ts:28). Ruling R1.

## `trip_nearby_revocations`

Goes already.

- **Holds:** That the person stopped being noticed by Bluetooth, for 15 minutes.
- **Why:** It only makes sure that your stop counts. It ends after minutes and goes with the account.
- **Shown by:** measured: user_id gone; written by a function (src/migrations/4013_trip_nearby_checkpoints.sql:71). A job removes ended rows every minute (src/lib/tripNearbyRetention.ts:12). SAF-6.

## `user_preference_events`

Goes already. One of the 312 undecided tables.

- **Holds:** What the person tapped on suggestions in the daily brief and in chats.
- **Why:** It only tunes your own suggestions. It goes with the account.
- **Shown by:** measured: user_id gone. Written at src/lib/preferenceEvent.ts:16, src/routes/preferences.ts:148 and :238, src/routes/dailyBrief.ts:1051, src/routes/telegraphChat.ts:371, src/routes/telegraphFeedback.ts:87 and src/services/telegraph/actionRegistry.ts:165. recommendation_id is the number of a suggestion, never a person. No job deletes by age, although the owner set 30 days for similar counters. Ruling 1, COM-2.

## `user_preference_profiles`

Goes already. One of the 312 undecided tables.

- **Holds:** What the person chose as interests, and what was learned from their taps.
- **Why:** These are your own preferences. They go with the account.
- **Shown by:** measured: user_id gone. Written at src/routes/preferences.ts:70, :118, :166 and :185 and src/routes/telegraphFeedback.ts:59 and :141. It holds interests and categories and nobody else (src/lib/preferenceLearning.ts:164). Ruling 1, no statement of its own (COM-9).

## `viewer_creator_fatigue`

Goes already. One of the 312 undecided tables.

- **Holds:** How often somebody has lately seen posts of which author.
- **Why:** It goes in both directions: whose posts you saw, and who saw yours.
- **Shown by:** measured: viewer_id gone, creator_id gone. Written by increment_creator_fatigue_batch, called at src/lib/rankLog.ts:59. A job that is on deletes a row 30 days after the last view (src/lib/rankingFatigueSweeper.ts:14, :27). DIS-7, ruling 1.
