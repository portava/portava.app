# Claude handoff · Back and exit controls for three shared links

Own the three remaining local navigation checks below. Work from the local combined commit `e5bb9720200d4f9960cf59bdc3527a2ad90f1fbd` in an isolated branch from `/Users/areyouok/build/rumazi-pr832`. Keep the active checkouts, other Claude branches and existing evidence intact. Use only synthetic fixtures. Codex owns Discovery, integration and documentation. The separate RAB chat owns the deadline work.

The [frozen navigation report](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/after/report.md#L101) identifies `cold-back-profile`, `cold-back-memory` and `moment-no-exit`. I checked the combined source and the earlier handoffs. The app still contains the paths below. Actual delivery by the operating system remains unverified. Reuse existing navigation inventory and previous stamp, drawer, Passport People and Memory session results. Skip any case a later commit demonstrably closes.

## Inspect and reproduce before editing

Paths are under `travel-buddy-standalone`. Verify the current route registration, parent layout and any supplied navigation history. The root layout at `app/_layout.tsx` disables headers by default. Use the existing Passport fallback in `app/passport/[username].tsx` around lines 77–79 as a reference. Preserve the current destination if it is already correct.

| Shared entry | Current source to check | Required mounted checks |
| --- | --- | --- |
| Public profile | `app/u/[username].tsx` lines 791 and 811 call `router.back()` directly | Header in normal, private and unavailable states. Acknowledged block exits once. Failed or cancelled block stays in place. |
| Memory | `app/memory/[id].tsx` lines 182, 302 and 315 use the same call after deletion, on errors and in the header | Loaded, signed out, missing or withdrawn, and retryable read failure. Verify acknowledged deletion, refusal, retry and late response after leaving. |
| Shared Moment | `app/shared-moments/[id].tsx` lines 63–100 show a header only for preview and detail. Leave uses a bare back action. | Exit during a pending read, error with Retry, unavailable invitation, preview and detail. Leave only after acknowledgement. Preserve Join, Retry and existing access decisions. |

1. Mount the real screens twice per affected path, with history and with an empty stack. Verify the real header or pressable by its accessible name and role. If a test double ignores Stack.Screen options, exercise the actual header callback. Demonstrate the current failure before making a repair. A static checker hit alone cannot establish a broken interaction.
2. With history, return once to the previous screen. On an empty stack use the app's established safe root replacement. Confirm the destination exists, avoids a back loop, respects signed-out routing and carries no private record IDs. Give users a visible accessible escape from loading and unavailable states. Avoid duplicate native and custom headers. Preserve dismissal and platform Back behavior.
3. Keep all repairs in these three screens and their adjacent tests. Reuse an existing navigation utility if one matches. Preserve existing ownership, account-change guards, privacy and mutation acknowledgement. Do not edit shared layouts, route registries, authentication, servers, payments, migrations, feature flags, the frozen checker or shared census files. Return moved citations as a separate note.

## Verification and return

From the mobile package, run the affected suites, including the existing profile, Memory detail and Shared Moment participation tests. A starting command is

```sh
node node_modules/jest/bin/jest.js --runInBand --watchman=false --detectOpenHandles --runTestsByPath app/u/__tests__/*.component.test.tsx app/memory/__tests__/memoryDetail.*.component.test.tsx app/shared-moments/__tests__/*.component.test.tsx
npm run -s typecheck
npm run -s typecheck:tests
npm run -s lint:mocks
```

Check lint on touched files. Return the base and final commits, changed files, red and green commands and raw logs, and a case table for both stack conditions. Identify any already-correct behavior, remaining device-only checks and precise dependencies. Keep local navigation evidence separate from OS link association, actual cold starts and device accessibility. Leave merging, pushing and release decisions to the owner. Ranking stays in shadow mode and live rescue stays off.
