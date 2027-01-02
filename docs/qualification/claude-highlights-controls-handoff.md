# Claude handoff · Eleven controls in Highlights

Finish the local Highlights part of roadmap item 40. This is an independent mobile assignment. Use a separate chat from RAB-05 and account media receipts. Codex retains Trips, the inventory and roadmap.

Start on a separate local branch in an isolated checkout of **`54de7162987dc32d30acbae67b83ce1be027d259`** from `/Users/areyouok/build/rumazi-pr832`. Use that combined candidate because HighlightViewer differs on the PR branch. Leave both active Codex checkouts alone. The [earlier inventory](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-creation-controls-dec17/combined-final/accessibility.csv) has 11 open markers in these three files. Their contents match the scan at `352497b7c`. I checked each control in source. Reproduce the actual user-visible gaps in mounted tests before editing. Keep any independent control that already works and record the evidence.

## Only these files and their focused tests

All three are under `travel-buddy-standalone/src/components/`.

| Existing file | Controls to check | Required behavior |
|---|---|---|
| `HighlightViewer.tsx` | 6 markers at 617, 621, 628, 634, 683 and 703 | Owner Add and Close, previous and next tap areas, like toggle and Reply. Give each available action a separate accessible name and role. Announce the correct toggle state including rollback. Retain press, hold, pause and release behavior. Respect the first and last item and reference mode. |
| `HighlightComposer.tsx` | 4 markers at 266, 298, 348 and 358 | Close, remove attached media, choose location and clear location. The clear action is inside the picker button. Make the two actions separately focusable. Clearing must never open the picker. Honor the current submitting state for both and preserve the upload receipt and publication retry rules. |
| `HighlightViewersSheet.tsx` | 1 marker at 59 | Give the visible close icon a distinct action. Confirm a single dismissal for loaded, empty and unreadable states. Preserve the current audience checks and the distinction between unreadable and zero viewers. |

## Evidence to return

1. Reuse the current `HighlightViewer.engagement`, `HighlightViewer.pin`, `HighlightViewer.archive`, `HighlightComposer.*` and `HighlightViewersSheet.unreadable` component suites and their fixtures. Use role and accessible-name queries, state assertions and interaction checks. A test ID alone cannot establish accessibility. Verify visibility and owner restrictions for the same actions. Avoid a duplicate focus stop on decorative backdrops.
2. Keep the changes within those components and their existing mounted tests. Preserve appearance, gestures, playback, privacy, retry behavior and navigation. Exercise a failed like, a successful response with an unreadable count, long press for the existing list, and a submission in progress. Do not add a service, change backend behavior or edit the accessibility checker.
3. Run the focused commands below from the clean isolated checkout with the existing dependencies. Return the branch, base and result commits, sanitized log paths and a table mapping each of the 11 markers to its actual disposition and tests. Include unresolved items and any citation anchors Codex must move when integrating.

```sh
cd travel-buddy-standalone
node node_modules/jest/bin/jest.js --runInBand --watchman=false --runTestsByPath \
  src/components/__tests__/HighlightViewer.*.component.test.tsx \
  src/components/__tests__/HighlightComposer.*.component.test.tsx \
  src/components/__tests__/HighlightViewersSheet.*.component.test.tsx
npm run typecheck
npm run typecheck:tests
npm run lint:mocks
```

Leave physical VoiceOver and TalkBack traversal open. No edits to shared reports, Discovery filters, Trips, account deletion, Payments, RAB, deployment configuration or feature flags. Use only local fixtures. Keep rescue off and ranking in shadow. Return the work for review without merging it into either active checkout.
