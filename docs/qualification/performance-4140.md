# Rumazi journey performance · December 12, 2026

Candidate branch `codex/rumazi-roam-upgrade`, base commit `51ce65ff222e3963dd30db98a09e2a279d439373`. The measurements include the in-progress checkout. The evidence directory contains hashes of the measured files in `candidate-performance-files.json`, the inputs, repeatable drivers, raw samples and test output. [Local evidence](/Users/areyouok/build/rumazi-local-qualification-4082/performance-4140)

## Measured changes

| Journey and workload | Before | After | Method |
| --- | ---: | ---: | --- |
| Trail detail, 64 routes in distinct trips, 32 visible | 99 reads | 5 reads | Real visibility resolver, identical fixtures and ordered output. One membership batch and one legacy ownership batch replace 96 reads. |
| Same Trail fixture, elapsed p50 / p95 | 68.69 / 69.76 ms | 22.92 / 23.89 ms | 15 samples per version, local gateway fixture, eight concurrent slots with 4 ms latency per read. |
| Discovery, 24 simultaneous badge lookups against 512 bookmark entries | 24 storage reads, 653,016 bytes decoded | 1 storage read, 27,209 bytes decoded | Real bookmark owner with local storage double. All lists receive their own result sets. The next refresh reads storage again. |
| Same badge fixture, elapsed p50 / p95 | 2.54 / 2.72 ms | 0.16 / 0.21 ms | Local JavaScript timing. |
| Buddy search, first 10 results | 10 initial rows, 10 avatar sources | 8 initial rows, 6 avatar sources | Local React Native renderer. The first four avatars have high priority. Scrolling exposes the visible range and a two-row buffer. |
| Same Buddy fixture, screen-render p50 | 9.16 ms | 9.24 ms | Seven warmed samples per version. The measurable benefit was fewer initial image loads offered to the renderer. |
| Membership and owner lookup, equivalent SQL-only predicates | 0.267 ms p50 | 0.076 ms p50 | 30 samples per version inside local PostgreSQL. Each run verifies the same eligible set. This excludes application and network time. |

Existing PostgreSQL indexes served both measured queries on 4,096 seeded trips and 96 users. The fixture planner selected `trip_members_user_role_idx` for membership and combined `idx_trips_owner` with `trips_pkey` for the ownership fallback. The two representative execution plans completed in 0.024 and 0.054 ms. The fixture transaction rolled back. No additional index or deployment migration was justified. [SQL and plans](/Users/areyouok/build/rumazi-local-qualification-4082/performance-4140/populated-plan-final.log)

## Six journey measurements

Each figure is the median of seven local component samples after one warm-up. The elapsed time includes React test scheduling and the stated interaction. These fixtures use acknowledged or refused owner responses. Device paint, on-wire latency and production percentiles require a separate capture.

| Journey | Measured stop condition | Current p50 | Owner calls counted |
| --- | --- | ---: | --- |
| Discovery | First results list visible before refresh | 2.34 ms | 1 search |
| Buddy search | First profile can open checkout | 14.14 ms | 1 search |
| Trail details | Title visible while three independent sections are pending | 2.47 ms | See the separate 64-route experiment |
| Trips | Screen mounted and readiness requested | 32.71 ms | 1 readiness read |
| Booking | Form filled, submitted and owner refusal visible | 201.41 ms | 1 create attempt |
| Payer approval | Review opened, decision submitted, conflict reconciled to current terms | 30.79 ms | 4 calls including 1 write |

The six original journey suites also ran before and after the changes. Their total suite durations include setup and assertions. Compare the paired workloads in the first table for improvement. [Raw screen samples](/Users/areyouok/build/rumazi-local-qualification-4082/performance-4140/local-screen-samples.ndjson) · [Screen measurement driver](/Users/areyouok/build/rumazi-local-qualification-4082/performance-4140/profile-local-screens.py)

## Implementation and verification

- Trail details reuse the existing authorization rules. The bounded lookup deduplicates trip IDs, verifies row counts and permits the legacy-owner lookup only for a confirmed absent membership row. A 66-trip regression withholds the incomplete batch and still serves the complete batch. The local PostgreSQL tests exercise revocation, bans and failed reads. [22 fixture checks](/Users/areyouok/build/rumazi-local-qualification-4082/performance-4140/trail-batch-regression.log) · [8 database checks](/Users/areyouok/build/rumazi-local-qualification-4082/performance-4140/after-db-privacy.log)
- Discovery stamps and bookmarks respond immediately. An unconfirmed write rolls back and rereads the saved state. Duplicate taps share the pending action. The ranking outcome follows acknowledgement. Agenda draft edits appear immediately, survive a lost acknowledgement and use the refreshed revision for an explicit retry. The accepted agenda stays under server control. [Mobile checks](/Users/areyouok/build/rumazi-local-qualification-4082/performance-4140/mobile-with-teardown.log) · [Bookmark checks](/Users/areyouok/build/rumazi-local-qualification-4082/performance-4140/badge-regression.log)
- Discovery pages have a versioned filter and location key, audience invalidation, four-minute maximum age and 64-entry limit. Open-now lookups and no-store/no-cache responses bypass reuse. Cached cards omit live open status and review aggregates. Changes of viewer, consent or audience invalidate scoped entries. Private media signing checks the audience before cache use, drops late answers, honors short expiry and withholds a denied image from the offline fallback. Buddy search uses the existing signer for density-sized avatar thumbnails. [Service checks](/Users/areyouok/build/rumazi-local-qualification-4082/performance-4140/service-tests-final.log)
- Booking and payer approval retain their existing owners and server acknowledgement. The local suite covers changed terms, denied bookings, conflicts, receipt recovery and shadow ranking. No live financial transaction was issued. [Booking, payment and ranking checks](/Users/areyouok/build/rumazi-local-qualification-4082/performance-4140/booking-payer-ranking.log)
- All 335 assertions across 50 affected mobile suites passed. The open-handle check identified three animation timers left running by a manually mounted image fixture. The fixture now unmounts its renderers. The full rerun exited cleanly with open-handle detection enabled. Production TypeScript passed and the test type checker matched its existing 144-diagnostic baseline. The offline release JavaScript export completed. [Test type result](/Users/areyouok/build/rumazi-local-qualification-4082/performance-4140/test-types-confirmed.log) · [iOS bundle result](/Users/areyouok/build/rumazi-local-qualification-4082/performance-4140/ios-export-final.log)

## December 16 private place images

At `e713fadda` the [matched 520-row runs](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/image-performance-review/README.md) reproduced the lab counts across seven before and after trials with 185 identical impression IDs. Modeled transfer including cancellations fell from 55.40 to 54.22 MB cold and 51.81 to 44.00 MB warm. The release-device check must include warm scrolling because unrendered samples increased from 735 to 807. Check small image dimensions and native memory on the same device. The [frozen replay](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/image-performance-review/frozen-image.log) matched all four groups.

## Physical measurements

The first signed beta installed successfully but closed when the owner launched it. The iPhone crash report identified the debug Hermes engine paired with release React Native. A cached build marker had caused Xcode to skip replacing Hermes. After rebuilding, the arm64 UUIDs of all three packaged frameworks matched their release archives. The new packaging check reproduced and rejected the mixed build.

The repaired update installed as Portava 1.0.1 (7). On the owner's next launch, iOS showed the same app process for 22.8 seconds and reported no fresh Portava crash. Navigation, first-screen render latency, transferred image bytes, fast scrolling, memory and frame times still await a physical performance trace. [Repaired device receipt](/Users/areyouok/build/rumazi-local-qualification-4082/performance-4140/startup-repair/iphone-update-receipt.json)

## December 17 matched screen comparison

Local app base `8aff52536`, integration `f104e165a`. [Evidence and replay instructions](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trips-clock-performance/README.md) · [Measured samples](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trips-clock-performance/screen-summary.csv) · [Delayed reply checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trips-clock-performance/clock-confirmed.log).

The two app exports differ only in Trips time rendering and the existing itinerary zone formatter. Each cell is median / p95 elapsed milliseconds in the local renderer. The six screens used 40 measured samples per version over four rounds with the run order reversed each round. Separate processes measured 112 payer and 44 booking samples per version. The trials used synthetic replies and the same 20-second test limit. Background load varied.

| Journey | Before | Reusing zone rules |
| --- | ---: | ---: |
| Discovery | 5.71 / 14.27 | 4.97 / 8.35 |
| Buddy search | 15.86 / 21.43 | 14.92 / 21.91 |
| Trail details | 5.05 / 8.56 | 4.36 / 9.36 |
| Trips | 57.70 / 124.91 | 60.06 / 123.61 |
| Booking refusal | 51.29 / 122.66 | 61.33 / 115.97 |
| Payer conflict reconciliation | 28.20 / 40.36 | 26.69 / 40.49 |
| Isolated payer conflict | 29.29 / 41.64 | 27.35 / 40.24 |
| Isolated booking refusal | 62.63 / 125.00 | 62.13 / 131.59 |

Payer reconciliation improved in all four mixed rounds and three isolated rounds. The same four owner calls included one decision and the authoritative reread. A warm payer interaction constructed one formatter, down from 33. The proposal identified the repeated work. The app reuses its existing map with a 32-zone limit including unavailable zones. It holds no viewer, appointment, label or payment data. No financial decision logic changed. The 8,640 recorded labels matched and the median cost of formatting one label fell from 66.20 to 7.89 microseconds.

Trips showed mixed results. Booking was slower in all four mixed rounds. Instrumentation found neither changed module loaded during the separate booking trials, where the median difference fell below 1 ms. Keep the mixed result and high tail latency open. Only the shared clock path has a demonstrated reduction in work. The benchmark does not establish full app, device or production gains.

Cold and cached Discovery reads each made one service request and three local cache reads. Page walks returned 45 unique places and 25 unique Buddy results. Six delayed booking and six payer responses per version showed no early success and exactly one write per action. The Trail service fixture served 32 of 64 in order with five reads. It does not model the block predicate. Further work includes real API and database plans, physical release scroll, transfer, frame and memory measurements, and examining the remaining cache reads before changing them.

## Trips readiness on refresh

[Local evidence and commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trips-readiness-render-dec17/README.md) cover `903004044` to `97d5d9556`, integrated at `97d58d25e`. The old flag reset made a second request after 100 ms. The existing screen and card now consume each requested refresh once, discard superseded reads and clear the withdrawn assessment. After an API failure, the header and card continue to report that readiness could not be checked. The combined local case exercised the real trip and readiness readers with synthetic table and API replies.

The isolated flag-off workload used 40 measured mounts per version. React commits fell from six to five and local owner captures from 27 to 21. Each version made one initial readiness read. Median time from reply to completion fell from 8.68 to 4.80 ms. Total median fell from 22.85 to 19.17 ms. The p95 rose from 29.89 to 46.56 ms. The four slowest updated samples were the first measured mount in each process. They remain in the comparison. The tail was also slower in a separate baseline-compiler control. Keep this regression open and measure on release devices. The earlier mixed workload used a different setup.
