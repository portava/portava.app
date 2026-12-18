# Daily Brief · Retire stale reads and withdrawn access

Work on a separate Claude branch based on combined `2c06d337cb21fc64914fb08d04c476df5abdfc7b` or a descendant. Check for a newer equivalent fix first. This task concerns the Daily Brief reader in trip detail and trip chat. The Trips editor, generated headers and account cleanup have separate owners.

## Two new failures

The [11 existing tests](../../travel-buddy-standalone/src/components/__tests__/DailyBriefCard.tmLive.component.test.tsx) passed, including acknowledged actions, receipt mismatch, refusal and dismissal. Preserve that work at `de0f6e6b9`. [Two new mounted cases](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/account-post-progress-dec18/brief-exact.tsx) failed with the real mobile intelligence service and synthetic fetch responses. [Exact results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/account-post-progress-dec18/brief-exact.log) use the actual [refresh refusal shape](../../artifacts/api-server/src/routes/dailyBrief.ts#L958).

1. Trip B rendered. Trip A’s earlier GET then replaced B and published A's gap day through the parent callback.
2. Refresh returned HTTP 200 with `{"access":"access_denied","brief":null}`. An old suggestion and its quick action remained available.

## Deliverable

- Extend the existing [DailyBriefCard](../../travel-buddy-standalone/src/components/DailyBriefCard.tsx) and its tests. Scope load, foreground GET, refresh, dismissal and quick-action results to the current viewer, trip, day, invocation and access. Retire obsolete work when leaving, switching or reopening. The newest valid result must survive out-of-order replies. Exercise same-trip new dates and A to B to A.
- On authoritative loss of membership, retire private suggestions, actions, notes and gap-day data immediately. An older success must never restore them. Preserve the difference between access refusal, unavailable membership and a retryable network failure. Verify the current [gap callback](../../travel-buddy-standalone/app/trip/%5Bid%5D.tsx#L208) clears only this card's prior contribution. Test both compact and expanded behavior.
- Inspect the [existing weather fallback](../../travel-buddy-standalone/src/services/intelligence.ts#L43) for cross-account or wrong-day reuse. Demonstrate a failure before changing it. Retire unsafe cached values on account and access changes without touching unrelated storage. Respect the existing server’s active-trip selection semantics. Report a distinct server defect separately.
- Add the two cases above to the existing suite, remove reliance on retired results and run focused service and mounted regressions including trip detail and chat. Verify the refresh button is separately named and operable without collapsing the card. Preserve server acknowledgement before navigation. Run the mobile production type check and provide exact commands, counts, raw logs, branch and commit. Use local fixtures only.

Limit changes to the Daily Brief component, related test files, the intelligence service and a narrowly necessary gap callback change. Do not change `app/trip/edit.tsx`, `app/trip/new.tsx`, `src/services/trips.ts`, shared checkers, backend, migrations, roadmap, RAB or Payments. Keep live rescue off and ranking in shadow mode. No merge or deployment.

Run from the mobile directory

```sh
node node_modules/jest/bin/jest.js --watchman=false --runInBand --runTestsByPath src/components/__tests__/DailyBriefCard.tmLive.component.test.tsx
```
