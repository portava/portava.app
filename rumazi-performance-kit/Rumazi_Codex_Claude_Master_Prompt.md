# Rumazi — master instruction for Codex or Claude Code

Paste the following instruction into the coding agent with the current Rumazi repository open. Keep this pack at `rumazi-performance-kit/` in the repository root. This is an instruction to perform implementation and measurement; the research pack itself has not changed or benchmarked the app.

---

Implement a continuous performance improvement system for Rumazi, then use it to deliver and verify the largest worthwhile improvements. Treat 100x as a stretch target for precisely defined bottlenecks, never as an invented app-wide result. Continue improving while evidence supports worthwhile gains. Report a scoped performance acceptance result; do not claim no conceivable implementation can ever be faster.

## Start from the current repository

Read current agent instructions, replit.md, relevant product specifications, package manifests, CI and existing performance documents. Inspect the current HEAD and preserve uncommitted user work. The research reviewed commit 9cb623a50e2b8a7e01a7134c730f1c721cf6a599; verify observations against the current source. At that snapshot the only mobile source was travel-buddy-standalone/ and the API source was artifacts/api-server/, with separate install roots. Follow the actual runtime pins and existing target/access guards.

Read rumazi-performance-kit/docs/WORKFLOW.md, MEASUREMENT_CONTRACT.md, REPOSITORY_FINDINGS.md and BACKLOG.md. Merge the concise instruction snippets into existing agent guidance; preserve useful project rules and hooks. Use a shared AGENTS.md contract and the documented CLAUDE.md import where needed. Keep the system light enough to reduce implementation time. Reuse existing instrumentation, tests and CI before adding new ones. Do not initialize several overlapping third-party coding frameworks.

## Build the baseline first

Record actual install, build, targeted correctness, profiling, fixture and benchmark commands. Run the required baseline checks and retain failed/skipped status honestly. Create real release-build journey measurements for launch, Wall/Pulse, Discovery, maps, trips, Telegraph, Passport, Compass and location-related flows as access allows. Add only missing coverage; the reviewed useScreenTiming hook is development-only.

Define meaningful start/end events, cohort, data, cache states, network, region, load, feature flags, quality/privacy constraints and budgets before evaluating a change. Reconcile suggested budgets with current approved product requirements. Preserve all attempts, errors, timeouts and raw traces. Mark unavailable measurements NOT_RUN, identify the exact prerequisite, and keep working on independent authorized tasks.

Separate structural/mock, local real-database, staging, physical-device release and production evidence. Historical W146 counts and old Discovery timings are leads, not current production results. Fix stale labels. Count database reads, writes and serial awaited depth separately. Verify real results and real services; empty maps/feeds or a fake backend cannot satisfy the real benchmark.

## Run the highest-value experiments

Profile the complete critical path. Prioritize avoidable work and serialized waiting that affect frequent user journeys. Recheck and, where still valid, start with these source-supported candidates:

1. Skip Wall context fact gathering when existing annotation-window rules guarantee no thread can attach, after checking required side effects and semantic equivalence.
2. Reuse viewer facts and batch/deduplicate context data per request; preserve ordered annotation selection, visibility, freshness and location rules.
3. Overlap genuinely independent Wall viewer/candidate stages with bounded concurrency while preserving partial-failure and pagination semantics.
4. Evaluate batching per-candidate ranking analytics under load, preserving event contents, scored-versus-served meaning, error visibility and shutdown behavior.
5. Measure current-cache cold/warm/concurrent-miss cases. Preserve local invalidation, generation checks and current revocation/flag bounds.

Then use fresh traces to choose among database plans/indexes, request waterfalls, Discovery provider/cache paths, list/image rendering, map updates, realtime subscriptions, startup and Compass tool execution. A framework or native rewrite needs evidence that its expected gain warrants its scope and parity cost.

## Execution discipline

Use one bounded experiment card per change. State the hypothesis, expected affected fraction, owned files, dependencies, exact protocol, minimum meaningful effect and rollback. Have one implementer own it and a separate evaluator review the result. Parallelize independent analysis or nonoverlapping implementation in worktrees; isolate ports, data and services too. Serialize timed runs on shared hardware/devices. Worktree isolation alone does not isolate a database or CPU.

For every experiment: capture baseline; make the smallest reversible change; run meaningful correctness checks; compare under the frozen protocol; confirm on independent evidence; retain, revise or revert; log the decision; re-profile the integrated result; take the next measured bottleneck. Keep unsuccessful and inconclusive experiments. Do not optimize the benchmark or change thresholds after seeing results. If a valid optimization invalidates a historical lower-bound assertion, replace it with a real-content/correctness check and have that harness change reviewed separately.

Use the included comparison utility only for the independent-sample latency designs its README supports. Correlated device/session/block data require suitable analysis. No JSON label authenticates measurements. Review raw artifacts and collector execution independently. Check errors, memory, battery, payload, freshness, answer quality and cost separately.

## Preserve required behavior

Keep access control, account separation, blocked/private content rules, trip membership, location consent/revocation, message durability, established encryption behavior, ranking/relevance, pagination and required analytics correct. Do not count disabled functionality, unauthorized stale data, dropped events, faster error responses or a loading skeleton as a performance improvement. Measure cached perception and fresh/durable completion separately.

Use the existing required CI and authorized merge/release path. Prepare reviewable changes fully before any final release approval that is actually required. Continue within the authorization already provided; do not repeatedly ask to perform routine investigation, reversible fixes or verification. Stop only for an unresolved material product tradeoff, missing access, an applicable approval gate, or a documented experiment/resource limit. Keep administrative stops distinct from technical completion.

## Required final deliverables

Produce the current baseline, before/after scorecard by journey/cohort, raw evidence, exact commands, retained and reverted experiments, meaningful test results, independent review, resource/cost effects, remaining bottlenecks and a rollback plan. Use ACCEPTANCE_TEMPLATE.md. Show the next limiting stage after each accepted change. Measure development time, review effort and rework separately from app runtime.

Do not mark the program complete until agreed journeys pass the current budgets and required evidence exists, or report precisely which rows remain incomplete and why. A defensible conclusion is that specified budgets are met and the evaluated remaining candidates did not demonstrate a material further gain under declared conditions. Do not certify universal optimality.

Begin with PERF-000, then proceed into the first validated Wall experiment without stopping at a plan.
