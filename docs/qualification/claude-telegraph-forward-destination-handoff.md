# Claude handoff · Open the correct conversation after a Telegraph forward

Take only the mobile forwarding destination in `/Users/areyouok/build/rumazi-pr832`. Start an isolated branch at combined commit `9a46d89a05efa64410c1e4d2af60c604d25c9e58`. Check newer work before editing. If an equivalent repair exists, return the SHA and evidence. Leave all active branches and labs intact.

## Confirmed gap

The [mounted run](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/telegraph-forward-dec18/forward-actual.log) exercised the current Forward picker. Trip and Circle destinations lost their context. A muted chat lost its initial mute indicator. A simulated success receipt naming another conversation still caused navigation. Direct and group controls passed. These are local mobile results with mocked service responses. They do not show a server misdelivery or establish the live flag state.

Reuse the [six cases](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/telegraph-forward-dec18/context-cases.tsx) in the existing [mounted suite](../../travel-buddy-standalone/src/features/telegraph/management/__tests__/ConversationTools.component.test.tsx). They use its existing imports and setup. No need to repeat the earlier Telegraph withdrawal, translation, shared-card or request-cancellation assignments.

## Implementation and acceptance

1. Compare the Forward success callback in [ConversationTools](../../travel-buddy-standalone/src/features/telegraph/management/ConversationTools.tsx) around line 132 with `navigateToThread` in [the inbox](../../travel-buddy-standalone/src/components/TelegraphInboxScreen.tsx). Follow [ThreadSummary and forwardThreadMessage](../../travel-buddy-standalone/src/services/messaging.ts), the API replies in `artifacts/api-server/src/routes/telegraphForward.ts` and the [receiving screen](../../travel-buddy-standalone/app/messages/[id].tsx) around lines 1293, 1330 and 2065. Reuse the existing routing contract. Keep the change in the picker and adjacent tests wherever possible.
2. Wait for a successful acknowledgement with a nonblank message ID and a thread ID matching the selected target before showing success or navigating. Reject malformed and mismatched replies with an honest unconfirmed state. No automatic resend. Preserve current request-ID reuse, double-tap suppression, access checks and session invalidation. Leave other tool modes unchanged.
3. On confirmed receipt, replace the route once. Carry the selected trip's `tripId` or the selected circle's `circleOwnerId` as `contextId` according to its type. Carry a server mute as `muted='1'`. Preserve direct peer, type, title and generic group behavior. Never infer context from the source, thread ID or an unrelated field. Test missing and conflicting context without opening a different entity. Preserve the receiving screen's authoritative header checks.
4. Exercise message forwarding and the existing recap entry where enabled locally. Verify the corresponding View Trip, Add Plan and View Circle controls using the destination contract. Keep archived, encrypted, source and Buddy booking conversations excluded. Check failure, retry, duplicate presses, late answers after blur or owner change, and no permissions changed. No changes to forwarding policy, message copying, global navigation, feature switches or server behavior.

From `travel-buddy-standalone` run the changed suite and the neighboring regressions, including any new files.

```sh
node node_modules/jest/bin/jest.js --watchman=false --runInBand --runTestsByPath src/features/telegraph/management/__tests__/ConversationTools.component.test.tsx src/features/telegraph/__tests__/recapCuration.component.test.tsx src/features/telegraph/__tests__/threadScreenWiring.component.test.ts
npm run -s typecheck
npm run -s typecheck:tests
```

Return branch, base and commit IDs, changed paths, exact commands, raw results and limits. Keep the work local. No messages to real users, remote writes, push, merge, release or shared roadmap changes. Keep ranking in shadow mode, live rescue off and RAB gates open.
