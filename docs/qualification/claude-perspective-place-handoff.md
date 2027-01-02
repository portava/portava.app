# Claude handoff · View Place in the media perspective viewer

Work on one new local repair in the World media viewer. Use an isolated branch from the combined commit `7264cc6eef9295482cc850f65e4dbe666b12efb0` in `/Users/areyouok/build/rumazi-pr832`. Its media viewer files are unchanged from `e5bb97202`. Check for later equivalent fixes first. Keep active checkouts and earlier reports intact.

## Why this is open

The [frozen navigation report](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/after/report.md) names `perspective-view-place`. In the combined mobile package, `src/features/media/screens/MediaPerspectiveViewerScreen.tsx` line 486 still uses the collection entity ID when the active media lacks a place. Lines 530 and 555–558 use that value for reputation context and View Place. The route in `app/media-perspective/[id].tsx` line 47 pushes a place detail screen. Yet `src/features/media/state/entryContextHandoffs.ts` lines 109 and 132 pass an experience or person ID. The media viewer accepts six entry kinds. A collection ID alone cannot establish that it represents a place.

## Boundaries

Own only the perspective viewer screen, its adjacent media tests and, if necessary, a small extension to the existing perspective state owner. No edits to the global router, media services, social lists, shared-link exits, Discovery screens, authentication, API, flags, census or roadmap. Use local synthetic fixtures. Read the current collection builder, handoffs, context graph and contributor reputation contract first. Preserve contributor attribution and existing withheld-location behavior. Never resolve a location by guessing or adding a per-item lookup.

## Reproduce and repair

1. Use the actual handoff builders and mounted viewer with the World shell enabled in a test fixture only. Prove which tap currently receives the wrong ID. Retain the exact callback argument and caller path. Distinguish fixture reachability from enabled deployment.
2. For place, map, people, trip, event and generic experience entries, verify a known canonical media place, a missing place and a withheld or ambiguous place using the app's actual representation. Preserve a legitimate canonical Place or Map fallback only where that projection proves it is allowed. Show no active View Place control for an unresolved destination. Check a non-place entity and a place with identical ID text.
3. Page between media with different places, then to an item without a place and back. Verify the accessible action and destination track the active item. Inspect the reputation subject ID contract independently before changing that value. Preserve the original Ask Compass context, existing context-sheet links, stamping, video behavior and collection filtering.
4. Repair the smallest demonstrated failure. Extend the existing mounted and Node tests. Keep prior Grid, image signing, Highlights, media count and video repairs intact. Do not repeat the earlier media benchmark.

From `travel-buddy-standalone`, run the new regressions and the affected checks, starting with

```sh
node --experimental-strip-types --test src/features/media/__tests__/entryContextHandoffs.test.ts src/features/media/__tests__/perspectiveViewer.test.ts
node node_modules/jest/bin/jest.js --watchman=false --runInBand --detectOpenHandles --runTestsByPath src/features/media/__tests__/MediaPerspectiveViewerScreen.video.component.test.tsx src/features/media/__tests__/MediaContextSheet.component.test.tsx src/features/media/__tests__/MediaWorldShell.component.test.tsx
npm run -s typecheck
npm run -s typecheck:tests
npm run -s lint:mocks
```

Return the local branch and base/result SHAs, red and green logs, per-kind case table, changed-file lint results and any moved citation locations. Leave integration, deployment and device checks separate. Keep ranking in shadow mode, live rescue off and RAB gates open.
