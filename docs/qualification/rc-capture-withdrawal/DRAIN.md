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
5. **Start new processes only.** They refuse to claim until they have seen the ledger row
   for 4385, which they read at most every 30 seconds. Withdrawals, history, releases,
   refunds and webhooks are not held back by that.

## No old API process after the installation

The database holds an old process to the rule for every withdrawal and every capture.
Two things it still gets wrong, so do not leave one running and do not start one again:

- **Its payment history can say "withdrawn" while a capture can still land.** Asking for a
  release also ends the permission, and an old process shows that as a withdrawal even if
  the cancel never reached the processor.
- **It does not say what it claims for.** A hold it claims a second time counts as a
  capture. The payer can then only capture it, or wait for the carrier or the processor.

## Rolling back

The same steps, with every API process stopped at the end, then
`db/rollback/2026-12-18-4385-trail-capture-withdrawal-fence-rollback.sql`.

- It refuses while a marked capture has no outcome on record, and while the installed
  definitions are not the ones 4385 left.
- It restores both earlier definitions and their grants exactly. The column, every mark
  and every payment row stay, and the ledger row goes.
- **Restart every process.** One that was running keeps what it read about the ledger for
  up to 30 seconds. It would still claim on the old definitions, and leave no mark.
- It brings the defect back. Keep captures stopped until something replaces it: new
  processes started afterwards refuse to claim, because 4385 is missing; **old ones do not**.
- To install again, go through the steps again. The migration reads the kept marks.
