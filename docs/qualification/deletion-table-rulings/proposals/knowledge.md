# Knowledge for everyone

**Suggestion:** Places, prices, guides and Trails stay without the name.

**Why:** It is about a place and not about a person, and everybody uses it.

22 tables: 2 go already, 1 would go, 19 would stay without the person. **Not approved.**

[All groups](../proposals.md). Digest `7efcbbff982389dcdf047e5c9b5f20fe94e50345473d49f02c94d1bbbf67f6fd`.

Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.

## `airport_time_band_calibrations`

Would stay without the person.

- **Holds:** How long the checks at an airport usually take at some hour.
- **Why:** These are only times and counts. They name nobody and help the next traveller.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** The five returns can all come from one person. The row still does not say who it was.
- **Shown by:** measured: the row stays, because it hangs on the airport. Written by the database function airport_calibration_apply (src/migrations/3880_airport_time_band_calibration.sql), called at src/services/airport/layoverCalibration.ts:401. It holds minutes and counts: at least ten readings of three different people, or five returns to the airport in time (:62-64). The code refuses to store any id (:337). Rulings 2 and 5. It names nobody.

## `content_trails`

Would stay without the person.

- **Holds:** Which posts, places, events and routes belong to a Trail
- **Why:** What belongs to a Trail is knowledge of the community. Your name is taken off.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** An entry for a post that is deleted stays and points to nothing. The owner wants a person to decide before such leftovers are removed (14 August 2026).
- **Shown by:** measured: contributor_id unnamed; written at src/services/trails/TrailService.ts:1532-1536, src/migrations/3486_trail_moderation_audit.sql:559 (by the team) and src/migrations/4062_trail_suggestion_decision.sql:25. The database does it: the key of contributor_id empties the name. Ruling: knowledge of the community stays, the name goes (owner, 23 August 2026).

## `discovery_menu_visits`

Would stay without the person.

- **Holds:** Checked facts for visiting a place, Trail or outing: price, hours, places left.
- **Why:** The facts about the visit stay for everybody. Who created the Trail or outing is taken out.
- **What is done:** A number that leads to nobody takes the place of the person in `terms` where it has the person somewhere inside.
- **Who else notices:** A Trail stays in the suggestions, without the mark that its creator was checked.
- **Not certain:** The row of an outing stays after the outing is over. Nothing removes old ones.
- **Shown by:** measured: no column names a person, the row stays. The creator's id stands inside the stored facts as reviewed_creator (src/lib/masterRanking/publish.ts:179, src/migrations/4288_discovery_reviewed_creators.sql:21). Written by staff only (src/migrations/4265_shadow_discovery_catalog.sql:64). The reader compares it with the creator of today (src/migrations/4288_discovery_reviewed_creators.sql:55), so with a random number it only stops calling the creator checked. Ruling R2.

## `discovery_places`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Places in Discovery, some of them added by members with text and photos.
- **Why:** A place you shared stays for other travellers, without your name. The photos you uploaded go.
- **What is done:** `submitted_by` is emptied, and `photos` is emptied there.
- **Needed first:** No change to the database, but one to the deletion, before this step may run. It does not collect these photos, because a note says that no request of a person writes them (src/test/helpers/accountFileColumns.ts:101), and that is wrong. The column photos has to go into the list of files (src/services/accountDeletion/accountFiles.ts:169), found by submitted_by. Otherwise older uploads without a media record stay in storage, and once the column is empty nothing names them any more.
- **Not certain:** The app offers such a place as a "Hidden Gem" too (travel-buddy-standalone/src/components/discovery/SubmitPlaceSheet.tsx:35), and the public policy says that Hidden Gems contributions go with the account (PRO-1, PRO-2). The other kind of hidden gem does go today (PLA-2). One rule for both would be clearer, and only the owner can give it. The description, the tip and the stars are the words and the opinion of the person and can say something about them.
- **Shown by:** measured: submitted_by is emptied by the database. Description, tip and tag stay, and by the code so do the stars and the photos. A member writes them at src/routes/discovery.ts:3317-3343, in the app under "Share a Place" (travel-buddy-standalone/src/components/discovery/SubmitPlaceSheet.tsx:146). The address of an upload begins with the number of the account (src/routes/posts.ts:231), so today the number stays in photos. No route gives the photos out again (the list of shared places passes on another picture, src/routes/discovery.ts:3078), so nobody misses them. Places that came from the map have no member in them (src/routes/wishlist.ts:51). The place stays: ruling 2, PLA-5, and if it went, what other people saved would go with it (keys of saved_places and discovery_place_saves). The photos go: ruling 1, and the public policy says so (PRO-1, PRO-2).

## `hidden_gem_verifications`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Who confirmed a hidden place: on the spot, as a guide or for the team.
- **Why:** Where you have been goes with your account. A decision you made as a guide or for the team stays, without your name.
- **What is done:** `user_id` is emptied, only where `method` is `guide` or `admin`.
- **Who else notices:** The team loses the reason for a decision today. The author of a place loses one confirmation on the spot, today and with this proposal.
- **Not certain:** It would also be defensible to leave everything as it is, so that all rows go.
- **Shown by:** measured: every row of the person is gone, and all rows of a place go with it. That is right for confirmations on the spot (src/services/hiddenGems/HiddenGemVerificationService.ts:130, 178): they say where somebody was, and the level a place has reached stays on the place (line 157). It is not right for the decision of a guide or an administrator (lines 221, 326), because the row is the only note of who approved or hid a place and why (src/routes/hiddenGems.ts:1567). Those on the spot need no step, the database removes them. The column may not be empty today and takes the row along; it is loosened with the step. R1, R2, PLA-4, ADM-1.

## `intel_historical_patterns`

Would stay without the person.

- **Holds:** How busy a place usually is at some hour, worked out from many reports.
- **Why:** This is knowledge about a place and holds no name. It stays for other travellers.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** The other reader shows such rows too, to everybody who is signed in: it does not look at the number of people (src/routes/intelReadModels.ts:229-263), and the app asks it (travel-buddy-standalone/src/features/live/placeLive.ts:119). Ruling 5 allows such knowledge only when nobody can be found in it. Whether production holds such rows was not looked at. For three of the five kinds the rule of the table asks for 8 to 12 visits and not for different people, so the routine of one person can be stored (src/lib/intelPatternLearning.ts:44-47, src/migrations/2279_intel_historical_patterns.sql:110-113). The rule and the job should ask for 15 different people, as one of the two readers does (src/lib/liveClaimRead.ts:560), and stored rows below that should go. The table refuses every change and opens a removal only for a declared erasure.
- **Shown by:** measured: subject_id untouched, it points at a place; written at src/lib/intelPatternScheduler.ts:158 and :181 with counts only and no id of a person. The job is delivered switched off; production had it on (src/lib/capability/snapshots/20261114-post-4033-production-schema.json). Ruling 2, ruling 5. It names nobody.

## `intel_mission_candidates`

Would stay without the person.

- **Holds:** Tasks such as "how does this place look now", made from a question somebody typed.
- **Why:** A question of yours that nobody answered goes. One that somebody answered stays with the answer, as knowledge about the place and without you.
- **What is done:** The rows go where `id` leads to a row of `media_view_requests` by its `mission_candidate_id` whose `requester_id` is the person, only where `status` is `candidate` or `dispatched` or `declined` or `expired` or `aborted`.
- **Who else notices:** Whoever was asked to go and look no longer sees a task that nobody waits for.
- **Not certain:** The words of a question that was answered stay. nonce is a keyed hash with the account of the person who took the task (src/lib/intelMissionNonce.ts:60-63); it cannot be tested without a random part that is stored nowhere.
- **Shown by:** NOT measured, because no column leads to the person who asked: question is a copy of what they typed (src/services/media/MediaViewRequestService.ts:158-180, src/services/intel/CoverageService.ts:121-126). The request itself goes with the account, and the link to the task with it. The deletion already empties accepted_by (src/services/accountDeletion/AccountDeletionService.ts:1433). PLA-4.

## `local_guide_contributions`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** That a local guide added a tip to a hidden gem, and which kind.
- **Why:** What you added as a guide stays with the place. Your name goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** No code reads this table. Without the guide a row only says that somebody added a tip on some day, and when the gem goes too, it says nothing. It could go.
- **Shown by:** measured: guide_id and gem_id are emptied by the database. The owner's ruling 2 is applied to exactly this column (src/migrations/2139_shared_content_tombstones.sql:42, PLA-1). Written at src/services/hiddenGems/LocalGuideService.ts:105, called at src/routes/hiddenGems.ts:890. The tip itself stands in the gem, not here. The database does it.

## `place_coverage_buckets`

Would stay without the person.

- **Holds:** How many posts a place has for each theme, such as food.
- **Why:** It is only a count and the time of the last post. It does not say who posted.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** The count is not lowered when a post goes. So it can say that a place has one post when it has none. Private posts are counted as well (src/routes/posts.ts:1112).
- **Shown by:** measured: the row stays, because it hangs on the place. Written by the database function increment_bucket_count (src/migrations/2048_place_coverage_buckets.sql:55), called at src/lib/places/bucketClassifier.ts:201. Which post was counted stands in another table (post_bucket_ledger). Ruling 5: nobody can be found in it. It names nobody.

## `place_days`

Would stay without the person.

- **Holds:** On which days something public was posted at a place.
- **Why:** It only says that there was a public post on that day, not from whom.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: the row stays, because it hangs on the place. It holds the place, the day, the time zone, a state and the times when the entry was made and closed, and no person. Written at src/lib/places/placeDays.ts:117, only for posts that are public and published (:74), for example from src/routes/posts.ts:1096. Rulings 2 and 5. It names nobody.

## `places`

Would stay without the person.

- **Holds:** The shared list of places: name, position, address and kind.
- **Why:** The list is there for everybody, and no entry says who added it.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** Two sources point in different directions. Ruling 2 and PLA-5 keep facts about places. The list of purposes says that a place somebody attached to a post goes with the post and the account (POS-4, src/lib/locationPurposes.ts:199-209). Such a place can be where somebody lives. The owner should choose: it stays, it goes when nobody else has used it, or only its exact position goes. Two things that no step can do. First: today every post with a named place adds its exact position to this list, also a private one (src/routes/posts.ts:1074-1083). That has to stop, whatever the owner decides here. Second: a place that only posts of this person put on the list, and that nobody else has used, needs a function of its own. It would run at the beginning, after the notes in external_place_references are gone: a place that a post of theirs points at, and that has no such note left, came only from their posts. Steps are no way: 31 keys and many plain texts can point at a place, and some of these tables refuse its removal (live_place_recaps, trip_reservation_calendar_reviews, intel_observations).
- **Shown by:** measured: the row stays, and it has no column for a person. Not measured, read in the code: places come from map services (src/scripts/backfill-canonical-places.ts:55, src/routes/placesCanonical.ts:76). A place tagged in a post that is not on the list yet is added with the name and the position from that post (src/routes/posts.ts:1077, src/lib/places/placeResolve.ts:623). Administrators only change the picture (src/routes/adminPlaceImages.ts:366 and :522). Ruling 2, PLA-5. It names nobody.

## `roam_bulletin_versions`

Would stay without the person.

- **Holds:** The latest entry rule that a venue published
- **Why:** It is a fact about a place. Nobody is named in it.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: somebody else's row that hangs on places untouched; written at src/migrations/4241_roam_delivery_sources.sql:29. The stored rule holds city, version, minimum time and end date (src/routes/roamOutings.ts:833), and not who published it. The database does it: no column names a person, and the row goes with its place. Ruling: knowledge of the community stays, the name goes (owner, 23 August 2026).

## `trail_content_suggestions`

Would stay without the person.

- **Holds:** Suggestions that somebody's content belongs in a Trail, and the answers
- **Why:** A suggestion that you made to somebody else stays without your name. Suggestions about your own content go.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** If the owner of the content leaves, the person who made the suggestion gets no answer.
- **Shown by:** measured: owner_id gone, suggested_by unnamed; written at src/services/trails/TrailService.ts:2448-2450. The database does it: the key of suggested_by empties the name of the person who suggested it, and the key of owner_id takes the row along. Answered ones are meant to go after 90 days, and that job is switched off (src/migrations/4048_discovery_history_retention.sql:139). Ruling: knowledge of the community stays, the name goes (owner, 23 August 2026).

## `trail_edges`

Would stay without the person.

- **Holds:** Links between two Trails, and who proposed them
- **Why:** A link between two Trails helps everybody. Who proposed it is not needed.
- **What is done:** `declared_by` is emptied.
- **Shown by:** measured: declared_by left; written at src/services/trails/TrailService.ts:2398-2399 and src/migrations/3486_trail_moderation_audit.sql:458 (by the team). The note at src/migrations/3486_trail_moderation_audit.sql:101 only asks that the link outlives the account. Ruling: knowledge of the community stays, the name goes (owner, 23 August 2026).

## `trail_health_snapshots`

Would stay without the person.

- **Holds:** Numbers about a Trail, such as how fresh and varied its content is
- **Why:** These are numbers about a Trail. Nobody is named in them.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: somebody else's row that hangs on trails untouched; written at src/services/trails/TrailService.ts:1848 and 1865. The stored numbers are nine shares between 0 and 1 (src/lib/discoveryTrailHealth.ts:145-232), without any id. The database does it: no column names a person, and the row goes with its Trail.

## `trail_itinerary_layouts`

Would stay without the person.

- **Holds:** The order of places on a public Trail, and who set it
- **Why:** The order of places is knowledge that others may use. Your name is not needed for it.
- **What is done:** `author_id` is emptied.
- **Who else notices:** Travellers, already today: once the creator of a Trail is gone, the app shows its order of places to nobody, and plans made with it can no longer be agreed or paid.
- **Not certain:** Whether the order of places should stay open without its creator was never asked. By the ruling of 23 August 2026 it should. Not for the step. For the ruling: the app shows an order of places, and accepts a plan made with it, only while the creator of the Trail has an active account (src/migrations/4273_trail_layout_editor.sql:19, src/migrations/4277_trail_personal_routes.sql:24). Both checks have to accept a Trail whose creator is gone. Until then the row stays and serves nobody.
- **Shown by:** measured: author_id left; written at src/migrations/4273_trail_layout_editor.sql:51 by the creator of the Trail or an administrator. The step empties the column, and it is loosened with it, because it may not be empty today. A number would be the same on every Trail of this person and would tie those Trails together again. Only the writer itself reads the column (line 43), and nothing breaks when it is empty. Deleting the row would also delete the plans that others built on it (src/migrations/4269_whole_trail_reviews.sql:12). Ruling: knowledge of the community stays, the name goes (owner, 23 August 2026).

## `trail_relations`

Would stay without the person.

- **Holds:** Which Trails are connected, worked out from links and shared content
- **Why:** It only connects Trails with each other. Nobody is named in it.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: somebody else's row that hangs on trails untouched, somebody else's row that hangs on trails untouched; written at src/migrations/3416_trail_relations_projection.sql:171 from the links between Trails and from what they have in common. The database does it: no column names a person, and the row goes with its Trails.

## `trails`

Would stay without the person.

- **Holds:** Themed Trails: title, description, place, who started and who approved them
- **Why:** An approved Trail belongs to everybody and stays without your name. A Trail that still waits or was refused goes, unless somebody else already took part in it or reported it.
- **What is done:** The rows go where `created_by` is the person, only where `review_state` is `pending` or `rejected`, and no row of `trail_follows` whose `trail_id` is its `id` names somebody else in `user_id`, and no row of `content_trails` whose `trail_id` is its `id` names somebody else in `contributor_id`, and no row of `trail_content_suggestions` whose `trail_id` is its `id` names somebody else in `suggested_by`, and `trail_reports` has no row whose `trail_id` is its `id`.
- **Who else notices:** Followers keep an approved Trail. Nobody can change its order of places any more, not even the team, and plans that travellers made with it can no longer be agreed or paid.
- **Shown by:** measured: created_by unnamed, reviewed_by unnamed; written at src/migrations/3977_trail_review_before_visible.sql:252. A Trail that waits or was refused is shown to its creator only (src/services/trails/TrailService.ts:150-153). Without the step it stays in the queue of the team without a name (src/services/trails/trailReview.ts:66) and could still be approved and published after the person is gone. The database already takes both names off. Trails that were proposed before the team began to approve them were public at first and were then set back to waiting (src/migrations/3977_trail_review_before_visible.sql:87). A waiting or refused Trail without its creator would also stand in the way of a similar one that somebody else proposes (src/migrations/3415_trail_proposal_serialised.sql:375). If somebody else follows such a Trail, added or suggested something for it, or if it was ever reported, the Trail stays without the name, and the report stays too. The reports are asked by their own number (id), so every report counts: one whose reporter has left names nobody any more and would be missed otherwise. Reports stay when the reporter leaves (owner, 23 August 2026, src/migrations/2135_deletion_blocking_fks.sql:158). Ruling: knowledge of the community stays, the name goes (owner, 23 August 2026), and what only concerns the person goes.

## `universal_stamp_catalog`

Would stay without the person.

- **Holds:** The stamps that can be earned, by city and country.
- **Why:** The stamp of a city is there for everybody and names nobody.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: the row stays. No column for a person. Written at src/lib/stamps/StampCatalogService.ts:277, src/lib/stamps/reconcileStampCatalog.ts:247 and src/routes/stampCatalog.ts:477, and by the database function upsert_city_stamp (src/migrations/0187_upsert_city_stamp_reconcile.sql:4), with names of cities and countries, a count and a state. The table has room for a position, but an award hands over only the city and the country (src/services/passport/StampAwardEngine.ts:553, src/services/passport/PassportStampService.ts:182). The administrators behind the artwork stand in stamp_artwork_versions. It names nobody.

## `place_top_contributors`

Would go. One of the 312 undecided tables.

- **Holds:** The three members with the most public posts at a place.
- **Why:** The entry is nothing but your name beside a place, so it goes. The list is made again from the posts that remain.
- **What is done:** The rows go where `user_id` is the person.
- **Shown by:** measured: the row stays and user_id still names the person, because the column has no link to the account. Written at src/lib/places/placeCollectionsWorker.ts:299, read for the public page of a place at src/routes/placeLiving.ts:176. The job drops a name only when it works on that place again (src/lib/places/placeCollectionsWorker.ts:266), and it runs only where PLACE_COLLECTIONS_WORKER_ENABLED is set (src/index.ts:317). PLA-3, src/lib/d6Classifications.ts:74-78, src/lib/deletion/leftoverIds.ts:88.

## `hidden_gem_contributions`

Goes already.

- **Holds:** Notes of travellers that a hidden gem is closed, crowded or still good.
- **Why:** What you noted about hidden gems goes with your account.
- **Who else notices:** Other travellers lose the hint, for example that a place is closed. If the person added the gem, everybody else's notes about it go too, because the gem goes (PLA-2).
- **Not certain:** Ruling 2 would also allow to keep the fact without the name. But the app counts different people here (src/services/hiddenGems/HiddenGemContributionService.ts:234), and that count needs the account.
- **Shown by:** measured: user_id gone, gem_id gone. Written at src/services/hiddenGems/HiddenGemContributionService.ts:104: one of nine fixed notes and a text of at most 500 characters. The public policy names Hidden Gems contributions among the content that goes (PRO-1, PRO-2), and single reports about places go as well (PLA-4).

## `local_guide_profiles`

Goes already. One of the 312 undecided tables.

- **Holds:** The page of a local guide: cities, short text, level and approval.
- **Why:** It is about you as a guide. It goes with the account.
- **Who else notices:** Hidden gems that this guide checked keep their mark, but no longer show who checked them.
- **Shown by:** measured: user_id gone. Written at src/services/hiddenGems/LocalGuideService.ts:68, :128, :215 and :258. That a guide was suspended goes as well. A new account starts again as an applicant (:74), and an administrator has to approve it (:258). A gem shows its guide by this row (src/routes/hiddenGems.ts:806-809). Ruling 1. No source names the table (PLA-6).
