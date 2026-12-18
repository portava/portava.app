# Claude handoff · Discovery filter selection for screen readers

Make the active distance, minimum rating and sort order clear to someone using VoiceOver or TalkBack. Limit this job to the 11 choices in the existing [FilterStrip](../../travel-buddy-standalone/src/components/discovery/DiscoveryCategoryTab.tsx#L91) and one focused mounted test file.

**Closed locally by Codex on December 17.** The [publication review](claude-github-review-dec17.md#discovery-filter-selection) confirmed no prior delivery. Keep this brief as the original acceptance scope. Avoid reassigning the implementation. VoiceOver and TalkBack checks remain open on physical devices.

## Original scope

The [original comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/combined-accessibility.csv) records three open A11Y-10 locations in this file. On both `e1d05ce1f` and the integrated base below, those three Pressable templates still express selection through styles. They render four distances, four rating choices and three sorts. The [Discovery screen](../../travel-buddy-standalone/app/(tabs)/discovery.tsx#L1079) mounts the strip. The existing [Nearest](../../travel-buddy-standalone/src/components/discovery/__tests__/FilterStrip.nearest.test.ts) and [sort](../../travel-buddy-standalone/src/components/discovery/__tests__/FilterStrip.sort.test.ts) tests exercise the press helpers. The Open now switch already has a label.

Use the local Git history in `/Users/areyouok/build/rumazi-pr832`. Start from integrated commit `0b03619f3e96730e78480c5acb53a0820020a76d` or its reviewed successor. Check for a newer fix or pending patch for these three locations first. If present, return its path and stop. If only a test is missing, deliver only that test. Use an isolated local copy and the existing dependencies. Keep both shared checkouts unchanged.

## Acceptance

1. Mount the real exported FilterStrip. Demonstrate the missing selected state with a focused failing test, then fix the three templates in place. Use the existing selection expressions, button roles, meaningful spoken names and selected states. Make “Any” and “4.5+” unambiguous when heard alone. Keep visible labels and layout intact.
2. Verify all 11 buttons by role and accessible name. Change the selected distance and rating, select and clear a sort, then rerender with the parent's values. Verify the previous selection clears and changing one group preserves the others. A null sort leaves all sorts unselected.
3. For Nearest, convey location required, locating and permission denied without relying on emoji. Preserve the existing permission or explanation action. Without coordinates, pressing Nearest must reach the existing callback and must not apply a sort. Check the busy state clears when coordinates arrive. Confirm Top rated and Most popular still work without location.
4. Run only the new mounted suite with the app’s Jest setup. From `travel-buddy-standalone` use the following command if you use this filename.

```sh
node node_modules/jest/bin/jest.js --no-cache --runInBand --runTestsByPath src/components/discovery/__tests__/FilterStrip.accessibility.component.test.tsx
```

Return one minimal patch, base SHA, exact command and before/after results. Leave physical screen reader verification open. Skip the broad audit, prior checker work, other A11Y-10 locations and unrelated tests. Leave filtering logic, permission requests, data fetching, the Open now switch, ranking and shared registries untouched. No device build, live services, push or deployment. Keep ranking in shadow, live rescue off and RAB gates open.
