# Lost disputes and payout receipts

Roadmap 78, the dispute part. Two pull requests:

| | Branch | From | State |
|---|---|---|---|
| First | `claude/rc-dispute-receipts` ([portava/portava.app#844](https://github.com/portava/portava.app/pull/844)) | `e124fac18`, merged up to `94468d113` | Merged into the release as `33b3b78be` |
| Follow-up | `claude/rc-refund-answers` | `5f6e8fa85` | Integrated at `f835828f8` with the Stripe retry cutoff added in `67dac604d` |

Between the two, the release added migration 4386, a command for administrators to state an outcome (since replaced by [reconcile-payout](../../../artifacts/api-server/src/scripts/reconcile-payout.md), migration 4394) and one new rule: **a payout whose answer is unknown is never sent again**, by any worker, at any time. Where the first pull request said something else, this page now says what the release does.

Synthetic people and throwaway PostgreSQL databases only. Nothing here was deployed, and no real charge, message or shared database was touched. Payments are in test mode by constraint (`livemode = false`), and the Buddy gates stay as they were.

## Read first: this payout worker and the one in PR 827 must not share a database

[portava/portava.app#827](https://github.com/portava/portava.app/pull/827) (open, against `main`) adds migration 4082 and its own record of when a payout was first asked for: `first_dispatch_attempted_at`. The release keeps it in `failure_code = 'no_answer_recorded'`, with `updated_at` as the time. Neither worker reads the other's:

| State | What happens |
|---|---|
| The release worker asked, and no answer came | 4082 answers `first`, so its worker sends the payout again |
| 4082's worker asked, and no answer came | The row has no mark. The release worker reads it as never sent: it can send it, and a refund or a hold can cross it |
| Both marks on one row | Each 4082 claim moves `updated_at`, so the 23 hours before an administrator can settle the payout start again. Since 4394 such a claim is refused |

Task 6's [proposal F](../migration-crosswalk-dec18/proposals/f-one-payout-clock.sql) (not applied, and not to be given a number) lets each mark set the other. Its own text names three cases it leaves open, and `payout-clock-check.sql` beside it shows each one. The unsafe one: the release worker clears its mark because it sent nothing, 4082's worker then sends the same payout, and F writes no mark for it. The release worker reads that payout as never sent, so a refund or a hold can cross money that has left.

Until somebody decides whose clock counts, only one of the two workers may send. `first_dispatch_attempted_at` is the better clock, because nothing can move it back. For rows that carry both, the earlier time should win.

## Before this ships

1. Drain every older payout worker and apply 4386 and 4394, as [reconcile-payout](../../../artifacts/api-server/src/scripts/reconcile-payout.md) describes. Older workers send an unanswered payout again.
2. Stop every API process from before the follow-up before the first new one sends a refund. An older process asks for a refund without writing that it did, so a newer one cannot see it and may close a refund the older one's request made. **Old and new processes must not both send refunds.**
3. Run the report below. Look up every `payout_outcome_unknown` at the provider, by the payout's id in the request's metadata. Have the provider send its event again, or settle it with reconcile-payout.
4. Look up every refund the older workers closed as `refused`. They also closed some that may have been made (see the first table). The report cannot tell those apart:

```sql
SELECT id, booking_payment_id, idempotency_key, amount_minor, currency, updated_at
  FROM public.rent_buddy_payment_refunds WHERE state = 'refused' ORDER BY updated_at;
```

## What the follow-up fixes

"Before" is the release at `5f6e8fa85`. The refund rule is now: **only the call that first sent a refund may close it as refused, and only while nobody has asked since.** Everything else leaves it open, and its charge out of every payout.

| Case | Before | Now |
|---|---|---|
| Stripe answers the first payout request with an empty or unreadable success, a redirect, or a timeout (408) | Read as a refusal. The payout is recorded as failed and its charges are let go, although Stripe may have made it. | No answer: `payout_outcome_unknown`, with the charges kept in it. |
| Stripe's answer is a redirect | `fetch` follows it, and the page it leads to is taken for the answer. A 307 sends the request again. | It is not followed. |
| A refund's answer is lost, and asking again is refused, for example for the API key | The refund is closed as `refused`. The Buddy can be paid for a charge that was refunded. | It stays open and the payout waits. The answer says `unresolved: refund_outcome_unknown`. |
| A refund is made, and reading the charge again afterwards is refused | The same, on the very first asking. | The same: it stays open. |
| A refund is refused for one worker while another worker's request for it is taken, or is on its way | The same. | It stays open. Each call writes its own stamp on the row before it sends, so the first one sees that it was not alone. |
| The second worker's success is recorded, and then the first worker is refused | The recorded refund is closed as `refused`. | The success stands, and both are told of it. |
| The provider's event says a refund succeeded or failed, and the answer to the request is written after it | The older answer replaces it. The refund stays `pending`, and its charge is never paid out. | A final state is not written over. The refund carries the time Stripe said it (when it was made, or when it was looked up), so an event sent meanwhile is not taken for an old one, and one from before the look-up is. |
| A refund that Stripe reports as failed is found by asking again | The answer is "Refund issued". | 422 `refund_failed`. The next request is a new refund. |
| A refund nobody has sent must not be sent any more, for example because its charge was lost in a dispute | Only the call that recorded it closes it. | Whoever finds it out closes it, so it does not hold the payout. Asking again opens it. |
| A call stops after a repeat of it has already made the refund | "Nothing was refunded." | It answers from the refund's row as it is now. |
| A worker looks, waits while the refund is refused, its charge is paid out and the refund is opened again, and then goes on | It sends the refund. The traveller is refunded and the Buddy is paid. | Its claim no longer matches. It looks again and stops. |

The report now counts the age of an unsent or unanswered refund from when it was recorded. Asking again writes `updated_at`, and the rescue sweep asks every few minutes.

**What this costs.** A refund that Stripe refuses only on a later asking stays open until the provider's event, or a person, settles it. A refusal of the only request still closes it, so ordinary refusals block nothing. A double press on a refund that Stripe refuses counts as two askings, so it usually stays open too. Nothing is held by a first request that is turned away before it is sent (a rate limit, a missing key, payments switched off): the refund goes back to unsent. One exception: when the charge cannot be read before the refund is sent, the refund stays open until the next asking is answered, although nothing was sent. The adapter gives the same answer for that and for a lost refund.

## What the first pull request fixed

"Base" is `e124fac18`, before either pull request.

| Case | What the base does | Now |
|---|---|---|
| A dispute is lost while the payout is on its way, and `paid` arrives second | The journal refuses the payout, nothing is recorded, and the event is retried until the provider gives up. The row says `in_transit` for good. | The row says `paid`, and since 4386 the journal books it: a payout that has arrived may take the Buddy below zero. If booking is interrupted, it is named `payout_paid_not_booked` and any later delivery or run books it. |
| The provider says `paid`, then `failed` (Stripe does this when a bank sends money back) | The charges are let go, but the journal still says the Buddy was paid. Their next payout is refused by the journal. | The booking is reversed once, then the charges are let go. |
| `failed` is handled by a second worker while the first is still booking `paid` | The booking stays, for a payout that failed. | The first worker sees it and reverses its own booking. |
| The worker stops after recording a failed payout, before letting its charges go | Every later delivery is `stale`. The charges are never paid out. | The next delivery, or running the payout again, lets them go. |
| A second report about a failed payout arrives after its charges were planned again | The charges are taken out of the new payout, and could be paid a third time. | Only charges still in the failed payout are let go. |
| The answer to a payout request was lost, and it is run again more than a day later | The provider may have forgotten the request. It pays twice, or refuses, and the refusal is recorded as the outcome. | It is never asked again. The result is `outcome_unknown`, until the provider's event or reconcile-payout settles it. |
| Asked a second time, the request is refused or declined | The payout is recorded as failed and its charges are let go, although the first request may have paid. | There is no second request. |
| The first request is turned away before it is taken: a rate limit, or a market that is off | The mark stays, so the charges can be neither refunded nor held back. | The mark is taken back. |
| Finance reverses a payout's booking by hand | Nobody looks, and the next report can book the same money back twice. | A reversed posting does not count, and one whose reversal was reversed does. If the two postings do not cancel out, the payout is named and left to a person. |
| `paid` arrives after the payout was recorded failed and its charges were planned again | The old row turns `paid` beside the new payout. | Refused and kept as an unprocessed event, for a person to reconcile. |

Stripe's own pages for the two provider facts used here: [payouts](https://docs.stripe.com/api/payouts/object) ("Some payouts that fail might initially show as `paid`, then change to `failed`") and [idempotent requests](https://docs.stripe.com/api/idempotent_requests) (keys can be removed once they are at least 24 hours old).

## Which record is authoritative

| Question | Authoritative | Not evidence of it |
|---|---|---|
| Did the service happen, or did the carrier confirm? | The booking row (`rent_buddy_bookings`), or `trail_fare_bookings` with the carrier's receipt. A dispute, a loss and a payout change neither. | The payment's state |
| What was taken from the payer? | `amount_captured_minor` and `amount_refunded_minor` on the payment, and the journal's `capture` and `refund` entries | The booking's `payment_status`, which is a projection |
| What did the issuer decide? | Buddy: `disputes.<ref>.accepted` (4344). Trail: the closed rows of `trail_fare_disputes` (4320). | The payment's state alone. `payment_webhook_events` holds ids and outcomes, not content. |
| Was the loss booked? | One `chargeback` transaction: `rabpay:<payment>:dispute:<ref>:lost`, or the fare's key in scope `trail_fare`, and no reversal of it | `reversed` on the payment |
| Was the payout asked for? | `requested` or later. A `planned` row with `no_answer_recorded` was asked for at `updated_at`, and nobody knows the answer. | A `planned` row alone |
| Did the payout arrive? | The provider's signed event, kept in the payout's `last_snapshot` with its `payout_ref`, or an admin's recorded look-up in `resolution` (4386) | `requested` |
| Was the payout booked? | `rabpayout:<payout>:paid`, with no `rabpayout:<payout>:returned` and no reversal that still stands | `paid` on the payout row |
| What is somebody owed? | The sum of their journal entries in that currency. `payment_account_balances` must equal it. | An earnings estimate |

## The history of a loss after a confirmed service

Ana pays USD 44.00: 40.00 service and 4.00 tax. Commission is 4.00, so 36.00 is the Buddy's.

| Step | Buddy payable | Booking | Payment | Payout |
|---|---|---|---|---|
| Captured | +36.00 | confirmed | `succeeded` | |
| Completed, dispute window over, planned | 36.00 | completed | `succeeded` | `planned` |
| Payout paid | −36.00 → 0 | completed | `succeeded` | `paid` |
| Dispute opened | 0 | completed | `disputed` | `paid` |
| Dispute lost | −44.00 → −44.00 | completed | `reversed` | `paid` |

If the loss is booked first, the Buddy stands at −8.00, and the payout then takes them to −44.00. Both orders end in the same books (P7). 3822 lets only a chargeback take a payee below zero, and 4386 adds one exception: the exact payout that the row says has arrived. What the Buddy owes is taken from later payouts.

For a trail fare the loss debits the payer's receivable instead, and no payee is involved. The instruction, the booking and the carrier's record stay as they were, row for row (`trailPaidReconciliation` D4).

## What is proven, and where

Proven on a local computer only. No hosted run of this branch has finished.

`rabPayoutReceipts.db.test.ts` runs each step in a separate worker process and kills it inside a step. `rabLostDisputeReconciliation.db.test.ts` runs on its own copy of the database. Amounts are read from the journal, because the fake provider reports disputes without moving a balance.

| Asked for | Cases |
|---|---|
| Duplicate and out-of-order callbacks | P1, P4, P6, P7, P8, P9, P13, L1 |
| Lost acknowledgement after commit | P9 (loss), P2 (payout event), P10 (payout request) |
| A second worker beside an open payout request | P17 |
| A refund whose outcome is unknown blocks the payout | A8 (answer lost, then refused), A9 (refused beside a request that was taken), A10 (refused after the other's success was recorded) |
| Simultaneous reconciliation | P12 (eight deliveries beside two payout runs), P14 (`paid` against `failed`) and D4 (a trail loss heard twice), each held at a lock until the workers are inside together; L1 (deliveries in separate processes while two replays keep running) |
| Restart during payout | P2, P3, P5, P10, P11, P15 |
| Money posted once, balanced per currency | L1 (USD, EUR, JPY), L2, P16, and every case above by reading the journal |
| Unresolved when evidence is missing | P10, P11, P13, A8, A9, L3, L4 (with a refund asked for again a moment ago) |
| Rollback on populated data, and refusals | L5, L6, E6, E5 |

A1 to D1 are in `rabRefundPayoutClaims.db.test.ts`, with a separate worker process for each caller. The unreadable answers (a 200 with nothing in it, a 200 that is not an object, a redirect, a 408 in two forms) run through the real Stripe adapter over a stubbed transport, in `rentBuddyPaymentSlice.test.ts` and `stripeConnectProvider.test.ts`. The other interleavings of refund callers are in `rentBuddyPaymentSlice.test.ts`, where the clock stands still, so every caller writes in the same millisecond. The redirects go through the real `fetch` to a server on the same computer.

## Results

All of these are local runs, on synthetic data. Each database suite ran on its own clone of a PostgreSQL 17 database with every migration replayed. From `artifacts/api-server`:

```bash
LOCAL_DB_URL=<throwaway database> node --import tsx/esm --test src/test/db/<suite>.db.test.ts
node --import tsx/esm --test src/test/<suite>.test.ts
```

### The follow-up

The same tests, first over the service code and the report of `5f6e8fa85` and then over this change:

| Suite | Before | Now |
|---|---|---|
| `stripeConnectProvider` | 4 of 45 fail: the unreadable answers, the redirect, the refund's time, and the charge that cannot be read after a refund | 45 pass |
| `rentBuddyPaymentSlice` | 23 of 241 fail: five unreadable payout answers, and 18 refund cases | 241 pass |
| `rabRefundPayoutClaims` (database) | 3 of 17 fail: A8, A9 and A10 | 17 pass |
| `rabLostDisputeReconciliation` (database) | 1 of 6 fails: L4, where the report leaves out a refund that was asked for again a moment ago | 6 pass |

One existing expectation changed. In `rentBuddyPaymentSlice`, "a refund left refused before the Buddy was paid is not sent after it" compared the whole refund row before and after. It now leaves out `updatedAt`, because such a refund is opened, looked at and closed again, and each of those writes its stamp. Everything else in the row is still compared.

Three of the failures before say little. "A caller that looked before the payout left" fails there because the older code does not read the stamp that the test's claim is checked against; A9 and A10 show that race on PostgreSQL. "A refund that was turned away, and whose charge is lost in a dispute since" and "two refunds that nobody has sent" guard against a dead end that a first version of this change had: the older code leaves such a refund `pending`, and the next refusal closes it.

A separate review also ran the refund code under a scheduler that decides which caller goes next: every order of two callers for the pairs of provider answers it tried (about 190,000), and about 80,000 random runs with lost writes, stopped workers, late events and clocks an hour apart. None sent a refund twice, sent a refund and a payout for one charge, or closed a refund that had been made. Those scripts are not in the repository. After the last fix, another 32,000 random runs and 9,156 of the orders gave the same result.

These pass with the change, and were not run without it: `rabPayoutReceipts` 31, `rabPaymentDisputeEvidence` 9, `rabPaymentDisputeRecovery` 10, `buddyReviewedRefund` 9, `paidDayViews` 11, `trailPaidReconciliation` 8, `trailFareDisputes` 6, `trailFareChargebackRecovery` 11 and `trailFareRollbackReceipt` 4 on the database, and 68 further unit suites for payments and Buddy bookings.

Not run here: `rentBuddyAddonApprovalBoundary`, `rentBuddyApplicationSelfApproval`, `rentBuddyPackageReviewBoundary`, `rentBuddyProfileSelfVerification` and `check:write-path-columns`. They need the hosted CI database and refuse any other.

### The first pull request, as it was at `a94001f9f`

The release has changed some of these cases since. The same suites and fixtures also ran over the service code and rollback scripts of `6b60c992b`, which has none of this work, and of `f65e455f8`, which has the first part of it.

| Suite | `6b60c992b` | `f65e455f8` | `a94001f9f` |
|---|---|---|---|
| `rabPayoutReceipts` (new) | 18 of 27 fail: P2 to P8, P10, P11 (three), P12, P13, P14, P15 (two) and P16 (two) | 4 fail: P11 (two), P16 (two) | 27 pass |
| `rabLostDisputeReconciliation` (new) | L5 and L6 fail: the rollbacks refuse nothing | L5 and L6 fail: the older scripts also refuse over a loss reversed by hand or owed by an erased account, and nothing could clear that | 6 pass |
| `rabPaymentDisputeEvidence` | E6 fails | 9 pass | 9 pass |
| `rentBuddyPaymentSlice` | 14 of 208 fail | 10 fail | 208 pass, and the 3 that came with the last merge |
| `rentBuddyPaymentLedgerBinding` | 1 of 13 fails | 1 fails | 13 pass |

| Suite | `a94001f9f` |
|---|---|
| `trailPaidReconciliation`, `paidDayViews` | 8 and 11 pass. Their new cases, D4 and E5, record what already held and test the proposal, so they pass on the old code too. |
| `rabPaymentDisputeRecovery`, `trailFareChargebackRecovery`, `trailFareRollbackReceipt`, `trailFareDisputes` | 10, 11, 4 and 6 pass |
| `rabRefundPayoutClaims` | 14 pass |
| `rentBuddyDepositZero`, `rentBuddyPaymentRoutes`, `trailFundingSnapshot`, `fakePaymentProvider`, `fakePaymentProviderWebhooks` | 13, 15, 56, 56 and 23 pass |
| `eventFailedReads` | 216 pass. Two earlier runs on an overloaded computer lost a local HTTP connection in one case. |

## Unresolved results

`artifacts/api-server/sql/rab-dispute-payout-reconciliation.sql` is read only and is run by the database owner. It prints three results, and its header explains each name:

1. what is unresolved about disputes, payouts, Buddy refunds and events, with the record, the provider's reference and the amount
2. what is only waiting or to be looked up: open disputes, and events that matched nothing
3. the journal per currency and account type, entries beside stored balances

`POST /admin/rent-a-buddy/payouts/execute` answers with an `unresolved` field when it knows something is open: `payout_outcome_unknown`, `payout_paid_not_booked` or `payout_not_settled`. Running an ended payout again finishes what can be finished and sends nothing.

### Refund retry window

An uncertain refund stays pending with `unresolved: refund_outcome_unknown`. The report names it after an hour measured from creation, even if someone has just retried it. Its charge stays out of payouts. The provider's signed event can settle it.

[Stripe API v1](https://docs.stripe.com/api/idempotent_requests) may remove a key once it is at least 24 hours old. A reused key can then start a new operation. For a Buddy refund already marked pending without a provider reference, the release uses a conservative 23-hour window from when the refund was first sent (`first_sent_at`, migration 4392; the creation time for one sent before that). A retry never restarts that clock. This is the release's safety margin, not a provider setting.

At or after the cutoff, or with an invalid or backwards clock, the Stripe adapter can still find a matching receipt by the original request key. If none is visible it returns an unresolved result without sending another refund. A late or incomplete lookup is not evidence of refusal.

Only a refund that carries this request's key in its Stripe metadata (`portava_refund_request`) closes the row, by its event or by a lookup. One made by hand in the dashboard carries none: its event moves the charge's totals and leaves the row open, so the row can look unsent although the traveller has the money. Do not refund again, and do not issue a replacement under a different key. A Finance operator settles it with [reconcile-refund](../../../artifacts/api-server/src/scripts/reconcile-refund.md), and names the hand-made refund with `--reference`. A fresh request that was definitively refused before sending can still be reconsidered under the existing eligibility checks.

Local simulator coverage includes the exact cutoff, 72 hours, clock reversal, invalid time, a lookup crossing the cutoff, late recovery of a real simulated receipt and a retry at hour 22 followed by one at hour 23. No live credentials or provider calls were used.

## Rollback

**The follow-up.** It has no migration, so it goes back by reverting its merge. That brings back every "Before" in its table. First run the report, and settle `refund_outcome_unknown` and `refund_not_sent`: the earlier worker can close one as refused although it was made, and then pay the Buddy for that charge. As on the way in, the two versions must not both send refunds.

**4394** and then **4386** have their own scripts and their own refusals, described with [reconcile-payout](../../../artifacts/api-server/src/scripts/reconcile-payout.md). They go back before the two below.

**4347**, then **4344**, each only if its previous worker must run again:

1. Run the report once, before the first script, and settle what it lists. It needs both migrations, so it stops working after the first script. An `event_not_processed` line whose payout or dispute is settled does not stand in the way.
2. For 4347, run `recoverTrailChargebacks.ts` until nothing is owed. That command reaches only the CI project today.
3. Run the script in `db/rollback`. It is one transaction, and can be run twice. Between the two, `SELECT * FROM public.rab_dispute_findings()` still lists the Buddy losses.
4. To come back, apply the same migration files again, both of them, then run the report.

| Script | Refuses, changing nothing | Runs, with a warning that counts them |
|---|---|---|
| 4344 | an accepted loss that was never booked; a held contradiction (since 4386) | a loss that was booked and then reversed |
| 4347 | a loss still owed, also by an erased account, and conflicting reports (both since 4386); a recorder that is neither 4347's nor 4320's | other held losses, and a loss that was booked and then reversed |
| Receipt proposal, both ways | any definition other than the two it knows | |

A loss owed by an erased account cannot be booked by the recovery, now or later. So one such loss blocks the rollback of 4347 for good, unless a person settles it outside these scripts.

## The receipt proposal

`rab_lost_dispute_receipt.sql` is still a proposal with no number. Codex assigns one; it has to come after 4344. It now says `returned_by_issuer` only when every loss is booked and nothing is open or contradicted. Otherwise the receipt keeps saying `issuer_dispute`. A chargeback that was reversed no longer counts.

## For the owner to decide

Decided by the owner on 2026-12-18, as 4386 has it:

- A dispute that is lost after the Buddy was paid comes out of that Buddy's later payouts. Their balance may go below zero.
- 23 hours after an unanswered payout request, any signed-in admin may record what the provider says became of it.

Built one way in the release, and not decided yet:

- Does the Buddy repay the whole disputed amount, or only their own share? The release takes the whole amount: 44.00 in the table above, of which 36.00 was theirs.
- How much is held back while a dispute is open? The release holds back the disputed amount and pays the rest of the month.

Still open:

1. **Who settles a held contradiction, or a loss owed by an erased account, and how.** The release refuses to roll 4344 or 4347 back while there is one, and no command settles either.
2. **Whose payout clock counts** when the release and PR 827 meet (see "Read first").
3. **What settles a refund whose outcome is unknown** when the provider's event never comes and asking again keeps being refused. Nothing records an answer for refunds today, and the payout for that charge waits. What it would take is a command of its own, for Finance only. It would take the refund's id, `made` or `not made`, the provider's refund reference (required for `made`), the amount and a reason. It would accept only a refund that is still open and that nobody has asked for since, keep who recorded it and when, and never call the provider. `made` would book the refund once, as the event does. `not made` would let the payout go. This is a description only. Nothing of it is built.

Separately, and not touched here: whether a trip may still depart on a fare whose charge was lost.

## For Codex

- **Census acknowledgement.** `check:census-freshness` is red for `census-trips.md` until Codex accepts `rabRefundPayoutClaims.db.test.ts` and `rabLostDisputeReconciliation.db.test.ts` as they are now.
- **Already red on the target branch**, with the same counts with and without this change: `check:citation-targets` (141 against a ceiling of 126), `check:citation-symbols` (33 against 29), `check:doc-citations` (12 anchors, none of them to a file changed here), `check:silent-supabase-writes` (a baseline entry for `routes/events.ts` that can now be lowered), and `typecheck:tests` (two withdrawal test files).
- **Trail disputes.** A dispute for an amount that does not fit its fare is refused and retried, and nothing is stored. A lost dispute cannot be booked once the payer's account is erased. Both need a migration to 4320 or 4347.
- **Trail refunds.** A refund can be sent after a loss is recorded, because the credit path (4285) does not look at disputes.

## Still to check outside this branch

- Every GitHub Actions run of this branch, the database job above all.
- Stripe test mode: a payout that goes `paid` then `failed`, and a dispute closed as lost on a connected account, through the real webhook endpoint.
- The report and both rollback scripts on a copy of the hosted database, as its owner.
- No device check is needed: no app screen changed.
