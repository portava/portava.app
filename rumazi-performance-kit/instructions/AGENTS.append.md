## Rumazi performance work

For performance tasks, read `rumazi-performance-kit/docs/WORKFLOW.md`, the current task, and the relevant existing product specification. Reuse existing instrumentation, tests and CI before adding new systems.

Re-read `replit.md` for current canonical paths. At the reviewed snapshot the mobile tree was `travel-buddy-standalone/` and API tree was `artifacts/api-server/`. They have separate dependency-install roots. Confirm current runtime pins and actual commands; do not assume old notes are current.

Work from measured bottlenecks. Define the metric, start/end events, environment, semantic requirements and acceptance thresholds before changing code. Save baseline and candidate commits, complete attempt ledgers and raw evidence. Treat missing measurements as NOT_RUN. Distinguish mocks, local database, staging, release device and production evidence.

Preserve access control, user/account separation, location consent/revocation, message durability, ranking/freshness requirements and existing release gates. Keep known cache invalidation bounds. Remove redundant work, not required behavior. Do not silently relax a performance target or correctness assertion to obtain a pass.

Use one implementer per bounded change, independent evaluation and separate worktrees for independent tasks. Isolate ports, fixture namespaces and services too. Timed runs need quiet, comparable resources.

For each experiment: profile, state the hypothesis, implement the smallest reversible change, validate behavior, measure under the frozen contract, independently confirm, retain or revert, and re-profile. Record failed attempts and remaining bottlenecks. Continue worthwhile authorized work; ask only for a genuinely missing decision or access needed to proceed.

Report actual speedup by journey/cohort. A 100x component win is not a 100x app win. A faster placeholder is not faster successful completion. Do not claim global optimality. Use the scoped acceptance report.
