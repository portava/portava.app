# Rumazi scoped performance acceptance report

Date/timezone:
Implementation commit/build:
Compared baseline:
Report status: NOT_RUN / INCOMPLETE / ACCEPTED_WITH_SCOPE / FAILED

## Scope and semantics

List exact journeys, meaningful completion events, supported device cohorts, networks, datasets, user roles, cache states, concurrency and correctness/freshness/resource requirements. Link the frozen contracts and current product specifications.

## Evidence ledger

| Journey/cohort | Baseline p50/p95 | Candidate p50/p95 | Speedup interval | Attempts/errors/timeouts | Budget | Evidence | Verdict |
|---|---|---|---|---|---|---|---|
| To populate | NOT_RUN | NOT_RUN | — | — | — | — | NOT_RUN |

Use a separate table for capacity, frame timing, memory, battery, cost and developer productivity. Do not blend them into one app-speed multiplier.

## Implemented and rejected experiments

List retained changes and independent confirmation. List failed, inconclusive, reverted and deferred alternatives. Explain changed harness assertions and show they still detect invalid/empty results.

## Remaining limits

Current critical path; known feasible opportunities; measured lower-bound assumptions; untested devices/data/load; external-provider dependencies; cost/freshness/architecture tradeoffs; exact missing evidence.

## Completion decision

A justified statement may read:

"For the listed commit and test matrix, the specified journeys meet their agreed budgets while preserving the recorded correctness and resource requirements. The documented candidates were evaluated; none of the tested remaining candidates demonstrated a material further improvement under the stated constraints. Uncertainty, excluded conditions and deferred tradeoffs are listed above."

Use that statement only when evidence supports every part. A wide interval is inconclusive. A timebox ending is not an optimum. Never certify that Rumazi cannot get faster under any possible implementation or condition.

## Regression and reopening

Required CI checks, release telemetry, owners, rollback triggers and conditions that reopen performance work: traffic/data growth, new feature, provider change, dependency/runtime change or cohort regression.
