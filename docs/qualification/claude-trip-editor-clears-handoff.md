# Trips · Save cleared dates and make the picker controls independently usable

Use the current combined candidate `2c06d337cb21fc64914fb08d04c476df5abdfc7b` or a descendant. Work on a separate Claude branch. Codex is changing account deletion and owns roadmap integration. Check for a newer equivalent fix first. Preserve unrelated work.

## Reproduced locally

On an existing trip dated January 10–13, 2027, pressing the date X shows “Add start & end dates”. Pressing Save changes omits both dates from the serialized patch. [Mounted result](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/account-post-progress-dec18/trip-clear-mounted.log) and [reproduction](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/account-post-progress-dec18/trip-dates-mounted.tsx) include all three passing destination controls. The test mounts the real screen with a mocked update service. It proves what reaches that boundary. Use the final test case as a starting point, without copying the three existing tests.

[Edit](../../travel-buddy-standalone/app/trip/edit.tsx#L258) converts null to undefined. [updateTrip](../../travel-buddy-standalone/src/services/trips.ts#L336) skips undefined. The existing [PATCH owner](../../artifacts/api-server/src/routes/trips.ts#L910) preserves omitted dates and accepts explicit null. The [accessibility inventory](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/resumed-events-and-gems-dec17/verified-candidate/accessibility.csv) flags eight locations under A11Y-08, A11Y-13 and A11Y-17 in edit and [new](../../travel-buddy-standalone/app/trip/new.tsx). The clear controls are unnamed and nested inside the two picker buttons.

## Scope and acceptance

1. Fix explicit clearing against the opened trip. Cover both dates, clearing one endpoint where supported, a subsequent replacement range, an undated trip and an unrelated edit. Preserve the existing title-only patch and avoid overwriting a newer schedule when the owner never changed the dates. Keep the creation contract unchanged. Narrow the update input if needed.
2. Verify the serialized service request and a fresh authorized read after save. Exercise a rejected save and retry, late replies after a viewer or trip change, and show success only after acknowledgement. Keep the server’s existing schedule, permission and review rules. Report any server mismatch separately with proof.
3. In both screens, make the date and destination open and clear actions separate, named, accessible controls with sufficient touch targets. Clearing must not also open a picker. Preserve required destination validation, geo binding, join/discovery choices, calendar behavior, and styling. Keep date defaults on new trips intact.
4. Add focused mounted and transport regressions in the existing suites. Run the editor, trip creation and service checks locally, the mobile production type check, and the existing accessibility comparison for the eight locations. Document any existing blocker. Keep physical VoiceOver and TalkBack checks separate.

Start from the mobile directory with

```sh
node node_modules/jest/bin/jest.js --watchman=false --runInBand --runTestsByPath app/trip/__tests__/tripEdit.destinationGeo.component.test.tsx app/trip/__tests__/tripEdit.joinAndDiscovery.component.test.tsx app/trip/__tests__/tripEdit.readFailure.component.test.tsx src/components/__tests__/TripCreate.destinationGeo.component.test.tsx
```

Limit changes to the two screens, the mobile Trips update input if required and focused tests. No migration, server edits, deployments, policy changes, shared checker changes, roadmap edits or merges. Leave RAB and Payments alone. Keep rescue off and ranking in shadow mode. Return the branch, commit, exact commands, raw before and after results and limitations.
