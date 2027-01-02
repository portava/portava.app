# Claude handoff · Show only public Memories from the selected place

Use a clean isolated local branch from combined commit `613b546db441b48cc79ced9b220aaa6b0ad269ca` in `/Users/areyouok/build/rumazi-pr832`. Check for later equivalent work before editing. If already fixed, return its commit and matching evidence. Preserve all existing checkouts, local labs and the shared-link exit work from `f531a9165`.

## Reproduced on December 18

[Local HTTP results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/memory-location-dec18/location-loopback.log) and [synthetic cases](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/memory-location-dec18/probe-body.ts) show two passing unfiltered controls and eight failed filtered requests. A Paris request returned Rome and Paris. So did Oslo with zero matching rows. The real Express handler ran on loopback with the existing database doubles for both states of `memory_public_feed_projection_enabled`. The RPC double returns fixed rows. Run real local database tests to prove the SQL fix.

The [client](../../travel-buddy-standalone/src/services/memories.ts) already sends a canonical ID or city, plus country when present. The [GET /api/memories handler](../../artifacts/api-server/src/routes/memories.ts) at line 594 reads only limit and cursor. The fallback query has no place predicate. The [2338 projection](../../artifacts/api-server/src/migrations/2338_memory_location_precision.sql) accepts only viewer, limit and cursor. July commits `17f197cb9` and `621273d7a` added client behavior. Preserve it.

The [navigation audit](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-four-handoffs-dec17/after/report.md) also identified a name-only Memory that can open a blank heading and the general feed. Check [detail](../../travel-buddy-standalone/app/memory/[id].tsx), [strip](../../travel-buddy-standalone/src/components/MemoriesStrip.tsx) and the [location destination](../../travel-buddy-standalone/app/memory/location.tsx). Reproduce this case in a mounted test before changing the screens.

## One assignment with end-to-end acceptance

1. Scope the existing read before ordering, page limits and cursor selection in both supported modes. Keep the general feed contract intact when location parameters are absent. Honor canonical identity first, city otherwise, and any supplied country constraint. Never widen an invalid, contradictory or unknown selection into a general query. Check country alone, duplicate parameters, blank values, identical names with distinct IDs, cities across countries, Unicode and literal wildcard characters.
2. Match only the location precision already visible to this viewer on the public surface. Hidden or coarsened fields must never be inferable by filtering, result counts or cursors. Preserve public-only eligibility, exclusions, moderation, two-way blocks, viewer checks, saved state and withdrawal. Do not expose coordinates or fetch every row to filter in the client. Test a page full of newer unrelated rows before matching ones, tied sort times, pagination, retries and access changes between pages.
3. Retain historical text where allowed. A historical label alone cannot identify a place. With no usable location keep the label readable and inert. A malformed or unscoped location link must make zero feed requests. Give valid locations a nonblank accessible heading and a working exit with or without history. Preserve chip event handling. Verify that changing location, losing focus, switching users or withdrawing access retires stale rows, counts, cursors and late replies. Test both entry points with the actual service serialization.
4. Extend the existing fixtures to assert query arguments and returned rows. Keep the two controls passing, demonstrate the eight failed cases turning green, and exercise the projection in disposable local PostgreSQL. Do not hardcode a filtered RPC result as proof. Keep existing SQL and grants intact. If a migration is warranted, use an additive compatible change, check that 4377 is free before using it and supply a local rollback check. Leave 4376 for Codex. Report any shared registry edits separately.

## Checks and delivery

Add the new focused tests to these regression runs. From `artifacts/api-server` run

```sh
node --import tsx/esm --test src/test/memoriesPublicFeedPrivacy.test.ts src/test/memoryLocationPrecision.test.ts src/test/memoryProfileLocationProtection.test.ts
```

From `travel-buddy-standalone` run

```sh
node node_modules/jest/bin/jest.js --watchman=false --runInBand --runTestsByPath app/memory/__tests__/memoryDetail.social.component.test.tsx app/memory/__tests__/memoryDetail.session.component.test.tsx app/memory/__tests__/memoryDetail.exits.component.test.tsx app/memory/__tests__/memoryBrowse.routes.component.test.tsx
npm run -s typecheck
npm run -s typecheck:tests
```

Return branch, base and commit IDs, changed files, commands, raw before and after logs, database results and remaining limits. Work locally with synthetic data. Leave the Passport artwork task, account deletion, shared roadmap, census, ranking and release settings alone. Keep ranking in shadow mode, live rescue off and RAB gates open. No deployment, remote writes, push or merge.
