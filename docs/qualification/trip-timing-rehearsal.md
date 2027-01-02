# Trip timing rehearsal

[Chat 14 measurements](https://github.com/portava/portava.app/blob/1db077796731b4ee3ec704d5888203986d293898/docs/qualification/claude-trip-timing-handoff.md) compare two changed files on the release baseline in a simulator. They do not establish the performance of the combined candidate.

* Keep the Discovery and profile fixes from 7213553df and 7183ddcc3. The profile must retry a failed read. Exclude 67efecc17.
* Open recent-place reads with the picker and share concurrent requests only within one viewer session and revision. Keep Trip Detail plan, feasibility, decisions and Safe Return reads scoped to that viewer.
* Continue per-category reads. The batch interface lacks the current context and age filters. Require equivalent viewer filtering and partial-result behavior before switching.
* Keep the single request deadline. A failed token lookup before dispatch can be reported as unsent. After dispatch an interrupted reply leaves the outcome unknown.

## D4 shared plan read on the simulator

Chat 14 compared 8e1182b3b with 905739ae9 in 12 alternating rounds. All 24 launches succeeded with no JS errors. Every one of the 192 Trip Detail openings per version fetched the plan twice before and once after. All plan responses succeeded. Median total requests fell from 52 to 51.

| Privacy card fill | Before (ms) | After (ms) | Change in ms (99% interval by round) |
| --- | ---: | ---: | ---: |
| Repeat median | 468 | 406 | −61.8 [−79.3, −44.3] |
| Repeat p95 | 550 | 468 | −82.0 [−116, −22] |
| First median | 538 | 488 | −50.2 [−72.4, −0.3] |
| First p95 | 635 | 621 | −13.4 [−129, 48.1] |

The repeat median improved in all 12 rounds. The first median barely excluded zero. First p95, title, readiness, last commit and JS frame timing were inconclusive. This supports a faster privacy card on repeat visits. Whole-screen speed remains unproven.

The local server returned 12 plan items with a 20 ms delay. Earlier 404 runs are incomparable. Host load stayed above the target of 12. Low disk space interrupted the run after round two and the simulator restarted with the same bundles and harness. The local tripshare-all.ndjson SHA-256 is 0912a5b588768ea4c596d6dac8b17ec41debd5a9265c60ca949adf7385e5df9b. Recomputing the summary reproduced summary-all.md exactly.

Rehearsal integrated the change in 3c70a36f1. These measurements exclude subsequent card changes, D2, other D4 work and physical devices. Remeasure the combined candidate on phones.

## Diagnosing a slow token lookup

For a separate development run with synthetic accounts, set `EXPO_PUBLIC_TRACE_TOKEN_WAIT=1` when bundling. Record the React Native performance timeline while repeating one action at a time. Inspect `rumazi.token.ready` and `rumazi.token.unavailable` in User Timing and compare the end of the wait with the network start. The latter label includes cancellations and missing sessions. Verify the reason before classifying a timeout. These measures cover only calls through `fetchOwnedApi`. They carry no request path, account, token or body. Disable the flag after diagnosis.

## Certification remains open

Use the [frozen phone checklist](https://github.com/portava/portava.app/blob/1be06ccce478973cce0352a69f600698ad6eb0c0/travel-buddy-standalone/app/trip/__tests__/timing/simulator/device-checklist.md) and its matching lab tools. Run the release builds without developer tracing on one older and one current phone per platform. Record the exact candidate, failures, each visit over one second and the first late request where observable. Keep diagnostic samples separate from certification.
