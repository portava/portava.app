# Latency evidence comparison utility

This Python standard-library tool **does not run, load-test, or measure Rumazi**. It compares two supplied result ledgers. No result file in this pack contains Rumazi performance measurements.

## Use

From the kit root:

```bash
python3 tools/compare_runs.py path/to/baseline.json path/to/candidate.json
python3 -m unittest discover -s tools -p 'test_compare_runs.py' -v
python3 tools/compare_runs.py examples/run.NOT_RUN.template.json examples/run.NOT_RUN.template.json
```

The final command intentionally returns `NOT_RUN` with exit code 5. Populate two copies from actual, reviewed collector output. Changing the measurement label without collecting evidence is not a benchmark. See [SCHEMA.md](SCHEMA.md) for the strict input contract.

Output is JSON on stdout. Only `VERIFIED_IMPROVEMENT` returns exit code 0; `INVALID` returns 2, `INCONCLUSIVE` 3, `NO_DEMONSTRATED_IMPROVEMENT` 4, and `NOT_RUN` 5. Synthetic fixtures are rejected unless `--allow-synthetic` is set. Even with that flag they return `INCONCLUSIVE`, never a verified result. Their `synthetic_test_outcome` exists only to test the software.

## What the status means

`VERIFIED_IMPROVEMENT` means every prespecified criterion passed **for the submitted measured cohorts and their declared conditions**. It does not certify the app, authenticate a measurement, establish a universal 100x improvement, demonstrate production reliability, or prove that the app cannot get faster. A person or independent system must verify the raw artifacts, collector, semantic result checks, and provenance. The unit test named `test_fabricated_origin_cannot_be_detected_from_metadata` deliberately demonstrates that a dishonest origin label cannot be detected from metadata alone.

`NO_DEMONSTRATED_IMPROVEMENT` means a complete cohort failed a guardrail, or an otherwise complete comparison missed a required effect. A complete cohort's explicit guardrail failure takes precedence over insufficient successful latencies or another incomplete metric; the latency evidence is still marked incomplete when appropriate. It does not establish that the candidate has literally zero effect. `INCONCLUSIVE` includes missing metrics, partial runs, insufficient successes without a definitive failure, overlapping decision boundaries, and all synthetic self-tests. `INVALID` indicates an incompatible or malformed contract, environment, provenance, sample ledger, or numerically unrepresentable result.

## Analysis and limitations

The primary statistic is the nearest-rank p95 of **successful, semantically validated** attempts. The output also includes successful p50, all-attempt elapsed p50/p95, every attempt count, error counts, timeout counts, and observed failure rates. Errors and timeouts are not discarded: they stay in the ledger and can reject an otherwise fast candidate. A timeout is a censored completion, not a successful latency observation, so its elapsed duration is not treated as an actual completion in the successful p95.

The reported ratio is candidate p95 / baseline p95; speedup is its reciprocal. Independent nonparametric percentile bootstrap intervals compare those p95 values. The default is 5,000 resamples and seed 1729. Bonferroni-adjusted intervals account for the prespecified metrics in **this one comparison**. At least ten bootstrap draws per adjusted tail are required; increase `--resamples` for many metrics. This is an approximate statistical method, not an exact coverage guarantee, especially with discrete, heavy-tailed, or sparse-tail distributions.

Each primary metric must establish a reduction strictly greater than its minimum effect: the interval's upper bound must be below `1 - min_improvement_fraction`. Guardrail metrics must keep the upper bound at or below `1 + max_regression_fraction`. Candidate observed failure rate must meet its absolute ceiling and allowed increase over baseline. These failure gates concern the observed finite run; the tool does not calculate confidence limits for population failure rates.

**IID is a hard prerequisite.** This utility supports independent, identically distributed attempts, with explicit design justification and an evidence reference. It rejects paired/block/cluster designs. Merely writing `independent_iid` does not make device runs independent. Thermal drift, repeated-user sessions, batch effects, autocorrelation, changing load, or shared cache state can invalidate the intervals. Use a suitable paired, cluster, or block analysis outside this utility when those designs apply; do not relabel them to get a pass.

At least 200 successful observations per metric and complete prespecified attempt ledgers are required. That floor is a conservative software guard, **not a power calculation**. Estimate variance and sample requirements in a separate pilot; collect enough confirmatory data for the effect and tail precision that matter. Use fresh confirmatory samples after tuning, freeze the candidate first, and avoid optional stopping. The tool does not correct for repeatedly trying candidates until one passes. It neither tests p99 nor compares memory, battery, throughput, cost, data freshness, output quality, or authorization behavior; those require separate gates.

Release build, platform, runner, OS, network, dataset, region, offered load, toolchain, and auth profile must match exactly. Collector name, version and command must match. Baseline/candidate commit, build, run, and raw-artifact IDs must be distinct. Git worktrees isolate files, not hardware resources: run measurements without background builds or competing benchmark traffic.

## Self-test fixtures

The test module generates small, explicitly synthetic cohorts in memory. It tests a large effect, noise, a boundary effect, regressions, missing and partial samples, malformed numbers, error/timeout accounting, cold/warm mismatches, release-build restrictions, instrumentation changes, provenance, and the inability to authenticate fabricated labels. It does not collect real measurements or publish a purported Rumazi result.

The schema can detect missing *declared* attempts through sequential IDs and planned counts. It cannot detect observations omitted before the ledger was created. Raw collector logs and independent review remain essential.
