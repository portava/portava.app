# December 21 release candidate

[Draft PR 832](https://github.com/portava/portava.app/pull/832) includes the December 19 fixes and the latest local handoffs through `2066c30a4`. The roadmap has 233 checked and 58 open entries. These counts measure completion of checklist entries. They do not measure release readiness.

## What changed

The first batch at `3b2fd1431` includes the migration planner, shared fare cancellation, delayed Buddy notices, administrator exclusions, account deletion recovery and safety push retries. A lost or unconfirmed retry claim stops the immediate send. The [first hosted migration comparison](https://github.com/portava/portava.app/actions/runs/50735222987) predates Finance migrations 4392 to 4394.

The second batch combines [Finance](rab-finance-reconciliation/README.md) through `515993801` with [Buddy cancellation](rc-buddy-payment-outcome/README.md) through `ab0c74561`. The earlier payout command exits without changing a payout. [Reconcile payout](../../artifacts/api-server/src/scripts/reconcile-payout.md) checks the provider's records. A Buddy cancellation can return captured money automatically. Missing times, failed refunds and disputes require review. The rollback for 4386 refuses to run while 4394 or 4393 remains installed.

The [city search and Live Pulse changes](https://github.com/portava/portava.app/commit/bd7f67f1a) include open-ended events for the same six hours used for check-in. The Android cancellation test retains the partial-transfer and disconnect assertions. It also checks a successful local Storage listing against another object from the same run.

## Local evidence

| Scope | Result |
| --- | --- |
| First batch, safety and deletion selection | 1,563 passed |
| First batch, notification selection | 411 passed |
| First batch, seven mobile suites | 186 passed |
| Combined Finance, Buddy, Pulse, registration, schema and deletion checks | 1,444 passed, zero skipped |
| Booking, late rescue and refund screens | 88 passed |
| Mobile upload transport and lifetime | 92 passed |
| Mobile booking refusal, city search and deletion receipts | 13, 2 and 6 passed respectively |

Selections overlap. The API build, production type check and test baseline check passed. The test baseline still has 852 diagnostics across 111 files. Mobile type and import checks passed after correcting the receipt component imports. Documentation, schema reads and deletion coverage passed. The four Finance identifier dispositions are proposals for owner review. No deletion policy was activated by listing them.

## Release holds

* Verify the complete release on both PostgreSQL versions, including the Finance rollbacks and mixed migration orders. Compare refreshed evidence with the previous record and rerun the verifier.
* Reconcile the intended target ledger, access grants, deployment order and previous payment attempts before enabling any workers. Keep payouts off pending reconciliation.
* Require hosted Android evidence and the outstanding physical device, accessibility and independent journey results. Local component checks cannot establish those results.

## Hosted database check at f607dfe6c

The [migration dry run](https://github.com/portava/portava.app/actions/runs/50736560954/job/156562582675) detected the earlier PR 827 history. The release hold prevented any pending file from being applied. The [live API check](https://github.com/portava/portava.app/actions/runs/50736560954/job/156563001387) reported 46 missing columns on 15 tables and 356 authorization contract differences. The separate query scan names 13 of those same columns. A missing field can reject a complete request, even if that field would be null.

The table links each missing column to its declaration. **Bold** marks a direct query dependency. This inventory excludes whole missing objects and prerequisites. Use the complete reviewed migration plan when the target is authorized.

| Migration | Table | Missing fields |
| --- | --- | --- |
| [4319](../../artifacts/api-server/src/migrations/4319_trip_opportunity_access.sql) | `event_menu_contexts` | `share_access` |
| [4329](../../artifacts/api-server/src/migrations/4329_trip_chat_departure.sql) | `message_thread_members` | **`trip_access_ended_at`**, **`trip_return_from_at`** |
| [4330](../../artifacts/api-server/src/migrations/4330_roam_trip_replacement_consent.sql) | `roam_trip_links` | `retired_by_request` |
| [4333](../../artifacts/api-server/src/migrations/4333_trail_dispatch_claim.sql) | `trail_mixed_recoveries` | `roam_dispatch_digest` |
| [4336](../../artifacts/api-server/src/migrations/4336_event_menu_audience.sql) | `event_menu_legacy_responses` | `source_bindings` |
| [4339](../../artifacts/api-server/src/migrations/4339_group_call_presence.sql) | `call_participants` | `join_id`, `join_id_required` |
| [4341](../../artifacts/api-server/src/migrations/4341_event_menu_qualified_signals.sql) | `event_menu_legacy_actions` | `received_at` |
| [4341](../../artifacts/api-server/src/migrations/4341_event_menu_qualified_signals.sql) | `event_menu_evidence_actors` | `community_id`, `assigned_at` |
| [4341](../../artifacts/api-server/src/migrations/4341_event_menu_qualified_signals.sql) | `event_menu_source_terms` | `qualified_evidence` |
| [4343](../../artifacts/api-server/src/migrations/4343_roam_trip_access.sql) | `roam_trip_links` | `roster_revision` |
| [4344](../../artifacts/api-server/src/migrations/4344_rab_payment_dispute_evidence.sql) | `rent_buddy_booking_payments` | **`disputes`** |
| [4348](../../artifacts/api-server/src/migrations/4348_trail_host_admission.sql) | `trail_mixed_recoveries` | `roam_dispatch_claim` |
| [4385](../../artifacts/api-server/src/migrations/4385_trail_capture_withdrawal_fence.sql) | `trail_fare_instructions` | `capture_claimed_at` |
| [4386](../../artifacts/api-server/src/migrations/4386_rab_payout_balance.sql) | `rent_buddy_monthly_payouts` | **`gross_minor`**, **`adjustment_minor`**, **`minimum_minor`**, **`resolution`** |
| [4387](../../artifacts/api-server/src/migrations/4387_notification_cutover.sql) | `push_retry_queue` | `claim_nonce` |
| [4388](../../artifacts/api-server/src/migrations/4388_roam_upcoming_cards.sql) | `roam_reviewed_cards` | `upcoming` |
| [4392](../../artifacts/api-server/src/migrations/4392_rab_refund_reconciliation.sql) | `rent_buddy_payment_refunds` | **`first_sent_at`** |
| [4393](../../artifacts/api-server/src/migrations/4393_rab_loss_share.sql) | `rent_buddy_booking_payments` | **`loss_adjustment_minor`** |
| [4393](../../artifacts/api-server/src/migrations/4393_rab_loss_share.sql) | `rent_buddy_payment_refunds` | **`not_repeated_by`**, **`given_up_minor`**, **`paid_outside_minor`**, **`given_up_by_hand_minor`** |
| [4394](../../artifacts/api-server/src/migrations/4394_rab_single_payout_path.sql) | `rent_buddy_monthly_payouts` | `proof_needed`, `asked_at`, `carried_payment_ids`, `refunds_counted`, `settled` |
| [4395](../../artifacts/api-server/src/migrations/4395_trail_payment_cancellation.sql) | `trail_fare_instructions` | `cancel_requested_at`, `operator_canceled_at`, `operator_canceled_by`, `operator_case`, `release_tried_at`, `release_tries`, `payer_told_at`, `carrier_terms`, `carrier_until`, `carrier_said_at`, `activity`, `hold_read_at`, `news_told` |

Keep the release hold in place. Recheck the target ledger, the authorization contract, all three failed API checks and the skipped role tests before rollout. Do not approve additional grants based on their presence in the current database.

## Dispute follow-up

At `eec2ecc55`, the Buddy worker compares dispute account, endpoint, provider and mode with the payment and report. The adapter handles both appeal states. For a loss with unreadable money, it asks the same connected account for that dispute and checks the payment reference and outcome. If it still cannot read the loss, it requests another delivery. The payment needs a durable Finance hold if this continues. That acceptance case remains open. The combined local selection passed 1,421 tests.

## Hosted test follow-up

[Database group 1](https://github.com/portava/portava.app/actions/runs/50736556039/job/156562337286) cancelled ten Trips cases because the shared database contained users before snapshot setup. Some suites intentionally retain users. The revised runner keeps the amendment suite first, then runs snapshot users before those persistent fixtures within each group. A local simulation checked file membership and error propagation across all four groups. The registration and amendment selection passed 752 tests. A hosted replay is still required.

The [Android emulator](https://github.com/portava/portava.app/actions/runs/50735956477/job/156570846941) passed five of six cases. JavaScript recorded cancellation while the proxy still received a complete 4 MiB request and Storage listed the object. The revised test uses the 10,542,000-byte fixture to exercise cancellation during a write. It requires partial progress, a client disconnect, a rejected task, a cancellation receipt and a verified absent object. Even a pass cannot prove cleanup of an already buffered part. Separately verify that cancelling a job removes staged objects under the original session when a part reaches Storage during cancellation.

[Capture and withdrawal](https://github.com/portava/portava.app/actions/runs/50736556024) passed at `f607dfe6c` on disposable PostgreSQL 16. The candidate passed 184 cases, the mixed version passed six, and both generated schedule tests passed. Two expected failures on the earlier revision reproduced the original I7 and F8 problems. The rollback comparisons retain the capture timestamp and 13 cancellation and recovery columns from 4395. A rollback does not recreate the prior schema exactly.

The [API run](https://github.com/portava/portava.app/actions/runs/50736556039/job/156562337390) passed 46,496 of 46,502 tests. Follow-up changes register the existing service-client checks for migrations 4362, 4402 and 4403 under the messaging and trust flags, document the fail-closed Buddy chat lookup, require the full deletion verdict, model the safety claim renewal, and correct the clock and timer setup. Local reruns passed the affected tests, including the 95 capability and flag checks. The static security runner does not certify the live authorization contract.

Two concurrent database runs disagreed about the long-path purge case. The fixture now uses an asset-specific thumbnail key, preserving the multi-byte length check. The Circle lost-reply case now advances the retry worker beyond the initial claim's lease and requires a single dispatch row before checking the push. Both changes need hosted confirmation.

## Verification at 02ba40a95

[GitHub CI](https://github.com/portava/portava.app/actions/runs/50744031660) passed mobile and 46,507 of 46,508 API tests. The single API failure and the static failure both identified moved documentation references. After updating them, all 59 local citation tests passed. The [capture and withdrawal rehearsal](https://github.com/portava/portava.app/actions/runs/50744031527) passed again.

Database groups 2 and 3 passed on both the branch and PR runs, including the long-path purge and Circle retry. Group 1 passed 1,041 database tests before the separate erasure suite failed during setup. The three suites that require empty fixtures now share an empty database in the job's verified PostgreSQL container. They passed 15, 25 and 17 tests in sequence locally. The setup and registration tests passed 280 cases.

Group 4 had previously stopped immediately before the deliberately delayed off-app case insert. A focused reproduction timed out after four seconds before the fix. The case writer now respects the existing alert deadline and leaves late writes for recovery. The focused test and 133 adjacent checks passed locally. A separate 30-second test deadline prevents this scenario from consuming another entire CI job.

[Android](https://github.com/portava/portava.app/actions/runs/50744031612) confirmed a disconnect after 6,078,464 bytes of 10,542,000. The storage listing did not prove absence. The follow-up verifier lists the dedicated test bucket without a search filter and requires all three confirmed uploads before it accepts absence.

## Verification at 81d7607d4

* The [branch CI jobs](https://github.com/portava/portava.app/actions/runs/50752845663) passed 46,509 API tests and four database groups with 1,041, 1,392, 1,149 and 1,168 passes respectively. The groups repeat the amendment tests. All three isolated recovery suites passed. Group 4 confirmed both Finance rollback comparisons and the late off-app case test. The mobile and API static checks passed.
* The [Android emulator run](https://github.com/portava/portava.app/actions/runs/50752845654) passed all six app upload cases. The server observed an interruption at 7,462,912 of 10,542,000 bytes. Storage listed all three controls and no cancelled object. The earlier fully buffered part still requires a separate cleanup check.
* The [migration comparisons](https://github.com/portava/portava.app/actions/runs/50752845649) passed on PostgreSQL 16 and 17, including the refusal when 4047 follows 4399. The [payment rehearsal](https://github.com/portava/portava.app/actions/runs/50752845717) passed. The [live check](https://github.com/portava/portava.app/actions/runs/50752855271) still reports 46 missing columns on 15 tables and 356 authorization differences. The release hold remains in effect.
* The separate [mixed-version tests](https://github.com/portava/portava.app/actions/runs/50756111988) passed the PR 827 control. That revision failed five of 26 tests on each mixed database tested. Two are the known N6 conflicts. The other three assume direct authenticated access to memory relations and notifications, which 4399 removes. Keep the old client and server combination out of that rollout. Verify the replacement reads through the application before cutover.

### Tagging follow-up

The direct tag route now rejects an unconfirmed duplicate and reports a recipient policy refusal without disclosing the choice. Bulk mentions use the existing unique index to elect one writer for notifications. A concurrent test reproduced two recipients before the fix and one after. The local selection passed 350 checks. These fixes do not establish parity for PR 827's full tagging, mention consent and memory graph rules.

## Mixed database results

The [hosted replay at 81d7607d4](https://github.com/portava/portava.app/actions/runs/50756111988) tested both branches against disposable databases. Rechecking all nine saved results after removing 13 obsolete expectations produced the following counts. No failing test was added to the exceptions list.

| Test source | Database history | Passed | Failed |
| --- | --- | ---: | ---: |
| Release | Clean release | 4,231 | 0 |
| Release | Shared CI order | 4,200 | 31 |
| Release | PR 827 first | 4,200 | 31 |
| Release | Forced 4383 control | 4,180 | 34 |
| Release | Proposed C through F | 3,911 | 321 |
| PR 827 | Clean PR 827 | 26 | 0 |
| PR 827 | Each of the two mixed orders and the proposal | 21 | 5 |

The hosted clean release job failed on the obsolete V5 entry. Only the local recheck of its saved results passed. Both primary mixed orders had five duplicate 4082 installations, seven media checks using the wrong historical rights, eight current access checks and eleven discovery, tag or notification failures. The five failures from PR 827 cover two booking cases and three direct reads denied after 4399. Keep the current protections in place. The combined proposals are unsuitable for deployment.

The revised payout fixtures reconstruct the state before 4082 only in disposable clones and refuse to discard a recorded attempt. Four historical media suites now replay the pinned 4047 over the earlier rights. Focused PostgreSQL 16 and 17 checks confirmed both payout refusal paths, backfill, the two historical media permission sets and restoration after teardown. These checks do not establish a new mixed pass count.

The [live check at 59125a5d7](https://github.com/portava/portava.app/actions/runs/50762026480) again stopped before applying any pending migration. It reported 46 missing columns across 15 tables and 356 authorization contract differences. Both require a reconciled migration plan and a fresh target check before deployment.
