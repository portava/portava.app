# Draining before 4385 is installed or rolled back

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

**No payout runs from step 1 until the new processes of step 6 serve.** The same API processes
plan and send the monthly payouts (`POST /admin/rent-a-buddy/payouts/plan` and `…/execute`). One
stopped in the middle leaves a payout whose answer is unknown.

**The applier installs every file that is missing, not only 4385.** 4386 wants older payout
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
   the processor. Whether an operator should be able to is an open decision (README). Do
   not write an observation by hand to get past the check.
3. **Stop everything.** Let requests in progress finish, then stop every API process. A
   capture waits on the processor, so allow for its timeout. Run the preflight again. If
   it does not say `ready`, start new processes, never old ones, and go back to step 2.
4. **Install** with everything stopped. It takes its lock at once or fails at once
   (`could not obtain lock`); then something is still running, so go back to step 3. Use the
   migration applier (`db:apply-migrations`): it also records the file and its hash in
   `schema_migration_ledger`. After a bare `psql` run the fence is there, but new processes
   keep refusing every hold and capture.
5. **Check the ledger row, before any process starts:**

   ```sh
   psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -Atc "SELECT checksum FROM public.schema_migration_ledger WHERE filename='4385_trail_capture_withdrawal_fence.sql'"
   ```

   It prints `387c78fdb0b2aa787ebc26dc7ebdb8d71b10b0d8ed5f3693e8681601af707d8b`. The preflight
   does not read this row. Otherwise start nothing yet:
   - **Nothing is printed, and the preflight says `4385 is installed`.** It was installed without
     the applier, which now refuses it (`the withdrawal fence is already installed`). With
     everything still stopped, run the rollback script below, then step 4 again.
   - **Nothing is printed, and 4385 is not installed.** Step 4 failed. Read the applier's error.
   - **Another checksum.** Another version of the file was applied. Find out which one first.
6. **Start new processes only.** They refuse to claim until they have seen that row, which
   they read at most every 30 seconds. Withdrawals, history, releases, refunds and webhooks
   are not held back by that.

## No old API process after the installation

The database holds an old process to the rule for every withdrawal and every capture.
Two things it still gets wrong, so do not leave one running and do not start one again:

- **Its payment history can say "withdrawn" while a capture can still land.** Asking for a
  release also ends the permission, and an old process shows that as a withdrawal even if
  the cancel never reached the processor.
- **It does not say what it claims for.** A hold it claims a second time counts as a
  capture. The payer can then only capture it, or wait for the carrier or the processor.

## Rolling back

Steps 1 to 3, so that every API process is stopped, then
`db/rollback/2026-12-18-4385-trail-capture-withdrawal-fence-rollback.sql`. Two things differ
while 4385 is still installed:

- **Step 1: starting new processes closes nothing.** They refuse holds and captures only while
  4385 is missing. If nothing in front of the API can read the `action`, close the whole
  `POST …/fare-payments`. That also closes retry and release, so a payment then settles only by
  its webhook, the payment history, or the hold ending.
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

4385 is rolled back with no API process running. The
[notification rollback](../rc-notification-cutover/README.md#rollback-and-restoration) takes 4362
and 4387 out together, and first needs an upgraded process to send what still waits. So 4385 goes
first:

1. Steps 1 to 3, as for any rollback of 4385. Every API process is stopped and the preflight says
   `ready`.
2. Roll back 4385. Hold apply runs from here, for as long as either rollback has to last: the
   planner offers all three files again.
3. Follow the notification rollback. The dispatcher that it keeps is **one new** API process that
   gets no traffic at all, webhooks included, with `NOTIFICATION_MAINTENANCE_DISABLED=1`. Without
   that switch it deletes expired notices every hour, and with them the evidence that the
   procedure reads. It cannot claim a payment, because 4385 is missing.
4. Stop that process when nothing waits any more, before the started sends are settled and the
   script is run. It also runs the push retries, and its other background jobs can store a notice
   at any time. If the script refuses because one waits, it has changed nothing: start it again.

After that **the API can store no notice, safety alerts included**, until 4362 and 4387 are both
back. Restoring them through the planner installs 4385 again too, so its own steps apply.

The scripts were run in this order on a throwaway database, with 4387 installed and the notice
queue filled by hand. 4385 went first. The notification rollback then refused, changing nothing,
while a notice waited and while a started one was not settled, and went through afterwards. All
three files could be installed again. No API process took part, so what is said about that process
is from reading the code. This holds for the migrations up to 4387.
