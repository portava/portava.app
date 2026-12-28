# Claude integration on December 18

At `daf40c02e` all 20 local Claude branch tips ending in 20261218 are ancestors of the integrated candidate. The table compares each reviewed tip with [the previous GitHub candidate](https://github.com/portava/portava.app/commit/e124fac18). Ancestry establishes integration history. Conflict resolution, CI, devices and deployment require separate evidence.

| Claude branch | Reviewed tip | Already in e124fac18 |
| --- | --- | --- |
| `claude/android-upload-native-20261218` | [`aaf522e5e`](https://github.com/portava/portava.app/commit/aaf522e5e98931bb632b445421900c9caf074b26) | Yes |
| `claude/country-guides-from-search-20261218` | [`d9748d91d`](https://github.com/portava/portava.app/commit/d9748d91d014cbb2abb2c5bf9b17fe0d0b9e5161) | Yes |
| `claude/daily-brief-retire-stale-20261218` | [`09d94b692`](https://github.com/portava/portava.app/commit/09d94b692eef01a27531117970231c46d2865655) | Yes |
| `claude/featured-permission-entry-20261218` | [`706038a1f`](https://github.com/portava/portava.app/commit/706038a1f235165463d0edcd30cf15ec67713a14) | Yes |
| `claude/header-visual-binding-20261218` | [`06484dc82`](https://github.com/portava/portava.app/commit/06484dc8290f1c79b5fc43de92b94078dbdb714c) | Yes |
| `claude/map-saved-place-slash-20261218` | [`5609bd41e`](https://github.com/portava/portava.app/commit/5609bd41e8c4c39ef86769adb93929d72fc3f07b) | Yes |
| `claude/media-ask-compass-handoff-20261218` | [`a4f33afe5`](https://github.com/portava/portava.app/commit/a4f33afe54bf1f2ccf91723179ed4fda79f751ec) | Yes |
| `claude/memory-place-scope-20261218` | [`274c56b4c`](https://github.com/portava/portava.app/commit/274c56b4c75267031140e26bc20f90ed37dfc223) | Yes |
| `claude/q-account-deletion-recovery-20261218` | [`9e0d416b5`](https://github.com/portava/portava.app/commit/9e0d416b55eb67b6b7c42df4f5ae295c939d13a8) | Yes |
| `claude/q-buddy-offers-20261218` | [`9e962fd7c`](https://github.com/portava/portava.app/commit/9e962fd7c91fa9549db9161e4b447585d02631b7) | Yes |
| `claude/q-roam-qualification-20261218` | [`ec9135458`](https://github.com/portava/portava.app/commit/ec913545800495f71ff13b25f2695a8452b1c204) | Yes |
| `claude/q-safe-return-access-20261218` | [`c28e167c5`](https://github.com/portava/portava.app/commit/c28e167c52e850e66875932e6c9c60d4f7df28e2) | Yes |
| `claude/q-venue-schedules-20261218` | [`8a7e59441`](https://github.com/portava/portava.app/commit/8a7e59441b92ab8ebec53ec4563cfa9e59f610f4) | No |
| `claude/recommendation-clients-20261218` | [`871973e8c`](https://github.com/portava/portava.app/commit/871973e8c5034f4b87f5f5e2cab229e090e8d68e) | Yes |
| `claude/stamp-artwork-refresh-20261218` | [`8a6f0e06a`](https://github.com/portava/portava.app/commit/8a6f0e06a2979b1be9549945d86870184829ec02) | Yes |
| `claude/telegraph-forward-destination-20261218` | [`e34421fc3`](https://github.com/portava/portava.app/commit/e34421fc3af55b44e694b0bc54a9249ced778674) | Yes |
| `claude/telegraph-missed-withdrawal-20261218` | [`d4b2a2802`](https://github.com/portava/portava.app/commit/d4b2a2802058e55450f95fd725050fde9d950017) | Yes |
| `claude/telegraph-recommendation-card-20261218` | [`928be93ee`](https://github.com/portava/portava.app/commit/928be93ee7788ef58c3cc3c9350a098ea32a6b1e) | Yes |
| `claude/trip-dates-picker-controls-20261218` | [`d0771b07d`](https://github.com/portava/portava.app/commit/d0771b07d66cb92d4b168dce31794fcddab03e6a) | Yes |
| `claude/trips-booking-tail-20261218` | [`641adafb1`](https://github.com/portava/portava.app/commit/641adafb1feefa43e688f5b1b8db3ff572b3c41a) | Yes |

The final venue branch commit changed Safe Return logging. The merge retains the existing alert decision and records only a fixed reason for a failed, missing or throwing status lookup. It omits raw database errors and session IDs from these new warnings. All 197 local Safe Return tests passed, including six status fixtures covering safe, cancelled, missed, missing and both error paths. Device delivery is unverified.

The separate local `claude/fix-ci-failures-dec18` tip at this check was `e124fac18` itself. No separate December 18 Discovery cache or waitlist branch was present in the fetched Claude references.

## Telegraph observer

The [PR workflow](https://github.com/portava/portava.app/actions/runs/50255174999/job/155000502362) saw the committed cancellation and HTTP 200 but zero journal events. The route sends the response before calling the synchronous broadcast hook. The other workflow and the isolated local case passed on the previous code. To remove the timing ambiguity, the observer now waits for the successful writer to acknowledge a zero-time clock adjustment before reading the journal. The killed-writer path has no acknowledgement. The test still requires exactly one original event, delivers that event five times and checks one status refresh.

The command below passed all ten cases in 78.8 seconds with two API workers and disposable PostgreSQL 16. The local journal substitutes for hosted delivery. The Jest runner uses forced exit and this run does not prove clean handle shutdown.

```sh
PG_BIN=/opt/homebrew/opt/postgresql@16/bin python3 docs/qualification/telegraph/pair/replay.py --observer
```

### Android compile and cancellation evidence

At aaf522e5e the [production build](https://github.com/portava/portava.app/actions/runs/50252275845/job/154990284573) ran assembleRelease and verified the service manifest entry, bridge in DEX and native libraries for both architectures. The [emulator job](https://github.com/portava/portava.app/actions/runs/50252275845/job/155002572020) recorded six passing instrumentation tests before the separate JS-to-Storage failure. The isolated tests exclude the Expo bridge. The stale notification test sends both an untagged Cancel and the previous notification's action after rebinding, requires HTTP 200 for the new upload and checks that only the previous owner is cancelled.

Module tree bf0f030b09d6d775dd789caf52ebee0ed68b9258 matches bd31946c0. All four fixture source hashes match the release checkout. Physical devices and end-to-end transport remain unverified. Keep background transport off.

### Remote refresh at 5b4427cef

GitHub advertised 617 Claude heads. Every SHA matched the fetched refs. All ten remote heads ending in 20261218 and the 20 local dated heads are ancestors, including the later Android fixture change 473b16274 to keep local auth available. Current main 9cb623a50 is also an ancestor.

Of the 617 remote tips, 242 are ancestors. Of the other 375, 356 date to August through November. The 19 December tips outside ancestry comprise 16 exact SHAs with [individual review decisions](claude-github-review-dec17.md) and the December 9 carryovers 9320f06b4, d1691fe44 and 9333bb784. Keep the [4075 and 4076 numbering conflicts](ci-ledger-dec18.md) separate from source integration. Ancestry alone cannot identify patches transferred through squash merges. The outstanding local tips also include the separate launch site and PR 827.

### CI split and Layover reporting

Integrated Claude aa89ed790 in 1b3a8b4a5. The four database runners select 62, 62, 62 and 61 ordinary files. The sorted union matched all 247 exactly once. Each fresh database runs the same mandatory postcondition amendment suite first. Existing zero-skip checks remain in place. The split is verified locally for selection, not yet for hosted outcomes.

At 2d02b0312 the mixed-engine Layover report withholds all five decision metrics and preserves the truncation flag. The 449 focused API tests passed with the package's dummy local environment. The first run without that environment returned three configuration errors on route tests. API and mobile type checks, all eight canonical ledger tests, census integrity and freshness passed. This does not supply historical decision evidence for R-2.

### Android Storage follow-up

In [the 473b16274 emulator run](https://github.com/portava/portava.app/actions/runs/50258289985/job/155010816496), 3 of 6 Storage cases passed. The three parts matched all 10,542,000 bytes. Origin rejection and session replacement passed. JavaScript cancellation was not persisted, the notification tap produced an undefined abort reason, and the final case timed out despite Storage answering 200 after Home.

The upload lifetime now records its first cause before dispatching abort, independent of AbortSignal.reason. The device driver checks launcher focus and additional bytes received while the app is behind Home, waits for Storage, then restores the activity for JavaScript verification. All 91 local transport and lifetime checks passed, including an abort signal without a reason. Mobile type checks passed with no change to the test diagnostic baseline. Require a new emulator run and physical device results before rollout.

### Release verification after 7701a6c36

Claude ac16bfdc2 and the parallel Android repair were reconciled at 141f23d6f. The bridge uses one first-cause method. Both cancellation regressions are retained. After Home, the driver requires positive launcher focus, additional bytes and HTTP 200 before returning to the app. The 92 local tests passed. Claude 91dab2f81 extends error retention to caption translation, captions, dubbing and media actions. Two controller checks and 67 component checks passed. Mobile type checking and the existing test baseline passed.

The [e124fac18 API run](https://github.com/portava/portava.app/actions/runs/50255163481/job/155000161804) named 14 failing files. All 272 checks in those files passed locally at fa23ec130 after classifying unreadable Safe Return status without provider text. The separate Safe Return and error-binding run passed 72 checks. These are focused reruns.

The [push database job](https://github.com/portava/portava.app/actions/runs/50255163481/job/155000161584) passed 44 initial checks. The first four Buddy refund cases failed during setup before reaching refund assertions. An open session blocked CREATE DATABASE TEMPLATE for over eight minutes per case. The [PR job](https://github.com/portava/portava.app/actions/runs/50255174999/job/155000502312) reported the same four cases before timeout. The CI fixture now moves the disabled scheduler to postgres after replay, checks cluster identity and probes a clone before starting the suite. The original migration registration, zero-skip requirement and four-way file selection remain. The SQL job pin changed only for the disposable container ID. All 121 registration tests passed. Mocked container and native-cluster paths passed and eight invalid cases were refused. Verify actual clone behavior on GitHub.

### Candidate through c95e9da85

Notification commits 469558dd8 and 43e87f3db add mixed-version fixtures and refuse rollback of 4362 with pending, unconfirmed or active sends. The optional legacy offset grace period defaults to zero. The focused local run passed 278 checks including registration and census checks. The new database suite still needs a hosted run. Real mixed-client delivery and rollback under traffic remain open.

Crosswalk through 9c2835c2d matched all 236 migration checksums against Git (53 from PR 827 and 183 from the candidate). The [PostgreSQL 16 and 17 replay](https://github.com/portava/portava.app/actions/runs/50261446962) exposed four privilege withdrawals reversed by 4383. The CLI guard at 66190ef4e passed 53 focused checks. Keep 4383 on hold for affected histories. (Settled later on December 18: `ORDER_OVERRIDES.json` leaves 4383 out.) The [shared audit](https://github.com/portava/portava.app/actions/runs/50261960904) still reports 65 pending migrations, 53 extra ledger entries and 188 missing claims across 56 files. No shared database changes were made.

### Mixed API continuation and hosted checks

At c98066ebf an offset walk started on an older API can continue after an entirely retired middle page on the newer API. The fixture reproduced a premature null cursor before the fix. It now verifies omission of the cursor on the empty middle page, an accessible last row and a terminal null cursor. All 45 notification and census canonical-form tests passed and the committed tree passed census freshness. This is a simulated PostgREST response. The grace period remains off by default.

The [credentialed checks on 6b60c992b](https://github.com/portava/portava.app/actions/runs/50261960904/job/155026800237) failed write-path columns, missing live columns (15 across 10 tables) and the authorization contract. The live authenticated post_media role has no INSERT columns and can update only alt_text and caption. Resolve the intended contract before changing grants.

### Independent Roam package (roadmap 388)

Integrated e2b7985b1 unchanged at 8d040e8eb. Manifest SHA-256 d7248d08cf571f6c59743e7fb135c50b272a01a1a6cd47ed360444c3472044d0. Independent shasum verification matched 160 files. The package verifier regenerated 138 identical files. The self-test passed with the locked offline dependencies and detected a planted model defect. This verifies only the evaluation tools. No product results have been collected. Commit the adapter and mapping before first execution and preserve this package as frozen input.

### Booking owners and payout recovery through db69441b7

Integrated [booking recovery](booking-recovery/README.md) at 377d9f67b and [payout receipts](rc-dispute-receipts/README.md) at 7f78cb6aa. The booking branch reports 35 local database cases across three suites. Hosted verification of those suites and both new payout suites on the combined tree remains open. Registration currently accounts for 2,541 files, with 2,508 registered and 33 existing allowlisted omissions. All 13 census freshness checks, eight acknowledgement tests and the documentation citation check passed locally.

Two additional payout cases failed before d31ff218a. A simulated worker paused during the dispatch marker write and made a provider call at the 23-hour cutoff or after a clock reversal. The worker now checks the original marker age immediately before dispatch and leaves an uncertain payout reserved for reconciliation. Both cases then made zero calls. All 218 focused payment checks passed using fake dependencies. No live provider, deployment or grant change was involved. The funding decision for an unbooked payout after dispute loss remains open.

### PostgreSQL 16 local replay at 094e99012

The first isolated runtime included vector. Migration 3982 then applied and the stale exception check stopped the run. A second clean database using the CI extension set restored 388 baseline tables and applied 799 of 802 migrations. The existing exceptions were 2490 (MAINTAIN), 2970 (missing stamp definitions) and 3982 (vector). None applied on retry. No exception file was changed.

The three bookingOwner suites, notificationCutover, rabLostDisputeReconciliation and rabPayoutReceipts passed 83/83 with no skips. The local gateway was PostgREST 16.6. Hosted CI uses 16.8. The first run required terminating the test gateway after the final notification assertion. After bounding shutdown, all 23 notification tests completed unattended in 8.1 seconds.

The tests reproduce unresolved behavior. A sign-out that never reached the server left both addresses eligible. Two successful Expo registrations left one address. Losing a provider reply after acceptance resulted in two deliveries. An old writer arriving last or a request reaching an unguarded writer after rollback can still duplicate a notice. A passing reproduction does not clear rollout.

### Interrupted deletion and reusable database recovery

Claude df58b37ca was integrated at 7b0f09d58. The package conflict was resolved by retaining the complete candidate test command and adding accountDeletionReconciliation.test.ts. All 246 focused Node tests passed. A first local database run passed the 44 interruption assertions but failed teardown. The scheduler had moved to postgres, so pg_restore could not recreate pg_cron in portava_local. Four subsequent target checks failed on missing tables.

The original checksum-verified snapshot was restored with the scheduler temporarily pointed at the isolated template and job execution disabled. The fix at 599240bd retains the disabled extension during fixture reset and clears its dumped data before restoration. With the launcher back on postgres, all 52 tests across accountDeletionInterruption, accountDeletionTargetCheck and layoverHarnessIsolation passed without skips. The hourly monitor registration survived. No shared target was checked or changed. Release of an abandoned worker claim in these tests is synthetic. Production release authority remains undecided.

At c892726c3 the notification test child accepts only local gateway and sink origins, refuses redirects and receives no inherited project credentials. All 23 notification tests passed again. The guard checker accounted for 194 files including this explicitly isolated test helper. Crosswalk integration at dfeeecb55 retained both the per-process exit records and the file inventory. All nine comparison tests passed.

## Combined checks after the six published assignments

At ff9cfd89e the erasure worker stops before another vendor send when journal rows conflict. The focused Node run passed 247 checks. On the disposable PostgreSQL 16 replay, all 83 checks in five suites passed with zero skips (48 deletion and 35 booking). The [booking evidence](booking-recovery/README.md) separates the two executable coordinators from confirmation readers. The legacy grant exercise demonstrates both the risk of leaving an ambiguous grant in place and the effect of fencing it. It does not establish which grants on the target were continuously authorized. Contract reactivation, stranded Buddy holds and queued Roam expiry remain unresolved.

At 67df2c788 the migration comparison covers eight orders including both new proposals. All nine comparison checks passed. These checks validate the comparison and preserve the reported migration failures. At 278cd716d the booking fixture worker accepts just the principal it uses. The test compiler returned to its existing 859 diagnostics with no increase to the baseline. Production typechecking passed again at c1e4c23da.

Both GitHub API runs on 6b60c992b (155023145567 and 155024088788) reported 44,801 passes, one citation failure and 11 skips each. The candidate repairs the citation references. The 11 checks in trailMixedNative, trailMixedNativeConfirmedGeneration and trailRetiredReplacement all passed against disposable PostgreSQL. At c1e4c23da their files are mandatory in the zero-skip SQL job and removed from the database-free command. Registration still covers 2,511 of 2,544 files (2,451 in the package command and 60 separately required, with 33 existing exclusions). All 188 registration, citation and census acknowledgment checks passed with zero skips. All 13 census freshness checks passed. Hosted confirmation on the combined candidate remains outstanding.

## Candidate before the next hosted run

At f71661405 the SQL runner checks TAP result lines as well as the summary. A skipped Node suite can report zero skipped tests. The regression covers top-level and nested skips. Eight recovery files are required by name. Moving notificationCutover to the PostgreSQL job leaves 2,450 package files and 61 separately required files. All 189 focused tests passed. The 859 existing test diagnostics remained within the per-file baseline.

The crosswalk follow-up 0d7dd44cb passed nine comparison tests. The generated read-only verifier returned STOP and exit 3 against a disposable clone with 382 historical receipts and no receipts for either newer history. It found 124 unexpected triggers and 12 function discrepancies. This clone exercises the refusal path and cannot establish the state of the shared database. Notification readiness follow-up 9099147d0 required removing a duplicate worker guard declaration and refreshing two census acknowledgments at 356139b4b. Guard coverage, census freshness, citation tests and test typechecking passed after integration. The erasure follow-up 5f5776165 matched ff9cfd89e by patch ID and its merge left the tree unchanged.

Hosted SQL job 155023145751 on 6b60c992b failed in the airport curation fixture when pg_restore attempted to recreate pg_cron outside its configured database. Subsequent checks saw an incomplete schema. The job ended cancelled. Its replacement must verify the retained extension fix at 599240bde. Android job 155035487317 passed six instrumentation tests and the app entry launch, then failed the bridge-to-Storage step on that older commit. Neither result qualifies the combined candidate.

### Android cancellation observation

The device artifact for job 155035487317 records five of six Storage passes. The notification cancellation reached JavaScript. After Home another 3,915,776 bytes arrived before HTTP 200 and all 4,194,304 bytes matched on retrieval. The JavaScript cancellation case observed a rejected upload and a persisted cancellation but could not confirm an interrupted incoming request within five seconds. Its old error message incorrectly asserted completion. The driver now waits for a partial request before cancellation, distinguishes complete bodies from client disconnects and allows buffered bytes to drain. A local socket exercise distinguished an interrupted 65,442-byte transfer from a complete 131,072-byte control. Mobile typechecking and import checks passed. Require the emulator result before enabling uploads.

## All seven assignment branches

The capture fence at 8dda17b4c and the drain and rollback procedure at 2fdb84388 are integrated. Booking follow-up 7e8a2b4ad adds a third executable owner, the assisted-offer ticket release, to the original Roam and Buddy inventory. The new suite is mandatory. The registered inventory is now 2,512 of 2,545 files, with 33 existing exclusions. All 130 registration and census tests passed. A separate run of the capability registry, document citations and event reads passed 340 tests with no skips.

On fresh PostgreSQL 16, 800 migrations applied with the three previously recorded replay exceptions. Both I7 cases passed. Withdrawing before a capture claim prevented collection. A worker stalled after claiming could still collect the synthetic USD 12.00, but the payer was never told the payment had been withdrawn. I8 preserved the successful booking and its receipt when the other owner failed. On mobile, 7cf49db14 distinguishes a successful privacy withdrawal from a pending charge. All 41 review component tests and mobile typechecking passed.

Before d2a0049f1, removing the required payment owner made preflight print STOP and then ready with exit 0. The repaired check exits 3. The installation rehearsal refused the missing owner and missing service execution grant, accepted the repaired state, refused a second installation and a second rollback, and allowed reinstallation. Only the retained timestamp column and comment survived the schema round trip. No target deployment, live settlement, or dispatcher drain was performed.

### Booking recovery and charge retries

At 0235c362f, all 55 booking owner cases passed without skips against the PostgreSQL 16 release replay through 4385. They cover 20 Roam cases, 18 Buddy cases, 12 assisted releases and five legacy grant cases. See [booking recovery](booking-recovery/README.md#decisions) for behaviors these tests deliberately preserve.

Three synthetic cases exposed new attempts after contradictory payment records or confirmation while another capture was visible. At 17bb5c3d4, all 198 cases passed with `node --import tsx/esm --test src/test/rentBuddyPaymentSlice.test.ts` in the API package. Production typechecking passed and test diagnostics stayed at the baseline of 859 across 112 files. Direct database writes and a capture arriving after the read still require separate treatment.

All 14 refund and payout races passed on the same schema at a1327fca5 with `node --import tsx/esm --test src/test/db/rabRefundPayoutClaims.db.test.ts`. Repeating a settled full refund returned the original successful receipt with a replay marker and made no further request to the synthetic processor. The 68 interruption and withdrawal cases also passed with no skips, including the negative controls without 4385.

### Recovery after interruption and migration checks

The PostgreSQL 16 shard 4 run started at 057a79e07 on the chain before 4385. Its 44 initial and 626 remaining tests passed with no skips. A shell script changed during execution, causing a command error and a repeat of the 626 tests. Only one run of those cases is counted here. This result does not qualify the final migration chain.

At 28d5ca9c7 an interrupted airport test left its disposable database under a snapshot recovery marker. The next run refused to overwrite it. The existing lease restored the original dump after checking its checksum and cluster identity. With that state restored, running `node --import tsx/esm --test --test-concurrency=1 src/test/db/{airportCurationWorkflow,notificationCutover}.db.test.ts` from the API package passed all 44 tests without skips. The notification rollback case still reproduces duplicate delivery when new requests can arrive after the drain check.

The verifier regenerated from local release, PR 827 and shared CI snapshots matched the committed SQL byte for byte. The earlier verifier reported 4385 as unknown even though the replay completed. The replay now rejects that mismatch. All 11 tests in `node --test docs/qualification/migration-crosswalk-dec18/*.test.mjs` passed. The planner checked five ledger states. On the shared CI fixture, omitting 4383 left 65 of 66 pending files and removed the four conflicting grants from the plan. This was a simulation. No override was installed.

### Dispute receipts and recovery through 4385

The merge at 33b3b78be included Claude's payout settlement and dispute changes through a94001f9f. The focused API and documentation run passed 446 tests. The API type check passed. The test type check matched the existing 859 diagnostics in 112 files, including after the paid-day fixture correction.

All 106 database cases passed on a clean PostgreSQL 16 release replay through 4385. On a populated PostgreSQL 16 replay, 105 of 106 database tests passed on the first attempt. E4 read an unrelated payout from an earlier plan. At 1f0ff93d5 it follows the payout it created and checks that all unrelated payouts stay unchanged. All 11 paid-day cases then passed on the populated replay. The shared CI rehearsal with the revised 4344 and 4347 rollback scripts reproduced the committed rollback CSV exactly. All 58 available scripts ran. Eight were absent and 268 catalog differences remained. Only the backup restore matched all 25,505 facts, 35 populated tables and 1,072 receipts.

Keep the receipt proposal out of deployed migrations. Actual provider reconciliation, dispatcher drain, target recovery and the choice of payout clock across release lines remain open.

### Resolve-payout and booking recovery

The release now includes migration 4386 and the [operator command](../../artifacts/api-server/src/scripts/resolve-payout.md). Deploy the migration and verify its receipt before switching workers. Keep earlier payout workers drained. The command records an administrator's verified outcome. It does not contact the payment provider or send funds.

The isolated PostgreSQL 16.15 run through 4386 passed all 110 cases across ten payment files. The migration rolled back to the original catalog and reapplication restored the upgraded catalog. A second pass on the updated fixture and booking recovery merge passed 69 cases, including the nine repeated dispute checks. The first 60 booking recovery cases also passed independently through 4385. These counts overlap.

At 29d37d3ed all 423 focused API, capability, and documentation tests passed. Seven cases run the actual command as a child process against a local HTTP server. They cover paid and failed decisions, exact retries, opposite outcomes, simultaneous administrators, interrupted release, invalid arguments, missing configuration, mismatched confirmations, non-admin refusal and the boundary from one millisecond early to exactly 23 hours. The four payout fields and two new RPCs require a matching 4386 receipt. No real provider or remote ledger was used.

At fd957e6ee the same focused suite passed 425 cases. Nine invoke the executable. The additional cases confirm that a redirect or a lost response leads to one request and an unconfirmed result, and that a second administrator cannot replace the original provider reference. The API production type check, census freshness, documentation citations, 10 fare component tests and 11 migration crosswalk tests passed locally.

The [temporary payout pause](migration-crosswalk-dec18/payout-pause.sql) was rehearsed twice in one transaction on each of four disposable mixed databases through 4386. Both dispatch paths stopped, an existing receipt could settle, and the original first claim worked after removing the pause. Each transaction rolled back. No pause is installed on a shared database. D3 still requires a single sender and draining previous workers.

### Booking recovery follow-up

At 5ca0c1d07 the PostgreSQL 16 replay through 4386 passed all 45 Buddy and Roam cases. The mounted confirmation route attempted one push to a synthetic device. The test process stopped it before it left the machine. Only one retry was queued after replays. The Roam tests also reproduce two harms. Removing a block lets pending dispatch use earlier consent. An approved guest who revokes consent can remain committed and blocked from another outing.

[Decisions 6 and 7](booking-recovery/README.md#decisions) were recorded at e311aad94. When the new owner code lands, replace those two regression expectations with the required outcomes. Verify withdrawal during a block, permanent cancellation of unused permission, immediate guest release, a bounded hold on remaining places, and notices to both host and booker. The hold duration is undecided.

### Certification after a release apply through 4386

The PostgreSQL 16.15 replay reproduced nine failures in eight release migrations. Eight untagged input checks expected the earlier function, index or account deletion protocol. The remaining check expected the 4323 coordinator after later rewrites. The applier still runs the original SQL. Stage 4 now checks the committed objects only for the eight exact file digests, selects the Roam version and deletion protocol from applied filenames, and reports each replacement. A different file runs its original assertions. The mixed-history permission decision for 4383 is unchanged.

| Disposable database | Files in last apply | Last apply, passed / checked | Failed checks across the whole ledger using the release list |
| --- | ---: | ---: | ---: |
| Release | 185 | 29 / 29 | 21 of 867 |
| PR 827 first | 185 | 29 / 29 | 28 of 870 |
| Merged order | 183 | 28 / 28 | 28 of 870 |
| Shared CI simulation | 67 | 29 / 29 | 28 of 870 |

All 318 planner tests and 53 database amendment tests passed. The database tests require each new check to reject a deliberately changed permission, function definition, trigger or index and pass again after transaction rollback. These results concern stage 4 on local replays. They do not establish that the full certification pipeline, hosted target or PostgreSQL 17 passed.

## Closing record for the other branches and the retired deletion files, December 27

This records the branch check as far as it went. It compares the branches with `4a54dcdce`. GitHub's branches are those of the last fetch, on December 26. Nothing was merged or deleted for it. Branches made later that day are listed below, and people were still working on some of them.

- 640 tips were not part of this tree. 140 of them have no change of their own, and 99 lie wholly inside another branch.
- Each of the other 401 has one decision with a reason: 369 have nothing to join, one small repair was taken over (`claude/fix-client-photo-counts`), and 31 stay as they are because they hold work that is not here.
- Most decisions rest on a comparison of lines and names. No tests were run on those branches. A repair written in other words can look different and still be equal, so each reason says how the branch was checked.

What the 32 hold, in short:

| Work that is not in this tree | What comes next |
| --- | --- |
| Lanes of the present verification | Joined by it |
| Speed work, translations | A pull request of its own for each |
| [Pull request 827](https://github.com/portava/portava.app/pull/827): its migrations are here, its routes and screens for host tours and shared host trips are not | Decide them in that pull request |
| Beta and staging lines | They belong to those servers and are not joined |
| Rules for more countries, taking over a trip or event after its organizer deleted the account, drawings for city stamps, a city guide | The owner chooses |
| `claude/highlights-truncation-20260906`: a list of the Highlights that ran out, and posting one again. The owner decided on September 6 that an expired Highlight goes into an archive where its owner sees it and can post it again, for any length or for good. Highlights without an end are in this tree, and so are the same rules for Stories. A Highlight that ran out is shown to nobody, not even its owner: `/highlights/archived` lists only those that were archived by hand, and restoring one does not give it more time. A Story that is saved as a Highlight still ends after 24 hours, and nobody asks for how long. A later note in `routes/storyArchive.ts` says that the owner chose to keep the archive by hand instead | The owner says which of the two decisions holds. Until then keep the branch |
| Migration 4409 for declined Buddy bookings, and the papers on a changed booking | A review before permanent deletion or those changes are switched on |
| `claude/sensing-completion-20260925` | Not judged. Its later Discovery rounds need somebody who knows that area |
| A designer's PDF, a few October features and checking tools | Kept. Not needed for a release |

Of the nine commits chosen for joining on December 27, eight are in this tree. The ninth, `2cc45237d`, holds review notes for four census lists. It is not joined, and three of the files that it names have changed since.

**Branches made on December 27 after that comparison.** They were compared with `f43126cc1` between 11:11 and 11:30 in the morning. Only the test repair in the second row was joined.

| Branch | What it holds beyond `f43126cc1` |
| --- | --- |
| `codex/first-tap-protect-area-20261227`, `codex/combined-map-final-20261227` | Nothing. |
| `codex/combined-join-map-20261227`, `codex/review-layover-flag-20261227`, `codex/combined-closure-20261227`, `codex/combined-checks-20261227`, `codex/combined-1104-20261227` | Nothing but two lines of a map test that this tree writes in another way. |
| `codex/trip-restart-order-20261227` at `9aa4c4780` | The same two lines, and a repair of one database test about leaving a trip (`234a133bc`). That repair is in this tree. |
| `codex/rumazi-stamp-atlas-20261227`, `codex/rumazi-stamp-sync-20261227` | Drawings for city stamps, and saving them with the account. The second brings migration 4463. See the next row. |
| `codex/stamps-main-20261227`, read again at `8b5a72221` | The same subject prepared for main: 128 files on top of main, with changed award, sharing and Passport code, and migrations 4463 and 4464. 88 of these files are changed in this tree too. It records both migrations as applied to production, so whether this tree takes them over is no longer a choice: see [below](#migrations-4463-and-4464). The owner chooses only when its code and drawings come in. |
| `codex/stamps-local-production-snapshot-20261227` at `7bad28b03` (only on this computer) | A list of the production schema made after 4463, and the two registers that go with it. See [below](#migrations-4463-and-4464). |
| `codex/beta-combined-final-20261227` at `0426c201c` | Nothing. Its repair of the map test imports is in this tree. Compared with `eb05f581e`, it writes three lines of a map test in another way. |
| `codex/combined-guard-final-20261227` at `19b453035` | Nothing. The same three lines. Two more repairs are here in other words: the chat rows written with their columns named, and `event_menu_private_hides` in the list of schema that is not applied yet. |
| `codex/combined-mobile-cutoff-20261227` at `355089abd` | Nothing. The same three lines. |
| `codex/render-free-staging` at `86818985c` | Four newer commits for the public launch page. They belong to that site. |
| The lanes of this verification | Joined by it, one after the other. |

**Migrations 4365 and 4366.** They came from `7aa86c8fd` and `2e738c338` and were withdrawn. This tree has neither file, and the [shared CI ledger](ci-ledger-dec18.md) listed neither. Do not restore them.

### Migrations 4463 and 4464

The branch `codex/stamps-main-20261227` records in its `docs/migrations.md` that both are applied to production, on December 27: `4463_passport_stamp_styles` at 16:13:36 UTC (version `20261227161336`) and `4464_stamp_print_editions` at 17:05:21 UTC (version `20261227170521`). It also says that the shared CI database has neither. A read of the receipts on December 28 confirmed both.

**This tree lacks both.** They are not in its migration chain, and its target checks end at 4462. [verify-target.sql](migration-crosswalk-dec18/verify-target.sql) stops for a receipt that names a file of neither tree, so it stops where they are installed.

**What they do.** 4463 adds the table `passport_stamp_styles`, one design for each awarded stamp, and the function `save_passport_stamp_style(uuid,uuid,jsonb,integer)`. Only the server may use them. 4464 replaces one check of that table, `stamp_style_shape`, so that a design can say more. Both can run twice. In a small local database 4463, 4464, 4463 and 4464 one after the other left the same rules, rights and row.

**What they share with 4426 to 4462.** Nothing. None of those files names `user_stamps`, `passport_stamp_styles` or the function, and none gives or takes rights on all tables at once. So 4463 and 4464 may stay after 4462, also where they were applied first. Older files of this tree do touch `user_stamps`: 4381 (a stamp that is held only once), 4399 (no rights for the app's own key) and 4420 (what a deletion does to it). They do not collide. The new table is closed to the app's key, and its rows go with the stamp.

**To take over before a promotion:**

1. Both files unchanged and under the same names, `4463_passport_stamp_styles.sql` (SHA-256 `ab597571c7c6…`) and `4464_stamp_print_editions.sql` (`471610fd0ba7…`), in this order after 4462. The branch has no rollback script for them. It says to take back the server and the app, and to keep the table. Decide if that is enough.
2. Their two sections of `docs/migrations.md`. The branch names them in the ledger of Supabase as `passport_stamp_styles_4463` and `stamp_print_editions_4464`. The applier here reads `public.schema_migration_ledger` by file name. Look there first. Without these rows it offers both again, which changes nothing.
3. The test `stampStyles.pglite.test.ts`, its place in the test list of `package.json`, and the server file it reads, `services/passport/stampStyles.ts`.
4. The target checks made again through 4464: `verify-target.sql`, `verify-target-catalog.sql`, `verifier-evidence.mjs` and the [reference output](migration-crosswalk-dec18/target-check-reference.md).
5. The lists of what happens to a table when an account is deleted, `deletionGraph.snapshot.json` and `tableFates.snapshot.json`, with the new table.
6. The register of what production has (`production-applied-migrations.json`) and the list of its schema. The local branch above has both for 4463, but not for 4464. A new reading is needed.

**That list of the schema shows more.** By name it has the tables and functions of 4034 to 4043 and of 4200 to 4391. The receipts say the same, while the register in this tree still ends earlier and has to be renewed. It also has those of a draft of 4395 of December 19, and not those of the file in this tree. The present 4395 refuses to install over that draft: see the [hold on shared payments](rc-capture-withdrawal/DRAIN.md#release-hold-for-shared-payments-22-december). Equal names do not prove equal text, so compare the receipts and the definitions on the target again right before a run.

### What needs the real target

**Read on December 28.** The receipts of the target were compared with this tree one by one, and 4365 and 4366 are not among them. Before a release, run all of [target-check.sql](claude-erasure-reconciliation/target-check.sql) there. It only reads, and it answers `blocked` if anything of 4365 or 4366 is present. Look at the same time at deletion attempts that older code left open. Where 4455 is installed, an administrator can release an attempt 15 minutes after it began, if it had not yet reached the removal of the sign-in. It does not look at whether the attempt is still running. 4455 is not installed on any hosted target.
