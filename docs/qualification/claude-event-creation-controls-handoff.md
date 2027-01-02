# Claude handoff · Create and edit Events with a screen reader

Take only the **eight Events controls in roadmap item 40**. Use a separate local branch and isolated checkout based on combined commit `fdcccf23a00606f98f9cde261c099b4c026daf07` in the existing Git repository at `/Users/areyouok/build/rumazi-pr832`. This is a local commit. Keep both active Codex checkouts untouched. Use the existing app dependencies and fixtures. Preserve the current implementation and other people's edits.

## What remains

The [existing independent inventory](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-creation-controls-dec17/combined-final/accessibility.csv) flags these eight controls as open. The two files match the scan at `352497b7c`. Both entry paths are wired. Search and Live Pulse open the wizard. Events list and event detail mount the sheet. I checked the call sites and the controls. The sheet and wizard already name their waitlist, chat and identity switches. Leave those six completed markers alone.

Before modifying code, compare the latest shared work and any in-progress Claude assignments with these two files. If an equivalent repair already exists, return its commit and applicable evidence. If it covers only part, do the remainder. Verify each finding in a mounted test before changing it. Reuse existing components and callbacks.

### Full-screen wizard

File `travel-buddy-standalone/app/events/create/index.tsx`, blob `9c90df2463945e6b5609685497d484c84424aba0`.

| Line | Existing behavior | Acceptance check |
|---|---|---|
| 672 | The header arrow calls `handleDiscard`. | Name the action appropriately. Preserve immediate exit on an empty form, the unsaved changes dialog, cancel, and retained saved drafts. |
| 679 | The header save action shows an icon or spinner. | Expose Save draft, disabled and busy state. Blank titles and repeat activation during a save must not submit. Only an acknowledged save can show success. Check failure and retry. |
| 712 | Cover selection wraps the removal button. | Make choosing and replacing the cover distinct accessible actions from removal. Preserve the visual arrangement and disabled state during upload. |
| 727 | The close icon removes the cover. | Independently focusable. Removing clears the selection exactly once without opening the picker. Preserve loading and error behavior. |
| 794 | Each suggestion has an icon to dismiss it. | Include the category in the name. Dismissing one must neither select it nor remove another. Preserve the separate apply action. |

### Create and edit sheet

File `travel-buddy-standalone/src/components/EventComposerSheet.tsx`, blob `5c2d2fc84b7d47b2665b0991bb5af35b924c0c3c`.

| Line | Existing behavior | Acceptance check |
|---|---|---|
| 423 | Header close calls `onDismiss`. | Give the action a distinct name and button role. Dismiss once without publishing or updating. |
| 488 | Cover remove appears when an upload is idle. | Verify image and video removal, existing failed-image handling and no removal while uploading. |
| 543 | Editing major fields can offer a header update. | Dismiss the suggestion separately from Update. No regeneration, lost edits, or closing the sheet. Preserve the existing Update action. |

## Scope and verification

Limit changes to those two components and their focused tests. Reuse `app/events/__tests__/create.*`, `src/components/__tests__/EventComposerSheet.heicRejection.component.test.tsx` and `src/__fixtures__/accessibilityGroup.ts` under `travel-buddy-standalone`. Use real native controls with accessible role and name queries, `expectSeparateAction`, state assertions and effect counts. Keep the tests for existing draft payloads, invitees, location, consent, structured input and media rejection intact. No changes to the checker, reports, shared mocks, API, navigation, media services, feature flags or release gates. Keep ranking in shadow mode and live rescue off.

Run in the isolated checkout. Include any new focused suites in the globs below.

```sh
cd travel-buddy-standalone
node node_modules/jest/bin/jest.js --watchman=false --runInBand --runTestsByPath app/events/__tests__/create.*.component.test.tsx src/components/__tests__/EventComposerSheet.*.component.test.tsx
npm run -s typecheck
npm run -s typecheck:tests
npm run -s lint:mocks
git diff --check
```

Return the base and result commits, a branch or patch, a row for each marker with its disposition and covering test, exact commands and sanitized results. Report any citation shifts to Codex for integration. Keep native VoiceOver and TalkBack traversal open. Do not merge, deploy, or activate any features.
