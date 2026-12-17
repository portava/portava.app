# Proposed P5 check for original booking release and replacement

This is a proposed review for the RAB and Payments owner. Check the consolidated handoff for existing P5 results before scheduling it. Preserve any prior proof and work only on uncovered cases. Track the [expired dashboard case](claude-buddy-rebook-followup.md) separately.

## The missing proof

Demonstrate that a traveler can replace a paid Buddy and Roam stop **only after** the original service and admission have been released by their respective owners. Follow the cancellation and replacement rules in the [v2 master](/Users/areyouok/Desktop/architecture%20update/Rumazi_Master_Architecture_Algorithms_and_Implementation_v2_0.md#L1228). The previous [P5 report](/Users/areyouok/build/rumazi-trips-core-roam-lab/work/deliverables/REPORT.md#L169) left this unexercised. Read [the funding review](claude-dec17-final-deliveries.md#payments-and-rab) before starting. Prior local results are useful controls.

## Work independently

1. Start from a clean private export of `a599e370c2bc8ee8c00dd45b019f7826fef20479` in `/Users/areyouok/build/rumazi-pr832`. Use a new directory under `/Users/areyouok/build/rumazi-p5-release-lab`. Record the exact source and patch hashes. Reuse existing RAB and Payments services, test providers and the mounted [worker harness](/Users/areyouok/build/rumazi-mixed-funding-lab/work/harness). Keep its frozen manifests intact. Use a separate P5 manifest with expected transitions written before the run.
2. Check the current dependency chain. The branch has 4353. The [Payments 4354 proposal](/Users/areyouok/build/rumazi-mixed-funding-lab/deliver/payments-4354-original-charge.patch) and its registry receipt and test registration need a separate overlay. Report the base and overlay separately. Check compatibility with the existing 4344 dispute evidence and 4347 proposal where applicable. Do not overwrite the integrated 4320 migration. Codex owns the shared branch, Trips, Core, Compass, Roam and migration 4363. Report any required changes there as a failing case.
3. Work only in disposable local databases with synthetic accounts, offline provider fixtures and loopback transports. Keep live rescue off, ranking in shadow and RAB release gates open. No shared checkout edits, migration to an existing environment, provider calls, account changes, pushes or deployment.

## Acceptance tests

- Establish the original Buddy booking, confirmed service receipt, authorized payment and Roam admission. Use the real local application owners for state transitions. Keep seeded controls clearly labelled. Do not set a release flag, forge an acknowledgement, or bypass a lifecycle owner to make P5 pass.
- Request actual cancellation through the RAB owner and actual withdrawal through the Roam booker route in the private export. Exercise both orders, one missing acknowledgement, retry after a worker restart, duplicate delivery and a late original response. Refuse the replacement while either outcome is unknown. Check [native evidence](../../artifacts/api-server/src/migrations/4283_trail_mixed_recovery.sql) and [replacement identity](../../artifacts/api-server/src/migrations/4318_trail_replacement_identity.sql) at each step.
- Keep the original payment, payout, receipts, unaffected dates and a control trip intact. Show pending versus confirmed release, authorized partial refunds, original exposure and disputed amounts. Apply the existing owner decisions. A service cancellation alone cannot prove a refund or recover an earlier payout. A missing payment row must remain unresolved. Confirm that a duplicate notification or retry cannot post a second amount.
- Use a fresh replacement quote, operation IDs, native identities and current affected approvals. Reject the old review, a changed payer without consent and a second replacement of the same original. Confirm precisely one new booking and admission, correct party size, one original withdrawal, seat counts, private calendars, status after restart and no unrelated changes.
- Retain both prior controls from the [replay commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/mixed-funding-review/COMMANDS.md#mixed-workers). The original incomplete payment fixture matched 5 of 30 steps. The supplemental fixture matched 30 of 30. Neither proves P5. Include one negative control that fails when a release receipt is absent.

## Deliver

Return separate test and repair patches, run commands, candidate and input hashes, redacted raw logs, a table of expected and observed state per step, and any exact owner dependency still missing. Keep raw failures. If an owner offers no supported local cancellation path, isolate the smallest failing case, repair it in the existing RAB or Payments owner if possible and rerun. Separate local, provider and deployed evidence. Leave integration to Codex.
