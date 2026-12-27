#!/usr/bin/env python3
"""Compare complete, independently sampled latency cohorts; never run a benchmark.

Stdlib only. JSON input is a declared evidence ledger, not proof of authenticity.
See README.md before interpreting a result.
"""

from __future__ import annotations

import argparse
import json
import math
import random
import re
import sys
from datetime import datetime
from pathlib import Path


EXIT_CODES = {"VERIFIED_IMPROVEMENT": 0, "INVALID": 2, "INCONCLUSIVE": 3,
              "NO_DEMONSTRATED_IMPROVEMENT": 4, "NOT_RUN": 5}
LIMITATION = (
    "This comparison validates declared inputs and a bounded statistical criterion. "
    "It cannot authenticate measurements, detect omitted attempts outside the ledger, "
    "prove independence or semantic correctness, establish causality, or prove global optimality. "
    "Successful latencies are analyzed separately; every declared error and timeout is "
    "retained in attempt counts and failure gates. Independent raw-artifact review is required."
)


class Invalid(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise Invalid(message)


def keys(value, expected, label):
    require(isinstance(value, dict), f"{label}: expected an object")
    expected = set(expected.split())
    require(set(value) == expected,
            f"{label}: missing {sorted(expected - set(value))}; unexpected {sorted(set(value) - expected)}")


def text_value(value, label, minimum=1):
    require(isinstance(value, str) and len(value.strip()) >= minimum,
            f"{label}: expected a nonempty string (minimum {minimum} characters)")


def number(value, label, lower=None, upper=None, integer=False):
    require(type(value) in (int, float), f"{label}: expected a finite number")
    try:
        finite = math.isfinite(value)
    except OverflowError as exc:
        raise Invalid(f"{label}: number is outside the supported finite range") from exc
    require(finite, f"{label}: expected a finite number")
    if integer:
        require(type(value) is int, f"{label}: expected an integer")
    if lower is not None:
        require(value >= lower, f"{label}: must be at least {lower}")
    if upper is not None:
        require(value <= upper, f"{label}: must be at most {upper}")


def positive_derived(value, label):
    number(value, label)
    require(value > 0, f"{label}: derived value is not representable as a positive finite number")
    return value


def utc_date(value, label):
    text_value(value, label)
    require(value.endswith("Z"), f"{label}: expected UTC ISO-8601 ending in Z")
    try:
        return datetime.fromisoformat(value[:-1] + "+00:00")
    except ValueError as exc:
        raise Invalid(f"{label}: invalid date") from exc


def no_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f"Duplicate JSON key: {key}")
        result[key] = value
    return result


def reject_constant(value):
    raise Invalid(f"Non-finite JSON constant: {value}")


def load_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"),
                          object_pairs_hook=no_duplicate_keys, parse_constant=reject_constant)
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise Invalid(f"Cannot load {path}: {exc}") from exc


def validate_run(run, label):
    keys(run, "schema_version measurement_status data_origin contract environment provenance metrics", label)
    require(type(run["schema_version"]) is int and run["schema_version"] == 1,
            f"{label}: unsupported schema_version")
    require(run["measurement_status"] in ("MEASURED", "NOT_RUN"), f"{label}: invalid measurement_status")
    require(run["data_origin"] in ("real", "synthetic", "uncollected"), f"{label}: invalid data_origin")
    if run["measurement_status"] == "NOT_RUN":
        require(run["data_origin"] == "uncollected" and run["metrics"] == [],
                f"{label}: NOT_RUN must have uncollected origin and no measurements")
        return
    require(run["data_origin"] != "uncollected", f"{label}: measured data cannot be uncollected")

    contract = run["contract"]
    keys(contract, "id version confidence sampling metrics", f"{label}.contract")
    text_value(contract["id"], "contract.id")
    text_value(contract["version"], "contract.version")
    number(contract["confidence"], "contract.confidence", .90, .99)
    sampling = contract["sampling"]
    keys(sampling, "design analysis_unit justification independence_evidence", "contract.sampling")
    require(sampling["design"] == "independent_iid" and sampling["analysis_unit"] == "attempt",
            "Only independent IID attempts are supported. Paired, batched, clustered or serially "
            "correlated observations need a different analysis; do not relabel them.")
    text_value(sampling["justification"], "sampling.justification", 30)
    text_value(sampling["independence_evidence"], "sampling.independence_evidence")
    require(isinstance(contract["metrics"], list) and 1 <= len(contract["metrics"]) <= 20,
            "contract.metrics: expected 1 to 20 prespecified metrics")
    specs = {}
    for spec in contract["metrics"]:
        keys(spec, "id role scenario cohort semantic_endpoint unit timeout_ms planned_attempts "
             "min_successes min_improvement_fraction max_regression_fraction max_failure_rate "
             "max_failure_rate_increase", "metric contract")
        for field in ("id", "scenario", "semantic_endpoint"):
            text_value(spec[field], f"metric.{field}")
        require(spec["id"] not in specs, "Duplicate metric id")
        require(spec["role"] in ("primary", "guardrail"), "metric.role: primary or guardrail required")
        require(spec["cohort"] in ("cold", "warm"), "metric.cohort: cold or warm required")
        require(spec["unit"] == "ms", "Only latency in milliseconds is supported")
        number(spec["timeout_ms"], "timeout_ms", .001)
        number(spec["planned_attempts"], "planned_attempts", 200, 1_000_000, integer=True)
        number(spec["min_successes"], "min_successes", 200, spec["planned_attempts"], integer=True)
        number(spec["min_improvement_fraction"], "min_improvement_fraction", .001, .99)
        number(spec["max_regression_fraction"], "max_regression_fraction", 0, 1)
        number(spec["max_failure_rate"], "max_failure_rate", 0, .1)
        number(spec["max_failure_rate_increase"], "max_failure_rate_increase", 0, .1)
        specs[spec["id"]] = spec
    require(any(s["role"] == "primary" for s in specs.values()), "At least one primary metric is required")

    environment = run["environment"]
    keys(environment, "platform runner_id runner_description os_version build_mode network_profile "
         "dataset_id server_region load_profile toolchain_profile auth_profile", f"{label}.environment")
    require(environment["platform"] in ("ios", "android", "api", "web"), "Unsupported platform")
    require(environment["build_mode"] == "release", "Only release-build comparisons are accepted")
    for field, value in environment.items():
        text_value(value, f"environment.{field}")

    provenance = run["provenance"]
    keys(provenance, "run_id commit build_id started_at_utc ended_at_utc collector_name "
         "collector_version raw_artifact measurement_command", f"{label}.provenance")
    for field, value in provenance.items():
        text_value(value, f"provenance.{field}")
    require(re.fullmatch(r"(?:[0-9a-f]{40}|[0-9a-f]{64})", provenance["commit"]) is not None,
            "provenance.commit: full lowercase Git object id required")
    start = utc_date(provenance["started_at_utc"], "started_at_utc")
    end = utc_date(provenance["ended_at_utc"], "ended_at_utc")
    require(start < end, "Measurement end must be after start")

    require(isinstance(run["metrics"], list), f"{label}.metrics: expected a list")
    observed = set()
    for metric in run["metrics"]:
        keys(metric, "id scenario cohort semantic_endpoint unit attempts", "run metric")
        metric_id = metric["id"]
        require(isinstance(metric_id, str) and metric_id in specs, "Unknown metric id")
        require(metric_id not in observed, "Duplicate run metric")
        observed.add(metric_id)
        spec = specs[metric_id]
        for field in ("scenario", "cohort", "semantic_endpoint", "unit"):
            require(metric[field] == spec[field], f"{label}.{metric_id}: {field} differs from frozen contract")
        require(isinstance(metric["attempts"], list), "attempts must be a list")
        require(len(metric["attempts"]) <= spec["planned_attempts"], "More attempts than prespecified")
        for expected_id, attempt in enumerate(metric["attempts"], 1):
            keys(attempt, "sample_id status elapsed_ms result_valid error_code", "attempt")
            require(type(attempt["sample_id"]) is int and attempt["sample_id"] == expected_id,
                    "sample_id must be the contiguous attempt sequence starting at 1; retain failed attempts")
            require(attempt["status"] in ("ok", "error", "timeout"), "Unknown attempt status")
            number(attempt["elapsed_ms"], "elapsed_ms", .000001)
            require(type(attempt["result_valid"]) is bool, "result_valid must be boolean")
            require(isinstance(attempt["error_code"], str), "error_code must be a string")
            if attempt["status"] == "ok":
                require(attempt["result_valid"] and attempt["error_code"] == "",
                        "ok requires a validated semantic result and empty error_code")
                require(attempt["elapsed_ms"] <= spec["timeout_ms"], "ok exceeds the fixed timeout")
            else:
                require(not attempt["result_valid"] and bool(attempt["error_code"].strip()),
                        "Failures need result_valid=false and a nonempty error_code")
            if attempt["status"] == "timeout":
                require(attempt["elapsed_ms"] >= spec["timeout_ms"],
                        "A timeout must retain its observed elapsed duration, at least timeout_ms")
    # Missing metrics are handled as INCONCLUSIVE, never silently passed.


def nearest_rank(values, percentile):
    ordered = sorted(values)
    return ordered[max(0, math.ceil(percentile * len(ordered)) - 1)]


def summarize(metric):
    attempts = metric["attempts"]
    successes = [a["elapsed_ms"] for a in attempts if a["status"] == "ok"]
    elapsed = [a["elapsed_ms"] for a in attempts]
    counts = {status: sum(a["status"] == status for a in attempts) for status in ("ok", "error", "timeout")}
    return {"attempts": len(attempts), **counts,
            "failure_rate": (counts["error"] + counts["timeout"]) / len(attempts) if attempts else None,
            "successful_p50_ms": nearest_rank(successes, .50) if successes else None,
            "successful_p95_ms": nearest_rank(successes, .95) if successes else None,
            "all_attempt_elapsed_p50_ms": nearest_rank(elapsed, .50) if elapsed else None,
            "all_attempt_elapsed_p95_ms": nearest_rank(elapsed, .95) if elapsed else None}, successes


def bootstrap_ratio(baseline, candidate, resamples, alpha, rng):
    ratios = []
    for _ in range(resamples):
        b = rng.choices(baseline, k=len(baseline))
        c = rng.choices(candidate, k=len(candidate))
        ratios.append(positive_derived(nearest_rank(c, .95) / nearest_rank(b, .95),
                                       "bootstrap p95 ratio"))
    return [nearest_rank(ratios, alpha / 2), nearest_rank(ratios, 1 - alpha / 2)]


def compare(baseline, candidate, allow_synthetic=False, resamples=5000, seed=1729):
    report = {"schema_version": 1, "status": "INVALID", "reasons": [], "metrics": [], "limitations": LIMITATION}
    try:
        number(resamples, "resamples", 2000, 100000, integer=True)
        require(type(seed) is int, "seed must be an integer")
        validate_run(baseline, "baseline")
        validate_run(candidate, "candidate")
        if any(run["measurement_status"] == "NOT_RUN" for run in (baseline, candidate)):
            report.update(status="NOT_RUN", reasons=["At least one input has not been measured."])
            return report
        require(baseline["contract"] == candidate["contract"], "Frozen contracts differ")
        require(baseline["environment"] == candidate["environment"], "Controlled environments differ")
        for field in ("commit", "build_id", "run_id", "raw_artifact"):
            require(baseline["provenance"][field] != candidate["provenance"][field],
                    f"Distinct baseline/candidate {field} provenance is required")
        for field in ("collector_name", "collector_version", "measurement_command"):
            require(baseline["provenance"][field] == candidate["provenance"][field],
                    f"Measurement instrumentation differs: {field}")
        require(baseline["data_origin"] == candidate["data_origin"], "Data origins differ")
        synthetic = baseline["data_origin"] == "synthetic"
        require(not synthetic or allow_synthetic, "Synthetic fixtures are rejected unless --allow-synthetic is set")
        report["data_origin"] = baseline["data_origin"]
        report["provenance"] = {name: {k: run["provenance"][k] for k in ("run_id", "commit", "build_id", "raw_artifact")}
                                for name, run in (("baseline", baseline), ("candidate", candidate))}
        contract = baseline["contract"]
        report["contract_id"] = contract["id"]
        report["contract_version"] = contract["version"]
        report["analysis"] = {"method": "approximate independent IID percentile bootstrap of successful-attempt p95 ratio",
                              "confidence": contract["confidence"], "multiplicity": "Bonferroni across prespecified metrics",
                              "resamples": resamples, "seed": seed,
                              "failure_gates": "Observed finite-run failure rates; no population-rate confidence claim"}
        alpha = (1 - contract["confidence"]) / len(contract["metrics"])
        require(resamples * alpha / 2 >= 10,
                "Too few bootstrap draws for adjusted tail probabilities; increase --resamples")
        rng = random.Random(seed)
        maps = [{m["id"]: m for m in run["metrics"]} for run in (baseline, candidate)]
        incomplete = False
        uncertain = False
        failed = False
        rejected = False
        for spec in contract["metrics"]:
            item = {"id": spec["id"], "scenario": spec["scenario"], "cohort": spec["cohort"], "role": spec["role"]}
            report["metrics"].append(item)
            if any(spec["id"] not in m for m in maps):
                item.update(decision="INCOMPLETE", reason="Prespecified metric missing from an input")
                incomplete = True
                continue
            b, b_values = summarize(maps[0][spec["id"]])
            c, c_values = summarize(maps[1][spec["id"]])
            item.update(baseline=b, candidate=c)
            complete = all(s["attempts"] == spec["planned_attempts"] for s in (b, c))
            enough_successes = all(s["ok"] >= spec["min_successes"] for s in (b, c))
            if complete:
                failure_gate = (c["failure_rate"] <= spec["max_failure_rate"] and
                                c["failure_rate"] - b["failure_rate"] <= spec["max_failure_rate_increase"] + 1e-12)
                item["observed_failure_gate_passed"] = failure_gate
                if not failure_gate:
                    item.update(decision="REJECT", reason="Candidate fails observed error/timeout rate limits",
                                latency_evidence="NOT_ANALYZED" if enough_successes else "INCOMPLETE")
                    rejected = True
                    continue
            if not complete or not enough_successes:
                item.update(decision="INCOMPLETE", reason="All planned attempts and enough successful samples are required",
                            latency_evidence="INCOMPLETE")
                incomplete = True
                continue
            ratio = positive_derived(c["successful_p95_ms"] / b["successful_p95_ms"], "p95 ratio")
            speedup = positive_derived(1 / ratio, "p95 speedup")
            ci = bootstrap_ratio(b_values, c_values, resamples, alpha, rng)
            for bound in ci:
                positive_derived(bound, "p95 ratio interval bound")
            item.update(p95_candidate_over_baseline=ratio, p95_speedup=speedup,
                        p95_ratio_interval=ci, interval_confidence=1 - alpha,
                        latency_evidence="COMPLETE")
            target = 1 - spec["min_improvement_fraction"]
            guard = 1 + spec["max_regression_fraction"]
            if ci[0] > guard:
                item.update(decision="REJECT", reason="Evidence supports an excessive p95 regression")
                rejected = True
            elif spec["role"] == "primary" and ci[0] >= target:
                item.update(decision="NO_DEMONSTRATED_EFFECT", reason="Required p95 reduction is not demonstrated")
                failed = True
            elif (spec["role"] == "primary" and ci[1] >= target) or ci[1] > guard:
                item.update(decision="UNCERTAIN", reason="Interval does not establish the required effect or regression margin")
                uncertain = True
            else:
                item.update(decision="MEETS_CRITERIA", reason="Meets the prespecified finite-run latency and failure criteria")
        if rejected:
            status, reason = "NO_DEMONSTRATED_IMPROVEMENT", "A complete cohort definitively failed a prespecified guardrail."
        elif incomplete:
            status, reason = "INCONCLUSIVE", "Incomplete cohort(s); no accepted improvement claim."
        elif failed:
            status, reason = "NO_DEMONSTRATED_IMPROVEMENT", "One or more prespecified criteria were not met."
        elif uncertain:
            status, reason = "INCONCLUSIVE", "The confidence intervals do not resolve the required effect or regression margin."
        else:
            status, reason = "VERIFIED_IMPROVEMENT", "All prespecified criteria were met for the submitted measured cohorts."
        if synthetic:
            report["synthetic_test_outcome"] = ("meets_criteria" if status == "VERIFIED_IMPROVEMENT" else "does_not_meet_all_criteria")
            status, reason = "INCONCLUSIVE", "Synthetic self-test only; no real-world performance conclusion."
        report.update(status=status, reasons=[reason])
    except (Invalid, TypeError, KeyError) as exc:
        report.update(status="INVALID", reasons=[str(exc)])
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", help="Baseline evidence JSON")
    parser.add_argument("candidate", help="Candidate evidence JSON")
    parser.add_argument("--allow-synthetic", action="store_true", help="Self-test only; never returns verified status")
    parser.add_argument("--resamples", type=int, default=5000)
    parser.add_argument("--seed", type=int, default=1729)
    args = parser.parse_args(argv)
    try:
        report = compare(load_json(args.baseline), load_json(args.candidate),
                         args.allow_synthetic, args.resamples, args.seed)
    except Invalid as exc:
        report = {"schema_version": 1, "status": "INVALID", "reasons": [str(exc)], "metrics": [], "limitations": LIMITATION}
    print(json.dumps(report, indent=2, allow_nan=False))
    return EXIT_CODES[report["status"]]


if __name__ == "__main__":
    sys.exit(main())
