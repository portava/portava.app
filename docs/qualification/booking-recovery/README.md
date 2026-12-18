# Recovery of the remaining booking owners

Roadmap item 167, with 162 and 165 as dependencies. Branch `claude/rc-booking-recovery`. First written on `6b60c992b` of `rumazi/master-v2-upgrade`; this revision starts from `3c7c91d75`, whose chain includes 4386. The pull request names the head commit and carries the CI run links; a file cannot name its own commit.

This change adds tests and this evidence. It changes no migration, no route, no worker and no test outside its own suites. Line numbers below are at `6b60c992b`.

## Result

Three owners can place a booking for someone else under an approval stored earlier, outside the P5 release and mixed replacement cases:

1. the standalone Roam coordinator,
2. the standalone Buddy coordinator,
3. the host's release of Roam assisted-offer tickets.

Each was driven through competing callers, withdrawal during a lock wait, a lost reply, a killed process or session, and a stale approval, on real PostgreSQL sessions against the installed functions.

- 62 database tests: 25 Roam coordinator, 20 Buddy coordinator, 12 assisted-offer release, 5 on the 4363 cutover. Locally all pass with none skipped.
- In every schedule there was at most one admission request per Roam link, one confirmation per Buddy appointment and one party per traveler, and every later read returned the receipt first written.
- No duplicate was produced and no receipt was lost in the recovery of any of the three. Seven behaviours were raised; they are under [Decisions](#decisions). Five are still open. Decisions 6 and 7, the two with a harm to a person, have since been decided by the owner, and the Roam change is pending on a separate branch. Until it lands the code behaves as described here: a block that is made and undone leaves no record, so a Roam dispatch runs on approvals a member could not withdraw while the block stood; and a guest who withdraws consent after the host approved stays held to the outing with no way to clear it.
- Nothing here ran against a deployed or shared database. Target checks for 4350, 4351 and 4363 stay open, and so does item 167 until they are done.

## What counts as an owner here

The assignment does not define "booking provider". Roadmap 167 sits in the Trips dispatch section and asks for late-execution fencing, so an owner is exercised here when it **issues a reservation, confirmation or seat for someone else, under an approval that person stored earlier**. That is where a late or repeated execution can act on consent that has since changed.

The installed catalog closes the list. It was read from a database built from the full migration chain:

- **Roam seats.** Only two functions write `roam_parties`: `roam_admission_command` and `roam_recovery_action`. `roam_admission_command` is called by the member routes as the acting member, by `roam_trip_action` and by `roam_recovery_action`. `roam_trip_action` is called by the booker's route and by `roam_coordinate`.
- **Buddy confirmations.** Only two functions can set an appointment to `scheduled` or `confirmed`: `rab_quote_action` and `rab_answer_open_request`. `rab_quote_action` is called by the party routes as the acting party, and in SQL by `rab_owner_action`, `rab_plan_confirm_selection`, `rab_plan_accept` and `rab_apply_cash_response`.
- None of these functions is executable by `authenticated`. Every call comes through the API's service client.

### Exercised here

| Owner | Acts for | Stored approval it relies on | Entry point | Background driver |
| --- | --- | --- | --- | --- |
| Roam coordinator | The booker and the party | Each member's consent on the link and the booker's delegation of one reviewed scope | `POST /roam/coordination/:id` (`routes/roamOutings.ts:757`) → `roam_coordinate` (`4240:11`, patched by 4245, 4323, 4343, 4363). Queued by `POST /trips/roam/:id/dispatch` (`:949`) → `roam_core_enqueue` (`4244:9`) | `startRoamCoordinator` (`index.ts:214`) → `runRoamCoordinator` (`server/trips/roamCoordinator.ts:12`) |
| Buddy coordinator | The traveler | The buddy's acceptance, the traveler's coordinator contract and the central payer's attestation | `POST /rent-a-buddy/coordination/:bookingId` (`routes/rentABuddy.ts:2958`) and `/payer-reservation` (`:2930`) → `rab_owner_review`, `rab_owner_reserve`, `rab_owner_action` (`4218:24,43,70`, patched by `4374:162`), `rab_attest_payer_reservation` (`4232:21`), `rab_withdraw_unsubmitted` (`4287:12`) | None. The caller is the coordinator principal. |
| Assisted-offer release | Each traveler who filed an early ticket | The traveler's lane consent and filed ticket | `POST /roam/assistance` with `release` (`routes/roamOutings.ts:673`) → `roam_recovery_action` (`4236:118`, patched by 4351) | None. The caller is the host. |

Two more writers meet that definition and are raced against a withdrawal here, in both orders, without being given a recovery table of their own: a host's approval of a pending Roam request, and a buddy's answer to an unquoted request. Each acts on a request another person stored earlier. Both are one statement by the acting person with no background driver, so the only late execution they can suffer is the crossing shown under [Approvals by the other party](#approvals-by-the-other-party-crossing-a-withdrawal).

### Inventoried and not exercised, with the reason

| Writer | What it does | Why it is not exercised here | Existing evidence |
| --- | --- | --- | --- |
| Paired Buddy and Roam replacement (`trail_enqueue_mixed`, `runMixedRecovery`, `roamCoordinator.ts:53`) | Both effects under one reviewed plan | Excluded by the assignment | The mixed recovery and P5 suites |
| Trail fare and party funding (`services/payments/trailFareAuthority.ts`, `reservePartyFunding`) | Authorization, hold, capture, refund, void | Payments, Task 1. No test here reads or expects a Trail withdrawal, a capture or a capture-started marker. | `trailPaid*`, `trailWithdrawalFence`, `trailPartyFundingRace`, `trailFareReleaseRace` |
| A member's own Roam commands (`routes/roamOutings.ts:544` → `roam_admission_command`): request, withdraw, a host's move | The acting member's own action, recorded under their own key | No stored approval of another person is executed later. They write the same ledger as the coordinator, and their replays are part of the suites here. | This change, as replays; the held-out Roam journeys |
| A host's approval of a pending request (the same route and function, `approve`) | Seats the party the booker requested | It acts on the booker's stored request and the members' consents. It is raced here against a guest's withdrawal of consent and the booker's withdrawal of the request, in both orders. | This change; the held-out Roam journeys |
| The booker's own `submit` (`roam_trip_action`) | The booker requests for the party under the members' consents | It is the statement the coordinator's execute runs. Its withdrawal fencing is the one shown for execute. Only its replay is called directly here. | This change, indirectly |
| A traveler's last-call ticket (`roam_recovery_action` `file`, lane `last`) | The traveler's own request through `roam_admission_command` | The traveler's own action | `docs/qualification/roam/exercise_assistance.mjs` (a local script) |
| A party's own appointment actions (`rab_quote_action`: accept, withdraw, confirm, release) | The acting party's own action | Same ledger and keys as the coordinator. The traveler's confirm and the buddy's withdraw and release are raced against the coordinator here. | This change; `rabAppointmentBridge.db.test.ts` |
| Service plan decisions (`routes/rentABuddy.ts:3058` → `rab_plan_confirm`, `rab_plan_confirm_selection`, `rab_plan_accept`, `rab_accept_team_role`) | The traveler confirms several appointments at once; an incoming or team buddy accepts | Each is the acting party's own decision in one transaction, replayed from its stored receipt. No other principal executes it later. | `rabPlanWriteDeadline.db.test.ts` P1–P10 (lock waits against the close, replay, partial selection, handoff); `rabAppointmentBridge.db.test.ts` |
| A buddy's answer to an unquoted request (`rab_answer_open_request`, `routes/rentABuddy.ts:3311`) | The buddy accepts or declines; an accept schedules the request | It acts on the traveler's stored request. It is raced here against the traveler's cancellation, in both orders. Its close and its lock waits are covered by the existing suites. | This change; `rabPlanWriteDeadline.db.test.ts` (L1 and the answer-window cases), `rabLifecycleTransitions.test.ts` |
| Cash rescue response (`rab_apply_cash_response`, a trigger) | Applies a buddy's stored rescue response as that buddy's acceptance when the rescue offer is inserted | It records an acceptance, not a confirmation: the traveler must still confirm. It does act on a stored response, so it is the nearest neighbour left out. Its recovery was not examined here. | `rabBookingTerms.native.test.ts`; `rabPlanWriteDeadline.db.test.ts` R1, a multi-session test in which checkout waits on the plan row past a buddy's earlier yes and the yes is not used |
| Request creation (five inserts of `rent_buddy_bookings`, including `routes/rentABuddy.ts:2442` and `layover_buddy_create_booking`) | The traveler's own new request, unanswered | No reservation, confirmation or charge is issued. Whether a retried create after a lost reply makes a second request was not examined. | `rentBuddyBookingWriters.test.ts` pins the five sites; `rentBuddyBookingsWriteBoundary.db.test.ts`; `layoverBuddySpecialist.db.test.ts` |
| Event seats and waitlist offers (`event_manage_rsvp`, `claim_waitlist_seat`, `accept_waitlist_seat`, `event_withdraw_excess_offers`; `startEventWaitlistSweeper`, `index.ts:138`) | Seats at an event | A seat owner in Events with no coordinator, delegation or Trips dispatch | `eventWaitlistSeatLock.db.test.ts`, `eventsWaitlist*` |
| Buddy request sweeper (`startBuddyRequestSweeper`, `index.ts:345`) | Offer expiry, rescue refunds, the traveler's trip entry | Refunds are Payments, Task 1. The trip entry is covered here: one real pass of the production sweeper writes it once, and a second pass adds nothing. | This change for the trip entry; the refund suites |

### Readers that consume existing confirmations

| Reader | Evidence that it issues nothing |
| --- | --- |
| Carrier readers (`FareOwner.lookup`, `readRefundCredit`, `readCancellation`) | The interface has no write method. No production code builds a carrier map: `app.locals.trailFareOwners` is assigned only under `src/test`. |
| `trail_service_evidence`, `trail_mixed_native`, `reviewed_trail_option_bookings`, `roam_compass_outings` | Declared `STABLE` in the installed catalog; a stable function cannot write. |
| `trail_observe_service` | Its only write is `trail_service_observations`. |
| `rab_reconcile_owner_operation`; `roam_coordinate` with `reconcile`, `review` or `proposal`; `roam_recovery_action` with `status` | Covered by the suites: they return the stored receipt and change no row. |
| Trip reservation import, confirm and cancel (`routes/tripReservations.ts`) | The route calls only `trip_*reservation*` functions: no Roam, Buddy or fare owner. |

### Registration

- `src/index.ts` starts `startRoamCoordinator()` (`:214`) and `startBuddyRequestSweeper()` (`:345`). No other started worker calls one of the three owners exercised here. `startEventWaitlistSweeper()` (`:138`) is a started worker too: it runs the Events seat owner, which is inventoried above and not exercised.
- `startRoamCoordinator` does nothing unless `ROAM_OWNER_API_BASE`, `ROAM_COORDINATOR_PRINCIPAL` and `ROAM_COORDINATOR_TOKEN_FILE` are all set (`roamCoordinator.ts:85–88`).
- `roam_trip_coordinators` and `rab_source_contracts` hold the grants that make either coordinator a caller. No application code and no migration writes a row to either. `service_role` has no privilege on the first and read-only access to the second. Both coordinators are therefore inert until a grant is provisioned outside this repository.
- The assisted-offer release is gated by the flag `roam_assisted_offers_enabled`.
- Before this change no test under `src/test` ran the installed `roam_coordinate`, `roam_core_enqueue`, `roam_core_claim`, `roam_core_finish_outcome` or `roam_recovery_action`, or `runRoamCoordinator`. The mixed recovery fixture replaces the Roam owner with stub tables and functions, which is why it could not be reused as it stands; the suites here follow its two-worker shape and the throwaway-copy pattern of `paidChangeWorld.ts` instead.

### Relation to the held-out Roam journeys

`../claude-roam-heldout-dec18.md` and `../roam/heldout-dec18/` are scored against an independent model in their own workflow. Nine of those journeys reach the coordinator (H31, H32, H33, B17, T07, T08, T09, B05, B06). The Roam suite here agrees with those outcomes and does not replace them. It adds what a journey script cannot place: a withdrawal, a replacement or a second execute held behind a lock the first transaction owns, a killed session inside execute, a killed worker process, and the durable state at each interruption.

No test here required a change to `roam_admission_command`, `roam_coordinate`, `roam_recovery_action`, `trail_mixed_claim` or any other owner, so the Roam evaluation does not need to be rerun for this change.

## The three owners

| | Roam coordinator | Buddy coordinator | Assisted-offer release |
| --- | --- | --- | --- |
| Who may act | The principal in `roam_trip_coordinators` for the trip, until `expires_at`, under the booker's delegation of the current review | The principal of an enabled `coordinator` contract for the traveler, market and service; the payer's side needs a `central_payer` contract | The outing's host, for a grant on the outing's current checkpoint |
| What is approved | A digest of the link, stop version, outing, checkpoint, party, meeting, times, the principal, the grant's expiry and the roster revision | A digest of the appointment's terms plus the payer's attestation of the same operation, amount and validity | The set of filed tickets the host reviewed, and the subset the host accepted |
| Durable confirmation | `roam_admission_receipts` keyed by the link id, copied to `roam_trip_links.receipt`, `roam_coord_operations.receipt` and, on closure, `roam_core_jobs.receipt` | `rab_action_receipts` keyed `coord/<operation>`, copied to `rab_owner_operations.receipt` | `roam_assistance_grants.release_result`, with each ticket's `state` and its party keyed by the ticket token |
| One per subject | `roam_parties` primary key (outing, booker); unique `roam_current_trip_review`; one job per (link, principal, review) | Unique `rab_one_owner_reservation` and `rab_one_owner_effect` | `roam_parties` primary key (outing, booker); unique `roam_current_grant`; a recorded release is returned before any ticket is read |
| Expiry | The grant's `expires_at`, checked on entry, after the operation lock and after the last write. A worker's lease lasts 30 seconds. A queued job has no expiry of its own. | The attestation's `valid_until`, the offer's `expires_at` and start, and the inventory proof. A held operation has no expiry of its own. | The grant's `release_at` to `release_until` |
| Retry | Always the same operation. The worker reads first, reserves only if absent and executes only if reserved. `fenced` and `needs_review` are final. | Always the same operation id. Different terms raise `operation_key_conflict`. `unknown` is never treated as absence. | The same call. Once a release is recorded, any later call returns it, whatever selection it carries. |
| Transaction shape | Execute is one transaction | Execute is one transaction | The release is one transaction over all tickets, in filing order |

## How each fault is produced

No death is simulated in process.

| Fault | How |
| --- | --- |
| A caller waits behind another | A lock the first transaction holds. The waiter is observed in `pg_stat_activity` before the holder is released. |
| A database session dies mid-transaction | `pg_terminate_backend` on the session while it waits inside the owner. Its transaction rolls back. |
| A reply is lost after the commit | The statement commits on a session of its own, and the server then ends that session before it answers. The caller gets a broken connection. The retry runs on a new session. |
| A worker dies | The worker is a separate operating-system process (`bookingOwnerRoamWorkerProcess.ts`, running the production loop body) ended with `SIGKILL`, either at a Core call or while its HTTP call to the owner is in flight. |
| A request or reply is lost on the wire | The loopback owner endpoint destroys the socket before the owner runs, or after it commits. The worker lives and hears a failed request. |
| The API and the sweeper | A separate process (`bookingOwnerBuddyApiProcess.ts`) mounts the production Rent-a-Buddy router and starts and stops the production request sweeper as the server does. Both use the real supabase-js client over `postgrestSqlBridge.ts`, on the suite's throwaway database. Every fetch that is not to loopback is refused and counted. With push switched on and one device token seeded for the buddy, exactly one push is attempted after the execute and refused at the process boundary; the replays and the second sweeper pass attempt none. Two things make this less than the deployed path: the identity gate opens only because the child process inherits `NODE_TEST_CONTEXT`, under which the mock identity provider counts for bookings; and the injected client does not pass through the schema capability check that wraps the production service client (`withV2SchemaCapability`). |
| Time passes | The only simulated element: a lease's due time, a grant's expiry or a release window is moved by an update. One Buddy case waits 1.7 real seconds for an attestation to lapse. |

The Buddy owner has no late lock of its own, so its fixture adds two triggers, in the throwaway database only, that let a test stop execute after the confirmation is written and again after the operation row is marked confirmed. Two more triggers of the same kind stop a buddy's answer after it has scheduled the request, and a host's approval after its receipt is written. Where two sessions are said to wait together, both are read as waiting on a lock in one reading of `pg_stat_activity` before either is released.

## Last durable receipt at every interruption

### Roam coordinator

| | Interruption | Last durable receipt | Other durable state | Next worker |
| --- | --- | --- | --- | --- |
| A0 | Before the claim | None | Job queued, no lease | Claims and dispatches |
| A1 | Worker process killed after its claim commits | None | Job queued and leased | Finds nothing until the lease is due, then dispatches |
| A2 | Reserve never delivered | None | As A1 | As A1 |
| A3 | Reserve committed, reply lost on the wire | None | Operation `reserved` | Reads `reserved`, executes |
| A3k | Worker process killed while reserve is in flight | None | As A3 | As A3 |
| A4 | Execute never delivered | None | As A3 | As A3 |
| A4k | Owner session killed inside execute, after the admission was written | None: the transaction rolled back | Operation `reserved`, no party, no link receipt | As A3 |
| A5 | Execute committed, reply lost on the wire | The admission receipt, on the admission ledger, the link and the operation | Operation `submitted`; job still queued and leased | Reads `submitted` and closes the job on that receipt. It does not execute. |
| A5k | Worker process killed while execute is in flight | As A5 | As A5 | As A5 |
| A6 | Worker process killed before it records the outcome | As A5 | As A5 | As A5 |
| A7 | Worker process killed after the outcome commits | The same receipt, now also on the job | Job `submitted` | Finds nothing |
| A8 | Host approval committed, reply lost to a dead connection | The approval receipt under the host's action key | Party `approved`; seats counted | The same key returns the same receipt. A new key is answered `unavailable`. |

### Buddy coordinator

| | Interruption | Last durable receipt | Other durable state | Caller's retry, on a new session |
| --- | --- | --- | --- | --- |
| B0 | Before the payer attests | None | Appointment `requested` and accepted | Starts from the attestation |
| B1 | Attestation committed, reply lost | None. The attestation is evidence for a reservation, not a booking receipt. | One row in `rab_payer_reservations` | The same attestation is accepted again |
| B2 | Reserve committed, reply lost | None | Operation `held` | Reserve returns `held`; execute confirms |
| B3a | Session killed inside execute, confirmation written, operation not yet marked | None: the transaction rolled back | Operation `held`, never `executing`; appointment `requested` | Execute confirms |
| B3b | Session killed inside execute after its last write | None: the transaction rolled back | As B3a | Execute confirms |
| B4 | Execute committed, reply lost | The confirmation receipt, on the action ledger and the operation | Appointment `scheduled`; one notice; projection pending | Read, reconcile and execute all return that receipt |
| B5 | Trip entry applied, reply lost | As B4 | One trip entry | The sweep answers `idle` |

### Assisted-offer release

| | Interruption | Last durable receipt | Other durable state | Host's retry, on a new session |
| --- | --- | --- | --- | --- |
| R0 | Before the release is sent | None | Tickets `filed` | Releases |
| R1 | Session killed inside the release, after the first traveler was seated | None: the transaction rolled back | Tickets `filed`, no party, no seat | Releases; each traveler is seated once |
| R2 | Release committed, reply lost | `release_result` on the grant | Tickets `approved`, one party each, seats counted | Returns the recorded release |

In the Roam table, A0, A4k and A8 each come from a test of their own; the other rows are printed by one table test.

A recorded release is readable by the host only while the grant is active and the outing is on the same checkpoint. After the host revokes the grant or moves the meeting, the host's replay is answered `not_found` or `review_selection_again` and repeats nothing; the seats stand and each traveler still reads theirs through `status`.

## Schedules forced

Each cell names what a test does. Suites: `bookingOwnerRoam.db.test.ts`, `bookingOwnerBuddy.db.test.ts`, `bookingOwnerRelease.db.test.ts`.

| Required case | Roam coordinator | Buddy coordinator | Assisted-offer release |
| --- | --- | --- | --- |
| Competing workers | Two workers claim at once. A claim made while another worker's claim transaction is still open finds nothing and does not wait. A killed worker's claim cannot close the job. A stalled worker and its successor execute together, both blocked inside the owner, and get one receipt. | Two executes of one operation wait together and get one receipt. Two operations for one appointment race for the reservation. A fence races an execute in both orders. | Two releases at once: one decides, the other waits and returns the same release. |
| Delayed execution after consent withdrawal | A guest withdraws while execute waits for the link. A withdrawal behind a running execute. A member is removed from the trip while execute waits. Then, with execute held in transit: a member removed or leaving, the stop edited or removed, a block between members or by the host, the booker withdrawing approval or the delegation. In every case no request is made while the change stands. What happens when the change is undone before the execute lands is in the next section. | The buddy withdraws acceptance while execute waits, and behind a running execute. The traveler cancels while execute waits, and behind a running execute. The coordinator's grant is switched off. The payer withdraws an unsubmitted approval. The payer's reservation lapses. | A traveler withdraws consent while the release waits for them: not seated, and a new consent does not seat them. A withdrawal behind a running release: the seat stands until the traveler withdraws it. |
| Loss of a successful response | Reply to execute lost on the wire. Reply lost and the grant then ends. Host approval lost to a dead connection. | B1, B2, B4, B5 | R2 |
| Restart across transaction boundaries | A1 to A7 with killed worker processes, and a session killed inside execute | B0 to B5, and sessions killed at both points inside execute | R0 to R2 |
| Stale approval after replacement | The booker replaces the draft before and after reserve. A replacement behind a running execute is refused. The host moves the meeting. The delegation is withdrawn and given again. The trip's coordinator is replaced. The outing ends. | After release and a replacement offer, the earlier operation, review and attestation are each refused against the replacement. The replacement then confirms once under its own review, attestation and operation. | A moved meeting, a revoked grant or a closed window releases nobody. A ticket not reviewed, a reviewed ticket not filed and an accepted ticket not reviewed are refused. A ticket filed behind a running release is refused. A traveler's own later request supersedes their ticket and is not overwritten. |
| Original confirmation preserved | Every replay returns the first receipt; the request row is compared before and after. | Every replay returns the first receipt, including after the buddy's release and after the traveler's cancellation. | A later call with another selection returns the recorded release. |

Refusals asserted for a Roam dispatch held in transit while the change stands: `review_selection_again` (409) when a member is removed or leaves, the stop is edited or removed, or a block appears; `forbidden` (403) when the booker withdraws approval or the delegation. The job closes `fenced` in each case.

### Withdrawn and restored while the dispatch is in transit

The execute is held on the wire, the change is made, the change is undone, and the execute is released. Whether the dispatch runs depends on whether the change left a record.

| Change made and undone | What it leaves behind | The late execute | Job |
| --- | --- | --- | --- |
| A member is removed from the trip and added back | The member's approval and the delegation are gone | 403 `forbidden`, no request | `fenced` |
| A member leaves the trip and rejoins | The same | 403 `forbidden`, no request | `fenced` |
| A member is removed, added back and approves again | The delegation is gone | 403 `forbidden`, no request | `fenced` |
| A guest withdraws approval and approves again | The delegation is gone | 403 `forbidden`, no request | `fenced` |
| The booker withdraws approval and approves again | The delegation is gone | 403 `forbidden`, no request | `fenced` |
| The booker withdraws the delegation and delegates again | A new delegation and a new queued job | 409 `party_review_required` for the old operation, no request | The old job `fenced`; the new one is queued |
| The stop is removed from the plan and restored (by a direct update: no route or function was found that restores a removed stop) | Nothing | 200, the request is made | `submitted` |
| One member blocks another and unblocks | Nothing | 200, the request is made | `submitted` |
| The host blocks a member and unblocks | Nothing | 200, the request is made | `submitted` |

In the last three rows the owner refuses the reviewed scope while the change stands (`review_selection_again` on a read), and that refusal is stored nowhere. One request is made, once, under the approvals still stored. Those approvals are not evidence that every member still agrees: while a block stands, a member's withdrawal of approval is itself refused (`not_found`), because `roam_trip_action` checks the link's scope before it reads the action. A separate test pins that sequence: block, a refused withdrawal by each member, unblock, and the late execute makes the request. Only the booker's withdrawal of the delegation gets through under a block, and it does fence the dispatch. The stop row is kept as a test of the owner, but no product path reaches it. Decision 6 is about blocks and similar visibility changes. The owner function was not changed.

### Approvals by the other party crossing a withdrawal

| Approval | Withdrawal | Withdrawal commits first | Approval commits first |
| --- | --- | --- | --- |
| The host approves a pending Roam request | A guest withdraws consent | The approval waits, then is refused `party_review_required`. The request stays pending, nobody is seated. | The withdrawal waits behind the approval. The party is `approved` and stays so: two places held, the outing gone from every member's calendar, and the guest still counted as attending (decision 7). |
| The host approves a pending Roam request | The booker withdraws the request | The approval waits, then is answered `unavailable`. The party is `withdrawn`, nobody is seated. | The withdrawal waits, then applies: the party is `withdrawn` and the places are returned. |
| A buddy accepts an unquoted request | The traveler cancels it | The answer waits, then is answered `invalid_transition`. The request is cancelled and was never scheduled. | The cancellation waits, then applies to the scheduled booking, as it would a minute later. A late answer cannot bring it back. |

In each order one admission request exists for the Roam link, and the coordinator's held appointment, the trip and the calendars are untouched by the unquoted request.

## No duplicate reservation, charge, seat or calendar entry

- **Reservation.** One admission request per Roam link; a second link for the same stop cannot be proposed. One held Buddy operation per appointment and one confirmation per quote and generation. One party per traveler at an outing.
- **Seat.** Seats are counted after every schedule: per attendee for the coordinator, and against capacity for the release. The early release keeps two places free and answers `unavailable` beyond that.
- **Calendar entry.** Roam: counted for each attendee, the coordinator and an outsider. Buddy: one trip entry per request, written by a real pass of the production sweeper after an execute through the mounted route, and still one after a second pass and two replays. After a buddy's release the same entry reads "Buddy replacement needed"; after the replacement confirms it is the replacement's appointment. A cancellation behind a confirmation leaves no entry.
- **Charge.** The coordinator owner writes no row to `rent_buddy_booking_payments` in any schedule; collection belongs to Payments. What this owner's guards do when a charge is written is exercised:
  - A charge on an appointment that is not confirmed is refused (`rab_check_appointment_charge`, `4204:4`, patched by `4317:187`), in either order against a reserve.
  - A charge that arrives while execute runs waits for it. It is accepted after the confirmation and refused if execute dies.
  - After the confirmation only the attested amount is accepted (`rab_check_coordinated_charge`, `4232:72`), once per idempotency key and once per attempt number.
  - A second captured attempt of the attested amount under a new key and a new attempt number is stored by the table's guards. The test asserts this as current behaviour at the database layer: two captured rows, one confirmation. Refusing it is the work of Rent-a-Buddy checkout (decision 5).
  - A replacement offer is refused while the original's charge is unreconciled.
  - `rabAppointmentBridge.db.test.ts:1356–1364` covers the amount guard and reconciliation in one session. The races are new here.

## Grants that predate 4363

Before 4363 a member could withdraw approval and approve again, and the booker's earlier delegation became usable again. 4363 fences the delegation at every withdrawal and, at cutover, fences links it can prove are not approved.

`bookingOwnerLegacyGrants.db.test.ts` takes a throwaway database back with the reviewed 4363 rollback, writes grants as that owner wrote them, applies 4363 again and shows:

- A grant revived by withdraw-then-reapprove is stored exactly like one whose approval never lapsed: same columns, same approval order. No table records when an approval or a delegation was written.
- A roster revision does not settle it. 4343 already wrote one when a member left the trip. A link that has one, whose party then approved again and was delegated again, and where a member then withdrew and approved again before 4363, shows the same revision and the same grant as if nothing had happened.
- The cutover fences the withdrawn link and the undelegated proposal, and leaves the made request and the queued dispatch exactly as they were. The queued dispatch runs once after the restart.
- [`roam-pending-grants.sql`](roam-pending-grants.sql) classes every link by what is recorded and names every delegated, fully approved, unsubmitted link `consent_history_not_recorded`. A link whose receipt names a request is `submitted`; a link whose receipt is the owner's refusal (the outing had ended, for example) is `refused`, and the receipt's outcome is reported beside it. It reports whether a revision is recorded but does not use it to class a row. It runs in a read-only transaction and infers no consent in either direction.

That class also contains every grant given after 4363, because nothing dates a grant. The report is a reconciliation list only when it is run in the drained window of the cutover, before any new grant can be given.

## Decisions

Decisions 1 to 5 are not taken here and are still open. Decisions 6 and 7 were decided by the owner on 2026-12-18, as relayed by the integration review. This branch changes no owner function: the Roam change is being prepared on a separate branch, and the tests named below pin the code as it is until that branch changes them.

What the owner agreed:

- People can always withdraw or cancel, even while a block stands, and a guest who withdraws is freed at once for other outings.
- After a late withdrawal the party's places are held briefly and then released, and the booker and the host are told. The length of the hold is not decided yet.
- A block ends any booking permission that has not been used yet, for good.
- People can ask to join a public outing before it starts.

1. **Roam grants with no recorded history (roadmap 165).** Left alone, such a grant dispatches: the current owner accepts its stored review. Fenced with the statement 4363 already uses (`roam_coordinate(booker, link, 'undelegate', '{}')`), it waits for the booker to delegate again and keeps every member's approval. The test runs each course on its own link. Which course applies on the target, and whether bookers are told, is a product decision.
2. **A Buddy reservation that can no longer execute still excludes the traveler.** A `held` operation whose payer attestation lapsed, whose appointment the buddy declined or which the traveler cancelled stays `held` until its coordinator fences it. While it is held the traveler's own confirmation is refused with `coordinator_reservation_active`. If the coordinator's contract is switched off, neither the coordinator nor the payer can clear it. Nothing is duplicated; the offer is stranded until it expires. The tests pin this behaviour so that a change is seen.
3. **Switching a Buddy coordinator contract back on revives its held operations.** With the contract off every coordinator call is refused. With it on again the same held operation executes with no fresh review. Roam closed the equivalent path in 4363. Also pinned.
4. **A queued Roam job has no expiry.** It closes as `needs_review` once the grant has ended, and stays queued indefinitely if the worker's environment is never configured. Harmless to bookings; whether the booker should see it is undecided.
5. **Rent-a-Buddy checkout hardening: a second captured attempt.** This belongs to Rent-a-Buddy checkout, not to Task 1's Trail fares, and is a hardening item, not a defect in the coordinator. After a confirmation, the coordinated-charge guard accepts a second captured row of the attested amount under a new idempotency key and attempt number. The guard bounds each charge's amount, not the number of attempts that capture it. The database test asserts that outcome as current behaviour. At 17bb5c3d4 the Payments API stops checkout when a failed or canceled attempt shows captured funds and stops confirmation when another attempt already shows a capture. All 198 payment slice tests passed against a synthetic processor. A direct write or a capture arriving after the read remains outside this check.
6. **A block made and undone leaves no fence on a Roam dispatch.** Decided: a block ends any unused booking permission for good, and a member can withdraw while a block stands. Change pending. What the current code does, pinned as today's result:
   - While a member blocks another, or the host blocks a member, the link is out of scope and the dispatch is refused. Nothing records that. Once the block is removed, the stored approvals and the delegation count again and the dispatch makes its request.
   - A member cannot withdraw approval while the block stands. `roam_trip_action` checks `roam_trip_scope` before it reads the action and answers `not_found`. So the approval that is used after the unblock is one the member had no means to take back. The booker's `undelegate` is not scope-checked and does fence the dispatch.
   - It is wider than a dispatch in transit. A block made and undone before the worker's next call leaves the same absence of trace. It is bounded by the coordinator grant's expiry and the outing's request window.
   - The neighbouring owners already treat this as final. A block retires an unconfirmed Buddy offer for good (4202, trigger `rab_block_retires_offers`), and 4343 closed the same gap for lost trip access with a roster revision. Roam has no trigger on `blocks`.
   - A stop removed and restored behaves the same way in the test, but no route or function was found that restores a removed stop, so the question put to the owner was limited to blocks and similar visibility changes, and the answer above covers blocks.
7. **Consent withdrawn after the host has approved.** Decided: the guest is freed at once, the party's places are held briefly and then released, and the booker and the host are told; the length of the hold is still open. Change pending. What the current code does, pinned as today's result: the withdrawal changes only the link's list of approvals. This is the seat-retention question already open in [`../roam/coordinator-recovery.md`](../roam/coordinator-recovery.md) ("Keep the separate access-loss and seat-retention decision open"); the decision above answers it except for the length of the hold, which should be settled once, there.
   - **The guest stays held to the outing.** `roam_party_conflict` and `roam_transition_guard` read the link's `people`, not its approvals, so the guest is refused any overlapping outing with `other_commitment`. The guest has no command that clears it: their own withdrawal finds no request of theirs (`request_changed`), and they cannot act for the booker (`forbidden`).
   - **The places stay held and the party cannot check in.** The party stays `approved` with its places; the booker's check-in is refused `party_review_required`; the outing leaves every member's calendar.
   - **The host is not told.** Neither the function nor its route (`routes/roamOutings.ts`, the trip action) writes anything for the host.
   - **"Until the booker withdraws" is not always possible.** `roam_admission_command` answers `not_found` when the booker can no longer view the outing, before it reads the withdrawal: for example after the host blocks the booker, or the post is hidden. The guest's fresh approval is refused the same way while that block stands. The test pins the blocked case: two places held and nobody able to release them.
   - The exits that exist: the guest approves again; the booker withdraws, when they can still see the outing; the host moves the outing and the party lapses; the outing ends. The first two are run in the test.

Recorded for completeness, not decisions:

- A member who withdraws after the request was submitted leaves a pending request in the host's queue. The host's approval of it is refused with `party_review_required`; no seat is taken and no calendar entry appears.
- When the outing ends while a dispatch is in transit, the late execute is answered with a refusal receipt (`outcome: ended`) and the job closes as `submitted` on that receipt. `submitted` means the owner answered, not that a request stands. No party and no seat exist.
- A consent withdrawn behind a running release does not undo the seat that release gave. The traveler's own withdrawal does, and a replay does not seat them again.
- The central payer can record two attestations for one appointment. Only one can be reserved; the second reservation meets the unique index `rab_one_owner_reservation`, which the route answers as 409 `plan_changed`.

## Reproduction

The suites run with every other `src/test/db/*.db.test.ts` file in the CI job `api-server · kernel SQL executed on a throwaway database` (`npm run test:db-local`, four shards). To run them alone against a database built by `scripts/local-db/up.sh`:

```bash
cd artifacts/api-server
LOCAL_DB_URL=postgresql://postgres@127.0.0.1:<port>/portava_local SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
  node --import tsx/esm --test --test-concurrency=1 \
  src/test/db/bookingOwnerRoam.db.test.ts src/test/db/bookingOwnerBuddy.db.test.ts \
  src/test/db/bookingOwnerRelease.db.test.ts src/test/db/bookingOwnerLegacyGrants.db.test.ts
```

Each suite copies the migrated database, works in the copy and drops it. The interruption tables above are printed by the tests as `# roam interruption`, `# buddy interruption` and `# release interruption` lines.

| | Before | After |
| --- | --- | --- |
| Tests under `src/test` that run the installed standalone Roam coordinator owner or its worker | 0 | 30 |
| Tests that run the installed assisted-offer release | 0 | 12 |
| Multi-session tests of the Buddy coordinator owner | 1 race test and single-session coverage in `rabAppointmentBridge.db.test.ts` | 20 more |
| Tests that execute through the mounted coordination route and run the production request sweeper against a database | 0 | 1 |
| Local result | — | 62 passed, 0 failed, 0 skipped, on consecutive runs, on the chain at `3c7c91d75` |
| Owner, route or worker behaviour | — | Unchanged |

The local database was PostgreSQL 17 without `pg_cron`, so one unrelated monitoring migration was left out of the local replay. CI builds the full chain and is the reference run. Until a hosted shard has run these files, the result is a local one.

## Rollback

Revert the branch's commits. They add ten files under `artifacts/api-server/src/test/db/` and this directory. There is no schema, data or configuration to undo.

## Still open

- **Target database.** 4350, 4351 and 4363 on the intended target: exact migration receipts, restricted grants, active jobs, paused-worker rollback. The 4363 rollback and reapply passed here on a disposable copy only.
- **The grants report on real rows.** It has only seen synthetic links.
- **A provisioned coordinator.** No environment has a row in `roam_trip_coordinators` or a coordinator contract, so neither coordinator has run end to end with real credentials, real PostgREST or the real push delivery after a confirmation. The Buddy route and sweeper ran here in a local process over a SQL bridge, with the launch gates opened by fixture rows; the Roam route was not mounted.
- **The assisted-offer release on a device.** The host's review screen, a lost response and reopening the release.
- **Devices.** Reopening a named link after a lost response or process death on a phone, and the booker's view of a fenced or `needs_review` dispatch.
- **Not examined.** The cash rescue response trigger beyond the existing R1 test, and whether a retried request creation makes a second request.
- **Outside this item.** Disputes, live payment behaviour and the combined migration chain remain with their owners.

## For integration

- No migration number was claimed and no shared Payments code was touched. Nothing here is for Task 1: decision 5 is a Rent-a-Buddy checkout hardening item.
- `scripts/local-db/run-tests.sh`, its pins and the census acknowledgement file were left alone. The four suites are already registered as required database suites.
- The Roam suite starts one short-lived Node process per killed worker, with `--import tsx/esm`. The Buddy suite starts one more, `bookingOwnerBuddyApiProcess.ts`, for the mounted route and the sweeper, and ends it when the suite ends. That file is new and is not a test file; it refuses to start unless its database is a `booking_owner_` copy on loopback.
- The Buddy fixture now publishes inventory the production reader accepts (its digest is the digest of its own terms), so the proof the route computes and the proof the fixture passes name the same evidence.
