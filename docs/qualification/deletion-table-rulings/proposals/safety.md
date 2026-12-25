# Safety

**Suggestion:** Emergency contacts, timers for a safe return and old alerts to contacts go. An alert or a check-in around a Buddy meeting stays without the name.

**Why:** A contact is a private matter. What happened at a paid meeting can still matter to the other person.

13 tables: 4 go already, 4 would go, 5 would stay without the person. **Approved on 2026-12-24.**

[All groups](../proposals.md). Digest `3079881b531cfbf8131fc17d6fee489dafdc36bb1ab0fdc25d60337c1b0d2359`.

Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.

## `age_limit_audit_log`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Age limits set for circles and meetups, and who was refused for their age.
- **Why:** The log shows that age limits are enforced. It stays without your name.
- **What is done:** A number that leads to nobody takes the place of the person in `target_id`.
- **Not certain:** No screen and no code reads this log. If the owner does not need it, the rows could also go with the person.
- **Shown by:** measured: actor_user_id is emptied by the database. NOT measured: for a circle, target_id is the number of the person who owns it (src/routes/circleAgeSettings.ts:127, src/lib/circleAge.ts:50), so the owner of a circle stays named today. For a meetup it is the number of the meetup (src/routes/meetups.ts:253, 480, 658). All rows about one circle get the same random number, so they still belong together. R4, ADM-6.

## `circle_audit_events`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** When somebody shared their place, agreed to it, checked in or asked for help.
- **Why:** When you shared your place, and that you agreed to it, concerns only you and goes. A call for help, and what an administrator did, stays without a name.
- **What is done:** The rows go where `actor_user_id` is the person, only where `event_type` is `sharing_enabled` or `sharing_disabled` or `visibility_mode_changed` or `presence_paused` or `presence_resumed` or `checkin_created` or `consent_accepted` or `host_changed_meeting_point`.
- **A lawyer has to confirm:** Whether the proof that somebody agreed to share their place has to be kept after the deletion, and for how long. Without a name it proves nothing.
- **Not certain:** src/migrations/0108_circle_schema_tracked.sql:15 calls it an immutable audit log. The reason an administrator writes (circle.ts:2145) is free text and can contain a name that no step finds.
- **Shown by:** measured: actor_user_id and target_user_id unnamed, the kind of entry and its details stay; written at src/routes/circle.ts:278 (calls at 584, 589, 594, 597, 1273, 1347, 1387, 1498, 1579, 1644, 1727, 2145, 2188), never with a target. Two more calls (680, 2043) write kinds that the table refuses (src/scripts/checkEnumLiterals.ts:231, 241), so they are never stored. Read only by administrators, who see calls for help, entries of administrators and when somebody turned sharing off (circle.ts:2087). Rule 1 for the person's own entries, rule 4 for calls for help, ADM-1 for the entries of administrators; what is left after the step loses the name through the key.

## `rent_buddy_safety_checkins`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Safety check-ins during a Buddy booking, with a short answer.
- **Why:** The check-in stays in the safety record of the booking without your name. What you wrote when you arrived or when all was well goes. Every other answer stays, because it can show that something was wrong.
- **What is done:** `user_id` is emptied, and `response` is emptied there, only where `checkin_type` is `arrival` or `arrived` or `started` or `check_ok`.
- **Who else notices:** The other person of the booking and the safety team. Today the booking goes with the traveller, and the check-ins of the Buddy go with it.
- **A lawyer has to confirm:** How long safety records of a paid meeting may or must stay without names. No period is set.
- **Not certain:** Without the name no screen counts such a row any more (src/routes/rentABuddyRollout.ts:1510). The calm ones could also go completely.
- **Shown by:** measured: user_id unnamed by its key, response still filled; booking_id gone. Written at src/routes/rentABuddy.ts:5135 and :5224 and src/routes/rentABuddySpec.ts:750. The step only touches the four calm kinds; for the others the key takes the name and the words stay. A check-in that says something is wrong also makes an alert with the same words (src/lib/rentBuddyDistress.ts:82), on one of the two ways only since 18 December 2026. Ruling 4, 2138, SAF-7.

## `rent_buddy_safety_events`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Safety alerts around a Buddy booking, with what the person said.
- **Why:** A safety alert stays, so that the team can protect others. Your name goes, whether you raised it or it is about you.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `metadata` where it has the person somewhere inside.
  2. A number that leads to nobody takes the place of the person in `metadata` where it names somewhere inside a row of `rent_buddy_profiles` whose `user_id` is the person.
- **Who else notices:** The safety team and future travellers: repeated alerts about the same Buddy are counted (src/routes/rentABuddy.ts:8032). The other person of the booking, who may need the record to defend themselves.
- **A lawyer has to confirm:** How long an alert about a paid meeting may or must stay without names, for example for claims after an injury or harassment. No period is set.
- **Not certain:** The words can say who somebody is, even without a name beside them. They stay here because the team needs them. Today any alert on a booking stops the deletion of the traveller. Once the booking can stay, an alert that is still open will not, and nobody looks for one: should it hold the deletion until the team has closed it? An alert without a booking leads to nobody once the name is gone, and could go. The alert refuses to let its booking go, so the booking has to stay without the traveller, which a separate change for the bookings is to allow. Besides that, the number of an alert about ending early is a hash of the booking and the person (src/services/notifications/buddySafetyAlertNotifier.ts:102). It has to become a random number, also in the team's notes and notices that point at it, otherwise it still leads to the person.
- **Shown by:** measured: actor_user_id and target_user_id unnamed by their keys; booking_id held (erasure_held:rent_a_buddy_records), so one alert, also a closed one, stops the deletion of the traveller. Written at src/routes/rentABuddy.ts:4343 and :7877, src/routes/rentABuddySpec.ts:915 and src/services/notifications/buddySafetyAlertNotifier.ts:300. The details hold the words of the person and ids of bookings (src/lib/rentBuddySessionNow.ts:335), and for a scam complaint the number of the Buddy profile (src/routes/rentABuddy.ts:7882). Ruling 4, 2138, SAF-7; the owner has it as an open question (MON-7). NOT measured: a complaint about a false meeting place names the Buddy only inside metadata, by the number of the page (src/routes/rentABuddy.ts:7877-7882); the steps reach it.

## `safe_return_contacts`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Whom a traveller chose to be told if they do not come back in time.
- **Why:** Your own list goes with your Safe Returns. Where somebody else chose you, your name, phone number and e-mail address go, and only an empty entry stays for them.
- **What is done:** `contact_user_id` is emptied, and `contact_name`, `contact_phone`, `contact_email` are emptied there.
- **Who else notices:** The traveller who chose this person. A timer that is still running can no longer alert them, and nothing tells the traveller.
- **Not certain:** Older entries can hold a name with a phone number or an e-mail address and no account. If such a person leaves, no link leads there.
- **Shown by:** measured: contact_user_id unnamed, but contact_name, contact_phone and contact_email still filled; session_id gone. Written at src/services/safeReturn/SafeReturnService.ts:288-301; the app sends the name (travel-buddy-standalone/src/components/safeReturn/SafeReturnSetupSheet.tsx:283). Ruling 3, SAF-3.

## `notifications`

Would go.

- **Holds:** Notices, also the alerts that a contact got when somebody did not come back in time.
- **Why:** An alert told your contact your name, the area and the time. It goes together with the timer it was about. So does a notice that you left a trip. Other notices only lose your number.
- **What is done:**
  1. The rows go where `source_id` leads to a row of `safe_return_sessions` whose `user_id` is the person, only where `source_type` is `safe_return_session`.
  2. The rows go where `source_id` has the person somewhere inside, only where `source_type` is `trip_departure`.
  3. A number that leads to nobody takes the place of the person in `source_id` where it has the person somewhere inside.
  4. A number that leads to nobody takes the place of the person in `metadata` where it has the person somewhere inside.
- **Who else notices:** The contact no longer finds the old alert, and the organizer no longer finds the note that somebody left.
- **Not certain:** A digest of several notices and the notice about a layover together hold only a name (src/services/notifications/NotificationDigestService.ts:206-215, src/services/layover/LayoverCrewAbortNotice.ts:324). No step can find a name in a text; old notices would have to be deleted by age.
- **Shown by:** the deletion already removes every notice they got and every one that names them as the person who did something (src/services/accountDeletion/AccountDeletionService.ts:1342-1343). NOT measured: an alert about a missed check-in goes to the contact, the host and the crew with the name, area and time in its text and without actor_id (src/services/safeReturn/SafeReturnNotificationService.ts:260, 357, 435, 511); source_id holds the number of the timer. "Left your trip" has the name in the text and the account inside source_id (src/routes/tripLeave.ts:122-126). A notice about a stamp for a follow (src/routes/follows.ts:261) and one that an administrator wrote (src/routes/notifications.ts:732-739) have the number of the account in source_id or metadata. Ruling 1.

## `safe_return_events`

Would go. One of the 312 undecided tables.

- **Holds:** The log of a Safe Return: started, extended, missed, and who was alerted.
- **Why:** The log of your own Safe Return goes with the account. In the log of another traveller only the fact stays that somebody was told: a number that leads to nobody takes your place.
- **What is done:** A number that leads to nobody takes the place of the person in `metadata` where it has the person somewhere inside.
- **Not certain:** How long this log stays is open (SAF-5). The server still stores the id of the host each time, and it would be better to stop that. The planned receipt of a share stores a hash made from the id of the contact (src/test/db/fixtures/safeReturnShareReceiptProposal.sql:63). That would also lead back to a person (GEN-2).
- **Shown by:** measured: user_id gone, session_id gone. Not measured, read in the code: the log of another traveller names the host of the trip who was told (src/services/safeReturn/SafeReturnNotificationService.ts:443 and :446), and rows of earlier servers name the contact (docs/qualification/safe-return-grants/README.md:50). The step replaces the id wherever it stands in the details. Nothing compares these ids; only the log for staff shows them (src/routes/admin.ts:1053). SAF-3, SAF-5, ruling 3. The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.

## `safe_return_live_shares`

Would go. One of the 312 undecided tables.

- **Holds:** Who could see the area of a traveller during a Safe Return, and until when.
- **Why:** Your own shares go with the account. Where somebody shared with you, your name goes from their entry.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** The traveller who shared. After that nobody can open the share.
- **Shown by:** measured: user_id gone, session_id gone, recipient_user_id and recipient_contact_id unnamed by their keys; written at src/services/safeReturn/SafeReturnLiveShareService.ts:117. The row holds nothing else about the contact. SAF-3. The database does it.

## `safe_return_start_receipts`

Would go.

- **Holds:** When a Safe Return was started and when it was due.
- **Why:** It is the receipt of your own timer and goes with it.
- **What is done:** The rows go where `user_id` is the person.
- **Shown by:** measured: session_id gone; user_id left, but only because the made-up row hung on the timer of somebody else. The trigger always copies the owner of the timer (src/migrations/4360_safe_return_start_receipts.sql:26-27), and nothing else writes it. So a real row already goes with the timer, and the step only makes sure. SAF-3.

## `profile_emergency_contacts`

Goes already. One of the 312 undecided tables.

- **Holds:** Emergency contacts the person saved, with phone number or e-mail address.
- **Why:** It is your own list, and it holds data of other people. It goes with the account.
- **Not certain:** The person who leaves can stand in the list of somebody else, as a name and a number that the other one typed. No link leads there, and it is the address book of the other one.
- **Shown by:** measured: user_id gone; written at src/routes/emergencyContacts.ts:128 and :172, only for the signed-in person. SAF-3.

## `rent_buddy_emergency_contacts_snapshot`

Goes already. One of the 312 undecided tables.

- **Holds:** Whether a traveller wants to be asked after a Buddy session if they are all right. And how many emergency contacts a Buddy had when a booking started.
- **Why:** It is about your own safety at one booking, and nobody else needs it.
- **Shown by:** measured: user_id gone, booking_id gone; written at src/lib/rentBuddySafeReturn.ts:53 for the traveller, whose choice is read at :148 when the session is over, and at src/routes/rentABuddy.ts:3632 for the Buddy who starts the booking: two yes-or-no answers and a number, never a contact. 2138, MON-14.

## `safe_return_pending_alerts`

Goes already.

- **Holds:** Which alerts about a missed check-in still have to be sent.
- **Why:** They belong to your Safe Return, and each one is deleted as soon as it was sent.
- **Not certain:** If the account is deleted while an alert still waits, nobody is told any more. The deletion does not look for that.
- **Shown by:** measured: session_id gone; written by a trigger (src/migrations/4413_safe_return_missed_alerts.sql:24), removed at src/services/safeReturn/MissedAlertRecovery.ts:15. It names nobody. SAF-3.

## `safe_return_sessions`

Goes already. One of the 312 undecided tables.

- **Holds:** A timer for coming back safely, with a note for emergencies.
- **Why:** It is your own safety record. It goes with the account.
- **Not certain:** The app says that sessions older than 90 days are removed (travel-buddy-standalone/app/safety-history.tsx:315), and nothing does that. A timer that still runs is neither closed nor does it stop the deletion, although src/lib/locationPurposes.ts:193 says that it is closed first.
- **Shown by:** measured: user_id gone, subgroup_id unnamed; written at src/services/safeReturn/SafeReturnService.ts:259. Contacts, shares, log and waiting alerts hang on it and go with it. SAF-3.
