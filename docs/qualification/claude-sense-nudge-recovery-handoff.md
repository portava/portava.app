# Claude handoff · Compass Sense recent nudges

Take only the recent nudges panel in Compass preferences. Use an isolated local branch from `ccfb5c018c97e9430ca54c8499ec8a4280604be8` in `/Users/areyouok/build/rumazi-pr832`. Check for a newer fix first and return matching evidence if it already exists. Leave the account recovery work and other checkouts intact.

## Confirmed failures

The [six mounted cases](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/sense-nudges-dec18/sense-cases.tsx) use the existing Sense test setup. [Four failed and two passed](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/sense-nudges-dec18/sense-actions.log).

* The initial read was delayed. Check now finished and its newer reload observed Compass off. The panel hid, then the old response restored a tappable nudge.
* The [server test](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/sense-nudges-dec18/sense-writer.log) passed with the existing `leave_earlier` response `/route-plan/rp-1`. The panel sent that path straight to the router. The app owns `/route/rp-1`. Stored Circle trip and event links also missed their existing Circle Presence routes. The Circle samples are compatibility fixtures. Current route and event controls passed.

This assignment is separate from the completed Compass controls and the Media → Ask Compass handoff. It does not change notification policy.

## Acceptance

1. Extend [SenseNudgesPanel](../../travel-buddy-standalone/src/features/live/SenseNudgesPanel.tsx) and its [existing mounted tests](../../travel-buddy-standalone/src/features/live/__tests__/senseNudges.component.test.tsx). Trace [the reader](../../travel-buddy-standalone/src/features/live/senseNudges.ts) and [the parent](../../travel-buddy-standalone/app/compass-preferences.tsx). Reuse the app's viewer and request ownership checks. A later reload, off state, account change, sign-out, blur or unmount must retire stale results and taps. Cover switching away and back to the same account, stale success and error, delayed check, retry and re-enable via a fresh permitted read. A retired check cannot trigger a new load for another viewer.
2. Use the existing [notification route normalizer](../../travel-buddy-standalone/src/lib/notificationRoute.ts) for supported stored URLs. Make unsupported, malformed, missing or unusable actions readable and inert. Keep accessible action semantics for current rows. Verify the exact target and one push per press, including legacy leave-earlier, Circle trip and event, current event, trip, meetup and route links. Preserve Check now suppression details, partial-source failures and retry. Prevent duplicate concurrent checks.
3. Keep scope to the panel, nearby tests and the smallest necessary lifecycle wiring. Reuse existing owners and test seams. No new services, shared normalizer changes, migrations, server changes, historical data rewrites or broad navigation edits. Keep the recent-nudges read independent of the Media, country-guide, Telegraph, Memory and admin assignments.

From `travel-buddy-standalone` run the focused cases, affected suites and project checks.

```sh
node node_modules/jest/bin/jest.js --watchman=false --runInBand --runTestsByPath src/features/live/__tests__/senseNudges.component.test.tsx src/features/live/__tests__/senseCheckHonesty.component.test.tsx
node --import tsx --test src/lib/__tests__/notificationRoute.test.ts
npm run -s typecheck
npm run -s typecheck:tests
```

Return branch, base and commit IDs, changed paths, commands, raw before and after results and limitations. Use synthetic local fixtures. No live checks, remote writes, push, merge, shared roadmap or gate changes. Keep live rescue off, ranking in shadow mode and RAB release gates open.
