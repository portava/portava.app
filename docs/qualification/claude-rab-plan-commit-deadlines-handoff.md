# Claude handoff · RAB service plan and coordinator deadlines

Take the **remaining outer transaction checks in roadmap item 39**. This is a follow-up in the existing RAB chat. Codex is handling Discovery and the shared roadmap. Return an isolated local branch, evidence and any precise open dependencies. Keep ranking in shadow mode, live rescue disabled and RAB release gates open. Use synthetic fixtures on a disposable local database only.

## Start with the combined app

Base the branch on `e5bb9720200d4f9960cf59bdc3527a2ad90f1fbd` from the local repo at `/Users/areyouok/build/rumazi-pr832`. Use a separate clean checkout. Leave the current PR, integration checkout and other labs untouched. Use an independent database and ports. Confirm the base includes `0988b5588` and `19dc328ab`. The GitHub RAB-05 review branch alone predates those changes.

Read the [returned findings, especially open items 1–4](/Users/areyouok/build/rumazi-claude-handoffs/20261217-claude-rab05-integration/RETURN.md) and reuse its [existing test harness](/Users/areyouok/build/rumazi-claude-handoffs/20261217-claude-rab05-integration/harness/rab05-write-deadline.mjs) in a fresh lab. Inspect newer commits and independent test results first. Skip any case already established under unchanged conditions. Existing migrations 4372 and 4373, the six original RAB-05 commits, ordinary quoted and unquoted database checks, HTTP withdrawal and prior rollback evidence are already integrated. Keep those historical files intact.

## Establish the exact remaining defect

A quoted decision can pass its final clock check in `public.rab_quote_action` and still be followed by writes in the enclosing transaction. This is an unconfirmed timing issue. Inspect the effective installed definitions through migration 4373 and actual route callers in `artifacts/api-server/src/routes/rentABuddy.ts`. Trace these paths in particular.

- The service acceptance in `4209_rab_service_plans.sql` calls `rab_plan_accept`.
- Full and partial confirmation in `4215_rab_required_roles.sql` uses `rab_plan_confirm` and `rab_plan_confirm_selection`. Include an earlier accepted leg while a later selected leg waits.
- Coordinator execution in `4218_rab_coordinator_owner.sql` uses `rab_owner_action`. Preserve prior successful steps, replay and release.
- Trace the deferred `layover_buddy_booking_guard` and migration 4306 cash response after the inner check. Cover each distinct reachable write boundary once. Distinguish a refusal at the last controllable write from a guarantee about physical commit time.

## Test, then repair only demonstrated failures

1. Use two independent connections and prove a real wait after the inner decision, with the wait point, observed database clock, governing deadline and final result recorded. Use the established rollback-only clock harness for exact equality. Cover before, exactly at and after each applicable expiry, service-start and proof boundary. Do not change owner policy.
2. Check each affected selection. An expired decision must leave no new acceptance, confirmation, partial plan, claim, receipt, event, notice or payment side effect. Preserve previous receipts and unrelated or completed legs. Replaying a previously committed response after the deadline must return the same result exactly once. Verify release, retries and the expiry worker.
3. Exercise the actual quoted accept and confirm HTTP handlers against the local fixture. Verify responses, state, idempotency and the refusal contract on a late write. Keep missing required definitions fail-closed. Reuse the existing withdrawal cases.
4. If a defect reproduces, fix it at the existing owner. Use the next available migration number after checking for conflicts on the current combined tree. Preserve signatures, permissions, data and receipt history. Include ordered registration, rollback and reapplication on populated fixtures. Keep unrelated migration, census, roadmap and Discovery edits out of this branch. Return any shared registration or citation changes that require coordinated integration as a separate patch.

## Return

Include base and result SHAs, changed paths, minimal red/green reproducer, applicable test commands, raw local results, migration and rollback hashes, and a case table distinguishing demonstrated fixes from behavior already correct. Run the affected RPC, route and integration suites and the repository migration and test-registration checks. Preserve prior evidence. Leave deployment, target checks, live settings, pushing and merging to the owner.
