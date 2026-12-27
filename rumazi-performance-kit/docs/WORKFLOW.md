# Shared execution workflow

This is the proposed operating procedure for Rumazi performance work. The research pack is not evidence that these steps have already run.

## 1. Discover the current environment once

Read current repository guidance, `replit.md`, the package manifests, CI documentation, current product specifications and the relevant source. Preserve existing behavior and already-authorized work. Record the HEAD commit, dirty state, runtime pins, lockfiles, build profiles, active flags and installed coding-tool versions. Keep uncommitted user work intact; use an isolated checkout when necessary.

Map the specific journey from user action through rendering, network, API, database and external providers. Inventory current instrumentation and benchmark coverage. Reconcile stale instructions instead of duplicating them. Do not spend the first iteration documenting every unrelated subsystem.

Document the commands that actually run. A command existing in package.json is not proof it passes. A skipped suite is not evidence that a requirement passed. Keep existing live-database target guards and require the measured environment to match the intended target.

## 2. Establish the measurement contract

Use `MEASUREMENT_CONTRACT.md`. Select one primary journey and metric per experiment; record companion correctness/resource metrics. Reconcile proposed budgets with current product specifications, retaining stricter approved requirements. Decide the meaningful improvement threshold and fixed measurement schedule before candidate results are inspected.

Capture cold, warm and cache-miss states separately. Use release builds on representative physical devices for user-experience claims. The existing mock and local database tests remain valuable for structural regression checks.

## 3. Capture a valid baseline

Run the selected correctness checks and representative benchmark at the baseline commit. Preserve all attempts, failures, timeouts, traces, dataset version and environment. Verify that useful content really appears and required features/permissions are active.

Check the benchmark while it runs: CPU, memory, queueing, connection pools, network and load-generator limits. Count reads and writes separately from serial awaited depth. Observe background work long enough to detect work merely shifted past response completion.

When a prerequisite is missing, mark that evidence row NOT_RUN and continue independent work. Do not convert a mock, simulator or empty dataset into the missing measurement.

## 4. Rank and assign experiments

Prioritize the fraction of a frequently used journey's delay that can actually be removed, supported by traces, against effort, risk and operating cost. Treat any numerical priority score as a planning aid, not proof.

Start with `BACKLOG.md` only where its hypotheses still match current code. Use one task card for one independently evaluable change. Assign ownership of shared interfaces and migrations. Schema/API/client dependencies proceed in order; unrelated profiling can run in parallel.

Recommended starting roles: one lead; one mobile worker; one API/data worker; one evaluator. Roles can be performed sequentially when fewer agents are available. One tool can implement and another review, but a second model is not a substitute for reproducible evidence.

Each active change gets its own worktree. Also isolate ports, build/cache directories where necessary, fixture records and service instances. Serialize timing runs and device ownership. Extra workers are useful only while accepted throughput improves without more integration/review delay.

## 5. Run one bounded experiment

Write the hypothesis and expected upper bound before implementation. Apply the smallest reversible change. Add or adjust meaningful tests that distinguish the relevant behavior; do not proliferate tests that simply mirror code.

Run relevant correctness checks before the expensive comparison. Compare baseline and candidate under the fixed protocol. Alternate or randomize run order where feasible. Retain all trial results and use an independent confirmation dataset/run after exploratory tuning.

A change is retained when the declared acceptance rule is met and companion constraints pass. Revert or revise a failed experiment. A smaller payload obtained by omitting required content, stale permissions, or degraded recommendations is a behavior change that must be evaluated explicitly.

If a successful optimization invalidates a test's historical positive lower bound on query work, replace that bound with a real-content/semantic check. Preserve upper regression limits and show why the new check still detects an empty or stubbed path. The evaluator reviews any change to the measurement harness separately from the product optimization.

## 6. Confirm the integrated result

Merge through the project's authorized review path, then rerun the targeted integrated checks. Individually successful changes may interact. Run the existing required CI gates; do not remove checks because they are slow. Improve their scheduling, dependency caching or meaningful partitioning only when necessary and without losing coverage.

For a release, use the existing staged rollout and rollback mechanisms. Compare release telemetry by build, device cohort, network and traffic mix. A local benchmark alone does not establish a production outcome. No deployment approval is requested merely to prepare a reviewable change; use the actual authorization already in force.

## 7. Repeat and close honestly

After each retained change, re-profile. The next limiting stage may differ. Keep progressing through worthwhile measured opportunities, including failed experiments that suggest a revised hypothesis.

An iteration is complete only when: current agreed budgets pass; required evidence exists; important remaining candidates have been investigated; uncertainty is sufficiently narrow for the claimed conclusion; and remaining cost, freshness, architecture or resource tradeoffs are documented. A time/budget limit is an administrative stop, not proof of optimality.

Use `ACCEPTANCE_TEMPLATE.md`. Reopen the optimization queue when new data, traffic, features, providers, devices or dependency versions change the performance envelope.
