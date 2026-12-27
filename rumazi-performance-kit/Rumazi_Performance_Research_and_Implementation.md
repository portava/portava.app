# Rumazi performance system
## Research, source findings and implementation plan

**Prepared:** 26 December 2026, Asia/Ho_Chi_Minh  
**Repository reviewed:** portava/portava.app  
**Snapshot:** 9cb623a50e2b8a7e01a7134c730f1c721cf6a599  
**Evidence status:** researched and source-reviewed; no new Rumazi runtime benchmark or optimization deployed in this work.

## 1. Recommendation

Use one continuous performance workflow: define the useful user outcome, measure it, identify the dominant avoidable work, implement a bounded change, independently verify it, and repeat on the new bottleneck. Run it with Codex or Claude Code using shared repository instructions and isolated worktrees. Make accepted, reproducible improvements the unit of progress.

For a named development framework, GitHub Spec Kit is the best starting fit for this proposal because its existing-project guidance emphasizes bounded changes and preserving the actual repository's constraints. The pack can also be used directly, with no framework installation. Superpowers is a strong alternative for execution discipline; GSD Core is useful for continuity across longer work; BMAD fits broader product/architecture initiatives. Choosing one primary process reduces duplicated planning and conflicting instructions. That choice is an engineering recommendation, not a measured framework comparison. [1–5]

The runtime half should follow the measurement practices used in production engineering: whole-journey observation, latency/error/saturation monitoring, realistic device and load cohorts, and active investigation of what the benchmark is actually measuring. [10–12]

The main finding from Rumazi's source is that it already contains substantial caching, telemetry, tests and performance protocols. The useful next step is to repair gaps in current evidence and remove demonstrably redundant or serialized work. The Wall feed provides concrete starting hypotheses. Adding a second generic architecture or a blanket cache layer would overlook that existing work.

## 2. What 100x means, and what proof can establish

A 100x latency improvement means the same defined outcome completes in one hundredth of the original time. It is a 99% latency reduction. It must refer to an exact metric, build, workload and environment. API latency, startup, scroll smoothness, server capacity and developer throughput are different quantities.

Large wins are possible for individual pathological operations. Supabase reports over 100x improvement for some large-table RLS queries after indexing. That is evidence of a particular optimization class, not a prediction that Rumazi has the same defect. [13]

Illustration only: if a screen takes 2,500 ms and one database stage accounts for 2,000 ms, making that stage 100x faster gives 500 + 20 = 520 ms, about 4.81x faster overall. Eliminating that stage entirely would give at most 5x while the remaining work is unchanged. For an unchanged workload, Amdahl's law gives the relationship below. This mathematical reference does not imply Rumazi needs GPU computing. [28]

`whole-workload speedup = 1 / ((1 - affected_fraction) + affected_fraction / local_speedup)`

This explains why the process must re-profile after every successful change. It also explains why multiplying unrelated improvements produces a fictitious app-wide number. Calculate the actual integrated journey instead. Do not add independent stage p95 values as if they were one trace.

No finite set of experiments proves that every future architecture, algorithm, provider, server or device would be slower. A strong practical report can establish which budgets are met, which changes improved the measured result, which alternatives were investigated, and what remaining headroom is constrained by cost, correctness or architecture. An inconclusive comparison is neither success nor evidence of optimality.

## 3. Systems others use

### Coding frameworks

| System | Verified purpose | Recommended use for Rumazi |
|---|---|---|
| GitHub Spec Kit | Structured requirements, plans and tasks, including adoption in an existing codebase | One small specification per performance initiative, with a frozen measurement contract |
| Superpowers | Planning, worktrees, implementation, debugging, tests and review through reusable skills | Alternative execution discipline when agents skip verification or make oversized changes |
| GSD Core | Milestone phases, persistent state and fresh-context delegated work | Longer programs where continuity and handoffs are the bottleneck |
| BMAD Method | Product, architecture and development workflows that adapt to existing systems | Changes spanning several Rumazi domains or unresolved product decisions |

These are maintainer-described capabilities. Their popularity and testimonials do not establish a 100x improvement. The original gsd-build/get-shit-done repository is archived and directs users to open-gsd/gsd-core; old installation advice should not be copied without checking current documentation. [1–5]

Avoid turning adoption into a project to specify every existing screen. Begin with the current measured problem. Preserve settled requirements and session authorization; a framework's default interview or design ceremony should not force repeated questions about already-decided work.

### Production engineering examples

**OpenAI:** its harness-engineering account describes an internal product built in an estimated one tenth of the manual coding time. The transferable practices are runnable isolated environments, repository-resident guidance, accessible observability and repeated review. This is a provider estimate of development time, not an app-speed benchmark or controlled productivity study. [6]

**Anthropic:** its Claude Code documentation distinguishes model instructions from tool-enforced checks. The practical lesson is to give the agent a check it can run and use executable tests/CI for completion conditions. A prompt saying “keep going until fast” is insufficient evidence. [7]

**Discord:** virtualization of a large server list reduced startup memory by 14% and startup time by 10% for users with more than 100 servers; chat optimization reduced slow frames by up to 60%. The results refer to different metrics and cohorts. This is a closer model for incremental Rumazi work than assuming the entire client must be replaced. [8]

**Shopify:** its 2026 Shop rewrite used coding agents and reported startup reductions of 23% on iOS and 50% on Android. The project also simplified features, so it is not a clean experiment showing a universal native-framework advantage. Its isolated tasks, feedback loops and parity review are useful; Rumazi needs its own evidence before considering a comparable rewrite. [9]

## 4. What the current Rumazi review found

The reviewed source declares Expo 54 and React Native 0.81.5, with a separate Express/Supabase API server. It already includes TanStack Query, Expo Image, MapLibre, Sentry and server-side OpenTelemetry dependencies. The canonical mobile folder is travel-buddy-standalone/; the API folder is artifacts/api-server/. Dependency presence does not establish production activation. [R1–R3]

### Measurement gaps

The mobile baseline document is based on a development-build process and leaves several screen values blank. Its useScreenTiming hook does no measurement outside development mode. Existing map and input-performance protocols have NOT RUN ledgers. These files identify missing evidence in the checked-in record, not proof that no measurements exist anywhere else. Extend current release telemetry where necessary and reconcile the records. [R4–R7]

### Concrete Wall experiment: unnecessary context gathering

The Wall attachment loop computes whether its context-annotation window is full, then still gathers context facts. The selector subsequently excludes candidates when the window is full. Within context gathering, a viewer's owned trips are fetched again for each qualifying item. This makes “skip already-disqualified work, then reuse request-scoped facts” a specific hypothesis grounded in source. It is not a measured speedup. [R8–R9]

Preserve the ordering of final selection: earlier annotations affect later capacity. Check whether gathering has required side effects before skipping it. A blanket concurrent loop could change behavior, while a two-stage fact-loading/ordered-selection design may preserve it.

### Concrete Wall experiment: request dependencies

Some viewer-context reads occur in successive try blocks even though their inputs are independent. Supplementary content-family loads also begin after the main candidate load. Trace and express those dependencies explicitly; overlap independent stages with a bounded concurrency level. Keep follow-graph unknown states, membership withholding, degraded lanes and cursor horizons correct. [R10]

### Concrete ranking experiment: analytics request volume

The shared ranker emits separate asynchronous analytics inserts per scored candidate by default, and the Wall retains that default. Evaluate batching when concurrent-load traces show pressure. Because these writes are not directly awaited by the response, eliminating many HTTP writes does not imply an equal reduction in user wait. Preserve scored-candidate versus served-impression meaning, failure visibility and event completion. [R11–R12]

### Historical benchmark caveat

W146 documents 346 database HTTP operations for a local September fixture. Its environment was not production and included an auth shim and missing tables. The current mock performance test also excludes real DB latency. Current feature-flag helpers now cache, although old explanations still describe uncached calls. These facts make a new accurately labeled baseline essential. [R13–R15]

The repository also contains tests with positive lower bounds on query expense or serial depth. If a legitimate optimization removes that work, replace the obsolete lower bound with meaningful proof that the real page still executes correctly. Do not keep needless work solely to satisfy a historical assertion, and do not weaken the test into an empty pass.

## 5. The proposed operating system

### One shared contract

Keep AGENTS.md short: canonical paths, actual commands, constraints, the workflow location and what “done” means. Use the supported CLAUDE.md import where needed so the two tools share the same instructions. Current Claude documentation also supports direct AGENTS.md loading in certain versions/configurations; confirm what the installed client actually loads. [16–17]

Keep detailed procedures, experiment records and source-specific notes outside the always-loaded instructions. The pack includes the additive snippets, so existing repository rules and hooks can be preserved.

### Bounded tasks and independent evaluation

Use a lead to select work and integrate results, a mobile worker, an API/data worker and an evaluator. These are responsibilities, not a requirement to pay for four simultaneous sessions. Start with only as much parallel implementation as the code boundaries and review capacity support.

Worktrees isolate files and branches. Ports, shared databases, fixtures, devices and hardware contention still need deliberate isolation. Run timing comparisons without other workers compiling on the same measurement machine. [18]

Every task records a hypothesis, trace, scope, outcome definition, fixed comparison protocol and rollback. One worker owns the change. The evaluator checks the raw evidence, output equivalence and benchmark integrity. Another model's agreement is useful review, not independent empirical proof.

### The repeated loop

1. Capture the baseline for a meaningful journey and cohort.
2. Trace the longest dependency path and the largest avoidable work.
3. Choose one intervention with a plausible benefit exceeding its cost/risk.
4. Make the smallest reversible change and run relevant correctness checks.
5. Compare complete distributions under the frozen protocol.
6. Independently confirm and retain, revise or revert the change.
7. Re-profile the integrated build and select the next bottleneck.

Log failed and inconclusive experiments. Otherwise subsequent sessions repeat the same work and the apparent success rate becomes misleading. When a prerequisite is missing, finish independent tasks and mark the unavailable measurement explicitly.

## 6. What to measure across Rumazi

Measure cold launch to useful content, warm tab opening, Wall first page and pagination, Discovery search, map entry/pan, trip open/save, Telegraph acknowledgment/delivery, Passport, Compass useful/complete response and location-related flows.

“Useful” must be defined for each screen. Rendering a skeleton does not mean the requested content is ready. A local optimistic save is distinct from a durable save. A cached page can be usable quickly, but current permission/freshness requirements still govern it.

For each important journey report p50 (typical latency), p95 (the value at or below which 95% of observations fall), attempts, errors and timeouts. Use p99 only when its sample precision is meaningful. Keep cold/warm, device, city-density, network and load cohorts separate.

Proposed starting objectives include p95 <=100 ms for visible input feedback, <=300 ms for a valid cached tab, <=1,500 ms for first useful API-backed screen content on a declared network, and <=2,500 ms for cold launch on a declared supported cohort. These are planning proposals, not measured Rumazi results. Current stricter product requirements take precedence. Existing Wall/map protocol goals should be preserved and validated before replacing them.

Use release builds on physical iOS and representative Android hardware. React Native explicitly warns that development mode alters performance; Android Macrobenchmark provides a production-like route to startup/UI measurement. Native frame traces are needed for scrolling and map claims. [19–20]

Control fixture size, backend region, feature flags, permissions, cache/reset procedure, OS, thermal state, network and offered load. Preserve the baseline/candidate commit and build, the collector version and all raw attempts. Observe both the system and the test driver while measuring. [11–12]

## 7. Optimization order after the first Wall experiments

**Reduce redundant work and serial network waiting.** Trace duplicate requests, N+1 reads, unnecessary render-triggered fetches and optional sections that block useful content. TanStack's waterfall guidance explains why individually reasonable query placement can still serialize a screen. Reuse current query/caching infrastructure where possible. [21]

**Optimize database and geography using evidence.** Inspect costly plans with realistic data and the roles used in production. Match indexes to filters, ordering and permission predicates. Check spatial filtering and index-supported geographic queries rather than moving entire datasets to the phone. Preserve denied-access behavior and include index write/storage costs. A planner cost is not an end-to-end latency number. [13,22–23]

**Improve feed, image and map rendering.** Use traces to decide whether list recycling, lighter item rendering, display-sized images, bounded prefetching or smaller/differential map updates address the actual limit. Verify required layers and visible content. Current libraries already cover many of these capabilities; adoption and configuration need measurement.

**Bound subscriptions and background work.** Measure channel fanout, reconnect behavior and hidden-screen subscriptions. If the current transport is the limit, evaluate a scoped authorized alternative while retaining durable history, ordering and catch-up. Do not assume larger servers solve serialization or permission fanout. [24]

**Optimize Compass with quality gates.** Separate retrieval/tool execution from generation. Reuse valid evidence and overlap independent tools where it preserves results. Track useful first output and completed grounded answers, plus factual freshness and cost. A quicker low-quality answer is a different product result.

**Consider architecture changes last, when supported.** Database replacement, native rewrites and new caching services create migration and operating costs. First test whether the measured gain can be achieved by removing existing wasted work. Use a small prototype and parity criteria for any larger alternative.

## 8. Proof, uncertainty and stopping

For each candidate, freeze a minimum meaningful effect before measuring. A proposed default for a slow journey is 5% p95 improvement, sometimes combined with an absolute-ms threshold. This is an engineering policy to calibrate against noise and product importance.

Use a pilot to select an adequate confirmation plan. Alternate baseline/candidate runs across comparable conditions. Correlated frames, device sessions and time blocks require appropriate analysis; treating them as independent can overstate certainty. Retain all attempts. Fast errors and dropped work cannot improve the reported outcome silently.

A strong stopping report requires all agreed budgets to pass, completed correctness/resource checks, independent confirmation and investigation of the highest-potential remaining candidates. To support “a tested alternative offers less than a meaningful gain,” uncertainty must be narrow enough to exclude that gain. Merely failing to find statistical significance is insufficient.

Three unsuccessful attempts can justify a management decision to pause. They cannot establish that no possible solution is faster. Distinguish such a pause from technical acceptance. List unresolved opportunities, changed-cost options and untested environments so the next cycle can resume intelligently.

For capacity tests, choose a workload model that matches the claim. Fixed-arrival experiments should observe offered and completed traffic; closed-loop clients may lower their arrival rate as the server slows. This can hide overload. [25]

The report should say, when justified: “For the specified build and test matrix, the journeys meet their agreed budgets; retained changes reproduce; documented alternatives were evaluated; no tested remaining candidate demonstrated a material further gain under these constraints.”

## 9. Development speed is a second scorecard

Measure elapsed time from a task being ready to an accepted change, review minutes, rework, escaped regressions and cost per accepted improvement. Track build/test queue times to see whether agents have simply moved the bottleneck to integration.

Current DORA guidance uses five delivery measures covering lead time, deployment frequency, failed-deployment recovery, change failures and deployment rework. Use them alongside the Rumazi-specific measures, rather than counting generated lines or agents. [26]

Do not borrow a universal AI-productivity multiplier from studies or marketing. METR's 2026 follow-up explicitly describes selection and concurrent-time measurement problems that prevent a reliable current effect estimate. Rumazi's own accepted-work data is the relevant experiment. [27]

## 10. What is included and what is complete

The implementation pack supplies shared instructions, a complete master prompt, the experiment loop, the source audit, an ordered backlog, measurement and acceptance templates, a blank scorecard and a Python result-comparison utility. The utility has no external dependencies and runs no traffic. Its tests use synthetic data to validate software behavior.

The utility is deliberately narrow: it compares independent-sample latency ledgers with matching contracts/environment and complete declared attempts. It reports uncertainty and refuses to call synthetic or missing data a verified improvement. It does not authenticate logs, handle correlated device designs, certify reliability or prove global optimality. Its README documents these limits.

Completed here: primary-source research, targeted current-source inspection, reusable implementation material and validation of the comparison tooling. Outstanding execution: collect current release/device/staging baselines, implement the measured optimizations in the actual repository, run integrated confirmation and observe the authorized release. No current Rumazi speedup is claimed.

## Sources

Sources were accessed for this research on 26 December 2026. Framework descriptions come from their maintainers; runtime examples are first-party engineering reports. Proposed Rumazi design choices are this report's synthesis.

1. GitHub Spec Kit: https://github.com/github/spec-kit
2. Spec Kit existing-project adoption: https://github.github.io/spec-kit/how-to/existing-projects.html
3. Superpowers: https://github.com/obra/superpowers
4. GSD Core and migration notice: https://github.com/open-gsd/gsd-core ; https://github.com/gsd-build/get-shit-done
5. BMAD existing-codebase workflow: https://docs.bmad-method.org/existing-codebases/start-in-an-existing-codebase/
6. OpenAI harness engineering: https://openai.com/index/harness-engineering/
7. Claude Code best practices: https://code.claude.com/docs/en/best-practices
8. Discord mobile optimization: https://discord.com/blog/supercharging-discord-mobile-our-journey-to-a-faster-app
9. Shopify Shop migration: https://shopify.engineering/shop-app-migration
10. Google SRE monitoring: https://sre.google/sre-book/monitoring-distributed-systems/
11. Brendan Gregg USE Method: https://www.brendangregg.com/usemethod.html
12. Brendan Gregg Active Benchmarking: https://www.brendangregg.com/activebenchmarking.html
13. Supabase RLS performance: https://supabase.com/kb/troubleshooting/rls-performance-and-best-practices-Z5Jjwv
14. Supabase statement statistics: https://supabase.com/docs/guides/database/extensions/pg_stat_statements
15. Supabase query optimization: https://supabase.com/docs/guides/database/query-optimization
16. Codex best practices: https://learn.chatgpt.com/guides/best-practices
17. Claude shared instructions: https://code.claude.com/docs/en/memory
18. Codex worktrees: https://learn.chatgpt.com/docs/environments/git-worktrees
19. React Native performance: https://reactnative.dev/docs/performance
20. Android Macrobenchmark: https://developer.android.com/topic/performance/benchmarking/macrobenchmark-overview
21. TanStack request waterfalls: https://tanstack.com/query/latest/docs/framework/react/guides/request-waterfalls
22. PostgreSQL EXPLAIN: https://www.postgresql.org/docs/current/using-explain.html
23. Supabase PostGIS: https://supabase.com/docs/guides/database/extensions/postgis
24. Supabase Postgres Changes: https://supabase.com/docs/guides/realtime/postgres-changes
25. Grafana k6 workload models: https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/open-vs-closed/
26. DORA delivery metrics: https://dora.dev/guides/dora-metrics/
27. METR productivity update: https://metr.org/blog/2026-02-24-uplift-update/

28. Amdahl's law, NVIDIA best-practices reference: https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html#strong-scaling-and-amdahls-law

### Repository references

All links below pin the reviewed commit. They establish source/document content, not current deployment state.

- R1. [Canonical paths](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/replit.md)
- R2. [Mobile manifest](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/travel-buddy-standalone/package.json)
- R3. [API manifest](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/package.json)
- R4. [Mobile historical baseline](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/travel-buddy-standalone/docs/perf-baseline.md)
- R5. [Development timing hook](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/travel-buddy-standalone/src/hooks/useScreenTiming.ts)
- R6. [Map device protocol](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/docs/map/device-measurement-protocol.md)
- R7. [Input performance protocol](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/docs/architecture/input-intelligence-performance-protocol.md)
- R8. [Wall attachment loop](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/services/wall/WallProjectionService.ts)
- R9. [Context gathering](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/services/wall/ContextThreadService.ts)
- R10. [Wall route](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/routes/wall.ts)
- R11. [Shared ranking](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/services/ranking/DiscoveryRankingService.ts)
- R12. [Wall ranking caller](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/services/wall/WallRankingService.ts)
- R13. [W146 historical benchmark](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/docs/wall/measurement/W146-first-page-benchmark.md)
- R14. [Wall structural performance test](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/test/wallPerformance.test.ts)
- R15. [Flag cache helper](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/lib/featureFlags.ts)
- R16. [Hot-path cache implementation](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/artifacts/api-server/src/lib/hotPathCache.ts)
- R17. [Existing CI](https://github.com/portava/portava.app/blob/9cb623a50e2b8a7e01a7134c730f1c721cf6a599/docs/ci/README.md)
