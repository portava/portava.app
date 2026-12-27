# Safe Return start recovery and final permission checks

December 17, 2026 · app base `44190b478` · local candidate `ee8617503` · [commands and raw logs](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-start-receipts/COMMANDS.md) · [roadmap](codex-completion-roadmap.md#5-original-app--follow-corrections-from-source-to-screen)

## Since December 27: one rule at the deadline

The tables below record what the code of December 17 did. The owner has since decided that a timer is missed at its exact deadline everywhere, airport and Pulse timers included, and that an overdue timer is never started. In [SafeReturnService.ts](../../artifacts/api-server/src/services/safeReturn/SafeReturnService.ts):

- The scheduled scan takes a timer at its deadline, as the direct missed check does. It used to wait until after it.
- A start at or after the deadline is refused, with or without a review. The timer stays pending.
- A running timer can no longer be canceled from its deadline on. One that never started always can.
- "I'm safe" and the person's own extension still work after the deadline.

These suites check it: [the scan at the deadline and one millisecond before it](../../artifacts/api-server/src/test/safeReturn.test.ts), [both starts at the deadline and after it, on a database](../../artifacts/api-server/src/test/db/safeReturnTimerRecovery.db.test.ts) and [an airport timer past its deadline](../../artifacts/api-server/src/test/db/layoverSafeReturnProduct.db.test.ts).

The owner still has to confirm the last two rules.

The two-worker exercise in the table below ran on the code of December 17. It is now [a suite of its own](../../artifacts/api-server/src/test/db/safeReturnWorkerRestart.db.test.ts): it kills an API process during a start or a missed check-in, then restarts it beside a second one. Each start keeps one receipt and one event. When the process dies before it asks the push provider, or after it has recorded the push as sent, the traveler and the contact each get one notice and one push.

Between those two moments a safety push can be sent twice. If the process dies after the provider took the push and before the result is stored, nobody can tell whether it arrived. The push queue then sends it again, by owner decision G, which accepts a duplicate for safety alerts only. Case K1 of [the notification suite](../../artifacts/api-server/src/test/db/notificationCutover.db.test.ts) shows it with a contact's alert. The notice itself is still stored once.

A process can also die between storing a miss and writing its `check_in_missed` event. The retry of the traveler's alert then writes that event, once for each miss: the restart suite and [the recovery tests](../../artifacts/api-server/src/test/safeReturnExpirySweepVisibility.test.ts) check it. Somebody who confirms or extends before that retry takes the alert back, so their own request writes the event; [the database suite](../../artifacts/api-server/src/test/db/safeReturnTimerRecovery.db.test.ts) checks both.

## Evidence for the change

The [existing timer replay](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-timer-recovery/README.md) verified a retried start can return its original time. The API first updates a pending session and then attempts to publish its event. [Two failures](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-start-receipts/timer-receipt-red.log) left the session active after retry with only its creation event. The first worker died immediately after the database update committed. The second received a resolved failure on event insertion.

In a [separate race](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-start-receipts/timer-authority-red.log), the API returned 200 after the reviewed contact's location permission changed, the traveler left the trip or the plan became private. All changes occurred after the route's successful checks and before its last write.

## Existing owners and changes

- The app keeps the existing form, API, reviewed setup payload, original receipts, single open session index, check-in, cancellation and Layover rules. The service remains the immediate writer. The same scheduler now also retries committed starts in batches of up to 50, independent of notifications and live-share expiry. A publication failure cannot block a check-in.
- [4360](../../artifacts/api-server/src/migrations/4360_safe_return_start_receipts.sql) commits a receipt on the actual pending-to-active change. The private receipt contains the original time and deadline. An event is published only when the insert succeeds. Both the existing writer and recovery lock that receipt. No old active session is inferred to have started, and no contact is notified by recovery. A receipt follows its session's deletion lifecycle.
- [4361](../../artifacts/api-server/src/migrations/4361_safe_return_reviewed_start.sql) keeps the application's permission checks and binds the server-checked plan and subgroup to the reviewed update. It locks the session and contacts, checks current membership through the existing 2337 helper, protects creator and audience, checks the flags and samples the deadline again. Stale starts stay pending and return 409. Missing RPC support returns an unavailable outcome. Clients that send no review keep the existing start path, which now refuses an overdue timer too.

## Local checks

| Check | Observed result |
| --- | --- |
| [Two API workers and local PostgREST](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-start-receipts/timer-combined.log) | Killed workers before commit, after commit, after event insertion and after the recovery write. Restart preserved the original deadline and one event. Both failed inserts remained recoverable. Concurrent publishers recorded two events total for two sessions. |
| [Held final request](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-start-receipts/timer-combined.log) | Changing or removing the contact, leaving the trip, narrowing the plan, removing setup evidence and switching the flag off each returned 409 with zero starts or receipts. The unchanged case returned 200 with one start and one receipt. |
| Frozen reference cases (`original-47.json` beside the raw logs) | All 47 existing assertions passed. Five clock observations stayed ungraded: on December 17 a start without a review could still activate an overdue pending timer, and at the exact deadline the scheduled scan waited while the direct missed check marked the timer missed. Neither is so any more. See [the rule since December 27](#since-december-27-one-rule-at-the-deadline). |
| [New database and Layover checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-start-receipts/timer-review-extended.log) | 28 passed, zero skipped. Includes old owner fallback, simultaneous retries, failed publication during a check-in, cancellation, no historical backfill and role grants. |
| [Rollback and reapplication](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-start-receipts/timer-final-rollback.log) | Rejected wrong order and pending work. One transaction rolled back without publishing. A repeated start in a single insert was rejected. Drained 50 then 15. All 65 session, event and receipt records preserved the same digest. |
| [API tests](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-start-receipts/timer-units-final.log) · [type checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-start-receipts/timer-types-final.log) · [repository checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-start-receipts/timer-final-guards.log) | 480 API passes and 16 repository checks passed. Test type checking retained 859 known diagnostics in 112 files. No new diagnostic above baseline. |

The database and PostgREST ran only on this Mac using synthetic travelers. An initial zsh cleanup trap shut down the first test database too soon. A later command omitted the repaired driver mode and ran the original expectation. Both failed runs remain in the evidence. The combined command specifies the mode explicitly. Ten moved documentation anchors were rechecked against the original source lines.

## Release requirements

Verify the installed schema, restricted grants, trigger enablement, ledger hashes and API schema refresh on the approved target. Install 4360 then 4361, then deploy the worker and API. Earlier API workers still check reviewed permission before the write and need to drain before relying on the new boundary. Confirm the scheduler is actually running and draining outstanding publications across process changes. Exercise the phone review and recovery after a real process exit. Watch unresolved publication counts separately from safety alert delivery.

For rollback, drain new starts, preserve pending work and revert the reviewed API before dropping [4361](../../db/rollback/2026-12-17-4361-safe-return-reviewed-start-rollback.sql). Leave a recovery worker running until publication is complete. Stop that worker before reverting [4360](../../db/rollback/2026-12-17-4360-safe-return-start-receipts-rollback.sql). Keep receipts and events. After removal, interrupted starts lose the new protection until it is restored. No deployment, shared CI, physical device or actual notification delivery is certified here.
