# Reports and measures of the team

**Suggestion:** They stay without the name: what was reported and what was decided.

**Why:** The team has to be able to show what it did, and to protect others. It does not need the name for that.

25 tables: 1 goes already, 3 would go, 21 would stay without the person. **Not approved.**

[All groups](../proposals.md). Digest `507f8b109bc35646b435b0df1a8d072557228d362ff9b2a8201e337a3391688b`.

Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.

## `compass_abuse_flags`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Automatic warnings about suspicious patterns, such as mutual reviews, with the accounts involved.
- **Why:** A warning about you alone goes with the account. A warning about a group stays for the others, and you are taken off its list.
- **What is done:**
  1. What leads to the person is taken out of `involved_users` where it leads to a row of `rent_buddy_profiles` whose `user_id` is the person.
  2. The rows go where `involved_users` is the person, only where no row of `compass_abuse_flags` whose `id` is its `id` names somebody else in `involved_users`.
  3. The person is taken out of `involved_users`.
- **Who else notices:** Other accounts in the same pattern. The warning about them stays.
- **Not certain:** src/lib/deletion/leftoverIds.ts:142 wants to keep the id while a warning is open. No code ever closes a warning, so that would mean for good.
- **Shown by:** measured: involved_users left, a list without keys. Written at src/compass/CompassAbuseDefenseEngine.ts:459. Five of the eight patterns name one account (:680, :896, :969, :1066, :1127), three name a group (:553, :619, :767). In the pattern of repeated bookings the Buddy stands there with the number of the Buddy page, not of the account (:619), so the first step takes that number out. The details hold numbers and dates and no account. What follows from a warning is done at once and goes with the account (:487-489). Ruling 4, COM-7.

## `compass_feedback`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** What somebody tapped on a suggestion, such as hide, and reports sent from there.
- **Why:** Your taps go with the account. A report protects other people, so it stays without your name.
- **What is done:**
  1. `user_id` is emptied, and `recommendation_id` is emptied there, only where `action` is `report`.
  2. The rows go where `item_id` is the person, only where `action` is `not_now` or `not_interested` or `more_like_this` or `hide` or `wrong_city` or `already_went` or `not_safe` or `wrong_vibe` or `too_expensive`.
  3. The rows go where `item_id` leads to a row of `rent_buddy_profiles` whose `user_id` is the person, only where `action` is `not_now` or `not_interested` or `more_like_this` or `hide` or `wrong_city` or `already_went` or `not_safe` or `wrong_vibe` or `too_expensive`.
  4. A number that leads to nobody takes the place of the person in `item_id`, and `recommendation_id` is emptied there, only where `action` is `report`.
  5. A number that leads to nobody takes the place of the person in `item_id` where it leads to a row of `rent_buddy_profiles` whose `user_id` is the person, and `recommendation_id` is emptied there, only where `action` is `report`.
  6. A number that leads to nobody takes the place of the person in `metadata` where it has the person somewhere inside.
- **Who else notices:** The team keeps the report. A reported person cannot make it disappear by leaving.
- **Not certain:** No code reads these reports. The report button of the app also sends a normal report to the team (travel-buddy-standalone/src/components/compass/CompassFeedbackMenu.tsx:243), and no screen uses the second way (src/routes/compass.ts:3862). If that way led to the normal list, everything here could go with the person. The typed text can name people.
- **Shown by:** measured: user_id gone, and reports with it. user_id is loosened with the first step. The other rows of the person still go by the key. Written at src/routes/compass.ts:2674 for every tap, also the one on report, and at :3862 for reports with a reason such as harassment, a typed text and the account they are about. NOT measured: a card can show a person, then item_id is the account. The Buddy cards of the directory send the number of the Buddy page instead (travel-buddy-standalone/src/components/BuddyCard.tsx:221, src/routes/compass.ts:2677), so two steps look for that one. metadata holds the account of an author (src/routes/compass.ts:2681, :3872). recommendation_id is signed but readable and holds the accounts of the reader and of the card (src/compass/CompassExplanationEngine.ts:285), so it is emptied too. MOD-1, MOD-2, MOD-20, rulings 1 and 4.

## `discovery_place_reports`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Reports about a place that a member added, with a reason.
- **Why:** A report protects other people, so it stays. That you sent it is taken out.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** The notes are typed by hand and can name people.
- **Shown by:** measured: reporter_id is emptied by the database. Written at src/routes/discovery.ts:3487. The team's list counts every report, also one without a name (src/lib/reportedVenueQueue.ts:74). MOD-14 (owner), R4. The database does it.

## `event_reports`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Reports about an event, or about a person at an event.
- **Why:** A report protects other people, so it stays. Your name is taken out, whether you sent it or it was about you.
- **What is done:**
  1. `target_user_id` is emptied.
  2. `reporter_id` is emptied.
- **Who else notices:** The person who sent the report, and the other guests.
- **Not certain:** The reason and the notes are typed by hand and can name people. Only the host sees these reports (src/routes/events.ts:6536), no administrator does.
- **Shown by:** measured: the row is gone when the reporter leaves, and also when the reported person leaves. So the reported person can remove the report by deleting the account. The event itself stays. Written at src/routes/events.ts:6387, 6429. target_user_id may be empty already. reporter_id may not be empty today and takes the row along; it is loosened with the step. MOD-1, MOD-2, R4.

## `hashtag_reports`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Who reported a hashtag as spam, misleading or abusive.
- **Why:** A report protects other people, so it stays. That you sent it is taken out.
- **What is done:** `reporter_id` is emptied.
- **Who else notices:** The moderators. Today the number of reports about a hashtag falls when somebody who reported it leaves.
- **Shown by:** measured: the row is gone when the reporter leaves. Written at src/routes/hashtags.ts:796. Administrators see how many reports a hashtag has (src/routes/hashtags.ts:828). The column may not be empty today and takes the row along; it is loosened with the step. MOD-2, R4.

## `hidden_gem_reports`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Reports that a hidden place is wrong, unsafe, outdated or offensive.
- **Why:** A report protects other people, so it stays. That you sent it is taken out.
- **What is done:** `reporter_id` is emptied.
- **Who else notices:** Other travellers. Today a report that a place is unsafe disappears with the person who sent it.
- **Not certain:** The note beside the reason is typed by hand and can name people (src/services/hiddenGems/HiddenGemModerationService.ts:54).
- **Shown by:** measured: the row is gone when the reporter leaves, and also when the member who added the place leaves, because the place goes and nothing is left to correct. Written at src/services/hiddenGems/HiddenGemModerationService.ts:49, closed at line 134. The column may not be empty today and takes the row along; it is loosened with the step. MOD-2, PLA-2, R4.

## `highlight_reports`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Who reported a highlight as inappropriate or as spam.
- **Why:** A report protects other people, so it stays. That you sent it is taken out.
- **What is done:** `reporter_id` is emptied.
- **Who else notices:** The people the report was meant to protect.
- **Shown by:** measured: the row is gone when the reporter leaves, and also when the author of the highlight leaves, because the highlight goes. The second case is right: the app sends one word as the reason, and that leads nowhere without the highlight. Written at src/routes/highlights.ts:2820, read nowhere. The column may not be empty today and takes the row along; it is loosened with the step. MOD-1, MOD-2, R4.

## `message_reports`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Old reports about single chat messages, with a short reason.
- **Why:** A report protects other people, so it stays. That you sent it is taken out.
- **What is done:** `reporter_id` is emptied.
- **Who else notices:** The people the report was meant to protect.
- **Not certain:** The table may be empty in production. I could not look. If it is, nothing has to be done.
- **Shown by:** measured: the row is gone when the reporter leaves. No code writes or reads this table any more (src/domain/telegraph/invariants/liveDbContracts.ts:70). Reports about messages go into the table reports today (src/routes/messaging.ts:4379). The column may not be empty today and takes the row along; it is loosened with the step. MOD-1, MOD-2, MOD-20, R4.

## `moderation_actions`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Measures the team took against an account or its content, and why.
- **Why:** The team has to be able to show which measures it took. The note stays without your name and without the details that lead to you.
- **What is done:**
  1. `target_user_id` is emptied, and `metadata` is emptied there, only where `action_type` is `warn` or `message_limit` or `invite_limit` or `hosting_limit` or `discovery_hidden` or `rent_a_buddy_frozen` or `booking_frozen` or `temporary_suspension` or `permanent_ban` or `account_restored` or `bio_restricted` or `messaging_restricted` or `visibility_restricted` or `posts_hidden` or `content_flagged` or `content_removed` or `event_hide` or `event_cancel` or `event_remove` or `event_removed` or `event_restore` or `event_warn_host` or `circle_removed` or `trip_hidden` or `report_resolved` or `report_dismissed` or `report_actioned` or `message_limit_not_applied` or `temporary_suspension_not_applied` or `permanent_ban_not_applied` or `account_restored_not_applied`.
  2. A number that leads to nobody takes the place of the person in `metadata` where it has the person somewhere inside.
  3. Only once the database says that the change it needs is installed: `account_table_doors_ready()`.
- **Who else notices:** The team, and the people who reported something. Today the record of a ban or of a removed post disappears when that person deletes the account.
- **A lawyer has to confirm:** How long the record of a measure must or may be kept, for complaints and for a dispute about the measure.
- **Not certain:** Whether measures stay without the name or go with the person is still an open question of the owner (MOD-3, MOD-4). The reason is typed by hand and can name the person. When a report of the older list is closed, the administrator types the kind of the measure freely (src/routes/admin.ts:2230, 2282, travel-buddy-standalone/app/admin/content-reports.tsx:160). Such a row is not among the named kinds and goes with the account as today; the report itself keeps the words. A ban itself is not in this table but in user_account_states, and it goes with the account.
- **Shown by:** measured: the row is gone when the person it was taken against leaves; performed_by is emptied when the administrator leaves. Written at src/lib/moderationAudit.ts:40, src/lib/accountModeration.ts:270, src/routes/admin.ts:1222, 2771, 3058 and by database functions (src/migrations/4039_postcard_withdrawn_upload_cleanup.sql:122, src/migrations/4040_account_recovery_authority.sql:210). NOT measured: metadata holds the number of the person (src/routes/admin.ts:1688), file addresses that begin with it (src/migrations/4039_postcard_withdrawn_upload_cleanup.sql:122) and titles they wrote (src/routes/admin.ts:3063), so it is emptied. In a row about somebody else it can name the administrator who leaves (deactivated_by, src/migrations/4040_account_recovery_authority.sql:210); the second step puts a random number there. The first step names the measures only (src/lib/adminOwnCases.ts:584). Notes about the account itself, such as a recovery or the permission for this deletion, still go with it. The overview of a running deletion needs that permission with the name (src/services/accountDeletion/DeletionReconciliation.ts:126), so not every row may be emptied. MOD-2, MOD-3, MOD-4, R4.

## `moderation_reports`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Reports about people, posts, messages and places, and what became of them.
- **Why:** A report protects other people, so it stays. Your name is taken out, whether you sent it or it was about you.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `subject_id`.
  2. `image_url` is emptied where it has the person somewhere inside.
- **Who else notices:** The person who sent the report, and the moderators.
- **A lawyer has to confirm:** How long reports have to be kept, above all reports about minors (underage is one of the reasons), and whether an open report may delay a deletion.
- **Not certain:** The text of a report can name people. A photo sent with it stays as well: its address contains the number of the person who sent it, in image_url and sometimes in the text (src/lib/openReportAddition.ts:34), and the deletion leaves the file on purpose, unless it also has a media record (src/services/accountDeletion/AccountDeletionService.ts:83). No step takes the number out, because the address would then lead nowhere. The list for the team does not show the photo at all (src/routes/admin.ts:2153), so today it is kept for nobody. The copy of the reported content beside a report keeps the name and handle of the reported account (moderation_report_captures, src/lib/moderationReportSnapshots.ts:98); it is switched off today. An open report about a person who is gone can never be closed (src/lib/contentOwner.ts:156, src/routes/admin.ts:3792), and one about a thing whose author is gone neither (src/routes/admin.ts:3750); the code has to be repaired. The earlier list proposed to keep subject_id.
- **Shown by:** measured: reporter_id, subject_user_id and resolver_id are emptied by the database; subject_id still holds the person's number when the report is about an account, or about a Buddy offer that was named by its owner (src/lib/contentOwner.ts:156, 169). Written at src/routes/moderation.ts:243 and src/lib/safetyCandidateStore.ts:93, closed at src/routes/admin.ts:3759. Several reports about one person get the same random number, so they still belong together. MOD-1, MOD-2, MOD-8, R4. The address of a photo that was sent with a report begins with the account of the sender (src/routes/moderation.ts:239). The file goes with the sender, so the address leads nowhere, and the last step empties it.

## `place_image_reports`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Reports that a picture does not show the place it stands for.
- **Why:** The report helps to correct a place, so it stays. Your name is taken out, also when the picture was yours.
- **What is done:** A number that leads to nobody takes the place of the person in `image_url` where it has the person somewhere inside.
- **Not certain:** The code finds the picture of a report by comparing the whole address with the list of pictures (generated_visuals.source_url, src/routes/adminPlaceImages.ts:156, 717). The proposal for that list empties the same address, so an open report about such a picture no longer finds it. The team can still close it without a change (src/routes/adminPlaceImages.ts:659).
- **Shown by:** measured: reported_by and reviewed_by are emptied by the database. Written at src/routes/places.ts:1582, answered at src/routes/adminPlaceImages.ts:666. The reason is one fixed word. NOT measured: the picture can be the photo of a member (src/lib/visuals/types.ts:35, travel-buddy-standalone/src/components/visuals/ImageSourceBadge.tsx:48). Its address then contains the number of that member (src/routes/posts.ts:231) and stays in the report of somebody else. The step puts a random number there. The photo itself goes with the account, so the address leads nowhere afterwards in any case. MOD-13, R2, R4.

## `place_mismatch_reports`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Reports that a post is tied to the wrong place, and the decision.
- **Why:** The report helps to correct a place, so it stays. That you sent it is taken out.
- **What is done:** `reporter_id` is emptied.
- **Who else notices:** The moderators, who would lose a hint they have not looked at yet.
- **Not certain:** The reason is typed by hand and can name people.
- **Shown by:** measured: the row is gone when the reporter leaves, and when the author of the post leaves and the post is deleted, because then nothing is left to correct; resolved_by is emptied. Written at src/routes/posts.ts:3779, answered at src/routes/adminPlaceMismatch.ts:134. reporter_id may not be empty today and takes the row along; it is loosened with the step. MOD-2, R2, R4.

## `rab_intro_contact_reports`

Would stay without the person.

- **Holds:** That somebody reported unwanted contact after an introduction between traveller and Buddy.
- **Why:** The report shows that an introduction went wrong, so it stays. A random number takes the place of your name.
- **What is done:** A number that leads to nobody takes the place of the person in `reporter`.
- **Not certain:** The row hangs on the introduction (rab_introductions), which still names the traveller and stops the deletion today. Its own proposal takes the names out there too, and lets an accepted introduction stay, so both belong together. The earlier list proposed to keep the name.
- **Shown by:** measured: the row stays and reporter still names the person, because the column has no link to the account. Written at src/routes/rentBuddyProducts.ts:567. It is only counted, in the report on the trial (src/migrations/4229_rab_pilot_outcomes.sql:41). MOD-1, MOD-20, R4.

## `rent_buddy_policy_flags`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Texts the automatic check found suspicious, such as sexual offers or payment outside the app
- **Why:** That there was a warning stays on record for safety, without your name. Once it is decided, the quoted words go too. If you reported somebody, the warning about that person stays.
- **What is done:** `flagged_user_id` is emptied, and `matched_text_excerpt`, `admin_notes` are emptied there, only where `status` is `resolved` or `dismissed`.
- **Who else notices:** Staff can still finish an open case, but no longer see who it was about. A case that somebody reported goes on without the reporter's name.
- **A lawyer has to confirm:** How long words that may prove a crime have to be kept, above all where a child may be concerned.
- **Not certain:** Instead of getting a new number, the off-app cases could go completely with the Buddy. The log of the booking still says that there was such a message (buddy_booking_events). Whether an open case should stop the deletion is still the owner's question (docs/qualification/claude-erasure-reconciliation/README.md:388). 1. The number of an off-app case is a digest of the person's number (src/services/notifications/offAppCaseNotifier.ts:56, src/services/notifications/buddySafetyAlertNotifier.ts:93-96). It has to become a random one, because the owner allows no digest that leads back to a person (src/migrations/2140_deletion_receipt.sql:29-35). The notices of the administrators lead to the old number, so this needs a change of its own. 2. When staff close a case whose person has left, the quoted words and the note have to be emptied with it (src/routes/rentABuddy.ts:6918, 6956). Today they would stay.
- **Shown by:** measured: flagged_user_id and reporter_user_id unnamed, but the quoted words, the staff note and the booking stay; held while it names a booking of the traveller (src/services/accountDeletion/erasureHolds.ts:78). The quoted words are up to 120 characters of a chat message such as "my whatsapp is", so a phone number is likely (src/routes/messaging.ts:3153, src/services/notifications/offAppCaseNotifier.ts:69-72), or the words around a hit in a note, page or report (src/routes/rentABuddy.ts:214-224, src/lib/rentaBuddyScanner.ts:136). In a report they are the words of whoever reported (src/routes/rentABuddy.ts:4881-4889). They stay when that person leaves, because the warning is about somebody who is still there. Names go, rows stay: src/migrations/2138_profiles_fk_convergence_prep.sql:126-127. With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it.

## `rent_buddy_review_notes`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** A private note to the team, written with a review of a Buddy or traveller
- **Why:** You wrote this for the team, often about safety. It can still protect others, so it stays without your name.
- **What is done:** A number that leads to nobody takes the place of the person in `author_id`.
- **Who else notices:** People who meet the same Buddy or traveller later: today the warning disappears with its writer.
- **Not certain:** This is an open question of the owner. In August the owner ruled that the note stays as evidence, and took the writers for staff. The code shows that travellers and Buddies write it, and the record then says that it would be the writer's own words, which go (src/lib/d6Classifications.ts:209-228). Nobody has answered since. If it counts as the writer's own words, the step has to be a delete. The words can also show who wrote them.
- **Shown by:** measured: author_id left, for a made-up note on somebody else's review. In real use the note is on the writer's own review and goes with it today, whichever of the two people leaves (src/migrations/0160_beta_field_passthrough.sql:32). With the proposal for rent_buddy_reviews the review of a writer who leaves stays, and its note with it. When the reviewed person leaves, both go. Written only at src/routes/rentABuddy.ts:4821, by any traveller or Buddy. Read only by staff (src/lib/rentBuddyReviewNotes.ts:15). The app says "Admin-only" and asks for safety concerns (travel-buddy-standalone/app/(rent-a-buddy)/review.tsx:203). author_id may not be empty and has no key, so a random number fits. A report outlives the person who filed it (src/migrations/2135_deletion_blocking_fks.sql:158). With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it.

## `rent_buddy_support_reports`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Confidential reports and refund requests about a Buddy booking, with notes of the team.
- **Why:** A report protects other travellers and Buddies, so it stays. That you sent it is taken out.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** The other person of the booking. Today one report, also one that the other person sent, keeps the traveller's account from being deleted.
- **A lawyer has to confirm:** How long reports and refund requests about a paid service have to be kept, for consumer claims, liability and tax.
- **Not certain:** The text is typed by hand and can name both people. An open refund request should be settled before the deletion. Once the hold is gone, nothing asks for that. For Trail payments the owner decided that money owed back stops a deletion until it is settled (MON-16); for Buddy bookings nobody has decided it.
- **Shown by:** measured: reporter_id is emptied by the database, but the deletion refuses to start while a report hangs on a booking of the traveller (hold rent_a_buddy_records, src/services/accountDeletion/erasureHolds.ts:79). Written at src/routes/rentABuddy.ts:4873, 7847 and, for refund requests, at src/services/payments/bookingPayments/refundRequests.ts:429. MON-7, SAF-7, MOD-2, R4. The database does it.

## `report_evidence`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** What a report points to, for example the chat or trip it happened in.
- **Why:** The evidence belongs to the report and stays with it. It does not name you.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `content_ref`.
  2. A number that leads to nobody takes the place of the person in `metadata` where it has the person somewhere inside.
- **Who else notices:** Somebody who sent a report with evidence cannot delete the account today.
- **Not certain:** The app sends no evidence with a report today (travel-buddy-standalone/src/services/reports.ts:47), so there may be no rows at all.
- **Shown by:** measured: the deletion refuses to start while evidence hangs on a report that the person sent (hold report_evidence, src/services/accountDeletion/erasureHolds.ts:69). The row holds a kind and the number of a thing, not the person who sent the report (src/routes/reports.ts:171). The route accepts any number as that thing, also the number of a person, and stores it twice (src/routes/reports.ts:46, 174, 175). The two steps put a random number there. If the report stays without the person who sent it, the evidence stays with it. The hold can go together with a yes for the reports, not before: without it the key would refuse at the last step. MOD-7 (open), R4.

## `reports`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Reports about people, messages, posts, trips and events, with notes of the team.
- **Why:** A report protects other people, so it stays. Your name is taken out, whether you sent it or it was about you.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `target_id`.
  2. `context_id` is emptied.
  3. `reporter_id` is emptied.
- **Who else notices:** People whom the reported person may harm next, and the moderators.
- **A lawyer has to confirm:** How long reports and the copied chat text beside them may be kept, and whether an open report may delay the deletion of the reported person.
- **Not certain:** The reason and the notes are typed by hand and can name people. The earlier list proposed to keep target_id. An open report about a person who is gone can never be closed: the code takes the number for a living account, the note about the decision is refused, and the report is opened again (src/lib/contentOwner.ts:156, src/lib/legacyReportClose.ts:158). A random number changes nothing about that; the code has to be repaired.
- **Shown by:** measured: the row is gone when the reporter leaves, together with the copied chat text beside it (telegraph_report_evidence); reviewed_by is emptied when the administrator leaves; target_id still holds the number of a person who was reported. Written at src/routes/reports.ts:122, src/routes/messaging.ts:4126, 4379, src/routes/mediaFeed.ts:1390 and src/routes/reviews.ts:919. NOT measured: context_id takes any number a client sends, also that of a person (src/routes/reports.ts:46). reporter_id may not be empty today and takes the row along; it is loosened with the step. The owner ruled for the newer table that a harassed person who leaves must not take the report along (MOD-1, src/migrations/2135_deletion_blocking_fks.sql:43). MOD-2, MOD-7, MOD-8, MOD-20, R4.

## `telegraph_report_evidence`

Would stay without the person.

- **Holds:** The copied text of a chat message or conversation that somebody reported.
- **Why:** A reported message stays for the safety team as long as the report does. Your account is taken off it.
- **What is done:**
  1. `author_id` is emptied, and `media_url_snapshot` is emptied there.
  2. A number that leads to nobody takes the place of the person in `body_snapshot` where it has the person somewhere inside.
  3. A number that leads to nobody takes the place of the person in `context` where it has the person somewhere inside.
- **Who else notices:** The person who reported, and the moderators: they keep the text. Today they lose it as soon as the person who reported deletes the account, because the report goes with them. The proposal for reports changes that.
- **A lawyer has to confirm:** How long the text of a reported message may be kept; whether it has to name its author when it may be proof of a crime, above all one against a child; and whether a reported photo itself has to be kept then. Today only its address is copied, and the file goes with the sender's account.
- **Not certain:** 1. Whether an open report should stop the deletion is an open question of the owner (MOD-8). If it should, these steps run only after the case is closed. 2. The words of people nobody complained about stay in the copy of a whole conversation, without their number. No step can take single messages out. 3. No page of the team shows the copied text yet; the only reader takes the numbers (src/lib/reportedPeople.ts:105). Until there is one, the text would be kept for nobody.
- **Shown by:** measured: author_id left; report_id gone, so the copy goes when the report goes. Written at src/services/telegraphReportEvidence.ts:218. target_id is the number of a message or a chat and never a person (:100, :194). For a reported conversation the copy holds the last 20 messages with the account number of everybody who wrote them, also of people nobody complained about (:179). An album or a GIF keeps the address of its files inside the text (src/services/accountDeletion/accountFiles.ts:170), and that address begins with the sender's number. So the second and third step put one random number in the place of the person, and it still shows which messages came from the same person. The address of a single photo is emptied: it begins with the sender's number as well, and the file goes with the sender's account (src/test/helpers/accountFileColumns.ts:128). It is switched off in production, because nobody decided how long the copies stay (docs/architecture/census-telegraph.md:15889). Ruling 4, MOD-4, MOD-5, MOD-6. src/lib/deletion/leftoverIds.ts:149 proposes to keep the author; that line would have to change.

## `thread_reports`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Old reports about whole conversations, with a short reason.
- **Why:** A report protects other people, so it stays. That you sent it is taken out.
- **What is done:** `reporter_id` is emptied.
- **Who else notices:** The people the report was meant to protect.
- **Not certain:** The table may be empty in production. I could not look. If it is, nothing has to be done.
- **Shown by:** measured: the row is gone when the reporter leaves. No code writes or reads this table any more (src/domain/telegraph/invariants/liveDbContracts.ts:70). Reports about conversations go into the table reports today (src/routes/messaging.ts:4126). The column may not be empty today and takes the row along; it is loosened with the step. MOD-1, MOD-2, MOD-20, R4.

## `trail_reports`

Would stay without the person.

- **Holds:** Reports that a Trail is wrong, outdated or abusive.
- **Why:** A report protects other people, so it stays. That you sent it is taken out.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** The Trail. Several reports of one person count once while the name is there, and one by one when it is gone. So a Trail can look worse after somebody leaves.
- **Shown by:** measured: reported_by is emptied by the database. Written at src/services/trails/TrailService.ts:1650 and src/migrations/4065_trail_report_retry.sql:121. The reason is one of five fixed words. Reports without a name are counted one by one (src/services/trails/TrailService.ts:438). MOD-1, R4, GEN-3. The database does it.

## `appeals`

Would go. One of the 312 undecided tables.

- **Holds:** Objections to decisions of the team, with the team's answer.
- **Why:** An appeal is your own request. Without your account there is nothing left to decide, so it goes with it.
- **What is done:** No step is needed: the database or the deletion does it already.
- **A lawyer has to confirm:** Whether an appeal and its answer have to be kept for a while, for example for a later dispute about the measure.
- **Not certain:** A comment in the code says that the appeal of a deleted account stays in the list (src/routes/appeals.ts:680). The database removes it, so the comment is wrong.
- **Shown by:** measured: the row is gone when the person who appealed leaves; when the administrator who answered leaves, only that name is emptied (moderator_id). The database does both. Written at src/routes/appeals.ts:74, 355. A file sent as evidence is removed too (src/services/accountDeletion/accountFiles.ts:181). R1, MOD-17. The database does it.

## `moderation_report_captures`

Would go.

- **Holds:** A copy of what was reported, as it looked at that moment.
- **Why:** The copy holds your name and your words. The report itself stays without them, with what the team decided.
- **What is done:** The rows go where `report_id` leads to a row of `moderation_reports` whose `subject_user_id` is the person.
- **Who else notices:** The team, when a case is still open: it loses the copy together with the content.
- **A lawyer has to confirm:** Whether the copy has to be kept while a case is open, and how long.
- **Not certain:** Open since D-38b and D-39: how long such copies are kept at all.
- **Shown by:** NOT measured, because no column names a person: snapshot holds the name and the handle of a reported person, or the words of a post or message (src/lib/moderationReportSnapshots.ts:86-121, 286). The copy goes with its report (src/migrations/3705), and the report stays without the name. moderation_report_capture_enabled is off, so no copy exists yet.

## `post_media_moderation_ledger`

Would go. One of the 312 undecided tables.

- **Holds:** The storage address of every picture or video that was rejected or flagged.
- **Why:** The list stops an account from using a rejected file again. Your files and your account are gone, so there is nothing left to stop.
- **What is done:**
  1. The rows go where `subject_user_id` is the person.
  2. The rows go where `storage_path` has the person somewhere inside.
- **A lawyer has to confirm:** Whether a file that was rejected because it shows the abuse of a child has to be kept or reported before the file and the account are deleted. Nothing checks this today.
- **Not certain:** This contradicts MOD-16. The design that the owner put into production in August 2026 wants the entry to outlive the account (3909:123, 210), and the earlier list proposed to keep it. It does not stop a new account from uploading the same picture. If the entry is kept, it goes on naming the person. If a file could not be removed from storage, the entry still keeps others from seeing it, so then it should wait until the file is gone.
- **Shown by:** measured: the row stays and names the person, in subject_user_id and at the start of storage_path. Written by a database trigger (src/migrations/3909_post_media_moderation_design_codified.sql:194). The list compares addresses and not pictures. The database asks it only about the caller's own files (3909:165), the server asks by address (src/lib/mediaAccess.ts:478, src/lib/media/storageBackedPostMedia.ts:301). An address lies in the folder of one account, where nobody else can put a file, and the deletion removes the files (src/services/accountDeletion/AccountDeletionService.ts:595, 899). The second step takes entries that name the person only in the address. If an administrator rejected the file, that stays in the record of measures, without the name. R1, R4, R5; against MOD-16.

## `call_moderation_actions`

Goes already. One of the 312 undecided tables.

- **Holds:** What a host did to somebody in a voice room: muted, removed, made speaker.
- **Why:** It was about who may speak in a call that is over. Nobody reads it, and nothing depends on it.
- **Who else notices:** The host loses the entry when the removed person leaves, and the other way round.
- **Not certain:** src/migrations/0156_event_voice_rooms.sql:3 calls it an immutable audit log, and rule 4 keeps records of safety without the person. If it is meant to be one, steps can empty both names, but the entry still goes with its call, and the call goes with whoever started it. That key would have to change, and somebody has to read the log.
- **Shown by:** measured: actor_id gone; target_id gone; call_id gone (with the call); written at src/lib/calls/callStoreAdapter.ts:414 by the host of an event, not by the team; read only so that the same entry is not written twice (callStoreAdapter.ts:451). No admin screen reads it. No free text. SAF-10 and ADM-6 say what it is called, not how long it stays.
