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

## December 16 · Recheck authority at admission

`d95dc44a0` · [Commands, raw logs and local catalog](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/mixed-dispatch-authority/README.md)

On the candidate at `c94c47cf9`, a stale request without the new worker's claim reserved a mixed operation after takeover. A separate submission produced one admission receipt after the reviewed decision was withdrawn. These were pending requests. Neither observation established host approval or a charge.

[4333](../../../artifacts/api-server/src/migrations/4333_trail_dispatch_claim.sql) extends the existing mixed permit to bind the next action to the worker lease, current reviewed plan, contributor revisions, open funding and preceding service receipt. The owner compares structured values before hashing their database representations so a JSON round trip cannot turn an equal number into a different receipt. It retains a digest on the existing private recovery row. The [worker](../../../artifacts/api-server/src/server/trips/roamCoordinator.ts) passes its claim only when reserving or executing. [4334](../../../artifacts/api-server/src/migrations/4334_trail_dispatch_owner.sql) verifies the claim and the existing permit inside Roam after waits. A stale claim rolls the native writes back. Standalone requests still use their previous contract.

The [mounted regression](exercise_mixed_dispatch.mjs) used a fixture review and preceding confirmation in a disposable database. The installed Roam owner refused a stale worker, direct submit, substitute operation, wrong phase, changed receipt and closed, expired or changed funding. Withdrawal committed while the real calendar lock was held. The link and party remained unsubmitted with all three seats free and zero new receipts. A fresh claim reconciled a deliberately discarded reply. Only the two attendees received a calendar entry after approval. Repeating withdrawal restored all three seats, removed both entries and preserved one original request receipt. The [separate worker suite](../../../artifacts/api-server/src/test/helpers/trailMixedRecoveryFixture.ts) used actual Trips review and funding reads with a simulated independent service and admission store. These complementary exercises do not prove an end-to-end provider transaction.

Apply 4333 then 4334 before enabling the updated dispatch worker. Missing or mismatched checksums prevent new effects. Reconciliation, fencing, revocation and withdrawal stay available. For rollback, pause Roam, drain workers and stop new submissions. Revert [4334](../../../db/rollback/2026-12-16-4334-trail-dispatch-owner-rollback.sql), then [4333](../../../db/rollback/2026-12-16-4333-trail-dispatch-claim-rollback.sql) before earlier migrations. Only the temporary permit digest is discarded. Keep dispatch paused until protections are restored. Reconcile existing operations by their original keys and issue fresh permits. The local rollback exercised pending work, rejected reversal with Roam enabled and rejected reversed dependency order. Deployment and provider verification remain open.

## December 16 · Trip access and late host approval

Local revision `2852157c6` · [Reproduction, raw logs and limits](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-roles/README.md)

The interrupted worker originally submitted one request after record-only access was restored. It reused both approvals. A second race returned an approval for two guests after membership loss committed while the host waited for the seat row. [Worker failure](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-roles/roam-roles-before.log) · [Host failure](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-roles/roam-roles-host-pre2.log)

[Migration 4343](../../../artifacts/api-server/src/migrations/4343_roam_trip_access.sql) uses the existing [Trips participant rule](../../../artifacts/api-server/src/migrations/4304_trip_reservation_links.sql), the named link lock, the coordinator’s existing undelegation and the original admission receipt. A membership trigger removes only the affected consent on open links and changes the review revision. The booker must see fresh terms before delegating again. A pending host decision checks the current party after the seat wait. Contention with a link change returns a review refusal, avoiding a lock cycle. Previously confirmed seats remain under the admission owner. Compass withholds an unauthorized projection while the native overlap guard protects both travelers.

The [mounted replay](exercise_roster.mjs) proved the worker and host reached their respective database locks. A stale proposal failed after restoration. A lost response reconciled to the single original request. After fresh approval, two seats remained allocated through access withdrawal and return. Repeating the booker’s explicit cancellation left zero seats and zero private entries. The [combined run](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-roles/roam-roles-current.log) kept an independent crew connection. The [isolated run](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-roles/roam-roles-current-subset.log) verified the same rule with no second trip. Their admission traces each matched all 28 v2 steps.

[Media eligibility](../../../artifacts/api-server/src/lib/mediaEligibility.ts) and the existing Trips membership reader now distinguish current crew access from retained history. Search and action references share the [experience reader](../../../artifacts/api-server/src/services/media/MediaExperienceResolver.ts). Both discovery modes exclude record-only membership from crew suggestions. The application refused an object already served to the same viewer after access changed. Existing Trip history and unrelated content remain available.

### Rollout boundary

Apply 4343 after verifying 4304, 4307 and the integrated dispatch owners through 4334. Pause admissions, drain workers and check the installed function definitions and grants. Rehearse the backfill on representative data. It cancels outstanding authority for currently inaccessible members. Where access had already returned before installation, a current membership row alone cannot establish prior consent continuity. Check that history before permitting old pending work. Verify the private helpers are inaccessible to public clients and the service role, the membership trigger is enabled, and direct service access to the link table stays denied. The existing service grant on the Trips predicate comes from 4307.

For [rollback](../../../db/rollback/2026-12-16-4343-roam-trip-access-rollback.sql), pause the owner first and reverse 4343 before 4334. The reversal retains the revision, audience and admission protections. It never recreates an approval, delegation, seat or receipt. Reapply the preceding owners in order and then 4343 before resuming. Confirm old requests cannot execute while a valid pending operation can resume once. The [populated rehearsal](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-roles/roam-roles-current-rollout.log) and two-worker test were local. Target verification, physical phones, carrier execution and Claude’s Payments work remain open.

## December 16 · Changing an unsubmitted party

Local revision `c5aa22263`. [Commands, input traces, database logs and checksums](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-draft-party/README.md).

The existing proposal command protects a draft’s identity. A second proposal for different people at the same stop, version, outing, checkpoint and booker returned 404. The [Trips panel](../../../travel-buddy-standalone/src/features/trips/TripRoamPanel.tsx) now names both parties and requires an explicit choice. A cancelled edit makes no request. A duplicate request reuses the same identifier.

The [existing route](../../../artifacts/api-server/src/routes/roamOutings.ts) delegates the change to [4346](../../../artifacts/api-server/src/migrations/4346_roam_draft_party.sql). The transaction locks the booker’s unsubmitted draft, rejects mixed recovery and submitted work, removes the coordinator grant, fences reserved work and retires the old review with its decisions intact. The original proposal owner verifies the next group. A refused proposal leaves the old authority intact. Nobody inherits approval. Existing payment, withdrawal and recovery owners retain control of their records.

The [local exercise](exercise_draft_party.mjs) changed travelers under an existing reservation and confirmed that a delayed worker created no admission. Both new approvals were required. An independent conflicting Live Plan held its seat until the incoming traveler withdrew. One admission and two seats resulted, and repeated withdrawal left the receipt and zero seats. The unaffected outing retained both seats and calendar entries. Four reserved jobs were fenced across day and venue changes, restored details and cancellation of a stop. A different stop needed a new review. The [mixed exercise](exercise_mixed_dispatch.mjs) refused to detach a registered request, with fixture funding and partner evidence.

### Installation and recovery

Verify 4309, 4323, 4330–4334 and 4343 with the existing Trips permission predicates and role grants. Apply 4346 through the migration owner, reload the gateway schema and confirm a missing-link probe returns the domain refusal before enabling writes. Confirm service-only execution and the exact ledger checksum. Missing or incorrect receipts must withhold the new command. Ordinary review and revocation remain available without 4346.

Pause the Roam owner and drain writers before [reversing 4346](../../../db/rollback/2026-12-16-4346-roam-draft-party-rollback.sql). Reverse 4346 before 4343. The rollback removes only the new command. Reinstallation after a committed rollback preserved both drafts and the successor’s first approval. The app must refresh the current draft after an interrupted response. No phone, provider or intended-target qualification is implied.
