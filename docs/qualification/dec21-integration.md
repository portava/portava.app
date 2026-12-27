# December 21 release candidate

[Draft PR 832](https://github.com/portava/portava.app/pull/832) includes the December 19 fixes and the latest local handoffs through `5b2160f61`. The roadmap has 234 checked and 57 open entries. These counts measure completion of checklist entries. They do not measure release readiness.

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

At `eec2ecc55`, the Buddy worker compares dispute account, endpoint, provider and mode with the payment and report. The adapter handles both appeal states. For a loss with unreadable money, it asks the same connected account for that dispute and checks the payment reference and outcome. If it still cannot read the loss, it requests another delivery. That revision lacked a durable hold. See the [recovered Finance work](#recovery-of-unfinished-claude-work) for the later change and outstanding database verification. The combined local selection passed 1,421 tests.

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

## Recheck at 5b2160f61

The fixes in [70ae14cb8](https://github.com/portava/portava.app/commit/70ae14cb8) address 19 failures in the release tests on both mixed orders. The checklist counts work items separately from test cases.

- Eight access checks now verify the effective permissions in each history. The tests retain both denial checks and positive controls.
- Four ranking checks exercise the scoped incident reader and audit log where 4054 is installed. A refused or failed scope check cannot switch to a raw read.
- Four discovery checks verify that private activity leaves no new event in the shared stream. Two tag checks cover consent and profile visibility. One notification check creates an active invitation and verifies that an orphan cannot notify the recipient.

On local PostgreSQL 17, all 105 tests across the six affected suites passed on each of the release and shared CI histories. The local replay omitted the final cron registration in 4026 and lacked the vector extension. No production migration changed. A further 120 booking and withdrawal cases passed on each history. The direct second capture remains reproducible in the database despite the API guard.

## Installed build and navigation

At 13:44 UTC on December 21, Xcode's `devicectl device info apps` returned Portava 1.0.1 (7) with `--require-container-access` on a paired iPhone. That confirms Xcode's profile validation at the time of inspection. It does not identify the installed revision, the profile expiration date or a successful cold launch.

The navigation and Safe Return selection passed 631 tests across 47 suites. Three focused suites passed 35 tests for thread entry and stamp links. Do not add these totals together. The navigation inventory still flags 35 suspected cases, 42 runtime-only cases and 59 stale reviews. The accessibility scan flagged 13 groups for review. Device traversal remains open.

## Recovery and Roam checks

The local PostgreSQL 17 account suites passed 324 tests across the target checker, interruption, recovery and account authority. Safe Return passed 66 access, timer and Layover tests. These are synthetic fixtures. The process interruption tests use simulated providers and test-only release authority. A worker restart cannot establish a real provider's outcome. An initial run exhausted connections and the child workers lacked the local database connection settings. The affected suites passed in isolation with the local test connection supplied to the workers.

[Two Linux replays and their comparison](https://github.com/portava/portava.app/actions/runs/50813848947) passed the regression baseline. Both retained the five previously recorded mismatches H21, T01, T02, T05 and B05. The ordinary, backup, concurrency, last-call and private calendar probes passed. These are previously used examples and synthetic controls. The independent sets remain unscored.

| First difference between Linux replays | Run one | Run two |
| --- | --- | --- |
| H36 step 4, revoke and submit together | Two pending | No pending party |
| B16 step 11, overlapping travelers | One party on P | Two compatible parties on O and Q |
| B18 step 7, competing offers | Three and two held, one place left | Four and two held, no places left |

T04, T05 and T06 differed only in key order. The [comparison](https://github.com/portava/portava.app/actions/runs/50813848947/job/156825106177) checks permitted outcomes for each concurrent case. It does not require identical scheduling.

## Target inventory at 5b2160f61

The [PostgreSQL 16 and 17 comparison](https://github.com/portava/portava.app/actions/runs/50813668116) passed on disposable databases. The [live migration job](https://github.com/portava/portava.app/actions/runs/50813680184/job/156819284553) applied no pending file. It found 53 ledger entries without a matching release file.

The [per-file inventory](dec21-migration-inventory.csv) joins the 83 pending filenames to the 73 files with 408 missing claims. It lists migration names in lexical order for lookup. Use the migration planner for dependency order.

| Group | Files | Missing claims | Next check |
| --- | ---: | ---: | --- |
| Pending with gaps | 67 | 399 | Reconcile both histories and verify postconditions on a disposable copy before target approval. |
| Pending with no reported gap | 16 | 0 | Verify receipts, data changes and function bodies. Object presence alone cannot establish application. |
| Outside the pending list | 6 | 9 | Five earlier files and skipped 4383 refer to the same four service grants. Preserve the D1 restrictions and verify the PR 827 postconditions. |

The [API comparison](https://github.com/portava/portava.app/actions/runs/50813680184/job/156820801810) found 46 missing columns on 15 tables and 356 authorization differences. Counts overlap with the schema audit. Keep deployment on hold. The revised reporting guidance retains every missing claim and the failing exit status. It tells operators to check the ledger before acting on repeated grant claims.

## Recovery of unfinished Claude work

Five project conversations stopped at the weekly limit. The local commits and working files were compared with the December 21 candidate. The original checkouts were left intact.

- **Capture and withdrawal**. The five edited files were already represented in the candidate. The [hosted suite](https://github.com/portava/portava.app/actions/runs/50813668208) exercised the integrated changes.
- **Notifications and administrator decisions**. The candidate already includes the claim transition and subsequent lost-response coverage, bounded off-app case writes and the safety retry path. Retain the later fixes when reconciling old snapshots.
- **Deletion**. The integrated interruption and recovery suites covered the local worker changes. External outcomes still require verification.
- **Coordination**. The CI and Roam withdrawal branch tips are ancestors of the candidate. Keep one integration branch.
- **Finance**. The separate local history after `515993801` contained additional work at `6f7bed73e`, `43f76f79c` and `72208e589`. The integration preserves the existing account and event checks and retries a missing loss amount with the same provider account. When a report can be bound to a Buddy payment but remains unreadable, the charge stays held for Finance. Missing facts stay null. A malformed charge lookup cannot silently dismiss that report. Recheck 4393 and the 4344 recovery sequence on both histories. The live inventory listed 4393 as pending. An installation with an earlier 4393 checksum requires reconciliation before rollout.

## Hosted suites before Finance recovery

At `5b2160f61`, the [clean release](https://github.com/portava/portava.app/actions/runs/50813667691/job/156817997902) and [shared CI history](https://github.com/portava/portava.app/actions/runs/50813667691/job/156817998368) each passed all 4,231 tests in 282 files. The [PR 827 first order](https://github.com/portava/portava.app/actions/runs/50813667691/job/156817998318) also passed all 4,231 tests. The [C through F proposal](https://github.com/portava/portava.app/actions/runs/50813667691/job/156817998404) failed 295 tests and remains excluded. The forced 4383 control failed four checks, including the release test for restricted table reads. PR 827's own tests still fail on mixed histories. Two booking cases conflict and three historical direct reads are refused under 4399.

The [API run](https://github.com/portava/portava.app/actions/runs/50813680213/job/156818284822) passed 46,515 of 46,516 tests. The schema scanner could not identify four incident functions in the release SQL. At `d2010754c` it verifies the digest and function declarations in the pinned PR 827 test fixture. All 22 local production schema tests passed. The fixture adds no migration to the release.

## Local verification after recovery

The Finance and schema selection at `c121a3fcb` passed 695 tests. The notification worker now ends periodic reporting when its stop deadline expires. It still reports unfinished work and permits a final explicit backlog read. The new polling assertion failed before the fix. All 84 notification tests passed at `cf672264b`. Cancelling unused process test deadlines reduced this run from 118 to 29 seconds. Production type checking passed. The test diagnostics stayed at the existing baseline of 852 in 111 files.

The read-only verifier now expects the recovered 4393 checksum. Only that receipt changed. All 62 local migration comparison tests passed. GitHub must still regenerate the full verifier on fresh PostgreSQL 16 and 17 replays and repeat the release suites on the recovered revision.

## Hosted verification at 1a63c4008

[All 11 standard PR jobs](https://github.com/portava/portava.app/actions/runs/50838219156), [PostgreSQL 16 and 17 comparisons](https://github.com/portava/portava.app/actions/runs/50838202904) and [capture and withdrawal](https://github.com/portava/portava.app/actions/runs/50838202773) passed.

The [mixed suites](https://github.com/portava/portava.app/actions/runs/50838206518) passed all 4,239 release tests across 282 files on each history. The aggregate remains red. Each frozen PR 827 suite still has two conflicting bookings and three direct reads denied by 4399. The forced 4383 and rejected C–F controls also remain visible. The [live check](https://github.com/portava/portava.app/actions/runs/50838219318) stopped at the migration hold. No production changes were made.

## Mobile follow-up through 40951cf25

Gem reviews require a matching linked place. Freehand gems retain their own votes. Place, Media and Roam have return controls, including direct entry. Trip Map omits Share without a destination. Compass routes matching cards to their destination. Buddy search opens the public profile. A plan item needs the parent trip route.

All 133 projection, map and search tests and 275 component tests passed locally. Jest reported a worker exit warning. A separate open-handle run of the first 223 tests reported no open handles. Production type checking, route registration and documentation checks passed. The mobile test baseline remains at 132 diagnostics in 50 files. Physical navigation and OS delivery still need verification on this revision.

## Test and navigation checks through f6dd9afeb

The prior mobile job at d8d557239 passed all 13,831 native component tests and 13 web tests, then reported three failed search assertions in its Node suite. They assumed the trip could be identified from a plan item ID. The corrected suite checks both the missing destination and a supplied trip route. Circle search keeps the result ID and opens the eligible public owner's profile. Shared post and trip web links now reach the same detail components. The 44 API search tests, 132 client tests and 60 component tests passed locally. The registry accounts for 272 screens and nine layouts. The OS still has to deliver the links on a device.

The mobile test checker previously missed four errors in grouped Expo paths. It now recognizes all 136 original errors across 52 files. Both mobile and API test baselines reached zero, including the API's original 852 diagnostics. All four nonincremental TypeScript runs passed at 10c31b6d1. Production and test checks passed again after the link changes. All 284 mobile component tests passed with open-handle detection after the Highlights cleanup. Fresh CI is required for this revision.

## Mobile and search follow-up through `1bb5b8b73`

The [previous mobile job](https://github.com/portava/portava.app/actions/runs/50856715865/job/156968104153) passed. A [separate check](https://github.com/portava/portava.app/actions/runs/50856716000/job/156968015717) could not verify two dynamically constructed test paths. Both shared route files are now named explicitly. All 34 cross-tree checks and 60 sharing tests passed locally.

| Change | Local evidence |
| --- | --- |
| Passport memory previews use the visible projection. Trip invite profiles open after dismissal. | 141 tests in 21 suites |
| Stories, Highlights, Passport owner actions and Safe Return close before navigation. | 289 tests in 31 suites, including blocked users and ongoing location sharing |
| Overlapping plans prefill the eligible recipient. Starting a conversation still requires confirmation. | 22 component tests and 8 recipient tests |
| Saved venues open discovery details. Personal snapshots reload from the current library. | 41 API tests, 51 mobile logic tests and 27 component tests |
| Native sign-in returns stay out of the navigation stack. Password recovery waits for the matching account and mounted navigator. | 9 link tests and 50 account, recovery and layout tests |
| LiveKit speakers, Compass and stamp fallback cases now run in Jest. | 33 tests passed, both orphan checks report zero |

These test groups overlap. Both packages passed source and test type checks. Physical sign-in, reset links, native modal dismissal and cross-account delivery still require device evidence. This batch changes no migrations or release holds.

## Accessibility and navigation through `153e6f04f`

The mobile changes cover modal dismissal before navigation, separate actions on cards, loading and selection announcements, transport rules, media reordering and playback controls. The related Jest run at `baa571c46` passed 4,801 tests in 581 suites. Subsequent overlapping runs passed 322 tests in 45 suites and 264 tests in 21 suites. Both mobile TypeScript checks reported zero diagnostics. The two failing transport contrast assertions shared a stale source fragment. All 13 contrast tests passed after updating the fragment to match the labeled Save button.

Six photo and postcard suites passed 55 tests covering zoom, directional movement, stamp bounds and existing publishing flows. Text identity rows now expose profile links, avatar-only links have names and rows with independent controls retain separate focus. One Jest worker crashed during the related test run. The affected Discovery suite passed in isolation. The full rerun with a 512 MB worker idle limit passed all 1,282 tests across 164 suites.

The offline scan classified 3,807 controls. The [review queue](dec21-accessibility-review.csv), since brought up to `68f4f6b28`, then contained 29 potential findings, 16 unresolved controls and 69 device checks. Confirm focus order, names, gesture alternatives and state announcements on both mobile platforms. The scan separately classified 1,048 minor items. Four original finding groups were marked fixed and 13 changed enough to require fresh review. This scan cannot establish native accessibility sign-off.

## Work remaining at this checkpoint

Each of the 57 open [roadmap](codex-completion-roadmap.md) items appears once below by its next verification step. Some require several steps. Line numbers refer to the December 21 checklist.

| Next step | Count | Roadmap lines |
| --- | ---: | --- |
| Verify the intended target, receipts and rollback after reconciling migration histories | 30 | 48, 80, 97–99, 129, 166, 169, 195, 200, 210, 225, 246–250, 253–257, 273, 309, 312, 322, 338, 347, 355, 357 |
| Exercise devices, cross-account behavior, delivery and native performance | 17 | 38, 43, 69, 72, 194, 201, 231, 261, 292, 313, 316, 323, 327, 358, 363, 387, 390 |
| Resolve recovery, sharing, booking and payment decisions or external outcomes | 5 | 57, 61, 82, 136, 171 |
| Reconcile branches and ledger history, then freeze and qualify the candidate | 3 | 40, 147, 393 |
| Obtain independent Layover and Roam evidence | 2 | 342, 394 |
