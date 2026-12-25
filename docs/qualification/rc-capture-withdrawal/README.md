# A confirmed withdrawal, then a capture: closed

Roadmap 132, and the withdrawal part of 78. Branch `claude/rc-capture-withdrawal`, started
from `f65e455f8db44881cd80e578f44f2b785ead9122`. The migration, its tests and the fixes from two
reviews are in `rumazi/master-v2-upgrade`. A follow-up stops offering a payment that would be
refused, says why, and adds cases F31 to F33.

Migration 4395 (provisional number, branch `claude/rc-capture-decisions`, shared fares on `claude/rc-trail-shared-fares`) carries out the owner's
[decisions](#decisions): [cancelling a payment and releasing its hold](#cancelling-and-releasing-4395), and
[when a payment has to wait](#when-a-payment-waits-4395) for other people's shares or for an earlier payment.

**Before.** A worker claims a capture and stalls. The payer withdraws in another session
and is told it is withdrawn. The worker wakes up and takes USD 12.00. It happened through
all four ways a payer can withdraw.

**After.** While a claimed capture has no outcome on record, none of the four confirms the
payment withdrawal. The payer's screen says that the payment was started and may still go
through. A withdrawal that comes before the claim works as it did.

**Payments of a Trail only**: its fares and the bookable services at its stops. Buddy bookings are
paid through another system and are not covered, also on a trip that has a Trail ([Scope](#scope)).

This is proved on throwaway PostgreSQL databases with synthetic people and a synthetic card
processor. No real processor is configured. Nothing here applied migration 4385 or 4395 to a
hosted database, and CI applies migrations only from `main`.

## Who owns what

| Step | Owner | Where |
| --- | --- | --- |
| Approval, and taking it back | Trips | `trail_review_action` → `trail_review_action_4097` |
| Permission for one payment, and its withdrawal | Payments | `trail_fare_instruction` → `trail_fare_instruction_internal` |
| The claim before a capture | Payments, under Trips' funding lock | `trail_claim_fare_capture` → `trail_claim_funded_fare` → `trail_fare_instruction_internal('claim')` |
| The capture | The API request that claimed it | `settleFare` in `trailFareAuthority.ts`. No separate payment worker exists. |
| Cancellation with the booking | The carrier allows it, then Payments cancels at the processor | `request_void` |
| Cancellation without the carrier | The payer or an operator asks, then Payments cancels at the processor | `request_cancel`; `trail_fare_operator_cancel` through `POST /admin/trail-payments/:instruction/cancel` |
| The release of a hold whose permission ended | Payments | Whoever ended the permission, the worker that placed the hold, the webhook, and `trailFareReleaseSweep.ts` every minute from `trail_fare_due_releases` |
| The refund of a credit that nobody asked for | Payments | `trailFareReleaseSweep.ts`, once a day for each payment, from `trail_fare_due_looks` (a proposal, [below](#cancelling-and-releasing-4395)) |
| The outcome on record | Payments | `trail_fare_observations`, append-only, written by whoever reads the processor next: the same worker, the payer's history, or the webhook |
| The final receipt | The payment journal, from the webhook | one `trail_fare` transaction per capture |

The claim and the withdrawals already shared a lock, the trip's advisory lock 4104 (the
review did not take it). What was missing was the fact: a claimed capture left nothing a
withdrawal could see.

## The contract (4385)

1. The claim says what it is for. A capture's claim sets `capture_claimed_at` in its own
   transaction, before the processor is asked. The mark is never cleared.
2. The capture is settled only when an observation says money was captured or the payment
   was canceled. A lost reply, a dead worker, or a release that was only asked for settles
   nothing.
3. `trail_fare_capture_pending` is the one definition of "claimed and not settled". Trips
   and Payments both ask it, holding lock 4104, which the review now takes before its own
   row as the claim does.

| The payer does this while a capture is pending | Answer |
| --- | --- |
| Withdraws the fare permission | 409 "This payment is already being taken…", nothing written |
| `withdraw_payment`, `decline_payment` in the review | 409 "This payment is already being taken…", nothing written |
| `withdraw`: takes back the whole review | Facts and approval go at once, as always. The answer is `{"withdrawn":false,"constraints_withdrawn":true,"payment":"capture_started"}` |
| Asks to cancel the payment (4395) | The processor's answer: `canceled`, `captured`, or `reconciling` while it has none |
| Opens the payment history | `capture_pending: true`, `withdrawn: false`. If what was approved has changed, also `can_capture: false` with `capture_blocked` (below) |

### The way out

| | Open when |
| --- | --- |
| The payer captures again. The processor key is the same, so it cannot charge twice | Only while everything the payer approved still stands |
| The payer asks to cancel the payment, or an operator does (4395) | Always, once the processor's reference is on record |
| The carrier releases the booking and the payer asks for the release, which cancels the payment at the processor | Always, if the carrier agrees |
| The processor ends the hold by itself, and its webhook or the payment history brings that back | When the processor does |

The first one closes for good when anybody shares their limits again, the payer takes the
whole review back, the split is changed, the fares are quoted again, the review is replaced,
or the deadline passes. Until 4395 a payer whose capture never reached the processor then had to
wait for the carrier or the processor (F27). Now they can ask for the cancellation themselves.

The payment history says why a payment that is still held is not offered. It compares what the
payer approved with what the review says now, as the claim does (F31):

| `capture_blocked` | When | For good? |
| --- | --- | --- |
| absent, `can_capture: true` | What was approved still stands | |
| `terms_changed` | The review carries other terms: limits shared again, the split changed, the fares quoted again, the whole review taken back. Also: the carrier confirms another price, settlement, booking reference, receipt or end time than the ones permitted. That is asked when the fares are reviewed, and kept until the next time (K23, K30) | Yes, unless the carrier goes back to them |
| `share_ended` | Several people share the fare, and somebody else's payment for it has ended, was refunded in full or was lost in a dispute, so it cannot be booked any more (K26, K28) | Yes |
| `share_unsettled` | Several people share the fare, and somebody else's payment for it was sent, its permission has ended, and nobody knows yet whether it is taken (K27). Or it was taken, all of it was asked back, and nobody knows yet whether it goes (K37) | No. If that payment stands, this one can go on. If not, it becomes `share_ended` |
| `withdrawal_paused` | The payer asked to withdraw while somebody else's share was being taken or had been taken (K41) | No. An operator settles it, or the payer takes the request back |
| `earlier_pending` | There is an earlier payment for the same activity, the payer's own or anybody's on the trip, and nobody knows yet whether it is taken (K12, K35, K39) | No |
| `earlier_taken` | That earlier payment was taken, and was not refunded in full (K12, K36) | No, until the whole amount went back |
| `share_waiting` | Several people share the fare, and somebody's share is neither on hold nor paid (K31, K32) | No |
| `released` | The carrier released the booking. The screen offers to let the hold go (K30) | Yes |
| `expired` | The deadline passed | Yes |
| `not_now` | An approval is missing, somebody's calendar moved, the carrier gives no usable answer, or the review cannot be read: replaced, the trip closed, or a block or suspension in the party | Not always, so it is not called final |
| `unavailable` | 4395 is not installed yet, so every claim would be refused | No |

The payer also reads what ends the hold: it expires, the payer withdraws, or the carrier releases
it. The wording for `not_now` does not say which cause it is, because one of them is that
somebody blocked somebody. A payment whose permission was withdrawn says that instead.

This is a reading, not a promise. The claim still decides, and it can refuse for a reason the
history does not look at, such as a traveler's budget, or what the carrier changed since the fares were last reviewed. If the review
cannot be read because of an error, history remains visible and the payment action is
temporarily unavailable. Refreshing the history checks the review again.

Before a hold is placed the same checks apply to the offer to place one. A refusal sets
`can_place_hold` to false and supplies `hold_blocked` with the corresponding reason from the
table. Three of them (`earlier_pending`, `earlier_taken`, `share_waiting`) stop a charge and never a hold.
The screen explains why a new hold is unavailable without claiming that funds are
already held. The checkout and capture commands still check the current terms independently.

When the processor cannot be read, the payment's state is `reconciling`. A new hold is then neither
offered nor refused for money that was last seen held, collected or released, or whose capture has no
outcome yet. Only a payment about which nothing is on record is still offered: asking again is how
its outcome is found out. The last verified state stays on the screen.

## Cancelling and releasing (4395)

**Only the processor ends a payment.** Asking to cancel ends the permission, so nothing new is
claimed, and then asks the processor. What anybody is told is the payment as it is read back
afterwards. `canceled` is final there: a capture or a hold that a stalled worker still sends is
refused. No answer, or "no such payment", proves nothing, and the payment stays pending (K2, K3).

| Who | Can | Cannot |
| --- | --- | --- |
| The payer | Ask to cancel a payment that is being taken, as often as they like | Undo it: the same booking is not charged again |
| An operator (administrator) | List payments without an outcome (`GET /admin/trail-payments`), and ask to cancel one under a case reference: one that is being taken, one that was withdrawn, or one that can't be taken any more (`over: true`, K19): the trip, the review, its time or the payer's place ended, the carrier cancelled the booking, the terms changed, which sharing limits again does too, or somebody else's payment for a shared fare has ended (K26, K30). Not while that other payment is unsettled: the hold is good until it has ended (K27) | Declare an outcome, or end a payment that is still permitted and can still be taken |

The payment keeps who asked first and under which case. The admin access log has every read of the list
and every request, refused ones too. A search by an identifier is there with it, because it can be a person's.

**A payment the processor never answered about.** Its creation may or may not have happened, so there is
no reference to cancel by. Once the permission has ended, the creation is repeated under the same key,
which gives the same payment, and that is cancelled (K6). Such a payment was never confirmed, so it holds
no money. It is listed with `linked: false` until then.

**An operator can close the case of a payment that was taken** (`POST /admin/trail-payments/:instruction/close`, K42),
under a case reference: it was settled in a way that is not on record here, or it can stay. That refunds nothing,
releases nothing and allows no charge. A new fare that waits for the payment goes on waiting, and a further one opens the
case again. So does anything else that has to be settled later: what was closed is on record (K48). The request carries

- `seen`, from the list: what the operator had before them. If something else has to be settled by now, nothing is closed (K59),
- `by_hand_minor`: how much they are going to send back by hand from now on, or `0`. That amount has to go back, and keeps the payment on the
  list, until it is on record as sent (K66). The same case can state another amount later.

| Not closed | Because |
| --- | --- |
| `refund_waiting` | A refund was asked for within the hour, or sent again within ten minutes, and has no outcome: it may be on its way (K52, K58) |
| `dispute_open` | The payer's bank has not decided, and may take the same money (K61) |
| `already_closed` | Another case closed it before. The answer names it, so that two operators do not both send the money (K59) |
| `other_case` | Another case said that it sends money, and that is not on record yet (K66) |
| `too_much` | More than can still go back, without what the processor has accepted |
| `unclear` | The operator wants to send money for a refund about which something has to be said first (below) |
| `changed`, `conflict` | See `seen`. Or somebody who shares the fare is still waiting to withdraw |

Closing also ends a refund that had no answer for an hour (K52): `no_effect_event` then says `closed:` and the case.
Neither the sweep nor the payer can send it again, because the operator may send the money back in another way. So the
order is: close the case, wait a few minutes, because an attempt that had already started can still arrive, then look at
the processor whether the refund went through after all, and only then send the money back by hand. Neither the time that has passed nor the closed
case proves that it did not: only the processor can say so. If it did go through, the processor's event is booked as usual. The others who share the fare go on waiting until the money came
back, or until their time is over. That stays so when the processor says later that this refund failed (`closed_ref`).

**Money that an operator sent back by hand is recorded** (`POST /admin/trail-payments/:instruction/returns`, K53 to K56, K60 to K67;
the owner's decision of 2026-12-22): the amount, under a case reference, and the refund or credit it is for. `credit: null` says that it is for none of them.
That has to be said (`which_credit`), except when there is none, or only one that waits for nothing else and needs that much. Closing a case alone says
nothing about the money: what is owed stays on the list as `return_owed`, and the payer's account cannot be deleted. The recorded amount
counts as money that went back everywhere in these rules:

- it is no longer there to be refunded, also when the carrier credits it once more,
- the others who share the fare, and a new fare for the same activity, stop waiting once all of it went back,
- the trip's budget no longer counts it as spent, and the fare neither funds the trip nor lets it depart (K64),
- `trail_fare_return_owed` is lower by that amount. At 0 it no longer stops the deletion of the payer's account, once 4411 asks it.

**What is owed is worked out for each amount of the carrier's money by itself** (`trail_fare_refunds`, K67, K68). Such an amount is one credit with all that an
operator called the same money. Off it goes what went back for that money, and nothing else: its refunds that went through or are on their way, what was sent
by hand for one of them, and what an operator said was the money that went back without a name. So money that goes back for something else never
makes a refund disappear, and it does not matter for which of two that are the same the money was sent. `return_owed` (`trail_fare_money`) is the sum
of these, with what a case said that it sends for something that nobody credited, and what the processor accepted and never finished. It is never more than what is left of the charge.
Each refund in the list carries its `state`, `sent` (by hand for it), `owes`, `same_as` and `asks`.

If the processor says that a refund failed after it had gone through, that one is owed again (`undone`, K76). If its report only shows less than before, without saying which refund that was,
the amount says it: a refund is taken back as a whole (K91). If several are as much, also money that nobody asked for here, the one of ours that was booked last counts as taken back. If none is, it is taken off the last ones. In both cases
the list says that this is a guess (`guess`). A refund that was made after the report is never the one.

**A refund goes through as a whole or not at all** (`trail_fare_shown`, K70). So what the report shows beyond the booked refunds is money of refunds that were asked for here only as far as whole ones
add up to it. The rest was refunded without anybody asking for it here, for example on the processor's own website. What is in the books and belongs to no refund of ours is such money in any case, and so is
what an operator has spoken about, until the processor takes that money back (K84). What was said about it ends with that: as much money after it is another question (K89). An amount in the books that equals a refund without an answer is taken to be that refund.

What a case says that it sends counts for the refunds and credits that there were when it was closed, as far as they still have to go back by hand. If it is more than these need, the rest is for something
that nobody has credited yet. A credit that comes later can be that money, so the two are never asked for together: the case that promised it says whether it is (by closing once more with the amount), or records
what it sent for that credit, or says that the credit is other money (K73). Then what is sent for the credit does not count for the promise (K88). If another case sent money for such a credit, the promise may have been that money, so nobody is asked to send it until the case that
promised it says once more what it sends. A credit that the payer could take when a case is closed again is not part of what that case sends (K88b). `promise_other` is the part of the promise that such a credit can be: the app asks about that only where there is some (K96). What is not needed any more, because the
money went back in another way or the payer can take it, is a case again (`promise_void`), so that nobody sends it as well (K67). The same when the report shows a refund already that ended with the case (K67w). While money has to go back by hand and
no case says that it sends it, any case can take that over, also after another one was closed (K67k).
The list says beside it which part has to be sent by hand (`by_hand`), which part the payer can take (`payer_can_take`) and which part
the processor has (`with_processor`), so that nobody sends the last two as well. A payment is on the list exactly while it has an open case or money is owed that somebody has to see to.

**A credit goes back although its payer never asks for it** (the owner's decision of 23 December 2026, K109). From the moment it is on record it counts in `trail_fare_return_owed`, never with more than what is left
of the charge, so it stops the deletion of the payer's account and the removal of 4395 until it went back. It is no question and no case: the payer can take it as before, and a payment that has nothing else is not on the
list. When an operator looks for it, `unclaimed` says how much that is. It is in none of the other amounts, and nobody sends it by hand. What an operator reads after recording something (`owed`) is
without it as well. 4395 alone does not send it. The next part does.

**A credit goes back by itself** (`src/test/db/fixtures/trailCreditReturnProposal.sql`, a proposal without a number that comes after 4395 and changes none of its functions, but puts triggers on three of its tables). Until it is installed only the payer can take such
a credit, and one that nobody has read is not known here at all. The server works with and without it.

| | |
| --- | --- |
| Which payments are looked at | Every one of which money is left, once a day, also when nobody opens it and when its payer's account is gone (`trail_fare_due_looks`). Not while the payer's bank decides. The server reads the processor, then what the carrier credits, and that goes on record as if the payer had looked. Twenty payments a minute in each API process, those that waited longest first |
| When it goes back | A day after it was first on record. The payer can take it before that. One that an operator called money of its own goes a day after that answer |
| How | `trail_fare_credit_by_itself` puts the same request on record as the payer's own press, under the same key, so both at once are one refund. It sends nothing. The next run of the sweep asks the processor for that request and sends it if there is none, as it does with one that had no answer |
| What does not go by itself | One that waits for an operator's word. One while the payer's bank decides, or after it took money. One beside another refund that has no end yet, or beside money that an operator still has to send by hand. What can never go back, because this one needs all that is left of the charge, is not in its way. One that an operator called money of its own, while the payment has an open case. One that the carrier does not state at that moment |
| A second credit | It does not go by itself either once another credit of the payment was asked for. The carrier can state a corrected credit under another name, and nobody here can tell that from further money. Its payer can take it, as with 4395 alone, and after a week an operator is asked |
| What is still there after a week | It becomes a question for an operator (`stuck`), because nobody else would hear of it: the carrier or the processor could not be read, or it cannot go by itself any more, for example because an operator recorded something meanwhile. The week begins with the first look after its day, so a credit that is old already when this is installed is tried first. Once the week is over it is tried once more, an hour before it becomes a question, because the server may have been off meanwhile. The week does not run while the bank decides, and begins anew after an operator's answer |

**An operator can take such a credit over** (`POST /admin/trail-payments/:instruction/take-over` with `case` and `credit`), to settle it by hand, for example when the carrier cannot be read any more. It is a question from then on, like
one after a lost dispute: neither its payer nor the sweep gets it, and the payment is on the list. The order is: take it over, send the money, record it (`returns`). If it turns out that nothing is sent by hand, the operator says that it is
money of its own (`amount_minor: 0`), and it is offered again.

`sends` in the answer says how much can be sent now. The database tries to record that much and undoes it, so nobody is told to send what could not be recorded. `sends` is null if something has to be said about the credit first (`back`, `changed`), for example
because another credit had been called the same money as this one: both are asked about once more then, and nobody can record money before that (`unclear`, K133). If the answer is that it is money of its own, it is offered again, so whoever wants to send it by hand takes it over once more.

| Taking it over | Answer |
| --- | --- |
| The payer can take it, or it waits for an operator already | `taken`, and `sends`. If the same case has it already, the answer says since when (`since`): it may be another person who works under that case, and who sent the money by now |
| It was asked for already, or another refund of this payment has no end yet | `refund_waiting`: wait for its end. Nobody sends it by hand meanwhile |
| The payer's bank has not decided a dispute | `dispute_open` |
| Another case has it, or said by closing that it sends money for this payment | `other_case`, with that case. Otherwise both might send the money |
| Nothing is left of the charge, or not enough beside what else can still go back: another credit that was taken over and is not on record yet, or one that the payer can take (K139) | `too_much` |
| This case said by closing that it sends money, and that is not on record yet (K140) | `promised`: it may be the money for this credit. It is recorded first, or the case is closed once more with the amount that it really sends |
| This case has an amount on record for it already, and it asks for something again | `other_entry`: more of it needs another case |
| Its payer cannot take it, and an operator has to send it without this: a refund that was refused, or what is missing after a part of it was sent | `by_hand`: whoever closes the case says how much they send, and then nobody else does |
| There is no such credit, or it went back | `conflict` |

**A credit that was taken over belongs to that case** until the case has something on record for it: what it sent, that nothing was sent, or that it is the same as other money. It does also when the carrier states another amount for it. If that entry is corrected, it belongs to the case again
and is a question again. What another case said about it meanwhile, that it is money of its own or the same as another credit, does not count any more then, because the first case may have sent the money. That is so too if the case was closed in between (K141).
The case may have sent the money already. So until then no other case can say that nothing was sent for it or that it is the same as other money, also not while nothing is owed for it because somebody else recorded money: that entry can turn out to be wrong. And nobody can close the case and say that they send money for this payment: `other_case`, with the first case (K136, K137). Two triggers see to that, because 4395's functions do not know of a take-over.
They refuse with an error (`TF409`), and the server makes that answer of it. Who records money that they sent for it under another case hears `other_case` as well, and it is recorded once they say that it has left already (`already_sent`).
The server records money through `trail_fare_operator_sent` for that, which asks this and then calls 4395's own `trail_fare_operator_return`. A case is no person: whoever has found out what was done says it under that case.

**What was taken over counts as if it had left** (K139), because it may have. So nothing else goes back beside it, by whatever way, that does not fit into the rest of the charge: money for another credit is recorded only after the question whether it has left already (`too_much`),
another credit cannot be called money of its own (`too_much` as well), and its payer cannot take one that is offered all the same, for example after an entry was corrected or when the carrier states an older credit again. That last check is made when the request goes on record, also for one that goes by itself.
What a case said by closing that it sends counts in the same way, as long as it is not on record. Two more triggers see to that (`TF413`). As soon as the first one is on record, the other one can be settled.

**A case says in one way at a time what it sends** (K140). The amount that a case gives when it closes says how much, and not for which credit. If the same case could also take a credit over, nobody could tell whether the money for that one has left already. With two credits of 700 open, of a charge of 1200, it would be told to send 700 for each of them.
So a case that said by closing that it sends money takes nothing over before that is on record (`promised`), and as long as a case has a credit without an entry for it, nobody can close with an amount, that case itself included (`other_case`, with its own reference). Closing without sending anything always goes.
The way out is the same in both directions: record what was sent, say that nothing was, or close the case once more with the amount that it really sends. Both can still come together when an entry is corrected after such a closing. Then both count.
An amount given by closing counts for every credit that it can have been for, as far as that one still needs it and nobody took it over, and in full where it was for something that nobody had credited yet.

**The carrier is read right before a take-over**, as when the payer opens the payment, so that `sends` is the amount of now and not of the last look. `stated` in the answer says whether the carrier states that credit now. False: it states another one, which may be the same money. Null: it could not be
read within five seconds, and `sends` goes by an earlier reading. That is no refusal, because a carrier that cannot be read is often why somebody takes a credit over. The support screen tells the operator to ask the carrier first in both cases, and to ask whoever has worked under that case (`since`).

`by_itself` says for each payment in the list or the search what becomes of a credit without its payer: `waits`, with the time from which it goes back (none while something else has to be settled first), `asked` if nobody pressed for it,
`taken` with the case that has it and since when, or `stuck`. The search also finds the payments of a person by that person's id, those first of which money still has to go back, because a deletion that waits names the person and not the payment. `payers` in the answer says whether the database can do that, so that
nothing found is not taken for a person without payments. The support screen offers the take-over for a credit that waits and for one that is `stuck`, so that a second operator sees whose case has it.

**Nobody settles a payment of their own** (the owner's decision of the same day, K110). An administrator who is the payer cannot close its case, record or correct money for it, or say that two refunds are the same money: the answer is
`own_payment`, and nothing changes. Another administrator has to. They can ask to cancel it, as every payer can.

| An operator records | Answer |
| --- | --- |
| Anything while a refund has no outcome | `refund_waiting` |
| That a refund is the same money as another one, while that other one, or one that is the same money as it, is still being asked for | `refund_waiting`: it would be sent all the same. It has an outcome first, or the case is closed, which ends it (K112) |
| Anything while the payer's bank has not decided a dispute | `dispute_open` |
| More than was taken and has not gone back yet, a lost dispute included. What a case took over for another credit counts as gone | `too_much` |
| Money that another case said it sends, or has on record already, or for a credit that it took over | `other_case`, with that case |
| Money for a refund about which something has to be said first | `unclear` |
| More than that refund still needs | `not_owed` |
| More than that refund needs, but not more than all of them do, or than the case said that it sends for this one and others | `split`: one entry for each refund, under the same case (K77, K94) |
| The same entry again, or the same amount for the same refund under the same case | The entry that is there. It counts once |
| Another amount for the same refund under the same case, or an entry that was corrected | `other_entry` |

The first six are questions. If the money has left already, the operator says so (`already_sent`, K60, K61, K66), and it is recorded all the same, up to
what was charged: money that went back twice has to be on record. A refund that it is for and that the processor never answered ends with that, because it would be sent
again (K67l). Not within the hour, and not while it is being sent. The app offers this only after such an answer.

`split` comes before all of them, also when the money has left. Otherwise the others would be sent once more. If all of it was for this one, the operator says so (`whole`): what is too much went back twice then, and the others are still owed.

**Sometimes an operator has to say first what a refund or credit is.** Until then it is owed, nobody can send it, the payer cannot take it, and the payment is on the list as `credit_held`:

| `asks` | Because |
| --- | --- |
| `new` | The carrier credited it after a case was closed, after something was recorded, while another credit was held or could be taken (K83, K87), after the carrier changed one that was asked for or the processor took a refund back (K87), or for more than is left (K72). It may be money that went back already (K57) |
| `back` | Money went back without a name since somebody last spoke about it: the payer's bank took some, or the processor refunded some that nobody asked for here. It may be this money (K67h). That also holds the carrier's first credit, without any case or entry before it (K66w), and one that the payer could take until their bank took money, because they cannot take it any more (K101) |
| `changed` | The carrier changed an amount after somebody had said that two of them are the same money. What was said holds for the amounts that they had (K67f). Both are asked about, whatever was sent for either of them (K71) |

The operator answers for each one by itself (K66).

| The operator says | Request | After it |
| --- | --- | --- |
| It is money of its own, and none of what went back was for it | `returns` with `amount_minor: 0` and the `credit` | It is still owed. The payer can take a credit then, once, as long as there is enough left and nothing went back for it. If they do not, it goes back by itself a day later. Also the answer about a refused refund that a later one may stand for (`maybe_replaced`). Refused (`sent_for_it`) if money went back for this credit before the carrier changed its amount, or for one that was called the same. If that was wrong, that entry is corrected first |
| It was sent by hand | `returns` with the amount and the `credit` | Nothing is offered. If it was only a part, the rest has to go by hand as well (`credit_short`), because the carrier's credit is one sum |
| It is the money that went back without a name | `replaced` with the `credit` and `same_as: null` | It is not owed a second time, as far as that money goes. The rest is still owed. No part of it counts for two of them. It counts up to the amount that the carrier stated when this was said. If the carrier states more later, and more did go back like that, the list asks for the rest once more (`credit_short`). Do not send it then: correct this entry and say it again |
| It is the same money as another refund (K62) | `replaced` with the `credit` and that one as `same_as` | Only the other one is owed: it has the right amount, and what went back for either went back for both. If it is smaller than everything it stands for, the operator has to say that this is right (`smaller`, and the answer of that name): the rest is not owed any more. If the carrier states the same money a third time, that is the same as one of the first two (K66p). It never leads back to itself |

A credit is offered to the payer only while the carrier states it (K75). The server reads the carrier's newest credit, so an older one that was released and not taken has to go back by hand once there is a newer one. That newer one can be a refund that was asked for before (K98).
If the carrier credits a second time before the payer took the first one, nobody knows whether that is the same money. So both wait for an operator, and both are owed until then (K87).
If the two are the same money, the operator says that the older one is the same as the newer one: then the payer can take that one. The carrier's service has to go on stating the newest credit, and must never change
one. If it states another amount for a credit that was asked for already, nothing goes back for the difference by itself: that is a case (`credit_changed`, K80), until the carrier states the first amount again.

`maybe_replaced` names those that have to go back by hand although another one came after them, whatever its amount (K67i), until somebody said that they are other money. The payer's screen does not say that a credit is held.

A wrong entry is corrected (`POST /admin/trail-payments/returns/:entry/correct`), never changed or removed. From then on it does not
count, and what waited for the money waits again. If nobody ever asked for a refund, the payment is a case because of the correction itself
(`return_corrected`, K65). A charge that was made in the meantime stands. If the payer's account is being deleted or is gone already, the answer
says so (`leaving`): then the money has to reach them in another way. All entries can be read (`GET /admin/trail-payments/returns`).

A payment that has left the list is found again by its number, its payer's id or a case reference that was written down with it (`GET /admin/trail-payments/find?word=`, K60),
and money can be recorded there.

These are cases again, with a reason of their own:

| | |
| --- | --- |
| `returned_twice` | More went back for one of them than it is, by hand and through the processor together, or more than was taken. The refund is booked. Once more is another case (K67j) |
| `bank_after_return`, `refund_after_return` | The payer's bank took money, or the processor refunded some that nobody asked for here, after some had been recorded as sent by hand (K61) |
| `refund_undone` | The processor had returned money that nobody asked for here and took that back, and nobody sent as much by hand since (K65). Each amount counts by itself, whatever was refunded or sent for something else since (K74, K90). Once more is another case (K67n) |
| `promise_void` | What a case said that it sends is not needed any more, or not certain (K67) |
| `refund_ended` | Money was recorded for a refund that had no answer, or the processor did not have it (K92), which ended it, and not all of it went back. A case, so that somebody can say that they send the rest (K78). The flag also stands after a case was closed, because such a refund can have gone through all the same: whoever sends the money has to look at the processor first |
| `refund_refused`, `refund_after_close` | A refund whose case was closed failed, or was taken up after all |

What this does not do: an entry is no refund of the processor. It is in no journal and in no payout, and the payer's own screen
goes on saying that the payment was charged. If the carrier credits money that the payer never asked back, nothing about it is stored until somebody
reads the payment, or the daily look does. Until then it does not stop the deletion of an account. If the account is gone by then, the money goes back all the same. While the payer's bank decides, the carrier's credits are not read. After it took some of the money
the payer's page does not read them any more, but the daily look does: such a credit does not go back by itself, and an operator has to say what it is (`back`, K120). Without that look nobody would hear of it.
A refund that comes after the payer's profile is gone is booked on the account on which the payment itself was booked, because no account can be made for that person any more (K128, K142). A lost dispute of such a payer stays with Finance, as before.
**No refund is sent, and none is sent again, while the payer's bank has not decided a dispute or has taken money** (K67m): the database looks at that under its lock right before.

A refund that the processor accepted, but whose final event never came, is listed as `refund_accepted`. Closing
the case does not end this one, because the money is probably on its way: do not send it again by hand. It stays on the
list, as money that the processor has, and stops the deletion of the payer's account. To end this,
look at it there first. If it is still pending there, wait: it has no end yet, and sending events again changes nothing. If it has ended there, have the processor send that event again.
That books the refund and ends the block.

Administrators have all of these requests in the app, under **Trail payments** (`/admin/trail-payments`). The screen says why each
payment is listed and calls it cancelled only when the processor said so.

**A payment that was taken is not withdrawn.** The fare's own withdrawal answers 409 with `reason: "already_charged"`,
because only a refund returns the money (K46). Before, it confirmed the withdrawal and no money came back. The review's own answers
take back the approval as before, and say nothing about a refund.

**An unanswered refund is looked up before a retry.** A worker can stop before the processor receives a request or after it accepts one. Both payer retries and the sweep look up the same payment and request key (K47). If the processor already has the refund, the worker links that operation and waits for its event. If the lookup is incomplete or inconsistent, the request stays pending. Only a complete negative result and a fresh ledger check allow another send under the original key. What the processor said about the payment in that search goes on record before the ledger is asked (K105).
Then the database is asked each time, and not only when there is other money: a refund for which nothing is owed any more, or about which an operator has to say something first, ends there and is not sent (K112). And several refunds of one payment are looked at one after another. A server that does not say that it looks first gets no answer while there is money that nobody asked for here (K106).

The sweep starts after 30 seconds and backs off to an hour. It pauses while the bank disputes the charge (K48).

| The processor | What is on record | Who hears |
| --- | --- | --- |
| Does not answer, or can't do it now | The refund stays open for lookup until resolved or closed by an operator | Operators after an hour, `refund_unanswered` |
| Refuses it for good (`illegal_state`, `amount_exceeds_refundable` and the like) | The refusal. The money no longer counts as on its way back, so the others who share the fare can go on | The payer at once, `refund_rejected`. Operators, `refund_refused` |

If the processor returned money meanwhile that nobody asked for here, somebody may have sent the refund there by themselves (K92). So the sweep reads the payment first, and then asks the processor whether it has a refund for this
request. If it has, that is the refund. If it cannot say, nothing is sent and the sweep asks again later. If it has none, the database decides, with the list of all refunds that the processor has for this payment:

| | |
| --- | --- |
| The processor has more that nobody asked for here than its report lets us see | Nothing is sent or changed until the message of that refund came. It could be one of ours that is on its way (K102) |
| It has to be asked what the money was, or nothing is owed for this refund any more | The refund ends (`closed:not_made`), nothing is sent, and an operator says what that money was |
| Somebody said already what the money was, and this refund is still owed | It is sent under its own key |

Another refund that the processor does not have either explains no money. So of two that were lost and as much money from the website both end, and an operator is asked about both (K103).

The local processor retains request keys indefinitely. Real processors remain disabled. Before enabling one, verify that it can find earlier refunds even after its idempotency keys expire.

**A withdrawal waits while somebody else is charged for the same fare** (rehearsal proposal of 2026-12-22, K41). It is
paused when another payer's share is being taken, or was taken and did not go back in full. All four withdrawals and the
request to cancel do that.

| | |
| --- | --- |
| The answer | 409 with `reason: "withdrawal_paused"`. For the whole review `{"withdrawn":false,"constraints_withdrawn":true,"payment":"withdrawal_paused"}`: what the person shared is taken back at once |
| The payment | Keeps its hold. Neither this share nor any other of the fare is taken any more, and nothing is refunded |
| Operators | Have both payments: `withdrawal_paused` on this one, `others_withdrawing` on the paid one |
| It ends | When an operator cancels this share, which lets the withdrawal go through. When the payer takes it back (`keep`), which charges nothing and is not possible once the terms are gone. Or in the sweep, once the other payment turned out not to be taken or came back in full |

A share that was never sent to the processor ends as `withdrawn` when an operator cancels it, and a third payer of the
fare is not charged while one share is paused (K44). The claim and the withdrawal hold the trip's lock, so one of them comes first. If it is the withdrawal, nobody is charged.

**A withdrawal after the payment was sent is final for that fare.** One payment belongs to one booking
and one payer, and a cancelled one can't be charged again. So the review says so before the withdrawal
(`payment_sent`), and afterwards it names the fares whose payment ended (`ended_fares`). A payer's other
fares can still be approved, held and paid (K22). Only when all of them have ended is a new approval refused
with `payment_ended` (409), and the screen shows that instead of the button. Fares that are quoted again
have payments of their own (K20).

**A payment whose capture is on its way has not ended, also when it was withdrawn.** The processor may not
have answered the cancellation, and the capture can still land. The review then says `payment_pending`, for a
payment of any of its quotes, and neither names the fare as ended nor sends the payer to new fares. New fares can
be approved and held, and are only charged once this payment is settled (K25, K35).

**A shared fare needs all of its payments.** Nobody is charged before every share is on hold
([below](#when-a-payment-waits-4395)), and then each share is still a payment of its own. Once one of them has ended, the others are not held or charged for the fare any more, and are
not asked for their permission. The same when it was taken and came back: refunded in full, lost in a dispute, or
both together. Their payment says `share_ended`, without saying whose it was. A share that is only waiting, was
paid, or was withdrawn before it was sent is in nobody's way (K26, K28). What was taken before another share ended
stays taken, and it takes a refund.

**While nobody knows how another share ended, nothing more is taken for the fare, and nothing is let go.** The
other payment was sent, its permission has ended, and it has no outcome yet. Or it was taken, its payer asked for all of
it back, and the refund is not on record yet (reviewer's point of 2026-12-19). Then the rest get no hold, no capture
and no new permission (`share_unsettled`), their holds count as good, and an operator can't end them. If the other
payment stands after all, because it was captured or the processor refused the refund, they go on. If it is cancelled
or the money went back, `share_ended` applies from then on (K27, K37). Asking for a part back stops nobody.

**The review says which fares are dead, and whose doing it was.** `ended_fares` are the ones whose payment the
reader ended, `share_ended_fares` the ones somebody else ended. With another fare left, the review can still be
approved. With none, the approval is refused: `payment_ended` if it was all the reader's own, and otherwise
`share_ended` (409), each with its own text on the screen (K22, K29).

**A permission that was never sent ended no payment.** After its withdrawal the payer can give it again for
the same booking and the same terms, and it is then held and paid once. If the carrier confirms other terms
by then, it is not offered, and the screen says that paying takes new fares (K23).

**A withdrawal releases the hold.** All four withdrawals end the permission of what was already sent
to the processor and ask for the release at once. If that fails, or a hold lands after the withdrawal,
the next one to see it releases it: the worker that placed it, the webhook, or the sweep (K7 to K10).
Two workers can do this at once: each uses its own key, the processor cancels once, and both read the
same result back. A failed release is tried again after 30 seconds, and then less often, at least once an hour.
Each payment has 15 seconds in a run, so one that never answers holds up no other (K9). The reason why one
was not released is logged, and `/healthz/schedulers` shows how many are left and since when.

**Four facts, each told by itself.**

| Fact | Where | Values |
| --- | --- | --- |
| The trip or the review | their own routes | as before; neither waits for a payment |
| The permission to charge | `withdrawn`, `payment_decision` | ended or not |
| The payment | `state`, `capture_pending` | pending until the processor says captured or canceled |
| The hold | `hold` | `held`, `releasing`, `released`, `none`, `unknown`. `released` only after the processor's `canceled` |

**What does not end the payment says so.** It goes ahead, and only the payer hears about it:

| Action | The answer carries |
| --- | --- |
| Take back the whole review | `payment: "capture_started"`, as since 4385 |
| Leave the review (`withdraw_attendance`, `decline_attendance`) | `payment: "pending"` or `"unknown"` |
| Replace the review | `previous_payment: "pending"` or `"unknown"`. The old payment stays in the payment history and is settled there |
| Cancel, archive or delete the trip, also by editing its status | Header `X-Trail-Payment: pending` or `unknown` for the person acting |
| Be removed from the trip | |

Every payer of such a payment gets a notice in the app, the person acting too, because an older app does
not read the header. It stays there whatever happens to the push. Everyone but the person acting also gets
the push. The hourly limit on trip pushes does not hold it back, quiet hours do. Both open
`/trip-payments/<trip>`, a screen that needs neither the trip nor a place on it. An older app opens the trip.

Each payer gets it once. The payment keeps that its payer was told (`payer_told_at`), and the push goes out
with the notice that was stored. If that fails, or the process stops after the trip ended, a repeated request
or the sweep tells whoever was missed, also when a place on the trip ended in some other way (K24). A payment
that was settled in the meantime is not called pending any more. A second payment has a notice of its own,
also within half an hour of the first one. Only an accepted place on the trip keeps the sweep quiet.

`unknown` means that the payments could not be read, and the person acting is told that rather than
nothing. The other payers cannot be named then, so nobody else is notified and the server logs it. Without
4395 the same holds for the other payers, and the person acting hears what 4385 can say about their own. No
wording says cancelled, refunded or released for a payment that is none of these.

## When a payment waits (4395)

Two rules, decided by the owner on 2026-12-19 and widened on 2026-12-22. The database checks both when a capture is claimed, under the lock of
the trip, and the review, the fare screen and the operators' list ask the same functions. A hold can be placed in
both cases. A hold that waits is shown as held, with what it waits for, and never as paid.

### A shared fare is charged once every share is on hold

A share is ready when its last report says that the whole amount is on hold, its permission stands, its trip, review
and terms have not ended, and no earlier payment is in its way. It is also ready when it was paid and did not go back
in full. Until every share is ready, a claim is refused with `share_waiting` (K31). Just before a claim the API reads
the others' payments at the processor again. One that cannot be read counts as not ready (K33).

**The charges still follow one another, so one can fail after another succeeded.** Then whoever paid is told that the
fare was not fully paid and that nothing was refunded. Their payment goes on the operators' list with `taken` and
`others_unpaid`, and stays there until the other share is paid or the money went back in full (K34). Nobody is
refunded automatically. While a capture of somebody else is still on its way, nothing of this is said.

**What ends the waiting:**

| | The others read | What happens |
| --- | --- | --- |
| Somebody withdraws while the others wait | `share_ended` | Nobody is charged. Each of the others gets a notice (K32) |
| Somebody loses their place on the trip | `not_now`, because that closes the whole review | Nobody is charged. Every hold of the fare goes on the operators' list as `over`. Once the one of the person who left is released, the others read `share_ended` and get the notice (K32) |
| A hold runs out at the processor | `share_ended` | Nobody is charged. Its payer reads that the hold ended and nothing was charged, the others that the fare can't go ahead (K33) |
| The time to pay passes | `expired` | Nobody is charged. Every payer with a hold is told (K33) |

In all four the fare takes new fares: a payment that ended is never charged again. **The other payers' holds are not
released by themselves.** The notice and the screen say that the hold may still be there. Each payer can withdraw, which
releases it, and it is on the operators' list as `over`. Otherwise it ends when the processor ends it.

**A hold that runs out is noticed without a webhook.** The sweep reads every payment without an outcome again, each at
most every half hour, 20 a minute in each API process. So it can take about half an hour until the others are told.
Nobody is charged in between: the reading before a claim finds it.

### The same activity is not charged twice

A charge waits while there is another payment for the same activity, from other fares, that was started and has no
outcome (`earlier_pending`), or that was taken and did not go back in full (`earlier_taken`). A partial refund is not
enough. Money lost in a dispute counts as gone back. The old payment is on the operators' list with `blocks_new_fare`
until it is settled, also after the fare that waited for it ran out (K12, K35, K36, K42). Approving, permitting and holding the new fare stay possible, so an old capture
does not block a new review, and the payer reads the reason before they give the permission. For a shared fare, one
payer's earlier payment keeps everybody waiting (K36).

**Anybody's payment on the same trip counts**, also after the review was replaced or somebody else became the payer
(K39). On another trip only the payer's own does. Several people pay for one activity only as shares of one fare: each
gives a permission for their own share and places a hold of their own, and nobody is charged before all of them did.

It does not matter from which review or quote the earlier payment is, nor whether its trip still exists: each
payment keeps its own note of what it is for (`activity`). A lock for each payer and activity makes two claims from two
trips wait for each other (K35). An earlier payment that is only held does not block: it can't be taken without a claim
of its own, and that claim asks the same question. Two fares of the same quote do not
block each other, because they were agreed to together, unless they are two stops with one occurrence.

**What counts as the same activity:**

| | By |
| --- | --- |
| A service at a stop | The issuer and the occurrence the reviewer entered (`booking_service.occurrence`), whenever it takes place |
| A ride | The provider, the mode, the two places, and times to leave that overlap or the same plan of the same trail. For another payer also at least one of the same people |

Names are compared without capitals and repeated spaces (K40). A moved activity keeps its occurrence and so its payment.
Another occurrence has to have another name. Publishing a visit is refused (`occurrence_ambiguous`) when its name differs
from the published one only in what is not compared.

Not by the booking reference. Until 2026-12-19 it was, and two bookings of one activity were both charged.

**Where that can be wrong:**

- The occurrence is a name that an administrator types. The same name on another date is a moved activity, by the
  owner's decision, so a second date under that name is not charged until the first is refunded in full.
- The same event under another issuer or reseller, or under a name that was corrected, is not
  recognised. It can be paid twice.
- Somebody who pays the same occurrence on purpose a second time, for another group or a further seat, has to have the
  first payment refunded. The same for two people on one trip who each buy a ticket of their own instead of sharing a fare.
- A ride that is moved in another plan, to a time that does not overlap, is not recognised.
- Two rides of one provider between the same places whose times to leave overlap count as one, also if they are two trains.
- A payment from before 4395 whose review was already deleted has no note of what it was for, so it blocks nothing.
- Buddy bookings are paid through another system and are not compared.

### Notices

| When | Title | Also a push |
| --- | --- | --- |
| The payer paid, and another share can't follow | "A shared Trail fare was not fully paid" | Yes |
| Their own hold ended at the processor | "Your Trail hold has ended" | Yes |
| Another share ended while theirs is held | "A shared Trail fare can't go ahead" | Yes |
| The time to pay a shared fare passed while theirs is held | "The time to pay a shared Trail fare is over" | Yes |
| An operator ended their payment, or a paused withdrawal went through later | "Your Trail payment was cancelled" | Yes |
| Their share could not be charged yet when it was put on hold, and now it can (K49) | "You can pay your Trail fare now" | Yes |

Each is sent once for each payment, by the sweep, up to 30 days after the time to pay. None names the other person or
says that money was refunded. Waiting is not a notice: the screens say it. The end of waiting is one.

### Scope

- **Trail payments, not Buddy bookings.** 4385 covers `trail_fare_*`: the fares, and the flights,
  stays, activities and transport booked at a Trail's stops. A Buddy booking is paid through
  `bookingPayments/checkout.ts`, which asks the processor to capture automatically: there is no
  separate capture for a withdrawal to race, and no mark. The same rule for those bookings is a
  separate change (decision 7).
- **One payment.** A review that replaces another asks for its own payment. Its withdrawal is
  about that one and is answered normally while the old payment is still being taken. The old
  payment stays protected at every door that names it (F24). Another booking on the same trip is
  not held back (F25).
- **Not withdrawals.** `share`, `withdraw_attendance` and `decline_attendance` still answer 200
  during a capture. They never say that a payment was withdrawn, and the payment stays pending
  (F26, K13).
- **Old API processes.** The database holds them to the rule, but their payment history can call
  a payment withdrawn while a capture can still land (F19, with the real older worker). None may
  run after the installation: [DRAIN.md](DRAIN.md).
- **API processes from between 4385 and 4395** keep their answers. They leave holds in place after a
  withdrawal, and the sweep of a newer process releases those (K10).
- **This API without 4385 or 4395** refuses to open, hold or capture a payment before the processor
  is asked (F29). Withdrawal, history, release and webhooks are let through
  (`capabilityRegistry.test.ts`).

## Reproduction

On the base revision's own code, tests and database, unchanged:

| Case | Answer to the payer | Then captured |
| --- | --- | --- |
| I7, fare permission | `{"withdrawn": true}` | 1200 |
| F8, review payment withdrawal | accepted, `payment_decision: withdraw_payment` | 1200 |

`suite.sh before` fails unless both still go wrong there. The current suite repeats it on
the old definitions for all four doors (N1).

The unapplied pair `proposals/trail_withdrawal_fence.sql` and `trail_review_withdrawal.sql`
closes those two cases and leaves three open (N2, each ending in 1200 captured): taking back
the whole review; a capture claimed under an earlier quote of the same request; and a release
that was asked for and not carried out. 4385 replaces the pair. Both files stay as they are,
as inputs to N2.

## What is tested

`src/test/db/trailWithdrawalFence.db.test.ts` (F, N, S), `trailPaidInterruptions.db.test.ts` (I) and,
for 4395, `trailPaymentCancellation.db.test.ts` (K).
Workers are separate processes with their own PostgreSQL sessions. Captures are counted from
the processor's file, not from what a worker says.

| Asked for | Cases |
| --- | --- |
| Two sessions, explicit synchronization | F1, F2, F8, F14: the capture is held before the claim or before the processor. F3, F15: both sessions wait on the same lock, in both orders, at every door. F16: a claim waiting behind a withdrawal is decided by its commit or rollback |
| I7 and F8 required | No longer `todo`. `suite.sh after` also fails if either is missing |
| Worker death before and after the provider reply | F4, F5, F17, F18, I1 to I4 |
| Processor outside the worker, kept across a restart | `helpers/persistentPaymentProcessor.ts`: every call is synced to a file before it is answered, and a restart rebuilds from the file and checks each recorded answer |
| Duplicate and reordered deliveries, replay | F18, the schedules, I2 |
| Retry after a restart | F17, F18 |
| Recovery when capturing again is no longer possible | F27: the review taken back, limits shared again, fares quoted again; ended by the carrier or by the processor |
| A capture that fails while its worker lives on | F32: the processor refuses it, or takes it and neither its answer nor the next read arrives |
| A cancel that reaches the processor after the capture | F33: the payer's row says captured, and the carrier's credit returns the money |
| A payment is offered only while it can be taken | F31, F27, and S1 compares the offer with the claim's answer |
| Scope | F20, F24, F25, F26 |
| Old dispatchers | F21, F22 and the schedules with a worker that sends no purpose; those, F19 and I5 in CI with the base revision's real worker |
| Generated schedules | S1 on the candidate. S2 on the old definitions: seed 4385, path `4:0:0:0`, shrunk to *capture held before the processor; fare withdrawal*. That schedule is saved and replayed in both |
| Installation, rollback, drain | F7, F9 to F13, F28 and K16 (the preflight's own SQL), F29, `roundtrip.sh`, `roundtrip-4395.sh` |
| Roles | F23, K15, and the migrations' own checks of every grant |
| Cancelling a capture that never arrives, or arrives late | K1, K5, K6 |
| Lost replies, timeouts, a processor that does not answer | K2, K3 |
| Duplicate submissions, from two workers at once and later | K4 |
| Delayed webhooks | K6, K8, K17 |
| Late holds, stale workers, two workers on one release | K7 to K10 |
| A processor that cannot be read, and what is offered meanwhile | K18 |
| An earlier quote of the same request | K11: it blocks both payment answers of the review, and not the new quote's own permission |
| A replaced review, and no second charge | K12: the new fare is approved and held, and charged only after the old payment went back in full |
| A shared fare with three payers | K31: nobody is charged with one or two held, also if the database is asked directly. Then each once, asked one by one or at once |
| A payer who leaves while others wait, or after all are held | K32: by a withdrawal, and by losing their place |
| A hold that runs out | K33: noticed by the sweep without a webhook, by the reading before a charge, and by the time to pay. One that can't be read stops the charge |
| One charge fails after another succeeded | K34: told once, on the operators' list, through a partial refund and until a full one |
| An earlier payment for the same activity | K35: cancelled, on another trip, on a trip that was deleted, two claims at once on two trips, rides with times that overlap and that do not, and a ride that one person paid for alone and that another is then asked for, both ways round. Another activity never waits |
| Both rules together | K36: one of three has an earlier payment, so nobody is charged until it went back in full |
| Leaving, and a whole withdrawal with two payments | K13, K14 |
| A payment whose creation was never answered | K6: created again under the same key, then cancelled |
| A processor that never answers about one payment | K9: the others are released in the same run |
| A payment that can't be taken any more, without a withdrawal | K19: the trip, the review, the payer's place or the time ended. No capture after the time, and the operator can end it |
| The same fares approved again after the withdrawal | K20: refused with the reason, and new fares work |
| A payer with two fares, one of them ended | K22: the review names that one, and the other is approved, held and paid |
| A permission withdrawn before it was sent, and given again | K23: held and paid once. One that was sent does not come back |
| A notice that could not be stored, or a process that stopped before it | K24: told once, whoever does it and however often |
| Withdrawn or cancelled during a capture that then lands, or never does | K25: called pending until it is settled, no word of new fares before that, and one payment in the end |
| A fare that two people share, one payment ended | K26: the other is not held or charged, reads why, and can let the hold go. An operator sees it and can end it |
| The same, while nobody knows how the one payment ends | K27: no hold, capture or permission for the other, and nobody can end that good hold. It goes on if the one is taken, and is over if not |
| The same, after the one payment was taken and came back | K28: refunded in full, lost in a dispute, or partly both. A partial refund, an open dispute and one that was won change nothing |
| The same, after the payer asked for all of it back | K37: a part back changes nothing. While the answer is missing, no capture for the other, whose hold stays good and cannot be ended. It is over once the refund is on record, and goes on if the processor refuses it |
| The review when somebody else let a fare go | K29: the fares are named, an approval is taken while another fare is left, and refused with its own reason when none is |
| The carrier confirms other terms, releases the booking, or does not answer | K30: no button that the claim would refuse, for each of the six. An operator can end the hold, and no longer once the carrier is back at the old terms. One payer's own end time says nothing about another payer's hold |
| How old the carrier's last answer is | K38: on the operators' list. Reading the list or an answer that did not come changes nothing, the same answer again makes it new |
| A withdrawal of a payment that was taken | K46, and F4, F8, F17, F21, F32, S1 and K17 expect the refusal at that door |
| A refund that was lost before or after the processor heard of it, refused, or asked for during a dispute | K47, K48: counted at the processor, with two sweeps at once |
| The end of waiting is told once, and only to whoever waited | K49: for the other's hold, and for an earlier payment that came back |
| The carrier's answer to a hold and to a charge | K50 |
| 4395 stays while a refund may never have been sent | K51, with the preflight |
| A refund whose case was closed is not sent again. One that went through is still booked, one that failed is a case again, and no case is closed while a refund may still be sent | K52 |
| Money returned by hand: recorded once, in part or in full, never more than is left, never while a refund has no outcome, and not refunded again. Against a refund and another entry at the same time | K53. Also that 4395 comes off only when nothing has to go back, and goes on again without losing an entry. While it is off, nothing is refunded where an operator settled something or the processor returned money by itself |
| A wrong entry is corrected, and what waited waits again | K54 |
| The processor returns the same money after all | K55 |
| A new fare for the activity after everything went back by hand | K56 |
| A credit after the case was closed, or after money was recorded: held until the operator answers, for all, a part or nothing | K57 |
| No case is closed while a refund is being sent. One that the processor takes up or refuses afterwards is a case again | K58 |
| Opening the page is enough to hold a credit that needs an operator, and to stop the deletion of the account | K58b |
| Two operators at once, and a case that changed since the list was read | K59 |
| A payment that left the list is found again, and money that was sent is recorded although the processor returned it first | K60 |
| An open dispute, and money that the bank took: nothing is sent or closed meanwhile, and what the bank returned is not owed | K61, K63 |
| One refund that stands for another one is owed once, and is no returned money | K62 |
| Money that went back by hand is not spent any more | K64 |
| A corrected entry, and a refund that the processor took back, without any request for a refund. A payer whose account is being deleted | K65 |
| Each credit is answered by itself. What a case said that it sends is owed until it is on record, and nobody else sends it as well | K66 |
| What went back for something else never makes a refund disappear, and nothing goes back twice: a promise beside a refund, money without a name, amounts that the carrier changed, the processor taking a refund back, a dispute | K67 |
| Every state of a refund against every way in which money goes back, 4,082 combinations: never more is owed than was credited, and nothing leaves the list while money is owed | K68 |
| The same with an operator who really closes the case: 8 states, 4 other credits, 5 amounts that they say they send, and 7 things that can happen after it | K68b |
| What can happen before the carrier states a credit, 7 ways, each with and without money that the processor returned by itself: only a credit for which all of that is accounted for can be taken at once | K68c |
| Several payments are locked in the order of their ids, as an account deletion locks them | K69 |
| The processor refunds a whole amount or nothing. A refund made on its own website stays what it is while another one is asked for, accepted and done | K70 |
| An answer about money that the processor returned by itself stays valid after a refund is refused late | K70b |
| The carrier changes an amount after a part was sent: both sides are a question, and nothing is sent or taken until somebody answers | K71 |
| A credit that does not fit into what is left is put before an operator, and is owed as far as something is left | K72 |
| A credit that comes after a case promised money can be that money. Never both are asked for | K73 |
| A refund that the processor made by itself and took back is a case each time | K74 |
| A released credit that the carrier does not state any more goes back by hand | K75 |
| The processor's message says which refund it took back. Without it the amount does, and where two are as much the list says that it is a guess | K76, K91 |
| One transfer for two refunds is recorded for each of them, also when the money has left or the bank has not decided, and unless all of it was for one | K77, K94 |
| A refund that an entry ended only in part is a case, so that somebody can say that they send the rest | K78 |
| What another case promised for a refund is not settled by calling that refund the same as another one | K79 |
| The carrier changes a credit that was asked for already | K80 |
| What is recorded while a case is being closed counts as recorded after it | K81 |
| The operators' list only works out what has to be settled where something can be, and leaves nothing out | K82, K68 |
| Once a credit had to wait for an operator, the next one waits as well, also when it would fit by itself | K83 |
| What was said about money that the processor returned by itself ends when the processor takes that money back | K84 |
| A refund that was given up and went through after all is counted as that refund once its message comes, also where somebody had spoken about that money | K85 |
| A refund that went through, but whose answer is lost, is not counted twice: the payer can take the rest | K86 |
| The carrier credits a second time before the payer took the first credit: both are owed, and wait for an operator. Other money, the same money, and one that was taken before | K87 |
| A credit is money of its own: what is sent for it is not what the case had promised. A case that is closed again does not promise what the payer could take | K88, K88b |
| What was said about money that the processor returned ends when that money is taken back. As much after that is asked about again | K89 |
| Money that the processor returned and took back stays a case, whatever else was refunded or sent since, for each amount by itself | K90 |
| A refund without an answer is looked for at the processor before it is sent again: found, not there, and not to be read | K92 |
| What is worked out for one payment is expected to be one row, and is not compiled | K95 |
| How much of a promise a later credit can be | K96 |
| What was said about money that the processor returned is compared with its report, not with a clock | K97 |
| The payer is offered only what the carrier states now, also when that is a refund that was asked for before | K98 |
| When a credit becomes a question, its time is that moment, so that what a case had promised before can still be for it | K99 |
| What another case still has to send for a later credit is not asked for a second time as the rest of a promise | K100 |
| A credit that the payer could take is a question once their bank took money, also for the deletion of their account | K101 |
| A refund that the processor has and nobody here asked for is never taken for another one, whatever its report leaves out | K102 |
| Two refunds that were lost and as much money from the website: none is sent, and both are asked about | K103 |
| A refund that was taken back without a report of it keeps its time, so that what somebody said about it stands | K104 |
| Money that came back while a refund is looked for is on record before anything is decided, for the sweep and for the payer | K105 |
| A server that does not look for a refund before it sends it again gets no answer while money is unexplained | K106 |
| What a case promised for a refund that went through stays a question of its own | K107 |
| A credit is not kept from its payer because of a promise for another refund, and what was said about returned money does not grow | K108 |
| A credit that its payer never asked for is owed until it went back, also beside other money, and nobody has to do anything about it | K109 |
| No administrator settles a payment of their own. Another one can, and they can still ask to cancel it | K110 |
| A refund that the processor does not have ends or is sent for reasons of its own, whatever happens to another one of the same payment | K111 |
| Nobody can say that a refund is the same money as one that is still being asked for, so the same money does not go back by hand and through the processor | K112 |
| A credit that its payer leaves alone goes back by itself after a day, also one that nobody ever read. Each payment is looked at once a day, by one server only | K113 to K115 |
| Its payer asks for it at that moment, or the server dies while the refund is under way: one refund in the end | K116, K117 |
| What does not go by itself: what an operator has to say something about, beside another refund without an end, while the payer's bank decides or after it took money, and with a second credit. What an operator called money of its own goes a day after that | K118 to K122 |
| An operator takes a credit over, and then neither its payer nor the server gets it. What cannot be taken over, and everybody at the same moment | K123 to K125 |
| What is still there after a week is tried once more, and then it is on the list. When that week begins, and when it does not run | K126, K127 |
| The account of its payer is gone, or its deletion has begun | K128 |
| A person's payments are found by that person's id | K129 |
| The processor refuses such a refund for good, or does not answer for hours | K130 |
| Only the server can call this. It comes off without a trace, and before 4395 | K131, K132 |
| Two credits that an operator called the same money, when one of them is taken over or was there for a week | K133 |
| What somebody asked for does not wait for a carrier that does not answer | K134 |
| The same steps in generated orders, with a server that dies, a bank that decides and a carrier that cannot be read: never more goes back than was charged, and never twice for one credit | K135 |
| What could not be recorded is not taken over, and the answer says how much can be sent | K136 |
| Once a case took a credit over, no other case can answer for it or say that it sends the money. When that ends | K137 |
| The answer of a take-over says whether the carrier states that credit now, with its amount of now, and since when the same case has it. A carrier that cannot be read | K138 |
| What was taken over counts as if it had left: two credits that do not both fit into the charge, in every order, also at the same moment. In the end all of the charge has gone back and nothing more | K139 |
| A case says in one way at a time what it sends: by taking a credit over, or by closing with an amount. Both count for everything else of that payment until they are on record | K140 |
| A credit that a case has is never there for its payer. When an entry about it was wrong and the case has it again, what somebody else said about it before or meanwhile does not count | K141 |
| Its payer asked for it, and their account is gone before the refund has ended: it goes back once and is booked, or an operator is asked when the processor refuses it or takes it back. The same as with an account that stays | K142 |
| The test harness itself | K21: a message to a worker that was just killed is reported as a lost worker, and nothing else is |
| Withdrawals from before 4395, and during its installation | K16 |
| Generated cancellations | K17: seed 4395. Nobody is told canceled or released and then charged or held, and the payer alone can settle every payment |
| Old implementation still wrong | N1, N2, S2 |

A schedule run fails if fewer than one in five schedules actually asks for a withdrawal
while a capture is unresolved, so it cannot pass by missing the window. Whether a capture is
unresolved is worked out from what the schedule did and from the recorded outcomes, and the
database's own answer is compared with that.

K113 and later are in `trailCreditReturn.db.test.ts`, which installs the proposal in its own copy first. `src/test/trailCreditReturn.test.ts` covers what the server does around it without a database: the order in which the processor and the carrier are read, a carrier that never answers,
a database without the proposal, what the lists and the search say, and who may take a credit over. `rentBuddyPaymentLedgerBinding.test.ts` (LB8) covers the account of a payer whose profile is gone.

In the app, `AdminTrailPayments.component.test.tsx` covers the support screen: why a payment is listed, each request
once although it is pressed twice, an answer that was lost, finding a payment again, what a case sends by hand, money recorded as returned, the answer about each credit, one transfer for several refunds, money that is recorded again after its entry was corrected,
what goes back by itself and when, and taking such a credit over.

`src/test/trailPaymentNotice.test.ts` and `tripsExpansion.test.ts` cover what the trip and review
routes say about a payment, who is notified and how that is stored, who may use the operator's routes and
what the access log keeps, and the sweep's clock.

In the app, `TrailFarePayments.component.test.tsx` and `WholeTrailReviews.component.test.tsx`
cover what the payer reads: a started payment, a withdrawal refused because of it at each
button, any other refusal, each reason why a held payment is not offered, a release that met a
payment already taken, a request to cancel and each answer to it, and the hold apart from the
payment. `TripLifecycleCard.component.test.tsx` covers a trip that ends while a payment is open, and
`tripPayments.component.test.tsx` the screen that the notice opens.

Deliberate faults, 108 in 4395, 46 in the server code, five in the screens and one in the test harness,
were each caught by at least one of these tests. That was before K46 to K59. For what these cover, and the
rules next to it, another 80 were tried in 4395, nine in the server code and four in the support screen: 89 were caught, and four
change nothing that can be observed, because another check always comes first or gives the same answer. For K60 to K66, and what
changed next to them, another 118 were tried in 4395 and 3 in the server code. Three of these change nothing that can be observed, for the same reason. Of the others,
29 went unnoticed at first. K64b and K66m to K66t were written for them, and all 118 are caught now. Writing them also showed that there was no true answer for money
that the carrier states a third time (K66p). For K67 to K69, and what changed next to them, another 149 were tried
in 4395 and 3 in the server code. Three of these change nothing that can be observed. Of the others, 31 went unnoticed at first, or only failed for another reason. K66u, K66v, K67o to K67z, a part of K67m
and a stricter K69 were written for them, and all but those three are caught now. Writing them also showed three mistakes in 4395 itself: K67w, and two in K67x. A fourth, a credit that was not held after the processor had returned money by itself (K66w), was found in no such way: K68 begins with credits that are held already. K68c looks at what gets there. For K70 to K82, and what changed next to them,
206 were tried in 4395, many of them again because the functions around them had changed. Two of these change nothing that can be observed. Twelve went unnoticed at first, and one had been written wrongly. K83 to K86, and additions to K67m, K70b, K73, K77 and K78, were
written for them, and all but those two are caught now. None of them showed a mistake in 4395.
For K87 to K112, and everything that changed with them, 336 were tried: 313 in the functions of 4395, one in its installation and 22 in the server code, many of them again because the code around them had changed. Three change nothing about the
money, because another check gives the same answer. Of the others, 48 went unnoticed at first, or only failed for another reason. K108 and K111 were written for them, and additions to K53e, K67m, K92, K99, K101, K102, K104 and others, and all but those
three are caught now. One more without a fault runs with them and has to stay green. K53e takes 4395 off and compares the text of its functions, so it fails for any fault in one of them, that one too: what only K53e notices there does not count.
Writing K111 showed one mistake in 4395: the same money could go back by hand and through the processor (K112).
For K113 to K142, and what the automatic return changed around them, 247 were tried: 183 in the proposal and 64 in the server code. 197 were noticed at once. Twelve change nothing that can be observed, because another rule always decides first.
For one more, a promise that is void and is not looked at before a credit goes back by itself, no order was found in which it matters. The other 37 went unnoticed at first, and one of them made the suite wait for ever. Additions to K115, K118, K120, K122, K124, K126, K129, K133, K137, K139 and K140, and to
`trailCreditReturn.test.ts`, were written for them, and all 37 are caught now. None of them showed a mistake in the proposal or in the server code.

## Run it

CI runs all of it: workflow **Capture and withdrawal** (`rc-capture-withdrawal.yml`). By hand,
on a throwaway local server whose database `portava_local` was built with
`LOCAL_DB_TO=4385 bash scripts/local-db/up.sh`. `cancel_before` is a copy of `fence_after` with the
migrations from 4386 up to 4395 installed, as the workflow does it:

```sh
bash docs/qualification/rc-capture-withdrawal/roundtrip.sh postgresql://postgres@127.0.0.1:54329 evidence
bash docs/qualification/rc-capture-withdrawal/roundtrip-4395.sh postgresql://postgres@127.0.0.1:54329 evidence cancel_before
bash docs/qualification/rc-capture-withdrawal/suite.sh after artifacts/api-server postgresql://postgres@127.0.0.1:54329/cancel_after evidence
```

`TRAIL_SCHEDULE_SEED` and `TRAIL_SCHEDULE_RUNS` search elsewhere.

The whole Trail path with two payers, from the review to a funded departure, runs only against a
PostgreSQL server, in CI's step "Concurrency proofs" or by hand:

```sh
TRIPS_RACE_DATABASE_URL=postgresql://postgres@127.0.0.1:54329/postgres bash artifacts/api-server/scripts/local-db/run-race-tests.sh
```

## Rolling out and back

[DRAIN.md](DRAIN.md), with the read-only [preflight.sql](preflight.sql). The rollback restores
both definitions and their grants exactly. `roundtrip.sh` compares the whole schema with one
that never had 4385, and the kept column is the only difference. `roundtrip-4395.sh` does the same
for 4395, which leaves twenty-six columns and the table of money returned by hand.

**4395 comes off before 4385, and the database enforces it.** 4385's rollback refuses while 4395 is
installed, 4395 refuses to install without 4385, and 4395's own rollback refuses while a payment
whose permission ended has no outcome on record, while a withdrawal is paused, and while a payment that was taken
still has to be settled (K43): refund it in full, or close its case. It also refuses while 4403 is installed, whose
check before an account deletion calls a function of 4395: 4403 comes off before 4395. The preflight says the same.

The rehearsal checks that 4411 requires 4403 and blocks removal of either 4403 or 4395.
It calls both deletion checks after the refused rollbacks, then removes 4411 and compares the
entire schema with the snapshot taken just before installing it. After removing 4403, 4395
and 4385, it reinstalls all four in reverse order and calls both checks again. These calls
use an empty account. The held payment cases run separately in the deletion suite.

It refuses as well while money of a payment still has to go back, also when its case was closed: a credit that an operator left to the payer, one that waits for an
answer, or an amount that a case said it sends. Without the list nobody would see it. The preflight names each of these payments.
The same for a credit that the payer saw and never asked for. That one is not on the list: the preflight and the rollback name the credit, and its payer has to take it first (K53e).
And while a refund has no end on record, however recently it was asked for: one that was never answered would not be sent again, and if one that the processor accepted
failed, nobody would see that the money still has to go back (K51). Let the sweep finish. One that the processor accepted: look at it there first. If it is still pending there, wait: it has no end yet, and sending events again changes nothing. If it has ended there, have the processor send that event again.

If such a credit is on record all the same when 4395 is installed again, and its payer took a newer one meanwhile, the older one waits for an operator: nobody can say any more whether it is the same money.

**What sends credits back by itself comes off before 4395** (`trailCreditReturnRollbackProposal.sql`). Nothing refuses the other order yet. The sweep looks at nothing then, but the functions and triggers stay behind. The checks for 4395's rollback and for the preflight
are in `trailCreditReturnRollbackOrderProposal.sql`, for whoever gives it a number. Let it send first what is on its way: without it a credit goes back only if its payer asks for it, and 4395 cannot come off while one is owed.
Have the cases that took a credit over say first what became of the money. Afterwards nobody sees whose it is, and another case can answer for it. The rollback names such payments as a warning and goes on, so that it can always be taken off.

It does not refuse because money was returned by hand: that is settled. It warns, and keeps the entries. While 4395 is off nothing
reads them. So that the same money does not go back twice, the rollback always leaves a guard, `refuse_refund_after_operator`, also when no payment needs it: on a payment with an entry
or a closed case, and on one of which the processor returned money that nobody asked for here, no refund can be asked for until 4395 is back, and the payer's request ends with an error. The trip's budget counts the money as spent again
meanwhile. Installed again, 4395 removes the guard and counts the entries.

**Money that the processor returned by itself is covered by that guard too**, as far as it is on record: a booked refund that belongs to no request, or a last report that shows more than the booked refunds and the open requests explain.
The payer's request ends with an error then, until 4395 is back, and is a question for an operator after that. What the processor returned and has not reported yet cannot be seen by anything, and the same money could go back twice.
**So no process that offers, sends or sweeps refunds may run while 4395 is off.**

After a restore from a backup, what operators recorded and closed since that backup is missing, and so is what the processor accepted since. A refund that was closed since then would be sent again, and the same money could go back twice.
What has to be copied, and in which order, is in the rule "Money returned by hand". **That rule is not in this repository yet**, and copying only the entries is not enough. It has to go in together with "After restoring a backup" in `DRAIN.md`.
A payment that was allowed before the backup and taken after it is there, but as one that was never started and without its link to the processor. So the whole rows of `trail_fare_instructions` and `trail_fare_credit_requests` have to be compared, not a list of columns.
Until it is there, start no process that offers, sends or sweeps refunds on a restored database.

## Decisions

The owner's, 1 to 7 of 2026-12-18 and the last two of 2026-12-19. The rule over all of them: nobody is told that a payment is cancelled
while it can still be captured. Trip, review, payment and hold are each reported by themselves.

| | Decision | Where |
| --- | --- | --- |
| 1 | A capture that was claimed and never sent: the payer can ask to cancel it and an operator can resolve it, without the carrier. It is confirmed only when the capture can no longer happen, and is pending until then | K1 to K6 |
| 2 | Taking back the whole review during a capture: the limits go at once, and the answer says that the payment is not resolved | F14, K14, the review screen |
| 3 | A replaced review: the old capture does not block the new one. The old payment is followed by itself, and there is no second charge: see B | K12 |
| 4 | An earlier quote of the same request: its open capture blocks `withdraw_payment` and `decline_payment`. The new quote's own fare permission can be withdrawn | F24, K11 |
| 5 | A withdrawal releases the hold by itself, also one that lands late. The screen keeps the withdrawal and the release apart | K7 to K10 |
| 6 | Leaving, cancelling or replacing goes ahead, and says that the payment is pending and may still go through | K13, `trailPaymentNotice.test.ts` |
| 7 | The same rule for Buddy bookings on a trip with a Trail, as a separate change | Not in this one |
| A | A shared fare is charged only once everybody's share is on hold. If a charge then fails after another succeeded, the other payers are told, and an operator has it until it is settled | K31 to K34 |
| B | The same activity, new fares: the new charge waits until the old payment is settled, and if that one was taken, until it is refunded in full. Choosing, approving and holding the new fare stay possible. "Same activity" goes by the occurrence, not by the booking reference | K12, K35, K36 |

### Open questions for the owner

- **Who may close a payment that the processor refused to create, and on what proof?** Nobody can today. It
  holds no money, and it stays pending. This has to be settled before a real processor is connected.
- **What if the carrier takes a credit back that is on record already?** There is no answer for that. It stays owed, and keeps an account from being deleted, until somebody sends the money
  by hand all the same. The payer may have read that they can take it. Whether an operator may say that nothing has to go back is not for the code to decide.
- **Is a day the right time before a credit goes back by itself?** The owner decided that it goes back, on 23 December 2026, and not when. A day lets the payer
  take it first, and lets a second credit or a dispute come up. A look once a day and a week until an operator is asked were chosen the same way.
- **Should a plain hold be released by itself when its trip or review ends without a withdrawal?** Today only
  an operator can have it released. The same for the holds on a shared fare that can't go ahead any more: their
  payers are told, and each can release their own by withdrawing.

## Before production

None of this has been done. No real processor is connected, and the code refuses to run Trail
payments on any other than the synthetic one.

1. The same cases against a real processor's test environment, above all: is a cancelled payment
   final there, and is a capture that arrives after it refused?
2. Its real timeouts, and what it answers to a cancellation that meets a capture on its way.
3. Its webhooks late, repeated and out of order.
4. The screens and the push notification on a physical iPhone and Android phone.

## Known limits

- 4385's header names two ways out and does not say when the first one closes, nor the third way
  that 4395 adds. The table above is right. The file is pinned by its hash, so the comment stays.
- A hold that a worker from before 4385 claims twice counts as a capture. That errs towards
  "pending". The payer can ask to cancel it.
- A payment that ended by a withdrawal is not charged again: a payment belongs to one booking and
  one payer. To pay after all, the booking has to be quoted as a new one.
- After the carrier confirmed another end time to one payer and then went back, that payer's share only counts as ready
  once they look at their fares again. The others wait until then (K30).
- The sweep asks for every payment of the last month whether its payer has to hear something, each minute in each API
  process. That is meant for the numbers of a launch. With many thousand payments a month it needs an index of its own.
- The operators' list goes through every payment that was ever taken, fifty at a time (`trail_fare_payment_window`, T72 to T74): a page can be empty and still have
  a next one, and the app goes on to it by itself. What has to be settled is only worked out where a refund, a credit, a return or an unpaid share exists (K82). With many thousand
  paid fares the app asks for many pages before it shows the next open case. Then the list needs a mark of its own, or a job that keeps it.
- Whoever has two credits of the carrier waiting before the first was taken gets neither until an operator answers (K87). The payer's screen does not say why.
- A refund that the processor has, that nobody here asked for and that its report does not show holds every refund of that payment that has no answer, until its message came (K102).
- With 4395 alone there is no way for an operator to settle a credit that its payer can take. If the carrier cannot be read any more, its payer is not offered it either: it stops the deletion of the account and
  the removal of 4395. So `trailCreditReturnProposal.sql` has to be installed before deletion is turned on.
- The carrier's service states only its newest credit. If it credits twice before anybody looks, the first of the two is never found. The look is once a day.
- The daily look goes through every payment of which money is left, however old. That is meant for the numbers of a launch: one API process looks at 28,800 payments a day, and with more of them each one waits longer.
- A carrier that does not answer holds up the daily looks: up to 15 seconds for each payment, four at a time and twenty in a run. What somebody asked for is sent before that (K134).
- If the carrier states money that went back already once more under a new name, nothing here can tell it from a second credit. It does not go back by itself, but the payer can take it, and an operator can send it.
- An operator who sends money and then says something else about it than what they did, for example that it is the same as another credit, can make more go back than was charged. The same if they send it without a word here.
- Of two credits that the carrier stated one after the other, it may still state both somewhere else. After a take-over with `stated` false or null, only the carrier can say how much the payer gets in all.
- A refund that somebody makes on the processor's own site is known here once its report comes. What an operator sends by hand just before that can be more than what is left. It is on record as such afterwards. So look at the payment on the processor's page before you send money by hand.
- The payer's page does not say that a credit goes back by itself, nor why a credit is not offered any more after an operator took it over.
- Where the processor takes back as much as two refunds are, only its message says which one it was. Until then it is asked about, and the one of ours counts as taken back (`guess`).
- What the carrier says is asked when somebody reviews the fares. Until then, the payment history and the
  operators' list go by its last answer. The list says when that was (`carrier_answered_at`, to the minute, K38). If it
  was not asked since, that is when the permission was given. The claim asks again by itself.
- A payment whose creation the processor refuses for good, each time it is repeated, can't be cancelled
  by anybody. It stays pending and listed until the processor says something about it. See the open questions.
- A plain hold on a trip or review that ended, which nobody withdrew, is not released by itself and nobody
  is told about it. The operator's list has it, and an operator can have it released. See the open questions.
- The screen for such payments opens from the notice. There is no other way to it in the app once the
  trip is gone.
- The sweep runs in every API process, one batch of 20 a minute in each.
- 4385 and 4395 pin the definitions they replace. A later migration that changes the same two
  functions has to be rolled back first.
- The certification after an apply re-runs the final checks of earlier migrations. 4395 makes two of them
  untrue as written: 2973 (40 of its helpers may not be called by the API's role) and 4385 (it extends two
  pinned definitions). `migrationSqlBlocks.ts` declares both, pinned to 4395's name and sha256. If 4395 gets
  another number, change it there, in `v2MigrationContracts.ts`, `v2SchemaCapability.ts`, the rollback script,
  the tests and DRAIN.md. Measured on the whole chain, 845 final checks: 4395 adds no failure.
