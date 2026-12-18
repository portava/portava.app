# Draining before 4385 is installed or rolled back

Migration 4385 cannot tell which payments have a capture on its way at the moment
it is installed: the version before it records a placed hold and a claimed capture
the same way. So nothing may be on its way. The migration and its rollback both
check this themselves and refuse if it is not so. This page is how to get there.

Nothing here has been run against a hosted database. No real processor is
configured today, and captures come only from a payer's own request (below).

## What has to stop

| Process | Why |
| --- | --- |
| Every API process, on every instance | It is the only dispatcher. `POST /trips/:trip/plan/whole-trails/:request/fare-payments` claims and captures inside the request; there is no separate payment worker. It also serves the review, which is the other half of the race. |
| Scripts or consoles that call `trail_*` functions | Same reason. |

Stopping only the payments half is not enough. A review request that entered the old
`trail_review_action_4097` before the installation finishes with the old text, without
the new check. Payments does not have this gap: its claim and its withdrawal both pass
through an inner function that is looked up again at the moment it is called.

The API has no shutdown handler that waits for payment requests. Killing a process can
therefore leave a capture claimed, with or without the processor having received it.
That is what step 3 finds.

Webhook intake may stay up. It records outcomes, which is what the drain is waiting for,
and the migration takes its lock without queueing in front of it.

## Steps

1. Stop new work. Take the old API processes out of rotation, or refuse
   `POST …/fare-payments` and `POST …/responses` in front of them. Leave
   `GET …/fare-instructions` and the payment webhooks reachable if you can.
2. Let requests in progress finish, then stop the processes. A capture waits on the
   processor, so allow for its timeout.
3. Look:

   ```sh
   psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -f docs/qualification/rc-capture-withdrawal/preflight.sql
   ```

   It only reads. It exits 3 and lists every payment without an outcome on record.
4. Settle each one listed, one at a time, at the processor first:

   | What the processor says | What to do |
   | --- | --- |
   | Captured | Deliver its webhook again, or open that payer's payment history in the app. Either records it. |
   | Canceled or expired | The same. |
   | Still held, and it should be taken | The payer captures it. The key is the same, so a capture that did arrive is not repeated. |
   | Still held, and it should not be taken | The carrier releases the booking and the payer asks for the release. That cancels it at the processor. |
   | No such payment | It never reached the processor and is not listed. |

   **A hold that nobody has tried to capture is listed too**, because the old version
   cannot tell the two apart. Payers with open holds have to finish or release them first.
   Do not write an observation by hand to get past the check.
5. Look again until it says `ready`.
6. Install, with the same processes stopped. It takes its lock at once or fails at once
   (`could not obtain lock`); then something is still running, so go back to step 2.
7. Start the new processes. They refuse to claim until they have seen the ledger row for
   4385, which they read at most every 30 seconds. Withdrawals, history, releases,
   refunds and webhooks are not held back by that.

An old process that is started after the installation is safe: the database applies the
rule to it. It does not say what it claims for, so a hold it places a second time counts
as a capture until it is captured or released.

## Rolling back

The same drain, then
`db/rollback/2026-12-18-4385-trail-capture-withdrawal-fence-rollback.sql`.

- It refuses while a marked capture has no outcome on record, and while the installed
  definitions are not the ones 4385 left.
- It restores both earlier definitions and their grants exactly. The column, every mark
  and every payment row stay, and the ledger row goes.
- It brings the defect back. Keep captures stopped until something replaces it: new
  processes then refuse to claim, because 4385 is missing; **old ones do not**.
- To install again, run the migration again. It reads the kept marks.
