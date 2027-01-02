# Payment contract: outstanding amounts, superseded attempts and replacement payments

2026-12-22. Draft 34, replaces Drafts 1 to 33. (Draft 4 reported payments to the booking side; that is gone.) For Chat 01 (authorization and capture), Chat 02 (Finance) and Chat 05 (bookings).
Nothing here is numbered, installed, registered or reachable from a route. Trail migration 4395 is not touched by it.

Versions that belong together: Finance `cd8deb422`, Chat 01 `1d427ff67` with the later changes to its draft, its rollback and the joint
tests, and Chat 05 `a59ca8d9e`. The release branch has all of them since 2026-12-24, fitted to its own code for choosing a payment (see "On
the release branch"). The six drafts go in together or not at all.

## The owner's decisions of 2026-12-22, after those versions

In the owner's words, as they were given to Chat 01 on 2026-12-22:

> * Bank transfer: Count it as a refund once the transfer is confirmed, with a transaction reference and audit trail.
> * Later payment: Automatically reverse the earlier write-off up to the amount received. Preserve the original write-off history.
> * Double payments: Require explicit payment selection before issuing a refund. Show payment date, method, amount and remaining refundable balance.
> * Trail: Keep it disabled until its intended behavior and acceptance criteria are confirmed.
> * Tax: Keep live tax processing disabled until the provider is configured and validated. Never silently default to zero tax when calculation fails.
>
> Proceed with the first three. Keep Trail and live tax integration gated

On the same day the owner also decided: "Block administrators from refunding their own bookings". An administrator who is the traveller, the
group lead or the Buddy of a booking can neither refund it as an administrator nor repeat a refund of it that failed; another administrator can
(`claude/rc-booking-refund-choice`). As the traveller or the Buddy they keep the rights that everyone has.

And then, word for word: "Block administrators from all other decisions on their own bookings". The same people do not settle or give up a
refund, settle, hold, release or send a payout with a booking of theirs in it (among several, the others are sent), settle a dispute, write a debt off or take that back, or decide
about a review or its appeal. A Buddy never decides about their own debt or payout. The server answers 403 `own_booking` and changes nothing.
When it cannot be read whose booking it is, nobody decides. The database functions of 4392 to 4394 do not
check it themselves; the new Finance operations check it in the database as well.

What they settle of the open points (question numbers from Finance's contract):

| Point | Now |
| --- | --- |
| Question 7(a), a second payment repaid by transfer | Settled: it counts once confirmed |
| Question 7(b), a payment that took a lost one's place and was repaid by transfer | Not named by the owner. Finance reads it the same way, so the Buddy is not paid for it, and tells the owner so |
| Question 7, who takes the difference back from the Buddy | Open |
| Question 8, a write-off and a later payment | Settled: taken back in the same step |
| S112, delivered in full although the change was declined or expired | Open, not named |
| S116, a second payment of another amount | Open as to whether it may take the first one's place. That it can be refunded is not in question |

Who does what: the first two are Finance's rules, and the third is `claude/rc-booking-refund-choice`. Both sides use one rule for money that went
back outside the provider: `rab_all_outside(payment)`, Finance's own. It is what confirmed transfers brought, and what the traveller has twice because the refund was made after all. It is asked each time and its answer is not stored. The
installation of this part refuses to go in without that function. Nobody may call it directly, not even the server, so every function of this
part that leads to it and that the server may call runs with the rights of its owner. `rab_counted_payment` did not in the accepted version: the
server was refused there for a booking with a replaced payment. The joint tests run this with Finance's own functions, and the suite of this
part with the test stand-in.

An amount that was entered as paid outside before this, without a confirmation, is not turned into a confirmed one. It counts for nothing here until
Finance confirms it. A replacement that relied on such an amount does not hold then, and its payment stays out of payouts. The accepted draft counted
those amounts; under this decision that was a fault. No draft is installed in production, so there is no such replacement there.
Such entries have to be settled before this part is installed anywhere: `rab_replacement_undone` reads "not returned" as "the money is with us",
and for an old entry it only means that nothing proves the transfer.

## Who decides what

| Question | Decided by | Where |
| --- | --- | --- |
| Which price is agreed | Chat 05 | `rab_material_changes` |
| What is still to pay, or goes back | Chat 02 | `rab_finance_obligation(booking)`, **to be provided** |
| May exactly this amount be charged now | Chat 01 | `rab_supplement_due`, `rab_authorize_supplement`, `rab_clear_supplement_capture` |
| What a captured payment is | Chat 01, once, never changed | `capture_class` |
| What happens with a second capture | Chat 02 | `rab_finance_duplicate_decision(payment)`, **to be provided** |
| That a second capture replaced another | Chat 01, only from Chat 02's decision | `rab_payment_replacements` |
| Refunds, payout, settlement | Chat 02 | not here |

Chat 01 no longer calculates any outstanding amount. `rab_price_position` from Draft 1 is gone.

## What Chat 02 has to provide

`rab_finance_obligation(p_booking uuid) RETURNS jsonb`, or null when there is no answer:

| Key | Meaning |
| --- | --- |
| `obligation` | uuid of the stored obligation. It stays the same while nothing about it changes |
| `change` | the revision that decided the price last. A later change of other terms at the same price does not count |
| `service_minor` | still to pay, of the service price, without tax; 0 when nothing is |
| `refund_minor` | what goes back or is on its way back. It becomes 0 only when the money has arrived; until then nothing is charged |
| `currency` | |
| `counted` | the ids of all captured payments that the answer takes into account |
| `held` | a reason, when Finance cannot answer yet |

A charge is refused unless `counted` is exactly the set of captured payments on record. A time is not enough: a capture can be
stored and not yet visible while Finance reads.

`rab_finance_duplicate_decision(p_payment uuid) RETURNS jsonb`, or null while undecided: `decision` (uuid), `outcome`
(`returned` or `replacement`), and for a replacement `replaces` (the payment whose place it takes).

Finance's calculator is TypeScript today and stores nothing, so both need a table of Chat 02's. The tests use a stand-in
(`bookingFinanceStandIn.sql`) that returns what a test wrote down. **No test here shows that Finance's real answers fit.**

Three things in Chat 02's current code to settle:

1. `SupplementLink` is `payment_id` and `change_id` of `rab_payment_classes`, where `supplementary_charge_id` is not null.
2. Settled: a hold on two payments ends only by a recorded decision of Finance, never by a refund alone, also not by one that
   is recorded here. Chat 02 withdrew the proposal to derive the decision.
3. After a replacement, the replacement pays for the booking, and the payment it replaced counts for nothing.

## When an outstanding amount can be charged

All of it is checked when it is authorized, when the attempt is stored, and under the booking's lock directly before the
provider is told to confirm (the provider captures by itself after that).

- The revision is the last one that decided the price, and it was accepted, or it lowers a price this traveller accepted.
  A reduction with no accepted increase before it can never be charged, whatever Finance answers.
- Finance's obligation is for that revision, in the booking's currency, above zero, and not above the agreed price.
- The traveller authorized that obligation, that amount and that total with tax. The newest
  authorization of a revision counts. When Finance's answer, the counted payment or the tax changes, an attempt under the old
  figures is ended first and the traveller authorizes again. Old authorizations stay on record. One capture for each revision.
- No refund is owed or on its way (owner: the additional payment comes after the refund settles). 40 paid, 30, then 35: the 5 is
  refused with `refund_not_settled` until Finance's `refund_minor` is 0. A refund that fails keeps it refused.
- No other change is open, the booking can still be paid, and the original payment is settled.
- No earlier attempt can still be taken, and no second capture is undecided. One that Finance decided to return has to be gone.
- The first payment may have gone back in full after a lower price. What is to be paid then is Finance's to say.
- On a coordinated booking the rule below holds.

The payer gets the provider's client secret only from the confirmation, after that last check, when their bank asks for something.
Before it the secret is withheld, because a card form that holds it can take the money without asking here.

| 40 paid, 50 agreed and unpaid, then | Finance answers | Result |
| --- | --- | --- |
| 55 | 15 | 15 can be collected |
| 45 | 5 | 5 can be collected |
| 40 | 0 | `nothing_outstanding` |
| 35 | 5 goes back | `refund_with_finance`, no charge |

## A price that changed before the first payment

The first payment is then for the price agreed last, read from `rab_material_change_price_state` (`agreedServiceMinor` in the
payment service). The traveller has to name the new total; a page from before the change gets `quote_changed` and the new quote. An
attempt at the old price is ended. The database refuses the old price as well, for a server that does not know agreed prices.
It is an ordinary first payment (`original`), and Finance should find nothing outstanding after it.

What was fixed at acceptance keeps the old price: the reviewed total, the accepted terms and a payer's reservation. After a decided
change `rab_check_repriced_charge` therefore asks what the three installed rules ask (4232, 4317), with the agreed price in
place of the old one. Currency, recipient, tip, fees and the reservation's payer still have to match. Without a change the
installed rules decide, as before.

Directly before the provider is asked to take it, `rab_clear_first_capture` checks the first payment again under the booking's
lock: price, payer, booking, and other attempts. The payer gets the client secret only after that. The service does both only where
`clearFirstCapture` is wired in, so nothing changes before the installation. A price that goes down when the provider has already
been asked does not stop the capture: it stays the `original` payment, `revision_superseded_at_capture` is true, and what goes back
is Finance's to say.
The route has to pass the reader when these records are installed. Until then nothing changes.

**A booking without a reviewed total** (a rebooking) keeps no record of a price change: the change-request and add-on routes write
`total_usd`. `rab_first_price` gives the decided price, or else that figure. The check of a new attempt and the last check both compare
with it, and a write to `total_usd` ends an open attempt for another price. Not solved: there is no time of the change, so when the
payer's bank completes the old amount before the attempt is ended, `revision_superseded_at_capture` stays false. Finance has to
compare the amount with `total_usd` there.

**A booking that is no longer paid in the app** is not taken in the app: the traveller would owe the same in cash. A write to
`payment_mode` ends an open first attempt, and the last check answers `payment_not_in_app`. This is the second barrier. The first is
Codex's 4412, which stops the add-on route from changing the mode; install the two together. The bank can be faster here too.

The installation marks every open first attempt that no longer fits the price or the mode, so the sweep ends those from before.
Until they are ended, the rollback refuses where the price differs.

## Coordinated bookings and Trails

A central payer attested one amount for a coordinated booking (4232), for the booking's traveller. `rab_reserved_price_refusal` asks for the first
payment after a change, and for every extra one:

- The operation still stands, and the agreed price is not above the attested amount. 40 attested, 30 paid, then 35: the 5 can be paid.
- Above it the answer is `fresh_payer_approval_required`. The traveller has accepted the price and is the same person as the payer;
  what is missing is a new attestation, and there is no way to make one after the booking is accepted. **Whether the traveller's own
  acceptance is enough is an open decision of the owner.** Until then such an increase can be agreed and not paid,
  and **the service cannot start** (`booking_start_blocked`). A change back to the attested amount or less releases it. The increase
  should be refused before it is accepted; that is Chat 05's rule.
- On a Trail any other price than the attested one is refused with `trail_booking_price_changed`: the Trail counts a stop as paid only at the
  price of its plan (4305, 4318), with one payment of exactly that amount and nothing refunded. The Trail side has to decide that first.

Not covered here, and open:

- A price that is reduced after payment on a Trail is applied and refunded. The Trail then no longer counts the stop as paid, and
  going back to the attested price does not repair that: the extra payment is a second one (Chat 05 and the owner of Trails).
- A booking that is linked to a Trail only after it was paid at a changed price is not noticed (owner of Trails).
- The link of a Trail that has ended still refuses every other price. `rab_reserved_price_refusal` here and
  `rab_material_change_reserved_refusal` (Chat 05) have the same condition, and have to change together once the owner of Trails has decided.
- The attested amount is compared with the price without tax. With a real tax provider an extra payment could pass it by its tax. That has to be
  settled before one is connected.

**Conditions for the installation:** `productionPaymentDeps` has to set `clearFirstCapture` and `agreedServiceMinor`, and something has to
run `endSupersededAttempts` regularly. Until then a bank check that was handed out stays payable at the old price. Also, the review of a settlement still uses the price from acceptance (4317, 4406). After a changed price
it can refuse the right amount or return the wrong one. Chat 02 and Chat 05 have to settle that before any of this is installed.

## Superseded attempts

A new price marks every attempt that is still open (`provider_cancel_owed`). It is ended at the provider before another is
opened; when that cannot be confirmed, nothing else is opened. A capture that arrives all the same keeps its own row, amount
and provider reference. `revision_superseded_at_capture` in `rab_payment_classes` shows it, and further charges stop until
Finance has counted it.

An attempt is also ended when nothing is owed any more or Finance holds or withdraws its answer, by whoever asks next: showing the
amount, starting or confirming. While a change waits for its answer, or Finance has not counted a capture yet, it stays and waits.

Nobody has to come back for that. `endSupersededAttempts` asks for every open extra charge whether it may still be paid, and ends
those that may not, and every attempt whose end is owed. **The installation has to call it from the sweeper**, next to
`rab_material_change_expire_due`; until it has run, a booking with such an attempt cannot start. **Finance should call
`rab_supplement_recheck(booking)` in the transaction in which a refund becomes owed**: no price decision tells the payment side of
it, and a payer who is at their bank could still pay until the next sweep.

A clearance ends when the attempt is to be ended while the payer still has to act at their bank. A capture after that is
`unauthorized`. One that the provider was already working on keeps its clearance, and its outcome decides. The database knows only
the last state that the provider reported. When the payer had just finished and that report is still on its way, the capture
is `unauthorized` as well. That is on purpose: it is held for Finance, and never counted by mistake.

A payer who leaves during the bank check and comes back confirms again. After the last check they get the secret of the same bank check.

## What the booking side reads

Nothing is reported to it, and it stores no payment status. Chat 05's start rule reads `rab_finance_obligation` itself. After an
accepted increase the service can start only when Finance answers, for the last price decision, that nothing is outstanding.
So Finance has to answer again after every capture; until then a paid booking cannot start. It also refuses the start while an
attempt can still be taken, through `rab_attempt_may_still_be_taken`.

## Classes and replacements

| `capture_class` | Meaning | `payout_id` allowed here |
| --- | --- | --- |
| `original` | the booking's ordinary payment | yes, unless it was replaced |
| `supplementary` | a further charge that was cleared for capture | yes, unless it was replaced |
| `duplicate` | a second capture for something already paid | only with a recorded replacement |
| `unauthorized` | a further charge captured without clearance | no |

"Allowed" is an integrity rule, not a decision to pay out; that stays with Finance.

`rab_payment_payout_refusal(payment)`, also `payout_refusal` in `rab_payment_classes`, says why a payment cannot be in a payout, or
null. **Finance's planner has to leave out exactly that payment, by the name of the refusal.** Until
it does, it stops with 503 at that payment and plans nobody after it. The same rule is asked when a payout is about to be sent: one planned before the hold is refused with
`duplicate_capture_reconciliation_required` and stays planned. Recording what a payout that has left did pay is never refused.

`rab_record_replacement(payment)` records Finance's decision when both payments match (booking, amount, currency, recipient,
purpose), the replacement is whole, and all of the replaced payment went back by the provider's own total. A refund made by hand at
the provider counts, unless a refund recorded here did not succeed and is not closed: the total could still include that one. When Finance closes a failed refund (`rab_close_failed_refund`, 4393), what was only entered as paid outside the provider does not count, and neither does what it gave up. A transfer counts once Finance has confirmed it with its reference (owner, 2026-12-22), and so does what the traveller has twice, by the refund and by the transfer (owner, 2026-12-23). Both are in `rab_all_outside`. The class stays `duplicate`. A first payment that the payer got back through a dispute at their bank counts as returned as well, once Finance's decision names
it (owner, 2026-12-22). The dispute has to be recorded as lost, with no other report open or contradicting it, and what was lost
together with any refunds has to be at least the whole payment. Lost for a part only is not enough.

A row in `rab_payment_replacements` says that Finance approved this once. Whether it holds is asked anew each time: Finance's
current decision has to say the same, and the first payment has to be gone. When a dispute is reopened, Finance's decision ends
and does not come back by itself, also not when the dispute is lost again. A new decision for the same two payments holds on the
same row; `decision_id` stays that of the first one, and the later ones are in Finance's records.

The first payment has to stay gone, and in a chain every one before it. If a refund fails later or the bank reopens the dispute,
neither payment can be put into a payout and nothing more can be charged. If the first payment's money is back for good, Finance
decides `returned` for the second. Once that one is gone too, the first counts again. The record of the replacement stays.
**A first payment that had been paid out can be replaced as well**, when Finance decides so for that payment. What the Buddy owes for it
comes off the next payout. Four rules of Finance keep the Buddy from having both payments, or from owing a loss for good, and the installation asks for each. It stops with
`supplementary_capture_prerequisite_missing` where one is missing:
- `rab_write_off_debt` refuses (`payment_replaced`) to write off that debt while another payment for the same thing has money, and after a
  replacement until Finance has recorded that the second payment went back too (`rab_debt_is_repaid`).
- `rab_charge_position` holds what comes back when the dispute is won after the second payment has left (`rab_credit_waits`), until Finance
  has decided again.
- `rab_charge_with` takes off a write-off what another payment for the same thing brings in later (`rab_paid_by_another`).
- `rab_paid_for_the_same` still knows what a payment was taken for once it counts for nothing (`rab_payment_was_for`, `rab_payment_made_for`).
  So an agreed further charge does not stand in the way of a write-off.

Older versions of Finance's rules lack the third or the fourth rule and are refused. The check looks for the names and not for the rules. It was
tested with the SQL of Finance's `1dbd22547`; another version has to be tested again.
If Finance's part is ever taken back, this part has to go first.

The second payment has to be whole: nothing of it given back, on its way back, still owed back after a refund that failed, or paid to the
traveller outside the provider. Otherwise the answer is `replacement_not_whole`. A refund that Finance gave up with nothing paid does not count.

An `unauthorized` capture cannot become a replacement: it can only be returned.
Nor can a second capture under another authorization of the same change: it can only be refunded (`replacement_does_not_match`, or
`not_the_same_terms` where Finance names the booking's own payment).

**A third payment**, after the one in the first one's place went back too, takes the place of the second and not of the first
(`already_decided` or `replacement_already_recorded`). Where `returned` is on record for the second, the first needs `returned` as well.
This does not hold once a loss was written off for that booking: Finance refuses the third then (`loss_written_off`), and it is refunded.
The owner has decided question 8 in Finance's contract: approving a later payment takes the write-off back in the same step, up to what that
payment brings, and the write-off stays on record. That is Finance's to build. Until it is in, the refusal stands.

**Repaying a double payment** (owner, 2026-12-22): support names the payment (`claude/rc-booking-refund-choice`, on top of Finance's
`7ffbcfd6f`, not reviewed yet). It is shown the time, the method, the amount and what is left of each payment, and without a choice nothing is
refunded, also where only one payment can be refunded at that moment. The same request cannot be repeated for another payment. It says what was shown as left, and is refused when that is another sum now,
before it is recorded and again right before it is sent. A method that cannot be read is shown as not known.
A refund without a definite answer is kept on the device before it is sent, and until it is answered only that one can be asked about, under the
same key. A failed refund that nobody has decided about is shown with what was refunded on the other payments since, and has to have been seen
before another refund is made. Money entered as repaid another way is shown apart from what is confirmed. The second payment can be refunded so also after the first one was paid
out. Every other reason still gives back all payments. Until that is in, the second payment is refunded at Stripe and the fee is returned with
it. A bank transfer is for a refund that cannot reach the traveller, and counts only once it is confirmed.
For a refund made by hand at Stripe:
Tried on the simulator, before the payout by Finance and after it here: the fee goes back once, also when Stripe was not told to return it and
the Buddy had been paid. Before the payout nobody returns it then, and the Buddy is short of it.

`rab_payment_classes` gives Finance the references, amounts, provider states and refunds. It has no "resolved" column.

## Rollback

In reverse order of installation. The open-attempt rule underneath refuses to go first (`supplementary_capture_present`).

It refuses (`capture_records_in_use`) once there is an authorization, a replacement, a second capture named after
installation or a first payment that landed after its price was replaced, because that cannot be worked out again; and while an attempt
can still be taken that was cleared or whose price was replaced. To stop new charges then, revoke execute on `rab_authorize_supplement`,
`rab_clear_supplement_capture` and `rab_clear_first_capture`.

`revision_superseded_at_capture` compares with the time at which the capture was recorded here. The provider can have taken
the money shortly before that, and a price decided in between then counts as earlier.

## When the branches are merged

- **Finance:** a payout that is held is taken back and becomes `carried_forward`. Here it stays `planned`, and P15f in
  `bookingSupplementaryCapture.db.test.ts` expects that: change its expectation. Nothing is sent in either case.
- **Finance:** `rabDuplicateDecisionsProposal.sql` of `1dbd22547` goes in before this part. Older versions are refused.
- **Finance:** the planner has to know `duplicate_capture_reconciliation_required` by its name, and leave out that one payment only.
- **Chat 05:** its later version refuses a price above the attested amount, and any change of price on a Trail, before it is accepted.
  The tests of the payment rules set the reservation aside while such a price is accepted, so they hold with both versions.

## Evidence

Synthetic data, a disposable local PostgreSQL 17, a fake processor, separate server processes.

- `bookingSupplementaryCapture.db.test.ts`: 48 of 48. It covers the four amounts above, each also with an attempt already open;
  several unpaid revisions; a reduction during confirmation; late captures; double presses and repeated callbacks; a partial
  refund followed by a charge; replacements; attempts to reclassify; stale or wrong figures; killed servers and lost answers.
- Eleven guards that are new in Draft 13 were broken one at a time, and each was noticed. Those of Drafts 9 to 12 (thirty-five,
  fifteen, ten and ten) were broken on those versions and not again.
- Three rules that changed in Draft 14, four in Draft 16, nine in Draft 18, six in Draft 19, the two installation checks of Draft 20 and three parts of the rule of Draft 21, the two new installation checks of Draft 22, the two of Draft 24 and the four of Draft 26, were broken the same way, and each was noticed.
- With Finance's real functions of `1dbd22547` and the booking rules of `a59ca8d9e`, in a copy that is not on this branch: Finance's three
  suites 122, 58 and 4, all passed, the first one also with all six drafts loaded. `7ffbcfd6f` has the same SQL and gives the same.
- In the same copy `bookingPaymentDraftsTogether.db.test.ts`, 18 of 18 with all six drafts. It is on a branch of its own until the parts are
  joined. A dispute won before, while and after the second payment is paid out; losses written off, with and without a further charge, and the
  money coming back after that; three payments; the fee of a refund after the payout; and a second capture for the same change. Nothing is
  paid out twice. Tests for the write-off fail with Finance's older versions `0cb57138d`, `bacdedb4d` and `78a505d6a`.
- The quote-path and reservation bookings in the tests are written into the tables. They did not go through the quote routes.
- On this version also `bookingMaterialChangePolicy` 51 of 51, `bookingCaptureOutcomeProposal` 19 of 19, three other payment suites
  51 of 51, and the 23 unit test files that use the payment service. Typecheck clean, lint without errors.
- `check:schema-references` fails, as it should: `supplementary_charge_id` is in no numbered migration yet.
- `check:write-path-columns` did not run: it needs a hosted database.

Not covered: Finance's real functions in this suite (only in the copy above), a real payment provider, any hosted database, a route or a screen, and the registries
that a numbered migration needs (deletion coverage, hashes, drain).


## Combined rehearsal

The joint suite loads the Finance proposals in a disposable database. The isolated capture suite uses its stand-in. The test adapters remain in `src/test/db/fixtures/supplementStore.ts` and `src/test/db/fixtures/changeStore.ts`. The combined proposal preserves the coordinated booking price check and verifies that each clearance was saved. Replacing a previously paid out capture requires the Finance debt and dispute protections.

## On the release branch

Since 2026-12-24 the release branch has Finance's rules for confirmed transfers and for money that the traveller has twice, this part in its
latest form, and the joint tests with all of them.

The running server reads no transfers yet, because it is not given the adapter that would (`transfers` in `deps.ts`). Until the drafts are
installed it therefore never answers `already_has_money`. One rule applies at once: a refund that Finance closed and that the provider
reports as made after all counts like any other that was made.

Support's list of a booking's payments and the refund itself read the refunds the same way, confirmed transfers and Finance's decisions
included (`readRefunds`). So what is shown as left is what the refund compares with, also when a part of the money arrived twice.

For each payment the list also says what is known of the money that was repaid outside the provider (`paidOutsideMinor`): what Finance has
confirmed (`confirmedOutsideMinor`), what the traveller may have twice, because the refund went through after all and Finance has not looked
at it yet (`perhapsTwiceMinor`), and the rest, which was only entered. `alreadyHasMinor` is what the traveller has by bank transfer of
refunds that failed again. That is the figure that `already_has_money` asks for. The app's refund screen shows all of it, names that figure
in its question and sends it along, also when it asks again after an answer that was lost. Without the drafts nothing is confirmed, and
`confirmedOutsideMinor` and `alreadyHasMinor` are 0.

Run on a disposable local PostgreSQL 17 with the whole migration chain of the release and all drafts: `bookingPaymentDraftsTogether` 43,
`bookingFullReturn` 72, `bookingSupplementaryCapture` 51, `rabChangeFinance` 65, `rabDuplicateDecisions` 362 and
`rabFinanceRollbackProposals` 10, all passed.

So did the release's own suites on a database with all six drafts: the 17 about Buddy refunds, disputes and payouts, 754 tests, and
56 others that reach a table or a function which the drafts change, 1,411 tests. Six of them needed another set-up for that:
`rabSinglePayoutPath`, `rabCancelledBookingStop`, `rabRefundReconciliation`, `rabLossShare`, `bookingReferralProvenance` and
`bookingCaptureRehearsal`. They write a payment that checkout would not make, or take 4393 and 4394 back. They pass without the drafts,
with Finance's first alone, and with all six. `src/test/db/paymentDrafts.ts` looks at what is installed.

Three more suites hold the database to a list that can name a draft only once it is a migration. They pass without the drafts, and ask for
this when the drafts get their numbers:

- `postconditionAmendments`: `rab_replacement_refused(uuid)` is called inside the database only. The check of 2973 wants it among such
  functions (`src/scripts/lib/migrationSqlBlocks.ts`).
- `accountDeletionTableFates` and `bookingRecordsWithoutPersonProposal`: what a deletion does with the six columns that name a person.
  They are `decided_by` and `decline_pending_by` in `rab_material_changes`, `agreed_by` in `rab_material_change_steps`, `operator_id` in
  `rab_delivery_decisions` and in `rab_refund_covers`, and `payer_id` in `rab_supplementary_charges`.

To settle before the drafts are installed anywhere:

- Finance has no command yet to confirm a bank transfer, to take a confirmation back, to settle a refund that was made after all, to open a
  refund again, or to decide which of two payments stands in for the other. The functions are there (`confirmedTransfers.ts`,
  `duplicateResolution.ts`), and only tests call them. The runbook `reconcile-refund.md` names the first four under "Before the first use".
- The running server has to be given what reads those records (`transfers` and `duplicates` in `deps.ts`). So far only the tests have that
  (`src/test/db/fixtures/changeStore.ts`).
- An older server knows no transfers. When it plans a payment with money that the traveller has twice together with other bookings of the
  Buddy, the database refuses the whole payout, so the other bookings wait as well until the older server is gone.
- While a payment that counts again has a refund on its way, a further charge for the booking is refused for that time.
