# Rumazi repository findings

Reviewed 26 December 2026, snapshot `9cb623a50e2b8a7e01a7134c730f1c721cf6a599`. This is a targeted static review and document review. It is not a complete audit or a measurement of the deployed app. Recheck HEAD before implementation.

## Verified source structure

The current `replit.md` identifies `travel-buddy-standalone/` as the sole mobile source and `artifacts/api-server/` as the API source. The old mobile artifact tree is archived. Root and mobile dependency workspaces are separate. The root manifest pins pnpm 10.26.1; the mobile manifest declares Expo ~54.0.27, React Native 0.81.5, React 19.1.0, MapLibre React Native 11.3.6, Expo Image, TanStack Query, Sentry and SQLite integration. The API declares Express, Supabase, Drizzle, Redis, Sentry and OpenTelemetry dependencies. A dependency declaration does not prove a feature is enabled or correctly configured in production.

Sources: [canonical paths](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/replit.md), [root manifest](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/package.json), [mobile manifest](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/travel-buddy-standalone/package.json), [API manifest](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/package.json), [workspace](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/pnpm-workspace.yaml).

## Finding 1 — existing performance evidence has important gaps

The mobile baseline document describes a July 2026 development-build procedure, includes unfilled screen-timing rows, and labels some later figures as expected targets. `useScreenTiming` explicitly exits its callbacks outside `__DEV__`. It therefore cannot establish release performance through that hook. Other telemetry may cover individual features; its actual production coverage must be verified before adding anything.

The map device protocol and input-intelligence performance protocol include NOT RUN ledgers. These files acknowledge unavailable hardware/deployment prerequisites. Their existence is useful preparation, not successful certification. Their age means they do not prove nobody has measured the app elsewhere.

Sources: [mobile baseline](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/travel-buddy-standalone/docs/perf-baseline.md), [timing hook](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/travel-buddy-standalone/src/hooks/useScreenTiming.ts), [map protocol](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/docs/map/device-measurement-protocol.md), [input protocol](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/docs/architecture/input-intelligence-performance-protocol.md).

## Finding 2 — historical Wall costs are leads, not current production results

W146 records September 2026 local PostgreSQL/PostgREST measurements with a 150-post fixture and 346 outbound database HTTP operations per first page. The document explicitly excludes production claims; its environment also used an auth shim and lacked some tables. The current mock performance test measures structure and CPU work without real database latency. Its counter is incremented at `.from()` and includes writes, so calling it only a read count is misleading.

Current flag helpers use a bounded cache while older comments still describe uncached flag reads. The fake performance client is not automatically opted into that production cache. Replaying a historical table or a mock count as today's production cost would be invalid.

Sources: [W146 record](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/docs/wall/measurement/W146-first-page-benchmark.md), [structural test](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/test/wallPerformance.test.ts), [flag helper](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/lib/featureFlags.ts), [cache implementation](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/lib/hotPathCache.ts).

## Finding 3 — Wall context gathering has a concrete avoidable-work hypothesis

`attachContextThreads` walks items in order. It calculates whether the annotation window is saturated, then still awaits `gatherContextThread` for that item. The selector subsequently excludes every candidate when that window is saturated. The trip relevance reader also fetches the same viewer's owned trips for each qualifying item. Candidate readers already run in parallel within one gather, so adding a blanket Promise.all is not the first diagnosis.

First experiment: prove that skipping fact gathering for already-disqualified windows preserves required results and side effects. Then investigate request-scoped reuse of viewer facts and batched reads by distinct place/city. Preserve sequential selection, because earlier selections determine later window capacity. Evaluate repeated-place and distinct-place pages, failures, withheld location and privacy conditions.

Sources: [attachment loop](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/services/wall/WallProjectionService.ts), [candidate gathering and selection](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/services/wall/ContextThreadService.ts).

## Finding 4 — some Wall preparation stages can be investigated for overlap

`loadViewerContext` performs several independent reads in successive try blocks. A later follow-graph operation is dependent, so not every read is independent. The main post candidate load also finishes before independent supplementary content loads begin, although the latter's shown inputs are viewer/mode/cursor data.

Experiment: draw the actual dependency graph and overlap only independent stages with bounded concurrency. Keep partial-read, followGraphKnown, membership withholding, degraded-lane and cursor-snapshot semantics. Measure serial depth and whole-request latency. Equal total query count can still accompany a real latency reduction.

Source: [Wall route](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/routes/wall.ts).

## Finding 5 — ranking analytics create a batching opportunity under load

The shared ranker defaults to per-candidate scored analytics, each dispatched as a separate asynchronous insert. The Wall caller retains that default. Other ranking inputs already use batch readers; they should not be reimplemented.

Experiment: evaluate bounded multi-row analytics writes, retaining event contents, error visibility, correct scored-candidate versus served-impression denominators, and shutdown behavior. These inserts are not awaited directly by the response, so lower write count primarily suggests reduced resource pressure. It does not by itself establish an equal reduction in user wait. Batch partial failures require explicit treatment.

Sources: [shared ranker](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/services/ranking/DiscoveryRankingService.ts), [Wall caller](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/services/wall/WallRankingService.ts).

## Finding 6 — existing caches impose correctness limits

The hot-path module already defines token/account-state bounds of up to 30 seconds and flag-row bounds of 15 seconds, with earlier local invalidation and protections against stale fills. Those are current code-level semantics, not an endorsement of broader caching. Extending them changes revocation/flag responsiveness and cannot be counted as a free performance improvement. The shown flag helper fills after the awaited read; concurrent identical misses are a measurement candidate, not an established production bottleneck.

Discovery's repository memory also describes existing server/client caching, stale-while-revalidate and warmers. Its old external-provider timings are historical. The implementation agent must inspect current code and trace hit, miss, revalidation and provider-failure paths separately.

Sources: [cache](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/lib/hotPathCache.ts), [flag helper](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/lib/featureFlags.ts), [Discovery history](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/.agents/memory/discovery-perf-cache.md), [Explore history](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/.agents/memory/explore-perf-fixes.md).

## Existing command names worth reusing

These were found in source. They were not executed as part of this research.

| Working context | Command | Purpose / prerequisite |
|---|---|---|
| Repository root | `pnpm install --frozen-lockfile` | Root dependencies; use the repository's current Node pin |
| Repository root | `pnpm --dir travel-buddy-standalone install --frozen-lockfile` | Separate mobile workspace |
| Repository root | `pnpm run typecheck` | Root recursive type checks |
| Repository root | `pnpm --dir travel-buddy-standalone run typecheck` | Mobile checks and import-extension guard |
| Repository root | `pnpm run test:system-quality` | Existing selected cross-system suite; inspect current coverage |
| API directory | `node --import tsx/esm --test src/test/wallPerformance.test.ts` | Existing structural/mock benchmark; not production timing |
| API directory | `pnpm run test:wall-first-page-live-db` | Writes namespaced fixtures; requires the exact disposable target and current runtime guards |
| API directory | `pnpm run measure:input-latency -- --iterations 120` | Documented measured-endpoint runner; verify current script and deployment prerequisites first |

Read `docs/ci/README.md` and the existing target guards before exercising live or seeded suites. Missing dependencies or a skipped live arm is an incomplete result. A new performance workflow should strengthen the existing evidence chain, not replace mature correctness checks with a second generic test system.
