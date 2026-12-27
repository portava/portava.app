# Ordered implementation backlog

These are source-supported hypotheses. No listed speedup has been measured. Recheck against current HEAD; retire an item already fixed.

## PERF-000 — trustworthy baseline and evidence labels

Inventory existing telemetry and performance commands. Add only missing release-build journey spans; the reviewed useScreenTiming hook is development-only. Repair stale benchmark descriptions. Keep the existing uncached structural Wall guard, but add explicit current-cache cold, warm and concurrent-miss cases. Count reads/writes separately from awaited serial depth. Bind any real-database label to a real reachable client and meaningful nonempty results.

Done when: baseline artifacts identify actual build/commit/environment, empty data cannot pass, unavailable live/device rows are NOT_RUN, errors remain visible, and the same runner/protocol can evaluate a candidate. Reuse current map and input protocols and preserve their existing requirements.

## PERF-001 — skip context work that cannot affect the page

Inspect WallProjectionService.attachContextThreads and ContextThreadService selection. Prove a saturated annotation window cannot yield a displayed thread and check whether gathering has required side effects. If safe, avoid those reads. Keep window progression, existing annotations, order and error semantics.

Evidence: semantic equivalence cases for zero/one/many allowed annotations, saturation and reopened windows; counters showing avoided work; fresh and warm end-to-end Wall comparison. Do not accept solely from a lower query count.

## PERF-002 — reuse and batch context facts

Make viewer-owned trip facts request-scoped; deduplicate repeated place/city facts and investigate bounded bulk loaders. Load facts independently while retaining ordered final selection. Do not turn per-request reuse into an unbounded global viewer cache.

Evidence: 5/20/50-item page scaling with repeated and distinct places; correct access/freshness/withheld-location behavior; serial depth and DB operations; whole-request p95. Preserve complete page/cursor semantics. Use current product-supported page sizes if they differ.

## PERF-003 — overlap independent Wall preparation

Map loadViewerContext dependencies and independent candidate-family loads in routes/wall.ts. Overlap independent work with a concurrency bound. Preserve dependent follow-graph stages, known/unknown state, membership withholding, degraded content lanes, rank snapshot and pagination horizon.

Evidence: critical-path traces and whole-request results at normal and target concurrency. Count unchanged queries honestly; demonstrate that concurrency does not overload pools or worsen p99/errors. A faster isolated request that harms target-load performance is not automatically retained.

## PERF-004 — batch scored-candidate analytics if traces justify it

Evaluate a bounded multi-row insert per ranking invocation or existing durable mechanism. Preserve event vocabulary, scored/served distinction, visibility, logging, retries and shutdown behavior. Check batch atomicity and partial-error effects. Do not claim synchronous savings from writes already dispatched asynchronously.

Evidence: completed write requests, accepted event count, failures/loss, DB pressure, concurrent tail latency and resource use. This can be worthwhile as a cost/capacity improvement even if screen latency barely changes.

## PERF-005 — cache-aware contention and invalidation

Measure simultaneous identical misses and revalidation contention in current cache helpers. Where useful, add scoped in-flight request coalescing while keeping generation/invalidation correctness. Do not simply extend 15-second flag or 30-second account/token bounds.

Evidence: cold/warm/concurrent-miss cases, multi-instance invalidation and revocation tests, bounded memory, error handling, hit ratio and latency under representative traffic.

## Subsequent priorities — rank using current traces

| Area | Candidate experiments | Required preserved outcome |
|---|---|---|
| Discovery | Remove duplicate/serial fetches, correct miss coalescing, sized provider results, cache coverage and stale revalidation | Relevant results, real freshness, privacy, provider fallback behavior |
| Database | Plans under actual roles, indexes matching filters/order/RLS, spatial subset queries, pagination | Same rows and permissions; acceptable write/storage cost |
| Feeds/media | Cell render profiling, virtualization/recycling, image variants and bounded prefetch | No blanking, recycled-state leaks or omitted media |
| Map | Viewport bounds, clustered/deduplicated features, static/dynamic layer separation, update coalescing | Required layers, floor/building/zone distinctions and location rules |
| Telegraph | Scoped subscriptions, batched updates, history pagination and reconnect efficiency | Durable ordered messages and established encryption/privacy behavior |
| Compass | Reuse valid retrieval, parallel independent tools, bounded context, useful streaming | Grounded answer quality, provenance/freshness and completed-task success |
| Startup | Deferred noncritical work, package/bundle audit, initial request graph | Useful first screen and accurate signed-in state |
| CI/development | Isolated worktrees, verified local commands, incremental checks and dependency caches | Required coverage, accepted changes, lower rework |

A library migration, database replacement or native rewrite becomes a candidate only if the residual measured bottleneck warrants its cost and parity risk. Do not launch it as the first performance task.
