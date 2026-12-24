# Chats

**Suggestion:** A chat with others stays for them, without the name and the messages of the person who left. A chat that nobody else is in goes. Reactions and earlier versions of messages go.

**Why:** The others keep what they wrote themselves.

17 tables: 7 go already, 5 would go, 5 would stay without the person. **Not approved.**

[All groups](../proposals.md). Digest `90e7945c41e079158fdd22334cdafa42661c3fb23608f1170aec99b191a806fa`.

Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.

## `highlight_replies`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** That somebody answered a highlight, and in which chat.
- **Why:** That there was a reply stays with the highlight of the other person, without your name. Your words were in the chat and go from there.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** No code reads this table. Without the name a row has no use, so it could go as well.
- **Shown by:** measured: replier_id unnamed by its key, highlight_id gone. The database does it. Written at src/routes/highlights.ts:2783; the words go into the chat as messages (:2769). thread_id leads to a chat the other person still has, where the messages and the membership of this person are gone. Ruling 3 names this column (src/migrations/2139_shared_content_tombstones.sql:31).

## `message_threads`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Conversations: the kind, the title, who opened it and what it belongs to.
- **Why:** A conversation with others stays for them, without your name. One that nobody else is or was in goes.
- **What is done:**
  1. The rows go where `id` leads to a row of `message_thread_members` by its `thread_id` whose `user_id` is the person, only where no row of `message_thread_members` whose `thread_id` is its `id` names somebody else in `user_id`, and no row of `messages` whose `thread_id` is its `id` names somebody else in `sender_id`, and `events` has no row whose `chat_thread_id` is its `id`, and `rent_buddy_bookings` has no row whose `telegraph_thread_id` is its `id`, and `rab_introductions` has no row whose `thread_id` is its `id`.
  2. `created_by` is emptied.
  3. `circle_owner_id` is emptied, and `title` is emptied there.
  4. Only once the database says that the change it needs is installed: `account_table_doors_ready()`.
- **Who else notices:** The others keep the conversation with what they wrote themselves. A circle chat loses its title and its host.
- **Not certain:** 1. Open contradiction CHA-1: the ruling of 23 August 2026 keeps messages without the sender, the code and the public policy delete them. These steps fit both answers. 2. The other way for a circle chat is to end it with the circle. Then everybody in it loses what they wrote there. 3. What becomes of the chat of a trip that goes is an open decision (OD-1012-DEL-1, TRI-4). Here only a chat that nobody else is or was in goes. 4. A title that somebody typed can hold a name. Nothing finds that.
- **Shown by:** measured: created_by left, it has no key; circle_owner_id held: whoever owns a circle chat cannot be deleted at all today (src/services/accountDeletion/erasureHolds.ts:67, CIR-2). The opener is written at src/services/telegraph/groupFormation.ts:290, src/migrations/4405_rab_booking_chat.sql:146 and src/migrations/4224_rab_trip_gap_and_introductions.sql:112. The title of a circle chat is the owner's name (src/lib/chatSync.ts:274, src/services/groupChatSync.ts:275), so it is emptied with the owner. Nobody else means: no other member, also none who left, and no message of another person. A chat that an event, a booking or an introduction still points to is kept, whoever's it is: an event cannot get a new chat (src/routes/events.ts:4654), and an introduction would refuse the removal. The steps for events run before these, so the chat of an event that goes is found here and goes too. Those for trips run after them, because a trip refuses to go while it has a chat (TRI-4). A circle chat without an owner needs the change in src/test/db/proposals/account_table_doors.sql: the rule chk_thread_context has to allow it (src/migrations/4405_rab_booking_chat.sql:63), and the stop circle_chat has to go at the same time, also for a circle chat with nobody else in it. Without the doors the question before a deletion says no, so with a yes to these steps no deletion could start. For the server it is then a chat without a host (src/domain/telegraph/policies/groupControlsPolicy.ts:222, src/lib/circleSeat.ts:49). Rule 3, CHA-5, src/lib/deletion/leftoverIds.ts:117.

## `messages`

Would stay without the person.

- **Holds:** Messages. Here only: messages of other people that show a shared post or profile.
- **Why:** Your own messages already go. When somebody shared your post or profile in a chat, their message stays, and your name, picture and words have to come out of the copy in it.
- **Needed first:** The server has to store only the number of the shared post or profile, and one change of the database has to take the copied name, picture and words out of the old cards. A step could only find the number of the account and not the name, and every change of a message starts other work (it goes into the log of chats and to the phones).
- **Who else notices:** The people in these chats see that the post or profile is no longer there, as today.
- **Shown by:** the deletion already removes the messages of the person (CHA-1). NOT measured: a shared post is stored the way the app sent it, with the name, handle, picture address and text of the author (src/services/telegraph/legacyCardWrite.ts:6-13, src/routes/messaging.ts:2647, src/lib/threadMessage.ts:108, src/services/telegraph/sharedCardTruth.ts:185-203), and a shared profile with the account number (src/routes/telegraphShare.ts:142, 159-160). When a chat is shown, the reader puts the living post in place of these copies, so nobody sees them any more, but they stay in the row.

## `telegraph_memory_sources`

Would stay without the person.

- **Holds:** From which chat message a private memory was made.
- **Why:** The link goes with your memory. Where somebody else made a memory from your message, the link in their entry is emptied, and nothing else about you stands there.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: memory_id gone, message_id unnamed, so the entry of somebody else stays without the link; written by a function (src/migrations/4015_telegraph_memory_sources.sql:54). It copies no text, picture, place or name (:1-2). Ruling 1 for the own memory, ruling 3 for the other one. It names nobody.

## `telegraph_thread_controls`

Would stay without the person.

- **Holds:** Rules of a group chat, such as who may write or send links.
- **Why:** The rules belong to the conversation and name nobody. They stay as long as it does.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** The others in the group. Only a host can change the rules (src/routes/telegraphGroups.ts:178). If the only host leaves and only hosts may write, nobody can write there any more (src/domain/telegraph/policies/groupControlsPolicy.ts:169).
- **Not certain:** That is better repaired in the app than here: rules for hosts should not count in a chat that has no host. The same happens today when the only host just leaves the chat (src/routes/messaging.ts:4073). It is not only theory: these rules are switched on in production since 23 October 2026 (docs/architecture/census-telegraph.md:15793).
- **Shown by:** measured: thread_id untouched, because the conversation stays. Written at src/routes/telegraphGroups.ts:294: four settings and a date, no id of a person. If a conversation goes, its rules go with it. No source names the table. It names nobody.

## `conversation_action_refs`

Would go.

- **Holds:** Which trip, plan, event or place a message in a chat shows.
- **Why:** The link was part of your message and goes with it.
- **What is done:** The rows go where `created_by` is the person.
- **Not certain:** If the owner decides that messages stay without the sender (CHA-1, open), the card stays as well. Then only the name should go here: clear instead of delete, as src/lib/deletion/leftoverIds.ts:114 proposes.
- **Shown by:** measured: created_by left and message_id unnamed, but only because the made-up message showed no such card. In the app a trigger removes the link together with its message (src/migrations/3938_telegraph_conversation_action_refs_writer.sql:93, :157), and only that trigger's function writes one (:132). Nothing reads the table yet. The step makes sure of it. CHA-4.

## `message_edits`

Would go.

- **Holds:** Earlier versions of chat messages that the person changed.
- **Why:** These are texts of yours that you had already replaced. They go with the account.
- **What is done:** The rows go where `editor_id` is the person.
- **Shown by:** measured: editor_id left on a made-up message of somebody else; message_id gone. In the app only the sender can change a message (src/routes/messaging.ts:3626), so every version goes with its message. Written at src/routes/messaging.ts:3667. The step makes sure of it, also if the owner decides that messages stay without the sender (CHA-1, open). Ruling 1, src/lib/deletion/leftoverIds.ts:47.

## `message_reactions`

Would go.

- **Holds:** Who put which emoji on a chat message.
- **Why:** Your reactions to the messages of others go with the account.
- **What is done:** The rows go where `user_id` is the person.
- **Who else notices:** Whoever wrote the message loses the reaction to it.
- **Shown by:** measured: user_id left, it has no key; message_id gone, so reactions to this person's messages go with them. Written at src/server/telegraph/commandRoute.ts:454. The owner's rulings remove the same kind of mark on a post (POS-5). CHA-5, src/lib/deletion/leftoverIds.ts:65.

## `telegraph_forward_media_jobs`

Would go.

- **Holds:** Which photos and videos were copied so that they could be forwarded.
- **Why:** It only keeps track of the copies you forwarded. They go with your messages, and so does this.
- **What is done:** The rows go where `forwarder_id` is the person, only where `state` is `ready`.
- **Not certain:** 1. An unfinished copy keeps the name until that job has run, normally for an hour or two, and longer if the job stands still. 2. One gap: when somebody forwards several photos at once and then takes them back, the text of the message is emptied, and with it the names of the files (src/routes/groupChat.ts:616, src/migrations/4022_telegraph_receipt_and_window_compatibility.sql:135). Until the job has run, this row is the only list of them, and the step would leave files that nobody can name. Both end if the deletion collects the names in storage_paths itself (src/services/accountDeletion/accountFiles.ts:169). Then the step can take every row. That should be done before the step is switched on.
- **Shown by:** measured: forwarder_id left, it has no key; source_message_id unnamed: a row of somebody else who forwarded a photo of this person only loses that link. Written at src/migrations/4016_telegraph_attachment_forwards.sql:76. The names of the copied files begin with the forwarder's id (src/services/telegraph/forwardAttachments.ts:55). Once an hour a job removes the files of every copy whose message is gone, and then the row (src/services/telegraph/forwardAttachments.ts:103, src/lib/telegraphForwardMediaSweep.ts:18). The step takes only finished copies: their message names the files, and the deletion removes those together with the messages (src/services/accountDeletion/AccountDeletionService.ts:814, src/services/accountDeletion/accountFiles.ts:171). For an unfinished copy this row is the only list of its files, so the job has to remove those first. src/lib/deletion/leftoverIds.ts:85.

## `telegraph_outbox`

Would go.

- **Holds:** A log of chats: who sent, changed or took back which message, and when.
- **Why:** It says when you wrote in which conversation. That is yours, and nobody needs it later.
- **What is done:** The rows go where `actor_id` is the person.
- **Shown by:** measured: actor_id left, it has no key. Written by a trigger for every message (src/migrations/2810_telegraph_message_kernel.sql:336). The id stands a second time inside the stored details (:344), and both go with the row. The text of the message is not in it. It is on in production since 23 October 2026 (src/migrations/3938_telegraph_conversation_action_refs_writer.sql:40). A row is only marked as sent (src/migrations/3655_telegraph_outbox_drain.sql:136) and never deleted, so this is no short queue but a log of all messages. Ruling 1, src/lib/deletion/leftoverIds.ts:86.

## `call_participants`

Goes already. One of the 312 undecided tables.

- **Holds:** Who was in a call, in which role, and when they joined and left.
- **Why:** It only says that you were in a call. Nobody can look that up later.
- **Who else notices:** When the person who started a call leaves, the entries of everybody in that call go as well. Nobody can see them.
- **Shown by:** measured: user_id gone; call_id gone (with a call the person started); written at src/lib/calls/callStoreAdapter.ts:148, 207, 215, 323, 334, 396, 405 and by admit_group_call (src/migrations/4339_group_call_presence.sql:37). No free text. No ruling (SAF-10), so rule 1.

## `call_sessions`

Goes already. One of the 312 undecided tables.

- **Holds:** Who started a call, in which chat, trip or event, and when.
- **Why:** It is about calls that you started. Nobody can look up a call that is over.
- **Who else notices:** The other people in the call lose their own entries for it. They could not see them anywhere.
- **Shown by:** measured: started_by gone; written at src/lib/calls/callStoreAdapter.ts:127. The room name is random (src/lib/calls/livekitService.ts:43), the context is the number of a chat, booking, trip or event (src/migrations/0155_calling_system.sql:15). Read only for open calls and for one call by the people in it (callStoreAdapter.ts:166, 238, 351, 374, 427). No ruling (SAF-10), so rule 1.

## `message_attachments`

Goes already.

- **Holds:** Which files belong to a chat message. Nothing is written here yet.
- **Why:** The list of files belongs to your message and goes with it.
- **Not certain:** If the app starts to use this, deletions get stuck. The table refuses to let go of the record of a file (src/migrations/2811_telegraph_message_side_tables.sql:145), and the deletion removes those records before the messages (src/services/accountDeletion/AccountDeletionService.ts:579, :1080).
- **Shown by:** measured: message_id gone. No code writes it (src/migrations/2811_telegraph_message_side_tables.sql:159), and it names nobody. Ruling 1; for the message itself see CHA-1.

## `message_requests`

Goes already. One of the 312 undecided tables.

- **Holds:** First messages to people who had not agreed to a chat, and the answer.
- **Why:** A request only has a meaning between two accounts. It goes with either of them, together with its text.
- **Who else notices:** The person who got the request loses it, also one they refused. A threat in such a text is kept nowhere: a request cannot be reported as such (src/routes/reports.ts:34).
- **Not certain:** 1. An accepted request turns into an ordinary chat message. What happens to that one is the open contradiction on messages (CHA-1). 2. If the app ever sends where a request came from, and that is the profile of a third person, that number would stay in the requests of others. Then the table needs a step.
- **Shown by:** measured: sender_id gone; recipient_id gone. A step empties the text even before that (src/services/accountDeletion/AccountDeletionService.ts:1076). Written at src/routes/messaging.ts:677. A request can also hold the number of the thing it came from, but the app sends none (travel-buddy-standalone/src/services/messaging.ts:441). CHA-3.

## `message_thread_members`

Goes already. One of the 312 undecided tables.

- **Holds:** Who is in which conversation, since when, and how far they have read.
- **Why:** That you were in a conversation, and what you had read there, goes with the account.
- **Who else notices:** The others no longer see that this person was in the chat. A group that belongs to no trip and no circle has one host only, and nobody takes that place when the host leaves (src/services/telegraph/groupFormation.ts:313).
- **Shown by:** measured: user_id gone. Written for example at src/services/telegraph/groupFormation.ts:310, src/lib/chatSync.ts:178 and src/services/telegraph/directConversation.ts:143, no text. CHA-2: a membership has no meaning once the person is gone (src/migrations/2139_shared_content_tombstones.sql:58).

## `message_translations`

Goes already. One of the 312 undecided tables.

- **Holds:** Translations of chat messages, made for the person who read them.
- **Why:** Translations made for you go with the account. Translations of your messages for others go together with the messages.
- **Who else notices:** Somebody who read a message in translation loses the translation together with the message.
- **Not certain:** If the owner decides that messages stay without the sender (CHA-1, an open contradiction), their translations for others stay as well.
- **Shown by:** measured: recipient_id gone; message_id gone. Written at src/services/messageTranslation.ts:1057. The messages of the person are deleted by a step (src/services/accountDeletion/AccountDeletionService.ts:1080), and the translations go with them. CHA-2.

## `saved_messages`

Goes already. One of the 312 undecided tables.

- **Holds:** Which chat messages they saved for later.
- **Why:** Your list of saved messages goes with the account.
- **Who else notices:** Somebody who saved a message of this person loses the entry, because the message is deleted.
- **Not certain:** If the owner decides that messages stay without the sender (CHA-1, open), the entries of others stay as well.
- **Shown by:** measured: user_id gone; message_id gone. Written at src/routes/messaging.ts:4349, src/routes/telegraphMemory.ts:173 and src/migrations/4015_telegraph_memory_sources.sql:59: two ids and a date, no copy of the text (src/services/telegraph/savedMessages.ts:16). CHA-2.
