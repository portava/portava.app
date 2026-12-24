# Own things

**Suggestion:** They go with the account: profile, settings, posts, photos, stories, stamps, saved things and friends.

**Why:** They only concern the person who leaves. Almost all of it goes already. What is new: what still stands in the lists of other people goes too.

99 tables: 78 go already, 21 would go. **Not approved.**

[All groups](../proposals.md). Digest `b2e508903ba6280c3a6c9c26338ff4d0979f21f4111540b1242e4c2a20c34742`.

Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.

## `collection_items`

Would go. One of the 312 undecided tables.

- **Holds:** What people saved in their collections: posts, places, trips and profiles.
- **Why:** What you saved goes with your collections. If others saved your profile, that entry goes as well, because there is no profile any more.
- **What is done:** The rows go where `entity_id` is the person.
- **Who else notices:** People who saved the profile have one entry less.
- **Shown by:** measured: collection_id gone. Not measured: a saved profile is an entry in the collection of somebody else that holds the person's id in entity_id (src/routes/collections.ts:40, :764; offered at travel-buddy-standalone/src/components/TravelerRow.tsx:204; older ones were copied over by src/migrations/0069_collections.sql:95). entity_id has no key, and src/lib/deletion/leftoverIds.ts does not list it. The step deletes every entry whose entity_id is the person; no post, place or trip has that number. The same people in user_saves already go by their key (POS-18). POS-14 says that these entries go already; that is true for the person's own collections. Entries of others about a deleted post stay and lead nowhere; GEN-14 leaves those to a person. The trigger on this table looks only at hidden gems.

## `content_stamps`

Would go. One of the 312 undecided tables.

- **Holds:** Stamps people gave to posts, places, profiles and other things.
- **Why:** The stamps you gave go with your account. Stamps that others put on your profile go as well, because there is no profile any more.
- **What is done:** The rows go where `entity_id` is the person.
- **Who else notices:** People who stamped the profile. They see nothing of it afterwards anyway.
- **Shown by:** measured: user_id gone. Not measured: a stamp on a profile or a Buddy page is a row of somebody else that holds the person's id in entity_id (src/routes/contentStamps.ts:404, :439; sent by travel-buddy-standalone/app/u/[username].tsx:801 and travel-buddy-standalone/app/(rent-a-buddy)/buddy/[id].tsx:233). Written at src/services/stamps/ContentStampService.ts:96. entity_id has no key, and src/lib/deletion/leftoverIds.ts does not list it. The step deletes every row whose entity_id is the person; no post, place or trip has that number. Stamps of others on a deleted post stay and lead nowhere; GEN-14 leaves those to a person. Ruling 1, POS-5 for the same kind of reaction.

## `content_translations`

Would go.

- **Holds:** Translations of posts, comments, events, trips and profile texts.
- **Why:** A translation says the same as the text you wrote, so it goes with it.
- **What is done:**
  1. The rows go where `entity_id` leads to a row of `posts` whose `author_id` is the person.
  2. The rows go where `entity_id` leads to a row of `posts_comments` whose `user_id` is the person.
  3. The rows go where `entity_id` leads to a row of `events` whose `host_id` is the person.
  4. The rows go where `entity_id` leads to a row of `trips` whose `owner_id` is the person.
  5. The rows go where `entity_id` is the person.
  6. Also right after the start of the deletion, before any content goes.
- **Not certain:** How many rows production has. Emptying the whole table for everybody and removing it would be simpler, and nobody would lose anything.
- **Shown by:** NOT measured, because no column names a person: entity_id is a post, a comment, an event, a trip, or for a profile text the account itself (supabase/migrations/20260810_content_translations.sql:10). There is no key and no step of the deletion. In the current code nothing writes or reads these rows any more (src/services/contentTranslation.ts:256 has no caller), so what is there comes from earlier versions of the server. Posts and comments are gone at the end, so this has to run at the first moment as well.

## `external_place_references`

Would go.

- **Holds:** Where an entry for a place came from: a map service or a post.
- **Why:** When a post of yours put a place on the list, a note still ties the two together. That note goes with the post. Notes about map services name nobody and stay.
- **What is done:**
  1. The rows go where `provider_place_id` leads to a row of `posts` whose `author_id` is the person.
  2. Also right after the start of the deletion, before any content goes.
- **Shown by:** measured: the row stays, because it hangs on the place. Not measured, read in the code: a place tagged in a post gets a row with the provider user and post:<number of the post> (src/lib/places/placeResolve.ts:691-692, written at :646, called from src/routes/posts.ts:1077 and src/lib/places/postPlaceBackfillWorker.ts:98). When others wrote under a post, it stays as an empty remainder, and 2141 empties every form of place in it. This row still leads from that remainder to the place. The step takes only rows of posts of this person. The posts go early in the deletion (src/services/accountDeletion/AccountDeletionService.ts:1001), so this also runs before that. It is switched on by the record of production of 24 October 2026 (src/test/fixtures/productionFeatureFlags20261024.json:161). Ruling 3, 2141, POS-4.

## `friend_requests`

Would go. One of the 312 undecided tables.

- **Holds:** Who asked whom to be friends, when, and the answer.
- **Why:** A friend request only has a meaning between two accounts. Those you sent go, and so do those you got.
- **What is done:**
  1. The rows go where `requester_id` is the person.
  2. The rows go where `recipient_id` is the person.
- **Who else notices:** The other person: the request disappears from their list.
- **Shown by:** measured: requester_id left, recipient_id left; neither has a key to the account. Written at src/routes/friends.ts:176 and src/routes/follows.ts:157: two ids, a status and dates, no text. The owner's rulings, applied to this very table, say delete it on both sides (src/lib/d6Classifications.ts:94, CIR-6). src/lib/deletion/leftoverIds.ts:63.

## `highlight_resurfacing_preferences`

Would go.

- **Holds:** What or whom somebody does not want to be reminded of.
- **Why:** Your own choices go. If somebody chose not to be reminded of you, that entry goes too, because it has nothing left to do.
- **What is done:** The rows go where `subject_id` is the person.
- **Who else notices:** Whoever hid this person loses an entry without effect.
- **Shown by:** measured: owner_id gone, subject_id left. For the choice to hide a person, subject_id is the id of somebody else, as text (src/migrations/3993_owner_resurfacing_policy.sql:197). Written at src/services/highlights/highlightControlWrites.ts:274. src/lib/deletion/leftoverIds.ts:78 proposes the same. POS-7.

## `media_assets`

Would go. One of the 312 undecided tables.

- **Holds:** The record of every photo and video: file, size, caption and state.
- **Why:** Your photos and videos go with the account. The record goes only after the file itself is gone.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** Shared trips, events and albums that showed the photo. A post of the official account loses its pictures when the administrator who made it leaves, because they are stored as that administrator's own (src/migrations/4010_official_post_media_registration.sql:80).
- **Not certain:** Only for a record that names a file of somebody else. The deletion stops there for good, and since 4041 nobody can correct such a record. This is open decision 9 of the owner (docs/qualification/claude-erasure-reconciliation/README.md:392), and both ways that change something need a migration.
- **Shown by:** measured: owner_user_id held, uploader_user_id held, because the made-up row names a file that does not carry the person's id. For real files the deletion has its own step: files first, then the record (src/services/accountDeletion/AccountDeletionService.ts:580, src/services/accountDeletion/accountMediaDeletion.ts:176), and it checks twice more that none is left (src/services/accountDeletion/AccountDeletionService.ts:1569, :1615). Written at src/lib/mediaAssets.ts:511, with the owner as uploader (:382). No step of a proposal is needed. POS-11. The deletion does it itself, in the steps for files and media records.

## `media_generation_jobs`

Would go.

- **Holds:** Pictures and videos somebody asked the app to draw, with their own wording.
- **Why:** The request and the draft are yours alone. They go as soon as the draft and the copy at the outside service are removed.
- **What is done:** The rows go where `owner_user_id` is the person, only where `state` is `deleted`.
- **A lawyer has to confirm:** Whether the outside picture service has to confirm that its copy of the request and of the result was deleted.
- **Not certain:** Another branch is changing this table right now. This is a proposal for its state today. Until that step in the server exists, the row of a draft that was not cleaned up yet stays, with the person's id. To remove all rows at once would be worse: nobody would know afterwards which file and which copy at the outside service to delete. No change of the database, but a step in the server before this one: ask for the removal of every draft that is still there, and wait until the job has set each one to "deleted". The request and the job exist (src/lib/media/generation/service.ts:71, :138), and the deletion does not use them. It has to happen before the account is gone: a draft that was sent out without an answer is not cleaned up any more once its owner cannot be read (src/lib/media/generation/service.ts:131).
- **Shown by:** measured: owner_user_id left, it has no key. Written by media_generation_reserve (src/migrations/4025_higgsfield_generation_jobs.sql:67), changed at src/lib/media/generation/service.ts:110. provider_input holds the wording until the job is finished, and storage_path begins with the person's id. Drafts end after 7 days (src/lib/media/generation/service.ts:26), but the row stays for good, even when its state is "deleted". The row is the only link to the private file and to the copy at the outside service. The state "deleted" is set only when both are gone (src/lib/media/generation/service.ts:124, :147), so the step takes only such rows. src/lib/deletion/leftoverIds.ts:68 proposes to remove them all; the deletion record says that this table has no deletion step yet (docs/qualification/claude-erasure-reconciliation/README.md:437). Ruling 1.

## `media_stamp_reactions`

Would go. One of the 312 undecided tables.

- **Holds:** Who put a stamp on a photo or video in the feed.
- **Why:** Your reaction to somebody else's post goes with your account.
- **What is done:** The rows go where `user_id` is the person.
- **Who else notices:** The author of the post has one stamp less.
- **Shown by:** measured: user_id left, it has no key; post_id gone. Written at src/routes/mediaFeed.ts:2534. The owner's rulings as applied say erase (POS-5, src/lib/d6Classifications.ts:99); src/lib/deletion/leftoverIds.ts:66 proposes the same. The number shown is counted from the rows (src/routes/mediaFeed.ts:2195) and corrects itself.

## `memories`

Would go.

- **Holds:** Memories: title, text, place, dates, and who may or may not see them.
- **Why:** Your own memories go. Where somebody else chose you or shut you out for one of theirs, you are taken off that list.
- **What is done:**
  1. The person is taken out of `allowed_user_ids`.
  2. The person is taken out of `hidden_user_ids`.
- **Who else notices:** People the memory was shared with no longer see it.
- **Shown by:** measured: owner_id gone (step at src/services/accountDeletion/AccountDeletionService.ts:1171), allowed_user_ids left, hidden_user_ids left. Written at src/routes/memories.ts:536, :2851, :3787, src/routes/telegraphMemory.ts:161, src/services/memory/episodeCandidates.ts:748 and by memory_kernel_execute (src/migrations/3913_memory_kernel_tag_block_gate.sql:316). An empty list of allowed people means nobody, not everybody (src/services/memory/memoryReadPolicy.ts:126), so nothing becomes more visible. The one trigger that runs on every change of a memory does nothing when only these two lists change (src/migrations/3991_memory_video_segments.sql:84). The person's own memories go with a step, and the database does it once more with the account. The two steps here are about memories of other people. src/lib/deletion/leftoverIds.ts:80 proposes the same. POS-9.

## `passport_postcards`

Would go. One of the 312 undecided tables.

- **Holds:** Postcards in the passport: photo, note and place, made from a post.
- **Why:** Your postcards go with the account. If you work for the team and withdrew the stamp on somebody else's postcard, only your name goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: user_id gone, post_id gone, stamp_revoked_by unnamed by its key (src/migrations/2138_profiles_fk_convergence_prep.sql:104); no code fills it today, older entries are possible. The database does it. Written at src/routes/postcards.ts:1214 and src/routes/posts.ts:807. A postcard goes also when an empty remainder of its post stays. POS-12, POS-14.

## `place_ai_summaries`

Would go.

- **Holds:** A short summary of what several posts say about a place.
- **Why:** The summary was written from the words of your posts, among others. Once one of them is gone, the app no longer shows it, so nobody needs it.
- **What is done:**
  1. The rows go where `post_ids_used` leads to a row of `posts` whose `author_id` is the person.
  2. Also right after the start of the deletion, before any content goes.
- **Shown by:** measured: the row stays, because it hangs on the place. Not measured, read in the code: it holds a text made from up to ten posts, and the numbers of those posts (src/lib/places/placeAiSummary.ts:165-170). The step finds it by these numbers. Three posts are enough for a summary (:104), and nothing asks whether they come from different people. It is shown only while every one of them is still there and unchanged (src/lib/places/placeLivingCommunity.ts:126-127). When somebody opens the page again, a new one is written from the posts that remain (src/routes/placeLiving.ts:293). The posts go early in the deletion (src/services/accountDeletion/AccountDeletionService.ts:1001), so this also runs before that. Rulings 1 and 3; 2141 empties a post in every form.

## `place_best_of`

Would go.

- **Holds:** The most liked posts of a place, stored ready to show.
- **Why:** The list holds copies of your posts, with their words and pictures. It goes, and the app chooses again from the posts that remain.
- **What is done:**
  1. The rows go where `top_videos` names somewhere inside a row of `posts` whose `author_id` is the person.
  2. The rows go where `top_photos` names somewhere inside a row of `posts` whose `author_id` is the person.
  3. The rows go where `top_viewpoints` names somewhere inside a row of `posts` whose `author_id` is the person.
  4. The rows go where `food_nearby` names somewhere inside a row of `posts` whose `author_id` is the person.
  5. The rows go where `top_experiences` names somewhere inside a row of `posts` whose `author_id` is the person.
  6. Also right after the start of the deletion, before any content goes.
- **Shown by:** measured: the row stays, because it hangs on the place. Not measured, read in the code: each entry holds the number of a post, its text and the address of its picture (src/lib/places/placeCollectionsWorker.ts:127-142, written at :541). The steps go by the number of the post, so they find every copy. The number of the account stands only in the address of a small preview picture (src/routes/posts.ts:746 with :231), because the post keeps only outside addresses of its pictures (:718), so it would miss a post without a preview. The posts go early in the deletion (src/services/accountDeletion/AccountDeletionService.ts:1001), so this also runs before that. Nothing is lost with the row: without it the page asks the posts themselves (src/lib/places/placeCollections.ts:223). A job makes the lists again only where PLACE_COLLECTIONS_WORKER_ENABLED is set (src/index.ts:317). Rulings 1 and 3.

## `place_living_cache`

Would go.

- **Holds:** The finished page of a place, with its posts and top contributor.
- **Why:** The stored page can hold your name, your picture and your posts. It goes, and it is made again when somebody opens the page.
- **What is done:**
  1. The rows go where `place_id` leads to a row of `posts` by its `canonical_place_id` whose `author_id` is the person.
  2. The rows go where `payload` names somewhere inside a row of `posts` whose `author_id` is the person.
  3. The rows go where `payload` has the person somewhere inside.
  4. Also right after the start of the deletion, before any content goes.
- **Not certain:** A page that somebody opens in the minutes while the deletion runs can be stored again with a post that has no picture. No step finds it then. It is replaced when the page is opened the next time.
- **Shown by:** measured: the row stays, because it hangs on the place. Not measured, read in the code: the stored page holds the number, the name and the picture of the member with the most posts (src/routes/placeLiving.ts:396-400), the texts and pictures of posts (:316-319, :342-345), and numbers of authors (:346, and :680 for a post whose place is hidden). Written at :497 and :520. It is only replaced when somebody opens the page again, so without that it stays for good. Three steps, because each finds pages that the others miss. By the place of a post: also a page that holds only the summary written from it. By the number of a post: a page stored under the older number of a joined place (:499, :523), or a post that was taken off the place later (src/routes/adminPlaceMismatch.ts:150). By the number of the account: the top contributor, and a page stored again while the deletion runs. The posts go early in the deletion (src/services/accountDeletion/AccountDeletionService.ts:1001), so this also runs before that. The page checks every post before it shows it (src/lib/places/placeLivingCommunity.ts:108), so this is about what is stored, not about what is seen. These pages are switched on by the record of production of 24 October 2026 (src/test/fixtures/productionFeatureFlags20261024.json:244). The row can be lost without harm: 2293 emptied the whole table once (src/migrations/2293_purge_leaky_place_top_contributors.sql:106). Rulings 1 and 3.

## `portava_featured`

Would go. One of the 312 undecided tables.

- **Holds:** Posts the team shows as featured, and who approved them.
- **Why:** A featured post of yours leaves the list, also when an empty remainder of it has to stay for the replies of others. If you work for the team, only your name goes from the posts you approved, and they stay featured.
- **What is done:**
  1. The rows go where `post_id` leads to a row of `posts` whose `author_id` is the person.
  2. Also right after the start of the deletion, before any content goes.
- **Who else notices:** Visitors of the featured page: the post is no longer there.
- **Shown by:** measured: approved_by unnamed by its key, post_id gone when the post is deleted. Not measured: when others replied to the post or reported it (src/migrations/4378_account_post_progress.sql:26), an empty remainder stays and is still featured, because tombstone_post does not touch this table (src/migrations/2141_post_tombstones.sql:88). The public page would then show the words "Post removed." (src/routes/featured.ts:114, :143). The step finds the entries through the posts of the person. So it has to run at the start of the deletion, while the posts still name their author ("first"). Written at src/routes/adminFeatured.ts:442, :772. ADM-1, POS-1, POS-17.

## `post_event_links`

Would go. One of the 312 undecided tables.

- **Holds:** To which event the author linked a post.
- **Why:** The link belongs to your post and goes with it, also when an empty remainder of the post has to stay for the replies of others.
- **What is done:**
  1. The rows go where `post_id` leads to a row of `posts` whose `author_id` is the person.
  2. Also right after the start of the deletion, before any content goes.
- **Shown by:** measured: post_id gone when the post is deleted. Not measured: when others replied to the post or reported it (src/migrations/4378_account_post_progress.sql:26), an empty remainder stays, and the link still says at which event it was made, because tombstone_post does not touch this table (src/migrations/2141_post_tombstones.sql:88). The step finds the entries through the posts of the person. So it has to run at the start of the deletion, while the posts still name their author ("first"). Written at src/lib/mediaEventLinks.ts:139 and src/routes/postcards.ts:401, :1540, only for the author's own post. It names no person. Ruling 3 (as small as possible), POS-1.

## `stamp_award_events`

Would go. One of the 312 undecided tables.

- **Holds:** When and why somebody was given a stamp or lost it, and by whom.
- **Why:** The log of your own stamps goes with them. If somebody else earned a stamp through you, their entry stays, and a random number takes your place.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `source_id`, the same one as in the other tables with `stamp_source`.
  2. A number that leads to nobody takes the place of the person in `idempotency_key` where it has the person somewhere inside, the same one as in the other tables with `stamp_source`.
- **Not certain:** The stamps and the log of awards belong together, so both should get the same answer. POS-13 forbids changing old stamp records in bulk without approval. This changes only single rows that name a person who leaves.
- **Shown by:** measured: user_id gone, admin_id unnamed by its key. Not measured: an award for followers holds the other person in source_id and once more at the end of idempotency_key (src/routes/follows.ts:235, :239, src/services/passport/StampAwardEngine.ts:152, :409). Neither has a key to a person, and src/lib/deletion/leftoverIds.ts does not list them. The key text has to be filled and different in every row, so only the id inside it changes. The stamp itself gets the same number, because the code compares the two (src/services/passport/StampAwardEngine.ts:1164). The person's own rows go with the account: the database does it. The steps are about stamps of other people. ADM-1, POS-12, GEN-2.

## `stories`

Would go.

- **Holds:** Stories: photo or video, caption, place, and who may or may not see them.
- **Why:** Your own stories go. Where somebody else chose you or shut you out for one of theirs, you are taken off that list.
- **What is done:**
  1. The person is taken out of `allowed_user_ids`.
  2. The person is taken out of `hidden_user_ids`.
- **Not certain:** A story that was hidden from this person alone can be saved as a highlight afterwards, which was refused before (src/lib/storyHighlightVisibility.ts:219). That harms nobody.
- **Shown by:** measured: owner_id gone (step at src/services/accountDeletion/AccountDeletionService.ts:1191), allowed_user_ids left, hidden_user_ids left. Written at src/routes/stories.ts:367. An empty list of allowed people means nobody (src/routes/stories.ts:237), so nothing becomes more visible. The person's own stories go with a step, and the database does it once more with the account. The two steps here are about stories of other people. src/lib/deletion/leftoverIds.ts:81 proposes the same. POS-8.

## `trip_reservation_calendar_reviews`

Would go.

- **Holds:** Whether a booking counts as busy time in its owner's calendar.
- **Why:** It is about your own booking.
- **What is done:** The rows go where `owner_id` is the person.
- **Shown by:** measured: owner_id left, because the made-up booking belonged to somebody else. In real rows the owner is always the owner of the booking (trip_reservation_calendar_review, src/migrations/4295_trail_imported_commitments.sql:26), so the row goes with it. The step makes sure. Ruling R1.

## `user_friendships`

Would go. One of the 312 undecided tables.

- **Holds:** Who is friends with whom, and since when.
- **Why:** A friendship is between two accounts. It ends when one of them is gone.
- **What is done:**
  1. The rows go where `user_a` is the person.
  2. The rows go where `user_b` is the person.
- **Who else notices:** Their friends: one friend fewer in the list and in the count.
- **Shown by:** measured: user_a left, user_b left; neither has a key to the account. Written at src/routes/friends.ts:164 and :240, src/routes/follows.ts:144 and src/routes/requests.ts:333: two ids, a date and the number of the request. No source rules on this table itself. The closest ruling is the one on friend requests (CIR-6). src/lib/deletion/leftoverIds.ts:64.

## `user_stamps`

Would go. One of the 312 undecided tables.

- **Holds:** The stamps somebody earned: which, where, when and through what.
- **Why:** Your own stamps go. If somebody else earned a stamp through you, for example as a new follower, it stays, and a random number takes your place.
- **What is done:** A number that leads to nobody takes the place of the person in `source_id`, the same one as in the other tables with `stamp_source`.
- **Not certain:** The stamps and the log of awards belong together, so both should get the same answer. POS-13 forbids changing old stamp records in bulk without approval. This changes only single rows that name a person who leaves.
- **Shown by:** measured: user_id gone, awarded_by_admin_id unnamed by its key. Not measured: a stamp for followers, or for following others, holds the other person in source_id (src/routes/follows.ts:235, :239, src/services/passport/StampAwardEngine.ts:444). source_id has no key, no trigger reacts to it, and src/lib/deletion/leftoverIds.ts does not list it. A random number and not an empty column: the table allows one valid stamp for each source (src/migrations/2076_user_stamps_unique.sql:72), and some people can have two follower stamps from before src/migrations/4381_stamp_non_repeatable_once.sql:4. Emptied one after the other, the two would collide and stop the second deletion. recalculateForUser compares the source with the log of awards (src/services/passport/StampAwardEngine.ts:1164, :1185), so both tables get the same number. The person's own rows go with the account: the database does it. The step is about stamps of other people. POS-3, POS-12, GEN-2.

## `call_preferences`

Goes already. One of the 312 undecided tables.

- **Holds:** Who may call them, and which kinds of calls they want.
- **Why:** These are your own settings. Nobody else needs them.
- **Shown by:** measured: user_id gone; written at src/routes/calls.ts:228; rule 1.

## `circle_age_settings`

Goes already. One of the 312 undecided tables.

- **Holds:** The age limit they set for their circle.
- **Why:** It is a setting of your own circle.
- **Shown by:** measured: owner_id gone; written at src/routes/circleAgeSettings.ts:100; rule 1.

## `circle_context_settings`

Goes already. One of the 312 undecided tables.

- **Holds:** Whether they share their place with the people of one trip or event.
- **Why:** These are your own settings for sharing your place.
- **Shown by:** measured: user_id gone; written at src/routes/circle.ts:805, 1328, 1372, for all people of a trip or event by an administrator (circle.ts:2137), and by set_account_self_deactivation (src/migrations/4040_account_recovery_authority.sql); rule 1.

## `circle_member_visibility_overrides`

Goes already. One of the 312 undecided tables.

- **Holds:** Whom they hide from on one trip or event, or do not want to see.
- **Why:** It is about two people. Once one of them is gone, there is nothing left to hide.
- **Shown by:** measured: user_id gone; target_user_id gone; made in src/migrations/0108_circle_schema_tracked.sql:250; no writer found in the server, read at src/lib/mediaVisibility.ts:252, 261; rule 1.

## `circle_visibility_settings`

Goes already. One of the 312 undecided tables.

- **Holds:** How exactly they share their place, and when they agreed to it.
- **Why:** These are your own settings and your own consent.
- **Shown by:** measured: user_id gone; written at src/routes/circle.ts:572, 667; rule 1.

## `close_friends`

Goes already. One of the 312 undecided tables.

- **Holds:** Whom they marked as a close friend, for stories only these people see.
- **Why:** Your list goes with the account, and you are taken off the lists of others.
- **Who else notices:** Somebody who had marked this person: one entry fewer on their list.
- **Shown by:** measured: owner_id gone; friend_user_id gone. Written at src/routes/closeFriends.ts:149, two ids. Read for the audience of a story (src/routes/stories.ts:129). No source names the table (CIR-7). Ruling 1.

## `collections`

Goes already. One of the 312 undecided tables.

- **Holds:** The names, covers and order of somebody's collections.
- **Why:** They are your own collections. They go with the account.
- **Shown by:** measured: owner_id gone. Written at src/routes/collections.ts:83, :214. The default collection refuses a DELETE, so a step releases it first (src/services/accountDeletion/AccountDeletionService.ts:1644). A cover can no longer be somebody else's file (src/routes/collections.ts:187, :285), and the app never sends one. POS-14.

## `compass_sense_settings`

Goes already. One of the 312 undecided tables.

- **Holds:** How often the assistant may send hints, and about what.
- **Why:** These are your own settings. They go with the account.
- **Shown by:** measured: user_id gone. Written at src/compass/CompassSenseEngine.ts:211, one row per person. Ruling 1, NOT-3.

## `compass_settings`

Goes already. One of the 312 undecided tables.

- **Holds:** What the assistant may use, such as location, trips and history.
- **Why:** These are your own settings. They go with the account.
- **Shown by:** measured: user_id gone. Written at src/routes/compass.ts:3642, switches and dates only. When the row goes, a trigger also ends the person's permission to learn from the menu of events (src/migrations/4261_event_menu_publication.sql:178). Ruling 1, NOT-3.

## `delayed_post_location_events`

Goes already. One of the 312 undecided tables.

- **Holds:** When and where a post was held back until the person had left the place.
- **Why:** It shows your movements around a post. It goes with the account.
- **Shown by:** measured: user_id gone, post_id gone; written at src/lib/delayedPostPublisher.ts:121 and :235, src/routes/location.ts:680 (with the exact point) and src/routes/posts.ts:1189, always with the author. POS-4.

## `discovery_place_saves`

Goes already. One of the 312 undecided tables.

- **Holds:** Which places the person saved, and when.
- **Why:** It is your own list. It goes with the account.
- **Not certain:** Beside a place that a member added, the number of saves is not lowered. Beside a place from the map it is, when the wishlist goes (src/services/accountDeletion/AccountDeletionService.ts:1210, src/migrations/4086_sync_discovery_osm_bookmark.sql:42 and :68). The number names nobody.
- **Shown by:** measured: user_id gone. Written by the database function discovery_save_community_place (src/migrations/4355_discovery_community_writes.sql:102), called at src/routes/discovery.ts:3382 and src/routes/wishlist.ts:103, and by sync_discovery_osm_bookmark (src/migrations/4086_sync_discovery_osm_bookmark.sql:3). Ruling 1.

## `discovery_trail_open_preferences`

Goes already.

- **Holds:** Whether the app may remember which Trails the person opens.
- **Why:** It is your own setting. It goes with the account.
- **Shown by:** measured: viewer_id gone. Written by the database function discovery_trail_open_privacy (src/migrations/4055_trail_open_consent.sql:57), called at src/lib/discoveryTrailOpen.ts:56. Ruling 1.

## `event_drafts`

Goes already. One of the 312 undecided tables.

- **Holds:** Events they prepared and did not publish.
- **Why:** Nobody but you has seen it.
- **Shown by:** measured: host_id gone; written at src/routes/events.ts:2101, 2156; pictures named in it are removed first (src/services/accountDeletion/accountFiles.ts:179). A draft of somebody else that is meant for a circle holds the number of the circle and not of its owner (events.ts:8048), so nobody else's draft names the person. Ruling EVE-6.

## `event_media`

Goes already. One of the 312 undecided tables.

- **Holds:** Photos and videos they added to an event, with a caption.
- **Why:** These are your own pictures. They go with your account.
- **Who else notices:** Guests lose the pictures this person added. If the cover of an event is stored here too, its file goes, and the event loses that cover by a step of its own.
- **Shown by:** measured: uploader_id gone; written at src/routes/events.ts:6253, and for the cover of a new event at 1024 and 2328; the files are removed first (src/services/accountDeletion/accountFiles.ts:177); ruling EVE-6, policy PRO-1.

## `event_posts`

Goes already. One of the 312 undecided tables.

- **Holds:** What they wrote on the wall of an event, with pictures.
- **Why:** These are your own posts. They go with your account.
- **Who else notices:** Guests lose these posts.
- **Not certain:** Comments at the same event stay without the name (event_updates). No source explains the difference.
- **Shown by:** measured: author_id gone; written at src/routes/events.ts:6155; the pictures are removed first (src/services/accountDeletion/accountFiles.ts:178); ruling EVE-6, policy PRO-1.

## `event_reminders`

Goes already. One of the 312 undecided tables.

- **Holds:** Reminders they set for an event, with a note.
- **Why:** These are your own reminders. Nobody else sees them.
- **Shown by:** measured: user_id gone; written at src/routes/events.ts:6600, 6650; rule 1.

## `hashtag_usage`

Goes already. One of the 312 undecided tables.

- **Holds:** Which hashtags the person used in posts, comments and messages.
- **Why:** It is a list made from your own texts, so it goes with them.
- **Not certain:** The total beside a hashtag is not lowered. It names nobody.
- **Shown by:** measured: author_id gone. Written by the database function upsert_hashtag_usage_and_increment (src/migrations/0044_tags_hashtags.sql:124), called at src/services/tagging/TaggingService.ts:440 for posts, comments and messages. The row also holds the city and the country of the post. Ruling 1. No source names the table (POS-17).

## `highlight_likes`

Goes already. One of the 312 undecided tables.

- **Holds:** Who liked which highlight.
- **Why:** Your likes go with you. Likes on your highlights go with the highlights.
- **Who else notices:** The owner of a highlight has one like less.
- **Shown by:** measured: user_id gone, highlight_id gone. Written at src/routes/highlights.ts:2544. POS-6.

## `highlight_projection_policies`

Goes already.

- **Holds:** How exactly a highlight may show its place and the people in it.
- **Why:** These are your choices for your own highlights. They go with them.
- **Shown by:** measured: owner_id gone, highlight_id gone. Written at src/services/highlights/highlightControlWrites.ts:517, no text. Ruling 1.

## `highlight_sources`

Goes already.

- **Holds:** From which memory a highlight was made.
- **Why:** The link goes with your highlight.
- **Shown by:** measured: highlight_id gone. Written at src/services/highlights/highlightSources.ts:352, only for memories of the same person (checked at src/routes/highlights.ts:960). It names no person. POS-6.

## `highlight_views`

Goes already. One of the 312 undecided tables.

- **Holds:** Who looked at which highlight, and when.
- **Why:** What you looked at goes with you. Views of your highlights go with the highlights.
- **Who else notices:** The owner of a highlight loses this person from the list of viewers.
- **Shown by:** measured: viewer_id gone, highlight_id gone. Written at src/routes/highlights.ts:2507. POS-6.

## `highlights`

Goes already. One of the 312 undecided tables.

- **Holds:** Highlights: photo or video, caption, place, and who may see them.
- **Why:** Highlights are your own content. They go with the account, together with their likes, views and replies.
- **Who else notices:** Everybody who could see the highlight. Reports about it go with it, because they lead nowhere without it.
- **Shown by:** measured: owner_id gone. Written at src/routes/highlights.ts:1041, src/routes/stories.ts:927 and by highlight_create_execute (src/migrations/3677_highlight_lifecycle_events.sql:214). The address of somebody else's file is refused (src/routes/highlights.ts:918). The files are collected before (src/services/accountDeletion/accountFiles.ts:172). POS-6. The note that no highlight is erased (src/lib/deletion/handNotes.ts:62) is out of date.

## `location_preferences`

Goes already. One of the 312 undecided tables.

- **Holds:** The settings for sharing a location.
- **Why:** These are your own settings. They go with the account.
- **Shown by:** measured: user_id gone; written at src/routes/locationPreferences.ts:112 and src/routes/profile.ts:197, only for the signed-in person. LOC-1.

## `map_pins`

Goes already. One of the 312 undecided tables.

- **Holds:** Pins the person set on the map, with a title and a point.
- **Why:** These are your own notes on the map. They go with the account.
- **Shown by:** measured: owner_id gone; no code writes or reads it today, and apps lost direct access (src/migrations/4399_client_database_access.sql:106). POS-4.

## `media_attachments`

Goes already. One of the 312 undecided tables.

- **Holds:** Which photo or video is shown in which post, memory, trip or event.
- **Why:** The link goes with your photo.
- **Who else notices:** A shared trip, event or album that showed the photo.
- **Shown by:** measured: nothing by itself, because no media record can be made up without its file. The key to the media record cascades, and the deletion removes all those records first (src/services/accountDeletion/accountMediaDeletion.ts:176). Written at src/lib/mediaAssets.ts:786, :706 and src/lib/media/mediaEvidenceLink.ts:196; only the owner of a photo can attach it (src/lib/mediaAssets.ts:857). It names no person. POS-11.

## `media_view_request_optins`

Goes already.

- **Holds:** Whether somebody agreed to be asked for a photo, and in which city.
- **Why:** It is your own agreement. It ends with the account.
- **Shown by:** measured: contributor_id gone. Written at src/services/media/MediaViewRequestService.ts:304. Ruling 1.

## `media_view_requests`

Goes already.

- **Holds:** Questions somebody asked to get a current look at a place.
- **Why:** The questions are yours. They go with the account.
- **Shown by:** measured: requester_id gone. Written at src/services/media/MediaViewRequestService.ts:198. The same question is copied word for word into the list of tasks for contributors (src/services/media/MediaViewRequestService.ts:176, :182). That list has a proposal of its own, which finds the task through this table while it is still there. Ruling 1.

## `memory_items`

Goes already. One of the 312 undecided tables.

- **Holds:** The photos, videos and notes inside a memory.
- **Why:** They belong to your memories and go with them.
- **Shown by:** measured: memory_id gone, source_post_id gone. Written by memory_kernel_execute through insert_memory_media_item (src/migrations/4041_media_recovery_retention.sql:620), deleted by a step at src/services/accountDeletion/AccountDeletionService.ts:1149. An item made from a post can only come from a post of the same person (trigger memory_items_source_post_guard), and the address of somebody else's file is refused (src/routes/memories.ts:2219), so nobody else loses one. POS-9, POS-10.

## `memory_tags`

Goes already. One of the 312 undecided tables.

- **Holds:** Who is tagged in a memory, and whether they agreed.
- **Why:** A tag only says that you were part of a memory. It goes in your own memories and in those of others.
- **Who else notices:** The owner of a memory no longer sees the person in it.
- **Shown by:** measured: tagged_user_id gone, memory_id gone. Written at src/routes/memories.ts:573, :2879 and by memory_kernel_execute (src/migrations/3913_memory_kernel_tag_block_gate.sql:370). The deletion has a step for each side (src/services/accountDeletion/AccountDeletionService.ts:1150, :1164), and a trigger takes the matching link out of memory_relations. POS-7, POS-9.

## `notification_category_preferences`

Goes already. One of the 312 undecided tables.

- **Holds:** For each kind of notice, how they want to get it.
- **Why:** These are your own settings. They go with the account.
- **Shown by:** measured: user_id gone. Written at src/services/notifications/NotificationPreferenceService.ts:299, only for the person. Ruling 1, NOT-3.

## `notification_preferences`

Goes already. One of the 312 undecided tables.

- **Holds:** Which notices they want, their quiet hours and their time zone.
- **Why:** These are your own settings. They go with the account.
- **Shown by:** measured: user_id gone. Written at src/services/notifications/NotificationPreferenceService.ts:173, only for the person. Ruling 1, NOT-3.

## `passport_contribution_events`

Goes already. One of the 312 undecided tables.

- **Holds:** Good marks for the passport: a checked visit, a finished trip, a safe return.
- **Why:** They count only for your own passport and go with it.
- **Shown by:** measured: user_id gone. Written at src/services/passport/PassportContributionService.ts:73, called from src/routes/location.ts:550, src/routes/geofence.ts:845, src/routes/hiddenGems.ts:1017, src/routes/safeReturn.ts:679, src/routes/passportStamps.ts:346 and src/services/passport/tripEndAwards.ts:82. The details hold a city, a country and a category, and nobody else. Ruling 1, POS-17.

## `passport_memories`

Goes already. One of the 312 undecided tables.

- **Holds:** Memories in the passport: title, text, photo, city and date.
- **Why:** They are your own memories. They go with the account.
- **Shown by:** measured: user_id gone. Written at src/services/passport/PassportMemoryService.ts:63, :101 and src/routes/events.ts:4273. The photo is collected before (src/services/accountDeletion/accountFiles.ts:173). Suggested ones name a place and nobody else. A memory of an event copies the title and text the host wrote; it belongs to the guest and stays with the guest, without the host's name. POS-14. The note that this table is left on purpose (src/lib/deletion/handNotes.ts:54) is out of date.

## `passport_memory_sources`

Goes already.

- **Holds:** Which memory belongs to which entry in the passport.
- **Why:** It links two things of yours and goes with them.
- **Shown by:** measured: memory_id gone, passport_memory_id gone. Written only by passport_memory_source_set, which asks that both belong to the same person (src/migrations/4035_passport_memory_source_association.sql:38, :52). Ruling 1.

## `passport_visibility_preferences`

Goes already. One of the 312 undecided tables.

- **Holds:** Which parts of the passport others may see.
- **Why:** These are your own settings. They go with the account.
- **Shown by:** measured: user_id gone. Written at src/routes/passportStamps.ts:659. Ruling 1, POS-17.

## `phone_verification_challenges`

Goes already.

- **Holds:** The phone number they wanted to confirm, and the code, made unreadable.
- **Why:** The number and the code were only needed to confirm your phone.
- **Not certain:** The table says that rows are removed soon after they expire (src/migrations/2142_phone_verification.sql:86-88). Nothing does that. So every number that was ever typed in, also a wrong one of somebody else, stays until the account goes.
- **Shown by:** measured: user_id gone. A step deletes them as well (src/services/accountDeletion/AccountDeletionService.ts:1186). Written at src/services/phoneVerification/PhoneVerificationService.ts:199. Ruling 1.

## `post_destination_references`

Goes already.

- **Holds:** That somebody shared a post to their profile, a memory or a highlight.
- **Why:** What you shared goes with you. If others shared a post of yours, their own card stays and is empty.
- **Who else notices:** Whoever shared a post of this person keeps a card without content.
- **Shown by:** measured: owner_id, memory_item_id, highlight_id and profile_post_id gone; post_id unnamed. Written by share_post_to_destination (src/migrations/4007_post_reference_destinations.sql:134) and share_post_to_profile (src/migrations/4018_profile_post_references.sql:54). It holds no text and no address; the fingerprint is made of the post and the note, not of a person. A step lets go of a share that a kept post still needs (src/services/accountDeletion/AccountDeletionService.ts:1652). Ruling 1.

## `post_edits`

Goes already. One of the 312 undecided tables.

- **Holds:** Earlier and later wording of a post that was changed.
- **Why:** It is your own text. It goes with the account, also when an empty remainder of the post has to stay for the replies of others.
- **Shown by:** measured: user_id gone, post_id gone. Written at src/routes/posts.ts:2465. POS-2 (src/migrations/2135_deletion_blocking_fks.sql:50).

## `post_entity_mentions`

Goes already.

- **Holds:** Where in a post an event or a place is mentioned.
- **Why:** It belongs to the text of your post and goes with it.
- **Shown by:** measured: post_id gone. Written at src/routes/postEntityMentions.ts:72, only events and places, no person. When a post stays empty, a trigger deletes its mentions as well (src/migrations/4375_post_entity_mentions.sql:30). Ruling 1.

## `post_hides`

Goes already. One of the 312 undecided tables.

- **Holds:** Which posts somebody does not want to see.
- **Why:** It is your own choice, and it affects nobody else.
- **Shown by:** measured: user_id gone, post_id gone. Written at src/lib/postHide.ts:55. Ruling 1, POS-17.

## `profile_privacy_settings`

Goes already. One of the 312 undecided tables.

- **Holds:** Who may see which part of their profile, and who may contact them.
- **Why:** These settings only apply to your own profile. They go with the account.
- **Who else notices:** If somebody the team had limited in this way registers again, the limit does not hold for the new account.
- **Shown by:** measured: user_id gone. Written at src/routes/profile.ts:1654 and :1760, and by the functions that hide an account and bring it back (src/migrations/4040_account_recovery_authority.sql:56, :91, :154, :176). An administrator sets some of the same switches as a measure: messages closed, profile hidden, posts hidden (src/routes/admin.ts:1905, :1924, :1943). The record of such a measure is in its own log (moderation_actions), which has its own proposal. Only switches, no text. Ruling 1, NOT-3.

## `profiles`

Goes already. One of the 312 undecided tables.

- **Holds:** The profile: name, pictures, home town, interests, phone number and date of birth.
- **Why:** This is the centre of your account. It goes completely. What hangs on it goes too, or loses your name.
- **Who else notices:** Everybody who had to do with this person: name and picture are gone from chats, trips and lists.
- **Not certain:** 1. If the removal of the identity fails, the phone number and the date of birth stay in the emptied profile until somebody finishes the deletion. The step before should empty them as well. 2. The user name is free again at once. Only a list of fixed words is kept back (src/lib/usernameRules.ts:14). Somebody else can take the name, and an old mention in a text of others then reads as if it meant them.
- **Shown by:** measured: it goes with the sign-in identity (the measurement lists no column, because the profile is the person). A step first takes out names, pictures, the short text, home town and current city (src/services/accountDeletion/AccountDeletionService.ts:1576). Phone number, date of birth, interests and links are not in that step; they go when the identity goes (:1672), because its key takes the profile along (src/migrations/2136_profiles_auth_users_convergence.sql:182). In the local copy 549 keys lead to the profile or the identity: 406 take their row along, 143 empty a column, none refuses. GEN-4. The older record says that the profile stays without a name (src/lib/d6Classifications.ts:174); that is out of date.

## `pulse_geo_tags`

Goes already. One of the 312 undecided tables.

- **Holds:** The city, country or venue shown with a post.
- **Why:** It belongs to your post and can show where you were. It goes with the account, also when the post itself stays as an empty remainder.
- **Not certain:** The column for the author may be empty. An old entry without an author would stay with the empty remainder of a post. The server of today always fills it in.
- **Shown by:** measured: user_id gone, post_id gone; written at src/services/location/PulseGeoTagService.ts:94 and :141, always with the author. The caller hands over city, country and venue, never a district and never coordinates (src/routes/posts.ts:962). No source names the table (NOT-4). Ruling 1; for a post that stays, 2141 empties every form of place as well.

## `quick_availability_status`

Goes already. One of the 312 undecided tables.

- **Holds:** Whether the person is free right now, and until when.
- **Why:** It is your own status and ends by itself after some hours. Nobody needs it once you are gone.
- **Shown by:** measured: user_id gone; written at src/routes/availability.ts:179, only for the signed-in person, one of four fixed words and no text. A job removes ended rows (src/services/telegraph/lifecycleSweep.ts:145). Ruling 1, NOT-3.

## `roam_assistance_consent`

Goes already.

- **Holds:** Whether a person wants early or last-minute offers of places
- **Why:** This is your own setting. Nobody else reads it.
- **Shown by:** measured: viewer gone; written at src/migrations/4236_roam_assisted_offers.sql:176. Ruling: what only concerns the person goes (owner, 23 August 2026).

## `roam_community_follows`

Goes already.

- **Holds:** Which publishing circles a person follows
- **Why:** What you follow is your own choice, and nobody else needs it.
- **Shown by:** measured: viewer gone; written at src/migrations/4252_roam_discovery_catalog.sql:121. Ruling: what only concerns the person goes (owner, 23 August 2026).

## `roam_community_posts`

Goes already.

- **Holds:** Which posts a circle published to its followers
- **Why:** Only the owner of a circle can publish posts there, so these are your own posts. They go with your account.
- **Shown by:** measured: somebody else's row that hangs on posts gone; written at src/migrations/4252_roam_discovery_catalog.sql:145, and only for posts of the circle's owner (line 140). A post that stays as an empty remainder loses this entry too, because the circle stops publishing (line 73).

## `roam_group_uploads`

Goes already.

- **Holds:** Private pictures that somebody shared with the group of an outing
- **Why:** Your pictures go with your account, so the group no longer sees them.
- **Who else notices:** The group loses these pictures. If the host leaves, the shared album of the outing goes, and everybody keeps their own pictures.
- **Shown by:** measured: contributor gone, somebody else's row that hangs on roam_occurrences gone; written at src/migrations/4249_roam_group_media.sql:45. The stored file path belongs to the person who uploaded it (line 20) and goes with the row. Ruling: what only concerns the person goes (owner, 23 August 2026).

## `roam_outing_media`

Goes already.

- **Holds:** Which of their published pictures people added to the album of an outing
- **Why:** Your pictures go with your account, so they leave the album as well.
- **Who else notices:** The album of the outing loses these pictures. If the host leaves, the whole album goes, and everybody keeps their own posts.
- **Shown by:** measured: contributor gone, somebody else's row that hangs on roam_occurrences gone; written at src/migrations/4239_roam_source_recap.sql:41. Ruling: what only concerns the person goes (owner, 23 August 2026).

## `route_flow_contribution_consent`

Goes already.

- **Holds:** Whether accepted routes may feed the anonymous map of movement, and since when.
- **Why:** Your permission ends with your account, and so does the last move between two areas that was kept for the map.
- **Shown by:** measured: user_id gone. Written by set_map_route_flow_consent (src/migrations/4008_map_private_controls.sql:42). Accepted routes are read when the map is asked, and nothing of them is copied (src/migrations/2224_route_hop_signal.sql). One thing is stored: the last move between two areas, one row for each person, without exact places and valid for 15 minutes (src/migrations/4008_map_private_controls.sql:24, src/lib/mapNavigationContribution.ts:21). It has a table of its own, and the deletion already removes it (src/services/accountDeletion/AccountDeletionService.ts:1561). Ruling LOC-2.

## `route_legs`

Goes already. One of the 312 undecided tables.

- **Holds:** Distances and travel times between the stops of a planned route.
- **Why:** They are part of a route you planned, so they go with it.
- **Shown by:** measured: attached, gone with the route and its stops; no column names a person. Written at src/routes/routePlan.ts:252. Ruling TRI-12.

## `route_plans`

Goes already. One of the 312 undecided tables.

- **Holds:** A route somebody planned: title, start, end and style.
- **Why:** You planned this route. It goes with your account.
- **Who else notices:** People who joined the route, and a crew that looked at it, lose it.
- **Shown by:** measured: owner_user_id and accepted_by_user_id gone. Written at src/routes/routePlan.ts:175, accepted at src/routes/routePlan.ts:565 by the planner only. Ruling TRI-12 (src/lib/locationPurposes.ts:256).

## `route_stops`

Goes already. One of the 312 undecided tables.

- **Holds:** The stops of a planned route: place, times and notes.
- **Why:** They are part of a route you planned, so they go with it.
- **Shown by:** measured: attached, gone with the route; no column names a person. Written at src/routes/routePlan.ts:227. Ruling TRI-12.

## `stamp_admires`

Goes already. One of the 312 undecided tables.

- **Holds:** Who admired which stamp in somebody's passport.
- **Why:** Your reaction goes with you. Reactions to your stamps go with the stamps.
- **Who else notices:** The owner of the stamp has one admirer less.
- **Shown by:** measured: admirer_id gone, user_stamp_id gone. Written at src/routes/stampAdmire.ts:108. The same kind of reaction as POS-5; POS-17.

## `stamp_milestones`

Goes already. One of the 312 undecided tables.

- **Holds:** That somebody reached 100, 1,000 or 10,000 stamps, and when.
- **Why:** It is your own milestone. It goes with the account.
- **Shown by:** measured: user_id gone. Written at src/services/passport/StampAwardEngine.ts:720. Ruling 1, POS-17.

## `stamp_progress`

Goes already. One of the 312 undecided tables.

- **Holds:** How far somebody is on the way to a stamp.
- **Why:** It is your own progress. It goes with the account.
- **Shown by:** measured: user_id gone. Written at src/services/passport/StampAwardEngine.ts:642 and by increment_stamp_progress (src/migrations/2075_stamp_progress_atomic.sql:26). Only numbers. Ruling 1, POS-17.

## `tags`

Goes already. One of the 312 undecided tables.

- **Holds:** Who mentioned whom in a post, a comment or a message.
- **Why:** A mention links two people. The link goes, whoever of the two leaves; what others typed in their own text stays as they wrote it.
- **Who else notices:** A name in the text of somebody else is no longer a link.
- **Shown by:** measured: tagged_user_id gone, tagger_id gone. Written at src/routes/tags.ts:143 and src/services/tagging/TaggingService.ts:387. source_id is a post, a comment or a message, never a person. POS-7, POS-17.

## `trail_follows`

Goes already.

- **Holds:** Which Trails a person follows
- **Why:** What you follow is your own choice, and nobody else needs it.
- **Shown by:** measured: user_id gone; written at src/services/trails/TrailService.ts:1606 and src/migrations/3486_trail_moderation_audit.sql:381. Ruling: what only concerns the person goes (owner, 23 August 2026).

## `traveler_passports`

Goes already. One of the 312 undecided tables.

- **Holds:** Which passports somebody holds: country, label and expiry date. No passport number.
- **Why:** You entered them for yourself, to check entry rules. They go with the account.
- **Shown by:** measured: user_id gone. Written at src/routes/entryRequirements.ts:140. The table has no column for a passport number, on purpose (src/migrations/0169_traveler_passports_entry_requirements.sql:31). Ruling 1, POS-17.

## `trip_area_preferences`

Goes already. One of the 312 undecided tables.

- **Holds:** What kind of neighbourhood somebody wants on a trip.
- **Why:** It is your own wish.
- **Shown by:** measured: user_id gone. Written at src/routes/neighborhoods.ts:202. Ruling NOT-3.

## `trip_autopilot_settings`

Goes already. One of the 312 undecided tables.

- **Holds:** What the assistant may change by itself on a trip.
- **Why:** It is your own setting.
- **Shown by:** measured: user_id gone. Written at src/compass/CompassAutopilotEngine.ts:281. Ruling NOT-3.

## `trip_availability`

Goes already. One of the 312 undecided tables.

- **Holds:** On which days of a trip somebody is free.
- **Why:** Your free days are your own.
- **Who else notices:** The crew no longer sees this person's free days.
- **Shown by:** measured: user_id gone. Written at src/routes/availability.ts:350. Ruling NOT-3.

## `trip_crew_location_preferences`

Goes already. One of the 312 undecided tables.

- **Holds:** What the person lets the others on a trip see of them.
- **Why:** These are your own settings. They go with the account.
- **Shown by:** measured: user_id gone; written at src/domain/trips/services/TripCrewLocationService.ts:593, :731 and :736, only for the person. SAF-6, NOT-3.

## `trip_readiness_items`

Goes already. One of the 312 undecided tables.

- **Holds:** What is still missing before a trip, for one person or everybody.
- **Why:** The lines about your passport are your own. They go with your account.
- **Not certain:** A line for everybody can quote the title of a booking of this person until somebody opens the trip again and it is worked out anew.
- **Shown by:** measured: user_id gone. Written at src/domain/trips/services/tripReadiness.ts:1011; only the lines about a person's own passport name somebody (src/domain/trips/services/tripReadiness.ts:827). Ruling TRI-7.

## `trip_reminders`

Goes already. One of the 312 undecided tables.

- **Holds:** A reminder somebody set for themselves on a trip.
- **Why:** Only you could see it.
- **Shown by:** measured: user_id gone. Written at src/routes/trips-expansion.ts:3103 and shown to the same person only. Ruling R1.

## `trip_reservation_links`

Goes already.

- **Holds:** Which other trip a booking also belongs to, with a note.
- **Why:** It belongs to your booking and goes with it.
- **Who else notices:** People on the second trip no longer see the booking.
- **Shown by:** measured: attached, gone with the booking. Written by trip_reservation_links_for (src/migrations/4304_trip_reservation_links.sql:63), only for one's own bookings. Ruling TRI-9.

## `trip_reservations`

Goes already. One of the 312 undecided tables.

- **Holds:** A booking somebody added: flight, hotel, times, code and pasted confirmation.
- **Why:** Your bookings are your own. They go with your account, together with the text you pasted.
- **Who else notices:** The crew no longer sees the booking. A plan entry made from it stays, without the booking code.
- **Not certain:** A confirmation that somebody else pasted can name this person as a fellow traveller. It is meant to be forgotten after 30 days, and that job is off (trip_retention_sweep_enabled).
- **Shown by:** measured: user_id gone. Written at src/routes/tripReservations.ts:355 and by trip_write_reservation_import (src/migrations/4300_trip_reservation_import.sql:40). Ruling TRI-9. No step is needed, and none may be added: a direct delete of a booking that is linked to a second trip is turned into a cancellation (trip_cancel_linked_delete, src/migrations/4307_trip_link_and_replacement_lifecycle.sql:15), and only a delete that comes from the account or the trip passes. A plan entry made from a booking is a row of its own (src/routes/tripReservations.ts:616), and the booking code never goes into it (src/routes/tripReservations.ts:571).

## `trip_saved_places`

Goes already. One of the 312 undecided tables.

- **Holds:** A place somebody saved for a trip, with coordinates and a note.
- **Why:** Places you saved go with your account.
- **Who else notices:** The crew no longer sees the ideas this person saved.
- **Shown by:** measured: user_id gone. Written at src/routes/trips-expansion.ts:2726 and src/routes/tripOffline.ts:297. Ruling POS-4 (src/lib/locationPurposes.ts:207).

## `trip_traveler_passports`

Goes already. One of the 312 undecided tables.

- **Holds:** Which passport somebody uses for a trip.
- **Why:** It is about your own passport.
- **Shown by:** measured: user_id gone, and gone with the passport. Written at src/routes/entryRequirements.ts:252. Ruling R1.

## `user_availability`

Goes already. One of the 312 undecided tables.

- **Holds:** On which days of the week they are free, and whether they want to meet.
- **Why:** It is your own calendar. Nobody needs it once you are gone.
- **Shown by:** measured: user_id gone; written at src/routes/availability.ts:125, 527; the details hold only days and times of day; NOT-3, rule 1.

## `user_hashtag_follows`

Goes already. One of the 312 undecided tables.

- **Holds:** Which hashtags the person follows.
- **Why:** It is your own list. It goes with the account.
- **Shown by:** measured: user_id gone. Written at src/routes/hashtags.ts:429 and :1003. It names nobody else, and no public number is counted from it. Ruling 1, no statement of its own (POS-17).

## `user_location_preferences`

Goes already. One of the 312 undecided tables.

- **Holds:** An unused second copy of the settings for sharing a location.
- **Why:** These are your own settings. They go with the account.
- **Shown by:** measured: user_id gone; no code writes or reads it, it is the unused twin of the table in use (src/compass/CompassProfileService.ts:120). LOC-1.

## `user_location_privacy`

Goes already. One of the 312 undecided tables.

- **Holds:** Older settings for who may see where the person is.
- **Why:** These are your own settings. They go with the account.
- **Shown by:** measured: user_id gone; no code writes it today, only a check inside the database still reads it (moved in src/migrations/2182_close_authz_rpc_oracle.sql:97). NOT-3.

## `user_message_settings`

Goes already. One of the 312 undecided tables.

- **Holds:** Who may write to them, and whether message requests are allowed.
- **Why:** These are your own settings. They go with the account.
- **Shown by:** measured: user_id gone. Written at src/routes/messaging.ts:273, only for the person. Ruling 1, NOT-3.

## `user_privacy_settings`

Goes already. One of the 312 undecided tables.

- **Holds:** Older privacy settings: who may tag them, online status, sharing of their location.
- **Why:** These are your own settings. They go with the account.
- **Shown by:** measured: user_id gone. Written at src/routes/profile.ts:1796, only for the person. Ruling 1, NOT-3.

## `user_recent_places`

Goes already. One of the 312 undecided tables.

- **Holds:** The last ten places the person picked in a search.
- **Why:** It is your own list, and only you see it. It goes with the account.
- **Shown by:** measured: user_id gone; written at src/routes/places.ts:1497 and shortened to ten (:1519); read only for the person (:1455, src/lib/inputAssistance/zeroStatePlaces.ts:262). No source names the table (PLA-6), so ruling 1 applies.

## `user_saves`

Goes already. One of the 312 undecided tables.

- **Holds:** Which profiles they saved, and who saved theirs.
- **Why:** Your list goes with the account, and you disappear from the lists of others.
- **Who else notices:** Somebody who had saved this profile loses the entry.
- **Shown by:** measured: saver_id gone; saved_id gone. Written at src/routes/saves.ts:59, two ids and a date. A step removes the own list (src/services/accountDeletion/AccountDeletionService.ts:1209), the key does the rest. POS-18.

## `user_stamp_showcase`

Goes already. One of the 312 undecided tables.

- **Holds:** Which stamps somebody shows first in the passport.
- **Why:** It is your own choice. It goes with your stamps.
- **Shown by:** measured: user_id gone, user_stamp_id gone. Written at src/routes/stampShowcase.ts:159. Ruling 1, POS-17.
