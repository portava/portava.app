# Events, circles, meetups and shared albums

**Suggestion:** What others take part in stays for them without the name of the host, and without the cover if the host uploaded it. What nobody else joined goes. So does everything the person added to an album of somebody else.

**Why:** The others put their own time, words and pictures into it.

41 tables: 14 go already, 15 would go, 12 would stay without the person. **Approved on 2026-12-24.**

[All groups](../proposals.md). Digest `c479f2bbe0c8677a048d9df3d5103ccc632d1f1523d93297427998d158e57b5b`.

Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.

## `circle_meeting_points`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** The meeting point that a host set for a trip or event.
- **Why:** The others still need the place where they meet, so it stays without your name. If nobody else is there, or the point was already replaced or taken back, it goes.
- **What is done:**
  1. The rows go where `host_user_id` is the person, only where `is_active` is `false`.
  2. The rows go where `host_user_id` is the person, only where no row of `trip_members` whose `trip_id` is its `context_id` names somebody else in `user_id`, and no row of `trips` whose `id` is its `context_id` names somebody else in `owner_id`, and no row of `event_rsvps` whose `event_id` is its `context_id` names somebody else in `user_id`, and no row of `event_roles` whose `event_id` is its `context_id` names somebody else in `user_id`, and no row of `events` whose `id` is its `context_id` names somebody else in `host_id`.
  3. `host_user_id` is emptied.
- **Who else notices:** Today the people of a trip or event lose their meeting point when the host who set it leaves. With this proposal they keep it, but only a host may change it or take it back.
- **Shown by:** measured: host_user_id gone, so today the others lose it; written at src/routes/circle.ts:1483, only by a host (circle.ts:130); shown to the people of the trip or event without the host's name, and only the one in use (circle.ts:1414). One that was replaced or taken back stays stored and is shown to nobody (circle.ts:1475, 1637), so those go in any case. context_id is the number of a trip or an event. host_user_id may not be empty today; it is loosened with the last step. Same treatment as the trip and the event themselves (TRI-1, EVE-1) and as a meeting point in a trip plan (TRI-5); rule 3.

## `circles`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** The name, description, photo and city of their circle.
- **Why:** A circle with nobody else in it goes. Of one with members only its name stays, without yours.
- **What is done:**
  1. The rows go where `owner_id` is the person, only where no row of `circle_memberships` whose `user_id` is its `owner_id` names somebody else in `other_id`.
  2. `owner_id` is emptied, and `description`, `cover_image_url`, `city`, `visibility` are emptied there.
- **Needed first:** The file has to go from the storage as well. Another branch clears the folders of a person at the end of the deletion (claude/rc-erasure-files-and-writes) and finds the picture as soon as this step has emptied the column. So that branch comes first, and then the lines in service-lines.patch.
- **Who else notices:** The members lose the circle in any case. They are stored under its owner and go with the owner, so nobody can open what stays.
- **Not certain:** The ruling of 23 August 2026 says that members keep the circle. It cannot do that today: members are stored under the owner's number (src/routes/locateFriends.ts:172) and go with the owner. What stays is a name that nobody can open, and it may be the person's own. Letting every circle go with its owner would take nothing more from anybody and leave nothing behind. That is for the owner to say. Its photo is in no list of files that go with the account (src/test/helpers/accountFileColumns.ts:94), so the file has to be collected before these steps run.
- **Shown by:** measured: owner_id unnamed, but name, description, photo, city and audience stay; nothing in the server or the app writes it, it is only read (src/routes/events.ts:8041, src/lib/inputAssistance/searchCandidates.ts:1772, src/routes/hashtags.ts:699); an uploaded photo carries its owner's number in the address (src/services/accountDeletion/accountFiles.ts:22). The audience is emptied, too, so that no list offers a circle that nobody can open. Ruling CIR-1 keeps it for the members, rule 3 lets it go when nobody else is in it.

## `event_activity_log`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Who did what in an event: joined, left, invited, removed, cancelled, moderated.
- **Why:** Whoever runs the event needs to see what happened in it. They do not need to see that it was you.
- **What is done:** A number that leads to nobody takes the place of the person in `metadata` where it has the person somewhere inside.
- **Not certain:** The reason a host or an administrator typed for a cancellation or a hide is free text and stays.
- **Shown by:** measured: actor_id unnamed, the action and its details stay; written at src/routes/events.ts:4886, src/lib/eventModerationClaim.ts:386, 635, src/lib/eventLifecycle.ts:361, src/routes/admin.ts:2484, 3057 and by remove_reported_content (src/migrations/4004_reported_content_audited_removal.sql). The details name people as well: targetUserId (events.ts:5390, 5441, 5539, 5552, 5566, 5598, 5866, 5898, 6480), inviteeId (5661) and circleId, which is the owner of a circle (6894). They are shown as they are to host, co-hosts and moderators (events.ts:6507), so a number that leads to nobody takes the person's place there. The rows must stay: a moderator's hide is read back from them (eventModerationClaim.ts:589). The code compares these numbers only for people who are still there (events.ts:7980, src/lib/reportedPeople.ts:95). Rules 3 and 4, EVE-8.

## `event_agenda_items`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Points on the programme of an event, with their place.
- **Why:** The programme stays for the others at the event. Who added a point is no longer named.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: added_by unnamed: the database does it, the key lets go of the name; title and place stay; written at src/routes/events.ts:7096 by hosts, co-hosts and guests; goes with an event that goes; rule 3.

## `event_updates`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** News from the host and comments from guests at an event.
- **Why:** The guests read these, so the text stays for them, without your name.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** The ruling speaks of news that attendees read. Comments of guests are stored in the same place and stay as well, while posts on the wall of the same event go (event_posts).
- **Shown by:** measured: author_id unnamed: the database does it, the key lets go of the name; the text stays and is shown to the others as before (src/routes/events.ts:6298); written at events.ts:4409 (news) and 6351 (comments, also from guests); goes with an event that goes; ruling EVE-1 (2139).

## `events`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Events they host: title, description, place, time, cover photo and audience.
- **Why:** An event nobody else takes part in goes. One with guests stays for them, without your name and without a cover photo of yours.
- **What is done:**
  1. The rows go where `host_id` is the person, only where no row of `event_rsvps` whose `event_id` is its `id` names somebody else in `user_id`, and no row of `event_attendees` whose `event_id` is its `id` names somebody else in `user_id`, and no row of `event_attendee_states` whose `event_id` is its `id` names somebody else in `user_id`, and no row of `event_waitlist` whose `event_id` is its `id` names somebody else in `user_id`, and no row of `event_join_requests` whose `event_id` is its `id` names somebody else in `user_id`, and no row of `event_roles` whose `event_id` is its `id` names somebody else in `user_id`, and no row of `event_cohosts` whose `event_id` is its `id` names somebody else in `user_id`, and no row of `event_updates` whose `event_id` is its `id` names somebody else in `author_id`, and no row of `event_posts` whose `event_id` is its `id` names somebody else in `author_id`, and no row of `event_media` whose `event_id` is its `id` names somebody else in `uploader_id`, and no row of `event_agenda_items` whose `event_id` is its `id` names somebody else in `added_by`, and no row of `event_reviews` whose `event_id` is its `id` names somebody else in `reviewer_id`, and no row of `event_reports` whose `event_id` is its `id` names somebody else in `reporter_id`, and no row of `reports` whose `target_id` is its `id` names somebody else in `reporter_id`, and no row of `moderation_reports` whose `subject_id` is its `id` names somebody else in `reporter_id`, and no row of `message_thread_members` whose `thread_id` is its `chat_thread_id` names somebody else in `user_id`.
  2. `cover_url` is emptied where it has the person somewhere inside, and `cover_media_type`, `cover_image_width`, `cover_image_height` are emptied there.
  3. `circle_id` is emptied.
- **Needed first:** The file has to go from the storage as well. Another branch clears the folders of a person at the end of the deletion (claude/rc-erasure-files-and-writes) and finds the picture as soon as this step has emptied the column. So that branch comes first, and then the lines in service-lines.patch.
- **Who else notices:** Guests keep the event without its host. Whoever saved an event that goes, or set a reminder for it, loses that. A post, a memory or a trip plan that names it loses the link, and a vote of a trip group about it goes. An event of somebody else loses its cover if this person had uploaded it.
- **Not certain:** 1. Whoever has a role or has answered can still open such an event (src/lib/eventViewAccess.ts:78), and it is offered to nobody new (src/routes/events.ts:776). 2. An event that is still to come stays open, and only our team can call it off then (src/routes/events.ts:2909, 5043). Whether it is called off when the host leaves is a question for the owner. 3. Whether the cover goes is an open question of the owner (TRI-13). A cover that was restored once does not carry the person's number, and no step finds it. 4. Title, description, exact place, ticket link and safety notes stay as the host wrote them. They can hold a home address or a phone number. 5. A report whose author has already left names nobody, so it does not keep the event. 6. The chat of an event that goes stays behind, with the title of the event and nobody in it.
- **Shown by:** measured: host_id unnamed by its key, so it needs no step; all texts stay; circle_id left: it is the number of a circle's owner, also on an event of somebody else (src/routes/events.ts:8047). Written at src/routes/events.ts:983, 2292, 2794. The address of an uploaded cover begins with the uploader's number (events.ts:870, src/services/accountDeletion/accountFiles.ts:22), so the step empties every cover that holds it, also one that the person put on somebody else's event as a co-host (events.ts:2796). A cover of a co-host, and one that the app drew (src/lib/visuals/service.ts:579), stay. Nobody else means: no answer, seat in the queue, request, role, text, photo, review or report of another person, and nobody else in its chat. An invitation nobody answered does not count, because it goes with the host who sent it, and neither does a bookmark or a reminder. Emptying circle_id opens an event to nobody: the readers that ask for a circle refuse an empty one (src/lib/eventViewAccess.ts:87), the schema knows only public, friends_only and invite_only, and the one reader that wants it empty takes public events only (src/migrations/4294_trip_reusable_events.sql:18). Rulings EVE-1 and MOD-15, rule 3, src/lib/deletion/leftoverIds.ts:196.

## `generated_visuals`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Pictures the app drew for events, trips and places, and the wording it used.
- **Why:** A picture of a shared event, trip or place stays for the others. Your name goes, and so does the copy of your text it was drawn from.
- **What is done:**
  1. `owner_user_id` is emptied, and `input_snapshot`, `final_prompt` are emptied there, only where `entity_type` is `event` or `trip`.
  2. `owner_user_id` is emptied.
  3. `verified_by` is emptied.
  4. `source_image_url` is emptied where it has the person somewhere inside, and `source_url` is emptied there.
  5. A number that leads to nobody takes the place of the person in `moderation_details` where it has the person somewhere inside.
- **Who else notices:** Guests of the event and members of the trip keep the picture.
- **Not certain:** Another branch is changing this table right now. This is a proposal for its state today. A picture that still waits to be drawn at that moment loses its wording and then fails. If an administrator had a picture drawn again, it belongs to the administrator (src/routes/visuals.ts:214), and the copy of the host's text stays in it, as the text stays in the event or trip itself. Whether a cover the app drew stays on a shared event or trip is an open question of the owner (docs/qualification/claude-erasure-reconciliation/README.md:397). If the event or trip itself goes, because nobody else is part of it, this row and its file stay without any name. The file would have to go first, and no step does that today.
- **Shown by:** measured: owner_user_id left, verified_by left; both have no key and may be empty. Written at src/lib/visuals/service.ts:320 for the host of an event, the owner of a trip or an administrator (src/routes/visuals.ts:54), and at src/routes/adminPlaceImages.ts:291, :351, :416, :507, :638 for the administrator who checked it. input_snapshot and final_prompt copy the title, place and description of the event or trip (src/lib/visuals/service.ts:110-142), and nothing but the administrators' list reads them once the picture is there. An administrator can also set a photo by its address (src/routes/adminPlaceImages.ts:486); the address of a person's photo contains their id, and its file is gone, so the fourth step empties it. Not measured: moderation_details names the administrator who blocked all pictures of an event, trip or place, also those of other owners (src/routes/adminVisuals.ts:426); the last step puts a random number there. Others see the picture through the event, trip or place, not through the owner (src/lib/mediaAccess.ts:900). src/lib/deletion/leftoverIds.ts:115 proposes to take both names off. ADM-1, POS-16.

## `live_place_recap_versions`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** The drafts and published versions of such a summary, with title and place.
- **Why:** They stay or go with the summary they belong to. Who checked and published them is no longer named.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: reviewed_by unnamed; published_by unnamed: the database does it, the keys let go of the names; title and place stay; written by the same functions (src/migrations/2067_live_place_recap_integrity_hardening.sql:106, 128, 155); place_snapshot holds only number, name and city of the place (src/routes/placeRecaps.ts:101); ruling PLA-1.

## `meetup_time_options`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** The times proposed for a meetup, with a short label.
- **Why:** The times belong to the meetup and name nobody. They stay or go with it.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: untouched, it hangs on the meetup (meetup_id); no column names a person, so there is nothing to take off, and when a meetup goes, the database does it through the key; written at src/routes/meetups.ts:738 by whoever plans the meetup: day, time and a label of up to 200 characters; rule 3.

## `meetups`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Meetups they planned: title, description, place and time.
- **Why:** A meetup that nobody else was asked to goes. One with others stays for them, without your name.
- **What is done:** The rows go where `creator_id` is the person, only where no row of `meetup_invites` whose `meetup_id` is its `id` names somebody else in `user_id`, and no row of `trip_members` whose `trip_id` is its `trip_id` names somebody else in `user_id`, and no row of `trips` whose `id` is its `trip_id` names somebody else in `owner_id`, and `profiles` has no row whose `id` is its `circle_owner_id`.
- **Who else notices:** A meetup without a trip can no longer be changed or called off by anybody. When the owner of a circle leaves, members who were not invited one by one lose the meetups of that circle.
- **Not certain:** When the owner of a circle leaves, the link to the circle is emptied, and the rule that only people in the circle may see the meetup ends with it (src/lib/meetupTripAccess.ts:138). Somebody who was invited and later removed from the circle can then open it again. This step looks at trips, so it has to run before them, and a condition on trips must not look at meetups in turn.
- **Shown by:** measured: creator_id unnamed; circle_owner_id unnamed; title, description and place stay; written at src/routes/meetups.ts:185, 471, 515, 856, 1184. Others can open a meetup if they were invited, are on its trip or are in its circle (src/lib/meetupTripAccess.ts:187), so these are the people who count. A friend who may open it without an invitation counts once they answered, because the answer is stored like an invitation (src/routes/meetups.ts:683); without an answer nobody opens it that way once its creator is gone. What stays loses both names through the keys. Ruling CIR-1 (2139), rule 3.

## `roam_activity_deliveries`

Would stay without the person.

- **Holds:** Notices about an outing: a moved meeting point, a confirmed place, new pictures
- **Why:** Notices to you go with your account. If you told guests about a moved meeting point or a confirmed place, they keep that notice without your name.
- **What is done:** `sender` is emptied, only where `topic` is `meeting_point` or `join_decision`.
- **Who else notices:** Guests lose the notices about this person's pictures, because the pictures go as well.
- **Shown by:** measured: somebody else's row that hangs on roam_occurrences gone, recipient gone, sender gone; written by a trigger, src/migrations/4253_roam_activity.sql:45. The sender is whoever acted: the host, a co-host, or the one who booked for a group (line 40). When a co-host leaves, the outing goes on, but the key of the sender takes the notice away from the guests. The step empties the sender first, and the column is loosened with it. The list shows no sender and still shows a notice without one (src/migrations/4257_roam_activity_profile_lookup.sql:3 and 12). Notices about new pictures still go, because the pictures do. Ruling: an event and the news about it stay for the people who attend, and the author's name goes (owner, 23 August 2026, src/migrations/2139_shared_content_tombstones.sql:30).

## `shared_moments`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** An album they started about a place, a day or a trip.
- **Why:** An album with nobody else in it goes. One with others stays for them, without your name.
- **What is done:**
  1. The rows go where `owner_id` is the person, only where no row of `shared_moment_memberships` whose `moment_id` is its `id` names somebody else in `user_id`, and no row of `shared_moment_contributions` whose `moment_id` is its `id` names somebody else in `contributor_id`.
  2. `owner_id` is emptied.
  3. After `live_place_recaps`.
- **Who else notices:** Today the other members lose the album, with every text they wrote in it. With this proposal they keep it, but nobody can accept new texts, pictures or members any more.
- **Not certain:** This changes what the deletion does today, and the owner never decided it. An earlier step deletes everything the person put into their own albums (src/services/accountDeletion/AccountDeletionService.ts:1894), also accepted texts that would stay in the album of somebody else. An album also stays if the only other person never answered the invitation, because the check cannot look at the answer.
- **Shown by:** measured: owner_id gone, and with it everything others put in (moment_id gone in shared_moment_contributions and shared_moment_memberships). Written at src/routes/sharedMoments.ts:78, 230. Only a comment in the code says that the album goes with all of it (src/services/accountDeletion/AccountDeletionService.ts:1887); the owner did not decide it (CIR-3). For trips, events, circles and meetups the owner ruled that they stay for the others (TRI-1, EVE-1, CIR-1); rule 3. An album without its owner still opens for the others: the server asks only for their own place in it (sharedMoments.ts:302, src/lib/places/sharedMoments.ts:9). owner_id may not be empty today; it is loosened with the second step.

## `event_attendee_states`

Would go. One of the 312 undecided tables.

- **Holds:** Who came to an event, who did not, and who noted it.
- **Why:** Whether you came goes with you. What you noted about others stays for them, without your name.
- **Needed first:** The repair is written and tested (src/test/db/fixtures/eventManagerErasureProposal.sql) and needs a number. Until it is installed, the deletion of everybody who ever decided about a guest breaks at its last step, after the content is gone.
- **Who else notices:** The host loses the record that this person came or stayed away.
- **Shown by:** measured: user_id gone; confirmed_by unnamed; no_show_by unnamed, but the made-up row had no decision in it. With one the deletion breaks: the key empties the name, the guard event_manager_attendance runs and finds that nobody decided (src/migrations/4358_event_attendance_manager.sql:30, 45, 62; asked for an empty name, it answers "Attendance authority changed"). Once the guard lets an emptied name pass, the database does it. Written at src/routes/events.ts:4004, 4163, 4170; ruling EVE-4 (2138).

## `event_cohosts`

Would go. One of the 312 undecided tables.

- **Holds:** Who helps a host with an event, and who added them.
- **Why:** Your own role goes with you. A helper you added stays, without a note that it was you.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** The host loses a helper.
- **Shown by:** measured: user_id gone; added_by unnamed: the database does it, the key lets go of the name; written at src/routes/events.ts:5857; ruling EVE-3 (2135).

## `event_join_requests`

Would go. One of the 312 undecided tables.

- **Holds:** Who asked to join an event, with a message, and who decided.
- **Why:** Your own request goes with you. A request you decided on stays for the other person, without your name.
- **Needed first:** The repair is written and tested (src/test/db/fixtures/eventManagerErasureProposal.sql) and needs a number. Until it is installed, the deletion of everybody who ever decided about a guest breaks at its last step, after the content is gone.
- **Shown by:** measured: user_id gone; reviewed_by unnamed, but the made-up request was still open. For one that was approved or declined the deletion breaks: the key empties the name, the guard event_manager_review runs and finds that nobody decided (src/migrations/4358_event_attendance_manager.sql:41, 60). Once the guard lets an emptied name pass, the database does it. The message stays and belongs to the person who asked. Written at src/routes/events.ts:3694, 5467 (request), 3818, 3863, 5521, 5593 (decision); ruling EVE-4 (2138).

## `layover_crew_plan_branches`

Would go.

- **Holds:** Who goes where in a plan of several people during a layover.
- **Why:** A split plan names everybody in it. When one of them leaves, the whole plan is withdrawn.
- **What is done:** The rows go where `member_user_ids` is the person.
- **Who else notices:** The rest of the crew has to agree on a new plan.
- **Shown by:** measured: member_user_ids left, because the made-up person was in the plan without being in the crew, which the table refuses for real rows (layover_crew_plan_branch_guard). In real rows the plan is gone before the step runs: when somebody leaves a layover crew or is deleted, every plan that names them goes (layover_crew_plan_member_gone, src/migrations/3872_layover_crew_plans.sql:235; the deletion removes the membership at src/services/accountDeletion/AccountDeletionService.ts:1513). The step makes sure. It has to be a delete: the table refuses every change of a row (src/migrations/3872_layover_crew_plans.sql:194), so taking the id out of the list would stop the deletion. Ruling R1.

## `live_place_recap_chapters`

Would go. One of the 312 undecided tables.

- **Holds:** Chapters of such a summary: the first lines of the posts it uses.
- **Why:** A chapter made from your post quotes your words. It goes, also from the summary of somebody else.
- **What is done:** The rows go where `version_id` leads to a row of `live_place_recap_sources` by its `version_id` whose `contributor_id` is the person.
- **Who else notices:** The owner of somebody else's summary loses all chapters of that version, at most three, also those about other posts. These posts are still in it in full, and a new version writes the chapters again.
- **Shown by:** measured: approved_by unnamed (nothing writes it). The measurement cannot see the text: it is the first 280 characters of a caption (src/lib/places/recaps.ts:29), stored by recap_write_evidence (src/migrations/2066_live_place_recap_lifecycle_rpc.sql:16). A chapter names its post only in a list, and no step can look a list up in another table. So the step takes the chapters of every version that uses a post of the person. A version has three at most, written by the app and never by hand (recaps.ts:27). It has to run before live_place_recap_sources. Rule 1, policy PRO-1.

## `live_place_recap_snapshots`

Would go. One of the 312 undecided tables.

- **Holds:** Copies of the posts in such a summary: author, text and address of the photo.
- **Why:** It is a copy of your post, with your number, your text and your photo. The post goes, so the copy goes too.
- **What is done:**
  1. The rows go where `source_id` leads to a row of `live_place_recap_sources` by its `source_id` whose `contributor_id` is the person.
  2. The rows go where `payload` has the person somewhere inside.
- **Who else notices:** The owner of somebody else's summary loses that part of it.
- **Shown by:** measured: untouched, because the person stands only inside the stored copy. recap_write_evidence stores each source as a whole (src/migrations/2066_live_place_recap_lifecycle_rpc.sql:13), with contributorId, caption, mediaUrl and thumbnailUrl (src/routes/placeRecaps.ts:53, 68). The first step finds the copy through the list of sources, which still names the person at that time, even when the post is already deleted. The second finds every other copy that holds the person's number, as author or in the address of a photo. Rule 1, policy PRO-1.

## `live_place_recap_sources`

Would go. One of the 312 undecided tables.

- **Holds:** Which posts such a summary uses, and whose they are.
- **Why:** Once the copy of your post is out of the summary, the note that it was used has no purpose.
- **What is done:** The rows go where `contributor_id` is the person.
- **Shown by:** measured: contributor_id unnamed; post_id unnamed; the number of the post and its time stay (source_id, provenance); written by recap_write_evidence (src/migrations/2066_live_place_recap_lifecycle_rpc.sql:7); nothing reads it. It has to run after live_place_recap_snapshots and live_place_recap_chapters, which are found through it. Rule 1.

## `live_place_recaps`

Would go. One of the 312 undecided tables.

- **Holds:** Summaries they made of a day at a place or of a shared album.
- **Why:** A summary of your own shared album goes, and so does one that you never published or took back. A published one of a day at a place stays as knowledge of that place, without your name.
- **What is done:**
  1. The rows go where `moment_id` leads to a row of `shared_moments` whose `owner_id` is the person.
  2. The rows go where `owner_id` is the person, only where `status` is `draft` or `reviewed` or `archived` or `removed`.
- **Not certain:** The ruling keeps these summaries as knowledge of a place. But only the owner can open one, in the server (src/routes/placeRecaps.ts:24, 158) and in the app, also a published one. Nobody could read what stays: a title, and copies of other people's posts that nobody can take out any more. Letting all of them go would be cleaner. The hold in erasureHolds.ts:70 is asked before any step runs, so it has to be taken out together with this step.
- **Shown by:** measured: owner_id, archived_by, removed_by and restored_by unnamed; a summary of the person's own album stops the deletion today (moment_id held: erasure_held:moment_recap, src/services/accountDeletion/erasureHolds.ts:70). Written by create_live_place_recap, regenerate_live_place_recap and transition_live_place_recap (src/migrations/2067_live_place_recap_integrity_hardening.sql:106, 128, 155). Only the owner of an album can summarise it (src/routes/placeRecaps.ts:83), and the row must name an album or a day, so it cannot stay without the album. Taking one back only marks it (function transition_live_place_recap), so what the person removed is still stored, and it is no knowledge of the community. Only one that was published before can be restored, so a restored one stays like a published one. One that is being redone counts as a draft and goes. What stays loses all names through the keys. Ruling PLA-1 for places; CIR-4 is open for albums.

## `roam_admission_receipts`

Would go.

- **Holds:** Every action in an outing with its result, such as asking, approving or checking in
- **Why:** This keeps the app from doing the same thing twice. Every entry about your own places goes. What you did for others as a co-host stays, with a number instead of your name.
- **What is done:**
  1. The rows go where `outcome` has the person somewhere inside.
  2. A number that leads to nobody takes the place of the person in `command` where it has the person somewhere inside.
  3. A number that leads to nobody takes the place of the person in `actor_id`.
- **Shown by:** measured: actor_id left, somebody else's row that hangs on roam_occurrences gone; written at src/migrations/4234_roam_public_live_plans.sql:307 and src/migrations/4237_roam_restart_recovery.sql:12. Every entry about a guest names that guest in the result (bookerId, src/migrations/4234_roam_public_live_plans.sql:305), also when a host made it, and no result names anybody else. So the first step finds every entry about the person. A co-host who was removed stands only in the command of the host (cohostId, src/routes/roamOutings.ts:126), and the second step puts a number there. What is left are acts of a co-host for other guests or for the outing. Others need them: a guest who was turned away because the outing was full gets the offer of another one only through that entry, whoever wrote it (src/migrations/4236_roam_assisted_offers.sql:91 and 98-102, src/migrations/4390_roam_last_call.sql:42-43). An entry that only closes an unused key names nobody else and stays with the number too. Ruling: what only concerns the person goes, shared things stay without the name (owner, 23 August 2026).

## `roam_assistance_grants`

Would go.

- **Holds:** During which hours a host lets the app fill the last places
- **Why:** It belongs to the outing that you host and goes with it.
- **What is done:** The rows go where `host_id` is the person.
- **Who else notices:** Guests who hold an offer for that outing lose it, as they lose the outing.
- **Shown by:** measured: host_id left, somebody else's row that hangs on roam_occurrences gone. In practice the row goes already: only the host of the outing can write it (src/migrations/4236_roam_assisted_offers.sql:128 and 134), an outing never changes its host, and it goes with that host. The made-up row belonged to the outing of somebody else. The step only makes sure.

## `roam_final_applications`

Would go.

- **Holds:** Who asked for a place in the last minutes before an outing
- **Why:** Your request for a place is yours. Nobody needs this mark once the request is gone.
- **What is done:** The rows go where `viewer` is the person.
- **Shown by:** measured: somebody else's row that hangs on roam_assistance_grants gone, somebody else's row that hangs on roam_occurrences gone, viewer left; written by a trigger with every late request, src/migrations/4236_roam_assisted_offers.sql:73. Nothing links it to the account, so it stays when a guest leaves and the outing goes on. It is only read together with the request itself (lines 41, 60 and 243), and that goes. Ruling: what only concerns the person goes (owner, 23 August 2026).

## `roam_occurrences`

Would go.

- **Holds:** An outing: meeting point, time, number of places, host and co-hosts
- **Why:** An outing that you host goes with your account. In somebody else's outing you are only taken off the list of co-hosts.
- **What is done:**
  1. The person is taken out of `cohosts`.
  2. A number that leads to nobody takes the place of the person in `creation_terms` where it has the person somewhere inside.
- **Who else notices:** If the host leaves, the outing disappears for everybody: co-hosts, guests who have a place, and groups that planned it. Nobody is told. If the owner of a shared moment leaves, the outings of other hosts in that moment go today as well. The proposal for shared moments would keep them.
- **Not certain:** Two questions for the owner. First: what should happen to an outing that is still to come when its host leaves? That is open (docs/qualification/claude-erasure-reconciliation/README.md:391). Events and meetups stay for the others without the host (owner, 23 August 2026). A public outing cannot stay like that, because nobody can open it once the host's post is gone (src/migrations/4234_roam_public_live_plans.sql:17-38). The deletion could wait until the outing is over, as it does for a Buddy booking, or the guests could be told. Second: the owner decided on 22 December 2026 that a co-host who is added or removed is a change that needs fresh approval (docs/qualification/booking-recovery/owner-decisions-20261222.md:170-171). That is not built yet. Once it is, taking a co-host off the list may start it. Should it also start when that co-host only deletes the account?
- **Shown by:** measured: cohosts left, host_id gone, somebody else's row that hangs on shared_moments gone; written at src/migrations/4233_roam_occurrence_admission.sql:69, src/migrations/4234_roam_public_live_plans.sql:65 and src/migrations/4248_roam_public_hosts.sql:38. The stored terms of an outing in a shared moment hold the first list of co-hosts a second time (creation_terms, src/migrations/4233_roam_occurrence_admission.sql:65), so a number takes the place of the id there. The host never changes, and the key of the host takes the outing with it. For the lists of a group's request the owner ruled the same on 22 December 2026 (docs/qualification/booking-recovery/owner-decisions-20261222.md:315). The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.

## `shared_moment_audit_events`

Would go. One of the 312 undecided tables.

- **Holds:** A log of such an album: who created it, invited, joined, left or approved.
- **Why:** Nobody reads this log. What you did in an album is of no use to anybody once you are gone.
- **What is done:**
  1. The rows go where `actor_id` is the person.
  2. A number that leads to nobody takes the place of the person in `metadata` where it has the person somewhere inside.
- **Shown by:** measured: actor_id unnamed, the kind of entry and its details stay; moment_id gone; written at src/lib/places/sharedMoments.ts:16 (calls at src/routes/sharedMoments.ts:87, 134, 160, 184, 197, 210, 232, 266, 280, 293); nothing reads it. When somebody else invited this person or answered their request, the number stands only in the details (metadata userId, src/routes/sharedMoments.ts:134, 197), so another number takes its place there. No source gives the log a purpose (CIR-7), so rule 1.

## `shared_moment_contributions`

Would go. One of the 312 undecided tables.

- **Holds:** Texts and pictures they put into the album of somebody else.
- **Why:** What you put into the album of somebody else is yours, and goes with your account.
- **What is done:**
  1. The rows go where `contributor_id` is the person.
  2. Also right after the start of the deletion, before any content goes.
- **Who else notices:** The album of somebody else loses the texts and pictures that this person added.
- **Not certain:** The owner may prefer that accepted texts stay without the name, as in August. Then the server has to hide texts from private accounts first, and the key of the table has to let two of them stay (src/routes/sharedMoments.ts names the same columns when it writes).
- **Shown by:** measured: contributor_id is emptied and the row stays with its text; approved_by is emptied. Written at src/routes/sharedMoments.ts. The step goes further than ruling 2 as it was built (CIR-3: a text with words stays without the name), for two reasons. A text from a private account is shown only to members who follow that person (src/routes/sharedMoments.ts:336), and without a name it passes the check for everybody in the album (src/lib/privacyFilter.ts:137). And two texts of one person in one album become the same row once the name is gone, which the key of the table refuses (src/migrations/2064_shared_moments_foundation.sql:47), so such a deletion does not start today (CIR-4, src/services/accountDeletion/erasureHolds.ts:153).

## `shared_moment_memberships`

Would go. One of the 312 undecided tables.

- **Holds:** Who is in such an album, in which role, and who invited them.
- **Why:** Your own place in it goes. Somebody you invited stays, without a note that it was you.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** Today the other members lose their place when the person who started the album leaves.
- **Shown by:** measured: user_id gone; invited_by unnamed: the database does it, the key lets go of the name; moment_id gone (with an album the person started); written at src/routes/sharedMoments.ts:83, 130, 153, 156, 180, 193, 207; no free text; rules 1 and 3.

## `circle_invites`

Goes already. One of the 312 undecided tables.

- **Holds:** Who invited whom into a circle, and the answer.
- **Why:** An invitation ends when one of the two people is gone.
- **Who else notices:** An open invitation disappears for the other person.
- **Shown by:** measured: owner_id gone; recipient_id gone; written at src/routes/friends.ts:805, 816 and src/lib/circleStanding.ts:77, 156, 183; no free text; rule 1.

## `circle_memberships`

Goes already. One of the 312 undecided tables.

- **Holds:** Who is in whose circle.
- **Why:** Being in a circle ends when one of the two people is gone.
- **Who else notices:** When the owner of a circle leaves, all its members lose the circle and what was open only to it.
- **Shown by:** measured: user_id gone; other_id gone; written at src/lib/circleStanding.ts:152; no free text; rule 1.

## `event_attendees`

Goes already. One of the 312 undecided tables.

- **Holds:** Who is on the guest list of an event.
- **Why:** It says that you take part. Without you there is nothing to say.
- **Who else notices:** The host sees one guest less.
- **Shown by:** measured: user_id gone; written at src/routes/events.ts:375, 3283; rule 1.

## `event_invites`

Goes already. One of the 312 undecided tables.

- **Holds:** Who invited whom to an event, and the answer.
- **Why:** An invitation ends when one of the two people is gone.
- **Who else notices:** People they invited lose an open invitation. Whoever has a seat keeps it. Somebody who accepted and still waits in the queue of an event by invitation has to be invited again.
- **Shown by:** measured: inviter_id gone; invitee_id gone; written at src/routes/events.ts:5655; an invitation counts only together with the record of who sent it (events.ts:7980), so a row without the sender would open nothing; rule 1. An event by invitation asks for it again when a seat becomes free (events.ts:3386).

## `event_roles`

Goes already. One of the 312 undecided tables.

- **Holds:** Who is host, co-host, moderator or banned at an event.
- **Why:** Your role at an event ends with your account. A ban here only counts for this one event.
- **Who else notices:** The host loses a co-host or moderator. If the host is gone already, nobody may run the event any more.
- **Shown by:** measured: user_id gone; written at src/routes/events.ts:1034, 3925, 5861, 6466. A ban names an account, so it cannot stop a new one either way, and the log of the event still says that somebody was banned (events.ts:6480). Rule 1.

## `event_rsvps`

Goes already. One of the 312 undecided tables.

- **Holds:** Whether they go to an event.
- **Why:** It is your own answer.
- **Who else notices:** The host sees one guest less. The free seat is not offered to the queue by itself.
- **Shown by:** measured: user_id gone; written at src/routes/events.ts:3020, 3274, 3563, 3845, 5556, 5755 and by event_manage_rsvp and accept_waitlist_seat; policy PRO-1 names it as content that goes. Only the routes offer a freed seat to the queue (syncEventState, events.ts:616).

## `event_share_links`

Goes already. One of the 312 undecided tables.

- **Holds:** Links they made to share an event.
- **Why:** A link works only as long as the person who made it may run the event.
- **Who else notices:** Whoever still has the link cannot open the event with it.
- **Shown by:** measured: creator_id gone; written at src/routes/events.ts:6026; a link is worth what its maker may do now (events.ts:2363), so it would open nothing anyway; rule 1.

## `event_waitlist`

Goes already. One of the 312 undecided tables.

- **Holds:** Their place in the queue for a full event.
- **Why:** It is your own place in the queue.
- **Who else notices:** If the person had been offered a seat, nobody offers it to the next in the queue until something else changes at the event.
- **Shown by:** measured: user_id gone; written at src/routes/events.ts:477 and by claim_waitlist_seat; rule 1.

## `meetup_invites`

Goes already. One of the 312 undecided tables.

- **Holds:** Who was asked to a meetup, and the answer.
- **Why:** It is your own answer.
- **Who else notices:** Whoever planned the meetup sees one answer less.
- **Shown by:** measured: user_id gone; written at src/routes/meetups.ts:230, 586, 683; rule 1.

## `meetup_time_votes`

Goes already. One of the 312 undecided tables.

- **Holds:** Which of the proposed times suits them.
- **Why:** It is your own vote.
- **Who else notices:** The others see one vote less.
- **Shown by:** measured: user_id gone; written at src/routes/meetups.ts:791; rule 1.

## `roam_assisted_offers`

Goes already.

- **Holds:** Offers of a place in another outing after one was full
- **Why:** The offer was made to you alone.
- **Who else notices:** If the host of the offered outing leaves, guests lose the offer together with the outing.
- **Shown by:** measured: somebody else's row that hangs on roam_assistance_grants gone, somebody else's row that hangs on roam_occurrences gone, viewer gone; written at src/migrations/4236_roam_assisted_offers.sql:192 and src/migrations/4390_roam_last_call.sql:66. Ruling: what only concerns the person goes (owner, 23 August 2026).

## `roam_cohost_invites`

Goes already.

- **Holds:** Invitations to help host an outing, and whether they were accepted
- **Why:** An invitation that you received is yours. Invitations to your own outing go with the outing.
- **Who else notices:** If the host leaves, the people who were invited lose the invitation together with the outing.
- **Shown by:** measured: somebody else's row that hangs on roam_occurrences gone, recipient gone; written at src/migrations/4248_roam_public_hosts.sql:28. The handle that the host types is only used to look the person up (line 25) and is not stored. Ruling: what only concerns the person goes (owner, 23 August 2026).

## `roam_community_publishers`

Goes already.

- **Holds:** Which public circles publish their posts to followers
- **Why:** A circle can only publish while its owner is there. The circle itself stays for its members.
- **Who else notices:** Followers lose the circle from their list and its posts from their feed.
- **Shown by:** measured: somebody else's row that hangs on circles gone; written at src/migrations/4252_roam_discovery_catalog.sql:135. A trigger ends the publishing as soon as the circle has no owner (line 73). The circle itself stays, as the owner ruled on 23 August 2026.

## `roam_parties`

Goes already.

- **Holds:** Who asked for places in an outing, how many, and the answer
- **Why:** Your request for places is yours. The places become free for others.
- **Who else notices:** If the person asked for a whole group, everybody in it loses the places, and nobody is told. The host sees free places again.
- **Not certain:** What should happen to an outing that is still to come, and to the places in it, when somebody leaves is an open question to the owner (docs/qualification/claude-erasure-reconciliation/README.md:391). The deletion does not look at it today (src/services/accountDeletion/erasureHolds.ts:94-98). Possible answers: the places go without a word, as today; the group is told; or the deletion waits, as it does for a Buddy booking.
- **Shown by:** measured: booker_id gone, somebody else's row that hangs on roam_occurrences gone; written at src/migrations/4233_roam_occurrence_admission.sql:220, src/migrations/4234_roam_public_live_plans.sql:268 and src/migrations/4236_roam_assisted_offers.sql:161. Ruling: what only concerns the person goes (owner, 23 August 2026).
