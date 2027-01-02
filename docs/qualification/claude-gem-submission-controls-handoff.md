# Claude handoff · Hidden Gem submission

Take the **six open controls in the two Gem submission flows** from roadmap item 40. Work on a separate branch in an isolated checkout based on local combined commit `a616a724a43dc8c5d3311783c31a9b228f5fac4b` in `/Users/areyouok/build/rumazi-pr832`. The Git repository on the Mac contains this commit. Leave both active Codex checkouts alone.

I compared the [independent accessibility inventory](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-creation-controls-dec17/combined-final/accessibility.csv) with the mounted entry paths and current source. Both files match the scan at `352497b7c`. The wizard is reached through Create and Gems. The media form is mounted by `app/media/add-gem.tsx`. The existing layover switch, return handling, city checks and media rejection have prior work. Preserve those repairs.

First check shared and in-progress Claude changes. Skip any behavior already covered by equivalent implementation and evidence, and identify its commit. Reproduce the remaining issues with focused mounted tests before editing.

## Change only these components and their focused tests

Paths below are relative to `travel-buddy-standalone`.

| File and line | Specific check |
|---|---|
| `src/components/media/AddGemForm.tsx` 516 | The selected place and clear icon are nested. Make choosing or changing the linked place independently focusable. Keep the selected place identifiable and preserve the existing choice about overwriting entered text. |
| Same file, 533 | Make clearing the linked place a sibling action. Pressing it must leave the picker closed. Verify that the next submission has no stale canonical ID, latitude, longitude, country or district from the removed selection. Keep the traveler's name for the place, city and other typed fields. Reselect a different place and check its values. |
| Same file, 412 | Give media removal a name and button role. Exercise both image and video. Check the exact current item removed, step availability and no accidental opening of the media picker. |
| Same file, 870 | Give the icon-only step header Close its own action. It should dismiss once, separately from Back. Preserve the route owner's existing single dismissal behavior. |
| `app/gems/submit.tsx` 490 | Name the photo removal control. Clear the image and its upload error, preserve other fields and allow the optional photo step to proceed. Keep failed and pending uploads distinct. |
| Same file, 672 | Give the wizard arrow an appropriate accessible name and button role. Verify the initial exit and the one-step return after advancing, preserving field edits. Do not redesign back navigation. |

Source blob IDs are `37d9cf742846fa571854354a361da62a1559db90` for the media form and `9aa925e4fd07625718633e422cfa6488a33e0e28` for the wizard.

## Verification and delivery

Reuse `src/components/__tests__/AddGemForm.heicRejection.component.test.tsx`, the three existing `app/gems/__tests__/submit.*` suites and `src/__fixtures__/accessibilityGroup.ts`. Exercise the real controls using role, accessible name, `expectSeparateAction` and actual callback or payload assertions. Use synthetic places, stub the network and assert what reaches the existing submit owner. Include a failed request and retry after clearing the selection. Preserve the current duplicate review and HEIC rejection behavior. Avoid new shared helpers or top-level mocks.

Run from the isolated checkout with the existing dependencies. Include any new focused suites in these globs.

```sh
cd travel-buddy-standalone
node node_modules/jest/bin/jest.js --watchman=false --runInBand --runTestsByPath app/gems/__tests__/submit.*.component.test.tsx src/components/__tests__/AddGemForm.*.component.test.tsx
node --import tsx --test src/lib/gems/__tests__/submitMachine.test.ts
npm run -s typecheck
npm run -s typecheck:tests
npm run -s lint:mocks
git diff --check
```

Return the branch, base and result commits, sanitized test logs and one result per control. Flag moved citations for Codex. Leave physical screen reader traversal open. No changes to the global place picker, upload or submit services, navigation owners, Events, Highlights, account deletion, RAB, Payments, the checker or the roadmap. Keep live rescue off, ranking in shadow mode and the release gates open. Do not merge or deploy.
