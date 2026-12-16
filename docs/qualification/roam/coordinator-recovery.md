# Roam coordinator recovery and withdrawal

December 15, 2026 · PR #832 · local revision `6335ea9fb` · [Raw logs and commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/coordinator-recovery/README.md)

## What failed

A coordinator's permission was current when the database read it. A competing transaction could then hold a traveler's calendar lock through expiry. On the combined local schema through 4319, the mounted execute request returned 200 instead of 403. One pending request receipt for two travelers was recorded after expiry. No host approval was involved. The old 28-step comparison alone had passed.

The v2 master requires the owner to recheck authority when acting and to reconcile uncertain results before trying again. See the Core coordination and recovery rules in the [master](/Users/areyouok/Desktop/architecture%20update/Rumazi_Master_Architecture_Algorithms_and_Implementation_v2_0.md#L2366).

## Repair and evidence

[Migration 4323](../../../artifacts/api-server/src/migrations/4323_roam_coordinator_expiry.sql) updates the existing coordinator function and keeps its signature, owner and grants. It rechecks the exclusive deadline after waits and after the last write. A late write rolls back the call, including any nested admission. An earlier successful reservation remains intact. The migration rejects an unexpected prior function body.

| Exercise | Observed locally |
| --- | --- |
| Hold the operation lock or a traveler's calendar lock until after expiry | Both requests returned 403. No party and no receipt. The first case left no reservation. The second retained the previously authorized reservation. |
| Pause before reserve or execute, revoke one person's consent, make the lease due and restore consent after another worker closes the job | The second worker was idle before the lease was due. Both late workers failed to overwrite the outcome. Native operations stayed fenced with zero receipts. Core required review for an absent history and recorded a fence for the prior reservation. |
| Revert and reapply 4323 under pending work | Reversion refused while enabled. Once paused, job, native reservation, link, function identity, permissions and configuration survived. A successor acquired a new lease. No new receipt appeared. |
| Kill a worker after native commit and expire its grant before restart | Direct reconciliation was forbidden. Core recovered the identical stored receipt. Retry found no work. One request survived. |
| Require migration records | Missing or changed 4309 or 4323 checksums stopped new dispatch including mixed claims. Withdrawal and fencing still require the previous owner. The ledger read follows the reviewed filenames. All 67 focused service checks passed. |
| Combined database and separate pre-Roam upgrade | Both matched 28 seat transitions, all three Following traces on 1,110 posts, seven place observations and eight Home cards. |
| Populated rollback rehearsal | Four travelers, 4,000 posts and 16,000 retained notices. Injected media failures returned 503 on open and continuation with zero new sessions. The next read recovered. |

## Release boundary

The [rollback](../../../db/rollback/2026-12-15-4323-roam-coordinator-expiry-rollback.sql) restores the previous deadline behavior. Disable the owner and drain requests and dispatch workers first. Keep them paused throughout rollback. Reconcile the migration ledger through the normal deployment workflow and clear service caches or wait for the 30-second metadata lifetime. Restore the fix and verify receipts and permissions before resuming dispatch. The rehearsal exercised SQL on disposable clones only.

When bringing together the separate changes, retain Claude's 4320–4322 work and dependencies alongside the 4309 and 4323 contracts. Keep the filename range derived from the combined contract list. The combined local template here used 4319 plus 4323 without Claude's later work. A frozen joint run, independent carrier execution, deployed grants and device recovery are still open. Ranking remains in shadow mode. RAB gates remain open and live rescue stays off.

## December 16 · Confirm the original request before closing a job

At `b4f3aeee5`, a local process interruption reproduced a mismatch between the coordinator record and the underlying Roam request. The earlier finish check compared the supplied proof with the coordinator record. If both contained the same wrong action key, Core accepted it. The mixed owner also returned completed after a different key was substituted.

[4331](../../../artifacts/api-server/src/migrations/4331_roam_request_receipt.sql) checks the request and stored admission result against the link, original checkpoint, outing, booker and party size. This applies to direct submission and recovery after the coordinator loses authority. A submitted request can still be denied by the host. [4332](../../../artifacts/api-server/src/migrations/4332_trail_mixed_admission.sql) requires the exact admitted party and publication on top of the existing seat, membership and service checks. Neither migration rewrites history.

[Commands, inputs and raw results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-admission-receipts/README.md) include 18 real Roam recovery checks, the 15 PostgreSQL race and service cases and an independent replay of 198 Core reference tests. The mounted mixed test runs two independent stores and a simulated acceptance owner. Service and carrier lookup interfaces provide read-only evidence. Device, deployment and provider qualification remain open.

Before rollback, pause the owner, drain writers and stop mixed status and departure reads. Revert [4332](../../../db/rollback/2026-12-16-4332-trail-mixed-admission-rollback.sql) before [4331](../../../db/rollback/2026-12-16-4331-roam-request-receipt-rollback.sql). Preserve original evidence and keep dispatch paused until the checks are reapplied in ascending order and verified. The rehearsal rejected both live rollback and reversed dependency order. The integrated run and Roam-only run each retained pending work.
