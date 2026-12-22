# Claude handoff · Finish RAB-05 on the combined candidate

Take ownership of the **local integration and quoted-answer checks for roadmap item 39**. Work in the existing RAB chat. Codex owns Trips performance and the shared roadmap. Return one reviewable branch for this item.

## Start here

- Use the local repository at `/Users/areyouok/build/rumazi-pr832`. Create a separate branch in an isolated checkout of **`54de7162987dc32d30acbae67b83ce1be027d259`**, the combined candidate. Leave both active Codex checkouts untouched. If working away from this Mac, first confirm that exact object is available. It is local here.
- Reuse the [six existing RAB-05 commits](https://github.com/portava/portava.app/commit/7151771a0c00e1f5faef61dbae3d5da885e76deb) ending at `7151771a0c00e1f5faef61dbae3d5da885e76deb` on `origin/claude/review-rab-05-7151771a0`. The merge base is `a23bc1c7034cb55841dee45e7a634d49dd36021e`. A local merge preview was clean at tree `500e6d5a5af35902cdfffd05db7019336d0a4e49`. Verify that preview before integrating once on your branch. Skip equivalent work already present. Leave the competing RAB-ANSWER-1 variant out.
- Read the [existing delivery and logs](/Users/areyouok/build/rumazi-rab05-write-deadline/deliver/README.md), [prior failures](claude-r5-review.md#rab-answer-window) and [review](claude-post-r5.md#rab-deadline). The delivery used an older base and proposed Codex registration. This assignment transfers that local registration to you. Reuse its harness and earlier 686 mobile, 317 API, 42 database and 3 forced-wait plus 14 additional results for unchanged cases. Do not reapply patches or run a wrapper that rebuilds the older candidate.

```sh
cd /Users/areyouok/build/rumazi-pr832
base=54de7162987dc32d30acbae67b83ce1be027d259
donor=7151771a0c00e1f5faef61dbae3d5da885e76deb
git rev-list --count "$base..$donor"
git merge-tree --write-tree --name-only "$base" "$donor"
```

## Close the two remaining parts

1. **Register the existing unquoted owners.** The candidate has neither RPC. The donor keeps its SQL and rollback under `artifacts/api-server/src/test/db/proposals/`. Move them into `src/migrations/` under the API package and `db/rollback/` at the repository root. Reserve **4372** locally for this change and **4373** only if a separate quoted fix is justified. The candidate ends at 4371. Check current reservations and migration prefixes before use. If occupied, preserve the other claim, document the collision and use the next available local number. Keep historical migrations unchanged. Register the final file hash and dependencies in `src/lib/capability/v2MigrationContracts.ts`. Verify the actual capability guard before updating `src/test/fixtures/unappliedSchemaReads.json` for `rab_answer_open_request` and `rab_suggest_booking_changes`. Prove missing dependencies prevent writes. Check the installed signatures, execution roles, search paths and helper access. Reuse the existing routes, mobile controls and notification owners.
2. **Verify the quoted answer separately.** Follow `src/routes/rentABuddy.ts` through `rab_replay_quote_action` and `public.rab_quote_action`. [Migration 4259](../../artifacts/api-server/src/migrations/4259_rab_buddy_quote_revisions.sql#L107) checks time before the receipt and updates. A late write here is a hypothesis. Prove or disprove it with a deterministic database wait after the eligibility check and before the decision finishes. Use two connections and a fixture-only barrier. Capture evidence the wait occurred. Check the actual action names for Buddy acceptance and withdrawal and traveler confirmation. Keep release of an existing assignment separate. Use the existing quoted expiry, service-start, party, price, provider proof, revision and generation rules. If a late success reproduces, repair the existing owner in a forward migration with a matching rollback. Preserve replay of a valid original receipt after expiry. Do not route quoted actions through the unquoted function.

## Required local evidence

- Use a disposable PostgreSQL fixture with synthetic data and the registered migration chain. Reuse `deliver/harness/rab05-write-deadline.mjs`, `deliver/harness/rab05-rollback-check.mjs` and `src/test/db/rabAppointmentBridge.db.test.ts`. Run the existing 3 + 14 checks against the installed candidate. Record that these are the same cases under integration. Add only missing quoted regressions to the normal test runner.
- Test before, exactly at and after expiry using the database clock. Cover time passing during a blocked write, stale terms or revisions, wrong party, duplicate and competing answers, and a lost reply retried after expiry. Verify original booking, receipt, event and notice counts. A refused attempt must leave no partial changes, success signal or charge. Keep the existing expiry worker authoritative. Allow the still-valid case exactly once.
- Rehearse rollback with populated originals and replay after reapplication. Revert dependent route callers before dropping new functions. Prove missing RPCs fail closed in a separate negative test. Check restored definitions and grants, preserved history and no duplicate effects. Never touch a shared database.
- From `artifacts/api-server`, run `npm run check:migration-prefixes`, `npm run check:migration-session-state`, `npm run check:test-registration`, the affected route tests and `src/test/{capabilityRegistry,schemaColumnProductionScan,rabBookingTerms.native}.test.ts`. Record exact commands, counts, skipped cases, failures and any unchanged baseline separately. A skipped database suite is still open.
- Return base, donor and result SHAs, changed paths, migration IDs and hashes, installation and rollback order, red/green logs or evidence of correct existing behavior, and unresolved dependencies. Keep logs free of credentials and real traveler data. Leave merge into the combined candidate and roadmap edits to Codex.

No unrelated work on Payments, Trips, other Pulse features, the 4320 conflict, rescue cutoffs or ranking. Keep live rescue off, ranking in shadow mode and all release gates open. No deployment, live calls or shared configuration changes.
