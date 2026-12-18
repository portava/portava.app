# Claude handoff · Keep a correct media count across a failed cleanup and retry

Take only this part of roadmap item 5. It can run independently of Claude’s RAB-05 task and Codex’s Trips work. Use a separate Claude chat and an isolated local branch. Do not edit either active checkout.

## Evidence and scope

Start from **`54de7162987dc32d30acbae67b83ce1be027d259`** in the local repository `/Users/areyouok/build/rumazi-pr832`. This is the combined candidate. The PR branch alone lacks the current deletion owner. Verify that `c309cf64db1e79ba2c661baf93f0bc622aac0828` is an ancestor. Read [the existing 4370 results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/admin-progress-dec17/README.md) and [fixture commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/admin-progress-dec17/COMMANDS.md). Reuse the 41 database checks, the acknowledged post retry and the earlier operator and terminal receipt work. Leave 4040, 4043 and 4370 intact.

The following paths are under `artifacts/api-server/src/` on that candidate.

- `services/accountDeletion/accountMediaDeletion.ts` lines 128–131 and 144–177 verify each deleted media row, increment a local counter and return it after every page and the final empty check succeed.
- `services/accountDeletion/AccountDeletionService.ts` lines 503–516 and 554–562 send the failed attempt’s counts to the existing receipt writer. The media counter is assigned only after the entire media call returns.
- `test/accountDeletionMediaLifecycle.test.ts` lines 125–141 already cover a 101-asset limit and a 26-asset second-page failure. They verify the remaining asset and withholding of Auth. They do not assert the acknowledged count on the failed attempt and original final receipt. `test/db/accountRecovery.db.test.ts` exercises the 4370 accumulator with supplied deltas. Check the actual path between those owners.

**Question to settle** — If 25 rows have returned verified deletion receipts and page two fails, does the original receipt eventually record all 26 after the operator retries, or only the final row? This gap was identified by source inspection. Reproduce it first. If the combined owner already handles it, supply the precise passing regression and stop there.

## Required result

1. Extend the existing 26-asset case. Check that the failed attempt reports exactly 25 acknowledged removals to the correct request. The last asset remains and neither Auth nor terminal success is dispatched. Retry explicitly against the same request and generation. Only the remaining asset contributes to the second attempt. Verify the durable final receipt contains 26 and a duplicate acknowledgement cannot increase it.
2. Extend the current 101-asset bounded pass to check 100 acknowledged, then one, then 101 total. Test a second-row failure within a page, a lost or mismatched row reply, and a late reply after cancellation. Count only fully validated removals. Do not infer a deletion from a missing row, a storage request, a timeout or a smaller inventory. Preserve unresolved status when the outcome is unknown.
3. If reproduced, make the smallest repair in the two existing service files. Preserve the existing successful numeric return, failure semantics, cleanup limits, owner and uploader checks, derivative holds and retry restrictions. No double counting when an entire pass succeeds. Use the existing receipt writer. Avoid parallel ledgers, schema changes, automatic retry or extra destructive calls. Keep the count specific to this attempt, excluding unrelated users, stale tokens and previous generations.
4. Reuse `test/helpers/accountMediaDeletionFixture.ts` and `test/helpers/accountDeletionAuthorizationFixture.ts` if needed. Verify both the actual service output and the 4370 result on a disposable local PostgreSQL fixture. Prefer a single integrated test. If the two fixtures must be bridged, pass the real captured deltas unchanged and label that boundary. Do not hand-author expected deltas as inputs to the writer and call it end to end.

## Run and return

From the isolated checkout, use the project’s existing dependencies. Start with the focused synthetic suite.

```sh
cd artifacts/api-server
env NODE_ENV=test SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
  RAB_LIVE_RESCUE_ENABLED="" EVENT_MENU_RANKING_MODE=shadow \
  node --import tsx/esm --test src/test/accountDeletionMediaLifecycle.test.ts
```

Run the affected `accountRecovery.db.test.ts` cases using the existing disposable database setup, then the affected type and registration checks. A skipped database test is still open. Return a small branch or patch, base and result SHAs, exact commands, raw sanitized logs, and a table of first attempt, retry and terminal counts. Separate observed failures, fixes and remaining limitations.

Only use synthetic accounts and local fixtures. No real deletion, remote database, live Auth or Storage, device use, credentials, migration, rollout, branch merge or configuration change. Keep worker settings unchanged, rescue off, ranking in shadow and release gates open. Leave shared documentation, roadmap, RAB, Payments and Trips to their current owners. Report any moved citation anchors to Codex for integration. Process death before durable progress, unknown historical totals and production verification remain separate.
