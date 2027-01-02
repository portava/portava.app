# Claude · Telegraph W4 · Recover a stalled message-request cancellation

Work only on the missing timeout behavior in the existing outgoing request flow. [W4 in the withdrawal report](/Users/areyouok/build/rumazi-telegraph-withdrawal-lab/REPORT.md) describes the gap. The [38 earlier mounted tests](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trips-clock-performance/tg-fixed.log), stale-response repair and React warning cleanup stand. The “timed out” test supplies an already settled error. A real request that never resolves has no such result.

## Check for later work first

Use the local Git history in `/Users/areyouok/build/rumazi-pr832` at candidate `0b03619f3e96730e78480c5acb53a0820020a76d`. Check newer work for TG-03 W4 or MSG-TG-WD-1 before starting. If the behavior and proof already exist, return their paths and stop. If a patch is waiting for integration, identify it and stop. If a test alone is missing, supply just that test. Use an isolated local copy with the existing dependencies and synthetic fixtures. Preserve the original withdrawal lab and both shared checkouts.

## Verified gap

- [CancelRequestButton](../../travel-buddy-standalone/src/features/telegraph/requests/CancelRequestButton.tsx) waits for cancellation and reconciliation before releasing the pending control. [useOutgoingRequestStatus](../../travel-buddy-standalone/src/hooks/useMessaging.ts) also refreshes the status when the app returns.
- [messaging.ts](../../travel-buddy-standalone/src/services/messaging.ts) still routes `cancelMessageRequest` through `respondToRequest` and `apiPost`. The corresponding `getOutgoingRequestStatus` uses `apiGet`. Neither call bounds the wait for credentials, HTTP completion or body decoding.
- [fetchOwnedApi](../../travel-buddy-standalone/src/services/ownedApiRequest.ts) already bounds all three phases and guards the initiating session. Reuse its existing deadline where compatible. Read this helper from the integrated candidate, which includes the native URL fix. Leave the helper shared and unchanged. Keep the existing error mapping, rate-limit information, network measurements, request identity and receipt checks.

## What to deliver

1. Use fake time and unresolved promises with the real service. Demonstrate the missing bounds for a cancellation and the following read. Keep the change local to those two operations. No general messaging refactor.
2. A timed-out write has an unknown outcome. Never announce success or automatically send another cancellation. Reconcile by the existing status read. Show the authoritative result whether the original write committed or stayed pending. If the read also stalls, leave a usable Retry for the read and avoid an indefinite spinner.
3. Check the deadline boundary, a stalled token lookup, a stalled response or body, late completion after a newer page or session, and recovery after a failed read. Use one mounted banner test with the real service clock. Prove that a late token cannot start a retired write and that only one cancel POST was sent. Reuse [button](../../travel-buddy-standalone/src/features/telegraph/__tests__/cancelRequestButton.component.test.tsx), [banner](../../travel-buddy-standalone/src/features/telegraph/__tests__/cancelRequestBanner.component.test.tsx) and [session](../../travel-buddy-standalone/src/services/__tests__/messagingHistoryOwner.component.test.ts) fixtures. Run only new or directly affected tests.
4. Return a minimal patch, full base revision, exact commands, before and after results, and any remaining limitation. No live accounts, server changes, database, device build, network calls to outside services, shared registry edits, Git push or deployment.

Leave W1, W2, W3, O1, accept and decline, realtime events, Passport, RAB, Payments and image work untouched. Keep ranking in shadow, live rescue off and release gates open.
