# Trip timing rehearsal

[Chat 14 measurements](https://github.com/portava/portava.app/blob/1db077796731b4ee3ec704d5888203986d293898/docs/qualification/claude-trip-timing-handoff.md) compare two changed files on the release baseline in a simulator. They do not establish the performance of the combined candidate.

* Keep the Discovery and profile fixes from 7213553df and 7183ddcc3. The profile must retry a failed read. Exclude 67efecc17.
* Open recent-place reads with the picker and share concurrent requests only within one viewer session and revision. Keep Trip Detail plan, feasibility, decisions and Safe Return reads scoped to that viewer.
* Continue per-category reads. The batch interface lacks the current context and age filters. Require equivalent viewer filtering and partial-result behavior before switching.
* Keep the single request deadline. A failed token lookup before dispatch can be reported as unsent. After dispatch an interrupted reply leaves the outcome unknown.

## Diagnosing a slow token lookup

For a separate development run with synthetic accounts, set `EXPO_PUBLIC_TRACE_TOKEN_WAIT=1` when bundling. Record the React Native performance timeline while repeating one action at a time. Inspect `rumazi.token.ready` and `rumazi.token.unavailable` in User Timing and compare the end of the wait with the network start. The latter label includes cancellations and missing sessions. Verify the reason before classifying a timeout. These measures cover only calls through `fetchOwnedApi`. They carry no request path, account, token or body. Disable the flag after diagnosis.

## Certification remains open

Use the [frozen phone checklist](https://github.com/portava/portava.app/blob/1be06ccce478973cce0352a69f600698ad6eb0c0/travel-buddy-standalone/app/trip/__tests__/timing/simulator/device-checklist.md) and its matching lab tools. Run the release builds without developer tracing on one older and one current phone per platform. Record the exact candidate, failures, each visit over one second and the first late request where observable. Keep diagnostic samples separate from certification.
