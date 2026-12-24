# Reviews

**Suggestion:** For events and Buddies the stars stay, and the words, the photos and the name go. Reviews of places and trips go completely, as today.

**Why:** An average should not change because somebody leaves. The words often show who wrote them.

6 tables: 1 goes already, 3 would go, 2 would stay without the person. **Not approved.**

[All groups](../proposals.md). Digest `e58be5fe7a3af39020fa5ad54b6b4b229c82da9fd8411eb4fe791de991df5b8c`.

Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.

## `event_reviews`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** The stars and the text they gave an event.
- **Why:** The stars stay without your name, because they count in the average. The text goes, because the app does not show it without you.
- **What is done:** `reviewer_id` is emptied, and `body` is emptied there.
- **Who else notices:** The host keeps the stars in the average.
- **Not certain:** This departs from ruling 2 of 23 August 2026 in one point: it keeps the contribution as knowledge, and the text is part of it. Since 18 October 2026 the lists hide such reviews, and the public policy says that reviews are removed. If they are to be shown without a name one day, the text has to stay, and this step has to be left out.
- **Shown by:** measured: reviewer_id unnamed, the text stays; written at src/routes/events.ts:4744. The average counts every row (events.ts:4779). The lists leave out a review whose author is not known (events.ts:4822, 7487, src/routes/reviews.ts:489), so nobody can read the text any more. Ruling EVE-2.

## `rent_buddy_reviews`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Stars, words and pictures a traveller and a Buddy gave each other after a meeting
- **Why:** The other person's average depends on your stars, so the stars stay without your name. Your words, your pictures and the detailed marks go.
- **What is done:**
  1. `reviewer_id` is emptied, and `body`, `photos`, `private_admin_note`, `safety_score`, `communication_score`, `punctuality_score`, `category_ratings` are emptied there.
  2. Only once the database says that the change it needs is installed: `account_booking_records_ready()`.
- **Who else notices:** The person who was reviewed keeps the stars. Today they lose a review whenever a reviewer leaves.
- **Not certain:** The public privacy page counts reviews as content that is removed (travel-buddy-standalone/server/templates/privacy-policy.html:91-92), so it would have to say that the stars stay. General reviews, also those on a Buddy booking, are deleted today (src/services/accountDeletion/AccountDeletionService.ts:1200), and reviews of events keep their stars. All three kinds should follow one rule.
- **Shown by:** measured: gone when either person leaves, and with the booking. That is true only for a review that was never published. Nearly every published one has a row in rab_review_effects that refuses (src/migrations/4380_rab_review_release_effects.sql:22, 40, 95), so today it stops the deletion of both people (src/services/accountDeletion/erasureHolds.ts:90). Written at src/routes/rentABuddy.ts:4788. The average is counted from these rows again at each release (src/migrations/4310_rab_pilot_review_release.sql:46-50). reviewer_id may not be empty today and takes the row along; it is loosened with the step. The pictures are removed from storage before that (src/services/accountDeletion/accountFiles.ts:176). Only staff see the detailed marks, and nothing counts them (travel-buddy-standalone/app/(rent-a-buddy)/admin/reviews.tsx:114). Reviews about the person go with them (src/migrations/2138_profiles_fk_convergence_prep.sql:128), and that stays so. For event reviews the owner ruled that the review stays without its writer (src/migrations/2139_shared_content_tombstones.sql:43). With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it.

## `rab_review_appeals`

Would go.

- **Holds:** Objections to a Buddy review, reviews held back by the team, and the decision.
- **Why:** A review about you goes, and the objections to it go with it. Where a review stays, the objection stays without your name, so that a removed review does not come back.
- **What is done:**
  1. The rows go where `review_id` leads to a row of `rent_buddy_reviews` whose `reviewee_id` is the person.
  2. A number that leads to nobody takes the place of the person in `appellant`.
  3. `decided_by` is emptied.
- **Who else notices:** The person who was reviewed: a removed review stays removed, and an open objection of theirs is still decided.
- **Not certain:** These steps fit only while the stars of a review stay without its writer (rent_buddy_reviews). If the whole review is to go with the writer, a second delete through reviewer_id is needed, or the database refuses at the last step. Until that is decided, the hold for the writer has to stay in erasureHolds.ts; the one for the reviewed person can go after a yes. The text of an objection is the own text of whoever wrote it, and it stays: a rule of the table does not allow an empty one (rab_review_appeals_reason_check). The earlier list proposed to keep both names.
- **Shown by:** measured: the row stays and names appellant and decided_by. While it exists, the deletion of both people of the review refuses to start (hold rent_a_buddy_records, src/services/accountDeletion/erasureHolds.ts:91). Written at src/migrations/4210_rab_review_rights.sql:106 and, when an administrator holds a review back, at src/migrations/4310_rab_pilot_review_release.sql:77 with the administrator as appellant; decided at src/migrations/4210_rab_review_rights.sql:123. A review that was removed after an objection stays hidden only because of its row here (src/migrations/4310_rab_pilot_review_release.sql:12). A review about the person goes with them (src/migrations/2138_profiles_fk_convergence_prep.sql:128), so its rows go first. For a review the person wrote, the proposal for rent_buddy_reviews keeps the stars without the name. Deleting the rows then would bring back a review that the team had removed, and would take an open objection away from the other person. R1, R3, R4, MON-7, MON-14.

## `rab_review_effects`

Would go.

- **Holds:** Whether the credit for a Buddy review was already given.
- **Why:** It is a technical note about a review and names nobody. It goes when the review goes.
- **What is done:** The rows go where `review_id` leads to a row of `rent_buddy_reviews` whose `reviewee_id` is the person.
- **Who else notices:** Both people of a published Buddy review: today neither can delete the account because of this note.
- **Not certain:** This fits only while the stars of a review stay without its writer (rent_buddy_reviews). If the whole review is to go with the writer, a second delete through reviewer_id is needed. Until that is decided, the hold for the writer has to stay in erasureHolds.ts. If the credit was not given yet when the writer leaves, the job would try for ever, because it needs the writer (src/routes/rentABuddy.ts:6628). That has to be caught in the code.
- **Shown by:** measured: the row names nobody. But while it exists, the deletion of both people of the review refuses to start (hold rent_a_buddy_records, src/services/accountDeletion/erasureHolds.ts:91). There is one for nearly every published review (src/migrations/4380_rab_review_release_effects.sql:40, 95). A review about the person goes with them (src/migrations/2138_profiles_fk_convergence_prep.sql:128), so the note goes first. For a review the person wrote, the proposal for rent_buddy_reviews keeps the stars without the name. The note has to stay with them: without it the job takes the review for a new one and tries to give the credit again (src/migrations/4380_rab_review_release_effects.sql:79). R1, MON-7, MON-14.

## `reviews`

Would go. One of the 312 undecided tables.

- **Holds:** Reviews of trips, places and Buddy bookings: stars, text and photos.
- **Why:** Your own reviews go. In a review by somebody else you are taken off the list of people who reported it.
- **What is done:** The person is taken out of `reported_by`.
- **Who else notices:** Readers of the place, and the host of the trip: the stars are missing from the average (src/routes/reviews.ts:503).
- **Not certain:** For events and for Buddies the proposals keep the stars and take the name and the words away. These reviews go completely, and nobody wrote down why. The only reasons are that the deletion does it this way today (src/services/accountDeletion/AccountDeletionService.ts:1200) and that the public policy promises it (PRO-1). Ruling 2 would keep an opinion about a place. If one rule is to hold for all three, that step has to empty the author and the words instead of removing the row.
- **Shown by:** measured: reviewer_id gone (step at src/services/accountDeletion/AccountDeletionService.ts:1200), reported_by left. Written at src/routes/reviews.ts:231. No code fills reported_by today (src/migrations/0067_reviews.sql:45); a report about a review goes to moderation_reports. Old entries are possible. Who reported somebody is never shown (MOD-20). The person's own reviews go with a step, and the database does it once more with the account. A review that somebody else wrote about a Buddy booking with this person stays, because the words are theirs. The app has no way to such a review; for Buddies it uses a table of its own. src/lib/deletion/leftoverIds.ts:128 proposes the same.

## `place_votes`

Goes already. One of the 312 undecided tables.

- **Holds:** Whether the person found a place worth it or not.
- **Why:** It is your own opinion, so it goes with the account.
- **Who else notices:** The place has one vote fewer.
- **Not certain:** A vote names its place only as text (src/migrations/2062_place_votes.sql:13). So votes of other people about a hidden gem that goes with this account stay behind and lead nowhere, until those people leave.
- **Shown by:** measured: user_id gone. Written at src/routes/reviews.ts:840, one of two fixed words and no text. Ruling 1.
