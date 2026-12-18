# Claude handoff · Carry the selected place or photo into Ask Compass

Take only the Media World → Compass handoff in `/Users/areyouok/build/rumazi-pr832`. Use an isolated branch from combined commit `a9a737a2cb6d0ea6170a0d6bfa4da0fa07b4e719`. Inspect later commits first. Return a matching fix and evidence if one already exists. Preserve prior branches, work and logs.

## What is new

The earlier `c158ad768` fix verified View Place and the viewer callback's entry entity. The route discards that callback value. In [two mounted reproductions](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/media-compass-dec18/compass-verified.log), pressing “Ask Compass about this place” on An Thuong and “Ask Compass” on a staged photo each pushed `/(tabs)/ai` with empty parameters. No Compass question was supplied. The [test cases](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/media-compass-dec18/compass-verified.tsx) reuse the setup in [MediaWorldShell.component.test.tsx](../../travel-buddy-standalone/src/features/media/__tests__/MediaWorldShell.component.test.tsx). Replace diagnostic printing with assertions when adding coverage. The tests stop at navigation. Extend them through the existing Compass receiver with a mocked transport.

## Repair and acceptance

1. Trace [MediaPlacesScreen](../../travel-buddy-standalone/src/features/media/screens/MediaPlacesScreen.tsx) to [MediaWorldShell](../../travel-buddy-standalone/src/features/media/screens/MediaWorldShell.tsx), and [the perspective screen](../../travel-buddy-standalone/src/features/media/screens/MediaPerspectiveViewerScreen.tsx) to [its route](../../travel-buddy-standalone/app/media-perspective/[id].tsx). Preserve the generic Compass shortcut, View Place, reputation, existing callback semantics and navigation history.
2. Reuse the [MediaActionRail](../../travel-buddy-standalone/src/features/media/components/MediaActionRail.tsx), existing prompt constants and [Compass receiver](../../travel-buddy-standalone/app/(tabs)/ai.tsx). The receiver automatically submits a nonempty `prefillMessage` once. The API accepts a media UUID and resolves viewer-eligible facts through `artifacts/api-server/src/compass/CompassMediaContext.ts`. No direct send from Media, new service or change to AI consent.
3. For a permitted public place, carry a meaningful question about that place using approved visible context. A place ID, zone, person, event or trip ID can never stand in for a media UUID. For a perspective, bind the active media at tap time, including after paging, using a neutral prompt. Preserve the distinction between entry entity and current photo. Do not insert private labels, exact coordinates, signed URLs, captions, arbitrary descriptions or personal details into prompts, navigation or telemetry. Avoid treating a display name as a command. Where safe context is unavailable, use an honest unavailable state without sending or opening a misleading generic chat.
4. Check permitted place, cached or withdrawn data, label-only zone, missing context, invalid ID, initial photo A then B, a non-place collection and a stale tap after viewer switch or blur. Assert one correct handoff per intentional press, handling a pending answer, a repeat visit and changed account. Prove the receiver forwards the right media and clears consumed params. Keep the existing generic launch, Passport flow and View Place regressions green. Preserve existing authorization, source eligibility and flag behavior. Keep changes local to these media producers and their tests. Report a receiver or API dependency separately if necessary.

From `travel-buddy-standalone` run the new cases and affected tests, including

```sh
node node_modules/jest/bin/jest.js --watchman=false --runInBand --runTestsByPath src/features/media/__tests__/MediaWorldShell.component.test.tsx src/features/media/__tests__/MediaPerspectiveViewerScreen.video.component.test.tsx src/components/media/__tests__/WatchItemOverlay.contextPress.component.test.tsx 'app/(tabs)/__tests__/ai.viewTargets.component.test.tsx'
npm run -s typecheck
npm run -s typecheck:tests
```

Return the local branch, base, commits, changed files, exact commands, raw results and limitations. Use only synthetic fixtures. No live model calls, pushes, merges, shared roadmap or feature-switch edits. Leave ranking in shadow mode, live rescue off and RAB release gates open.
