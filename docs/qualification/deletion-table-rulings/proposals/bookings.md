# Buddy bookings, shared fares and payments

**Suggestion:** What was booked and paid stays without the name, for seven years. Everything around it goes. A payment or a refund that is still open stops the deletion until it is settled.

**Why:** The other person keeps the history, and the books have to be complete. Today bookings and tips vanish from the account of the Buddy, or one old booking keeps a Buddy from ever leaving.

67 tables: 3 go already, 21 would go, 41 would stay without the person, 2 would stay as they are. **Approved on 2026-12-25.**

[All groups](../proposals.md). Digest `9d64386a905949ef50ba0511ac72765b07b74f1f7e135b4b8e7855c872255805`.

Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.

## `buddy_booking_change_requests`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Requests to change the date, time, length, price or meeting place of a booking, with notes.
- **Why:** What was asked and agreed stays for the other person. Your name and what you wrote go. A suggested meeting place goes when you were the traveller of that booking or suggested it yourself.
- **What is done:**
  1. The rows go where `booking_id` leads to a row of `rent_buddy_bookings` whose `traveler_id` is the person, only where `change_field` is `meeting_place`.
  2. The rows go where `requested_by` is the person, only where `change_field` is `meeting_place`.
  3. `requested_by` is emptied, and `reason` is emptied there.
  4. `responded_by` is emptied, and `response_note` is emptied there.
- **Who else notices:** The other person of the booking. Today the Buddy loses these requests when the traveller leaves.
- **Not certain:** A place that the traveller accepted stands on the booking as well, and there it goes with the traveller and not with the Buddy who suggested it (rent_buddy_bookings). The history of a booking does not name the place any more. A line from before December 2026 can hold one, and that goes with whoever wrote it (buddy_booking_events).
- **Shown by:** measured: both names are emptied by the database, the reason and the answer stay. Written at src/migrations/4467_rab_one_change_decision.sql:310 and 378 (with an open request for the booking also at src/migrations/4372_rab_answer_write_deadline.sql:156), answered at src/migrations/4467_rab_one_change_decision.sql:231. The old and the new value are a date, a time, hours, a package or a price. The new value can also be a meeting place that one person suggests to the other (src/lib/rentBuddyMeetingPlace.ts); the place of now is not copied into the row. For the other fields the server stores the new value as the app sends it and checks only a date (src/routes/rentABuddy.ts:9127 and 9118). The row goes today with the traveller's booking. See MON-10. With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it. A suggested meeting place is somebody's own words, and the owner decided on 25 December 2026 that it goes with the traveller, as the meeting place on the booking does, and with whoever suggested it.

## `buddy_booking_events`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** The history of a booking: who did what and when, with reasons and messages.
- **Why:** The other person keeps the history of the booking. Your name and your own words in it go.
- **What is done:** `actor_user_id` is emptied, and `metadata` is emptied there, only where `event` is `cancelled_by_traveler` or `cancelled_by_buddy` or `declined` or `changes_suggested` or `change_request_approved` or `change_request_declined` or `off_app_solicitation_warning`.
- **Who else notices:** The other person of the booking. Today the Buddy loses the history when the traveller leaves, and our team loses the warnings against that Buddy.
- **A lawyer has to confirm:** How long the history of a finished booking may be kept.
- **Not certain:** An open case about contact outside the app loses its proof when the Buddy leaves. Whether an open case should stop a deletion is asked elsewhere (MOD-8).
- **Shown by:** measured: actor_user_id is emptied by the database, the details stay. The details hold what the person wrote: the reason for a cancellation or a refusal (src/routes/rentABuddy.ts:2695 and 3480), a message with a suggestion (src/migrations/4467_rab_one_change_decision.sql:389-391), an answer to a change (src/migrations/4467_rab_one_change_decision.sql:235-237), and the first 120 characters of a chat message in which a Buddy offered contact outside the app, so usually a number or a handle (src/routes/messaging.ts:3072-3077). The step empties only these kinds; for all others the database takes the name. A request for a change keeps its details: they say only what was asked for (src/migrations/4467_rab_one_change_decision.sql:318-320), and the other person needs that. An early ending stays hidden: without a name the other person reads an ordinary ending (src/routes/rentABuddy.ts:9709). This needs the booking to stay. See MON-10. With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it.

## `payment_account_balances`

Would stay without the person.

- **Holds:** The current balance of each account in the books.
- **Why:** It is worked out from the books. It holds a number and no name.
- **What is done:** No step is needed: the database or the deletion does it already.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Not certain:** A balance that is not zero after the person has left is money that somebody still owes (see payment_parties).
- **Shown by:** measured: untouched. Written at src/migrations/3822_payment_posting_and_balances.sql:511 from the entries. Ruling MON-1. It names nobody.

## `payment_accounts`

Would stay without the person.

- **Holds:** The accounts in the books, each for one numbered party and one currency.
- **Why:** It is part of the books. It holds a number and no name.
- **What is done:** No step is needed: the database or the deletion does it already.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Shown by:** measured: untouched. It names a party by the number of the books and never by the number of a person (src/migrations/3821_payment_ledger.sql:213-246). Written at 3821:982. The database refuses every change and removal. Ruling MON-1. It names nobody.

## `payment_ledger_entries`

Would stay without the person.

- **Holds:** Every amount in the books, with its account and its reason.
- **Why:** It is part of the books. It holds amounts and no name.
- **What is done:** No step is needed: the database or the deletion does it already.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Shown by:** measured: untouched. Account, amount, currency and a fixed reason, no text (src/migrations/3821_payment_ledger.sql:381). Written at src/migrations/3822_payment_posting_and_balances.sql:486. The database refuses every change and removal. Ruling MON-1. It names nobody.

## `payment_parties`

Would stay without the person.

- **Holds:** The link between a person and the number that stands for them in the books.
- **Why:** The books have to stay. The one link that says it was you is removed.
- **What is done:** No step is needed: the database or the deletion does it already.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet. Also whether tax rules oblige us to keep the real name and tax details of a Buddy, for example the EU reporting rules for platforms (DAC7) or the US form 1099-K.
- **Not certain:** The database removes the link without asking whether money is still owed to this person or by them. A check for that exists, and the deletion does not call it (src/migrations/3823_payment_attribution_and_scoped_reads.sql:66-82, src/services/payments/PaymentLedger.ts:573-577). Afterwards the money belongs to nobody we can pay. Whether open money stops a deletion is a question to the owner (MON-4).
- **Shown by:** measured: profile_id is emptied by the database, which also notes when. In the same moment any text of a payment that still held the person's number is rewritten (src/migrations/3821_payment_ledger.sql:592-657). Written at 3821:970. Ruling MON-1; see MON-3, MON-4. The database does it.

## `rab_accepted_segment_terms`

Would stay without the person.

- **Holds:** The price, hours and payment terms that both people agreed to for a booking.
- **Why:** An agreed price is needed for the books and for claims. It stays without names.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** Both people of the booking.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Shown by:** measured: held on both sides (rent_a_buddy_records), so today neither person can leave. Written by a trigger when a booking is agreed (src/migrations/4317_rab_reviewed_settlement.sql:36). It names the Buddy only by the number of their page, and the traveller not at all. That number has to stay, because the settlement matches it with the served part (src/migrations/4317_rab_reviewed_settlement.sql:85). Ruling MON-1; see MON-7. With booking_records_without_person.sql the booking stays without its traveller, and the page of a Buddy stays as an empty shell while a booking needs it, so this row refuses nobody any more. By itself it names nobody: the number is the one of the Buddy page.

## `rab_action_receipts`

Would stay without the person.

- **Holds:** Proof that both people agreed to a price, or took it back.
- **Why:** The proof of what was agreed stays for the other person. Your name is replaced by a number that leads to nobody.
- **What is done:** A number that leads to nobody takes the place of the person in `actor_id`.
- **Who else notices:** The other person of the booking. Today the Buddy loses this proof when the traveller leaves.
- **A lawyer has to confirm:** How long proof of an agreed price must be kept for claims from a booking.
- **Not certain:** The random number is the same in all rows of this record, so it still shows that several bookings belonged to one former person. The column is part of the key and cannot be empty.
- **Shown by:** measured: actor_id and buddy_id left; the row goes today with the traveller's booking. Written at src/migrations/4373_rab_quote_write_deadline.sql:52 and 89. buddy_id is the number of the Buddy's page and not of the person. The receipt holds the booking, the offer, the price and times, and no person (4373:86). The app makes the key from the booking (travel-buddy-standalone/src/services/rentABuddy.ts:954). Ruling MON-1. The names were only proposed to stay (MON-17); MON-1 asks to take them off accounting records. With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it.

## `rab_cash_reports`

Would stay without the person.

- **Holds:** What each side said about cash that changed hands for a booking.
- **Why:** Both statements are needed to settle the booking. Yours stays without your name.
- **What is done:** A number that leads to nobody takes the place of the person in `actor`.
- **Who else notices:** The other person, as long as the cash is not settled. If only one of them has stated an amount and the other one leaves, nobody can close the case any more, and the Buddy's payout for that booking stays on hold.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Not certain:** With booking_records_without_person.sql two different statements stop the deletion of both people, until one of them states what the other one did. Nobody else can end that (src/migrations/4211_rab_segment_settlement.sql:67), so it can hold somebody for good, and our team needs a way to close such a case. One statement alone stops nobody. But a case is closed only when both have stated the same amount (src/migrations/4311_rab_refunds_after_payout.sql:14-17 and 33), only the two people can state one (src/migrations/4219_rab_finance_case_evidence.sql:8), and until then nothing is paid out (src/services/payments/bookingPayments/payouts.ts:691). So the same is needed for a case in which the person who has not answered yet has left. Once both people have left, nobody can tell which side said what.
- **Shown by:** measured: actor left; the booking is held. Written at src/migrations/4219_rab_finance_case_evidence.sql:20. The two statements are told apart by who made them (src/migrations/4311_rab_refunds_after_payout.sql:14-17), and the column may not be empty, so it needs a random number. Ruling MON-1. The names were only proposed to stay (MON-17); MON-1 asks to take them off accounting records. With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it. A stranger who knows the booking cannot report cash for it once one of the two people is gone (rab_record_cash).

## `rab_ending_notices`

Would stay without the person.

- **Holds:** A note that two people must be told that their booking has ended.
- **Why:** The note lives for about 15 minutes. It is deleted as soon as the notice is out.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** The Buddy, but only if the traveller's account goes within those minutes. Then they are not told that the session ended. A running booking stops the deletion, so this is rare.
- **Shown by:** measured: booking_id (attached) gone, the key cascades (src/migrations/4406_rab_discreet_endings.sql:41). Names nobody. Written by a trigger at src/migrations/4406_rab_discreet_endings.sql:84, deleted at src/lib/rentBuddyEndingNotices.ts:228. If a finished booking stays without the traveller later, the note stays until it is sent, and the server tells only the person who is still there (src/lib/rentBuddyEndingNotices.ts:82-87, 97). Ruling R1. With booking_records_without_person.sql the booking stays, and so does the note until it is sent. It names nobody.

## `rab_late_rescues`

Would stay without the person.

- **Holds:** That a Buddy was late or cancelled, the deadlines, the replacement and the refund state.
- **Why:** It explains why a booking ended and whether money went back. It names nobody and stays with the booking.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** The Buddy and Finance. The case shows why the service did not take place and whether money is still owed.
- **A lawyer has to confirm:** How long such a case is needed for refunds and claims.
- **Not certain:** When the case is closed, money can still be on its way back. The server asks for it as support and not in the traveller's name (src/lib/rentBuddyRequestSweeper.ts:683-686, src/services/payments/bookingPayments/refunds.ts:452-453), so by reading the code it goes on without the traveller. Nobody has run that. For Trail payments the owner decided that such money stops the deletion until it is settled (MON-16). For Buddy bookings the owner was not asked. booking_records_without_person.sql applies the same rule, because the old booking no longer stops such a deletion.
- **Shown by:** measured: offer_id and successor (attached) held (src/services/accountDeletion/erasureHolds.ts:84). Holds bookings, times and states. No person. Written at src/migrations/4306_rab_prestart_cash_search.sql:126, src/migrations/4316_rab_pilot_rescue_openings.sql:88 and src/migrations/4207_rab_late_rescue.sql:98 and :153. The refund is worked off from it (src/migrations/4207_rab_late_rescue.sql:303-312). It follows the booking. Rulings R3 and MON-1. With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it. While the server still has to ask for a refund of such a booking, or one is under way, the deletion of both people waits, by the rule that the owner gave for Trail payments (MON-16). It names nobody.

## `rab_owner_absences`

Would stay without the person.

- **Holds:** That a partner service may no longer use a certain reservation for a booking.
- **Why:** The note stops an old reservation from coming back. The account of the partner service is replaced by a number that leads to nobody.
- **What is done:** A number that leads to nobody takes the place of the person in `issuer`, the same one as in the other tables with `coordinator`.
- **Shown by:** measured: issuer left; the booking is held. Written at src/migrations/4374_rab_outer_write_deadline.sql:172 and src/migrations/4287_rab_unsubmitted_reservation.sql:35. The account is no customer. It belongs to a partner service. Permissions for such services are entered by hand, and no environment has one today (docs/qualification/booking-recovery/README.md:74 and 293). It is compared with the account in the reservation (src/migrations/4218_rab_coordinator_owner.sql:49, src/migrations/4232_rab_payer_reservation_evidence.sql:44), so both get the same number. Ruling MON-1: names come off accounting records. The earlier proposal was to keep the name (MON-17). With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it.

## `rab_owner_operations`

Would stay without the person.

- **Holds:** Money that a partner service reserved for a booking: amount, state and payer.
- **Why:** The amount and the result stay for the books. Your name is replaced by a number that leads to nobody.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `payer`, the same one as in the other tables with `trail_plan`.
  2. A number that leads to nobody takes the place of the person in `issuer`, the same one as in the other tables with `coordinator`.
- **Who else notices:** The other person of the booking. If the account of a partner service goes while its reservation is open, the traveller cannot confirm that booking any more (src/migrations/4218_rab_coordinator_owner.sql:63-69).
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Not certain:** review is a fingerprint of the whole agreed offer, made with the payer's number in it (src/migrations/4218_rab_coordinator_owner.sql:34-39). It cannot be turned back, but it could confirm a guess. The step could empty it, if nobody needs it as proof of what was agreed. The organiser in trail_mixed_recoveries uses the same word, so both have to be approved together, or the two no longer match.
- **Shown by:** measured: payer, buddy and issuer left; the booking is held. Written at src/migrations/4218_rab_coordinator_owner.sql:59. payer is the traveller. buddy is the number of the Buddy's page and not of the person, so a step on the person's number would find nothing there. issuer is an account that confirms money. It belongs to a partner service. Permissions for such services are entered by hand, and no environment has one today (docs/qualification/booking-recovery/README.md:74 and 293). Both are compared with the plan and the recovery of a group Trail (src/migrations/4305_trail_private_fares.sql:285, src/migrations/4369_trail_retired_replacement.sql:62), so the same words are used as there. Ruling MON-1: names come off accounting records. The earlier proposal was to keep the name (MON-17). With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it.

## `rab_payer_reservations`

Would stay without the person.

- **Holds:** That a partner service confirmed money for a booking: amount, approval and payer.
- **Why:** The confirmed amount stays for the books. Your name is replaced by a number that leads to nobody.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `payer`, the same one as in the other tables with `trail_plan`.
  2. A number that leads to nobody takes the place of the person in `coordinator`, the same one as in the other tables with `coordinator`.
  3. A number that leads to nobody takes the place of the person in `issuer`, the same one as in the other tables with `coordinator`.
- **Who else notices:** The partner service. A reservation that is still open has to be given back first: afterwards the payer does not match any more and it is refused (src/migrations/4287_rab_unsubmitted_reservation.sql:19-22).
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Not certain:** The approval and the reservation are texts of the partner service. Nothing checks that no name stands in them. review is the same fingerprint of the agreed offer as in rab_owner_operations, made with the payer's number in it (src/migrations/4232_rab_payer_reservation_evidence.sql:38-39), so it could confirm a guess as well.
- **Shown by:** measured: payer, coordinator and issuer left; the booking is held. Written at src/migrations/4232_rab_payer_reservation_evidence.sql:46. payer is always the traveller of the booking (4232:27). coordinator and issuer are accounts that confirm money. They belong to partner services. Permissions for such services are entered by hand, and no environment has one today (docs/qualification/booking-recovery/README.md:74 and 293). The two are never the same account in one row, and the code matches the row with the reserved money (4232:59-61), so the same words are used as there. Ruling MON-1: names come off accounting records. The earlier proposal was to keep the name (MON-17). With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it.

## `rab_plan_positions`

Would stay without the person.

- **Holds:** Which role each Buddy has in a group booking, and whether it is essential.
- **Why:** The Buddies agreed to these roles. The entry names nobody and stays with the booking.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** If bookings that nobody agreed to are to be deleted with the account after all (MON-6), the keys to the plan and to the booking refuse that (src/migrations/4215_rab_required_roles.sql:5-7). They would have to let the entry go with its booking.
- **Shown by:** measured: origin (attached) held (src/services/accountDeletion/erasureHolds.ts:86). Holds a plan, a booking, a role name the traveller typed, and the accepted offer. No person. Written at src/migrations/4215_rab_required_roles.sql:68 and :88, accepted at src/migrations/4374_rab_outer_write_deadline.sql:158. The role name is what the Buddy said yes to, and it may not be empty (src/migrations/4215_rab_required_roles.sql:6), so it stays. It follows the booking. Rulings R3 and MON-1. With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it. It names nobody.

## `rab_rescue_meetups`

Would stay without the person.

- **Holds:** When the two people met, the agreed length and the agreed total.
- **Why:** The pay of the Buddy is worked out from the start time. The entry names nobody and stays with the booking.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** The Buddy. Without this entry the pay for a booking under review cannot be worked out.
- **A lawyer has to confirm:** How long proof of a paid service has to be kept. Seven years is only the default.
- **Not certain:** If bookings are to be deleted after all, this key refuses that and would have to let the entry go with its booking.
- **Shown by:** measured: offer_id (attached) held (src/services/accountDeletion/erasureHolds.ts:87). Holds the booking, the agreed time and total, the start time and the hash of a random code. No person. Written at src/migrations/4209_rab_service_plans.sql:430 and :443. When a booking is under review, what is due is worked out from it (src/migrations/4314_rab_accepted_segment_allocation.sql:38-40, src/migrations/4317_rab_reviewed_settlement.sql:86-88). Without it that fails or a person has to check. A code that was never used goes with the devices (src/migrations/4212_rab_approach.sql:127-128). It follows the booking. Rulings R3, MON-1 and MON-21. With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it. It names nobody.

## `rab_segment_settlements`

Would stay without the person.

- **Holds:** The final account of a booking that was reviewed.
- **Why:** It is part of the books and names nobody.
- **What is done:** No step is needed: the database or the deletion does it already.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Shown by:** measured: untouched. Amounts, a case reference, the number of the Buddy's page and the number that the books use for the Buddy, no account of a person (written at src/migrations/4406_rab_discreet_endings.sql:282, built at src/migrations/4317_rab_reviewed_settlement.sql:106-111 and 171). It stays as long as the decision it hangs on stays. Ruling MON-1. It names nobody.

## `rab_served_segments`

Would stay without the person.

- **Holds:** Which Buddy served which part of a booking, when, and for how much.
- **Why:** Hours and price stay for the books and for the other person. Names are removed.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** The other person of the booking. Today it keeps both accounts from being deleted.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet. Also whether the hours of a Buddy count as work records in some countries.
- **Shown by:** measured: buddy_id left; the booking is held. buddy_id is the number of the Buddy's page and not of the person (src/migrations/4406_rab_discreet_endings.sql:166, src/migrations/4209_rab_service_plans.sql:325), so a step on the person's number would find nothing. It has to match the agreed terms (src/migrations/4317_rab_reviewed_settlement.sql:85), so replacing it only here would break the settlement. Ruling MON-1; see MON-7. The names were only proposed to stay (MON-17); MON-1 asks to take them off accounting records. With booking_records_without_person.sql the booking stays without its traveller, and the page of a Buddy stays as an empty shell while a booking needs it, so this row refuses nobody any more. By itself it names nobody: the number is the one of the Buddy page.

## `rab_service_members`

Would stay without the person.

- **Holds:** Which bookings belong to one plan, for example several days or a handover.
- **Why:** It names nobody. It says which agreed bookings belong together, and stays with them.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** If bookings that nobody agreed to are to be deleted with the account after all (MON-6), the key to the booking refuses that (src/migrations/4209_rab_service_plans.sql:16). It would have to let the entry go with its booking.
- **Shown by:** measured: booking_id (attached) held (src/services/accountDeletion/erasureHolds.ts:88). Holds a plan, a booking and a role. No person. Written at src/migrations/4215_rab_required_roles.sql:66 and :87 and src/migrations/4209_rab_service_plans.sql:335. Read to stop the payments of all bookings of a cancelled plan (src/services/payments/bookingPayments/cancelledBookingStop.ts:213). It follows the booking. Rulings R3 and MON-1. With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it. It names nobody.

## `rab_service_plans`

Would stay without the person.

- **Holds:** A plan over several bookings: the chosen dates, the total, and a handover amount.
- **Why:** The Buddies in it agreed to dates and amounts. These stay for questions about money, without your name and without the texts.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `traveler`, and `decision`, `incoming_token`, `reviewed_token` are emptied there.
  2. `decision` is emptied where it names somewhere inside a row of `rent_buddy_profiles` whose `user_id` is the person.
- **Who else notices:** The Buddies in the plan. Their agreed amounts and their consent to a handover stay. Another traveller whose plan this Buddy was in keeps the chosen bookings and the total, but not the saved copy with the names.
- **A lawyer has to confirm:** How long agreed prices of a paid service have to be kept. Seven years is only the default.
- **Not certain:** If the owner wants to keep less, the whole plan with its parts can be deleted through the traveller. Then nobody can show later that a Buddy agreed to hand over for a lower amount. A plan that nobody agreed to stays as well, without the name, because its state does not say whether anybody agreed. If bookings that nobody agreed to are to be deleted after all (MON-6), the key to the first booking has to let go (src/migrations/4209_rab_service_plans.sql:7). It must not take the plan along, because the other bookings of the plan may have been agreed.
- **Shown by:** measured: traveler left (kind, state and two tokens still filled); anchor (attached) held (src/services/accountDeletion/erasureHolds.ts:88). Written at src/migrations/4215_rab_required_roles.sql:65 and src/migrations/4374_rab_outer_write_deadline.sql:56 and :125. NOT measured: the stored decision copies each Buddy's display name, the number of their page and the meeting place (src/migrations/4406_rab_discreet_endings.sql:212-213, src/migrations/4374_rab_outer_write_deadline.sql:117-125). Only the traveller sees it (src/migrations/4406_rab_discreet_endings.sql:241). The chosen bookings and the total have columns of their own, so nothing about money is lost when the decision is emptied. The second step finds a Buddy who leaves by the number of the page inside the decisions of other travellers. That a Buddy agreed to a lower amount at a handover stands only here (src/migrations/4209_rab_service_plans.sql:199); the amount itself is copied when the handover happens (src/migrations/4209_rab_service_plans.sql:325). A random number and not an empty column: the check who may read a plan would let anybody pass once this column is empty (src/migrations/4406_rab_discreet_endings.sql:209-211). The earlier list wanted to keep the name. Rulings R3 and MON-1. With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it.

## `rab_unsubmitted_releases`

Would stay without the person.

- **Holds:** That reserved money of a booking was given back unused, and by which partner service.
- **Why:** The note keeps the same amount from being taken later. The account of the partner service is replaced by a number that leads to nobody.
- **What is done:** A number that leads to nobody takes the place of the person in `coordinator`, the same one as in the other tables with `coordinator`.
- **Shown by:** measured: coordinator left; the booking is held. Written at src/migrations/4287_rab_unsubmitted_reservation.sql:34. The account is no customer. It belongs to a partner service. Permissions for such services are entered by hand, and no environment has one today (docs/qualification/booking-recovery/README.md:74 and 293). It is compared with the account in the reservation (4287:32 and 52), so both get the same number. Ruling MON-1: names come off accounting records. The earlier proposal was to keep the name (MON-17). With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it.

## `rent_buddy_booking_addons`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Extras that were booked, with title and price.
- **Why:** It belongs to a booking that the other person still has. It names nobody.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** The Buddy. Today the booked extras vanish with the booking when the traveller leaves.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Not certain:** The title is the Buddy's own text. It stays, because it says what was booked.
- **Shown by:** measured: goes with the traveller's booking; when the Buddy leaves, the link to their extra refuses at the last step (rent_buddy_booking_addons_addon_id_fkey). The separate change for the bookings empties that link when the Buddy leaves. Written at src/migrations/4412_rab_attach_booking_addons.sql:53, which copies title and price, so the link is not needed any more. Ruling MON-1; see MON-7, MON-11. With booking_records_without_person.sql the booking stays, and the link to the extra is emptied when the extra goes with the page. Title and price stand here. It names nobody.

## `rent_buddy_booking_extensions`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Extra hours added to a booking, and their price.
- **Why:** It belongs to a booking that the other person still has. It names nobody.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: goes with the traveller's booking. No person in it, and no code writes or reads it. It follows the booking (MON-7). With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it. It names nobody.

## `rent_buddy_bookings`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Buddy bookings: both people, date, city, hours, price, notes, meeting place and state.
- **Why:** Date, city, hours and price stay for the other person and for the books. Your name, your notes, the meeting place and the route go.
- **What is done:**
  1. `traveler_id` is emptied, and `cancellation_reason`, `notes`, `route_plan`, `rab_meeting_label`, `trip_id`, `rab_open_key`, `rab_open_digest`, `rab_market_offer_terms`, `rab_gap_receipt` are emptied there, only where `status` is `cancelled_by_traveler`.
  2. `traveler_id` is emptied, and `notes`, `route_plan`, `rab_meeting_label`, `trip_id`, `rab_open_key`, `rab_open_digest`, `rab_market_offer_terms`, `rab_gap_receipt` are emptied there.
  3. Only once the database says that the change it needs is installed: `account_booking_records_ready()`.
- **Who else notices:** The Buddy. Today the booking, its history, tips and earnings lines vanish from their account when the traveller leaves. The other way round, one old booking keeps a Buddy from ever leaving.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet. Also whether tax rules oblige us to keep the real name and tax details of a Buddy, for example the EU reporting rules for platforms (DAC7) or the US form 1099-K. And how long a traveller or a Buddy can still make a claim from a booking.
- **Not certain:** A request that nobody agreed to was meant to go with the account (MON-6), and a separate proposal lets a declined one without a payment go (docs/qualification/dec22-integration.md:78). It cannot go while its expected earnings refuse to, so the steps take the name off every booking, whatever its state. What the Buddy wrote stays on the booking when the Buddy leaves: the reason for a refusal or a cancellation, the message with an accepted offer, and the copy of the tour that was booked (src/migrations/4222_rab_experience_studio.sql:82-87). The other person may need it, but it could name somebody. The fingerprint of the search stays as well (rab_terms_digest). It is made from the place, the time and the wishes, without the number of the person (src/services/rentBuddy/AppointmentMatcher.ts:84-99), and could confirm a guess about the meeting place that these steps empty. A finished booking no longer counts as confirmed by its traveller once that person has left (src/migrations/4072_booking_referral_provenance.sql:158-163), so a creator who was not credited for it before gets no credit. That programme is switched off today (creator_attribution_enabled). Nothing deletes a booking when the seven years are over: no job for that exists.
- **Shown by:** measured: traveler_id gone, so the whole booking goes with the traveller; the steps empty the name first, and the column is loosened with them; group_lead_id is emptied and nothing writes it; buddy_id held, so one old booking keeps a Buddy's account for good. In practice the traveller is held too: almost every request with a price writes expected earnings (src/lib/rentBuddyEarningsLedger.ts:189), and those lines refuse to go (src/migrations/3510_creator_ledger_erasure_policy_undecided.sql:149). Written at src/routes/rentABuddy.ts:2411-2442 and 9336, src/routes/rentABuddyMarketplace.ts:1887, src/routes/rentABuddySpec.ts:678. There are two steps, because the reason for a cancellation is the traveller's own text only when the traveller cancelled (src/routes/rentABuddy.ts:2633 and 2670). The Buddy's earnings total is added up from these rows (src/routes/rentABuddyMarketplace.ts:2375 and 2437). Rulings MON-1, MON-5, R3; see MON-7 (finished bookings are not decided), MON-8. With booking_records_without_person.sql both steps can run: the guards let exactly this change through, an open request is closed in the same moment, and a booking without one of its two people cannot start again. The other person is not in the way either while their own deletion runs. An open dispute stops the deletion of the Buddy as well, and money that is still on its way stops both. So do two different statements about cash.

## `rent_buddy_commission_entries`

Would stay without the person.

- **Holds:** Our commission on a booking, from a trial that has ended.
- **Why:** It is part of the books and names nobody.
- **What is done:** No step is needed: the database or the deletion does it already.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Shown by:** measured: untouched. Numbers of a booking and a payment only (src/migrations/4079_verified_booking_commission.sql:22-23 and 47-54). Nothing can write it any more: the writer of the trial was removed, and that step refused to run while any row existed (src/migrations/4407_retire_trial_commission_writer.sql:18 and 28). Ruling MON-1. It names nobody.

## `rent_buddy_disputes`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Disputes about a Buddy booking: the reason, the state and how the team settled it.
- **Why:** A dispute belongs to both people of a booking. It stays for the other one and for our team, without your name.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** The other person of the booking. Today the Buddy loses the whole dispute when the traveller leaves.
- **A lawyer has to confirm:** How long the record of a settled dispute may be kept.
- **Not certain:** The settlement text is typed by an administrator and could name somebody. Today an open dispute stops only the traveller's deletion (src/migrations/4403_account_deletion_open_ends.sql:186). The separate change for the bookings lets it stop the Buddy as well.
- **Shown by:** measured: raised_by is emptied by the database and the row stays; while a dispute is open the traveller's deletion does not start. A settled dispute goes today with the traveller's booking, so this needs the booking to stay. Written at src/routes/rentABuddy.ts:4239 and 5007, src/lib/rentBuddyRequestSweeper.ts:405, settled at src/routes/rentABuddySpec.ts:1936. Once the name is gone, the other person reads a sensitive reason only as 'other' (src/routes/rentABuddy.ts:9606). Rows from before 18 December 2026 can also be confidential reports that never became a dispute (src/routes/rentABuddy.ts:9627-9636). Taking the name off does not show them to the other person. See MON-10 and MON-15 (nobody has ruled on open disputes). With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it. An open dispute stops the deletion of both people there. The database does it.

## `rent_buddy_earnings_ledger`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** What a Buddy is expected to earn from each booking, with our fee.
- **Why:** The amounts stay for the other person and for the books. Your name is removed when your account goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** The Buddy. Today these lines vanish when the traveller leaves.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Not certain:** These are estimates worked out from the earnings entries. Once both people have left nobody reads them, so they could go as well. No source names this table under the seven years (MON-1).
- **Shown by:** measured: both names are emptied by the database. The row goes today with the traveller's booking, so this needs the booking to stay. Written at src/lib/rentBuddyEarningsLedger.ts:224, read only by the Buddy (src/routes/rentABuddyMarketplace.ts:2616). No code writes the note. Ruling MON-1; see MON-9, MON-10. With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it. The guard for closed bookings (src/migrations/4204_rab_appointment_finance.sql:37-52) then lets the names go, and nothing else. The database does it.

## `rent_buddy_payouts`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Older payouts to a Buddy for one booking, held or released by the team.
- **Why:** Payouts are part of the books and stay. The names are removed.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Who else notices:** The Buddy. Today a payout vanishes from their records when the traveller leaves.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet. Also whether tax rules oblige us to keep the real name and tax details of a Buddy, for example the EU reporting rules for platforms (DAC7) or the US form 1099-K.
- **Not certain:** The reason for holding a payout is typed by the team and could name the Buddy. These older payouts lose who held or released them, while the newer records about money keep it.
- **Shown by:** measured: held_by and released_by are emptied by the database; the row goes with the traveller's booking; when the Buddy leaves it refuses at the very last step, after the content is gone. No code adds a row (docs/architecture/09_Payment_Architecture.md:587). Changed at src/routes/rentABuddySpec.ts:2430 and 2480 and src/migrations/4090_audited_booking_payout.sql:23-27. Ruling MON-1; see MON-8, MON-10. With booking_records_without_person.sql the booking stays without its traveller, and the page of a Buddy stays as an empty shell while a booking needs it, so this row refuses nobody any more. The database does it.

## `rent_buddy_tips`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Tips given to a Buddy: the amount and a personal note.
- **Why:** A tip is income of the Buddy, so the amount stays in the books. Your name and your note go.
- **What is done:**
  1. `traveler_id` is emptied, and `note` is emptied there.
  2. Only once the database says that the change it needs is installed: `account_booking_records_ready()`.
- **Who else notices:** The Buddy. Today the tip vanishes from their income when the traveller leaves.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Not certain:** The same amount also stands on the booking (tip_usd). If the booking stays, the books would be complete without this row.
- **Shown by:** measured: the row goes with the traveller; the Buddy's name is emptied by the database. The step empties the name first, and the column is loosened with it. Written at src/migrations/2330_rent_buddy_money_atomicity.sql:137 and src/routes/rentABuddy.ts:465. The Buddy's tip total is added up from these rows (src/routes/rentABuddyMarketplace.ts:2376 and 2436). Ruling MON-1; see MON-8. With booking_records_without_person.sql the booking stays without its traveller, so this row stays with it.

## `roam_coord_operations`

Would stay without the person.

- **Holds:** That a coordinator sent or stopped a group's request for an outing
- **Why:** The group still needs to know that the request was sent. The name of the coordinator is not needed for that.
- **What is done:** A number that leads to nobody takes the place of the person in `principal`, the same one as in the other tables with `coordinator`.
- **Shown by:** measured: somebody else's row that hangs on roam_trip_links gone, principal left; written at src/migrations/4323_roam_coordinator_expiry.sql:57 and 60 and src/migrations/4309_roam_abandoned_execution.sql:14. principal is the account of the service that sends requests for a group (src/server/trips/roamCoordinator.ts:87). The column may not be empty, so a number takes its place. The stored answer names the booker, and the row goes with that booker.

## `roam_core_jobs`

Would stay without the person.

- **Holds:** The queue of requests for outings that a coordinator sends for a group
- **Why:** The entry belongs to the request of a group and stays as long as that request does. A number takes the place of the coordinator's account.
- **What is done:** A number that leads to nobody takes the place of the person in `principal`, the same one as in the other tables with `coordinator`.
- **Not certain:** rab_owner_operations names the same account (issuer) and needs the same number, or a finished pair of bookings looks unfinished to the group (src/migrations/4283_trail_mixed_recovery.sql:41-46). Its proposal in the list for bookings uses the same word. A job that still waits stays in the queue, because nobody can pick it up any more. The rule that such jobs run out after 15 minutes is decided (docs/qualification/booking-recovery/owner-decisions-20261222.md:96) and not built yet.
- **Shown by:** measured: somebody else's row that hangs on roam_trip_links gone, principal left; written at src/migrations/4244_roam_core_jobs.sql:15. principal is the account of the service that sends requests for a group (src/server/trips/roamCoordinator.ts:87). The column may not be empty, and it is compared with the paired booking (src/migrations/4283_trail_mixed_recovery.sql:41-46), so a shared number takes its place. The stored answer names the booker, and the row goes with that booker. The booker's screen reads the state of this job only together with the permission (src/migrations/4256_roam_trip_member_deadline.sql:52), and that permission goes.

## `trail_fare_bookings`

Would stay without the person.

- **Holds:** The bill for a shared Trail fare, with what each person pays.
- **Why:** The others who share the fare and the books still need the amounts. Your number is replaced by one that leads to nobody.
- **What is done:** A number that leads to nobody takes the place of the person in `invoice` where it has the person somewhere inside, the same one as in the other tables with `trail_plan`.
- **Who else notices:** The other travellers who share the fare, and the operator.
- **A lawyer has to confirm:** How long the bill has to be kept. Seven years is only the default.
- **Shown by:** NOT measured, because no column names a person: invoice.shares has the account id of each payer as the key and the amount behind it. Written at src/migrations/4278_trail_fare_authority.sql:193-197, called at src/services/payments/trailFareAuthority.ts:1107 and 1148, read at src/migrations/4395_trail_payment_cancellation.sql:816, 831 and 980. The same number has to stand in trail_fare_instructions, because the database compares the two; otherwise it would look as if somebody had not paid. MON-1.

## `trail_fare_credit_requests`

Would stay without the person.

- **Holds:** Refunds asked for on a Trail payment, with amount and result.
- **Why:** It is part of the books and names nobody. It shows that money went back.
- **What is done:** No step is needed: the database or the deletion does it already.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Shown by:** measured: untouched, it hangs on a payment that stays. No person in it: its key is made from the payment and the credit (src/services/payments/trailFareAuthority.ts:1179). Written at src/migrations/4285_trail_fare_commands.sql:64. A refund without a result stops the deletion (src/migrations/4403_account_deletion_open_ends.sql:169). Rulings MON-1, MON-16. It names nobody.

## `trail_fare_disputes`

Would stay without the person.

- **Holds:** Disputes that a bank opened about a Trail payment, with amount and result.
- **Why:** A disputed payment has to stay in the books. The record names nobody.
- **What is done:** No step is needed: the database or the deletion does it already.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Shown by:** measured: untouched, it hangs on a payment that stays. The first run said gone; that was a fault of the check and is repaired. Written at src/migrations/4347_trail_fare_chargeback_recovery.sql:171. An open dispute stops the payer's deletion (src/migrations/4403_account_deletion_open_ends.sql:172). Rulings MON-1, MON-16. It names nobody.

## `trail_fare_instructions`

Would stay without the person.

- **Holds:** One person's payment for a shared Trail fare: amount, state, refunds and any open case.
- **Why:** A payment has to stay in the books, and the shares of the others depend on it. Your name is replaced by a number that leads to nobody. If you decided about such a payment for our team, the number of your account stays.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `payer`, the same one as in the other tables with `trail_plan`.
  2. A number that leads to nobody takes the place of the person in `material` where it has the person somewhere inside, the same one as in the other tables with `trail_plan`.
  3. A number that leads to nobody takes the place of the person in `activity` where it has the person somewhere inside, the same one as in the other tables with `trail_plan`.
- **Who else notices:** Everybody who shares the fare. The shares on the fare itself (trail_fare_bookings, invoice; 4278:195) need the same step with the same word, and both have to be approved together. Otherwise the others get a false notice that somebody did not pay, operators get a false case, and their own deletion stops (src/migrations/4411_trail_payment_operator_hold.sql).
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Not certain:** The two operators keep their number, like everybody who decided about money. If a carrier cancels a trip after the payer has left, nobody asks for that money any more: only the payer's own visit does (src/services/payments/trailFareAuthority.ts:554), and the carrier would not know the new number (src/services/payments/trailFareAuthority.ts:1170). The fingerprints of the plan inside the document were made with the numbers of the travellers and stay (src/migrations/4308_trail_service_destinations.sql:118 and 125). After the change they no longer match the plan. An extra stop that was already booked is then not recognised, and the app gives the others no answer about the costs of extras (src/migrations/4342_trail_option_bookings.sql:53-78, src/lib/masterRanking/wholeTrail.ts:341).
- **Shown by:** measured: payer, operator_canceled_by and case_closed_by left. Found by reading: the payer's id stands a second time inside material (src/migrations/4308_trail_service_destinations.sql:124 and 139 for a group fare, src/migrations/4305_trail_private_fares.sql:190 for a private one, stored at src/migrations/4278_trail_fare_authority.sql:188), and activity lists everybody who rides, also people who pay nothing (src/migrations/4395_trail_payment_cancellation.sql:723-737). The code matches the payer with the shares on the fare (4395:825-839) and in the plan (src/migrations/4305_trail_private_fares.sql:302), so all of them need the same number. The books point to this row (src/services/payments/bookingPayments/ledgerAdapter.ts:211), so they lead to the payer as long as it names them. An open payment or case stops the deletion (MON-16). Ruling MON-1: names come off accounting records. The earlier proposal was to keep the name (MON-17). The last check before the identity goes looks for open payments and cases by the payer's own number (src/migrations/4403_account_deletion_open_ends.sql:165-189, src/migrations/4411_trail_payment_operator_hold.sql:54 and 71), and days can lie between these steps and that check. So the change that carries out the steps asks the same for the new number (account_table_rulings.sql).

## `trail_fare_intent_links`

Would stay without the person.

- **Holds:** The payment provider's reference for a Trail payment.
- **Why:** Without this reference a refund or a dispute cannot be matched to the payment. It does not say who you are.
- **What is done:** No step is needed: the database or the deletion does it already.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet. The provider itself can still tell from the reference who paid.
- **Shown by:** measured: untouched, it hangs on a payment that stays. It holds the provider, the reference, the kind of charge and the business that was paid, and no person. Written at src/migrations/4278_trail_fare_authority.sql:240. Ruling MON-1. It names nobody.

## `trail_fare_observations`

Would stay without the person.

- **Holds:** What the payment provider reported about a Trail payment, and when.
- **Why:** It is part of the books and names nobody. It holds amounts, states and times.
- **What is done:** No step is needed: the database or the deletion does it already.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Shown by:** measured: untouched, it hangs on a payment that stays. The first run said gone; that was a fault of the check and is repaired. Written at src/migrations/4278_trail_fare_authority.sql:244. Amounts, states and times, no person. Ruling MON-1. It names nobody.

## `trail_itinerary_quotes`

Would stay without the person.

- **Holds:** Prices and times of the rides in a planned day, with the passengers
- **Why:** The price list belongs to the plan of the person who opened it. In the lists of passengers a number takes your place.
- **What is done:** A number that leads to nobody takes the place of the person in `legs` where it has the person somewhere inside, the same one as in the other tables with `trail_plan`.
- **Who else notices:** If the organiser of the plan leaves, the price list goes for all travellers.
- **Shown by:** measured: somebody else's row that hangs on trail_itinerary_requests gone; written at src/migrations/4277_trail_personal_routes.sql:167 and src/migrations/4308_trail_service_destinations.sql:94. Every ride in the stored list (legs) names its passengers (src/lib/masterRanking/wholeTrail.ts:34, checked at src/migrations/4277_trail_personal_routes.sql:155). In a plan of somebody else these ids stay after the deletion. Ruling: shared things stay without the name (owner, 23 August 2026).

## `trail_itinerary_versions`

Would stay without the person.

- **Holds:** How the costs of a planned day are split between the travellers
- **Why:** The others can still see how the costs were split. Your share stays as an amount, with a number instead of your name.
- **What is done:** A number that leads to nobody takes the place of the person in `allocations` where it has the person somewhere inside, the same one as in the other tables with `trail_plan`.
- **Who else notices:** If the organiser of the plan leaves, the split goes for all travellers. Payments keep their own record.
- **Shown by:** measured: somebody else's row that hangs on trail_itinerary_quotes gone; written at src/migrations/4305_trail_private_fares.sql:106. The stored split (allocations) uses the id of each payer as a key, with the amount behind it (src/lib/masterRanking/wholeTrail.ts:45). In a plan of somebody else it stays after the deletion. With a number in its place the shares still add up to the price. Ruling: shared things stay without the name (owner, 23 August 2026).

## `trail_mixed_recoveries`

Would stay without the person.

- **Holds:** Which Buddy booking and which place in an outing were booked together
- **Why:** It shows which bookings belong together and which pair replaced another. That helps in a dispute, and your name is not needed for it.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `organizer`, the same one as in the other tables with `trail_plan`.
  2. A number that leads to nobody takes the place of the person in `principal`, the same one as in the other tables with `coordinator`.
- **Who else notices:** The Buddy, if there is a dispute about which booking was replaced. If the account of the coordinator goes, a pair that still waits can no longer be finished.
- **A lawyer has to confirm:** How long it has to stay visible which booking replaced another. The default for money is seven years after the end of the fiscal year.
- **Not certain:** An earlier list wants to keep both names. Nobody approved that. The answer for Buddy bookings should hold here as well.
- **Shown by:** measured: organizer left, principal left; written at src/migrations/4283_trail_mixed_recovery.sql:123. principal is the account of the service that sends requests for a group (src/server/trips/roamCoordinator.ts:87). The organiser is compared with the payer of the reserved money (src/migrations/4284_trail_departure.sql:35, src/migrations/4369_trail_retired_replacement.sql:62), so both get the same number. Today an organiser with such a row cannot be deleted at all, because the Buddy reservation behind it refuses to go (src/services/accountDeletion/erasureHolds.ts:85). Ruling: entries about money stay without the name and the link (owner, 4 October 2026).

## `trail_posted_fare_movements`

Would stay without the person.

- **Holds:** Payments and refunds of Trail fares as they were booked: amount, currency, reference
- **Why:** These are accounting entries. They hold an amount and a reference, but no name.
- **What is done:** No step is needed: the database or the deletion does it already.
- **A lawyer has to confirm:** How long these entries have to stay. The default is seven years after the end of the fiscal year.
- **Shown by:** measured: somebody else's row that hangs on trail_fare_instructions untouched; written at src/migrations/4284_trail_departure.sql:13. The long key is made from references of the payment provider, not from the person (src/services/payments/trailFareAuthority.ts:1784). The entry leads to the payer only through the payment order, so what happens to that order decides. Ruling: accounting entries stay without the name and the link (owner, 4 October 2026). It names nobody.

## `rab_appointment_notices`

Would go.

- **Holds:** A queue of notices about a booking, and who had to get them.
- **Why:** The notice itself was delivered. This is only the note that it had to be sent.
- **What is done:**
  1. The rows go where `recipient` is the person.
  2. The rows go where `offer_id` leads to a row of `rent_buddy_bookings` whose `traveler_id` is the person.
- **Who else notices:** The other person's entries for the same booking go too. Their notices were sent long before.
- **Shown by:** measured: recipient left (action still filled), offer_id (attached) held (src/services/accountDeletion/erasureHolds.ts:81). Written at src/migrations/4373_rab_quote_write_deadline.sql:98 and src/migrations/4209_rab_service_plans.sql:39. Worked off at src/services/rentBuddy/AppointmentNotices.ts:43 and never deleted. A Buddy's acceptance or refusal writes a row too (src/migrations/4373_rab_quote_write_deadline.sql:90-91, 98), so a request nobody agreed to stops the traveller's deletion today. That is against MON-6 (docs/qualification/claude-erasure-reconciliation/README.md:446). What happened and when is in the history of the booking (src/migrations/4373_rab_quote_write_deadline.sql:101-102). The earlier list wanted to keep it. Rulings R1 and MON-6.

## `rab_approach_grants`

Would go.

- **Holds:** Live position of a Buddy on the way to the meeting, shared with the traveller.
- **Why:** The position was shared for one meeting. It ends with it and is not kept.
- **What is done:**
  1. The rows go where `sender` is the person.
  2. The rows go where `viewer` is the person.
- **Who else notices:** The other person of the meeting no longer sees the position.
- **Shown by:** measured: sender, viewer and the device columns left, booking_id (attached) held (src/services/accountDeletion/erasureHolds.ts:82). The made-up row had no registered device. A real row needs one (src/migrations/4212_rab_approach.sql:35-36) and goes when the deletion removes the devices (src/services/accountDeletion/AccountDeletionService.ts:1290, src/migrations/4212_rab_approach.sql:124-132). A real row also needs an agreed booking that has not begun (src/migrations/4212_rab_approach.sql:31-32), and such a booking stops the deletion. It goes when the booking changes state (src/migrations/4212_rab_approach.sql:80-87), after a block (src/migrations/4212_rab_approach.sql:133-138) and at its end, by a job (src/lib/rentBuddyRequestSweeper.ts:552). So the two steps are only a safety net and should find nothing. Written at src/migrations/4212_rab_approach.sql:49, :59 and :66 from src/routes/rentABuddy.ts:2830. The earlier list wanted to keep it, against the job. Rulings SAF-1 and SAF-2.

## `rab_meetup_devices`

Would go.

- **Holds:** Which phones the two people used to confirm that they met.
- **Why:** It makes sure that the same phone confirms the meeting. After the meeting it has no use.
- **What is done:**
  1. The rows go where `actor` is the person.
  2. The rows go where `booking_id` leads to a row of `rent_buddy_bookings` whose `traveler_id` is the person.
- **Who else notices:** The other person's entry for the same booking goes too. It has no use after the meeting either.
- **Shown by:** measured: actor left (the key of the device still filled), booking_id (attached) held (src/services/accountDeletion/erasureHolds.ts:84). The made-up row had no registered device. Real rows go with the person's devices (src/services/accountDeletion/AccountDeletionService.ts:1290, src/migrations/4212_rab_approach.sql:129). Written at src/migrations/4212_rab_approach.sql:110 from src/routes/rentABuddy.ts:2849. The key is a hash of a secret on the phone (src/routes/rentABuddy.ts:2812). The start time itself is kept with the verified meeting. The earlier list wanted to keep it. Rulings R1 and GEN-2.

## `rab_pilot_delays`

Would go.

- **Holds:** When a Buddy said they would arrive for a booking.
- **Why:** The expected arrival was only needed until the meeting.
- **What is done:** The rows go where `booking_id` leads to a row of `rent_buddy_bookings` whose `traveler_id` is the person.
- **Shown by:** measured: booking_id (attached) held (src/services/accountDeletion/erasureHolds.ts:86). The row names nobody, only the booking. Written at src/migrations/4316_rab_pilot_rescue_openings.sql:132. The app itself deletes it when the Buddy is on time again (src/migrations/4316_rab_pilot_rescue_openings.sql:129), so it was never meant as a lasting record. If the traveller then chose somebody else, the case of that search says so and stays. It can only be opened after such a delay was reported (src/migrations/4316_rab_pilot_rescue_openings.sql:143-146). So the delay itself stays provable, only the announced time is lost. When the Buddy leaves, the row stays with the traveller's booking and names nobody. Ruling R1.

## `rab_plan_receipts`

Would go.

- **Holds:** Each approval of a plan over several bookings, with dates, prices, Buddies' names, places.
- **Why:** Your own approvals go. In those of other travellers, the saved copy with your name as a Buddy is emptied, and the chosen bookings and the total stay.
- **What is done:**
  1. The rows go where `plan_id` leads to a row of `rab_service_plans` whose `traveler` is the person.
  2. `receipt` is emptied where it names somewhere inside a row of `rent_buddy_profiles` whose `user_id` is the person.
- **Who else notices:** Another traveller whose plan this Buddy was in. They keep the chosen bookings and the total of each approval.
- **Shown by:** measured: untouched, because the plan stays; the token is still filled and the traveller was found in the plan beside it. Written at src/migrations/4374_rab_outer_write_deadline.sql:141. NOT measured: for every booking the document holds the Buddy's display name, the number of their page and the meeting place the traveller typed (src/migrations/4406_rab_discreet_endings.sql:212-213, copied at src/migrations/4374_rab_outer_write_deadline.sql:117). The second step finds a Buddy who leaves by the number of the page inside the document. Only the traveller can read it (src/migrations/4406_rab_discreet_endings.sql:240-241), and the app shows just the chosen bookings and the total, which have columns of their own (travel-buddy-standalone/src/components/rentabuddy/ServicePlanPanel.tsx:224-229). Each booking has its own proof of the agreed price. Runs before the plan loses its traveller. Rulings R3 and MON-1.

## `rab_rescue_routes`

Would go.

- **Holds:** The checked way to a replacement meeting: start, meeting point, return place and times.
- **Why:** Where you started and returned was needed on that day only. A route does not count without the coordinator who checked it.
- **What is done:**
  1. The rows go where `booking_id` leads to a row of `rent_buddy_bookings` whose `traveler_id` is the person.
  2. The rows go where `issuer` is the person.
- **Who else notices:** A traveller whose booking is still ahead: another coordinator has to check the route again. With the old row gone, they can.
- **Not certain:** Nobody has said whether the checked route is needed as proof if something went wrong on the way. This fits only as long as the permission of a partner service goes with its account (rab_source_contracts). If that permission stayed under a stand-in number, the route would need the same number instead of going, because the code compares the two (src/migrations/4316_rab_pilot_rescue_openings.sql:75, 161).
- **Shown by:** measured: issuer left; booking_id (attached) held (src/services/accountDeletion/erasureHolds.ts:87). Written at src/migrations/4316_rab_pilot_rescue_openings.sql:61 from src/routes/rentABuddyMarketplace.ts:3164. NOT measured: the document holds start, meeting point and return place as text, and says that accessibility was checked (src/routes/rentABuddyMarketplace.ts:3146-3153). The issuer is the account of a partner service, not a customer. The route is read only while a replacement is searched, and counts only together with that service's own permission (src/migrations/4316_rab_pilot_rescue_openings.sql:74-76). The earlier list wanted to take off only the name. Then a useless route would stay and block a new one (src/migrations/4316_rab_pilot_rescue_openings.sql:41-43). Rulings R1 and SAF-1.

## `rab_source_contracts`

Would go.

- **Holds:** Which partner service may speak or pay for whom, and in which city.
- **Why:** A permission to act for you ends when you leave.
- **What is done:**
  1. The rows go where `subject` is the person.
  2. The rows go where `subject` leads to a row of `rent_buddy_profiles` whose `user_id` is the person.
  3. The rows go where `principal` is the person.
- **Who else notices:** If the account of a partner service is deleted, its permissions for other people go too. It could not use them any more. A reservation that it still holds has to be released first: afterwards nobody can give it back (docs/qualification/booking-recovery/README.md:236).
- **Not certain:** The earlier proposal was to keep it as proof (MON-17). The reservation itself keeps the approval (src/migrations/4232_rab_payer_reservation_evidence.sql:46), and the contract it refers to lies outside the app. A lawyer may want the proof to stay longer.
- **Shown by:** measured: subject and principal left. Entered by hand, no code writes it and no environment has a row (docs/qualification/booking-recovery/README.md:74 and 293). subject is a traveller, or the number of a Buddy's page (src/migrations/4217_rab_source_contracts.sql:4 and 26-29, src/migrations/4232_rab_payer_reservation_evidence.sql:4). Every use asks for this row first, so without it nobody can act for the person any more. Ruling R1.

## `rab_source_publications`

Would go.

- **Holds:** Which partner service sent facts about a search or a Buddy, with a fingerprint.
- **Why:** It is a log of searches made for you and of facts about you. Nobody needs it once you are gone.
- **What is done:**
  1. The rows go where `subject` is the person.
  2. The rows go where `subject` leads to a row of `rent_buddy_profiles` whose `user_id` is the person.
  3. A number that leads to nobody takes the place of the person in `principal`.
- **Not certain:** The earlier proposal was to keep it (MON-17). The facts themselves are other rows: the ones about a search go with the traveller, so this log would point to nothing.
- **Shown by:** measured: subject and principal left. Written at src/migrations/4217_rab_source_contracts.sql:47. subject is the traveller for a search, and the number of the Buddy's page for facts about a Buddy (4217:26 and 29). The fingerprint is made from the whole document, with the person's number in it (4217:23). It is read only to refuse a repeat with other content (4217:39). Rulings R1, GEN-2.

## `rab_trip_projections`

Would go.

- **Holds:** The link between a Buddy booking and its entry in the trip plan.
- **Why:** It only keeps the entry in the trip plan up to date. Without you the booking does not change any more.
- **What is done:**
  1. The rows go where `request_id` leads to a row of `rent_buddy_bookings` whose `traveler_id` is the person.
  2. The rows go where `offer_id` leads to a row of `rent_buddy_bookings` whose `traveler_id` is the person.
- **Who else notices:** Other people on the trip keep the plan entry as it is. It is not updated any more.
- **Shown by:** measured: offer_id and request_id (attached) held (src/services/accountDeletion/erasureHolds.ts:88-89). Names nobody, only the bookings and the trip. Written at src/migrations/4203_rab_trip_projection.sql:22, src/migrations/4207_rab_late_rescue.sql:107 and src/migrations/4406_rab_discreet_endings.sql:182. The job changes the plan in the traveller's name (src/migrations/4209_rab_service_plans.sql:558), and a trip refuses a change without a person (src/migrations/2590_trip_kernel_add_plan_attachment_columns.sql:193). So a row that still waited for an update would fail and be tried again every minute for good. The job goes on with the updates of other people (src/lib/rentBuddyRequestSweeper.ts:617-632). Ruling R1.

## `rent_buddy_route_change_requests`

Would go. One of the 312 undecided tables.

- **Holds:** Proposed changes to the route of a Buddy session, with places and a reason.
- **Why:** The route shows where you were, so it goes when the traveller leaves. If only the Buddy leaves, the Buddy's name and reason go, and the traveller keeps the route.
- **What is done:**
  1. The rows go where `booking_id` leads to a row of `rent_buddy_bookings` whose `traveler_id` is the person.
  2. `requested_by` is emptied, and `reason` is emptied there.
- **Who else notices:** The Buddy can no longer show that the traveller agreed to a change of the route. A safety report about an unapproved change keeps its own copy of the stops and whether it was settled (src/routes/rentABuddy.ts:4366-4373 and 4444).
- **Not certain:** MON-10 keeps the row when the person who asked leaves. Here that holds for the Buddy only. For a traveller the row goes, as it does today with the booking.
- **Shown by:** measured: requested_by is emptied and the reason stays; the row goes with the traveller's booking. The first step is needed once the booking stays without the traveller. Written at src/routes/rentABuddy.ts:4385 and src/migrations/4271_rab_session_agenda.sql:35. The old and the new stops hold names, notes and coordinates; the answer is only 'approved' or 'declined' (4271:44). Ruling R3 (as small as possible); see MON-10.

## `rent_buddy_route_stops`

Would go. One of the 312 undecided tables.

- **Holds:** Planned stops of a Buddy session, with place, time and notes.
- **Why:** The route shows where you were, so it goes when the traveller leaves. If only the Buddy leaves, the traveller keeps it, and it names nobody.
- **What is done:** The rows go where `booking_id` leads to a row of `rent_buddy_bookings` whose `traveler_id` is the person.
- **Who else notices:** The Buddy no longer sees the stops of that session.
- **Shown by:** measured: goes with the traveller's booking. The step is needed once the booking stays without the traveller. Written at src/routes/rentABuddy.ts:4325 and src/migrations/4271_rab_session_agenda.sql:52, with coordinates and notes. The same stops stand on the booking (src/routes/rentABuddy.ts:4326) and are emptied there. Rulings R3 (as small as possible), R5.

## `rent_buddy_tag_consents`

Would go. One of the 312 undecided tables.

- **Holds:** Whether one person of a booking may tag the other in a post.
- **Why:** A permission to be tagged has no meaning once one of the two has left. It goes with either account.
- **What is done:**
  1. The rows go where `requester_id` is the person.
  2. The rows go where `target_id` is the person.
- **Who else notices:** The other person can no longer show that the tag was allowed. The tag itself led to the account that is gone.
- **Not certain:** If the owner wants proof that somebody agreed to be tagged, the row would have to stay without names, and then it proves little.
- **Shown by:** measured: both names are emptied, the row and the reason for a refusal stay; the row goes with the traveller's booking. Written at src/routes/rentABuddy.ts:7768, answered at 7727 and 7748. The owner has not decided: the names are only emptied for now (src/migrations/2138_profiles_fk_convergence_prep.sql:60-67, MON-13).

## `roam_delegations`

Would go.

- **Holds:** Which coordinator a group allowed to send its request for an outing
- **Why:** The group gave this permission to you. It ends with your account.
- **What is done:** The rows go where `principal` is the person.
- **Who else notices:** The group can hand its request to another coordinator. A request that was already sent is not touched, but the booker no longer sees the line about the coordinator (src/migrations/4256_roam_trip_member_deadline.sql:52).
- **Shown by:** measured: somebody else's row that hangs on roam_trip_links gone, principal left; written at src/migrations/4323_roam_coordinator_expiry.sql:37. principal is the account of the service that sends requests for a group (src/server/trips/roamCoordinator.ts:87). Ruling: a permission of a coordinator that ended is ended for good (owner, 22 December 2026, docs/qualification/booking-recovery/owner-decisions-20261222.md:171).

## `roam_trip_links`

Would go.

- **Holds:** A group's request for an outing from a trip: who comes, who agreed
- **Why:** A request that you made goes with your account. In somebody else's request you are taken off the list of people and the list of approvals, and the request stays.
- **What is done:**
  1. The rows go where `booker` is the person.
  2. The person is taken out of `consented`.
  3. The person is taken out of `people`.
- **Who else notices:** The rest of the group. Today they cannot check in while the deleted person stands in the list, because that person no longer belongs to the trip. After this step they can. If the booker leaves, the request goes for the whole group.
- **Not certain:** The order of the steps matters: the booker has to be in the list of people (src/migrations/4235_roam_trip_coordination.sql:7), so the person's own requests are deleted first. Otherwise the last step is refused and the deletion stops. What should happen to the places of a group when the one who asked for them leaves is an open question to the owner (docs/qualification/claude-erasure-reconciliation/README.md:432). A handover to the coordinator becomes invalid by itself, because the list of people is part of what was approved (src/migrations/4323_roam_coordinator_expiry.sql:28). Two things have to go with the steps, and no step can do them. First, the number of places of a request that was sent has to follow the list. While it differs, the group has no shared album and gets no notices of the outing (src/migrations/4249_roam_group_media.sql:15, src/migrations/4253_roam_activity.sql:26), the trip does not show the group as confirmed (src/migrations/4256_roam_trip_member_deadline.sql:49), and a request that was booked together with a Buddy looks unfinished (src/migrations/4283_trail_mixed_recovery.sql:23). The stored answers repeat the number, so they have to change too, or the check that reads them (src/migrations/4331_roam_request_receipt.sql:12). Second, for a request that was not sent yet, the approvals of the others have to end, because a changed group approves again (docs/qualification/booking-recovery/owner-decisions-20261222.md:266). One small function can do both. The steps alone are still better than today: the group can check in again.
- **Shown by:** measured: booker gone, consented left, somebody else's row that hangs on roam_occurrences gone, people gone. The result for people is misleading: the made-up row made the person the booker as well (the hint for this table in src/test/helpers/tableFates.ts). In somebody else's request the id stays in that list too. Written at src/migrations/4235_roam_trip_coordination.sql:50 and src/migrations/4256_roam_trip_member_deadline.sql:15. Leaving the trip only takes the approval back, and only while the outing is still ahead (src/migrations/4343_roam_trip_access.sql:106). Checking in asks whether everybody in the list still belongs to the trip (src/migrations/4391_roam_withdrawal_hold.sql:413, src/migrations/4343_roam_trip_access.sql:53). Ruling: the id goes from both lists (owner, 22 December 2026, docs/qualification/booking-recovery/owner-decisions-20261222.md:332).

## `trail_itinerary_contributions`

Would go.

- **Holds:** What each traveller shared for a planned day: budget, needs, free hours, private rides
- **Why:** Your budget, your needs and your calendar belong to you. Nobody needs them once you no longer come along.
- **What is done:** The rows go where `person` is the person.
- **Not certain:** Two things about the order. All rows of one person have to go in one statement: a later row refers to an earlier one, and the key refuses to lose the earlier row alone. One call takes up to 1000 rows (src/services/accountDeletion/approvedRulings.ts:54), so only somebody with more than that would be refused. And the plan (trail_itinerary_requests) has to be changed before this table. Whether everybody approved is worked out from the rows that are there (src/migrations/4308_trail_service_destinations.sql:115), so without this row the approvals of the others would look complete.
- **Shown by:** measured: somebody else's row that hangs on trail_itinerary_contributions held, somebody else's row that hangs on trail_itinerary_versions gone. The column person was not measured, because it is part of a key that points back at the same table (function personLinks in src/test/helpers/tableFates.ts), and the list of leftover ids does not name it either. Nothing links it to the account, so in a plan of somebody else the row stays in full. Written at src/migrations/4305_trail_private_fares.sql:107 and 153: budget and reserve, needs, goals, appointments with places and times (src/lib/masterRanking/groupReview.ts:32-36), and private rides with their price. The result "held" cannot happen in practice: a row only refers to an earlier split of the same price list (src/migrations/4279_trail_split_consent.sql:21), and both go together. Ruling: what only concerns the person goes (owner, 23 August 2026).

## `trail_itinerary_decisions`

Would go.

- **Holds:** Who agreed to a planned day or to paying a share, and when
- **Why:** It shows what you agreed to and for which amount. A payment that was made keeps its own record.
- **What is done:** The rows go where `person` is the person.
- **Who else notices:** If the organiser of the plan leaves, the decisions of all travellers go with it.
- **A lawyer has to confirm:** Whether the record of the payment is enough to prove that somebody agreed to a fare, or whether the approval with its amount has to be kept for as long as a charge can be disputed.
- **Shown by:** measured: person left, somebody else's row that hangs on trail_itinerary_versions gone; written at src/migrations/4305_trail_private_fares.sql:81 and 176. The payment keeps its own copy of payer, amount and plan (src/migrations/4278_trail_fare_authority.sql:188), and was built to outlive the plan (line 15). A deletion waits while a payment of this person is still open (src/services/accountDeletion/erasureHolds.ts:179). Ruling: what only concerns the person goes (owner, 23 August 2026).

## `trail_itinerary_requests`

Would go.

- **Holds:** A planned day on a Trail: who comes along, who pays, the budget
- **Why:** A plan that you opened goes with your account. In somebody else's plan a number takes your place, and the plan stays for them.
- **What is done:**
  1. The rows go where `viewer` is the person.
  2. A number that leads to nobody takes the place of the person in `attendees`, the same one as in the other tables with `trail_plan`, and `active` is emptied there.
  3. A number that leads to nobody takes the place of the person in `payers`, the same one as in the other tables with `trail_plan`, and `active` is emptied there.
  4. A number that leads to nobody takes the place of the person in `binding` where it has the person somewhere inside, the same one as in the other tables with `trail_plan`.
- **Who else notices:** The other travellers. The plan can no longer be used when one of them is gone, and the organiser has to open a new one. If the organiser leaves, the plan goes for everybody. Payments keep their own record.
- **Not certain:** Nobody can open such a plan any more once a traveller has left. Deleting it as a whole would be simpler than changing the stored plan, the price list and the split. But it also holds the decisions of the others, and an open payment of theirs still looks at those (src/migrations/4395_trail_payment_cancellation.sql:1053).
- **Shown by:** measured: attendees left, somebody else's row that hangs on event_menu_contexts gone, payers left, somebody else's row that hangs on route_plans gone, viewer left; written at src/migrations/4275_trail_review_parties.sql:103. The one who opens a plan always owns the planning session and the route behind it (lines 83 and 8), and both go with the account, so their own plans go already. The made-up row used the session of somebody else, which is why viewer looked left. The first step makes sure. A plan of somebody else keeps the person in both lists and in the stored plan (stop_attendees and leg_passengers, src/migrations/4277_trail_personal_routes.sql:59). A number is safer here than a gap. It is no member of the trip, so the plan no longer counts as valid (src/migrations/4277_trail_personal_routes.sql:32). With a gap, a plan stays valid when the person was only to pay, although a share is missing. The payments for a Trail get the same number, because the code matches them with the payers of the plan. Ruling: shared things stay without the name (owner, 23 August 2026).

## `trail_party_funding`

Would go.

- **Holds:** How much each person agreed to cover of a planned group Trail.
- **Why:** It says what you were ready to pay, not what you paid. It goes with your account.
- **What is done:** The rows go where `payer` is the person.
- **Who else notices:** The others of a Trail that has not started see that a share is missing and have to agree on the costs again.
- **Not certain:** What happens to an open commitment when somebody leaves is still a question to the owner (docs/qualification/claude-erasure-reconciliation/README.md:432). The others may have relied on it. The earlier proposal was to keep it (MON-17).
- **Shown by:** measured: payer left. Written at src/migrations/4305_trail_private_fares.sql:249. It is an amount set aside against the budget of a trip. Real payments are separate rows and stay. Ruling R1.

## `trail_party_funding_releases`

Would go.

- **Holds:** Shares of a planned group Trail that somebody no longer had to cover.
- **Why:** It was a plan and not a payment. It goes with your account.
- **What is done:** The rows go where `payer` is the person.
- **Not certain:** The earlier proposal was to keep it as money of a group (MON-17). In the code it is an amount that was set aside against a budget. This one has to run after trail_party_funding, which stands before it in this list. When another traveller changes their approval in between, the database writes a new line here for everybody whose share is still open (src/migrations/4281_trail_party_funding.sql:22-33).
- **Shown by:** measured: payer left. Written only by a trigger when a plan is closed (src/migrations/4281_trail_party_funding.sql:22). Nothing reads it. No money moves here: real payments are separate rows and stay. Ruling R1.

## `trail_personal_routine_decisions`

Would go.

- **Holds:** Which regular appointments of a trip a traveller attends, with the times
- **Why:** These are your own hours. Nobody needs them once you no longer come along.
- **What is done:** The rows go where `person` is the person.
- **Shown by:** measured: person left; written at src/migrations/4282_trail_personal_routines.sql:30 and only read for the person it belongs to, also when a plan of the group is checked (line 67). Nothing links it to the account or to the trip. Ruling: what only concerns the person goes (owner, 23 August 2026).

## `trail_retired_replacements`

Would go.

- **Holds:** A pair of bookings that was meant to replace another and was never sent
- **Why:** Nothing was booked or paid with it. It only reminded you that a new choice was needed.
- **What is done:**
  1. The rows go where `organizer` is the person.
  2. A number that leads to nobody takes the place of the person in `registration` where it has the person somewhere inside, the same one as in the other tables with `coordinator`.
- **Not certain:** An earlier list wants to keep the name. Nobody approved that, and no reason for it was found.
- **Shown by:** measured: organizer left; written at src/migrations/4369_trail_retired_replacement.sql:84-85, and only for a pair that was never sent and needs no payment (lines 42-68). The row also holds a full copy of the original record, with the id of the organiser and of the coordinator inside (line 85). Taking the name off the column alone would leave it there. If only the account of the coordinator is deleted, a number takes its place in the copy.

## `creator_attributions`

Would stay as it is.

- **Holds:** What a creator earned, for which sale, and by which rule.
- **Why:** These are entries in the books about money that was owed. What stays has to be settled together with the other earnings of creators.
- **Needed first:** The change that waits as 3512, before the first creator earns anything. It also has to rewrite idempotency_key, because that key ends with the number of the account (src/lib/creatorTypeAttribution.ts:240-243), and the keys of the entries made from it (src/lib/creatorLedgerEntries.ts:665, 682, 727, 740). Until then the account of a creator with earnings cannot be deleted.
- **A lawyer has to confirm:** How long earnings of a creator have to be kept.
- **Shown by:** decided in principle by OD-PAY-8 on 2026-10-04: accounting entries stay without the name and the link, for seven years unless a lawyer says otherwise (docs/ops/owner-decisions-20261004.md). How that is built here is the open question C-11: src/migrations/3510_creator_ledger_erasure_policy_undecided.sql refuses every removal, and the change that takes the name out waits in reconciliation-staging/3512_creator_ledger_erasure_retain_pseudonymised.sql. The table is empty everywhere, because creator_attribution_enabled is off.

## `payment_transactions`

Would stay as it is.

- **Holds:** Every movement of money: kind, amount, date and what it was for.
- **Why:** It is part of the books and never names you. It only holds the numbers of bookings, trips and payments.
- **A lawyer has to confirm:** How long these records must be kept. Seven years after the end of the financial year is our default, and no lawyer has confirmed it yet.
- **Shown by:** measured: left, but only because the test wrote a person's number into subject_id by hand. The server writes a booking, a trip or a fixed word there (src/services/payments/bookingPayments/ledgerAdapter.ts:209-214), and the database refuses the number of any person (src/migrations/3821_payment_ledger.sql:663-706). Nothing has to change, so it is listed as staying as it is, although it names nobody. Written at src/migrations/3822_payment_posting_and_balances.sql:434. Ruling MON-1.

## `rab_party_epochs`

Goes already.

- **Holds:** A counter that goes up when an identity check or a restriction changes.
- **Why:** It only tells the system that something about you changed. Without the account it has no use.
- **Shown by:** measured: user_id gone, the key cascades (src/migrations/4201_rab_scoped_inventory.sql:39). Written by a trigger (src/migrations/4316_rab_pilot_rescue_openings.sql:294-295, first version src/migrations/4205_rab_party_eligibility.sql:27), which makes no new row once the profile is gone. Holds a number, no text. Ruling R1.

## `roam_retired_trip_stops`

Goes already.

- **Holds:** Which deleted stop of a trip a request for an outing belonged to
- **Why:** Nobody is named in it. It goes with the request that it belongs to.
- **Shown by:** measured: somebody else's row that hangs on roam_trip_links gone; written by a trigger when a stop is deleted, src/migrations/4251_roam_retired_trip_stops.sql:17. It holds two numbers and a time. At a request of somebody else the row stays and names nobody.

## `roam_trip_coordinators`

Goes already.

- **Holds:** Which account may send a trip's requests for outings, and until when
- **Why:** A permission ends with the account that holds it.
- **Who else notices:** The groups of that trip send their requests themselves until there is a new coordinator.
- **Not certain:** The owner decided on 22 December 2026 that the members' approvals of requests not sent yet end when the permission of the coordinator is removed (docs/qualification/booking-recovery/owner-decisions-20261222.md:271-282). That is rehearsed and not installed yet. Until then those approvals stay when the account of the coordinator goes.
- **Shown by:** measured: principal gone. No code writes it. Rows are entered outside this repository (docs/qualification/booking-recovery/README.md:74). principal is the account of the service that sends requests for a group (src/server/trips/roamCoordinator.ts:87).
