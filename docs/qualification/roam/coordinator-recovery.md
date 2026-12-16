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
