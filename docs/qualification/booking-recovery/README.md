# Recovery of the remaining booking owners

Roadmap item 167, with 162 and 165 as dependencies. Branch `claude/rc-booking-recovery`, based on `6b60c992b` of `rumazi/master-v2-upgrade`.

This change adds tests and this evidence. It changes no migration, no route, no worker and no existing test.

## Result

Two executable booking owners remain outside the P5 release and mixed replacement cases: the standalone Roam coordinator and the standalone Buddy coordinator. Both were driven through competing callers, withdrawal during a lock wait, a lost reply, a killed session and a stale approval, on real PostgreSQL sessions.

- 35 new database tests pass locally with none skipped: 17 Roam, 13 Buddy, 5 on the 4363 cutover.
- In every schedule there was at most one admission request per Roam link and one confirmation per Buddy appointment, and every later read returned the receipt first written.
- No defect was found in either owner's recovery. Three behaviours need a decision and are listed under [Decisions](#decisions-not-taken-here).
- Nothing here ran against a deployed or shared database. Target checks for 4350, 4351 and 4363 stay open.

## Inventory

### Owners that can issue a booking effect

| Owner | Effect it issues | Entry point | Background driver | Recovery evidence |
| --- | --- | --- | --- | --- |
| Roam standalone coordinator | One admission request for a reviewed party. The host's approval of it is the seat and the calendar entry. | `POST /roam/coordination/:id` → `roam_coordinate`; `POST /trips/roam/:id/dispatch` → `roam_core_enqueue` | `startRoamCoordinator` → `runRoamCoordinator` (`server/trips/roamCoordinator.ts`) | **This change** |
| Buddy standalone coordinator | One confirmation of an accepted appointment for a traveler, against a payer's attested reservation. | `POST /rent-a-buddy/coordination/:bookingId` and `/payer-reservation` → `rab_owner_review`, `rab_owner_reserve`, `rab_owner_action`, `rab_attest_payer_reservation`, `rab_withdraw_unsubmitted` | None. The caller is the coordinator principal. | **This change** |
| Paired Buddy and Roam replacement | Both effects under one reviewed plan. | `trail_enqueue_mixed`; `runMixedRecovery` | Same worker as Roam | Excluded by the assignment. Existing mixed recovery and P5 suites. |
| Trail fare and party funding | Authorization, hold, capture, refund, void. | `services/payments/trailFareAuthority.ts` from the whole-Trail routes; `reservePartyFunding` from the mixed worker | None of its own | Task 1 and the existing `trailPaid*`, `trailWithdrawalFence`, `trailPartyFundingRace`, `trailFareReleaseRace` suites. Not changed here. |
| Members acting for themselves | A booker's own submit, a host's approve or move, a traveler's own confirm, a buddy's accept, withdraw or release. | `roam_trip_action`, `roam_admission_command`, `rab_quote_action` | None | They write the same ledgers under the same keys as the coordinators. Their replays are part of the suites here. |
| Buddy request sweeper | Offer expiry, rescue refunds, the traveler's trip entry for a confirmed appointment. | `startBuddyRequestSweeper` | Itself | Refunds belong to Payments (Task 1, existing refund suites). The trip entry is covered here: applied once, then idle. |

### What was counted as a booking owner

The assignment does not define "booking provider". Roadmap 167 sits in the Trips dispatch section, so an owner was exercised here when it issues a reservation, confirmation or seat **on someone's behalf under a stored approval**, where a late or repeated execution has to be fenced. Three neighbours were inventoried and left out on that rule:

| Candidate | Counted | Why |
| --- | --- | --- |
| Event seats and waitlist offers (`startEventWaitlistSweeper`, `event_waitlist`) | Inventoried, not exercised | A seat owner in Events with no coordinator, delegation or Trips dispatch. It has its own `eventWaitlist*` and `eventsWaitlist*` suites. |
| Layover booking links (`layover_buddy_create_booking`, `layover_buddy_booking_links`) | Inventoried, not exercised | The traveler's own Buddy request, created with its certified layover context in one call from an authenticated route. No worker or coordinator acts later on a stored approval. Its behaviour after a lost reply was not examined. |
| Rescue refunds (`rab_claim_rescue_finance` in the Buddy request sweeper) | Inventoried, not exercised | A money movement, owned by Payments and Task 1, with existing refund suites. |

No test here asserts anything about a paid booking: nothing reads or expects a Trail withdrawal, a capture or a capture-started marker. Those contracts belong to Task 1.

### Readers that consume existing confirmations

| Reader | What it does | Evidence that it issues nothing |
| --- | --- | --- |
| Carrier readers (`FareOwner.lookup`, `readRefundCredit`, `readCancellation`) | Read a carrier's invoice, credit or cancellation. | The interface has no write method. No production code builds a carrier map: `app.locals.trailFareOwners` is assigned only under `src/test`. |
| `trail_service_evidence`, `trail_mixed_native`, `reviewed_trail_option_bookings`, `roam_compass_outings` | Report stored confirmations. | Declared `STABLE` in the installed catalog; a stable function cannot write. |
| `trail_observe_service` | Records that a service confirmation was seen. | Its only write is `trail_service_observations`. |
| `rab_reconcile_owner_operation`; `roam_coordinate` with `reconcile`, `review` or `proposal` | Report an operation and its receipt. | Covered by the suites: they return the stored receipt and change no row. |
| Trip reservation import, confirm and cancel (`routes/tripReservations.ts`) | Keep the traveler's own record of a booking made elsewhere. | The route calls only `trip_*reservation*` functions: no Roam, Buddy or fare owner. |

### Registration

- `src/index.ts` starts `startRoamCoordinator()` and `startBuddyRequestSweeper()`. No other started worker calls a booking owner.
- `startRoamCoordinator` does nothing unless `ROAM_OWNER_API_BASE`, `ROAM_COORDINATOR_PRINCIPAL` and `ROAM_COORDINATOR_TOKEN_FILE` are all set.
- `roam_trip_coordinators` and `rab_source_contracts` hold the grants that make either coordinator a caller. No application code and no migration writes a row to either. `service_role` has no privilege on the first and read-only access to the second. Both owners are therefore inert until a grant is provisioned outside this repository.
- Before this change no test under `src/test` ran the installed `roam_coordinate`, `roam_core_enqueue`, `roam_core_claim` or `roam_core_finish_outcome`, or `runRoamCoordinator`. The mixed recovery fixture replaces the Roam owner with stub tables and functions, which is why it could not be reused as it stands; the suites here follow its two-worker shape and the throwaway-copy pattern of `paidChangeWorld.ts` instead. The earlier Roam coordinator evidence in `../roam/coordinator-recovery.md` came from local scripts.

### Relation to the held-out Roam journeys

`../claude-roam-heldout-dec18.md` and `../roam/heldout-dec18/` arrived on the base branch while this work was in progress. Those journeys are scored against an independent model and run in their own workflow. Nine of them reach the coordinator: one request however often it is asked (H31), consent lost while queued (H32), two workers (H33, B17), a grant that ends (T07), a worker that dies after the commit or before reserving (T08, T09), and an outing that ends or moves while queued (B05, B06).

The Roam suite here agrees with those outcomes and does not replace them. It adds what a journey script cannot place: a withdrawal, a replacement or a second execute held behind a lock the first transaction owns, a session killed inside execute, the durable state at each interruption, and the coordinator being replaced. The Buddy owner and the 4363 cutover are not in the held-out set.

## The two owners

| | Roam coordinator | Buddy coordinator |
| --- | --- | --- |
| Who may act | The principal in `roam_trip_coordinators` for the trip, until `expires_at`, and only under a delegation the booker gave for the current review. | The principal of an enabled `coordinator` contract in `rab_source_contracts` for the traveler, market and service. The payer's side needs a `central_payer` contract. |
| What is approved | A digest of the link, stop version, outing, checkpoint, party, meeting, times, the principal, the grant's expiry and the roster revision. Any change makes a new digest. | A digest of the appointment's terms (`rab_owner_review`) plus the payer's attestation of the same operation, amount and validity. |
| Durable confirmation | `roam_admission_receipts` keyed by the link id. The same JSON is copied to `roam_trip_links.receipt`, `roam_coord_operations.receipt` and, on closure, `roam_core_jobs.receipt`. | `rab_action_receipts` keyed `coord/<operation>`. The same JSON is on `rab_owner_operations.receipt`. |
| One per subject | `roam_parties` primary key (outing, booker); unique `roam_current_trip_review`; one job per (link, principal, review). | Unique `rab_one_owner_reservation` (one held operation per appointment) and `rab_one_owner_effect` (one confirmation per quote and generation). |
| Expiry | The grant's `expires_at` is checked on entry, after the operation lock and after the last write; a late result rolls back. A worker's lease lasts 30 seconds. The outing's own request and meeting deadlines apply. A queued job has no expiry of its own. | The attestation's `valid_until`, the offer's `expires_at` and start time, and the inventory proof's validity are checked before and after the confirmation. A held operation has no expiry of its own. |
| Retry | Always the same operation. The worker reads first (`reconcile`), reserves only if absent and executes only if reserved. Closing a job needs the current lease. `fenced` and `needs_review` are final: a new review makes a new operation. | Always the same operation id, chosen by the caller. Reserve with identical terms returns the state; different terms raise `operation_key_conflict`. The route reads first and executes only a held operation. `unknown` is never treated as absence; fencing an unseen operation records an absence, so its late reserve is `no_effect`. |
| Transaction shape | Execute is one transaction: admission receipt, party, link receipt and operation state commit together or not at all. | Execute is one transaction: confirmation receipt, appointment status, notice, event and operation state commit together or not at all. |

## Last durable receipt at every interruption

### Roam coordinator

| | Interruption | Last durable receipt | Other durable state | Next worker |
| --- | --- | --- | --- | --- |
| A0 | Before the claim | None | Job queued, no lease | Claims and dispatches |
| A1 | After the claim commits | None | Job queued and leased | Finds nothing until the lease is due, then dispatches |
| A2 | Reserve never delivered | None | As A1 | As A1 |
| A3 | Reserve committed, reply lost | None | Operation `reserved` | Reads `reserved`, executes |
| A4 | Execute never delivered | None | As A3 | As A3 |
| A4k | Owner session killed inside execute, after the admission was written | None: the transaction rolled back | Operation `reserved`, no party, no link receipt | As A3 |
| A5 | Execute committed, reply lost | The admission receipt, on the admission ledger, the link and the operation | Operation `submitted`; job still queued and leased | Reads `submitted` and closes the job on that receipt. It does not execute. |
| A6 | Worker dies before recording the outcome | As A5 | As A5 | As A5 |
| A7 | Worker dies after the outcome commits | The same receipt, now also on the job | Job `submitted` | Finds nothing |
| A8 | Host approval committed, reply lost | The approval receipt under the host's action key | Party `approved`; seats counted | The same key returns the same receipt. A new key is answered `unavailable`. |

### Buddy coordinator

| | Interruption | Last durable receipt | Other durable state | Caller's retry |
| --- | --- | --- | --- | --- |
| B0 | Before the payer attests | None | Appointment `requested` and accepted | Starts from the attestation |
| B1 | Attestation committed, reply lost | None. The attestation is evidence for a reservation, not a booking receipt. | One row in `rab_payer_reservations` | The same attestation is accepted again |
| B2 | Reserve committed, reply lost | None | Operation `held` | Reserve returns `held`; execute confirms |
| B3 | Session killed inside execute, after every write of the confirmation | None: the transaction rolled back | Operation `held`, never `executing`; appointment `requested` | Execute confirms |
| B4 | Execute committed, reply lost | The confirmation receipt, on the action ledger and the operation | Appointment `scheduled`; one notice; projection pending | Read, reconcile and execute all return that receipt |
| B5 | Trip entry applied, reply lost | As B4 | One trip entry | The sweep answers `idle` |

## Schedules forced

Each line is a test. `bookingOwnerRoam.db.test.ts` runs the production worker body and the production transport client against a loopback endpoint that makes the one call the route makes. `bookingOwnerBuddy.db.test.ts` calls the owners in the order the route does.

| Required case | Roam | Buddy |
| --- | --- | --- |
| Competing workers | Two workers claim at once. A worker loses its lease and cannot close the job. A stalled worker and its successor execute together, both blocked inside the owner, and get one receipt. | Two executes of one operation wait together and get one receipt. Two operations for one appointment race for the reservation; one wins. |
| Delayed execution after consent withdrawal | A guest withdraws while execute waits for the link: no request, and re-approval does not revive the dispatch. A withdrawal that arrives behind a running execute leaves the one request; the host then cannot seat the party. | The buddy withdraws acceptance while execute waits: no confirmation. The buddy's withdrawal behind a running execute is refused. The coordinator's grant is switched off while execute waits. The payer withdraws an unsubmitted approval. The payer's reservation lapses. |
| Loss of a successful response | Reply to execute lost. Reply lost and the grant then ends: the job still closes on the original receipt. | Covered by B1, B2, B4 and B5. |
| Restart across transaction boundaries | A1 to A7, and a session killed inside execute. | B0 to B5, and a session killed inside execute. |
| Stale approval after replacement | The booker replaces the draft before and after reserve. A replacement behind a running execute is refused. The host moves the meeting. The delegation is withdrawn and given again. The trip's coordinator is replaced. | After release and a replacement offer, the earlier operation, review and attestation are each refused against the replacement. |
| Original confirmation preserved | Every replay returns the first receipt; the request row is compared before and after. | Every replay returns the first receipt, including after the buddy's release. |
| No duplicate reservation, charge, seat or calendar entry | One request per link, one party per outing and booker, seats and calendar counted per attendee and for an outsider. A second link for the same stop cannot be proposed. | One confirmation, one notice, one event, one trip entry. The owner writes no row to `rent_buddy_booking_payments` in any schedule; collection is a Payments owner. |

Lock waits are real: the waiting session is observed in `pg_stat_activity` before the holder is released. Process death is `pg_terminate_backend` on the session that holds the open transaction. The Buddy owner has no late lock of its own, so the Buddy fixture adds one trigger, in the throwaway database only, that lets a test hold a confirmation after its last write.

## Grants that predate 4363

Before 4363 a member could withdraw approval and approve again, and the booker's earlier delegation became usable again. 4363 fences the delegation at every withdrawal and, at cutover, fences links it can prove are not approved.

`bookingOwnerLegacyGrants.db.test.ts` takes a throwaway database back with the reviewed 4363 rollback, writes grants as that owner wrote them, applies 4363 again and shows:

- A grant revived by withdraw-then-reapprove is stored exactly like one whose approval never lapsed: same columns, same approval order. No table records when an approval or a delegation was written.
- The cutover fences the withdrawn link and the undelegated proposal, and leaves the made request and the queued dispatch exactly as they were. The queued dispatch runs once after the restart.
- [`roam-pending-grants.sql`](roam-pending-grants.sql) classes every link by what is recorded and names the undecidable ones `consent_history_not_recorded`. It runs in a read-only transaction and infers no consent in either direction.

That class also contains every grant given after 4363 with no withdrawal since, so the report is only a reconciliation list when it is run in the drained window of the cutover.

## Decisions not taken here

1. **Roam grants with no recorded history (roadmap 165).** Left alone, such a grant dispatches: the current owner accepts its stored review. Fenced with the statement 4363 already uses (`roam_coordinate(booker, link, 'undelegate', '{}')`), it waits for the booker to delegate again and keeps every member's approval. The test runs each course on its own link. Which course applies on the target, and whether bookers are told, is a product decision.
2. **A Buddy reservation that can no longer execute still excludes the traveler.** A `held` operation whose payer attestation lapsed, or whose appointment the buddy declined, stays `held` until its coordinator fences it. While it is held the traveler's own confirmation is refused with `coordinator_reservation_active`. If the coordinator's contract is switched off, the coordinator cannot fence either. Nothing is duplicated; the offer is stranded until it expires. Whether a lapsed or orphaned hold should release itself is undecided.
3. **Switching a Buddy coordinator contract back on revives its held operations.** With the contract off every coordinator call is refused. With it on again the same held operation executes. Roam closed the equivalent path in 4363. Whether switching a contract off should fence that coordinator's held operations is undecided.
4. **A queued Roam job has no expiry.** It stays queued until a worker closes it, and closes as `needs_review` once the grant has ended. If the worker's environment is never configured it stays queued indefinitely. This is harmless to bookings; whether the booker should see it is undecided.

Recorded for completeness, not a decision: a member who withdraws after the request was submitted leaves a pending request in the host's queue. The host's approval of it is refused with `party_review_required`, no seat is taken and no calendar entry appears.

## Reproduction

The suites run with every other `src/test/db/*.db.test.ts` file in the CI job `api-server · kernel SQL on throwaway database` (`npm run test:db-local`). To run them alone against a database built by `scripts/local-db/up.sh`:

```bash
cd artifacts/api-server
LOCAL_DB_URL=postgresql://postgres@127.0.0.1:<port>/portava_local SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
  node --import tsx/esm --test --test-concurrency=1 \
  src/test/db/bookingOwnerRoam.db.test.ts src/test/db/bookingOwnerBuddy.db.test.ts src/test/db/bookingOwnerLegacyGrants.db.test.ts
```

Each suite copies the migrated database, works in the copy and drops it. The interruption tables above are printed by the tests as `# roam interruption` and `# buddy interruption` lines.

| | Before | After |
| --- | --- | --- |
| Tests under `src/test` that run the installed standalone Roam coordinator owner or its worker | 0 | 22 |
| Database tests that drive the Buddy coordinator owner across sessions | 1 race test and single-session coverage in `rabAppointmentBridge.db.test.ts` | 13 more |
| Local result | — | 35 passed, 0 failed, 0 skipped, on three consecutive runs of the committed files |
| Owner, route or worker behaviour | — | Unchanged |

The local database was PostgreSQL 17 without `pg_cron`, so one unrelated monitoring migration was left out of the local replay. CI builds the full chain on PostgreSQL 16 and is the reference run.

## Rollback

Revert the commit. It removes six files under `artifacts/api-server/src/test/db/` and this directory. There is no schema, data or configuration to undo.

## Still open

- **Target database.** 4350, 4351 and 4363 on the intended target: exact migration receipts, restricted grants, active jobs, paused-worker rollback. The 4363 rollback and reapply passed here on a disposable copy only.
- **The grants report on real rows.** It has only seen synthetic links.
- **A provisioned coordinator.** No environment has a row in `roam_trip_coordinators` or a coordinator contract, so neither owner has run end to end with real credentials, the real route, real HTTP or the real push delivery after a confirmation.
- **Devices.** Reopening a named link after a lost response or process death on a phone, and the booker's view of a fenced or `needs_review` dispatch.
- **Outside this item.** Disputes, live payment behaviour and the combined migration chain remain with their owners. Event waitlist offers, Layover booking links and rescue refunds were inventoried, not exercised.

## For integration

- No migration number was claimed and no shared Payments code was touched, so there is nothing to coordinate with Task 1 beyond the inventory row above.
- `scripts/local-db/run-tests.sh`, its pins and the census acknowledgement file were left alone. The suite names, for Codex to register if they should be a named gate: `src/test/db/bookingOwnerRoam.db.test.ts`, `src/test/db/bookingOwnerBuddy.db.test.ts`, `src/test/db/bookingOwnerLegacyGrants.db.test.ts`.
- No test required a change to `roam_admission_command`, `roam_coordinate`, `trail_mixed_claim` or any other owner. The Roam evaluation does not need to be rerun for this change.
