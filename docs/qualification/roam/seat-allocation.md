# Roam outing ownership and seat allocation

**Locally verified on December 10, 2026.** A dated outing scheduled from a Shared Moment now has its own Roam occurrence, guest capacity, meeting checkpoint and host roster. In the app, open an accepted Shared Moment and choose **View dated outings**. A Moment owner or manager can schedule an outing and select cohosts. The outing displays the current host and cohosts by handle. A traveler chooses the number of places and submits a pending request. A named host or cohost reviews that specific request and party size.

## Ownership trace

| Object | Identity and authority established in the app | Seat effect |
| --- | --- | --- |
| Dated Roam outing | The v2 native adapter binds a store to one outing ID and checks the actual host. In the app, `roam_occurrences.id` names the dated outing. Its authenticated creator is the primary host. Scheduling requires current owner or manager access to the parent Moment. Only explicitly designated, eligible cohosts acquire approval rights on that outing. Guests must have current access to its parent. | The Roam transaction owns the capacity and party records. Scheduling another date creates a separate occurrence. [Schema and commands](../../../artifacts/api-server/src/migrations/4233_roam_occurrence_admission.sql) · [Native reference](</Users/areyouok/Desktop/architecture update/Rumazi_Combined_Master_Source_Tests_v1_0/vendor/itinerary/vendor/retrieval/vendor/integration/bridge/native_owners.py:368>) |
| Shared Moment | `shared_moments.id` and its accepted memberships govern the content group. A Moment can have multiple dated outings. A manager who schedules one becomes its host. A manager or Moment owner needs an explicit host role to approve another person's outing. | Viewing, receiving an invitation, or joining the Moment uses zero places. [Moment owner](../../../artifacts/api-server/src/routes/sharedMoments.ts) |
| Meetup | `meetups.id` and `creator_id` own a Meetup. `meetup_invites` records an individual's RSVP. Wall's live reader follows Meetup-sourced items back to that Meetup to check cancellation. | Existing RSVPs keep their Meetup meaning. The handoff identifies this route as a candidate and supplies no mapping to a dated Roam occurrence. [Meetup routes](../../../artifacts/api-server/src/routes/meetups.ts) · [Wall live reader](../../../artifacts/api-server/src/services/wall/LiveForYouService.ts) |
| Event | `events.id`, its host and its own event roles govern attendance. The Event approval handler allows its host, cohost or moderator. An Event moderator acquires no Roam host role through that permission. | An Event approval affects that Event. [Event approval](../../../artifacts/api-server/src/routes/events.ts:5197) |
| Trips, Wall and coordinator records | The v2 master assigns a linked itinerary stop or discovery card a reference to the native outing. The coordinator binds the exact named travelers at each stop. The ordinary Roam owner records a booker and party count. | A link, saved stop or coordinator receipt cannot allocate seats. Different outings can carry different party sizes for the same traveler. [v2 architecture](</Users/areyouok/Desktop/architecture update/Rumazi_Master_Architecture_Algorithms_and_Implementation_v2_0.md:4289>) |

This implementation introduces a native owner for explicitly scheduled Shared Moment outings. The checkout and architecture folder yielded no authoritative crosswalk for pre-existing Meetup, Event or public discovery IDs. Those records have no inferred Roam admission. Standalone public Live Plans publishing and the real coordinator's named-party, viewer-scoped connection remain open.

## Allocation and recovery

| Action | Checks and durable result |
| --- | --- |
| Request or resize | The server derives the actor from authentication and validates the current Moment, blocks, request checkpoint, whole party and request window. Pending and waitlisted parties consume zero seats. A resize compares the old quantity, request identity and available places. |
| Approve | The primary host or a designated cohost must still have access. Approval binds the outing, booker, request ID, reviewed quantity and checkpoint. PostgreSQL locks the occurrence, samples server time after taking the lock, then checks policy, deadline and all occupied places. All requested places commit together. |
| Waitlist or meeting change | Active holds and reconfirmations consume their full party sizes until their exclusive deadlines. Accepting a held place consumes it once. A moved meeting increments its checkpoint. An existing approved party must accept the revised meeting before the hold expires. Scheduling supplies the offer and reconfirmation times explicitly. The host can close new waitlisting and still honor existing offers. The parity fixture uses the reference's six and ten seconds. |
| Start and check in | The host explicitly starts the outing at or after the scheduled start. A closed late-admission policy then stops new requests and approvals. An approved traveler can check in before the meeting cutoff. Check-in preserves the occupied seat count across a later meeting change. |
| Withdraw, revoke or end | Withdrawal releases the entire current request. Ending closes admission and releases active reservations while preserving checked-in history. The primary host can remove a cohost on one outing while that person's other outing roles continue. A block, archived Moment or loss of accepted membership prevents current access. |
| Retry and reconcile | A command key is unique per actor and outing. The same key and payload return the original receipt. A changed payload is refused. The read-only receipt path checks current permission, and the outing detail returns current membership. An unseen key is an observation at read time. A caller can safely retry the same command key. |

Mounted API endpoints include `GET/POST /api/shared-moments/:id/outings`, `GET /api/roam/outings/:id`, `POST /api/roam/outings/:id/actions` and `GET /api/roam/outings/:id/receipts/:key`. The app role checks, feature gate and service-only RPCs use the existing application owners. Direct table access by anonymous, authenticated and service-role API callers is closed. [API routes](../../../artifacts/api-server/src/routes/roamOutings.ts) · [Mobile panel](../../../travel-buddy-standalone/src/features/sharedMoments/RoamOutingsPanel.tsx)

## Qualification evidence

| Tier | Result |
| --- | --- |
| Mounted API, PostgREST 16.8 and PostgreSQL 17.11 | **Passed.** Two requests for two guests left all three seats available. Two distinct PostgreSQL approval sessions were observed waiting on the same locked occurrence. Releasing the lock produced one approval and one full response, leaving one seat. Replaying the winning command preserved that seat count. After withdrawal, a receipt lookup returned the historical approval and an independent detail read returned withdrawn. The harness also covered wrong host, changed party, two outings with different hosts and parties, duplicate offer acceptance, revoked cohost, block, meeting change, expired reservations and a decision waiting on the database lock through the cutoff. Identities and records were local fixtures. [Raw API and database results](/Users/areyouok/build/rumazi-roam-qualification-2026-12-10/seat-allocation/mounted-seat-allocation.log) |
| Native algorithm comparison | **Passed.** The original Python `live.submit` and `occupied` replayed the app's concrete actor, target, party, checkpoint and stored server decision time. The outcome, remaining seats and checkpoint matched after all 28 operations. Eight native-owner tests and both connected wrong-host and changed-party tests also passed. The ordinary read comparison from the preceding checkpoint covered 40,068 cases. [Concrete trace](/Users/areyouok/build/rumazi-roam-qualification-2026-12-10/seat-allocation/native-seat-trace.json) · [Earlier read qualification](first-checkpoint.md) |
| API and mobile regressions | **Passed.** All 79 nearby API and algorithm tests passed. All 12 mobile component tests passed, including traveler request, host approval and reuse of the same operation key after an uncertain response. The production API and mobile typechecks passed. Test typechecks matched the tracked baselines. [API regressions](/Users/areyouok/build/rumazi-roam-qualification-2026-12-10/seat-allocation/nearby-routes.log) · [Mobile component tests](/Users/areyouok/build/rumazi-roam-qualification-2026-12-10/seat-allocation/mobile-components.log) |
| Mobile bundles | **Passed.** Offline Expo exports for iOS and Android contained the outing screen, seat command route, check-in and hold controls. The listed assets were present on both platforms. [Bundle hashes and assertions](/Users/areyouok/build/rumazi-roam-qualification-2026-12-10/seat-allocation/mobile-bundles.json) |
| Deployment and physical phones | **Not yet exercised for this flow.** Apply migration 4233 through the normal release path and qualify the active Shared Moments configuration, real identities, physical clients and operational load before live sign-off. The RAB release checklist remains independent. |

To reproduce the admission and parity run, use a local PostgreSQL socket with an application schema through 4232, the local PostgREST binary, the app's Node dependencies and the extracted original Roam directory containing `live.py`. The same options are available through `npm run qualify:roam-seats --` in `artifacts/api-server`. The harness creates and removes its own database clone and gateway login. It exports a synthetic trace without credentials.

```sh
python3 docs/qualification/roam/verify_seats.py \
  --template "$ROAM_TEMPLATE" --postgrest "$POSTGREST_BIN" \
  --reference "$ROAM_REFERENCE" --output "$ROAM_RESULTS"
```

[Rehearsal harness](verify_seats.py) · [Mounted API scenarios](exercise_seats.mjs) · [Native replay](replay_native_seats.py)

## Last two seats and inbox delivery

December 16, 2026. The [Opus report](/Users/areyouok/build/rumazi-roam-offer-lab/work/REPORT.md) and [independent review](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-last-seats-review/README.md) cover a two-person request, a waitlist hold and a named last-call request competing for two seats. In both the old and new runs, admitting the pair first used both seats. When a single-person request or hold came first, the pair stayed together outside the outing. The [forced queue trace](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-last-seats-review/integrated/races/s2-three-way-concurrent.json) includes the commands, order, outcomes, capacity checks and receipts. No allocator change was needed.

The [old RPC responses](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-last-seats-review/baseline/s6-restarts.json) showed a receipt being returned for a changed recipient, a false acceptance without a notice and silent suppression without a decision. The shipped worker did not generate those calls. [Migration 4350](../../../artifacts/api-server/src/migrations/4350_roam_inbox_receipts.sql) binds the existing decision to the job, recipient, channel and exact proof. A suppressed inbox delivery requires a settled decision with a null receipt and no proof. A missing operation or worker cannot claim a job. The existing API ledger check covers both delivery RPCs. [Local runs](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-last-seats-review/roam-combined.log) refused all eleven mismatched or incomplete calls and preserved the valid lost-response retry. No external notifications were sent.

Before any rollout, pause both worker channels, validate the 4236 and 4241 owners, compare search paths, signatures and grants, and confirm the migration checksum in the target ledger. Refresh the schema cache and recycle workers before resuming. The [rollback](../../../db/rollback/2026-12-16-4350-roam-inbox-receipts-rollback.sql) restores prior validation without deleting queued work, leases, notices or receipts. Keep workers paused until a verified forward version is restored. [Pending-work rehearsal](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-last-seats-review/integrated/cycle/s8-proposal-rollback-reapply.json) and [local catalog](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-last-seats-review/integrated/installed.txt) are local evidence only. The restore skipped 2970 and 3982. The exact deadline command tests used clock-controlled replicas. Early backup, last call, Trips and delivery were independently asserted where the native model has no counterpart.

## Reopening a filed offer

The [original trace](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-last-seats-review/integrated/races/s2-three-way-raw.json) records a request whose party had already been approved. At `2aa6e5302` the [same ordered case](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-offer-status/final/races/s2-three-way-raw.json) retains the original filing and reports the live approval. The [mounted evidence](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/roam-offer-status/status-mounted-final.log) also checks a foreign token, status before filing, subsequent check-in, ended outings and repeated filing. Both mobile offer screens can request status without creating another application. The named link can check the original token after reopening. The panel remembers its most recent filing while mounted.

[Migration 4351](../../../artifacts/api-server/src/migrations/4351_roam_filing_status.sql) extends the original recovery function. It uses the existing party view with the original outing, booker, token and size. The receipt read stays separate from delivery inspection. The client rejects a different token or party and discards a stale answer after backgrounding. [Rollback](../../../db/rollback/2026-12-16-4351-roam-filing-status-rollback.sql) restores the previous body. It and the rollback of 4350 refuse until the session says that both worker channels are paused: `SET rumazi.roam_delivery_paused = 'on'`. Pause filing and status calls before rollback, retain the original data and restore a compatible service before resuming. A missing or mismatched ledger entry holds these two operations. Existing consent and grant controls remain available.

## The rehearsals with 4428–4462 installed

December 27, 2026. Migration 4434 ends the handover and every approval when the coordinator's permission is shortened, and closes a request that waits too long. Its rollback goes first of the Roam files, and it closes every queued request. Migration 4440 needs 4343. The rehearsals were written before both, so they were run in three places, each on a disposable PostgreSQL 16.15 copy.

| Schema | Options | Result |
| --- | --- | --- |
| Everything in this tree, through 4462 | `--migrated-template` | **Passed.** 79 scenarios. A handover after a shortened permission is refused until both members approve again. No older rollback goes past 4434 or 4440, with Roam on or paused, and the waiting request stays as it was. Once no request waits, 4434 goes and returns and keeps the finished ones. |
| The same copy after the rollbacks of 4462 down to 4428 | `--migrated-template` | **Passed.** 79 scenarios, with the older Roam files taken off and put back beside a pending request. |
| A chain that ends before 4330 | `--migrated-template --replacements-only --upgrade-replacements` | **Passed.** 23 scenarios. Pending work from the older schema survives the upgrade. |

The first run does not take the older files off, because the order forbids it while 4434 stays. The second run and the [migration crosswalk](../migration-crosswalk-dec18/README.md) cover that way down.

## Running the harness without the Roam reference

December 30, 2026. The harness compares the app with the original Roam code, so it needs `--reference` and that directory. Whoever may not open the directory can run everything else with `--without-reference`. One of the two options is required, and `--reference` works as before.

```sh
cd artifacts/api-server
npm run qualify:roam-seats:without-reference -- \
  --template "$ROAM_TEMPLATE" --migrated-template --postgrest "$POSTGREST_BIN" --output "$ROAM_RESULTS"
```

In this mode the harness writes a city model of its own. The model is made up from numbers in the script and fitted to nothing. It goes through the [model importer](../../../artifacts/api-server/scripts/prepare-roam-city-model.py) unchanged. Each comparison with the original code is left out and named in a line `{"notRun":"…","why":"needs the reserved reference"}`. The last line says how many scenarios ran and how many comparisons did not. Where a migration or this page publishes the rule, the [harness calculates the expected value itself](without_reference.py) and says so.

| Not run | What is checked instead |
| --- | --- |
| The original city model with its pinned checksum | The importer accepts the made-up model and refuses it with a wrong checksum. |
| City heads | Own calculation of the logistic formula in 4238, within `1e-12` of PostgreSQL. |
| Order of the city panel | Own calculation of the whole ranking in 4238 for three outings at the recorded instant. |
| Scores and lanes of the media search | The chosen assets, as in the normal mode, and that each reviewed card is in one lane, in the order of the app's own scores. No migration and no page publishes the score, so the scores are not compared. |
| Arrival cutoff of the last call | Own calculation of the rule in 4236, one second before, at and after the cutoff. |
| Following order | Own calculation of the order in 4252 for all 1,110 posts and three traces. |
| Order at a place | Only that each of the seven observations is there once. The rule is not published outside the code. |
| Home ranking | That the higher interest comes first when everything else is equal. The weights are not compared. |
| 28 seat decisions | Own calculation of outcome, remaining places and checkpoint from 4233 and the rules on this page. |

**What a green run proves.** Every scenario through the mounted API and PostgreSQL holds: seats, waits on locks, withdrawals, workers, rollbacks and privacy. The app keeps the rules that the migrations publish.

**What it does not prove.** It says nothing about agreement with the original Roam code. An own calculation and the migration could share a mistake that only the original would show. The scores of the media search, the weights of Home and the order at a place are not compared with anything. The made-up model says nothing about the quality of a real one. For these points the last run with the reference counts, of December 27, 2026, through 4462.

| Schema | Options | Result |
| --- | --- | --- |
| Everything in this tree, through 4492 | `--migrated-template --without-reference` | **Passed** twice in a row, each time on a new copy of PostgreSQL 16.15. 82 scenarios ran and nine comparisons did not. |
| The same | `--migrated-template --without-reference --replacements-only` | **Passed.** 22 scenarios. This part never uses the original code. |

The run of December 27 had 79 scenarios. The three new ones came with the written rollback order of December 29: the pending reservation goes through 4323 and back a second time once 4434 is off, the files on 4434 come off and return, and the files on 4348 come off and return beside a finished request.
