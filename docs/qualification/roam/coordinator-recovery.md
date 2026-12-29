# Roam coordinator recovery and withdrawal

December 15, 2026 · PR #832 · local revision `6335ea9fb` · [Raw logs and commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/coordinator-recovery/README.md)

## What failed

A coordinator's permission was current when the database read it. A competing transaction could then hold a traveler's calendar lock through expiry. On the combined local schema through 4319, the mounted execute request returned 200 instead of 403. One pending request receipt for two travelers was recorded after expiry. No host approval was involved. The old 28-step comparison alone had passed.

The v2 master requires the owner to recheck authority when acting and to reconcile uncertain results before trying again. See the Core coordination and recovery rules in the [master](/Users/areyouok/Desktop/architecture%20update/Rumazi_Master_Architecture_Algorithms_and_Implementation_v2_0.md#L2366).

## Present rollback order

This order replaces every shorter one in the older sections below. Pause Roam (`shared_moments_enabled` off), stop the workers and stop new submissions before the first file, and keep it so until everything is installed again.
Skip a file that is not installed. The dates below do not matter, only the order, and you have to keep to it yourself: not every file notices that its turn has not come.
Started while everything newer is still installed, these refuse: 4471, 4440, 4429, 4391, 4369, 4368, 4363, 4353, 4348, 4343, 4334, 4333, 4332, 4331, 4330, 4323.
These run without a warning: 4473, 4441, 4434, 4432, 4431, 4430, 4428, 4346.

| | Take back | What it asks for |
| --- | --- | --- |
| 1 | [4474](../../../db/rollback/2026-12-28-4474-trip-proposal-finished-plan-rollback.sql) | Nothing. It is about trip proposals and the people a plan is shared with. |
| 2 | [4473](../../../db/rollback/2026-12-28-4473-trip-places-under-the-lock-rollback.sql) | Nothing. It is about places on a trip. |
| 3 | [4471](../../../db/rollback/2026-12-28-4471-trip-proposal-expiry-rollback.sql) | 4474 and 4473 first. It is about trip proposals, and stands on what 4440 installs. |
| 4 | [4441](../../../db/rollback/2026-12-27-4441-trip-departure-notices-rollback.sql) | No departure notice may be left: let the worker send them first. It runs only in a server with `TRIP_DEPARTURE_NOTICE_WORKER=1`; start the server without that setting afterwards. |
| 5 | [4440](../../../db/rollback/2026-12-27-4440-trip-leave-rollback.sql) | 4471 first, and [4486](../../../db/rollback/2026-12-29-4486-trip-removal-like-leaving-rollback.sql), which does for a removal what 4440 does for a departure and does not ask for the order. Nobody who left may have an unfinished Trail payment. An older server may need the [optional step](../../../db/rollback/2026-12-27-4440-return-to-previous-server.sql) after it. One from before 4326 needs [the whole way back of the trip invitations](../trip-invitations/README.md) instead, or it breaks trip chats. |
| 6 | [4434](../../../db/rollback/2026-12-27-4434-roam-unsent-expiry-rollback.sql) | Roam workers stopped for 30 seconds. A request that was sent has to be recorded on its job. It also refuses while the function `roam_notice_unsent_job` exists. |
| 7 | [4432](../../../db/rollback/2026-12-27-4432-roam-fresh-handover-rollback.sql) | Roam stays paused from here until it is installed again. |
| 8 | [4431](../../../db/rollback/2026-12-27-4431-trail-two-stop-admission-rollback.sql) | No paired request may still wait for its host. |
| 9 | [4430](../../../db/rollback/2026-12-27-4430-roam-approval-restart-rollback.sql) | It gives no approval back. |
| 10 | [4429](../../../db/rollback/2026-12-27-4429-trail-paired-reapproval-rollback.sql) | 4434 first. |
| 11 | [4428](../../../db/rollback/2026-12-27-4428-roam-retirement-reconciliation-rollback.sql) | Roam stays paused from here until it is installed again. |
| 12 | [4391](../../../db/rollback/2026-12-18-4391-roam-withdrawal-hold-rollback.sql) | 4434 and 4429 first. No guest may have withdrawn from a request that is still open (`A withdrawn guest would be counted again`), and no withdrawal hold may still run. Both have to be settled while Roam is on, by the guest or the booker: [questions 3 and 4](apply-4428-4432.md#rollback). |
| 13 | [4369](../../../db/rollback/2026-12-17-4369-trail-retired-replacement-rollback.sql) | 4429 and 4391 first. |
| 14 | [4368](../../../db/rollback/2026-12-17-4368-trail-confirmed-generation-rollback.sql) | Mixed dispatch, host admission and departure stopped. |
| 15 | [4363](../../../db/rollback/2026-12-17-4363-roam-dispatch-withdrawal-rollback.sql) | 4434, 4432, 4391 and 4369 first. |
| 16 | [4353](../../../db/rollback/2026-12-17-4353-trail-mixed-native-payment-status-text-rollback.sql) | Mixed registration, dispatch and host admission stopped. |
| 17 | [4348](../../../db/rollback/2026-12-16-4348-trail-host-admission-rollback.sql) | 4391 first. |
| 18 | [4346](../../../db/rollback/2026-12-16-4346-roam-draft-party-rollback.sql) | Before 4343. `rollbackOrderGuards` takes it back on its own, the rollout rehearsal at this place. |
| 19 | [4343](../../../db/rollback/2026-12-16-4343-roam-trip-access-rollback.sql) | 4440 first. |
| 20 | [4334](../../../db/rollback/2026-12-16-4334-trail-dispatch-owner-rollback.sql) | After 4343. |
| 21 | [4333](../../../db/rollback/2026-12-16-4333-trail-dispatch-claim-rollback.sql) | 4431, 4369, 4348 and 4334 first. No paired request may still wait for its host. |

4332, 4331, 4330 and 4323 come after 4333, in that order. To install again: if the optional step after 4440 ran, stop the older server and run [the script that puts its rows back](../../../db/rollback/2026-12-27-4440-rows-back-after-previous-server.sql) first, or whoever had left a trip stays out of it for good. Then apply the files in ascending order and verify each before Roam resumes.

`rollbackOrderGuards.db.test.ts` takes back the files of this table in this order, without 4346, and lets the planner install them again on a local test database. It takes 4346 back and installs it again in a case of its own. `roamRolloutWindow.db.test.ts` takes back 4474 to 4343 in this order with 4346 at its place. No target has been through any of it.
A request for a Trail with several stops that waits for its host stops 4431 and 4333 until it is answered or withdrawn. What to do when nobody answers is not decided.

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

Before rollback, pause the owner, drain writers and stop mixed status and departure reads. Take back everything in the [present order](#present-rollback-order) first. Then revert [4332](../../../db/rollback/2026-12-16-4332-trail-mixed-admission-rollback.sql) before [4331](../../../db/rollback/2026-12-16-4331-roam-request-receipt-rollback.sql). Preserve original evidence and keep dispatch paused until the checks are reapplied in ascending order and verified. The rehearsal rejected both live rollback and reversed dependency order. Both scripts refuse beside a queued or leased request and leave it unchanged. A job in `needs_review` is final once its own native operation is fenced without a receipt and no seats of its link are open. Then it does not stop the rollback. A completed pair does not stop it either, although the lease of its last claim stays on the row. Every other pair does. 4331 also comes off an installation that has Roam without paired recoveries.

## December 16 · Recheck authority at admission

`d95dc44a0` · [Commands, raw logs and local catalog](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/mixed-dispatch-authority/README.md)

On the candidate at `c94c47cf9`, a stale request without the new worker's claim reserved a mixed operation after takeover. A separate submission produced one admission receipt after the reviewed decision was withdrawn. These were pending requests. Neither observation established host approval or a charge.

[4333](../../../artifacts/api-server/src/migrations/4333_trail_dispatch_claim.sql) extends the existing mixed permit to bind the next action to the worker lease, current reviewed plan, contributor revisions, open funding and preceding service receipt. The owner compares structured values before hashing their database representations so a JSON round trip cannot turn an equal number into a different receipt. It retains a digest on the existing private recovery row. The [worker](../../../artifacts/api-server/src/server/trips/roamCoordinator.ts) passes its claim only when reserving or executing. [4334](../../../artifacts/api-server/src/migrations/4334_trail_dispatch_owner.sql) verifies the claim and the existing permit inside Roam after waits. A stale claim rolls the native writes back. Standalone requests still use their previous contract.

The [mounted regression](exercise_mixed_dispatch.mjs) used a fixture review and preceding confirmation in a disposable database. The installed Roam owner refused a stale worker, direct submit, substitute operation, wrong phase, changed receipt and closed, expired or changed funding. Withdrawal committed while the real calendar lock was held. The link and party remained unsubmitted with all three seats free and zero new receipts. A fresh claim reconciled a deliberately discarded reply. Only the two attendees received a calendar entry after approval. Repeating withdrawal restored all three seats, removed both entries and preserved one original request receipt. The [separate worker suite](../../../artifacts/api-server/src/test/helpers/trailMixedRecoveryFixture.ts) used actual Trips review and funding reads with a simulated independent service and admission store. These complementary exercises do not prove an end-to-end provider transaction.

Apply 4333 then 4334 before enabling the updated dispatch worker. Missing or mismatched checksums prevent new effects. Reconciliation, fencing, revocation and withdrawal stay available. For rollback, follow the [present order](#present-rollback-order): 4334 and 4333 are its last two files. Only the temporary permit digest is discarded. Keep dispatch paused until protections are restored. Reconcile existing operations by their original keys and issue fresh permits. The local rollback exercised pending work, rejected reversal with Roam enabled and rejected reversed dependency order. Deployment and provider verification remain open.

## December 16 · Trip access and late host approval

Local revision `2852157c6` · [Reproduction, raw logs and limits](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-roles/README.md)

The interrupted worker originally submitted one request after record-only access was restored. It reused both approvals. A second race returned an approval for two guests after membership loss committed while the host waited for the seat row. [Worker failure](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-roles/roam-roles-before.log) · [Host failure](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-roles/roam-roles-host-pre2.log)

[Migration 4343](../../../artifacts/api-server/src/migrations/4343_roam_trip_access.sql) uses the existing [Trips participant rule](../../../artifacts/api-server/src/migrations/4304_trip_reservation_links.sql), the named link lock, the coordinator’s existing undelegation and the original admission receipt. A membership trigger removes only the affected consent on open links and changes the review revision. The booker must see fresh terms before delegating again. A pending host decision checks the current party after the seat wait. Contention with a link change returns a review refusal, avoiding a lock cycle. Previously confirmed seats remain under the admission owner. Compass withholds an unauthorized projection while the native overlap guard protects both travelers.

The [mounted replay](exercise_roster.mjs) proved the worker and host reached their respective database locks. A stale proposal failed after restoration. A lost response reconciled to the single original request. After fresh approval, two seats remained allocated through access withdrawal and return. Repeating the booker’s explicit cancellation left zero seats and zero private entries. The [combined run](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-roles/roam-roles-current.log) kept an independent crew connection. The [isolated run](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-roles/roam-roles-current-subset.log) verified the same rule with no second trip. Their admission traces each matched all 28 v2 steps.

[Media eligibility](../../../artifacts/api-server/src/lib/mediaEligibility.ts) and the existing Trips membership reader now distinguish current crew access from retained history. Search and action references share the [experience reader](../../../artifacts/api-server/src/services/media/MediaExperienceResolver.ts). Both discovery modes exclude record-only membership from crew suggestions. The application refused an object already served to the same viewer after access changed. Existing Trip history and unrelated content remain available.

### Rollout boundary

Apply 4343 after verifying 4304, 4307 and the integrated dispatch owners through 4334. Pause admissions, drain workers and check the installed function definitions and grants. Rehearse the backfill on representative data. It cancels outstanding authority for currently inaccessible members. Where access had already returned before installation, a current membership row alone cannot establish prior consent continuity. Check that history before permitting old pending work. Verify the private helpers are inaccessible to public clients and the service role, the membership trigger is enabled, and direct service access to the link table stays denied. The existing service grant on the Trips predicate comes from 4307.

Since December 27, 4440 has to come off before 4343. Follow the [present order](#present-rollback-order).

For [rollback](../../../db/rollback/2026-12-16-4343-roam-trip-access-rollback.sql), pause the owner first and reverse 4343 before 4334. The reversal retains the revision, audience and admission protections. It never recreates an approval, delegation, seat or receipt. Reapply the preceding owners in order and then 4343 before resuming. Confirm old requests cannot execute while a valid pending operation can resume once. The [populated rehearsal](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-roles/roam-roles-current-rollout.log) and two-worker test were local. Target verification, physical phones, carrier execution and Claude’s Payments work remain open.

## December 16 · Changing an unsubmitted party

Local revision `c5aa22263`. [Commands, input traces, database logs and checksums](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-draft-party/README.md).

The existing proposal command protects a draft’s identity. A second proposal for different people at the same stop, version, outing, checkpoint and booker returned 404. The [Trips panel](../../../travel-buddy-standalone/src/features/trips/TripRoamPanel.tsx) now names both parties and requires an explicit choice. A cancelled edit makes no request. A duplicate request reuses the same identifier.

The [existing route](../../../artifacts/api-server/src/routes/roamOutings.ts) delegates the change to [4346](../../../artifacts/api-server/src/migrations/4346_roam_draft_party.sql). The transaction locks the booker’s unsubmitted draft, rejects mixed recovery and submitted work, removes the coordinator grant, fences reserved work and retires the old review with its decisions intact. The original proposal owner verifies the next group. A refused proposal leaves the old authority intact. Nobody inherits approval. Existing payment, withdrawal and recovery owners retain control of their records.

The [local exercise](exercise_draft_party.mjs) changed travelers under an existing reservation and confirmed that a delayed worker created no admission. Both new approvals were required. An independent conflicting Live Plan held its seat until the incoming traveler withdrew. One admission and two seats resulted, and repeated withdrawal left the receipt and zero seats. The unaffected outing retained both seats and calendar entries. Four reserved jobs were fenced across day and venue changes, restored details and cancellation of a stop. A different stop needed a new review. The [mixed exercise](exercise_mixed_dispatch.mjs) refused to detach a registered request, with fixture funding and partner evidence.

### Installation and recovery

Verify 4309, 4323, 4330–4334 and 4343 with the existing Trips permission predicates and role grants. Apply 4346 through the migration owner, reload the gateway schema and confirm a missing-link probe returns the domain refusal before enabling writes. Confirm service-only execution and the exact ledger checksum. Missing or incorrect receipts must withhold the new command. Ordinary review and revocation remain available without 4346.

Pause the Roam owner and drain writers before [reversing 4346](../../../db/rollback/2026-12-16-4346-roam-draft-party-rollback.sql). Reverse 4346 before 4343. The rollback removes only the new command. Reinstallation after a committed rollback preserved both drafts and the successor’s first approval. The app must refresh the current draft after an interrupted response. No phone, provider or intended-target qualification is implied.

## December 16 · Mixed Trail approval at seat allocation

Local commit `f8ede8667`. The v2 connected booking flow checks fresh authority when granting seats. The existing dispatch check protected the earlier request. In the [failing case](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-mixed-admission/admit-before.log), a second transaction held the party row until the approval request was waiting, then committed a withdrawal. The host still received HTTP 200 and two approved seats.

[Migration 4348](../../../artifacts/api-server/src/migrations/4348_trail_host_admission.sql) extends the installed Roam admission command. It checks the original request receipt, current Trips review, replacement consent, partner confirmation, funding, contribution revisions and deadline at the capacity change. The caller sees a review request if evidence changed or the other owner is busy. A new private field preserves the dispatch lease used in the original digest. Rotating the current worker does not extend authority or invalidate an otherwise identical submission. If the original lease cannot be verified on upgrade, the outstanding request remains readable and withdrawable. Fresh review is required to proceed.

- [The mounted replay](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-mixed-admission/admit-combined.log) returned 409 after withdrawal during the lock wait. The single submitted request survived. No host receipt, seats or private calendar entries were created. Six subsequent changes to funding, confirmation, generation, worker evidence or publication also prevented approval. With the exact facts restored, retrying the same key admitted both travelers once. Replaying the acknowledgement after withdrawal of authority returned the original outcome. Two withdrawals released capacity once.
- [The upgrade rehearsal](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-mixed-admission/admit-upgrade.log) started with the earlier 4323 template and installed the guard with a pending submission. [Rollback](../../../db/rollback/2026-12-16-4348-trail-host-admission-rollback.sql) refused while enabled. Pause and drain admission and mixed dispatch before reverting. The rollback keeps receipts, leases and the stored dispatch key. Reinstallation preserved the outstanding request after worker rotation. Neither helper was executable by client or service roles.
- The v2 reference passed 50 change tests and 37 connected itinerary tests. The separate native trace matched all 28 seat transitions. Local checks passed 568 API tests and 514 component tests. The test type baseline still has 859 diagnostics. The drift report retains 130 previously recorded unapplied tables.

Today 4391 has to come off before 4348. Follow the [present order](#present-rollback-order).

[Commands, traces and logs](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-mixed-admission/README.md). The mixed example uses a fixture for the independent reviewed plan and preceding confirmation. It exercises the real local coordinator, admission, receipt and Compass paths. This leaves combined provider execution, target schema, devices and shared CI open.

## December 17 · Read mixed bookings with the installed payment enum

At `eed3f36af`, calling `trail_mixed_native(NULL::public.trail_mixed_recoveries)` in an empty migrated database raised PostgreSQL 22P02 for `unpaid`. PostgreSQL plans the comparison before reading the first matching booking. The worker fixture used a text column where the installed schema has an enum. A registration failure could therefore pass that fixture.

At `bee745ba6`, [4353](../../../artifacts/api-server/src/migrations/4353_trail_mixed_native_payment_status_text.sql) applies Claude's proposed comparison to the installed 4332 definition using the same guarded edit pattern as 4332. It changes only the comparison to text and verifies the resulting function body. It preserves the original payment label, approval rules, service release conditions and receipt. No change to a payment or payout follows from observing a service cancellation. The [client checks](../../../artifacts/api-server/src/test/capabilityRegistry.test.ts) require the exact migration receipt for mixed operations, dispatch, departure and seat allocation. Revocation, withdrawal, fencing and reconciliation stay available during the upgrade.

The [database regression](../../../artifacts/api-server/src/test/db/trailMixedNative.db.test.ts) exercises the installed reader with seven payment labels. The prior owner rows are synthetic, inserted in a rolled-back transaction. The test restores normal triggers before the reads. A confirmed service cancelled by the Buddy still reports the prior captured payment and original receipt. A declined booking with no effect and no detail satisfies the existing release check only for `failed`. These observations describe existing service rules. They do not settle a refund.

| Local run | Result |
| --- | --- |
| [Before](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/native-red.log) and [after](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/native-green.log) | Two enum failures before, all three checks passed after. The installed execution grants stayed the same. |
| [Fresh migration chain](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/native-fresh.log) | All 33 database tests passed. The replay starts with 388 tables and applies 751 migrations, with 2970 and 3982 still excluded by the existing local runner. |
| [Trips and Roam without mixed dispatch](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/independent/report.json) | All 19 checks passed. A complete restart after a lost acknowledgment retained one native request. Host approval held three seats and added one entry to each of three private calendars. Repeated withdrawal returned the seats, removed the entries and preserved the original receipts. A membership loss stopped delayed execution. An independent party retained its seat. |
| [Mixed dispatch with 4353 only](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/native-only/report.json) | **Failed** with one of eight steps matching. Registration returned 200. Three worker attempts stopped at [the Payments reader](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/native-only/pg-funding-errors.txt) with 22P02 for `paid`. The queued job, original Buddy receipt and separate party remained unchanged. No new Roam request, seat or calendar entry appeared. |
| [Paired lab retry](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/paired-retry/report.json) | All 30 steps matched for H1, K2, K3b, R1a and P6 in a separate copy with the provisional 4354 cast. The earlier run ran out of disk space. The retry used a fresh cluster. The comparison covers dispatch, restart, worker takeover, delayed execution after withdrawal and conflicting receipts. It cannot establish the outstanding payment amount. |
| [Funding comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/amounts-paired.log) | The unintegrated 4354 proposal avoids the enum exception. On a cancelled prior service, two examples with missing payment detail report zero instead of preserving uncertainty. The matching detailed records show 100 captured or 60 remaining after 40 refunded. |

[Per-step seat, receipt and calendar comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/calendar-receipts.csv) · [Commands, raw logs and qualification limits](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/README.md). The API suite passed 216 tests. All 127 focused checks passed with PostgreSQL races enabled. The v2 change and connected itinerary suites passed 50 and 37 tests respectively. The Python replay emitted unclosed SQLite connection warnings.

### Release and recovery

Keep mixed rollout on hold. The [Payments assignment](../claude-mixed-funding-handoff.md) covers authoritative exposure, corrected evidence, selection and payer limits. Rerun the mounted cases against that implementation and exercise P5 after actual release by both owners. Keep the separate access-loss and seat-retention decision open. Synthetic prior confirmations cannot qualify the upstream booking, provider or payment flows.

For an authorized upgrade, drain registration, dispatch, affected host actions and funding workers. Verify the 4332 reader, 4348 host checks, grants and migration ledger on the intended target. Apply the reviewed pair in dependency order using the migration runner. Verify the original receipt, outstanding amounts, seat and calendar counts before resuming. To reverse, drain again, revert any dependent changes first and use the [4353 rollback](../../../db/rollback/2026-12-17-4353-trail-mixed-native-payment-status-text-rollback.sql). It restores the earlier definition including its known error. Keep work paused until repaired. [Rehearsal](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/native-rollback.log) retained the original payment and booking, pending lease, execution grants and unrelated ledger entries. Both directions refused to overwrite an independently modified reader.

## Dispatch after withdrawal

At `b9c7228a6`, [4363](../../../artifacts/api-server/src/migrations/4363_roam_dispatch_withdrawal.sql) reuses the existing roster revision and the locked link. Withdrawing delegation invalidates even a proposal still in transit. An attendee withdrawing actual consent before submission retires any reserved operation and the prior delegation. Reapproval alone cannot start work. The booker must review a fresh scope. Submitted work retains the original receipt and still requires explicit admission withdrawal.

[Before and after evidence](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-dispatch-closure/README.md) · [Mounted schedules](exercise_seats.mjs) · [Populated upgrades](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-dispatch-closure/cutover/observations.jsonl) · [All function changes](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-dispatch-closure/core-fingerprints.log)

- The first worker resumed after consent returned, both before reserve and before execution. A delayed dispatch arrived after withdrawal with and without an earlier job. Four prior submissions became zero. A fresh proposal still issued one request.
- Two lost-reply histories reconciled after a full restart. Three admitted seats and their private calendar entries remained until explicit withdrawal. A separate control booking remained intact.
- Four live-state fixture upgrades distinguished a stale delegation, a pending proposal, a valid reservation and a committed booking. Deployments must still reconcile grants whose earlier withdrawals cannot be reconstructed. The six operating cases and four upgrades have separate input and observation logs. The independent 19 steps and the 28 native transitions passed locally.
- The first attempt touched a link twice during a membership update, leading to a lock cycle with host approval. The final owner shares the private fence and changes the revision once. The host received a review refusal and no seats. The [replacement exercise](exercise_replacements.mjs) also verifies the correct reversal of 4353 before 4332.

Pause and drain the affected writers and workers before changing owners. Check pending delegations and preserve all paid and submitted history. Install after 4343 and the applicable dispatch owners, verify the [exact receipt](../../../artifacts/api-server/src/lib/capability/v2MigrationContracts.ts) and reload the gateway before resuming. For [rollback](../../../db/rollback/2026-12-17-4363-roam-dispatch-withdrawal-rollback.sql), pause the owner, reverse 4363 before 4343, and remove the corresponding deployment receipt through the migration owner. Never restore withdrawn grants. Keep dispatch disabled until the fixed owner is verified again. The older owner lacks this protection. No deployment or provider result follows from this rehearsal.
