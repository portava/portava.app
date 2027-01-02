# Owner decisions of 2026-12-22: what the database does, and what is missing

For Codex, before any production logic changes. Written by the Task 5 session (tests and evidence only).

- Compared against `rumazi/master-v2-upgrade` at `d046142d6` (the head of pull request 832 on 2026-12-22).
- The owner decided all six open items on 2026-12-22. The owner called the 10-minute and 15-minute windows product defaults that still need checking against real booking flows.
- **Result: decisions 1 to 5 are not in the database. Each needs a migration, which is Codex's. Decision 6 is in effect and needs no change.**
- This branch changes no migration, route, worker or owner function, and no existing test file.

## Summary

| # | Decision | Database today | Missing |
|---|---|---|---|
| 1 | A Roam approval with incomplete history needs fresh approval | A grant from before 4363 dispatches on its stored review | A cutover step that ends every such grant |
| 2 | A Buddy reservation that cannot execute is released after 10 minutes, or at once on a cancellation or withdrawn consent | It stays `held` until its coordinator fences it | A release rule, and a record of when the reservation became unexecutable |
| 3 | A Buddy coordinator switched back on needs a fresh review | The held operation executes again | A record that the permission was interrupted |
| 4 | A queued Roam job expires 15 minutes after it was first enqueued | No expiry, and no enqueue time is stored | An enqueue time and an expiry rule |
| 5 | One successful capture per checkout, enforced in the database | A second captured attempt is stored | A database rule, and a separate place for an unexpected outside capture |
| 6 | The late-withdrawal hold is 600 seconds | 600 seconds, in `roam_withdrawal_hold_seconds()` | Nothing. A test now pins the value |

## Numbered on December 27

The owner approved numbers for the tested proposals on 2026-12-27 and called these decisions final. The rest of this document describes the time before. All of these are applied nowhere yet.

| Decision | Migration | What it does |
|---|---|---|
| 1, A | 4430, then 4432 | Everyone on an unsent Roam request approves again, once. The handovers that are left end |
| 2, 3, B and Q for Buddy | 4433 | A reservation ends at once on a cancellation or a permission that is switched off, and ten minutes after it ran out |
| 4, B, C, P and Q for Roam | 4434 | A handover runs out 15 minutes after it was first queued, and ends when the coordinator or the hosts change |

They run in the window of [this run document](../roam/apply-4428-4432.md). Not numbered, because something is missing:

- **The 15 minutes for paired Trail stops (D and S), `bookingPairedExpiryRehearsal.sql`.** A pair that ran out keeps its registration and nothing can register it again or resolve it: missing are the fresh registration, the operator's way to close a retained pair, and the booker's notice. It has no rollback. Until then a paired stop has no 15-minute limit, and a change of its Roam coordinator does not end the members' approvals.
- **The coordinator cycle, `bookingCoordinatorCycleProposal.sql`.** It goes on after the paired rule. The API and the app that send the cycle have to be released first, or older apps cannot approve after a change. The deletion of an account clears its two tables (`roam_approvals_shown`, `roam_approval_cycles`), as the owner decided; that is part of the proposal since 2026-12-27. Until it is installed 4434 ends the approvals after a change without telling the members, and an approval that was on its way during the change can count for the new coordinator.
- **Decision 5, one capture per checkout.** The six payment drafts go in together or not at all, and [what has to be settled first](payment-contract-20261222.md) is not settled. `bookingCaptureRehearsal.sql` cannot stand beside them, has no rollback, and refuses to install over an existing second capture.
- **The booker's notice when a queued handover runs out later (C, R).** 4430 tells the people of requests that are open at the rollout. Afterwards nothing writes a notice. For the handovers 4434 ends it is written and tested, and needs only a number: `../rc-notification-cutover/roam-unsent-notices-proposal.sql`, with its rollback. Paired stops and changed hosts stay in the draft `../rc-notification-cutover/roam-notices-draft.sql`.

## How the current behaviour was established

Each "today" statement rests on the installed function text at `d046142d6` and on a test that hosted CI runs on a throwaway database.

1. `bookingOwnerLegacyGrants.db.test.ts`, "left alone, the revived grant dispatches". `roam_coordinate` accepts the stored review of a grant written by the owner 4363 replaced.
2. `bookingOwnerBuddy.db.test.ts`, "the payer's reservation lapses before execute" and "the traveler's coordinator grant is switched off while execute waits". `rab_owner_guard` refuses the traveler's own confirmation with `coordinator_reservation_active` for as long as a `held` row exists. Only `rab_owner_action(..., 'fence')` changes `held` to `no_effect`, and it needs the coordinator's contract to be on.
3. The same second test: after `rab_source_contracts.enabled` goes to false and back to true, `execute` confirms the old operation.
4. `roam_core_jobs` (4244) has one time column, `due`. `roam_core_claim` (4283) sets it to now plus 30 seconds at every claim, so the time of the first enqueue is not stored anywhere.
5. `bookingOwnerBuddy.db.test.ts`, "a charge cannot land on a held reservation": a second `succeeded` row with a new key and attempt number is stored. The table's rules are one row per key (`rbbp_key_once`), one per attempt number (`rbbp_attempt_once`) and the amount check in `rab_check_appointment_charge`.
6. `4391_roam_withdrawal_hold.sql` line 52.

## Decision 1: legacy Roam approvals

Decided: require fresh approval. Never infer consent from incomplete history. Keep confirmed bookings and historical receipts.

- The stored rows of a grant from before 4363 cannot be told apart from a grant given later ("a grant revived by withdraw-then-reapprove is stored exactly like one whose approval never lapsed"). The read-only report `roam-pending-grants.sql` classes them `consent_history_not_recorded`, and is a complete list only in the drained window of the cutover.
- The remedy exists already: `roam_coordinate(booker, link, 'undelegate', '{}')`, the statement 4363 runs for links it can prove unapproved. The job then closes as `needs_review`, no request is made, and the booker hands over again.
- **Missing:** a cutover step, run while the Roam owner is paused, that applies that statement to every link with a grant and no request sent. It must not touch a link whose request was sent, admitted or checked in.
- New test (passes today): "fresh approval for every grant not yet used" applies exactly that statement to every unsent grant, also one whose worker died holding a lease, and shows that no request is made, every member's approval is kept, sent requests and their receipts are unchanged, and running the step twice changes nothing.
- When the step is in a migration, the assertions for "course A" in `bookingOwnerLegacyGrants.db.test.ts` (lines 149 to 153 and 167 to 173) change: a grant left alone no longer dispatches.

Owner's answer (follow-up of 2026-12-22): the booker must delegate again. Each member's approval is kept while the itinerary, participants, price and terms are unchanged and the consent is still valid; otherwise the affected members approve again. The blocking rules stay. See "Follow-up decisions" below: the database already behaves this way.

## Decision 2: a Buddy reservation that cannot execute

Decided: release automatically after 10 minutes, counted from the moment it became unexecutable. Release at once on a definitive cancellation or withdrawn consent. Reconcile any uncertain payment or execution outcome before releasing.

A `held` operation becomes unexecutable in these ways. Only the first two have a stored time today.

| Cause | When | Stored today |
|---|---|---|
| The payer's attestation lapses | `rab_owner_operations.valid_until` | yes |
| The offer expires | `rent_buddy_bookings.expires_at` | yes |
| The buddy withdraws acceptance or declines | at that action | not on the operation |
| The traveler cancels | `rent_buddy_bookings.cancelled_at` | on the booking |
| The reviewed terms change (new quote, retired quote) | at that change | no |
| The coordinator's contract is switched off | at that switch | no: `rab_source_contracts` has no time column |

- **Missing:** the release itself; the time of the last four causes; and a way to release when the coordinator's contract is off, because today every coordinator call is then refused and the payer's `rab_withdraw_unsubmitted` answers `source_not_authorized` or `unsubmitted_absence_not_proved`.
- The owner never rests in `executing` (execute is one transaction), so the uncertain outcome to reconcile lies with the central payer's reservation, not in this table.
- Request to Codex: do not make the release depend on a scheduler alone. Decision 4 exists because a worker may never run. If the guard itself stops honouring a hold that has been unexecutable for 600 seconds, a stopped sweeper cannot strand a traveler.
- New test (fails today, by design): "a reservation whose attestation lapsed stops excluding the traveler after ten minutes". It ages the operation row and calls no sweeper. If Codex releases by sweeper, the test needs one added line that runs it.
- Not written yet, because the test needs to know where the time is stored: the other causes, and the 10-minute boundary for them.
- Pinned assertions that change with the migration, all in `bookingOwnerBuddy.db.test.ts`: lines 169 to 174 (buddy withdraws: "can only be fenced"), 208 to 213 (contract off), 230 to 233 (attestation lapsed) and the matching lines in "the traveler cancels while execute waits".

Owner's answer (follow-up of 2026-12-22): switching the permission off is withdrawn consent. Execution is prevented and unused reservations are released at once; switching it on again never revives an old operation. See "Follow-up decisions" below.

## Decision 3: a Buddy coordinator switched back on

Decided: require a fresh review, as Roam does. A held operation never revives automatically.

- **Missing:** anything durable that says the permission was interrupted. The simplest form is to end (`no_effect`) every `held` operation of that coordinator and traveler when the contract is switched off, in the same transaction.
- New tests (fail today, by design): "an operation held across an interruption never executes" (also when execute was already waiting for the booking when the permission went off and came back), and "after the interruption a fresh review confirms once" (a new attestation and a new operation can be reserved, which needs the old one out of the one-reservation index).
- New test (passes today): a confirmation made before the interruption keeps its receipt on every replay after it.
- Pinned assertions that change: `bookingOwnerBuddy.db.test.ts` lines 214 to 218.

## Decision 4: queued Roam jobs

Decided: expire 15 minutes after the original enqueue time, not reset by retries. An earlier consent, offer or availability deadline wins. An expired job needs fresh approval. Never expire an operation that was already dispatched without reconciling its outcome.

- **Missing:** an enqueue time on `roam_core_jobs` that `roam_core_claim` does not touch; the expiry in the claim (so that it holds with no sweeper); and the end of the grant at expiry. The last point matters: `roam_core_enqueue` reuses the stored grant's generation, so the same review gives the same job row back (`UNIQUE(link,principal,review)`), and a booker who approves again would receive the expired job. Ending the grant, as `undelegate` does, gives a new operation.
- "Already dispatched" is decided by the owner, not by the job row: a job stays `queued` after the owner committed the request if the reply was lost. The claim must therefore let the worker reconcile such a job and close it on its receipt, whatever its age.
- New tests (fail today, by design): "a queued job older than 15 minutes requests nothing and needs fresh approval", with the boundary at 14 minutes; "a retry does not restart the 15 minutes" (a worker dies holding the lease).
- New test (passes today): "a dispatched job is closed on its receipt, however old".
- The tests age a job by moving every timestamp column of its `roam_core_jobs` row back. If the enqueue time is stored in another table, the helper needs that table added.

Owner's answers (follow-up of 2026-12-22):
1. Jobs already queued when the rule is installed expire at installation as `needs_review`. No enqueue time is invented and nothing is resubmitted automatically. The booker is told that fresh approval is required.
2. The same 15 minutes applies to the unexecuted requests of a paired Buddy and Roam recovery. That owner is outside this assignment and is documented in `paired-recovery-expiry-20261222.md`.

## Decision 5: duplicate captured payments

Decided: enforce in the database too. One successful capture per checkout. Keep failed attempts, legitimate retries and reconciliation records. An unexpected outside duplicate capture stays visible for investigation and refund.

- **Missing:** a rule on `rent_buddy_booking_payments` that refuses a second captured attempt for one booking, also when two arrive at once.
- The two halves of the decision pull against each other. Today the second captured row is what keeps an outside duplicate visible: `rab_check_replacement_finance` refuses a replacement offer over it (`prior_payment_reconciliation_required`). Once the table refuses that row, an outside duplicate reported by the provider needs another durable record, or the write that reports it fails and the money is lost from view. Codex chooses where it goes.
- New tests (fail today, by design): "a second captured attempt is refused", in sequence and with two sessions at once.
- New test (passes today): "failed attempts stay, and the retry that follows is the one capture".
- Not written yet: the record of an outside duplicate, which depends on where Codex stores it.
- Pinned assertions that change: `bookingOwnerBuddy.db.test.ts` lines 436 to 446.
- All rows are test-mode (`rbbp_test_mode_only`). Whether any stored booking already has two captured attempts has not been checked on any shared database.

## Decision 6: the late-withdrawal hold

Confirmed at 600 seconds. New test (passes today): the value is 600. The comment above `roam_withdrawal_hold_seconds()` in 4391 still says the owner has not decided; it is left alone because changing the file changes its recorded hash.

## Follow-up decisions of 2026-12-22

The owner answered the four questions above on the same day. What each answer means for the database:

| # | Answer | Database today | Missing |
|---|---|---|---|
| A | Fresh approval is the booker's new handover. A member's approval is kept only while what they approved still stands | Already so | Nothing in the owner. Price is not stored on the Roam review (see below) |
| B | A coordinator's permission switched off is withdrawn consent: no execution, unused reservations released at once, nothing revived when it is switched on | Execution is refused while it is off. The reservation stays `held`, and executes when it is switched on | Buddy: release at the switch. Roam: see the two cases below |
| C | Jobs queued at installation expire then as `needs_review`; the booker is told | No such step. A job closed as `needs_review` tells the booker nothing | The cutover step, the end of the grant with it, and the notice |
| D | The same 15 minutes for the unexecuted requests of a paired recovery | No expiry | In `paired-recovery-expiry-20261222.md` |

### A. Fresh approval

`roam_coordinate` already refuses a handover with `party_review_required` unless every member of the party has approved the current checkpoint, and the owner already ends an approval when the member withdraws, leaves the trip, the host moves the meeting, or a block is placed between two members (for good, also after the block is lifted). A booker who hands over again after the grant ended therefore gets a new operation on the members' stored approvals only when nothing changed.

- New test (passes today): "fresh approval: the booker hands over again on the members' approvals only while what they approved still stands". Five links, one per case: unchanged, a member withdrew, a member left the trip and rejoined, the host moved the meeting, a block was placed and lifted. Each ends with at most one request, and the job from before the grant ended makes none.
- **Not covered, and a question for Codex:** price. The Roam review (`roam_trip_links`) stores the outing, checkpoint, people and approvals; it has no price column that I could find. If a Roam outing's price or terms can change without the checkpoint moving, that change does not end an approval today, and the rule needs a new field or a checkpoint bump. I did not find such a path, but I have only read the owner, not every writer of the occurrence.

### B. Coordinator permission switched off

Buddy (`rab_source_contracts.enabled`):

- Today: `execute`, `reserve` and `fence` all answer `source_not_authorized` while it is off, so nothing executes. The `held` row stays, the traveler's own confirmation is refused with `coordinator_reservation_active`, and after the switch goes back on the old operation executes.
- **Missing:** at the switch, in the same transaction, every `held` operation of that coordinator for that traveler becomes `no_effect`. That one step gives both "released at once" and "never revived", and it also satisfies decision 3. It needs no time column. An operation that is `executing` or whose payer reservation is uncertain must be reconciled, not released; the owner never rests in `executing`, so this concerns the payer's reservation only.
- New tests (fail today, by design), all in the pending file: the reservation is released at once and nothing revives when the permission returns; the same when the caller died inside `execute` before the permission went off; the same when `execute` was waiting for the booking while the permission went off. In each, the traveler's own confirmation must go through with no coordinator call and no time passing.

Roam (`roam_trip_coordinators`, one row per trip with `expires_at`):

- Today, a permission that has **expired** closes the job: the next worker gets `needs_review`, no request is made, and a permission given again does not bring the job back. The booker's new handover under the new permission gives a new operation. New test (passes today): "a permission that expired and is given again does not revive the earlier job".
- That protection rests on the end time: the review's digest and the grant's `approved_until` both contain the permission's `expires_at` (4323), so a permission given again with another end time no longer matches the stored review.
- Today, a permission whose row is **removed and put back with the same holder and the same end time** before any worker looked leaves nothing behind: the stored grant and the queued job are untouched and still match. New test (in the pending file): "a permission removed and restored exactly as it was does not revive the earlier job". It fails in the hosted run: the old job made its request. The missing piece is the same as for Buddy: end the trip's grants when the permission row is removed or changed.
- The 10-minute reconfirmation of an already approved Roam booking is separate and is kept: a new test (passes today) ends the permission under an approved booking, shows that nothing stored changes, and that a member's late withdrawal still holds the places for 600 seconds.

### C. Jobs queued at installation

- **Missing:** a step in the same migration as the 15-minute rule that sets every `queued` job to `needs_review` **and ends its grant**. Closing the job alone is not enough: `roam_core_enqueue` returns the stored job for the same review, so a booker who approves again is handed the closed job and nothing is ever sent. A new test (passes today) shows both halves: with the job closed only, approving again returns the closed operation and no request is made; with the grant ended too, approving again gives a new operation and exactly one request.
- A job that is `queued` only because the reply to a committed request was lost must be reconciled first, as under decision 4. The step should run while the Roam owner is paused and after one reconciling pass of the worker.
- **Missing: the notice.** I found no notification written when a job closes as `needs_review` (4244, 4293, 4309 and the worker). Telling the booker needs a new record or a call into the notification system; which channel and wording is a product and Task 4 matter. No test is written for it, because there is nothing yet to read.
- This step also satisfies decision 1 for every grant that has a queued job. A grant with no job (the booker delegated but nothing was enqueued) still needs the decision 1 statement.

## Decisions on the findings, 2026-12-22

The owner decided the four points the follow-up left open. These decide; they do not change what the database does today.

| # | Decision | Database today | Missing |
|---|---|---|---|
| P | Fresh approval whenever the payable price, the currency or a material booking term changes, also when the meeting checkpoint does not move. A co-host added or removed is such a term | Buddy: already so. Roam: no price or currency is stored; a change of co-hosts does not end an approval | Roam: end the approvals when the co-hosts change |
| Q | A revoked coordinator permission is ended for good. Restoring it, even with the same expiry, needs fresh approval, on Buddy and on Roam | Buddy: the held operation executes after the switch goes back on. Roam: a permission restored with the same end time still matches the stored grant | Both: end the grants and held operations when the permission is revoked |
| R | At installation, close the stale job and end its grant in one transaction. Fresh approval gives a new job that can execute. The booker is told | No such step, and no notice | The cutover step and the notice |
| S | Paired recoveries: 15 minutes for unexecuted queued operations, from a stored enqueue time; no time is inferred for older rows; a partly executed recovery is reconciled before any expiry or release | No expiry, no enqueue time | In `paired-recovery-expiry-20261222.md` |

### P. Price, currency and terms

Buddy. The coordinator's review is a digest of the offer's terms (`rab_owner_review`, 4218): amount, currency, start, length, market, service, package, party size, meeting place, terms digest, quote version and generation. `execute` compares the held operation's review with the current one and answers `fresh_payer_approval_required` on any difference. The terms of a quoted offer cannot be changed in place (`immutable_appointment_terms`, 4259); a new price is a new offer row with a new quote version, which retires the earlier one. The currency is the constant `USD` throughout this owner.

- New test (meant to pass today): the price, place, time, length and party of a quoted offer are refused in place, the held approval then confirms the unchanged offer, and an approval that names another amount or another currency reserves nothing.
- The earlier approval after a replacement offer is covered by the existing test "after the buddy releases and a replacement is offered, the earlier approval confirms nothing".
- Still decision 2: when a new quote retires an offer that has a `held` operation, that operation stays `held` on the retired offer until it is fenced.

Roam. I found no price, currency, fee or amount column on `roam_occurrences`, `roam_trip_links`, `roam_parties`, `roam_delegations` or `roam_core_jobs`, in any Roam migration. A Roam outing has nothing payable that could change.

- New test (meant to pass today): those five tables have no such column. It fails if one is added, as a reminder that a change to it must then end the approvals.
- Writes to an outing after publication, from the owner's function text: the host's move (meeting place and meet-until; moves the checkpoint, so approvals end), cancel, start, waitlist on or off, admissions open or closed, and a co-host added or removed. Only the move changes the checkpoint.
- **Decided by the owner (2026-12-22): a co-host added or removed is a material booking term.** Today it does not end an approval: the invitation is accepted in `roam_host_invites` (4248) and the removal is the host's `revoke_cohost` command (4234), and neither moves the checkpoint or touches the party's approvals.
- **Missing:** both writes have to end the approvals of every review of that outing whose request was not sent, as the host's move does. Moving the checkpoint is the form that already exists; it also closes pending co-host invitations, which name a checkpoint. **Also decided by the owner (2026-12-22): a party that is already admitted confirms again**, as after a moved meeting, where the party goes to `reconfirm` with the outing's own reconfirmation time (`reconfirm_seconds`), not the 600 seconds of a late withdrawal. Today an admitted party stays `approved` when the hosts change.
- New tests (in the pending file, fail by design): "a co-host who joins after the party approved ends that approval" and "a co-host the host removes after the party approved ends that approval". Each expects that the earlier job makes no request, that the booker cannot hand over on the earlier approval, and that everybody's new approval then gives one request. Two more for an admitted party: "a co-host who joins after the party was admitted makes the party confirm again" and the same for a removal. They expect the party in `reconfirm` with a limit no later than the outing's reconfirmation time. How the party then confirms (after a move it is everybody's approval of the new checkpoint and the booker's `accept_move`) is left to the migration and is not asserted.
- **For Codex:** if a paid Roam outing is ever introduced, or a paired recovery carries the Buddy price next to a Roam request, the price has to enter the Roam review digest or move the checkpoint. The paired review (`trail_reviewed_job`, `trail_mixed_matches`) was not read for this.

### Q. Revocation ends the authorization for good

- Buddy: unchanged from "B" above. One step at the switch, in the same transaction: every `held` operation of that coordinator for that traveler becomes `no_effect`. Because the operation is gone from the one-reservation index, the fresh review can reserve a new one. Five tests in the pending file cover it (released at once; after a dead caller; while `execute` waited; held across an off-and-on; `execute` waiting across an off-and-on).
- Roam: the stored grant has to end when the trip's permission row is removed, replaced or shortened, not only stop matching because the end time differs. Suggested form: a trigger on `roam_trip_coordinators` that applies the `undelegate` statement to every link of that trip with a grant and no request sent. A grant whose request was sent keeps its receipt and its party; ending the permission must not withdraw an admitted party.
- Test in the pending file: "a permission removed and restored exactly as it was does not revive the earlier job".

### R. Jobs queued at installation

- One transaction per job: reconcile first (a job that is `queued` only because a reply was lost is closed on its receipt), then set `needs_review` and end the grant. The test "the grant has to end with the job" shows why both are needed: with the job closed and the grant kept, approving again returns the closed operation and nothing is ever sent.
- "Fresh approval must create a new executable job" is shown by the second half of that test: after the grant ends, the booker's new handover gives a new operation, and one request.
- The notice still has nowhere to be written (no notification is produced when a job closes as `needs_review`). No test exists for it. Channel and wording belong with the notification work.

## Tests on this branch

Two new files, both under `artifacts/api-server/src/test/db/`, and one helper. No existing file is changed.

| File | State today | Content |
|---|---|---|
| `bookingDecisions.db.test.ts` | meant to pass | 11 tests: what the decisions say to keep, decision 6, follow-up answers A, B (Roam) and C, and the price decision P |
| `bookingDecisionsPending.db.test.ts` on branch `claude/rc-booking-decisions-pending` only | fails by design | 16 tests: the decided outcomes that need Codex's migration, including follow-up answer B and the co-host decision |
| `bookingDecisionsWorld.ts` | helper | Ages a row, and builds the Buddy and Roam fixtures the two files share |

The failing file is kept on its own branch so that this branch stays mergeable. Each of its tests first asserts its own setup and then one decided outcome, whose message starts with `DECISION n`. A hosted run in which only those messages fail is the "before" record. They are not evidence that anything is deployed.

## Hosted results

Both runs are GitHub Actions `CI` on a branch pushed without a pull request, so nothing was written to the shared test database. Each database job builds a throwaway PostgreSQL from the migrations.

| Branch and commit | Run | Result |
|---|---|---|
| `claude/rc-booking-decisions` at `3840cac2b` | 51010693999 | All 11 jobs passed. The nine tests of `bookingDecisions.db.test.ts` passed in database job 4 of 4 (job 157487106766) |
| `claude/rc-booking-decisions-pending` at `345aaf3b3` | 51010694237 | Failed, as intended, in database job 1 of 4 only (job 157486451408): 801 tests, 789 passed, 12 failed, none skipped. The 12 are the tests of `bookingDecisionsPending.db.test.ts`. The same nine passed in job 4 of 4 |

Why each of the twelve failed, from the job log. Every one failed at its decided outcome, after its own setup assertions passed:

| Test | Message |
|---|---|
| decision 4: a queued job older than 15 minutes requests nothing | `DECISION 4: a job enqueued more than 15 minutes ago made a request` |
| decision 4: a retry does not restart the 15 minutes | the same message |
| decision 2 follow-up: a Roam permission removed and restored exactly as it was | `DECISION 2: a permission that was removed and restored revived the job from before it` |
| decision 2 follow-up: permission off releases the reservation at once | `DECISION 2: the permission is off, and the unused reservation still excludes the traveler (coordinator_reservation_active)` |
| decision 2 follow-up: the caller dies inside execute, then the permission goes off | the same, "the caller died and the permission went off" |
| decision 2 follow-up: the permission goes off while execute waits | the same, "the permission went off while execute waited" |
| decision 2: an attestation lapsed more than ten minutes ago | `DECISION 2: ten minutes after the reservation became unexecutable it still excludes the traveler (coordinator_reservation_active)` |
| decision 3: an operation held across an interruption | `DECISION 3: an operation held across an interruption executed with no fresh review` |
| decision 3: an execute waiting across an interruption | `DECISION 3: an execute that waited through an interruption confirmed with no fresh review` |
| decision 3: a fresh review after the interruption | `DECISION 3: after the interruption the fresh review could not be reserved` (`rab_one_owner_reservation`) |
| decision 5: a second captured attempt | `DECISION 5: a second captured attempt was stored for one checkout` |
| decision 5: two captures at once | `DECISION 5: two captures at once were both stored (["charged","charged"])` |

The two tests for the price decision (P) and the four for the co-host decision were added after these runs. Their results are in the `CI` runs of the later commits and are not recorded here.

## What these results are not

Every result here is from synthetic rows on a throwaway PostgreSQL database in GitHub Actions. Nothing here exercises a provisioned coordinator with real credentials, real push delivery, a payment provider or a phone. Those checks are listed in the README under "Still open" and none has been run.

## Co-host change rehearsal

Codex reproduced both cases from `5d6ff2adf` against the earlier standalone SQL proposal. Each old job submitted a request after the hosts changed. With the revised disposable fixture, accepting or removing a co-host invalidates the old checkpoint, the grant and the unsent approvals. The new tests reject a delayed consent for the prior checkpoint, require every party member to approve again and verify a single new request.

Claude recorded the admitted-party decision in `9d4ffe67d`. The disposable test fixture now follows the meeting-move path for approved parties, using the earliest of the meeting cutoff, outing end and the outing’s reconfirmation deadline. Both admission cases from `2b3459c95` pass. The tests also require all members to approve the new checkpoint before the booker can complete acceptance. A second change invalidates partial approval and keeps the existing deadline.

The isolated PostgreSQL 17 run passed 33 tests across Buddy, Roam and paired recovery. This verifies the rehearsal only. No hosted schema or existing booking has changed.

### Standalone recovery rollback

The proposal through `dc19696b5` is integrated in the isolated fixtures. Both sets of co-host tests use the same Roam trigger. A change uses one time for all affected parties, and the deadline cannot exceed the outing end. The proposed rollback checks the complete body of the co-host function and refuses an amended one even if the old comment remains.

The 38 local PostgreSQL 17 checks cover the existing meeting-move rules, the co-host proposal, standalone Roam expiry, rollback and reinstallation. This count overlaps the earlier run. The rollback covers standalone Buddy and Roam only. Paired recovery and payment capture remain separate.

## Recovery handoff for the next rehearsal

Use these interpretations for the follow-up tests. They describe intended behavior and do not certify the installed database.

- For an unchanged booking, the booker can hand over again using valid member approvals. A changed party, obligation or agreed term requires fresh approval from everyone affected. Adding or removing a co-host affects the entire party. A stored approval must still match the current checkpoint.
- Switching off coordinator permission withdraws consent immediately. Restoring permission requires a new review. The ten-minute pause applies only to temporary unavailability while consent remains valid.
- Expire queued jobs with no trustworthy original enqueue time when installing the rule. A retry must preserve the original time. A new recovery request starts a new window.
- Apply the same fifteen-minute limit to standalone and paired Buddy and Roam recoveries. Exercise the exact deadline, retries and installation over existing jobs in both modes. Preserve reconciliation evidence for charges already in flight.

## Coordinator changes end the members' approvals

The owner's wording for fresh approval (2026-12-22): the booker handing over again is enough, and member approvals are kept, unless membership, coordinator identity, permissions, responsibilities or material booking terms changed. Affected members then approve again. The rehearsal ended only the booker's handover when the coordinator changed. The members' stored approvals stayed, so a booker could hand over to a different coordinator without asking them. This corrects answer A and section Q above, which describe the approvals as kept.

| What happens to `roam_trip_coordinators` | Members' approvals on unsent reviews of that trip |
|---|---|
| Another person becomes the coordinator | End |
| The row is removed, also when it is put back unchanged | End |
| The permission is ended or shortened while it is in force, also when it is given back in full | End |
| The same coordinator is renewed, before or after the permission ran out | Kept; the booker hands over again |
| A queued job runs out, or is closed at installation | Kept; the booker hands over again |
| The request was already sent, or the party is admitted | Untouched |

"Unsent" includes a review the booker had not handed over yet. The review's `roster_revision` moves too, so a handover prepared before the change is refused.

Where: `roam_end_removed_permission` in 4434 for standalone reviews, `trail_pair_revoke` in `bookingPairedExpiryRehearsal.sql` for paired ones. The paired layer has to be installed for paired reviews to be covered. The rollback of 4434 removes the standalone rule.

Tests: six new ones in `bookingRoamExpiryRehearsal.db.test.ts`, one in `trailRetiredReplacement.db.test.ts`. The existing test of a permission removed and restored exactly as it was now requires every member's new approval; it used to accept the booker's handover alone. Before the SQL changed, that test, four of the six and the paired one failed on the approvals still standing. The other two pin what must be kept.

Local PostgreSQL 17.11 with PostGIS, disposable copies, 873 of 875 migrations from 2093 (3982 needs `vector`, 4026 needs `pg_cron`): 265 tests in 19 files, all passed, none skipped. PostgreSQL 16 was not run locally, because this machine has no PostGIS for it. Nothing is installed on a shared database.

### Approval cycles: telling the members, and refusing late approvals

A second layer sits on top of the two rehearsals: `bookingCoordinatorCycleProposal.sql`, with its own `bookingCoordinatorCycleRollbackProposal.sql`. Like them it has no migration number and is loaded only into disposable databases. The route and app changes are ordinary code, and do nothing new until the database reports a cycle.

- **Cycle.** The first coordinator change gives each unsent review of the trip an approval cycle, and every later change replaces it in the same transaction that ends the approvals. It moves even when nobody had approved, because an approval may be waiting at that moment. `roster_revision` could not be used: it also moves when a member revokes or the booker withdraws.
- **Coordinator shown.** Each approval is stored with the coordinator the member was shown, or none. A coordinator can appear without a change of person: an expired permission is extended, or a block that hid them is removed. Whoever approved while shown nobody then approves again. Those who approved that same coordinator keep their approval, so a renewal still costs them nothing. An extension settles this at once, a removed block at the next read or handover, and the handover checks it again under the permission's lock. The independent review of 2026-12-22 found this gap. A request that was already sent keeps its approvals and can be handed to a new coordinator.
- **Late approvals.** The app sends back what the member was shown, as one value for the cycle and the coordinator. An approval that names an earlier one, or none after a change, answers `coordinator_changed` and stores nothing. It is checked under the review's lock, the lock the change needs, so the order of arrival does not matter.
- **Reviews proposed during a change.** A proposal is refused while a change of that trip is open, and a change waits for an open proposal. No review can appear that the change did not see.
- **Appointments.** Appointing a coordinator now ends approvals given while the trip had none. This closes the earlier "First coordinator" gap. The owner confirmed on 2026-12-22 that it applies to a trip's first coordinator too.
- **Notice.** Every member whose approval ended gets one row in the app's notification list (`roam.approval_ended`), which opens the trip. It names no person. It follows the member's in-app settings, is dismissed when they approve again or the review is replaced or retired, or its stop is removed or edited, and is not sent for a deleted trip.
- **Screen.** For a request not yet sent, each member sees who the coordinator is and until when, or that there is none, and why their approval ended. A coordinator who has a block with anybody in the party is shown as none, which is how `roam_coordinate` already treats them.
- **Handover.** `/trips/roam/:id/dispatch` repeats a handover once after PostgreSQL cancels it for a deadlock (`40P01`), as withdrawals already did.

### Concurrent changes and handovers

A change locks the permission and then the reviews. A handover locks them the other way round, so the two can block each other and PostgreSQL cancels one. The tests force both outcomes:

| Cancelled | What is left | Asked again |
|---|---|---|
| The handover | No job and no delegation; the change is complete | Refused with `party_review_required` until every member approves the new coordinator |
| The coordinator change | The former coordinator, the approvals and the handover all stand; nobody was told anything | Ends the approvals and the job, and sends one notice each |
| A worker's dispatch | No request | The job closes as `needs_review`; nothing is sent |

An eight-second run with two members, two handover sessions and one operator on a single review made about 210 to 235 changes and 145 to 175 deadlocks per run. Every approval left standing had been given in the current cycle, and only the current coordinator had a live job. That is far more contention than a real trip sees. It is not a load test of the whole service.

### Tests

- `bookingCoordinatorCycle.db.test.ts`: 30 tests. Eleven were added for the review's findings: an extended permission, a removed block, a sent request, a late approval, an older app, and notices whose review is gone. The rollback test also covers approvals that stand at installation. Four deliberately broken copies of the SQL (no cycle check, no proposal lock, no rule for appointments, no second look at the handover) each failed it.
- `roamMyWithdrawalsRoute.test.ts`: three new ones, for the repeated handover and for the cycle reaching the owner.
- `roamJourney.component.test.tsx`: five new ones, for the coordinator, the reason, the cycle sent back, an older server and the late approval's message.
- The author reported 295 passing tests across 21 files on PostgreSQL 17.11 for the proposal. The combined rehearsal still needs GitHub database evidence.

The new layer's rollback has to run before that of 4434. It restores the functions below it exactly, and gives no ended approval back.

### Still open for this rule

- **App before database.** An app version that does not send the cycle cannot approve a review after its coordinator changed: it is refused each time until it is updated. Release the API and the app first, and install the layer once older versions are out of use or the block is accepted.
- **No API rollback past the cycle.** Once the layer is installed, the API must not go back to `389aad9e6` or any version without the `cycle` field. Its strict schema answers 400, so nobody with the new app could approve any unsent review. Roll the layer back first, then the API.
- **Older apps.** The owner's rule holds for them: every change to another coordinator gives the review a cycle, and an approval without a value is then refused. So is one that arrives after an expired permission was extended for the same person. One case is left: a block hid the coordinator and is removed before any cycle exists. An approval without a value that arrives afterwards is stored as given for that person, although the older app shows nobody.
- **A notice can outlive its review in other ways.** It also stays when a member leaves the trip, the trip is archived, the outing closes, or the stop's status or visibility changes without a new version. The trip then shows nothing to approve.
- **Account deletion.** `roam_approvals_shown` (`person`, `coordinator`) and `roam_approval_cycles` (`ended_members`) keep the ids of accounts that were deleted, until their review is deleted. The owner decided on 2026-12-22 that a deleted person's id is removed from these records, and from the member and approval lists of each Roam request (`roam_trip_links.people` and `consented`). The steps, in one transaction: take the person out of `consented`, delete their `person` row, set `coordinator` to NULL, and take them out of `ended_members` while keeping the row and its cycle. The order matters, because an approval without a row is not checked against the coordinator. Since 2026-12-27 the proposal does this itself (`roam_forget_account`), because no role may write the two tables: when the profile becomes a tombstone, and again when it is removed. `people` is cleared by the ruling in 4420. One test runs the real deletion service with every approved ruling. Still to do: the rulings in `leftoverIds.ts` once the tables have a migration number.
- **Whoever changes a coordinator has to retry.** No code in this repository writes `roam_trip_coordinators`. A cancelled change leaves the former coordinator in place, so the operator's procedure has to check for `40P01` and repeat it.
- **Approvals are not repeated automatically.** A member's approval can also be cancelled by a deadlock. An existing test requires that approvals are never sent twice by the server, so the member is told the result is not known and confirms again.
- **In the app's list only.** There is no push, and a member whose account row is locked at that moment gets no notice. The trip screen explains it either way.
- **Changes before installation.** Approvals that stand at installation, or at a reinstallation, are taken as given for the coordinator visible at that moment, or for none. A coordinator changed before then is not detected.
- **Drain before installing.** Stop the Roam API, the workers and trip edits first, for the installation and for the rollback. A first approval in flight during the installation, on a review whose coordinator has expired, would be stored without a record of who was shown, and would later count for whoever appears. The installation also locks reviews before stops and recorded endings, the opposite of a withdrawal or a stop deletion, so one side could be cancelled with `40P01`. Nothing wrong is stored then; repeat the cancelled step.
- **One refusal too many.** After an expired permission is extended for the same person, a member whose screen already showed that person is told once that the coordinator changed. A refresh clears it. This errs on the safe side and is accepted.
- **Installation order.** This layer goes on after both rehearsals. Installed before the paired one, it would leave paired reviews without a cycle or a notice.
- **Buddy side.** Switching off the Buddy contract ends the pair but keeps the Roam approvals, because the members approved the Roam coordinator, not the Buddy contract.
- The rehearsal requires `bookingCoordinatorCycle.db.test.ts` in the database runner and the registration check. The runner discovers every database suite and rejects skipped tests.
