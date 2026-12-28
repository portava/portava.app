# Proposed recovery rule: money returned by hand

**Status: preparation for review, 28 December 2026. Not rehearsed, approved or executed.**

This document proposes the ordered recovery rule requested by [After restoring a backup in DRAIN.md](rc-capture-withdrawal/DRAIN.md#after-restoring-a-backup) and [Rolling out and back in the payment qualification README](rc-capture-withdrawal/README.md#rolling-out-and-back). It does not change their release hold. Its existence is not evidence that the procedure works on a restored target, that any money has been reconciled, or that refund processing may resume.

The proposal was prepared by reading the implementation and existing qualification records. No database, payment provider, bank account or deployed process was accessed or changed. The data import mechanism and a controlled production reconciliation entry point still need a reviewed implementation or an approved existing operational tool, followed by a rehearsal. The SQL appendix contains read-only inspection examples, not an import script.

## Scope and version

The problem is a database restored to a point before a payment outcome, manual return, correction or case decision. The external world does not roll back with the database. A missing refund request, provider link, manual return or case closure can make the restored application send the same money again. A processed webhook receipt can create the opposite problem: redelivery is acknowledged as a duplicate before its missing accounting effects are repaired. Sources: [the restore requirement](rc-capture-withdrawal/DRAIN.md#after-restoring-a-backup), [webhook processing](../../artifacts/api-server/src/services/payments/bookingPayments/webhookProcessor.ts), and [event receipt storage](../../artifacts/api-server/src/services/payments/bookingPayments/supabaseStore.ts).

This proposal targets the current 4395 candidate:

| Item | Exact identity |
| --- | --- |
| Migration | [4395_trail_payment_cancellation.sql](../../artifacts/api-server/src/migrations/4395_trail_payment_cancellation.sql) |
| Candidate SHA-256 | dfa4f749da37ab70317ed44824b1930185dfe0280f94943422e6b17d59ee2de0 |
| Candidate size | 1,936 lines; 67 CREATE FUNCTION statements |
| Frozen Dec21 version | Commit ab3193a9d81c24f4c03a1a45e1f27c488a034459; SHA-256 9b66ba376a3ba13ac4d9711c4f6c950880f501306214c692d6bac87c9bff8d8d; 671 lines |
| Earlier isolated rollback rehearsal | SHA-256 514afd683e13ca7041ee4af65d1ac0a956be46a7225eb79273e43c607371ce77, recorded in [DRAIN.md](rc-capture-withdrawal/DRAIN.md#isolated-rollback-check-for-the-proposed-revision); it does not qualify this candidate |

A different migration checksum, provider adapter, ledger contract or recovery schema requires a new comparison. Keep the real migration receipts. Do not replace a receipt or edit an old migration to make the target appear current.

The current Trail refund implementation and its reconciliation checks use the permitted fake processor and reject live-mode refund snapshots. This proposal does not enable a real processor or establish a production money path. If recovery involves a different adapter or real money, Payments must identify the implementation and verified provider procedures that actually apply before any execution. Sources: [trailFareAuthority.ts](../../artifacts/api-server/src/services/payments/trailFareAuthority.ts), especially reconcileFareCredit, matchesFareRefund and resendDueRefunds; [the payment ledger](../../artifacts/api-server/src/migrations/3821_payment_ledger.sql).

## Decisions and evidence required before execution

Name the incident, affected environment, recovery lead, Payments decision owner, database operator and release decision owner. Name a second qualified administrator for a payment whose payer is an administrator: current operator functions refuse self-settlement. Identify who can obtain complete provider outcomes and evidence of bank transfers. No named person or authorization is assumed by this proposal.

| Gate | Evidence or decision needed | Who decides |
| --- | --- | --- |
| Recovery boundary | Backup identity, recovery point, target database identity, source snapshot identity, incident interval, application revision and exact migration receipts | Recovery lead and database operator |
| Writer exclusion | All API instances, payment/refund sweeps, consoles, payout and deletion writers accounted for; in-flight requests accounted for; original and restored databases cannot both serve | Recovery lead |
| Source reliability | Which source rows are unaffected by the incident; which differ because of the fault; how each conflict is resolved | Payments owner, with the database operator |
| External outcomes | Provider intent/refund/dispute identity, currency, amount, status and query completeness; transfer evidence and case allocation for money sent by hand | Payments owner and authorized provider/operator staff |
| Import and reconciliation method | Exact tool or patch, expected row changes, dependency order, restart behavior, handling of journal triggers and processed event receipts | Database and Payments owners |
| Rehearsal | Successful recovery from a populated backup using the exact candidate, with failure and retry cases below | QA and Payments owners |
| Restart | Final reconciliation report, remaining holds, current target comparison and separate release authorization | Release decision owner |

Keep evidence in the approved private incident archive. The repository document should contain only references, counts and outcomes. Provider credentials, bank details, raw webhook bodies and personal data do not belong in migration files, case references or this QA document. The current outside-return table deliberately records no bank or personal details.

## 1. Freeze writers and preserve both histories

1. Record the incident and recovery point. Identify the last consistent backup and every database instance that could still write payment state.
2. Follow the [drain requirements](rc-capture-withdrawal/DRAIN.md). Close new payment authorization, holds and captures. Stop refund offers, requests, retries and automatic credit requests, together with operator settlement writes, payout dispatch and account deletion. Retain a controlled way to inspect provider outcomes while these writers are stopped.
3. Account for requests already in flight before declaring the freeze complete. Merely clearing a timer does not prove its current asynchronous tick finished. Capture a final source snapshot only after the writer boundary is known.
4. Preserve the faulty database and its exact receipts as evidence. Export or snapshot it consistently without allowing it to serve again. A record affected by the fault is evidence to review, not an automatically authoritative repair.
5. Preserve incoming provider deliveries through a verified provider redelivery facility or an approved durable intake mechanism. Do not run the normal payment handler against an incomplete restored database to collect events. Do not invent a successful payment-processing acknowledgement.

Normal application startup is not a read-only recovery mode. The API starts startTrailFareReleaseSweep; its tick releases holds, reads payments, resends refunds and asks for due credits. recoverTrailFareIntent can also call releaseOne after a late zero-capture observation, under its fake-provider conditions. A recovery tool must state and prove which effects it permits. Do not assume a function named “recover”, a GET request or a webhook replay cannot dispatch an operation. Sources: [API startup](../../artifacts/api-server/src/index.ts), [the sweep](../../artifacts/api-server/src/lib/trailFareReleaseSweep.ts), and [recoverTrailFareIntent](../../artifacts/api-server/src/services/payments/trailFareAuthority.ts).

**Exit evidence:** the process inventory, in-flight request disposition, snapshot identifiers and delivery retention method are recorded. Both the original database and recovery target remain excluded from ordinary traffic.

## 2. Restore in isolation and establish the exact schema

Restore the backup to a separate target with no application, sweep, deletion, payout or webhook writer connected. Preserve the backup and this initial restored state so the rehearsal or actual recovery can be restarted.

Read its migration ledger and verify actual function definitions, columns, constraints, grants and triggers against the approved recovery plan. A filename alone proves no version. Keep the payment ledger and payment data from the same recovery point.

The current 4395 refuses installation if trail_fare_due_releases(integer,uuid) already exists and expects the pre-4395 function bodies left by 4385 and 4285. Its current rollback expects current function bodies and the new outside-return table. Therefore:

- If the restored target already has this exact 4395 and matching prerequisites, validate them; do not reapply it.
- If it is a verified pre-4395 target, the separately approved migration plan must install the required schema before importing 4395 records.
- If it contains the Dec21 4395, another checksum, an earlier draft table or incompatible later dependencies, stop at the version decision. Obtain a version-specific transition and rehearsal. Neither overwriting the ledger nor using the current rollback indiscriminately is a transition plan.
- If any rollback is part of that plan, apply its own drain and dependency rules. The current order is 4411, then 4403, then 4395, then 4385; restoration is the reverse. Additional installed features require their own dependency review.

An applier may execute every missing migration in its plan. Review the entire plan, not only a command or file that mentions 4395. No migration execution is authorized by this document.

Installation itself changes data: it ends qualifying withdrawn permissions, recomputes differing activity identities and converts some superseded open credits into past credits. Historical credit requests receive the installation time as asked_at when that column is first added. Preserve a before/after inventory and include these changes in the merge decisions; do not assume an install only adds empty columns. Source: [4395 preconditions, schema and install tail](../../artifacts/api-server/src/migrations/4395_trail_payment_cancellation.sql).

**Exit evidence:** exact schema and receipt comparison, approved transition where necessary, and a restored target that can store every record required by the next steps. Writers remain stopped.

## 3. Build the complete per-payment comparison

Use consistent snapshots of the preserved source and restored target. Inventory the union of instruction identifiers in both, plus every provider or operator record within the incident scope that is not yet linked to an instruction. Do not start with only the operator list or with a timestamp filter:

- A closed payment may have new manual-return records.
- Unclaimed credits are owed but deliberately absent from the normal operator queue.
- Some important state has no universal updated_at column.
- A provider operation can exist even when its synchronous response and link were never stored.
- A returned amount can later be reversed. The full observation and dispute history matters, not only the latest row.

For every payment present in both databases, compare the **whole** trail_fare_instructions row and **every whole** trail_fare_credit_requests row. For a payment created after the backup, include its booking and other required history. Preserve identifiers and values, including instruction ID, payer/trip/request/quote/version references, original material and receipt, checkout and capture state, withdrawal state, provider identity, command_key, operation, no_effect_event, closed_ref, held_credits, case_sends, case_closed_for and operator timestamps. This list illustrates sensitive fields; it is not a substitute for the whole-row comparison required by DRAIN.md.

Build a decision manifest before writing:

| Field | Required content |
| --- | --- |
| Stable key | Table and full primary/unique key; instruction ID and case or provider reference where applicable |
| Backup/restored value | Complete row or an immutable private export reference |
| Preserved-source value | Complete row or export reference, including original timestamps |
| Difference | Missing row, exact match, changed state, conflicting identity, or suspected fault |
| External support | Provider result, transfer receipt, case record or “not yet known” |
| Proposed treatment | Preserve, insert a verified missing row, replace an approved mutable row, reconcile through an existing writer, or hold |
| Decision | Owner, reason, time and the exact evidence reference |
| Verification | Expected resulting row and semantic payment state; observed result after rehearsal |

A shared key with different values is a conflict, not a reason to ignore one row. Do not use blanket last-write-wins, regenerate identifiers, create new refund keys, or treat absence from one export as proof an operation never happened.

Where the source is intact, DRAIN.md requires taking over the newer whole instruction/credit-request record and adding missing dependent history. Where the fault may have changed a row, Payments chooses the valid result from the evidence. If the source or external evidence cannot establish it, leave that payment unresolved and keep the relevant writers stopped. There is no assumed per-payment recovery isolation switch; a narrower restart needs proof that the deployed controls actually isolate the unresolved set.

Preserve post-backup erasure and access changes as well. Restoring payment history does not authorize restoring an erased profile, relinking a pseudonymized payment party, restoring trip access or resuming account deletion. The payment journal's profile link can be removed while accounting records remain. Resolve identity changes through the existing erasure rules before exposing restored data. Sources: [3821 erasure and journal invariants](../../artifacts/api-server/src/migrations/3821_payment_ledger.sql), [4403](../../artifacts/api-server/src/migrations/4403_account_deletion_open_ends.sql), and [4411](../../artifacts/api-server/src/migrations/4411_trail_payment_operator_hold.sql).

**Exit evidence:** every identifier in the recovery scope is accounted for; conflicts and proposed changes are reviewable; no unknown provider operation or manual transfer has silently disappeared.

## 4. Reassemble records in dependency order

The following is the proposed logical order, to be implemented and rehearsed by the database operator. **It is not permission to issue raw INSERT, UPDATE, COPY, disable triggers or change constraints.** Existing ledger admission, immutability, open-transaction and deferred balance checks make a table list insufficient as an import method. A target-specific tool must preserve those invariants or use an approved consistent restore facility.

Prepare a recovery checkpoint before applying the approved manifest. Keep writes atomic for each dependency-complete unit, and keep all external dispatchers excluded throughout. A failed unit must be rolled back and investigated. Resume from verified keys and values, not from a counter that can advance before commit.

| Order | Data to restore or reconcile | Required relationship and treatment |
| --- | --- | --- |
| 1 | Carrier booking records and required supporting history | trail_fare_bookings is a parent of instructions. Preserve its original issuer/booking, invoice, binding and cancellation receipt. Resolve conflicting booking identities before any child record. Restore other required history only through the reviewed plan; do not recreate deleted user access. |
| 2 | Whole instruction and credit-request rows | Preserve original instruction and refund identities, claim/capture/withdrawal state, original command_key, outcome markers, closed_ref and all case/credit state. Credit requests reference instructions. A backup-era “not started” row must not survive over a verified post-backup capture. |
| 3 | Provider intent links | Preserve instruction, processor, recipient, intent, charge model and original linkage. The processor/recipient/intent tuple is unique. An absent link requires authoritative evidence; do not attach a similar-looking payment. |
| 4 | Complete observation and dispute histories; outside-return and correction history | Observations and disputes depend on intent links. Preserve all event timestamps, counters and contradictory reports needed by the existing fold. Preserve outside-return entry IDs, case/credit allocation, same_as relationships, amount and evidence snapshots, corrected_* fields and original times. A correction is retained history, not a deletion. |
| 5 | Complete journal units and their account/party dependencies | An envelope and all of its entries are one accounting unit. Preserve currency, mode, original amounts, idempotency and external references, attribution, and any reversal dependencies. Existing posted units must match exactly. Missing units require the approved journal reconciliation or restore mechanism; do not append entries to a committed transaction or overwrite an immutable one. Preserve erased identity links. |
| 6 | Trail movement pointers and derived accounting checks | trail_posted_fare_movements must refer to the matching operation and journal unit with the same amount, currency and key. Restore or establish them only when the corresponding accounting effect exists. Include lost-dispute accounting, not only captures and refunds. |
| 7 | Webhook receipt state and remaining delivery work | Stage receipts early as evidence, but promote a processed marker only after its required state/accounting effects are present. Compare already-processed receipts before replay: the handler exits immediately for them. A missing effect needs the approved reconciliation path, not a blind redelivery or removal of the marker. |

The FK relationships are defined in [4278](../../artifacts/api-server/src/migrations/4278_trail_fare_authority.sql), [4285](../../artifacts/api-server/src/migrations/4285_trail_fare_commands.sql), [4320](../../artifacts/api-server/src/migrations/4320_trail_fare_disputes.sql) and [4395](../../artifacts/api-server/src/migrations/4395_trail_payment_cancellation.sql). Journal constraints are in [3821](../../artifacts/api-server/src/migrations/3821_payment_ledger.sql) and [3822](../../artifacts/api-server/src/migrations/3822_payment_posting_and_balances.sql). [4284](../../artifacts/api-server/src/migrations/4284_trail_departure.sql) defines movement identity. The actual mechanism must also respect dependencies in the installed target schema, including self-referencing journal reversals.

Retain the complete historical outside-return record when it is valid. Recreating it by calling the operator endpoint now is not an exact restore: that endpoint records current timestamps and current refund/bank context. A new operator decision is appropriate only when the owner is making a new, evidenced decision, and it must be distinguishable from the historical record.

The outside-return table is not a processor refund and is not itself a journal entry. Do not book an additional processor refund to “make the numbers match” a manual transfer. The table records what actually left by another route; closing a case merely records a decision and promise.

**Exit evidence:** approved row changes committed, all dependency/uniqueness checks passed, whole-row comparisons matched the manifest, journal units are complete, and no processed receipt points past a missing effect. All writers remain stopped.

## 5. Reconcile external outcomes before authorizing any send

For every affected instruction, compare database evidence with an authoritative provider read. Establish the exact provider, recipient, intent, instruction reference, mode, original amount and currency. For each credit request, retain its original request key and resolve the provider's refund reference, amount and state. A negative search is usable only when the provider explicitly reports a complete result for the exact request and payment. Unavailable or partial lookup means unknown.

The current sendRefund path performs those checks before retrying: it reads the provider, records current evidence, then asks the database again under its locks. That behavior depends on the restored rows being complete. It is not a substitute for restoring lost manual transfers or case decisions first. Source: [lookupFareRefund and sendRefund](../../artifacts/api-server/src/services/payments/trailFareAuthority.ts).

Use a controlled and reviewed reconciliation tool. It must be incapable of creating a new hold, capture, refund or payout during this stage, or explicitly name and separately authorize each such effect. No generic production-only “read mode” is assumed here. In particular:

- recoverTrailFareIntent is not an unconditional no-dispatch wrapper.
- Starting the normal API to use its admin screens also starts background behavior unless an independently verified deployment arrangement prevents it.
- Replaying a processed event will not repair a missing effect.
- The existing [recoverTrailChargebacks.ts](../../artifacts/api-server/src/scripts/recoverTrailChargebacks.ts) has a strict sanctioned-CI front door. Do not repoint it or bypass that guard for another environment. A production execution path requires separate approval and implementation.

Apply the following decision table before permitting dispatch:

| Observed situation | Required recovery treatment |
| --- | --- |
| Provider accepted a refund after the backup; the restored request has no operation | Recover its original request/operation association and authoritative outcome through the reviewed reconciliation path. Keep the original key. Do not send a replacement refund. |
| Refund case closed or money promised after the backup | Restore no_effect_event, closed_ref and the whole case/promise state before any retry. A closure is not proof money was sent; the promise remains owed until fulfilled or resolved. |
| Provider accepted a refund whose case was already closed | Preserve the closure history, reconcile the late outcome and inspect the resulting case and balance. It may overlap a manual transfer. Do not erase closed_ref to hide that relationship. |
| Provider says a refund is still pending | Preserve that pending state. No manual replacement transfer or fabricated terminal event. An accepted refund is not ended locally merely to clear a drain check. |
| Complete provider lookup says the request was not made | Reconcile the full set of observed refunds and current charge/dispute state first. Only the existing guarded decision may determine whether the original request can be sent. “No row here” is insufficient. |
| Money was sent by hand after the backup | Restore the evidenced entry and its original allocation/correction history. For an unrecorded real transfer, obtain a Payments decision and use the supported recording path only after the historical reconstruction. already_sent records a fact; it does not authorize sending money. |
| One transfer covered several credits | Preserve or explicitly decide each allocation. Do not count the whole transfer once for every credit. Use current split/which_credit refusals as a stop for investigation. |
| Provider returned money without a recognized credit, or a bank dispute took it | Restore the evidence and leave attribution unresolved until an operator says what money it represents. Do not guess that it settles a convenient credit. |
| A recorded return was wrong, or the carrier changed an amount | Preserve the correction or new question and reevaluate current owed amounts. Do not delete the old entry or overwrite the carrier's original request amount. |
| Both manual return and processor refund happened | Preserve both actual outcomes, including the possible excess. Do not drop one to force a zero balance. Payments decides the next action; this proposal sends no further money. |
| A journal/event receipt exists but its required effect is missing | Keep dispatch stopped for the affected scope and use the separately reviewed repair/reconciliation path. Do not mark it processed again or clear a receipt merely to force replay. |
| Provider/source/transfer evidence cannot settle the question | Record an explicit unknown and retain the applicable hold. No terminal state is inferred from elapsed time. |

Preserve the current operator restrictions. Another administrator must settle the operator's own payment. Use the existing stale-seen, other_case, refund_waiting, dispute_open, unclear, split and not_owed responses as requests for evidence, not obstacles to bypass. Sources: [4395 operator functions](../../artifacts/api-server/src/migrations/4395_trail_payment_cancellation.sql) and [adminTrailPayments.ts](../../artifacts/api-server/src/routes/adminTrailPayments.ts).

**Exit evidence:** each external outcome is matched to its existing identity or explicitly held; every new operator decision cites evidence; dispatch remains disabled.

## 6. Verify the recovered truth and preserve unresolved obligations

Run verification against the exact restored schema with writers still excluded:

1. Recompare all approved whole rows and historical entries. Account for each intentional divergence from both the backup and preserved source.
2. Check every booking/instruction/link/observation/dispute relationship and every credit, command, operation and outside-return identity. Check that replacement relationships have the intended target and that no transfer allocation was counted twice.
3. Compare processor captures, refunds and disputes with recorded movements and complete journal transactions. Check each transaction's balanced entries, currency, original amount, attribution and idempotency. A matching grand total cannot prove the correct payment or credit received the money.
4. Inspect per-credit state and per-instruction totals using trail_fare_refunds, trail_fare_money, trail_fare_return_owed and trail_fare_unclaimed on a privileged read-only session. Compare the restored result with the manifest and external evidence. Preserve held, accepted, unanswered, corrected and excess-return cases instead of forcing them closed.
5. Inventory every instruction directly. Traverse every operator window, including empty windows with a next cursor, and separately account for unclaimed credits. The normal queue does not contain every obligation.
6. Verify that a manual return reduces what can be refunded, case closure alone moves no money, an unknown/accepted refund cannot be sent again as a new request, and a corrected entry restores the relevant question. Verify shared-withdrawal, duplicate-activity and account-deletion holds on the restored data.
7. Verify webhook receipt/effect consistency. Test duplicate and delayed delivery in the rehearsal using original identities. A duplicate acknowledgement alone is not proof that accounting is complete.
8. Capture a new consistent checkpoint and a reconciliation report before any process restarts.

A recovery verification is different from the rollback preflight. Normal operation can legitimately contain owed money or pending cases that the implementation keeps held. A rollback requires the stronger drain conditions because it removes those tools. Do not close real obligations merely to make the rollback preflight return ready. Conversely, do not resume a writer while recovery uncertainty could make its existing decisions unsafe.

4395 alone records unclaimed credits as owed; the automatic return functions are in separate unapplied proposal fixtures. Do not assume a credit will return automatically because the API has optional calls for that feature. Inventory installed capabilities and their own rollback rules explicitly. Sources: [4395 trail_fare_unclaimed](../../artifacts/api-server/src/migrations/4395_trail_payment_cancellation.sql), [askDueCredits](../../artifacts/api-server/src/services/payments/trailFareAuthority.ts), and [the separate credit-return proposal](../../artifacts/api-server/src/test/db/fixtures/trailCreditReturnProposal.sql).

## 7. Controlled restart, only after the release decision

Record which verified application revision, migration set and reconciliation tool may connect to the restored target. Keep the original instance fenced. The order proposed for rehearsal is:

1. Complete data reconstruction and read-only verification with no ordinary API or provider-dispatching process running.
2. Execute only the reviewed reconciliation operations required to record missing provider outcomes and accounting effects. This may require a new restricted tool; the current normal startup path is not a substitute.
3. Reverify the final state and event receipt/effect relationships. Obtain the release owner's decision with Payments and database sign-off.
4. Resume the approved current application in a controlled deployment only when all effects of its startup and sweep are acceptable for the reconstructed state. Identify who will observe the first sweep and provider outcomes and who can stop all instances.
5. Reopen new charges, refunds, payouts and deletion only as explicitly covered by that decision. Verify the matching 4403 and 4411 checks before deletion is enabled.
6. Keep the recovery archive, before/after manifests and checkpoint. If any operation is unexpected, stop writers and investigate its actual external outcome before deciding on another restore.

No live restart is approved here. The existing shared-payment release hold remains until the current candidate has the required qualification. If the rollback plan is used instead, no process offering, sending or sweeping refunds may run while 4395 is off; its retained guard cannot see unreported external outcomes.

## Required rehearsal cases and acceptance evidence

Run on disposable restored databases and the controlled persistent test processor first. Pin the SQL checksum, app revision, fixture identities and run parameters. The current database tests skip when LOCAL_DB_URL is absent; a normal unit-test or typecheck pass does not execute them. Existing tests provide useful components, but no result for this proposed recovery sequence has been produced.

| Recovery case | Required observation |
| --- | --- |
| Backup contains authorization; capture and intent link arrive afterward | Original instruction/link/capture is recovered. No new hold or capture is created from the backup-era row. |
| Refund accepted after backup with a lost synchronous reply | Original command and provider operation are preserved; no replacement refund; one matching accounting effect. |
| Case closed, promise recorded and manual return sent after backup | Whole case and transfer history survive; a retry cannot send the same money; a promise alone is still owed. |
| Partial return, several credits, same_as and later correction | Each amount is attributed once; corrections remain visible; changed amounts reopen the right question. |
| Late provider acceptance after case closure; manual transfer also happened | Both outcomes remain recorded; potential excess is visible; closure history is retained. |
| Provider refund reversal or bank dispute after a manual return | Full observation/dispute history produces the correct held/owed state; no inference from one final balance. |
| Incomplete or unavailable provider lookup | No “not made” conclusion and no refund dispatch. |
| Processed receipt present but posting or pointer absent | The missing effect is detected despite duplicate acknowledgement; the approved repair restores it once. |
| Restart after failure between import stages or journal writes | No half ledger unit or orphan pointer; retry uses existing identities and matches the manifest. |
| Source row potentially damaged | The conflict is held for the owner; it is not copied automatically. |
| Account erased or deletion started after backup | No identity/access resurrection; payment/deletion guards remain effective. |
| More than 1,000 settled instructions plus hidden unclaimed credits | All recovery-scope payments and credits are found, including empty queue pages and obligations absent from the list. |
| Late old-process request or an in-flight sweep during freeze | The writer fence is demonstrated and its outcome accounted for; no second active database remains. |
| Restored database has old 4395 or an earlier draft returns table | Version mismatch is refused; no receipt is rewritten or data discarded. |
| Replay after the completed recovery and a second restore rehearsal | No duplicate external operation or journal effect; original keys and historical corrections still match. |

Existing building blocks include [trailPaymentCancellation.db.test.ts](../../artifacts/api-server/src/test/db/trailPaymentCancellation.db.test.ts) (K39–K44, K52–K54, K66–K67, K16/K43/K51/K53e, T72–T74 and generated schedules), [trailWithdrawalFence.db.test.ts](../../artifacts/api-server/src/test/db/trailWithdrawalFence.db.test.ts), [accountDeletionInterruption.db.test.ts](../../artifacts/api-server/src/test/db/accountDeletionInterruption.db.test.ts), [trailFareChargebackRecovery.db.test.ts](../../artifacts/api-server/src/test/db/trailFareChargebackRecovery.db.test.ts) and [roundtrip-4395.sh](rc-capture-withdrawal/roundtrip-4395.sh). The roundtrip script checks schema and dependency order on a disposable loopback server; it does not restore a real provider's post-backup history.

### Evidence required to change this proposal's status

| Record | Current status |
| --- | --- |
| Current candidate and dependent schema identified | Source identity recorded above; target comparison not performed |
| Target-specific import/reconciliation tool reviewed | Not prepared or approved by this document |
| Ordered populated backup recovery executed | Not run |
| Crash/retry and duplicate-delivery recovery cases | Not run for this procedure |
| External provider and manual-transfer reconciliation | No external evidence accessed |
| Whole-row and complete-journal comparisons | Procedure specified; no target result |
| Writer freeze and controlled restart demonstrated | Not demonstrated |
| Payments, database and release decisions | Required; not granted here |
| Existing release hold | Unchanged |

## Read-only inspection appendix

These are examples for a database operator using an authorized, privileged read-only session on a preserved or isolated target. They are not service-role grant requests. Use the actual approved database selection outside this document; do not put credentials in the command or the evidence committed to Git. Check that the expected relations exist before running a query. Raw rows belong only in the private incident archive.

Each block is its own read-only transaction. The instruction parameter in psql must name one UUID from the reviewed manifest. Run corresponding inspections against both snapshots and compare complete results, preserving their origins.

### Installed identity

~~~sql
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;

SELECT filename, checksum
FROM public.schema_migration_ledger
WHERE filename IN (
  '4385_trail_capture_withdrawal_fence.sql',
  '4395_trail_payment_cancellation.sql',
  '4403_account_deletion_open_ends.sql',
  '4411_trail_payment_operator_hold.sql'
)
ORDER BY filename;

SELECT p.oid::regprocedure::text AS signature,
       p.prosecdef, p.proacl, pg_get_functiondef(p.oid) AS definition
FROM pg_proc p
WHERE p.oid IN (
  to_regprocedure('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)'),
  to_regprocedure('public.trail_fare_credit(uuid,uuid,uuid,jsonb)'),
  to_regprocedure('public.trail_fare_return_owed(uuid)'),
  to_regprocedure('public.account_trail_payment_needs_operator(uuid)')
)
ORDER BY signature;

ROLLBACK;
~~~

### Full records for one instruction

~~~sql
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;

SELECT to_jsonb(b)
FROM public.trail_fare_bookings b
JOIN public.trail_fare_instructions i
  ON (i.issuer, i.booking) = (b.issuer, b.booking)
WHERE i.id = :'instruction'::uuid;

SELECT to_jsonb(i) FROM public.trail_fare_instructions i
WHERE i.id = :'instruction'::uuid;

SELECT to_jsonb(c) FROM public.trail_fare_credit_requests c
WHERE c.instruction = :'instruction'::uuid ORDER BY c.credit;

SELECT to_jsonb(l) FROM public.trail_fare_intent_links l
WHERE l.instruction = :'instruction'::uuid;

SELECT to_jsonb(o) FROM public.trail_fare_observations o
WHERE o.instruction = :'instruction'::uuid
ORDER BY o.provider_time, o.refunded, o.captured,
         o.state_rank, o.capturable, o.state;

SELECT to_jsonb(d) FROM public.trail_fare_disputes d
WHERE d.instruction = :'instruction'::uuid
ORDER BY d.processor, d.dispute, d.provider_time,
         d.state_rank, d.state, d.amount_minor, d.currency;

SELECT to_jsonb(r) FROM public.trail_fare_outside_returns r
WHERE r.instruction = :'instruction'::uuid
ORDER BY r.recorded_at, r.id;

SELECT to_jsonb(m) FROM public.trail_posted_fare_movements m
WHERE m.instruction = :'instruction'::uuid ORDER BY m.operation;

ROLLBACK;
~~~

### Computed obligations, after schema and record reconstruction

These functions must first be verified as the inspected candidate definitions. A read-only transaction refuses unexpected SQL writes; it does not establish correctness or completeness by itself.

~~~sql
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;

SELECT * FROM public.trail_fare_refunds(:'instruction'::uuid)
ORDER BY since, credit;

SELECT * FROM public.trail_fare_money(:'instruction'::uuid);

SELECT public.trail_fare_return_owed(:'instruction'::uuid) AS total_owed,
       public.trail_fare_unclaimed(:'instruction'::uuid) AS unclaimed,
       public.trail_fare_open_case(:'instruction'::uuid) AS case_open,
       public.trail_fare_paused(:'instruction'::uuid) AS withdrawal_paused;

SELECT to_jsonb(t)
FROM public.payment_transactions t
WHERE t.scope = 'trail_fare'
  AND t.cause_kind = 'booking'
  AND t.cause_id = :'instruction'
ORDER BY t.id;

SELECT to_jsonb(e)
FROM public.payment_ledger_entries e
JOIN public.payment_transactions t ON t.id = e.transaction_id
WHERE t.scope = 'trail_fare'
  AND t.cause_kind = 'booking'
  AND t.cause_id = :'instruction'
ORDER BY e.transaction_id, e.id;

ROLLBACK;
~~~

The final queries identify the payment's journal units. Export their required accounts, parties and reversal dependencies using the reviewed manifest as well. They do not reconstruct a missing posting, certify a transfer or authorize a refund.
