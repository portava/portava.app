# Event and place headers · Keep generated previews and acceptance on the right item

Use combined `2c06d337cb21fc64914fb08d04c476df5abdfc7b` or a descendant in a separate Claude branch. Check for a newer equivalent fix first. This is independent of the Trips editor and account recovery. Preserve the existing UI, generator, flags, role checks, moderation rules and approved provider settings.

## Evidence

The [mounted test](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/account-post-progress-dec18/header-mounted.tsx) and [results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/account-post-progress-dec18/header-replay.log) use a synthetic service and the real [GenerateHeaderSheet](../../travel-buddy-standalone/src/components/events/GenerateHeaderSheet.tsx). An ordinary preview and accept passed. Three checks failed.

- After A was dismissed and B showed its preview, the late A response replaced B.
- An in-flight acceptance for A called the apply and dismiss handlers after B reopened.
- An HTTP-success-shaped result containing a negative application acknowledgement also applied and dismissed.

The existing [visuals service](../../travel-buddy-standalone/src/services/visuals.ts) wraps HTTP success, including malformed JSON. The [accept route](../../artifacts/api-server/src/routes/visuals.ts#L239) currently awaits an unchecked update before emitting acceptance. Confirm the server case with a local fixture. The existing [admin verify route](../../artifacts/api-server/src/routes/adminVisuals.ts#L292) shows the repository's checked-update pattern. Leave the admin route intact.

## Acceptance

1. Reuse the four cases above as regressions in the mobile component suite. Bind generation, retries, polling, regeneration and acceptance to the current open sheet, viewer, entity type, ID and visual. Test close and reopen on the same and different IDs, ID change while open, unmount, stale poll after regeneration, lost access and viewer switch. A retired result cannot stop the current poll, update the preview, invoke a callback, dismiss or trigger extra generation. Preserve place preferences and the existing event flow.
2. Prevent rapid duplicate sends and overlapping polls. Handle errors with a usable retry and clean up work on retirement. Verify current acceptance once, only on a positive application acknowledgement. An uncertain or rejected reply must never be shown as applied. Name the close control and verify dismissal.
3. Exercise the real accept route with a local synthetic client. Cover a failed write, no affected row, a replaced visual between read and write, revoked editor permission and valid current acceptance. Use the existing authorized owner. Bind the update to the reviewed entity and ready visual, confirm the returned write and emit success only on confirmation. Keep admin verification and generator behavior separate. Do not change publication policy.
4. Run the mounted and service tests, existing PlaceDetailSheet image and generation tests, HostDashboardPanel checks, relevant API tests including adminVisualsVerify, and both production type checks. Use fixtures only. Do not invoke an image provider. Record the branch, commit, commands, raw results and remaining limitations.

Limit edits to the generated header sheet, its service and accept route, directly necessary caller bindings and focused tests. Reuse existing registered suites where appropriate. Coordinate any shared registration need with Codex. No schema, shared checker, roadmap, Trips, account deletion, RAB or Payments edits. No release changes, deployment or merge. Keep live rescue off and ranking in shadow mode.
