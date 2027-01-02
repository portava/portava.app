# Installing and rolling back 4385 and 4395

## Release hold for shared payments (22 December)

**The hold stands. Only the owner lifts it.**

It was written about the 4395 with SHA-256 `9b66ba376a3b…` (19 December, `23f1a2a962`). Never install that one, or any other draft from before 24 December.
The file in this tree is its revision, `dfa4f749da37…` (24 December, `7a6a957ea5`). Step 6 has the whole checksum. The hold covers this one too, until the table below is done and the owner says yes.

The owner approved these rules for the revision. The revised file has all three, and `trailPaymentCancellation.db.test.ts` tests them in the cases named here:

- Block repeat payment for the same activity across the trip, including a replacement offered to another traveler. Permit a split only when each payer explicitly accepts their share of the same obligation. Continue to require every share to be held before capture. (K31, K39)
- Keep the payment identity across date changes. Give a separately agreed occurrence its own identity. Test case and whitespace changes as well as a reschedule. (K40)
- Pause withdrawal when another share is being charged or has been charged. Surface the case for reconciliation, keep it visible after fare expiry and prevent a fresh charge while it is unresolved. (K41, K42, K44)

| Asked for before a release | State on 27 December |
| --- | --- |
| Concurrent database tests | Passed for this checksum on one computer, on PostgreSQL 17: [results of 23 and 24 December](../claude-erasure-reconciliation/README.md#results-with-the-4395-that-counts-an-unclaimed-credit). |
| Rollback and reapply | Done for this checksum on one computer: 4411, 4403 and 4395 came off and went back on, with and without payments on record (same results). The steps of this page were [carried out too](#why-the-api-has-to-stop-and-why-not-at-once). |
| New SQL and function checksums | Partly. The API's register, the check after an installation and [verify-target.sql](../migration-crosswalk-dec18/verify-target.sql) know this file. The [83-file plan](../migration-crosswalk-dec18/dec21-plan.csv) still has the checksum of 19 December. The other 82 files are as planned. |
| New comparison with the target | Open. |
| Green CI on the revised commit | Open. One hosted run of this checksum is on record, of 24 December: the database job [passed its 6,353 tests on the full schema](../claude-erasure-reconciliation/README.md#results-for-the-three-steps-of-24-december) and then stopped at a test that builds a small database of its own. One unit test failed there too. Both were repaired after it. No complete green run is on record. |
| Backup restore and drain | Rehearsed with invented data only. Open for a real backup. |

**Look first which 4395 the target has.** This file refuses to install where one is on already (`payment cancellation is already installed`). A list of the production schema on the local branch `codex/stamps-local-production-snapshot-20261227` (`7bad28b036`, 27 December) has all 18 functions and all new columns of the draft at `874efd6442` (19 December, `4548f1d1db2d…`), and nothing that only later drafts added. Names do not prove the text, and nobody read production for this page. If that draft is there, it has to come off first with its own rollback, the one at `874efd6442`. The rollback in this tree refuses. That way was rehearsed on 27 December on throwaway databases: [the steps and the result](#if-the-target-has-the-draft-of-19-december). It still needs the owner's yes.

### Account deletion depends on the shared payment revision

Keep the revised 4395, 4403 and 4411 together. This tree has all three, and its 4403 is the unchanged one: the case below is held by 4411.
The rest of this section compared drafts of 22 December.
On a disposable PostgreSQL 17 database, the proposed 4395 at `a8f9ec57f`
with the previous 4403 reported an open case for a captured share after
the operator cancelled the other hold. The deletion check incorrectly
returned false for that payer (K45).

With the 4403 proposal from `41df61bf0`, the same synthetic case blocked
the captured payer's deletion claim, cleared the other payer after cancellation
and allowed the claim after operator closure. K16 and K43 passed on separate
local copies with the revised pair. Check for the 4403 dependency before
rolling back 4395. Rehearse removing 4403 first under its own drain rules,
then restoring it after 4395. Repeat on the combined candidate before rollout.

The combined rehearsal also includes 4411. Stop deletion workers and undo 4411 before 4403, then undo 4395. Restore 4395, 4403 and 4411 in that order. Earlier isolated results do not qualify this combination.

## Isolated rollback check for the proposed revision

This was an earlier draft of the revision, not the file in this tree. The numbers of columns below are of that day: the present rollback keeps [more](#rolling-back-4395).

On 22 December, a disposable PostgreSQL 17 rehearsal of 4395 at SHA-256 `514afd683e13ca7041ee4af65d1ac0a956be46a7225eb79273e43c607371ce77` reproduced all 25,709 catalog entries after rollback and reapplication.

Compared with rolling back the previous 4395 on the same starting schema, the proposed rollback retained five additional columns on `trail_fare_instructions` for case closure and withdrawal history. Their names are `case_closed_at`, `case_closed_by`, `case_closed_ref`, `withdrawal_requested_at` and `withdrawal_taken_back_at`. The column order, two new column comments and the description of `activity` also differed. Operators should expect these differences after an SQL rollback. The rehearsal did not verify restoration of hosted data or outstanding processor operations.

## Installation order

4395 extends 4385. It installs after it and comes off before it; the database
refuses any other order. 4385 needs the API drained first, in both directions. 4395 needs no drain
to install, and its rollback has [a list of its own](#rolling-back-4395) to clear. When both are
missing, the applier installs both in one run, so this page is followed once.

Migration 4385 cannot tell which payments have a capture on its way at the moment
it is installed: the version before it records a placed hold and a claimed capture
the same way. So nothing may be on its way. The migration and its rollback both
check this themselves and refuse if it is not so. This page is how to get there.

Nothing here has been run against a hosted database. No real processor is
configured today, and captures come only from a payer's own request (below).

## Why the API has to stop, and why not at once

| Process | Why |
| --- | --- |
| Every API process, on every instance | It is the only dispatcher. `POST /trips/:trip/plan/whole-trails/:request/fare-payments` claims and captures inside the request; there is no separate payment worker. It also serves the review, which is the other half of the race. |
| Scripts or consoles that call `trail_*` functions | Same reason. |

The same API is also the only way to settle an open payment: the capture, the release,
the payment history and the webhooks all go through it. So first stop what opens new
payments, settle what is open, and only then stop everything.

**No payout runs from step 1 until the new processes of step 7 serve.** The same API processes
plan and send the monthly payouts (`POST /admin/rent-a-buddy/payouts/plan` and `…/execute`). One
stopped in the middle leaves a payout whose answer is unknown.

**The applier installs every file that is missing, not only 4385.** 4395 is among
them. 4386 wants older payout
workers stopped first ([payout recovery](../../../artifacts/api-server/src/scripts/resolve-payout.md)).
4362 and 4387 have [a rollout of their own](../rc-notification-cutover/README.md#rollout).

At the installation itself everything must be stopped, the review included. A review
withdrawal that entered the old `trail_review_action_4097` before the installation
finishes with the old text, without the new check, and the migration cannot see it.
Payments does not have this gap: its claim and its withdrawal both pass through an inner
function that is looked up again at the moment it is called.

The API has no shutdown handler that waits for payment requests. Killing a process can
therefore leave a capture claimed, with or without the processor having received it.
That is what step 3 finds.

This order was carried out on a throwaway database with two API processes of this version and the local
processor, from the rollback of 4395 and 4385 to the installation of both and new payments
(`artifacts/api-server/src/test/db/trailDrainRehearsal.db.test.ts`, which reads the SQL of steps 1, 6 and 7 from here).
It read the flag each time, so the 15 seconds are from reading the code.

## Steps

1. **Open nothing new.** Refuse `authorize` and `place_hold` in `POST …/fare-payments`, and nothing else:
   capture, release, withdrawal, cancellation, refund, the payment history, the webhooks and the sweep go on.

   ```sh
   psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -c "INSERT INTO public.feature_flags (flag, enabled, description)
     VALUES ('disable_new_trail_payments', true, 'Drain: no new Trail payments') ON CONFLICT (flag) DO UPDATE SET enabled = true"
   ```

   No migration creates this row, and the admin screen can only change a row that is there. Without it nothing is
   stopped. The payer is told that new payments are paused and can try again later (503, `payments_paused`); a flag
   that cannot be read counts as set. Then **wait at least 15 seconds**: a process remembers the flag that long, and a
   hold that was sent before is not called back.

   Only processes that have `services/payments/newFarePaymentsStop.ts` ask for the flag. In front of an older one it
   takes something that can read the `action` in the body. If nothing can, replace every old process with a new
   one here instead. A new process refuses holds **and** captures while 4385 is missing,
   so payments then settle only by release or by the hold ending.
2. **Settle what is open**, one payment at a time. List them with

   ```sh
   psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -f docs/qualification/rc-capture-withdrawal/preflight.sql
   ```

   It only reads. It exits 3 and lists every payment without an outcome on record.
   Ask the processor about each one first:

   | What the processor says | What to do |
   | --- | --- |
   | Captured, canceled or expired | Deliver its webhook again, or open that payer's payment history. Either records it. |
   | Held, and everything the payer approved still stands | The payer captures it. The key is the same, so a capture that did arrive is not repeated. Or the next row. |
   | Held, for a fare that others share, and somebody else's share is not on hold | With 4395 it cannot be captured, and the other share cannot be placed now. It ends as in the next row, or with 4395 when its payer withdraws the permission in the app, which releases the hold. The app offers to ask for a cancellation only once a capture of it was started. |
   | Held, and the payer withdrew, anybody shared their limits again, the split was changed, the fares were quoted again, the review was replaced, or the deadline passed | It can no longer be captured. Either the carrier releases the booking and the payer asks for the release, which cancels it at the processor, or wait until the processor ends the hold and read that back. |
   | Opened, never held | No capture of it was ever claimed, but the check counts it. The carrier releases it as above. Or, only while old processes still serve and if the approval still stands, let `place_hold` through for this one payer, and it is one of the rows above. |
   | No such payment | It never reached the processor and is not listed. |

   **A hold that nobody has tried to capture is listed too**, because the old version
   cannot tell the two apart. Nothing here ends a hold without the payer, the carrier or
   the processor: a release by withdrawing, a payer's request to cancel, and the operator's list, come with 4395 and do not
   work before it. Do not write an observation by hand to get past the check.
3. **Stop everything.** Let requests in progress finish, then stop every API process. A
   capture waits on the processor, so allow for its timeout. Run the preflight again. If
   it does not say `ready`, start new processes, never old ones, and go back to step 2.
4. **Install** with everything stopped. It takes its lock at once or fails at once
   (`could not obtain lock`); then something is still running, so go back to step 3. Use the
   migration applier (`db:apply-migrations`): it also records the file and its hash in
   `schema_migration_ledger`. After a bare `psql` run the fence is there, but new processes
   keep refusing every hold and capture.
5. **Install 4395, before any process of the version that needs it starts.** With both files missing,
   the applier did this in step 4, right after 4385. If 4385 is already installed, start here: nothing
   has to stop, and processes that know 4385 keep serving while it is installed. It waits up to three
   seconds for its lock, and new payment requests wait behind it. If it does not get the lock it fails
   and has changed nothing: run the applier again at a quieter moment.
   A new process without 4395 holds and captures nothing, offers no request to cancel, releases
   nothing by itself, and tells the other payers of an ended trip nothing. It does still record a payer's
   permission (`authorize`). That reaches no processor, reserves nothing and is in nobody's way.
6. **Check the ledger rows, before any new process starts:**

   ```sh
   psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -Atc "SELECT filename, checksum FROM public.schema_migration_ledger WHERE filename IN ('4385_trail_capture_withdrawal_fence.sql','4395_trail_payment_cancellation.sql') ORDER BY 1"
   ```

   It prints `387c78fdb0b2aa787ebc26dc7ebdb8d71b10b0d8ed5f3693e8681601af707d8b` for 4385 and
   `dfa4f749da37ab70317ed44824b1930185dfe0280f94943422e6b17d59ee2de0` for the revised 4395 in this tree. The preflight
   does not read these rows. Without 4395's, go back to step 5. For 4385's, otherwise start nothing yet:
   - **Nothing is printed, and the preflight says `4385 is installed`.** It was installed without
     the applier, which now refuses it (`the withdrawal fence is already installed`). With
     everything still stopped, run the rollback scripts below, 4395's first if it is there, then
     step 4 again.
   - **Nothing is printed, and 4385 is not installed.** Step 4 failed. Read the applier's error.
   - **Another checksum.** Another version of the file was applied. Find out which one first.
7. **Start new processes only.** They refuse to claim until they have seen both rows, which
   they read at most every 30 seconds. Withdrawals, history, releases, refunds and webhooks
   are not held back by that.
   When they serve, let new payments in again. It takes up to 15 seconds here too:

   ```sh
   psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -c "DELETE FROM public.feature_flags WHERE flag = 'disable_new_trail_payments'"
   ```

## No old API process after the installation

The database holds an old process to the rule for every withdrawal and every capture.
Two things it still gets wrong, so do not leave one running and do not start one again:

- **Its payment history can say "withdrawn" while a capture can still land.** Asking for a
  release also ends the permission, and an old process shows that as a withdrawal even if
  the cancel never reached the processor.
- **It does not say what it claims for.** A hold it claims a second time counts as a
  capture. The payer can then capture it or ask to cancel it, or wait for the carrier or the processor.

A process from between 4385 and 4395 may keep running while 4395 is installed. The database refuses its charges until
every share is on hold and no earlier payment is in the way, and its screen can offer one all the same. It leaves the hold in
place after a withdrawal, and a newer process releases that within a minute or so. It does not look for a refund at the
processor before it sends it again. So the database gives it no answer for one while the processor returned money that nobody here asked for, and a newer process deals with it.
Without such money it gets the answer as before, and sends it again under the same key. The same goes for a
review withdrawal that was confirmed before 4395, or while it was being installed: it left the payment's
permission standing. The migration ends that permission for everything on record, and every run of the
sweep does it for what came after.

## Rolling back 4395

1. Open nothing new, as in step 1 above. Captures may go on: the preflight and the rollback refuse while one is on
   its way, and step 4 below stops everything first. Keep one new process running: its sweep releases a hold whose
   permission ended. A hold that its payer may still take stays, and does not stop this rollback.
2. Stop deletion workers. If installed, undo 4411 and then 4403 under their own drain procedures. Verify each rollback before continuing. Keep deletion stopped until 4395, 4403 and 4411 are restored and verified. If 4440 is installed, undo it next (4474, 4473, 4471 and 4441 before it, the last once its notices are drained): it changed `trail_fare_over`, and nobody can leave a trip themselves until it is back after 4395. Run the preflight until it says `ready`. It refuses while a capture is on its way, while a payment
   whose permission ended has no outcome on record, and while a withdrawn payment's permission still
   stands (the sweep ends that within a minute). An operator can ask to cancel each one (`GET` and
   `POST /admin/trail-payments`). One without a `processor_intent` was never answered by the
   processor: the sweep repeats its creation under the same key and then cancels it. If the processor
   refuses that for good, only the processor's own word ends it, through its webhook.
3. Reconcile every open case, unconfirmed refund and outstanding credit before removing the operator list.
   Include closed cases, money promised by hand and credits offered to a payer who has yet to collect.
   Closing a case alone does not settle the balance. If a bank decision or refund is pending, verify
   the provider outcome before making any further payment. Keep the worker and operator tools available
   while draining. If the preflight refuses, leave 4395 in place.
   - Send what is listed as "by hand", and record it. Answer what waits for an answer. Let the payer take what they can take. Only one that the list shows as `offered` can be sent by hand and recorded for that credit instead.
     One that its payer saw and never asked for cannot, see below.
   - A refund without an answer: the sweep sends it again, first after 30 seconds. If the processor never answers, close the case. That is possible an hour after the refund was asked for and
     ten minutes after it was last sent, and from then on it is not sent again. Only after that look at the processor whether it went through. If it did not, send the money back by hand and record it.
   - A refund that the processor accepted and that has no end on record here: look at it there first. If it is still pending there, wait: it has no end yet, and sending events again changes nothing. If it has ended there, have the processor send that event again. Nobody can end this one here. Do not send that money by hand.
4. When the preflight reports ready, stop every API process and worker. Repeat the preflight and
   run `db/rollback/2026-12-18-4395-trail-payment-cancellation-rollback.sql` only if it still passes.
   The rollback checks the database again under lock. Investigate any refusal before retrying.
   With everything stopped nobody can settle anything. If a payment is still named then, this rollback is not possible, and the way back is the restore.
5. Keep new charges and account deletion disabled, and **start no process that offers, sends or sweeps refunds** while 4395 is off. The previous implementation lacks the shared
   fare and replacement safeguards. Do not resume an older worker just because it can charge.
   The current API requires a verified 4395 receipt for the operator list and late-credit RPC.
   Check the provider for delayed outcomes during the outage and reconcile those events after reinstall.

Keep the ledger and payment data together on recovery. The rollback restores the prior function
definitions and grants but retains 26 columns, the `trail_fare_outside_returns` records, always the
`refuse_refund_after_operator` trigger with its function, and, where required, `trail_fare_late_credit`.
While 4395 is off, a payment that an operator settled by hand cannot be refunded again (that trigger refuses it), a refund that never reached the processor is not sent again,
and the trip's budget counts money that was sent back by hand as spent again. Installing 4395 again ends all three.
**Money that the processor returned by itself is covered by that trigger too**, as far as it is on record: a booked refund that belongs to no request, or a last report that shows more than the booked refunds and the open requests explain.
The payer's request ends with an error then, until 4395 is back, and is a question for an operator after that. What the processor returned and has not reported yet cannot be seen by anything, and the same money could go back twice.
**So no process that offers, sends or sweeps refunds may run while 4395 is off.**

**A credit that its payer saw and never asked for stops the rollback too.** It is not on the operators' list, so the preflight and the rollback name it (`has not asked for the credit`). Nobody sends it by hand: its payer has to take it, before
everything is stopped. If one is on record all the same when 4395 is installed again, and its payer took a newer one meanwhile, the older one waits for an operator.
Preserve instructions, credit requests, observations, disputes, movements, postings and their references.
Use a consistent database restore. A partial copy of cancellation flags cannot reconstruct this history.
Hold migration runs until ready to reinstall 4395. A previous draft of the returns table is incompatible.
Use a fresh disposable rehearsal for that case and keep any database with real records intact for review.

## After restoring a backup

What operators recorded and closed after the backup was made is missing from it, and so is what the processor accepted since. The same money could go back a second time.
So no process that offers, sends or sweeps refunds, places holds or captures may start on a restored database before the rule below is finished. That is every API process: the payment sweep runs in it.

### Money returned by hand

Steps 1 to 7 are for Trail payments only. Finance settles refunds of Buddy bookings by hand as well, and step 8 is about those. No API process starts before both are done.

1. **Keep the damaged database.** Stop everything that writes to it, and use it read-only from here on. If it cannot be read any more, stop here: the owner of Payments decides, payment by payment, from the processor's records and the cases.
2. **Install 4395 on the restored database**, if its ledger does not have it. The table and the columns come with it. The damaged database needs it too.
3. **Compare whole rows** with [compare-after-restore.sql](compare-after-restore.sql). It only reads, and prints a checksum for every value of every row, no value itself.

   ```sh
   psql -XqAt -v ON_ERROR_STOP=1 "$DAMAGED"  -f compare-after-restore.sql > damaged.txt
   psql -XqAt -v ON_ERROR_STOP=1 "$RESTORED" -f compare-after-restore.sql > restored.txt
   diff damaged.txt restored.txt
   ```

   A list of columns is not enough. A payment that was allowed before the backup and taken after it is there, but as one that was never started and without its link to the processor, and then its events cannot be joined to it.
4. **Take over what the damaged database has**, one payment in one transaction, by primary key and in this order. A row names the rows above it, so another order is refused.

   | | Table | What to take over |
   | --- | --- | --- |
   | 1 | `trail_fare_bookings` | Missing rows, and `cancellation_receipt` where it differs. |
   | 2 | `trail_fare_instructions` | The whole row, `held_credits`, `case_sends` and `case_closed_for` included. |
   | 3 | `trail_fare_intent_links` | Missing rows. Without its link a payment is unknown to the processor's events. |
   | 4 | `trail_fare_observations` | Missing rows. |
   | 5 | `trail_fare_disputes` | Missing rows. |
   | 6 | `trail_fare_credit_requests` | The whole row, `closed_ref` included. With `closed_ref` a refund is not sent again. |
   | 7 | `trail_fare_outside_returns` | Missing rows, and the three `corrected_` columns where they differ. |
   | 8 | `trail_posted_fare_movements` | Missing rows whose entry is in the journal of the restored database (`payment_transactions`). Leave the others out: the server posts the entry and the movement together when it next reads that payment at the processor. |

5. **The owner of Payments decides** wherever the fault may have changed a row, wherever a row is only in the restored database, and wherever a row cannot go in because another one has its place. Do not choose between two rows yourself.
6. **Compare again.** Only movements that step 4 left out may still differ.
7. **Ask the processor** about every payment that [preflight.sql](preflight.sql) lists, and about every payment with a change between the backup and the fault. What it accepted after the last record of the damaged database is in neither database.
   Deliver its webhooks from that time again once the API runs.
8. **Buddy payments: compare, and let the owner of Payments decide.** Compare as in step 3, with [compare-buddy-after-restore.sql](compare-buddy-after-restore.sql).
   When a refund failed and the traveler was paid outside the provider, only a row in `rab_finance_decisions` and four columns of `rent_buddy_payment_refunds` say so
   (`not_repeated_by`, `given_up_minor`, `paid_outside_minor`, `given_up_by_hand_minor`). Without them the refund is failed and still owed. If somebody asks for it again it is sent, because the provider does not know about a bank transfer, and the money goes back twice.
   There is no tested order for taking these rows over, as there is for a Trail in step 4. So start nothing until the owner of Payments has decided about every row that differs, with both databases and the provider's records in hand.
9. **Then start the processes.** Lost disputes whose journal entry is missing are listed and posted by [recoverTrailChargebacks.ts](../../../artifacts/api-server/src/scripts/recoverTrailChargebacks.ts).
   As it stands that script accepts only the CI project; a run on production needs its own approved way.

This was rehearsed with invented rows in empty databases that have only these tables (`trailMoneyAfterRestore.test.ts`). For Trails the comparison found every change, the order was accepted, and afterwards nothing differed. For Buddy bookings only the comparison was tried: it found a refund that was given up after the backup. Neither has been rehearsed with a real backup.

## Rolling back 4385

4395 first, as above. 4385's own rollback refuses while 4395 is installed
(`unexpected installed definition`).

Then steps 1 to 3, so that every API process is stopped, then
`db/rollback/2026-12-18-4385-trail-capture-withdrawal-fence-rollback.sql`. Two things differ
while 4385 is still installed:

- **Step 1: with 4395 gone, new processes hold and capture nothing,** with or without the stop. Release on the
  carrier's word, the payment history and the webhooks still work. The operator's routes and a payer's
  request to cancel need 4395.
- **Step 2: only payments with a `mark` have to be settled.** Other holds are listed and do not
  stop the rollback. **They do stop 4385 from being installed again**, and by then nobody can capture them or ask to
  cancel them: only the carrier's release, the processor's own word or the end of the hold is left. So settle
  them before 4395 comes off, if you can.

About the rollback itself:

- It refuses while a marked capture has no outcome on record, and while the installed
  definitions are not the ones 4385 left.
- It restores both earlier definitions and their grants exactly. The column, every mark
  and every payment row stay, and the ledger row goes.
- **Restart every process.** One that was running keeps what it read about the ledger for
  up to 30 seconds. It would still claim on the old definitions, and leave no mark.
- It brings the defect back. Keep captures stopped until something replaces it: new
  processes started afterwards refuse to claim, because 4385 is missing; **old ones do not**.
- **Hold migration apply runs** for as long as the rollback has to last. The planner offers
  4385 again as soon as its ledger row is gone.
- To install again, go through the steps again. The migration reads the kept marks.

### Together with 4362 and 4387 (notification delivery)

4395 and 4385 are rolled back with no API process running. The
[notification rollback](../rc-notification-cutover/README.md#rollback-and-restoration) takes 4362
and 4387 out together, and first needs an upgraded process to send what still waits. So 4395 and
4385 go first, in that order:

1. Roll back 4395 as above, without its last step, then steps 1 to 3 for 4385. Every API process is
   stopped and the preflight says `ready`.
2. Roll back 4385. Hold apply runs from here, for as long as any of these rollbacks has to last: the
   planner offers all four files again.
3. Follow the notification rollback. The dispatcher that it keeps is **one new** API process that
   gets no traffic at all, webhooks included, with `NOTIFICATION_MAINTENANCE_DISABLED=1`. Without
   that switch it deletes expired notices every hour, and with them the evidence that the
   procedure reads. It cannot claim a payment, because 4385 is missing.
4. Stop that process when nothing waits any more, before the started sends are settled and the
   script is run. It also runs the push retries, and its other background jobs can store a notice
   at any time. If the script refuses because one waits, it has changed nothing: start it again.

After that **the API can store no notice, safety alerts included**, until 4362 and 4387 are both
back. Restoring them through the planner installs 4385 and 4395 again too, so their own steps apply.

The scripts were run in this order, 4395 not among them, on a throwaway database, with 4387 installed and the notice
queue filled by hand. 4385 went first. The notification rollback then refused, changing nothing,
while a notice waited and while a started one was not settled, and went through afterwards. All
three files could be installed again. No API process took part, so what is said about that process
is from reading the code. This holds for the migrations up to 4387.

## If the target has the draft of 19 December

**It works, on throwaway databases with invented payments.** The draft comes off with its own rollback, the present 4395 goes on,
and the result is the same as in a database that never had the draft: the whole schema as `pg_dump` writes it, every receipt, and every
value of every row. Two times are left out of the comparison, because they are the moment of the installation: when a receipt was written, and `asked_at` of a refund that is older than the file. Nobody did this on a hosted database, and the release hold above stays.

`artifacts/api-server/src/test/db/trailDraftCancellationRemoval.db.test.ts` carries it out, on a schema that ends with 4394 (this folder's workflow)
and in the database job of every pull request. It keeps both files of that commit and checks them byte for byte:

| File at `874efd6442` | SHA-256 |
| --- | --- |
| `artifacts/api-server/src/migrations/4395_trail_payment_cancellation.sql` | `4548f1d1db2dd2244cc39663c0cddcee422f1cdd0844b5737aa9c69e2652a4c4` |
| `db/rollback/2026-12-18-4395-trail-payment-cancellation-rollback.sql` | `11b755839fa0e1b622edd6fa88edb7d8a88690ac3327e9a4251e5edb0d94fa1b` |

**What refuses while the draft is there.** Nothing of this changes the database.

- The present 4395: `payment cancellation is already installed`. The applier does not get that far. It sees the draft's checksum in the receipt and stops the whole run, so no other file is installed either.
- The rollback in this tree: `relation "public.trail_fare_outside_returns" does not exist`.
- [preflight.sql](preflight.sql) in this tree: `trail_fare_instruction_internal … is not the reviewed definition`. It lists nothing then. Use the one at `874efd6442` (tried once by hand, without open payments: `ready`).

**Steps.** Steps 1 to 3 at the top apply first, with that older preflight.

1. Compare the text, not only the names: the receipt has to say `4548f1d1db2d…`. Without a receipt, or with another checksum, stop and find out what is there.
2. Look for 4403, 4411 and 4440. **The rollback of the draft does not ask for them.** It goes through above 4403, and from then on the question before an account deletion ends with an error
   (`function public.trail_fare_settled(uuid) does not exist`) until 4395 is back. No account is deleted meanwhile, but take them off first, as for the present file. The list of 27 December has none of the three.
3. Settle what the draft's rollback names, and only that: a charge that may be on its way (`Unresolved Trail fare captures`), and a payment whose permission ended and that has no outcome on record (`Unreleased Trail fare holds`).
   The draft ends the permission of every payment that was withdrawn in the review before it, so a hold can be on the second list that nobody touched since.
   A process of this tree helps only in part. It records the webhooks and releases a hold on the carrier's word. **Its sweep releases nothing, and it takes and holds nothing,** because it wants the receipt of the present file.
   What is left needs a process that belongs to the draft, or the processor's own word.
4. Stop every process and run the rollback of the draft. It keeps nine columns with their values, and removes its receipt.
5. Install the present 4395 before any process starts. Until then only the state after 4385 is there: nothing releases a hold after a withdrawal. The applier would install every other missing file in the same run.

**What was on record in the rehearsal.** A permission, holds, charges, a charge with a part refunded, and a fare that two people share. They went through all of it unchanged, and their payers took and paid them afterwards.
Others moved while the draft was there: a charge whose answer was lost, a charge that never left and whose payer asked to cancel it, and two withdrawals in the review. The rollback refused until each had its outcome. The marks of the draft stayed. At the end the journal and the processor had the same amounts.

**The draft allowed what the present file does not.** It let one person withdraw their share after the other one was charged. Its own rollback says nothing about that. The present 4395 finds it once it is installed:
the charge is on the operators' list and stays there until the money went back. So read that list (`GET /admin/trail-payments`) before new payments are allowed.

Not shown: a process of that commit itself (a process of this tree that does not ask for receipts stood for it), a real processor, and a real copy of production. On December 28 the target's own receipt was read, and it is this draft.
4394 is not installed there, so the target starts from fewer files than this rehearsal did. A second rehearsal without them, and without any payment, went through too.

## Rehearsal only, 23 December

Deploy the matching 4395 before the server requests trail_fare_payment_window.
Each call examines up to 50 instructions plus a lookahead key. The cursor is the last
instruction examined, even on an empty page. Continue until the cursor is null.

In the hosted T72-T74 case, check that all 50 open payments follow 1,000 settled
fares, that each statement finishes within five seconds and compare reported JIT
timings. This case tests listing only. Time the deletion checks separately before
closing T74. No target installation or phone timings are implied.
