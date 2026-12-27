# Agent guidance for this repository

Project rules, canonical paths and release gates are in `replit.md`. Read it first. It is the source of truth; this file adds to it and does not replace it.

## Performance work

For performance tasks, read `rumazi-performance-kit/docs/WORKFLOW.md`, the experiment card for the task under `rumazi-performance-kit/experiments/`, and the product specification for the journey. Reuse existing instrumentation, tests and CI before adding new systems.

Re-read `replit.md` for current canonical paths. The mobile tree is `travel-buddy-standalone/` and the API tree is `artifacts/api-server/`. They have separate dependency-install roots. Confirm current runtime pins and actual commands; do not assume old notes are current.

Work from measured bottlenecks. Define the metric, start and end events, environment, semantic requirements and acceptance thresholds before changing code, and commit that card before the change. Save baseline and candidate commits, complete attempt ledgers and raw evidence under `rumazi-performance-kit/evidence/`. Treat missing measurements as NOT_RUN. Keep the evidence classes apart: structural (in-memory fake), local real database, staging, release device, production.

Preserve access control, user and account separation, location consent and revocation, message durability, ranking and freshness requirements, and existing release gates. Keep known cache invalidation bounds. Remove redundant work, not required behavior. Do not relax a performance target or a correctness assertion to obtain a pass; if a change invalidates an existing test's assumption, fix that test in its own commit and have it reviewed on its own.

Use one implementer per bounded change, independent evaluation, and separate worktrees for independent tasks. Isolate ports, fixture namespaces and services too. Timed runs need quiet, comparable resources; when the machine is shared, interleave baseline and candidate and report intervals, not single runs.

For each experiment: profile, state the hypothesis, implement the smallest reversible change, validate behavior, measure under the frozen contract, independently confirm, retain or revert, and re-profile. Record failed attempts and remaining bottlenecks.

Report actual speedup by journey and cohort. A component win is not an app win. A faster placeholder is not faster successful completion. Do not claim global optimality. Use `rumazi-performance-kit/docs/ACCEPTANCE_TEMPLATE.md`.

### Things this repository will trip you on

- `docs/architecture/census-*.md` cite source lines by number. Edit cited files in place, pack additions onto existing lines or append at the tail, and run `pnpm run -s check:doc-citations`, `check:citation-targets` and `check:citation-symbols` from `artifacts/api-server`.
- A new API test file must be added to the single-line `test` script in `artifacts/api-server/package.json` (`check:test-registration`).
- The Wall benchmark is `artifacts/api-server/src/test/wallPerformance.test.ts`. `WALL_BENCH_LEDGER=<file>` writes its counts as JSON; `WALL_BENCH_DIAG=1` prints the round-by-round trace. Its depth is a depth of reads: the fake does not hold writes.
- The real-database Wall harness is `artifacts/api-server/src/test/wallFirstPageLiveDb.test.ts`. `rumazi-performance-kit/evidence/LOCAL-DB/README.md` says how it was stood up locally and what that does and does not show.
