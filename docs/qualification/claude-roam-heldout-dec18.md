# Roam held-out request-to-booking journeys, December 18

## 1. Cases already consumed

These were read before the new scenarios were written. They are regression material and are not counted as held-out evidence.

| Source | Consumed journeys |
| --- | --- |
| `roam/exercise_seats.mjs`, `replay_native_seats.py` | Capacity 3, two parties of 2, host and cohost approving at once. Resize 2 to 3. Single waitlist offer taken twice at once. Expired reconfirmation by editing the stored deadline. The 28-step native trace. Block and cohost removal. Public card forwarding. Two-person trip link with lost coordinator reply, worker takeover, grant expiry behind a lock, move before and after check-in, replaced stop. Approval queued past the decision cutoff by editing the row. |
| `roam/exercise_replacements.mjs` | Two successive replacements for the same two travelers on one stop, submit behind an uncommitted withdrawal, end after check-in. |
| `roam/exercise_roster.mjs` | Record-only access, removal and rejoining of one of two travelers, removal during host approval. |
| `roam/exercise_draft_party.mjs` | One of two draft travelers swapped, conflicting Live Plan, stop edits. |
| `roam/exercise_mixed_dispatch.mjs` | Mixed service dispatch, funding and permit changes. |
| `roam/exercise_assistance.mjs`, `exercise_extensions.mjs`, `exercise_discovery*.mjs` | Early backup, last call, inbox delivery, cohost invitations, media, feeds and search. |
| Reported in `seat-allocation.md` and `coordinator-recovery.md` | Pair, hold and last-call for two seats in all six orders, 19 Trips and Roam steps, 4363 operating cases and upgrades. |
| `src/test/roam*.test.ts`, `tripReusableOuting.db.test.ts` | Availability maths, feed ranking, delivery contract, outing copy without seats. |

## 2. Frozen scenarios and expected results

Files are in [`roam/heldout-dec18`](roam/heldout-dec18/scenarios.txt). `scenarios.txt` holds 50 journeys (547 steps). `oracle.py` is a separate reference model written from the prose rules, the retained Roam chapter of the v2 master, the route request schemas and the migration comments. It imports no product or reference code, and no Roam SQL function body was read before the freeze. Earlier harnesses and one earlier lab report were read for the catalogue above, so their authors' descriptions of the rules were known. `expected.json` is its output. `SHA256SUMS` covers all three.

Every step has one expected reply and one expected full state: free places, checkpoint, each party's state and size, requests filed per trip link, and each traveler's calendar. Concurrent steps accept any serial order.

Scoring, fixed before the run:

- **Pass**: one allowed history matches every step.
- **Product defect**: the result breaks a written rule.
- **Oracle error**: the written rule was misread or the expectation went beyond it. The expectation is kept as frozen and scored as an error.
- **Not exercisable**: the harness cannot produce the situation.

Harness mistakes are fixed and listed. They never change the frozen files.

## 3. Results

This is a single local macOS run. The numerical Roam grade described in the roadmap needs two independently extracted Linux runs, and this does not supply either of them.

| | Journeys | Pass | Product defect | Oracle error | Not exercisable |
| --- | --- | --- | --- | --- | --- |
| First batch, first run | 50 | 46 | 0 | 4 | 0 |
| Second batch, first run | 20 | 19 | 0 | 1 | 0 |

The [first](roam/heldout-dec18/first-run.json) and [second](roam/heldout-dec18/first-run-b.json) results are unedited. No frozen file changed. One product defect was found by a follow-up probe, outside both scores (section 4). Both batches are now consumed.

The second batch (20 journeys, 169 steps) was written after the first was scored and after some SQL bodies had been read to explain its mismatches. It was frozen in its own commit before it ran. [oracle_b.py](roam/heldout-dec18/oracle_b.py) corrects three readings from the first batch. It is therefore less independent than the first. B01, B02 and B20 retest the mechanics that T01, T02 and T05 failed to reach.

### Oracle errors

| Case | Frozen expectation | Rule misread |
| --- | --- | --- |
| T01, T02 | A party may join the waitlist while enough places are free | The app's contract says "Places are available. You can request them now." The later steps never reached the hold they were meant to test. |
| T05 | A checked-in party still reads as checked in after the host ends the outing | Every party reads as ended. The stored check-in is kept. This came from the installed status function. No prose rule was found either way. |
| H21 | Closing a booking retires an unsent review at another stop that shares a traveler and hours | Migration 4330 limits this to the same stop. Its own notes list other stops as unchecked, so the owner may want to confirm that limit. |
| B05 | A request sent to an outing that has ended is not recorded as submitted | A refused command keeps its receipt. The worker reports `submitted`, the receipt says `ended`, and no party, seat or calendar entry exists. |

The app then shows "Roam recorded the party request." beside "Request receipt: ended". That wording is accurate but easy to misread.

### What the runs covered

Whole parties competing for last places, host and cohost decisions at once, expiry one millisecond before and at the tick, pause and end by the host, lost replies, reused keys, lost Trip access, replacement consent, draft changes, coordinator expiry, killed workers, blocked and outside viewers, separate outings, time zones and day boundaries. In every race on an outing the harness saw at least one command waiting on a database lock. The two worker races (H33, B17) recorded no wait, so overlap is not shown there.

The API has no separate decline action. A host refuses by pausing, ending or not approving.

## 4. Product defect

A group that asks while the host has briefly paused joining can never ask again at that meeting revision, even after the host reopens. It reproduces through the booker and through the coordinator. The cause is a unique index, so it cannot be repaired in application code. The [unnumbered proposal](roam/refused-group-request/README.md) has the cause, reversible SQL, before and after results and the matching app change. It is **not fixed** in this branch.

## 5. Regression results

Separate from the scores above, on unchanged product code: 105 of 105 tests passed in six Roam, Shared Moment and capability files, and 1 of 1 in `tripReusableOuting.db.test.ts`. None were skipped.

## 6. Commands

```sh
cd docs/qualification/roam/heldout-dec18 && shasum -a 256 -c SHA256SUMS SHA256SUMS-b
cd ../../../../artifacts/api-server
export SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy
export HELDOUT_PG=postgresql://postgres@127.0.0.1:PORT HELDOUT_TEMPLATE=portava_local HELDOUT_PGRST=/path/to/postgrest
H=../../docs/qualification/roam/heldout-dec18
HELDOUT_OUT=first.json node --import tsx/esm $H/run.mjs
HELDOUT_BATCH=b HELDOUT_OUT=second.json node --import tsx/esm $H/run.mjs
node --import tsx/esm --test src/test/roamFeedRanking.test.ts src/test/roamOccurrenceAvailability.test.ts \
  src/test/roamDeliveryContract.test.ts src/test/sharedMoments.test.ts src/test/sharedMomentParticipation.test.ts \
  src/test/capabilityRegistry.test.ts
LOCAL_DB_URL=$HELDOUT_PG/DISPOSABLE_COPY node --import tsx/esm --test src/test/db/tripReusableOuting.db.test.ts
```

`HELDOUT_SETUP=file.sql` applies a proposal to the disposable copy first. `HELDOUT_DIR` runs another directory containing its own `expected.json` and `SHA256SUMS`.

## 7. Limits

- The database is a local PostgreSQL 17 copy of the migration chain from 2093. 795 of 797 files applied. 2970 and 3982 could not be replayed, `pg_cron` is a stub schema and the replay ran from a scratch copy.
- Identity is synthetic: the mounted routes accept a fixture token. Only the Roam router was mounted, with no real sign-in, gateway limits, push, payments or providers. PostgREST came from an earlier local lab.
- The 15 exact-tick journeys run on a mechanical copy of 50 functions whose clock calls read a settable clock. They do not prove how the installed functions order clock reads and lock waits. H38 and H39 test that on the untouched functions in real time.
- Trip, membership, block and stop changes are written as fixtures in SQL, not through their own routes.
- A direct request to a published outing needs a reviewed card. The harness does not issue one and no frozen step tries it. Discovery cards, early backup and last call are not covered.
- The app was not run on a simulator or device. The panel gap in section 4 was found by reading the code.

### Hosted regression verification

The Roam Linux regression workflow runs the 70 previously consumed scenarios twice on separate Ubuntu runners with disposable PostgreSQL clusters. It compares the results against the recorded 65 matches and five known oracle discrepancies and retains the raw failures. The local self-test accepted both recorded batches and rejected 18 mutations. Hosted results for 6b60c992b are below. These runs measure repeatability only and cannot count as a fresh independent evaluation.

### First two Linux replays at 6b60c992b

[Runner one](https://github.com/portava/portava.app/actions/runs/50261949743/job/155022559881) and [runner two](https://github.com/portava/portava.app/actions/runs/50261949743/job/155022559466) used different PostgreSQL cluster identifiers. Each completed 70 journeys and 716 steps. Both recorded the same five known discrepancies (H21, T01, T02, T05, B05). Both failed the stricter raw history check on H39. T05 also differed between Linux runs. The raw fingerprints differed between runners for H35, T05, B09 and B18.

The observer enumerates parties without SQL ordering. Its state fingerprint includes JSON object insertion order. The first hosted artifacts lack step states, so key ordering is a possible explanation only. The next run records state values separately from HTTP replies and compares ordered JSON with structural equality even on a failed replay. A baseline failure still fails the job. Do not revise the frozen expectations from these observations.

### Linux histories at 5f2993f74

The [two Linux replays and comparison](https://github.com/portava/portava.app/actions/runs/50269532185) failed. Both replays recorded 70 consumed journeys and 716 steps on separate PostgreSQL clusters. Each recorded the five known discrepancies H21, T01, T02, T05 and B05. The comparison stopped at H39 before reporting the T06 fingerprint change.

The [original synthetic states](roam/heldout-dec18/baseline-states.json) were extracted from the original run1 traces without any transport replies. Their serialized fingerprints match the frozen first-run.json exactly, H39 at `4d72d2232c7637a6` and T06 at `17e2667d90cdf26e`. Both Linux artifacts differ only in object key order on H39 steps 6–8 and T06 steps 5–12. Running H39 locally with different PostgreSQL scan plans also changed the order of party names without changing the values.

The comparison now checks each artifact against its own fingerprint and the original states against the frozen fingerprints before allowing structural equality for these two cases. It still compares array order and every value. With GITHUB_SHA set to the full run revision, `node regression.mjs --compare roam-linux-one roam-linux-two` passed on the downloaded artifacts. Changing the last remaining seat count and regenerating the artifact fingerprint failed for each case separately. Run `node regression.mjs --self-test` for the fixture checks. This changes the comparison only. It leaves the frozen runner, results and expectations intact.

Both Linux public-card probes independently reproduced [the pre-start refusal](roam/independent-388/README.md#installed-function-probe-at-094e99012). A started outing accepted the request as pending. The future outing reported canRequest but supplied no matching reviewed card and refused the request. The 88 independent inputs remain unscored.

### Follow-up on T04 and T05

[Linux replay one at ca50e8dc2](https://github.com/portava/portava.app/actions/runs/50275821613/job/155069342243) flagged T04 steps 3–6 and T05 steps 3–15. Both artifacts from run 50269532185 independently reproduce the frozen T04 and T05 fingerprints `29c9a877fa928364` and `6cb1933f80749e95`. The new replay has identical values and array order at every step. Only object key order differs. The comparison now uses the synthetic states from the earlier first Linux artifact for these two cases too. The self-test rejects changed seat counts for all four histories. T05 still has its recorded discrepancy. The public-card probe again refused the pre-start request.

### Linux replay of the upcoming card change

At `ad229d2e4`, [job one](https://github.com/portava/portava.app/actions/runs/50297087421/job/155141441053) and [job two](https://github.com/portava/portava.app/actions/runs/50297087421/job/155141441616) each passed the regression gate. Both public card reports show an upcoming card before start and a live card after start. Each request returned pending. This supersedes the earlier pre-start refusal for these synthetic probes.

I downloaded the two artifacts separately and ran [the comparator](roam/heldout-dec18/regression.mjs) with the recorded revision. It verified distinct PostgreSQL clusters and checked both sets of histories. Each runner produced 547 steps in 50 journeys and 169 steps in 20 journeys. Both recorded the same five previously known mismatches (H21, T01, T02, T05 and B05). Between runs, state values differed in H02, H03, B09 and B16. T05 and T06 differed only in object key order. The comparator accepted these differences under the regression rules. These are consumed batches. This does not establish an independent grade or verify later revisions.

| First state difference | Runner one | Runner two |
| --- | --- | --- |
| H02, step 6 | Parties of five and four approved | Parties of five, three and one approved |
| H03, step 4 | Five approved after the six-person withdrawal, one seat left | Five pending after withdrawal, six seats left |
| B09, step 2 | Two approved | Five pending |
| B16, step 11 | One pending party on P, link M set | Pending parties on O and Q, links L and N set |
