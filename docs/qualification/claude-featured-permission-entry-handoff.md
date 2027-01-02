# Claude handoff · Open the exact Featured permission request

Work on mobile notification entry and the existing Featured decision card only. Start an isolated branch at combined commit `ccfb5c018c97e9430ca54c8499ec8a4280604be8` in `/Users/areyouok/build/rumazi-pr832`. Check for a newer equivalent fix and return its evidence if found. Preserve existing work and all local labs.

## Confirmed gap

[Mounted results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/featured-inbox-dec18/featured-actions.log) show three failures. A Featured permission toast and synthetic warm and cold push taps each went to the post detail screen. It has no decision controls. The ordinary post control and six existing session controls passed. [Toast cases](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/featured-inbox-dec18/featured-toast.tsx) and [push cases](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/featured-inbox-dec18/featured-push.tsx) use the existing notification suites. No native push or external operation was performed.

The [notification template](../../artifacts/api-server/src/services/notifications/NotificationTemplateService.ts) uses `/post/<id>?featured_permission=1`. [adminFeatured.ts](../../artifacts/api-server/src/routes/adminFeatured.ts) supplies the exact Featured ID and post metadata. Verify the actual serializer and permitted push fields, including redaction. The [activity center](../../travel-buddy-standalone/app/notifications.tsx) already owns Accept and Decline. Earlier tests covered actions after session retirement. They did not exercise entry from these three taps.

## Acceptance

1. Reuse [NotificationToast](../../travel-buddy-standalone/src/components/NotificationToast.tsx), [useNotificationHandler](../../travel-buddy-standalone/src/hooks/useNotificationHandler.ts) and the existing activity center. Route the three taps to the signed-in viewer's permission decision. Preserve ordinary post links, the supported legacy permission marker, launch deduplication and session retirement. No grant, rejection or change to Featured status on navigation. Avoid changes to the common route normalizer while the independent Compass Sense work is underway.
2. Use the existing authenticated notification owner to find the exact current request, including one beyond the first page. Do not authorize an action from push metadata. No raw post text, category or user details in the URL. Verify the right post and Featured identity when two pending categories share one post, metadata conflicts, a notice is unavailable, expired, dismissed, answered or access has changed. Avoid guessing the first matching post. If the request cannot be confirmed, keep the action unavailable with a recovery path. Preserve bounded paging, filters, badge behavior and accessible focus.
3. Exercise explicit Accept and Decline through the existing handler with a synthetic transport. Preserve disambiguation and show a pending state. Wait for a matching authoritative acknowledgement before success. Cover repeated presses, stale handlers, failure, lost response and refresh without automatic replay. Confirm a change of viewer, session, or permissions during lookup or submission retires the prior result.
4. Keep changes scoped to mobile entry, the existing decision card, adjacent owner reads and tests. Report any server contract gap with evidence. Leave the server's permission and notification policy, templates, shared navigation, RAB, Payments, other Claude assignments and roadmap alone.

From `travel-buddy-standalone` run the new tests and the affected suites.

```sh
node node_modules/jest/bin/jest.js --watchman=false --runInBand --runTestsByPath src/hooks/__tests__/notifications.session.component.test.tsx src/hooks/__tests__/useNotificationHandler.component.test.tsx
node --import tsx --test src/lib/__tests__/notificationRoute.test.ts
npm run -s typecheck
npm run -s typecheck:tests
```

Return branch, commit IDs, changed files, exact commands, raw results and limits. Synthetic local fixtures only. No real notifications or consent changes, push to GitHub, merge, deployment or release settings. Keep live rescue off, ranking in shadow mode and RAB gates open.
