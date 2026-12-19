# December 19 release integration

## Baseline and release gates

GitHub [CI](https://github.com/portava/portava.app/actions/runs/50423937625), [migration crosswalk](https://github.com/portava/portava.app/actions/runs/50423925305) and [capture and withdrawal](https://github.com/portava/portava.app/actions/runs/50423925189) passed at `24952fc8b`. Those results predate this integration.

* The [beta planning job](https://github.com/portava/portava.app/actions/runs/50437288020/job/155624989227) stopped at the ledger read with Management API 401. The beta environment owner needs to restore the management token before another dry run. This run supplies no deployment evidence.
* The [live checks](https://github.com/portava/portava.app/actions/runs/50423937620/job/155582044590) failed on eight unresolvable database calls, live columns and the authorization contract. Integrated `3dd156c5a` to make the eight calls explicit. The deletion and two static scan suites passed 72 local tests. A new hosted run must establish the live result.
* The [schema job](https://github.com/portava/portava.app/actions/runs/50423937620/job/155580971290) also failed on migration planning and schema comparison. Keep the [hold for mixed histories](ci-ledger-dec18.md#release-hold-for-4383-on-mixed-histories) in effect.

## Migration order

The disposable PostgreSQL 16.15 comparison completed through 4390 before the new order override. All three plans would remove 27 tables each. The release-first plan also proposed four extra service grants. All restored function checks matched and no generated plan was applied. The plans describe the old order only.

Integrated `4a5fbc8ec` in `b285dcd2e`. Kept the release's explicit check for the two supported Discovery page sources and the registered database test path. The new order skips 4383 and holds pending migrations on a mixed history. Local results include 63 migration-order tests, 55 crosswalk tests and 355 ledger and certification tests. The new order still requires full replay.

## Discovery mobile

[Claude's eight cache fixes](rc-discovery-cache-revocation/README.md) are integrated at `612e3093c`. The mounted selection passed 152 tests and four Node test files passed 49. A separate simultaneous-removal test reproduced the return of the first removed person's post offline. The Wall now serializes cache reads, writes and removals. All 40 focused Wall tests passed, overlapping the earlier selection. Mobile type checks passed at the existing test baseline. Unobserved changes on another device and physical-device testing remain outside these results.

## Roam and Buddy safety

The [Roam change through 4391](roam-withdrawal-hold/README.md) merged at `719ee0b8b`. Six mobile suites passed 141 tests. The API selection passed 579 tests and the ordering suite passed 63. The owner questions on the ten-minute hold, in-app notification and trip removal remain open. None of these local results certify a target database.

At `164a924d9`, Buddy report privacy and the administrator alert queue joined Roam. Kept both branches' package tests and all 42 mandatory database suites, including three Buddy safety suites. The database runner changed only the required file list. The registration gate and the route registry passed. The safety and moderation selection passed 415 API tests and 173 mobile tests. These counts overlap earlier runs. The database suites still need execution on the integrated chain.

## Trail cancellation and shared fares

Integrated the [Trail payment decisions](rc-capture-withdrawal/README.md#decisions) at `7cd1196e3`. The branch had passed [capture and withdrawal](https://github.com/portava/portava.app/actions/runs/50445046843) and [CI](https://github.com/portava/portava.app/actions/runs/50445046833) before integration. The merged route registry retains the payment and safety screens, and capability tests now require the 4391 and 4395 contracts. The mobile selection passed 187 component and 28 Node tests. The [drain and rollback procedure](rc-capture-withdrawal/DRAIN.md) applies before any deployment. The test processor cannot certify actual payment cancellations, delayed webhooks or release of real holds.

## Trip invite rollout

**First installation cancels existing invite links.** The [4396 migration](../../artifacts/api-server/src/migrations/4396_trip_invite_access.sql) moves link access to the API. Hosts will need to issue replacements. The [rollback](../../db/rollback/2026-12-18-4396-trip-invite-access-rollback.sql) removes the migration receipt only. It leaves old links cancelled and keeps direct access closed. No hosted migration was applied during integration.

The original [invite branch CI](https://github.com/portava/portava.app/actions/runs/50444517236) predates the merge. The combined client passed 11 session tests and 10 result-mapping tests. Verify the combined database and HTTP suites before rollout.

## Media, booking chats and notifications

* The Trail selection begun at `7cd1196e3` finished with 1,000 passes and no skips. It was running during subsequent merges. Repeat on the exact release commit in CI.
* Media ownership at `04e9dded0` passed 559 focused API tests. Integration retained the Buddy safety filters and Roam withdrawal retry. The build uses the shared client for exact file references.
* Booking chat at `208eed9ed` passed 740 API and 43 mobile tests, including overlapping safety and ownership checks. The required runner now includes the 43rd database suite for simultaneous opens, retries and inbox delivery. On chat creation failure a booking still succeeds and either participant can open the chat later. The original milestones and booking card are not replayed in that case.
* The [notification rollout](rc-notification-cutover/README.md) requires 4400 before the upgraded server. Drain old workers and reconcile unresolved starts before rollback. Worker-only mode is built but has not been started against any hosted database. The local process test holds a loopback response open across SIGTERM and then checks for a clean drain. A separate regression confirms a safety event filed under Admin still raises an alarm on an unexpected device-read exception. All 628 focused notification and related API tests passed after the fixes. The API production build emitted the worker entry point. Actual provider delivery and device receipt remain unverified.

### Chat revision and worker recovery

* At `fc55c9b02`, 635 targeted API tests passed with zero skips, including both production schema scans, admin privacy, worker recovery, chat capabilities and required test registration. The API build passed. These tests use loopback settings and do not prove hosted database behavior.
* The 4405 contract now pins the revised SQL from `283118df1`. The database suite covers older servers trying to create duplicate chats and membership restoration after leaving. The notification suite now tests progress past 25 withheld rows. Only its worker creates the local client, so the parent suite no longer requires a guard exemption.
* Earlier [schema checks](https://github.com/portava/portava.app/actions/runs/50452333573/job/155673423787) held migrations on shared CI. [API checks](https://github.com/portava/portava.app/actions/runs/50452333573/job/155673731385) reported column and auth contract drift as well as the Trust and Buddy references addressed locally. Hosted verification and migration reconciliation remain open.

* At `b406ff13b` production type checking passed and API test diagnostics matched the baseline of 852 across 111 files. [Hosted CI](https://github.com/portava/portava.app/actions/runs/50472510675) was queued when the next batch began.
* At `9b250ae3c` notification lifetimes, provider alarms and Need Help status handling passed 551 targeted API tests and 62 mobile component tests. The trip invitation fixture now waits for the child process output streams to close. Hosted SQL and end-to-end delivery remain unverified.

### Buddy payment outcomes

* Integrated `091db1706` alongside Trail payments and safety alerts. The API mounts the traveller refund routes and the mobile registry includes the refund form. Cancellation recovery and explicit refund requests both have required database suites.
* At `24aff614c` the focused API run passed 598 tests without skips. At `83972d0c6` the booking, rescue and refund mobile tests passed 81 cases. The route check covered 270 screens and nine layouts. Registration and guard coverage passed. The reviewed SQL runner differs only in the two added suite names (45 total). The serial discovery and TAP skip checks remain intact.
* Pending evidence includes actual SQL execution, recovery after interruption and simultaneous payment confirmation on the integrated release. No hosted payment operation was attempted.

### Revised safety alerts and account standing

* Integrated the amendment from `47f4c480a` to `179bcc4d8` at `317a39fc1`. Retained the media checks and the booking-chat procedure in the safety-exit fixture. Administrator reads now check active account standing. The SQL fixtures include claims by competing administrators, reports arriving during a read, and confidential safety exits.
* The focused run passed 653 API tests with zero skips and 133 mobile component tests. The two SQL suites still require the hosted run. The documentation checks now point to the current host-alert and stamp-browse code.

### Account deletion and verification

* Combined `15ff1d38e` and `60bc5ee63` at `60c26815d`. The Trust service decides whether an event is referenced. A failed read still stops the deletion. The release retains migration numbers 4397 and 4402, including the hold for either party to an agreed or active Buddy booking. Deployment requires the 4402 receipt.
* The deletion and schema selection passed 658 tests. One offline PostgreSQL media cleanup test skipped. The follow-up verification, maintenance, schema and Buddy selection passed 455 tests without skips. The selections overlap. The API build and production type check passed and test type checking met its existing baseline.
* Duplicate verification attempts no longer expose a mismatched hosted link. Real verification retention waits for provider confirmation and checks the database record again. Tests used fake providers. See [outstanding deletion conditions](claude-erasure-reconciliation/README.md#not-closed-and-needed-before-deletion-is-on) and [provider reconciliation](claude-erasure-reconciliation/README.md#open-defects-outside-the-deletion). Keep deletion disabled pending target checks and owner decisions. No target migration or provider erasure was performed.

### Hosted failures and shared fares

* The [older API job](https://github.com/portava/portava.app/actions/runs/50452333649/job/155673313989) failed 25 cases across eight files. Rerunning those files at `b3577b0f6` left four failures. The ordered lookup fixture and reviewed inbox subscription in `f8a23287e` brought the rerun to 279 passed, zero skipped. This is a focused rerun, not the full 45,101-test job.
* At `f8d130fb9`, both new expiry cases failed on the prior implementation and passed with the fix. All 90 related mobile tests passed. The host alert correction at `90c4dcc09` passed 63 mobile tests, production type checking and the test baseline check. Physical backgrounding, resume and native focus remain unverified.
* The [earlier crosswalk](https://github.com/portava/portava.app/actions/runs/50472510691/job/155736573131) reported stale verifier and rollback evidence. The 4397 and 4402 rollback files are now under the directory the sparse rehearsal checks out. Both match the previous SQL byte for byte. No target was changed. Regenerate evidence only from the new combined replay.
* Integrated `874efd644` at `1eda614c8`. The 4395 checksum now matches the revised shared fare rules. The API selection passed 805 tests with three skips and the two mobile suites passed 119 tests. All three skipped races subsequently passed with private PostgreSQL 17 clusters. The previously skipped media cleanup case passed with PGlite 0.2.17. These isolated checks do not establish the full 4395 payment and rollback behavior. Check for older 4395 receipts before rollout. Keep deployment on hold until the hosted suites and migration history are reconciled.

### Client access, session endings, migration planning and the notification worker

The release through `a47eb7ca9` includes Claude's commits `614e1648a`, `18834f0b1`, `5edf79dce` and `de2725b17`. Migration 4399 limits client access. Migration 4406 delays ordinary and safety ending notices alike and keeps confidential holds out of payouts. Booking chat parity still uses the 4405 opener. The migration hold remains in place. No worker cutover or database deployment was performed.

What people notice after 4399, to be read before it is installed (the app and the API must be of the same release):

* A visitor to somebody else's public trip sees what the host shows visitors, through the API. The app says that a trip is private only when it is, and that it could not be loaded when that is so.
* A crew member in a block with the host, whichever of the two made it, gets "Trip not found", although they are still on the trip. Before, the app read the trip directly and they kept the page. Whether they should keep it is an open question for the owner. Their own Safe Return timer and the missed check-in question stay on that page, and work without the trip.
* An event share link stops working when the person who made it is no longer the host or a co-host. Nobody is told; somebody who runs the event has to make a new one.
* An event invitation gives a seat only with the record the invite route writes. An older one without it has to be sent again. Seats already taken stay.
* A circle membership without an accepted invitation no longer gives the owner that person's position, availability, messages or place in the circle chat. Removing a member now ends their invitation too, so they have to accept a new one to come back.
* A banned or suspended account neither adds nor removes files.
* An older app that reads other tables directly gets a refusal there.

* The [distress timeout failure](https://github.com/portava/portava.app/actions/runs/50474689011/job/155743865484) recorded 1,501 ms after a 1,500 ms lookup timeout. The implementation measures elapsed time with a monotonic clock and charges at least the requested timeout when that timer wins. The focused Buddy run passed 813 tests, including early and late timers and an immediate answer. The database suite still needs hosted confirmation.
* The [layover comparison](https://github.com/portava/portava.app/actions/runs/50474684421/job/155743841529) used a new departure for every question. The test now holds time and departure constant and compares the entire response. All 67 tests in that file passed.
* Local checks passed for the migration planner and bootstrap (163), crosswalk units (56), and worker, retry and census format (216). The combined API built and the test type check returned to 852 diagnostics in 111 files without increasing its baseline. These runs cover different integration points and overlap.
* The [earlier crosswalk](https://github.com/portava/portava.app/actions/runs/50474684428), [native account media setup](https://github.com/portava/portava.app/actions/runs/50474684421/job/155743841576) and [live target checks](https://github.com/portava/portava.app/actions/runs/50474689049) remain unverified on the combined release. Local target guards refused live suites. Require fresh hosted evidence before sign-off.

### Shared fares and historical client permissions

The [run on cd57ccb81](https://github.com/portava/portava.app/actions/runs/50482096256) failed the documentation check in both the API suite and the static job. The affected layover and stamp references now resolve. The generated messaging inventory now matches the delayed session notice implementation.

Three disposable database fixtures now restore the client permissions needed for historical assertions. They cover post edits during account deletion, message visibility across membership gaps and the 3873 snapshot rollback. The deployed permissions are unchanged. The hosted rerun must confirm the results. Delayed Buddy chat archiving and orphaned notice rows remain separate failures.

The merge at `39d3b8b3c` includes the owner's two fare decisions from `4da7523e4`. Every share must be held before charging. A replacement activity payment waits for resolution of the original, including a full refund if captured. The 4395 checksum matched the migration. The focused API selection passed 725 tests and the two mobile suites passed 134 tests. The database orders still require hosted verification.

The [previous replay](https://github.com/portava/portava.app/actions/runs/50481827125) restored both backups exactly. SQL rollback alone left 1,532 catalog differences on PostgreSQL 16 and 1,530 on 17. Those counts predate the new 4395. Keep the release hold until fresh replay, verification and target review are complete.

### Safe Return and test isolation after 4406

Both [push](https://github.com/portava/portava.app/actions/runs/50487008013) and [pull request](https://github.com/portava/portava.app/actions/runs/50487012047) runs on `2c5d3a9ae` passed the API suite and database shard 1. Shard 2 failed the booking chat assertion. Shard 3 was cancelled after 40 minutes in both runs, so the database job now allows 55 minutes. Shard 4 found orphaned delayed notices. The pull request run also reported an unconfirmed retention copy in the postcard suite. The [capture and withdrawal run](https://github.com/portava/portava.app/actions/runs/50487008055) passed.

The two Buddy safety fixtures now remove their own delayed notices before deleting bookings with cascading deletes disabled. Running both teardown sequences against the 4406 table in an isolated PostgreSQL 17 cluster left two orphans before the fix and zero afterward in each case. Each preserved the unrelated notice. Only the hosted run can verify all suites together.

The client access merge `256c38751` includes Safe Return without trip access. Local checks passed 268 server tests, 15 mobile tests and 7 provider release checks. Production type checking passed and test types stayed at the prior baseline.
