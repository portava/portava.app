# Compass place buttons and local performance

December 17, 2026 · Local PR #832 · Base `6e1209a6f` · Tested through `046689b7e` · [Reproduction](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/COMMANDS.md) · [Raw evidence](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/README.md) · [SHA-256 checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/SHA256SUMS)

## Changes

- `6167ca870` integrated the [reviewed second Compass delivery](claude-dec17-final-deliveries.md#compass-buttons) and the three independent Save corrections. The existing [pick rail](../../travel-buddy-standalone/src/components/compass/CompassPicksSection.tsx) saves a place through Collections. An event opens its detail page. A Buddy opens their profile. The labels name the destination. RSVP, follow and booking decisions still belong to those destination screens.
- The correction prevents a read from overwriting a later acknowledged Save or retry. A confirmed reread clears a misleading failure prompt. A refreshed page can reuse a card while its save is pending. A different login or item gets a separate button. A refused batch never triggers a burst of individual reads. A failed mutation still reconciles the affected place. These cases use the existing account scope, authentication deadline and active-page checks.
- `6149e60d1` replaced a hardcoded Map center size with the existing 16-point token. The center offset and radius remain half its size. This fixed the [sizing guard](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/avatar-before.log) and [all 14 guard regressions](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/map-guard.log). [All 183 Map tests](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/map-handles.log) passed on a repeat with open-handle detection after the initial run reported worker teardown.
- `adebbf452` awaited 14 outstanding test interactions spanning ShareSheet, Highlight archive, Highlight pin and Wall analytics. [The original run](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/warnings-before.log) logged 15 React warnings. All 23 tests passed three times [without those warnings](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/warnings-repeated.log). No logging or assertions were disabled.
- `046689b7e` gave the [Compass teaching input](../../travel-buddy-standalone/src/components/compass/CompassRemembers.tsx) a persistent accessible name. The [old field failed](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/teach-label-red.log) lookup by name. [34 memory checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/teach-label.log) passed, including editing and submitting by accessible name.

## Collection reads

The existing [Collections API](../../artifacts/api-server/src/routes/collections.ts) now accepts one to eight distinct place UUIDs on `GET /api/users/me/saves?entity_type=place&entity_ids=...`. The [mobile service](../../travel-buddy-standalone/src/services/collections.ts) verifies every item ID, order and boolean. The single-item query and both mutation contracts remain available. Community bookmark IDs alone cannot establish membership in a private collection.

The existing foreign key in migration 0069 enables one join filtered by the authenticated owner. The response contains only the requested IDs and flags with private, no-store caching. Duplicate memberships count once per place. The read refuses an incomplete result, including more than 256 matching collection memberships. A failed batch leaves the saved state unconfirmed. No new table, index or stored result was needed.

| Eight displayed places | Previous individual reads | Page read |
| --- | ---: | ---: |
| HTTP requests per page | 8 | 1 |
| Collections queries per page | 16 | 1 |
| Median elapsed | 3.213 ms | 1.259 ms |
| p95 elapsed | 5.838 ms | 1.751 ms |

[Local comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/place-postgrest-stdin.log) used the Express router, PostgreSQL 17.11, PostgREST 16.6, synthetic login and 10,010 membership rows. After warmup, 20 alternating trials per approach compared the same eight IDs across two owners. The previous requests ran concurrently. Each result matched the expected owner-specific set. Timings cover local HTTP completion. The query count measures Collections data requests and excludes account checks. [The mounted regression](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/picks-requests-red.log) independently reproduced eight client reads before batching.

Deploy the additive reader before depending on multi-place state in a new client. An older server can refuse the plural query. Existing single-item reads and writes still work. Rolling the client back first is sufficient. No data conversion is involved.

## Verification and remaining work

- [API](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/collections-batch.log) passed 132 tests. [Focused mounted and service checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/place-refresh.log) passed 59. [The pinned run](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/frozen.log) passed 2,130 tests in 318 suites without React act warnings. An [intermediate run](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/related-final.log) encountered the new label test before the repair. Counts overlap.
- [API types](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/collections-types.log), [client types and guards](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/types-and-guards.log) and [16 repository checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/checks-final.log) passed under the existing limits. The API test baseline is 859 diagnostics in 112 files. Mobile has 132 in 50 files. The documentation target checker still counts 134 historical misses at its ceiling.
- [Reference comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/rank-replay.log) matched 226 shared v2 cases, 12 owner shadow cases and eight HTTP receipts. This reran the existing synthetic inputs. It does not prove fresh qualification, live behavior or Compass Save attribution. The place marker is private collection state. Verify any recommendation credit against the exact visible serving separately.
- [Component comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/changed-controls.csv) shows no remaining rule flags for Compass Picks, Why, Remembers or the shared PostCard. The static checker labels four PostCard controls as having no direct screen. The mounted tests cover the wrapper. Physical VoiceOver and TalkBack traversal, announcements and touch behavior are outstanding.
- [Strict scan](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/strict-final/REPORT.md) still exits 1. Of the [398 previously reviewed targets](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-button-integration/accessibility.csv), 164 are classified fixed, 211 remain open across 113 files and 23 need fresh source review. Six groups are partly open and seven need re-review. The minor fixes above sit outside that denominator.

All checks were local. Ranking remains in shadow. Live rescue remains off. No RAB release gate changed.

## December 23 rehearsal for recommendation outcomes

A private bookmark and recommendation credit have separate lifetimes. The latter requires the exact visible place recommendation. Neither a later serving of that place nor an item-only save supplies that identity.

The proposed service command locks the recommendation before checking withdrawal, writing an outcome or reversing the recorded ranking adjustment. The proposal lives in the [disposable SQL fixture](../../artifacts/api-server/src/test/db/fixtures/compassOutcomeProposal.sql). The [mounted API and database suite](../../artifacts/api-server/src/test/db/discoveryVisibleServe.db.test.ts) exercises both lock orders, rollback of each writer, duplicate delivery, every stage in isolation and as a chain, and a return to the previous writer. Hosted execution on the combined revision remains required.

Keep COMPASS_ATOMIC_OUTCOMES unset pending database review. The command has no numbered migration. A future cutover must drain both recording and withdrawal on old workers before enabling the setting with value 1 across the fleet. Older writers operate in separate transactions and can overlap the new command. Confirm the service role can execute the command and receives the expected result for a synthetic recommendation. A missing command or a lost response returns an error. Check stored state before retrying.

To revert, stop new outcome writes, drain active commands and restore the previous configuration across the fleet before removing the function. Preserve the outcome rows and their signed weight changes. Removing the function does not repair historical over-adjustments. The proposal also does not serialize unrelated writers of the same preference document.

### Repeat deliveries

Each feed or section response, including a cache hit, now registers fresh recommendation IDs before returning cards. Duplicates within one response share one ID. The previous receipt retains its visibility, withdrawal and ranking snapshot. Existing IDs remain readable. A cache hit with recommendations now requires one batched registration write. Measure the extra latency and row growth before rollout. A registration failure returns a temporary error. Chat issues new IDs when enriching untagged cards and retains IDs on already tagged cards.
