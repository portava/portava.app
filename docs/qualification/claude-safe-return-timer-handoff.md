# Claude assignment · Recover an interrupted Safe Return timer

A traveler finishes setup. The app closes or loses a response between creating the timer and starting it. On reopening, can they tell what happened and resolve it without duplicating the timer, sharing again or moving the deadline?

Use a fresh private export of `631faca1a` from `/Users/areyouok/build/rumazi-pr832` under `/Users/areyouok/build/rumazi-safe-return-timer-lab`. Record the full revision. Reuse installed dependencies read-only. Stay in that lab. No Xcode, Metro, device, real contacts, external calls, live services, pushes, shared registration or numbered migrations.

## Existing owners

Read the local evidence for [setup](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-options/README.md), [sender controls](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-sender/README.md) and [plan deadlines](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-plan-timer/README.md). Preserve those fixes.

- In `artifacts/api-server/src`, inspect `routes/safeReturn.ts`, `services/safeReturn/SafeReturnService.ts` and `migrations/0102_safe_return_single_session.sql`. Confirm the actual local database definition. The index covers pending and active. The active-session read can return pending, active or missed. Creation and starting have separate receipts.
- In `travel-buddy-standalone/src`, trace `services/safeReturn.ts`, `components/safeReturn/{SafeReturnSetupSheet,ActiveSafeReturnCard}.tsx` and their existing helpers. Use `features/trips/planning/TripPlanSection.tsx` and the Layover card as integration consumers. Confirm what each consumer needs before changing it. The prompt suppression hook has its own meaning of active.

## Required evidence and repair

1. Use real mounted components and a disposable local API and PostgreSQL fixture. Hold or drop responses after creation commits, before start commits and after start commits. Discard all component and module state, restart the local worker, reopen under the same synthetic traveler and reread the authoritative record. Establish the exact baseline with failing tests for confirmed issues.
2. If the original timer is pending, show that monitoring has not started. Offer explicit recovery or cancellation of that same timer under the existing rules. Verify the reviewed end time, source, current account, contacts and permissions first. No silent start, extension, new timer, renewed consent or retransmission. If review is incomplete, require fresh review. Preserve the original deadline and airport rules.
3. An already active timer must recover its existing receipt. Offline or failed reads must remain visibly unresolved and retryable. Test expired pending state, a missed prompt, confirmation, cancellation and a newer session. Never reopen a closed timer or let an old reply change a new account or session. Check one second before, at and after the deadline against the documented owner rule. Record an unknown policy separately.
4. Race two workers on duplicate start, start versus cancellation and a delayed retry after a new timer exists. Verify committed statuses, timestamps, open-row counts and event history in both orders. Confirm pending work never produces a false monitoring or safe arrival claim. Keep the original single-session invariant and preserve historical records.
5. Run existing setup, timer, sender, expiry, Trips and Layover tests, affected mounted and API suites and type checks. Demonstrate restart through a new local process. Label component remounts separately from physical relaunch. Identify device-only checks.

Limit repairs to the existing Safe Return timer owners and focused tests. No changes to sharing grants, recipient tracking, notification production, Trips routing or feasibility, other mobile sheets, iOS, Events, RAB, Payments or flag settings. Stub outbound channels and use synthetic clocks and users. Keep live rescue off and ranking in shadow. If SQL is essential, deliver an unnumbered proposal with tested rollback. Return a report, reproduction commands, before and after evidence, separate test and minimal repair patches, SHA-256 manifest and open decisions. Codex owns integration.
