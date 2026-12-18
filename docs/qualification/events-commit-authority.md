# Events admission at commit

On December 17, 2026, local candidate `631faca1a` resolved all six previously reproduced [admission failures](claude-dec17-followup.md#events-admission). This supersedes only the local results in that earlier report. The release and the combined merge stay open.

## Existing owners and repairs

- The [Events route](../../artifacts/api-server/src/routes/events.ts) and [sweeper](../../artifacts/api-server/src/lib/eventWaitlistSweeper.ts) reuse Claude’s verified retry and expiry repairs. A sweep checks expiry again on delete. A completed attendance decision returns its original timestamp on retry. The host remains authoritative. A moderator or a legacy role-only co-host can act. With an explicit co-host record, managing attendance requires `manage_rsvps`. Posting rights and the activity log remain separate.
- [4356](../../artifacts/api-server/src/migrations/4356_event_admission_standing.sql) extends the standing check to closed RSVPs at admission, retaining prior Going receipts. [4357](../../artifacts/api-server/src/migrations/4357_event_offer_holder_seat.sql) allows one valid holder to convert the last available seat under the existing event lock if live offers already exceed capacity. A walk-in cannot bypass a held seat.
- [4358](../../artifacts/api-server/src/migrations/4358_event_attendance_manager.sql) rechecks the actor when an attendance or join decision is written. Status changes and removals use `event_manage_rsvp`. The host removes a co-host’s role and rights together via `event_remove_cohost`. Both are invoker functions with execution restricted to the service role among API roles. Conflicting manager locks require a retry. The route never infers success from an unavailable receipt.

## Local observations

[Commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/events-commit-authority/COMMANDS.md) · [Results and replay](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/events-commit-authority/README.md) · [Two-worker matrix](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/events-commit-authority/second/matrix.md) · [Checksums](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/events-commit-authority/SHA256SUMS)

| Check | Observed |
| --- | --- |
| B1–B4 | After removal, confirmation, no-show, join approval and attendee removal each returned 403. An earlier confirmation committed before removal and remained recorded. |
| B5 | Explicit revocation returned 200. Subsequent approval, removal and status update each returned 403. |
| B15 | Closing returned 200. A waiting join returned 409 without a new Going receipt. |
| A17 | One seat for two prior offers. Both serial orders and the race admitted one holder each. |
| Replay | 61 passed plus the expected N1 negative control caught, zero mismatches across 62 schedules. Eight database tests passed. |
| Wider coverage | 1,582 local API and shadow checks passed. Registration, production types, existing test type baseline and 12 repository checks passed. The test type baseline still has 859 diagnostics in 112 files. Citation checks retain 134 empty targets and 29 symbol offsets. |
| Recovery | A forced failure during the second half of co-host removal preserved both rows. Rollback restored the 4337 seat function body exactly. Reapplying restored all compared function definitions, grants and triggers. Ten fixture rows across eight tables were unchanged throughout. |

## Capacity reductions on December 17

At `6a3dd9e81`, [4359](../../artifacts/api-server/src/migrations/4359_event_capacity_cut_offers.sql) applies Claude’s A18 rule at the existing event update. It counts Going and selects the surplus in one statement under the event lock. Only the expiration of a surplus live offer is cleared. A confirmed guest keeps their seat. A withdrawn guest keeps their queue position and needs a new offer. Increasing the cap cannot resurrect the old offer. This change sends no new notice.

[Reproduction and limits](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/event-capacity-cut/README.md) · [Commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/event-capacity-cut/COMMANDS.md) · [Original results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/event-capacity-cut/combined/matrix.md) · [Comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/event-capacity-cut/capacity-compare.log) · [Checksums](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/event-capacity-cut/SHA256SUMS)

- On `61fad06d4`, four A18 schedules and five of six proposed database tests failed. With 4359 all four A18 schedules, three A19 schedules, nine capacity tests and eight existing seat tests passed locally. Both accept-first and cut-first were exercised. Rollback retained all six sampled rows, including withdrawn and live offers. Reapplication restored grants and definitions. Reversing priority broke five tests and ignoring Going broke four.
- **The frozen 69-case result remains 67 passes, one caught negative control and one failure.** A17 `wait2-first` expected the later person to win following a new reduction. A18 requires withdrawing that offer at the reduction. The later request returned 403, the earlier holder received 200 and the later holder remained queued. Neither the old expectation nor its verdict changed. A19 separately starts with historical surplus and no new cut. Both acceptance orders and the race still allowed exactly one seat under 4357.

## Waitlist recovery and reopening

At `1a5b01b09` the existing detail screen refreshes a queued guest on return, retires expired offers, and retries a read after a missing RSVP or waitlist receipt. A failed waitlist deletion returns 503 before recount or promotion. The app binds confirmation to the current account and displayed event. An uncertain reply never creates a ranking signal from the next read.

[Local results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/events-offer-refresh/README.md) · [Reproduction](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/events-offer-refresh/COMMANDS.md) · [Recorded refusals](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/events-offer-refresh/events-receipts.log)

- The original mobile proposal fixed 18 of 39 checks that failed before it. Additional checks exposed stale dialogs, stored offers in inactive states, incomplete reads, ordinary RSVP and waitlist recovery, and an expiry shown while RSVPs were closed. All 52 focused checks and 1,699 checks across 208 related mounted suites passed locally.
- The database ran 19 checks. C10 tries the later guest first in both histories. Under A18 the earlier offer survives the cut. Under A19 the later guest can take the remaining seat. Both mobile refusal fixtures match their original HTTP status and body. The original A17 result above is unchanged.
- L9 checked an existing holder separately from the earlier B15 new admission. Closing RSVPs made the database refuse acceptance and retained the offer, deadline and prior Going row. The route mapped P4356 to 409 in its own fixture. The screen hides the countdown while closed and shows it again after a fresh read on reopening if the offer is still live. This supersedes the earlier assumption about acceptance while closed on the local chain.
- The API run passed 1,263 checks including Pulse and Trips/Plan shadow comparisons. The updated lock suite passed 59 checks including the new refusal. Mobile Node passed 9,100. Counts overlap.

## Capacity withdrawal notices

[Local receipt](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/event-withdrawal-notices/README.md) · [Reproduction](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/event-withdrawal-notices/COMMANDS.md) · [Original evidence review](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-completed-inventory/README.md)

- D13 already withdrew excess offers in queue order. The D14 tests found that the holder had no notice. [4364](../../artifacts/api-server/src/migrations/4364_event_offer_withdrawal_notices.sql) extends 4359's existing trigger. Each row actually withdrawn creates one private Activity Center record in the same transaction. The record preserves queue position, prior expiry and the reduced capacity. No new seats are issued and no Going RSVP is removed.
- [The existing Events edit](../../artifacts/api-server/src/routes/events.ts) synchronizes capacity before starting [push processing](../../artifacts/api-server/src/lib/eventOfferWithdrawals.ts). A direct database cut creates the in-app receipt immediately. The next capacity edit processes its pending push. Claiming a batch locks the corresponding records. A live replacement offer, rejoin, later withdrawal, dismissal, read or closed event can supersede a pending message. A departed holder has no current recipient row.
- The push carries generic text and an event link. The [audience check](../../artifacts/api-server/src/lib/eventOfferPushAudience.ts) uses existing notification preferences, quiet hours and device ownership. An incomplete preference read suppresses delivery. Transient provider errors use the existing retry queue with the original notice ID. Retries check the latest receipt, event, queue entry and current preferences.
- [Rollback rehearsal](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/event-withdrawal-notices/more-db.log) preserved 66 queue entries and 65 notices, including one pending claim. The first page claimed 64. After rollback and reapplication the next two pages returned one and zero. The function definitions and privileges matched the prior version on rollback and the updated version on reapplication.
- Delivery is best effort. A claim establishes a single dispatcher. A crash or incomplete read after claiming can leave a notice without a push. The durable inbox record remains. Local captures cannot establish Expo acceptance or handset delivery.

## Still open

Verify response and refresh on real devices, including an already delivered notice, offline resume, duplicate notification taps and a withdrawn or expired offer. Queue labels still reflect stored positions, which can have gaps after a departure.

Before deployment, verify the intended schema, 3906 and 4337, the actual migration ledger, trigger and role configuration, PostgREST refresh and worker compatibility. Drain incompatible writers around cutover. Apply 4356, 4357 and 4358 in order before enabling dependent handlers. For the capacity update, apply 4359 after these migrations. Install 4364 after 4359 and verify the claim function is visible to the service role before relying on delivery. For rollback drain the new handlers, retry workers and capacity writes, restore compatible handlers and undo [4364](../../db/rollback/2026-12-17-4364-event-offer-withdrawal-notices-rollback.sql) before [4359](../../db/rollback/2026-12-17-4359-event-capacity-cut-offers-rollback.sql) first if installed. Previously withdrawn offers stay withdrawn. To reverse the earlier release as well, run [4358](../../db/rollback/2026-12-17-4358-event-attendance-manager-rollback.sql), [4357](../../db/rollback/2026-12-17-4357-event-offer-holder-seat-rollback.sql), then [4356](../../db/rollback/2026-12-17-4356-event-admission-standing-rollback.sql) before resuming. Verify retained rows, grants and ledgers again. Local SQL replay did not exercise the deployment ledger writer. Two known migration exceptions remain in the local baseline. Physical delivery, shared CI, live provider and target qualification remain separate. Ranking stayed in shadow, live rescue stayed off and RAB gates remain open.
