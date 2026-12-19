# Independent public Roam evaluation

The [frozen inputs](../../roam-independent-oracle-388/README.md) are unchanged. Run `node preflight.mjs` to inventory fixture inputs and `node --test *.test.mjs` for translation tests. Neither executes product journeys.

## Public card availability before 4388

All 48 authored sets (46 scored and two probes) and all 40 seeded sequences contain a pre-start request, including simultaneous commands in J05 and J26. Each fixture includes a cohost. Publication must start with an empty cohost list under migration 4234. The host invites and the recipient accepts through the separate 4248 operation.

The mobile openLivePlans call uses POST /api/roam/live-plans. Migration 4238 requires a started outing at or past its start, with late admission and enough seats. Migration 4234 requires a consumed review card for public requests and waitlist joins. The other card issuance paths require trip submission (4256) or an assisted offer (4236). Neither represents an ordinary independent traveler selecting the outing before start. A shared moment would change the fixture's public admission rules.

This source-level conflict affects every input set. No pass or failure is assigned. Verify the installed panel and publication functions on a disposable replay. Preserve the first unavailable card and the actual response. Do not mint a card, advance the clock to start, substitute another booking path or discard the affected journeys.

## Mapping before execution

One tick equals one minute from 2035-01-01 UTC. Symbolic intent keys have a stable UUID encoding independent of request terms. Real UUIDs pass through. Bind the original reviewed identifiers before the first send. The admission module contains the refusal table. Keep unfamiliar errors verbatim. The host view retains queue order. Traveler details use the owner's own receipt. The adapter cannot infer replay from repeated input, a next action from a reference answer, or occupied seats from an inactive listing's forced zero remaining count.

The ordinary admission runner below covers only part of the contract. Keep all frozen journeys unscored until the remaining mappings are committed and verified.

## Installed function probe at 094e99012

The disposable PostgreSQL 16 replay returned the following for a party of two with four seats available. Both hosts accepted a cohost through the invitation flow. Both guest reads returned canRequest true.

| Outing | Matching city card | Request |
| --- | --- | --- |
| Started ten minutes ago | Yes | pending |
| Starts in sixty minutes | No | review_selection_again |

The probe failed its pre-start requirement. It used separate synthetic outings and the installed RPCs. It did not consume the 88 frozen journeys. [Public Live Plans](../public-journey.md) describes a started-only city picker. Establish the intended ordinary public pre-start discovery path before changing that picker or scoring these journeys.


## Upcoming outings at 466c02eaf

[Migration 4388](../../../../artifacts/api-server/src/migrations/4388_roam_upcoming_cards.sql) adds a separate upcoming picker. The existing ranked picker remains started-only. A signed-in traveler explicitly opens upcoming plans for a city, party size and optional venue. The API uses the session actor and checks the migration receipt. The next two eligible outings are ordered by start time and ID. No access to assisted windows is granted. Cards expire at the earliest of start, request close, meeting cutoff and end. A separate tap requests the reviewed party or joins the offered waitlist.

The [synthetic probe](card-probe.mjs) now checks both procedures, including that the wrong picker omits each outing. On December 18 both controls returned pending on five disposable PostgreSQL 16.15 databases after applying 4388 over the 4387 replays of release, merged, shared CI with proposal G, PR 827-first and release-first. Wrong viewer, party mismatch, omitted token, reuse with a new key and expiration all required another review. An identical replay returned the same receipt. After approval, a waitlisted party of three occupied zero additional seats. The release copy also passed apply, [rollback](../../../../db/rollback/2026-12-18-4388-roam-upcoming-cards-rollback.sql) and reapply before the probe. Drain the upcoming endpoint before rollback. It discards unused upcoming cards and retains receipts.

The 52 mounted mobile cases and two mounted route tests used substitutes for their respective network boundaries. The PostgreSQL probe ran as the service role. These are separate checks. No physical handset or deployed target was exercised. The frozen inputs still match all 160 manifest entries. No independent score has been produced. Do not substitute one picker for another on an absent result or issue a synthetic token. The [adapter contract](../../roam-independent-oracle-388/ADAPTER-CONTRACT.md) specifies the remaining evaluation requirements.

## Ordinary admission over HTTP

The [synthetic check](ordinary-probe.mjs) uses a new case outside the frozen inputs. Run it from the API server directory with `node --import tsx/esm ../../docs/qualification/roam/independent-388/ordinary-probe.mjs`. The [Linux regression workflow](../../../../.github/workflows/roam-linux-regression.yml) supplies a disposable loopback template named portava_local, its cluster identifier and the pinned PostgREST binary in HELDOUT_PGRST. The [environment](environment.mjs) creates a separate database, temporary login and gateway. The [API child](api-process.mjs) mounts the release router and uses synthetic identities. The [clock](clock.sql) substitutes a controlled instant for clock reads in public Roam functions and default expressions on Roam tables in the clone. It does not advance the handset or external services.

The [ordinary command mapping](ordinary.mjs) publishes through HTTP and accepts the cohost invitation. A pre-start request uses the upcoming picker. At and after scheduled start it uses the live picker. A different party, meeting revision, venue, waitlist action or occurrence cannot substitute for the requested card. The adapter binds the original review before transmission and retains it across API process deaths. It reads queues as the host and membership as each traveler. Calendar observations now use the signed-in list below. Last-call observations use the delivery records described below.

On December 18 this check passed locally on PostgreSQL 16.15 with PostgREST 16.8 against release, merged and shared CI with proposal G, each with 4388 applied. The following assertions ran on each copy.

- SIGKILL before route execution left zero pending seats. SIGKILL after commit and before the HTTP reply left two. The same intent replayed and a changed party size returned a key conflict.
- The cohost approved two seats. Two more parties requested two each. Both requests, and then both approval commands, were observed waiting on database locks in separate sessions before release. One approval succeeded and one returned a capacity refusal. Occupancy stayed at four.
- At the exact request close, admission was closed. A backwards clock change was rejected. After another API restart the original request could still be replayed. At the decision deadline pending seats fell to zero with four seats occupied.

## Early backup and recovery

The [journey driver](journey.mjs) stages each tick until the next operation. For restart it kills the API, waits for process exit, moves the SQL clock while the API is down, then starts a new child. For normal commands it applies the tick before reading or submitting. The disposable database alone enables the assisted offers flag.

The [assistance mapping](assistance.mjs) writes and reads back separate early and last-call consent values. It uses the host's current checkpoint, the fixture's opening, closing and release times, the earlier of decision and meeting cutoff for release close, and meeting cutoff for the remaining early grant bounds. The required last-call-only duration fields are inert for early grants. The traveler can open the panel only with a unique visible denial for the source venue. Filing binds the returned token to actor, source, target and checkpoint. The host reviews the current queue before release. Observations read the filing order from the clone using the same columns as the host queue and obtain current status through each traveler's API. Per-ticket seat counts are unavailable. The probe checks actual host occupancy separately.

On December 18 the extended probe passed on PostgreSQL 16.15 with PostgREST 16.8 on release, merged and shared CI with proposal G through 4388. The synthetic case crosses the original outing's end and the backup filing deadline with the API down. Last-call consent alone yields no early cards. Early consent alone exposes the whole denied party of two. The API dies after committing the application but before replying. Status and a repeated filing both report filed, with zero occupied seats. At release the host approves that party. The original token now reports approved and the host sees two occupied seats.

The product uses a ticket and grant as filing and release identities. It has no independent caller key on either operation. A distinct-key challenge cannot be scored from these checks. Missing tap or open flags, ambiguous denials and absent review tokens remain unsupported. The remaining command gaps and full mapping review are tracked below. No frozen case has been submitted and there is no independent score.

## Last-call inbox recovery

Both HTTP probes passed on December 18 using PostgreSQL 16.15 and PostgREST 16.8 on the release, merged and shared CI proposal G histories through migration 4388.

The [last-call probe](last-call-probe.mjs) uses a synthetic host, four travelers denied on capacity and a venue publisher registered in the disposable clone. The [mapping](last-call.mjs) invokes the host grant, authenticated venue bulletin, traveler panel, inspect and filing routes. The [API child](api-process.mjs) runs the release dispatch function with the in-app inbox provider. No external notifications are sent. The worker claims the next eligible job itself. The probe refuses a named dispatch out of queue order. It counts actual matching notification rows separately from the job state.

- An all-routes entry minimum of nine minutes prevented issuance when nine minutes remained. Eight allowed it. A partial-routes bulletin of nine did not prevent a subsequent offer. A different traveler could not inspect the first offer.
- A process kill after inbox acceptance and before job acknowledgement left one notice. After consent withdrawal and lease expiry, the worker reconciled the acceptance with the same total of one. A kill before settlement followed by withdrawal and lease expiry instead yielded a suppressed job with zero notices.
- An offer left unsent until its exclusive expiry produced neither a notice nor a successful application. A valid offer held no seats before filing. The two-seat application was pending until host approval. Approval before priority end failed. Approval at priority end and subsequent check-in succeeded.

The original 4388 check used the traveler panel. The extended check below also exercises automatic issuance. The probe uses a five-minute application lifetime, protects one walk-up seat until cutoff and sets the issue cap to priority end. Distinct caller keys cannot be evaluated on token-only filing. Stored offer state is recorded verbatim and does not establish the handset's current preview. The results do not qualify an external provider or any of the frozen journeys.

## Private calendar

At `a4135886d`, [migration 4389](../../../../artifacts/api-server/src/migrations/4389_roam_calendar.sql) stores only the viewer and occurrence IDs. A signed-in traveler saves an outing from its detail screen and can reopen the [calendar](../../../../travel-buddy-standalone/app/roam/calendar.tsx) there or from Roam activity. No Trip group or external device calendar receives the entry. The list rechecks access and reads membership through the existing party view. Confirmed means approved or checked in on an active outing before its end. The screen rereads on focus, manual refresh and once per minute while active. A host change may take until the next refresh to appear. The [rollback](../../../../db/rollback/2026-12-18-4389-roam-calendar-rollback.sql) removes the endpoint's database function and receipt while retaining private references for reinstallation. Drain the endpoint before rollback.

On December 18 the [synthetic calendar probe](calendar-probe.mjs) passed on PostgreSQL 16.15 and PostgREST 16.8 after applying 4388 then applying, rolling back and reapplying 4389 on copies of the release, merged and shared CI proposal G histories. The ordinary, early backup and inbox checks also passed on all three. This tests the two additions over those histories. Full migration order qualification remains separate.

- A lost save reply followed by another save produced one private entry, zero memberships and no link for another viewer. Another viewer's removal left it intact.
- A pending party was unconfirmed. Host approval confirmed it. A moved meeting displayed revision two alongside accepted revision one and required reconfirmation even after another save. Acceptance restored confirmation. Removing the link retained both seats. After restart at the exact end, the saved outing was ended and unconfirmed.
- An additional release-only check withdrew sharing at the source. The calendar hid the entry, another save was refused and removal while hidden survived restored sharing.

The focused API checks passed 122 tests, the three mounted mobile suites passed 58, and 43 migration crosswalk tests passed. Production type checks passed on both packages. Test diagnostics stayed at the recorded baselines. The mobile suites used a simulated network. No hosted deployment, physical device or independent score is claimed.

## Automatic last-call issuance

At `c06dc0039`, [migration 4390](../../../../artifacts/api-server/src/migrations/4390_roam_last_call.sql) adds a service-only operation to the [delivery worker](../../../../artifacts/api-server/src/services/roam/InboxDelivery.ts). A poll considers up to 64 eligible denial and grant pairs, ordered by closing time, denial time and identifiers. The worker supplies no recipient list. The operation reuses the eligibility checks for a whole denied party at the same venue, rechecks after acquiring the traveler lock and skips a busy host record. Offer and job commit together. This does not reserve seats. A prior job prevents another automatic issue for that denial.

The worker requires a configured delivery channel and explicit `ROAM_AUTO_LAST_CALL=true`. Issuance is off by default. The database also requires Shared Moments and assisted offers enabled. Public visibility and late consent remain mandatory. An issuance error is logged and existing deliveries still run. The send deadline now applies to new inbox settlement and external authorization. Previously accepted notices can still be reconciled after that deadline. The offer's own expiry continues to govern opening and filing.

Before rollout verify the target receipts through 4390 and refresh the schema cache. Before [rollback](../../../../db/rollback/2026-12-18-4390-roam-last-call-rollback.sql), disable automatic issuance and pause both delivery channels. Roll back 4390 before 4350. Jobs and receipts survive. The restored delivery functions lack the new cutoff, so reconcile outstanding work before any restart.

The [extended synthetic test](last-call-probe.mjs) submits an outing-specific poll and an all-outings poll together. One newly eligible recipient appeared once across both replies. A repeat and the manual panel left one job. Before opening, with early consent alone, with insufficient room after the walk-up reserve, or with an all-routes minimum equal to the remaining time, no new offer was issued. At the exact send deadline a queued notice was suppressed with zero acceptances while its preview remained available for one more minute. The test submits both calls concurrently but does not establish a particular lock acquisition order.

On December 18 the extended check passed after apply, rollback and reapply of 4390 over disposable release, merged and shared CI proposal G histories through 4389 on PostgreSQL 16.15 and PostgREST 16.8. The focused API, capability and scheduler suites passed 157 tests with zero skips. Production type checking passed and test diagnostics stayed at baseline. These checks used the local in-app inbox. No external delivery, hosted installation, throughput test or independent journey score is claimed.

## Concurrent commands and remaining input gaps

The [input inventory](preflight.mjs) checks commands without executing them. On December 18 it identified 5 of 48 authored sets (including the unscored U01) and 16 of 40 seeded sequences with at least one known mapping gap. The [shared translation rules](admission.mjs) reject host decline, cancellation, resize without confirmation and opening a backup without an explicit open action. Ending an outing and withdrawing a request have different effects. The remaining 67 sets still require mapping review and execution. A missing reviewed card, visible party or delivery job can only be established at runtime.

The [database barrier](environment.mjs) locks the target occurrences, starts the prepared HTTP calls and checks the PostgreSQL blocking chain back to that transaction. It counts admission and recovery sessions separately, including indirect waiters. All required sessions must overlap before release. The adapter returns replies in input order.

The [concurrency probe](concurrency-probe.mjs) runs on fresh clones with forward and reversed launch order. After an API restart it reads the host queues and travelers’ own receipts. Across the local runs, a pause sometimes preceded a request and sometimes followed it. Either the resize succeeded or the host approved the original party. Withdrawal left no occupied or pending seats. Moving the meeting first invalidated a stale approval, while approving first required reconfirmation. Three two-seat approvals competed for four seats and exactly two succeeded.

The [ordinary probe](ordinary-probe.mjs) also covers competing host and cohost approvals, two simultaneous copies of one traveler intent and a backup release alongside an ordinary request. The duplicate left one pending seat. The released party occupied two seats while the new two-seat request stayed pending.

Run the probes from `artifacts/api-server` with the same disposable template, cluster identifier and local gateway as the ordinary check. Run `node --import tsx/esm ../../docs/qualification/roam/independent-388/concurrency-probe.mjs` once without arguments and once with `--reverse`. The [Linux workflow](../../../../.github/workflows/roam-linux-regression.yml) retains both logs. These synthetic controls do not consume the reserved journeys or produce an independent score.

On December 18 the forward, reverse and ordinary checks passed on each of three local PostgreSQL 16.15 histories through 4390 with PostgREST 16.8. These were release alone, merged filename order and shared CI with proposal G. The 13 translation tests passed. All 160 frozen file hashes matched and all 138 generated files reproduced. Hosted evidence remains pending.
