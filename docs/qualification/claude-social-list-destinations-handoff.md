# Claude handoff · Correct destinations in Followers, Following and Mutual Connections

Own just the three list row actions below. Use a clean isolated local branch from `e5bb9720200d4f9960cf59bdc3527a2ad90f1fbd` in the repository at `/Users/areyouok/build/rumazi-pr832`. Preserve all current work and local labs. A different assignment covers exits from profile, Memory and Shared Moment detail screens. Codex owns Discovery and shared documents. Leave the detail screens and shared helpers untouched.

## Confirmed source gap

The [navigation inventory](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/after/report.md) calls this `null-handle`. On the combined candidate, each of these mobile actions interpolates `item.handle` directly into the route.

- `travel-buddy-standalone/app/followers.tsx` line 80
- `travel-buddy-standalone/app/following.tsx` line 93
- `travel-buddy-standalone/app/mutual-connections/[userId].tsx` line 56

The types in `src/services/follows.ts` allow null and the mutual projection at line 420 explicitly returns it. The API's `artifacts/api-server/src/routes/follows.ts` projects the profile handle without requiring it. That demonstrates the input contract. Production frequency is unknown. Check newer branches for an already verified repair before editing. Keep all testing local and synthetic.

## Fix and acceptance

1. Use the current list components and their normal data shapes. Show a failing mounted press for each affected list. Test both signed-in user and other-person lists where supported. Include null, absent and whitespace-only handles, a normal named row and a valid row next to an incomplete one. Check the real projection for mutual connections.
2. Reuse the app's existing routing rules. Read `src/lib/navigateToProfile.ts`, the ID path in `app/u/[username].tsx` and `src/components/profile/UuidHandleRedirect.tsx` before choosing a fallback. Use a verified profile ID only where the existing contract permits that identity. If a row cannot be resolved, keep it readable and remove its action and button semantics. Never infer a destination from a display name, a list owner's ID or a relationship ID. Do not send a missing value as text to the router.
3. Verify the exact destination and number of pushes, including self routing, each valid neighbor, and a list refresh changing which person occupies a row. Preserve privacy, name withholding, empty and failure states, social refresh, paging and any existing non-navigation actions. No new per-row network calls. Confirm accessible names and roles for actionable rows.
4. Keep code changes to the three list screens and their adjacent tests. Avoid edits to shared route utilities, profile screens, authentication, service or server code, other list producers, the scanner, census or roadmap. Report any separate dependency with evidence. Keep ranking in shadow mode, live rescue off and RAB gates open.

## Evidence

Extend existing suites where practical. Run the new mounted cases plus these mobile checks from `travel-buddy-standalone`.

```sh
node node_modules/jest/bin/jest.js --runInBand --watchman=false --detectOpenHandles --runTestsByPath app/__tests__/followLists.readFailure.component.test.tsx app/__tests__/following.socialVersion.component.test.tsx
npm run -s typecheck
npm run -s typecheck:tests
npm run -s lint:mocks
```

Return an isolated local commit, exact base, changed files, before and after cases, raw commands and results, changed-file lint comparison and any moved source citations. Keep device evidence separate. Leave integration, pushing and deployment to the owner.
