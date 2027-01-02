# Claude handoff · Live Pulse opens the selected trip’s Circle

Work only on the **Open Circle** action on a live trip gathering card and its focused mobile tests. Use an isolated branch from the combined candidate `ccfb5c018c97e9430ca54c8499ec8a4280604be8` or a descendant with the same behavior. Check for a later equivalent fix first. If one exists, return its commit and evidence and stop.

## Reproduced on December 18

[Two mounted presses failed](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-trip-circle-dec18/circle-entry.log) for distinct trips. Both preserved the UUID in `contextId` and opened `/circle`, which reads only `tripId` and displays the viewer’s personal Circle. The [16 controls passed](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-trip-circle-dec18/README.md), including ordinary trip and trip-request routing, RSVP outcomes, Circle invitations and context settings. These earlier checks never exercised the live gathering action.

- The [Pulse server](../../artifacts/api-server/src/routes/pulse.ts) builds `circle:<trip UUID>` from current trip presence. Its `item_id` is the trip UUID and the primary action is `navigate_circle`.
- The [landing screen](../../travel-buddy-standalone/app/(tabs)/index.tsx) renders [LivePulseRail](../../travel-buddy-standalone/src/components/LivePulseRail.tsx) and the [live card](../../travel-buddy-standalone/src/components/LivePulseCard.tsx). Scope the repair to that card. The map has a different component with the same name.
- [CircleCompassSuggestions](../../travel-buddy-standalone/src/components/CircleCompassSuggestions.tsx) already routes active gatherings to [circle-presence](../../travel-buddy-standalone/app/circle-presence.tsx). Reuse that destination and its existing checks. [Personal Circle](../../travel-buddy-standalone/app/circle.tsx) and the rail’s empty-state link must remain unchanged.

## Acceptance

1. Adapt [these two failing cases](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-trip-circle-dec18/circle-entry.tsx) into [the existing card suite](../../travel-buddy-standalone/src/components/__tests__/LivePulseCard.planHandoff.component.test.tsx). Verify a tap opens `/circle-presence` exactly once, with `contextType: 'trip'` and the selected `item_id`. Include a recycled card switching trips. Never pass the composite card ID, a previous trip, a host flag or implied sharing consent.
2. Verify the existing destination reads the selected trip. Confirm opening the card does not opt anyone into sharing, issue a check-in, edit a meeting point or generate a positive ranking outcome. Test a missing or inconsistent context without opening a different trip. Keep existing permission checks and session behavior.
3. Run the focused mobile suites locally from `travel-buddy-standalone`. Include any new tests you add.

```sh
node node_modules/jest/bin/jest.js --watchman=false --runInBand --runTestsByPath \
  src/components/__tests__/LivePulseCard.planHandoff.component.test.tsx \
  src/components/__tests__/PulsePeopleNavigation.component.test.tsx \
  app/__tests__/circlePresence.settingsRouting.component.test.tsx
git diff --check
```

Return the branch, commit, files, exact test counts and any residual issue. Leave integration to Codex. Preserve the existing Circle controls, Featured, Compass Sense, account deletion, RAB and payment work. Keep ranking in shadow mode, live rescue off and release gates open. No deployment or live writes.
