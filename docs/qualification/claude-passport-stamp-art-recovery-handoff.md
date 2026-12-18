# Claude handoff · Recover Passport stamp artwork after a refresh

Use an isolated local branch from combined commit `5021ed6e8371c03f55c3f8029116313056d67f94` in /Users/areyouok/build/rumazi-pr832. Check for a later equivalent fix before editing. If it exists return its SHA and test evidence. Preserve the working trees, previous reports and existing IDs.

## One defect to reproduce

In [PassportStampCollection.tsx](../../travel-buddy-standalone/src/components/passport/PassportStampCollection.tsx), the collapsed owner's strip keys each StampChit by stamp ID. Its image sets a permanent boolean on error. Refreshing the same stamp with corrected definition artwork keeps the component mounted and can leave a placeholder indefinitely. An error delivered late for the old artwork can also hide the new one. The existing [mounted suite](../../travel-buddy-standalone/src/components/passport/__tests__/PassportStampCollection.verification.component.test.tsx) covers provenance and taps. I found no test there for changing artwork in place.

## Acceptance

1. With the real collection mounted, fail artwork A and show the existing fallback. Rerender the same stamp ID with B without collapsing the section. Verify B loads. Retain A's callback and deliver it after B arrives. B must remain visible. Cover removal and restoration of artwork and two stamps with independent failures.
2. Repair only the failing behavior. An unchanged failed source must not retry on every render. Handle late errors across changes, including A to B to A. Remove withdrawn artwork immediately and keep the current label, provenance, accessible press action and existing event payload. Keep sensitive image URLs out of diagnostics and telemetry.
3. Reuse the existing definition image. A catalog thumbnail can depict different art. Leave the [earlier image-size comparison](grid-passport-images.md#remaining-work), Grid, full collection, stamp sharing, navigation, APIs and migrations untouched. No need to repeat performance measurements or change the loader.

From `travel-buddy-standalone`, run the focused cases before and after the fix, then the affected suite and project checks.

```sh
node node_modules/jest/bin/jest.js --watchman=false --runInBand --runTestsByPath src/components/passport/__tests__/PassportStampCollection.verification.component.test.tsx
npm run -s typecheck
npm run -s typecheck:tests
npm run -s lint:mocks
```

Include any new test file in the command. Return base and result commits, minimal diff, failing and passing case names, logs and changed-file lint. Report native behavior separately if untested. Leave integration to Codex. Keep ranking in shadow mode, live rescue off and RAB gates open.
