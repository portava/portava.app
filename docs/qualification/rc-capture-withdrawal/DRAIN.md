# Installing and rolling back 4385 and 4395

## Release hold for shared payments (22 December)

Do not install the current 4395. The owner approved these rules for its revision.

- Block repeat payment for the same activity across the trip, including a replacement offered to another traveler. Permit a split only when each payer explicitly accepts their share of the same obligation. Continue to require every share to be held before capture.
- Keep the payment identity across date changes. Give a separately agreed occurrence its own identity. Test case and whitespace changes as well as a reschedule.
- Pause withdrawal when another share is being charged or has been charged. Surface the case for reconciliation, keep it visible after fare expiry and prevent a fresh charge while it is unresolved.

Require concurrent database tests, a rollback and reapply rehearsal, refreshed SQL and function hashes, a new target comparison and green CI on the revised commit before release. The backup restore and drain requirements still apply.

### Account deletion depends on the shared payment revision

Keep the revised 4395 and its matching 4403 together during qualification.
On a disposable PostgreSQL 17 database, the proposed 4395 at `a8f9ec57f`
with the previous 4403 reported an open case for a captured share after
the operator cancelled the other hold. The deletion check incorrectly
returned false for that payer (K45). This comparison concerns the proposed
payment rules. The approved 83 files remain unchanged.

With the 4403 proposal from `41df61bf0`, the same synthetic case blocked
the captured payer's deletion claim, cleared the other payer after cancellation
and allowed the claim after operator closure. K16 and K43 passed on separate
local copies with the revised pair. Check for the 4403 dependency before
rolling back 4395. Rehearse removing 4403 first under its own drain rules,
then restoring it after 4395. Repeat on the combined candidate before rollout.

The combined rehearsal also includes 4411. Stop deletion workers and undo 4411 before 4403, then undo 4395. Restore 4395, 4403 and 4411 in that order. Earlier isolated results do not qualify this combination.

## Isolated rollback check for the proposed revision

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

## Steps

1. **Open nothing new.** Refuse `authorize` and `place_hold` in `POST …/fare-payments`.
   Leave `capture`, `request_void`, `withdraw`, the payment history and the webhooks
   working. The API has no switch for this: it takes something in front of it that can
   read the `action` in the body. If nothing can, replace every old process with a new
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
   | Held, and the payer withdrew, anybody shared their limits again, the split was changed, the fares were quoted again, the review was replaced, or the deadline passed | It can no longer be captured. Either the carrier releases the booking and the payer asks for the release, which cancels it at the processor, or wait until the processor ends the hold and read that back. |
   | Opened, never held | No capture of it was ever claimed, but the check counts it. The carrier releases it as above. Or, only while old processes still serve and if the approval still stands, let `place_hold` through for this one payer, and it is one of the rows above. |
   | No such payment | It never reached the processor and is not listed. |

   **A hold that nobody has tried to capture is listed too**, because the old version
   cannot tell the two apart. Nothing here ends a hold without the payer, the carrier or
   the processor: a payer's request to cancel, and the operator's list, come with 4395 and do not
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
   A new process without 4395 opens, holds and captures nothing, offers no request to cancel, releases
   nothing by itself, and tells the other payers of an ended trip nothing.
6. **Check the ledger rows, before any new process starts:**

   ```sh
   psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -Atc "SELECT filename, checksum FROM public.schema_migration_ledger WHERE filename IN ('4385_trail_capture_withdrawal_fence.sql','4395_trail_payment_cancellation.sql') ORDER BY 1"
   ```

   It prints `387c78fdb0b2aa787ebc26dc7ebdb8d71b10b0d8ed5f3693e8681601af707d8b` for 4385 and
   `f7ca979eb64723f4a4ccaecbd07406f038c87221d61f6bea213df9a8a13697ad` for this proposed 4395. The preflight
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
place after a withdrawal, and a newer process releases that within a minute or so. The same goes for a
review withdrawal that was confirmed before 4395, or while it was being installed: it left the payment's
permission standing. The migration ends that permission for everything on record, and every run of the
sweep does it for what came after.

## Rolling back 4395

1. Close `authorize`, `place_hold` and `capture`, as in step 1 above. Keep one new process running:
   its sweep releases what is still held.
2. Stop deletion workers. If installed, undo 4411 and then 4403 under their own drain procedures. Verify each rollback before continuing. Keep deletion stopped until 4395, 4403 and 4411 are restored and verified. Run the preflight until it says `ready`. It refuses while a capture is on its way, while a payment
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
4. When the preflight reports ready, stop every API process and worker. Repeat the preflight and
   run `db/rollback/2026-12-18-4395-trail-payment-cancellation-rollback.sql` only if it still passes.
   The rollback checks the database again under lock. Investigate any refusal before retrying.
5. Keep new charges and account deletion disabled. The previous implementation lacks the shared
   fare and replacement safeguards. Do not resume an older worker just because it can charge.
   The current API requires a verified 4395 receipt for the operator list and late-credit RPC.
   Check the provider for delayed outcomes during the outage and reconcile those events after reinstall.

Keep the ledger and payment data together on recovery. The rollback restores the prior function
definitions and grants but retains 26 columns, the `trail_fare_outside_returns` records, and,
where required, `trail_fare_late_credit` and the `refuse_refund_after_operator` trigger with its function.
Preserve instructions, credit requests, observations, disputes, movements, postings and their references.
Use a consistent database restore. A partial copy of cancellation flags cannot reconstruct this history.
Hold migration runs until ready to reinstall 4395. A previous draft of the returns table is incompatible.
Use a fresh disposable rehearsal for that case and keep any database with real records intact for review.

## Rolling back 4385

4395 first, as above. 4385's own rollback refuses while 4395 is installed
(`unexpected installed definition`).

Then steps 1 to 3, so that every API process is stopped, then
`db/rollback/2026-12-18-4385-trail-capture-withdrawal-fence-rollback.sql`. Two things differ
while 4385 is still installed:

- **Step 1: with 4395 gone, new processes open, hold and capture nothing.** While 4395 is still
  installed they do. If nothing in front of the API can read the `action` then, close the whole
  `POST …/fare-payments`. That also closes retry and release, so a payment then settles only by
  its webhook, the payment history, the operator's routes, or the hold ending.
- **Step 2: only payments with a `mark` have to be settled.** Other holds are listed and do not
  stop the rollback.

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

### Rehearsal only, 23 December

Deploy the matching 4395 before the server requests trail_fare_payment_window.
Each call examines up to 50 instructions plus a lookahead key. The cursor is the last
instruction examined, even on an empty page. Continue until the cursor is null.
The legacy list function still collects up to 50 matches across windows.

In the hosted T72-T74 case, check that all 50 open payments follow 1,000 settled
fares, that each statement finishes within five seconds and compare reported JIT
timings. This case tests listing only. Time the deletion checks separately before
closing T74. No target installation or phone timings are implied.
