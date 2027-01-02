# Paired recovery and checkout qualification

These two local candidates use the booking range reserved on December 27. They are outside the shared migration directory. Their forward and reverse SHA-256 values appear in that order in manifest.csv. The [combined December 28 rehearsal](../../migration-crosswalk-dec18/dec28-combined.md) covers 129 files and excludes both candidates.

The first candidate, 4435, combines the paired job clock, coordinator approval cycles and Roam activity notices. It installs the notices before it classifies old jobs of unknown age. It checks the original 4429 registration and claim bodies and requires a paused, isolated booking test clone.

The second candidate, 4436, combines the six existing booking and Finance proposals under one transaction. It retains evidence of a second capture for Finance to resolve. It keeps a separate decision for an authorized price change. The earlier one-capture-per-booking prototype is incompatible with this decision.

## Confirmed bookings with tax

The December 29 revision of 4436 changes the guard for an agreed price revision. Its new forward
checksum is in [manifest.csv](manifest.csv). Earlier receipts do not cover it. The new 4491 migration
updates original-price payments and Trail departure checks. Rehearse both together on a fresh clone.
The historical release list is unchanged.

The reservation and the Trail allocation cover service. Checkout checks the total the traveller saw
against the current server quote. Only itemized tax can increase the coordinated charge. The full
amount must be captured and unrefunded for departure. Existing dispute rules still apply. Rolling
back 4491 restores the earlier checks, which cannot recognize taxed payments for departure.
Preserve and reconcile those payments before any rollback. Remove 4491 before rolling back 4460.

## Operator checks

Read the stopped registration and the two native operations. A database operator can call the following function on the isolated clone with the three observed UUIDs.

```sql
SELECT public.trail_close_unused_pair(:pair_id, :buddy_operation, :roam_operation);
```

Only a stopped pair with an explicit no-effect Buddy result and unused Roam job can close. A receipt, payment, dependent replacement, open funding or missing proof leaves the pair in place. Neither the worker nor a client role can call this function. A lock conflict means a worker is still changing the record. Read it again after the worker finishes. A false result leaves the decision with the native owners. Never clear a receipt to make a pair eligible.

A successful closure retains the old identities and reason. A repeated call with the same three UUIDs is idempotent. The booker must submit a new handover. The registration needs a new Buddy hold, new delegated Roam operation, valid reviews and the same booking and stop. Existing approvals are checked again against the active coordinator. No automatic dispatch follows a closure.

## Rehearsal limits

Run bookingPairIntegration.db.test.ts with the local database suite. It uses a real PostgreSQL clone and the repository's synthetic Trips review and Buddy data. It exercises the owner functions and workers' database calls. The Trail stop belongs to the approved itinerary. The Roam request points to a separate trip plan item. Registration checks the reviewed stop against the place, party, price and times. Expiry follows the operation to the linked item in that same trip. A lost reply can leave both native receipts in place while the host has yet to admit the party. In that case the matching request in the admission ledger keeps the pair open for reconciliation. It cannot grant host approval.

The 15 minutes limit work that was not sent. A pair with a confirmed Buddy and a recorded Roam request waits for its host until the deadline the outing gave the party, whatever the age of the job. The coordinator's permission may lapse and be renewed meanwhile. When that deadline passes, the pair goes to reconciliation. So does a sent pair whose coordinator is replaced or removed, or whose Buddy contract is switched off, and its host can then no longer approve it. No supported operation resolves a pair in reconciliation. Only an unused pair can be closed.

Installation stops every pair that still has something to execute, because its age is unknown. A pair both owners finished stays and completes at its next claim. A sent one waits for its host. No enqueue time is written for either.

The restart suite defaults to the release schema. To exercise the combined candidate, use a dedicated disposable PostgreSQL server with the restart suite's cluster ID, local gateway and restart permissions configured. Stop all other tests on that server first. From the API directory run

```sh
BOOKING_PAIR_CANDIDATE=1 node --import tsx/esm --test --test-concurrency=1 src/test/db/roamPairRestart.http.db.test.ts
```

The suite checks the manifest, pauses Roam on each fresh clone, installs both layers and starts the API. Both replacement orders passed on PostgreSQL 16.15 and 17.11, including real restarts of PostgreSQL, PostgREST and the API. The exercise uses a simulated payment processor that survives each restart. External charges, provider outages and release deployment remain outside the evidence.

Reverse 4436 before 4435. The clean-clone reversal restores the prior claim body. A pending recovery, retained decision, approval evidence or stop notice blocks the recovery rollback. Every approval a member gives while the layer is installed is recorded, so after the first one the only way back is the backup. Preserve the database and reconcile the evidence. Never discard a real payment or a user notice to force a rollback.

## Local rehearsal in migration order

On January 1, 2027, the [rehearsal through 4505](jan01-local-chain.json) used the current pair after 4434 and then the 52 later files, 4466 and 4505 among them. PostgreSQL 16.15 and 17.11 returned identical checksums for all 54 files. Both reversed the pair, checked the original function, reapplied the chain and found zero pending entries on retry. The two added files are in no approved list, and 4435 and 4436 stay held proposals. Since January 2, 4466 and 4505 are [held outside the chain](../../migration-crosswalk-dec18/held/README.md), so the runner is back at the 50 files through 4501.

The [December 29 local rehearsal](dec29-local-chain.json) used the current pair after 4434 and then the 50 later files through 4501. PostgreSQL 16.15 and 17.11 returned identical checksums for all 52 files. Both rehearsals reversed the pair, checked the original function, reapplied the chain and found zero pending entries on retry. The two extra files are held proposals outside the 160-file rehearsal and the approved 151 files. A synthetic run cannot establish a provider reconciliation or an actual pause.

For repeat runs, set the cron database to the template when seeding. Restart the isolated server with the cron worker attached to postgres before cloning the template. Keep active jobs disabled throughout. The runner pins the exact ordered sequence after 4434 as well as the candidate manifest.

Both receipt files below were made before the change that lets a sent request wait for its host. Their checksum for 4435 is that of the earlier text. The current text is pinned in manifest.csv. Repeat the rehearsal before relying on the receipts.

The [reconciled 21-file chain](dec28-reconciled-chain.json) supersedes the earlier comparison for digests 4468–4470. The two private clones agreed on all 21 receipts. Both reversed the two recovery candidates and left zero files pending on retry. These results cover isolated qualification only. The release hold and the target and processor conditions remain open.

The [December 28 receipt comparison](dec28-chain.json) covers the same 21 files on PostgreSQL 16.15 and 17.11. A fresh template ended at 4434. On a private clone, the planner applied 4435 and 4436 and found nothing pending on retry. Attempting to reverse 4435 first failed and retained both receipts. Reversing 4436 then 4435 restored the original owner. The planner then applied both candidates followed by all 19 later files through 4472. The client roles could not run the operator closure. The trial commission rule stayed off.

To repeat this test, build a dedicated loopback cluster using the local database harness with `LOCAL_DB_TO=4435`. Set `cron.launch_active_jobs=off` and use `postgres` as the cron database before cloning. Supply the loopback `LOCAL_DB_URL` ending in `/portava_local` and that disposable cluster's `PORTAVA_TEST_CLUSTER_ID`. Run the following from the repository root.

```sh
node docs/qualification/booking-recovery/candidate/rehearse.mjs
```

The runner creates and drops its own test database. Only the test clone receives the pause flag or synthetic receipts. The [shared-history plan](../../migration-crosswalk-dec18/dec28-combined.csv) excludes these two locally reserved candidates. Deployment still requires a separate decision and a target inventory.

## Local installation after 4501

The [installed-history rehearsal](rehearse-installed.mjs) checks the SQL against the
[160 approved files](../../migration-crosswalk-dec18/dec29-local-4501.csv) and both
directions of the two held proposals against their separate manifest. On a
disposable 4434 seed it applies the 26 later files from the 136-file plan, then
the 15 December 29 additions and finally the nine December 31 additions. It
checks each batch against the files available at the time. For example, 4486
arrived after 4496. Only then does the runner try 4435 followed by 4436.

Use the same isolated 4434 template, loopback URL and cluster identifier described above. Confirm the cron worker has moved to `postgres` and scheduling is off. From the repository root run

```sh
node docs/qualification/booking-recovery/candidate/rehearse-installed.mjs
```

In the earlier December 30 run, PostgreSQL 16.15 and 17.11 produced the same 43 receipt checksums for the 41 later files and two proposals. A fault after the checkout receipt insert rolled back that entire transaction. The next plan selected only 4436. Removing 4436 then 4435 preserved all 423 local receipts present before the pair and restored 537 fingerprints covering Trail, Roam and Buddy function definitions and grants plus booking payment triggers. Reinstallation reproduced the installed fingerprints and left zero files pending.

On December 31, PostgreSQL 16.15 and 17.11 agreed on all 52 checksums after
the 50 later files and two proposals. An interrupted checkout left only 4436
pending. Reversing the pair restored all 432 earlier synthetic receipts and 537
catalog fingerprints. Reapplication left no pending files. Both proposals remain
outside the approved plan.

The runner checks effective permissions for anonymous, authenticated and service roles and detects an extra operator grant. Negative cases cover an unknown pause, an active lease, unfinished work without a lease, an unprocessed webhook, checkout before recovery, reversal in the wrong order, a changed receipt checksum and a retained pair closure. The extra checks for unfinished jobs and webhooks belong to this rehearsal. They do not alter the candidate SQL.

The local seed omits the unavailable vector extension migration and the PostgreSQL 17 privilege change on version 16. Its synthetic ledger differs from the 1,233 recorded shared CI entries. Promotion still needs the migration owner's agreement on new ordered files and reversals, a fresh target inventory and permission check, a verified backup, confirmed dispatcher pause and drain, provider reconciliation and evidence of handover notice timing. Preserve the original receipts and all in-flight work until those checks are complete.
