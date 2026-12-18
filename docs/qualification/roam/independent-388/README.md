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

The [ordinary command mapping](ordinary.mjs) publishes through HTTP and accepts the cohost invitation. A pre-start request uses the upcoming picker. At and after scheduled start it uses the live picker. A different party, meeting revision, venue, waitlist action or occurrence cannot substitute for the requested card. The adapter binds the original review before transmission and retains it across API process deaths. It reads queues as the host and membership as each traveler. It records missing calendar, assistance and offer observations as unavailable.

On December 18 this check passed locally on PostgreSQL 16.15 with PostgREST 16.8 against release, merged and shared CI with proposal G, each with 4388 applied. The following assertions ran on each copy.

- SIGKILL before route execution left zero pending seats. SIGKILL after commit and before the HTTP reply left two. The same intent replayed and a changed party size returned a key conflict.
- The cohost approved two seats. Two more parties requested two each. Both requests, and then both approval commands, were observed waiting on database locks in separate sessions before release. One approval succeeded and one returned a capacity refusal. Occupancy stayed at four.
- At the exact request close, admission was closed. A backwards clock change was rejected. After another API restart the original request could still be replayed. At the decision deadline pending seats fell to zero with four seats occupied.

The independent adapter still needs the assistance and calendar paths, provider observations, restart across deadlines and complete command coverage. These synthetic checks have no independent score. No frozen case has been submitted.
