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

## Still open

Claude’s separate capacity change (A18) withdraws excess offers when capacity falls. Preserve A17 coverage for pre-existing excess offers. The A17 second-holder-first case allows the second holder to win while both offers remain valid. A new cut under A18 should retire the excess offer before acceptance. Exercise both histories separately, including races and retries, before combining the changes.

Before deployment, verify the intended schema, 3906 and 4337, the actual migration ledger, trigger and role configuration, PostgREST refresh and worker compatibility. Drain incompatible writers around cutover. Apply 4356, 4357 and 4358 in order before enabling dependent handlers. For rollback drain the new handlers, restore compatible handlers and run [4358](../../artifacts/api-server/scripts/rollback/4358_event_attendance_manager.sql), [4357](../../artifacts/api-server/scripts/rollback/4357_event_offer_holder_seat.sql), then [4356](../../artifacts/api-server/scripts/rollback/4356_event_admission_standing.sql) before resuming. Verify retained rows, grants and ledgers again. Local SQL replay did not exercise the deployment ledger writer. Two known migration exceptions remain in the local baseline. Physical delivery, shared CI, live provider and target qualification remain separate. Ranking stayed in shadow, live rescue stayed off and RAB gates remain open.
