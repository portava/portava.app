# Independent public Roam evaluation

The [frozen inputs](../../roam-independent-oracle-388/README.md) are unchanged. Run `node preflight.mjs` to inventory fixture inputs and `node --test *.test.mjs` for translation tests. Neither executes product journeys.

## Public card availability

All 48 authored sets (46 scored and two probes) and all 40 seeded sequences contain a pre-start request, including simultaneous commands in J05 and J26. Each fixture includes a cohost. Publication must start with an empty cohost list under migration 4234. The host invites and the recipient accepts through the separate 4248 operation.

The mobile openLivePlans call uses POST /api/roam/live-plans. Migration 4238 requires a started outing at or past its start, with late admission and enough seats. Migration 4234 requires a consumed review card for public requests and waitlist joins. The other card issuance paths require trip submission (4256) or an assisted offer (4236). Neither represents an ordinary independent traveler selecting the outing before start. A shared moment would change the fixture's public admission rules.

This source-level conflict affects every input set. No pass or failure is assigned. Verify the installed panel and publication functions on a disposable replay. Preserve the first unavailable card and the actual response. Do not mint a card, advance the clock to start, substitute another booking path or discard the affected journeys.

## Mapping before execution

One tick equals one minute from 2035-01-01 UTC. Symbolic intent keys have a stable UUID encoding independent of request terms. Real UUIDs pass through. Bind the original reviewed identifiers before the first send. The admission module contains the refusal table. Keep unfamiliar errors verbatim. The host view retains queue order. Traveler details use the owner's own receipt. The adapter cannot infer replay from repeated input, a next action from a reference answer, or occupied seats from an inactive listing's forced zero remaining count.

The translation modules are incomplete. The database and HTTP runner, assistance, calendar, concurrent commands and process interruption still need implementation and verification before scoring.
