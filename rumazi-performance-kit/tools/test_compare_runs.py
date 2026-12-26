"""Synthetic unit tests only. No Rumazi measurements are collected or asserted."""

import copy
import json
import math
import random
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from compare_runs import compare, load_json, Invalid, nearest_rank


def fixture(candidate=False, factor=0.5):
    """All values here are deliberately generated test data, never app evidence."""
    rng = random.Random(47 if candidate else 19)
    spec = {"id": "discovery-cold", "role": "primary", "scenario": "discovery",
            "cohort": "cold", "semantic_endpoint": "open action to validated interactive first page",
            "unit": "ms", "timeout_ms": 10000, "planned_attempts": 240,
            "min_successes": 200, "min_improvement_fraction": .10,
            "max_regression_fraction": .05, "max_failure_rate": 0,
            "max_failure_rate_increase": 0}
    metric = {k: spec[k] for k in ("id", "scenario", "cohort", "semantic_endpoint", "unit")}
    metric["attempts"] = [
        {"sample_id": i + 1, "status": "ok", "elapsed_ms": rng.uniform(100, 200) * (factor if candidate else 1),
         "result_valid": True, "error_code": ""} for i in range(240)
    ]
    name = "candidate" if candidate else "baseline"
    return {"schema_version": 1, "measurement_status": "MEASURED", "data_origin": "synthetic",
            "contract": {"id": "SYNTHETIC-SELF-TEST-ONLY", "version": "1", "confidence": .95,
                         "sampling": {"design": "independent_iid", "analysis_unit": "attempt",
                                      "justification": "Synthetic independent generator for software tests only; no real measurements.",
                                      "independence_evidence": "SYNTHETIC-SELF-TEST-ONLY"}, "metrics": [spec]},
            "environment": {"platform": "api", "runner_id": "SYNTHETIC", "runner_description": "No app or device",
                            "os_version": "SYNTHETIC", "build_mode": "release", "network_profile": "SYNTHETIC",
                            "dataset_id": "SYNTHETIC", "server_region": "SYNTHETIC", "load_profile": "SYNTHETIC",
                            "toolchain_profile": "SYNTHETIC", "auth_profile": "SYNTHETIC"},
            "provenance": {"run_id": "SYNTHETIC-" + name, "commit": ("b" if candidate else "a") * 40,
                           "build_id": "SYNTHETIC-" + name, "started_at_utc": "2026-01-01T00:00:00Z",
                           "ended_at_utc": "2026-01-01T00:01:00Z", "collector_name": "synthetic-unit-fixture",
                           "collector_version": "1", "raw_artifact": "SYNTHETIC-" + name,
                           "measurement_command": "SYNTHETIC: generated unit-test data; no benchmark ran"},
            "metrics": [metric]}


class ComparisonTests(unittest.TestCase):
    def setUp(self):
        self.b = fixture()
        self.c = fixture(True)

    def evaluate(self, **kwargs):
        return compare(self.b, self.c, allow_synthetic=True, resamples=2000, **kwargs)

    def test_synthetic_rejected_by_default(self):
        self.assertEqual(compare(self.b, self.c)["status"], "INVALID")

    def test_large_synthetic_improvement_is_never_verified(self):
        result = self.evaluate()
        self.assertEqual(result["status"], "INCONCLUSIVE")
        self.assertEqual(result["synthetic_test_outcome"], "meets_criteria")
        self.assertNotIn("VERIFIED_IMPROVEMENT", json.dumps(result))
        self.assertGreater(result["metrics"][0]["p95_speedup"], 1.8)

    def test_noise_does_not_demonstrate_effect(self):
        self.c = fixture(True, 1)
        result = self.evaluate()
        self.assertEqual(result["metrics"][0]["decision"], "NO_DEMONSTRATED_EFFECT")

    def test_boundary_effect_is_uncertain(self):
        self.c = fixture(True, .90)
        self.assertEqual(self.evaluate()["metrics"][0]["decision"], "UNCERTAIN")

    def test_slow_candidate_is_rejected(self):
        self.c = fixture(True, 1.30)
        self.assertEqual(self.evaluate()["metrics"][0]["decision"], "REJECT")

    def test_not_run_template_nonzero(self):
        path = Path(__file__).parent.parent / "examples" / "run.NOT_RUN.template.json"
        process = subprocess.run([sys.executable, str(Path(__file__).with_name("compare_runs.py")), str(path), str(path)],
                                 capture_output=True, text=True, check=False)
        self.assertEqual(process.returncode, 5)
        self.assertEqual(json.loads(process.stdout)["status"], "NOT_RUN")

    def test_no_samples_is_inconclusive(self):
        self.c["metrics"][0]["attempts"] = []
        result = self.evaluate()
        self.assertEqual(result["status"], "INCONCLUSIVE")
        self.assertEqual(result["metrics"][0]["decision"], "INCOMPLETE")

    def test_missing_metric_is_inconclusive(self):
        self.c["metrics"] = []
        self.assertEqual(self.evaluate()["metrics"][0]["decision"], "INCOMPLETE")

    def test_partial_run_is_inconclusive(self):
        self.c["metrics"][0]["attempts"].pop()
        self.assertEqual(self.evaluate()["metrics"][0]["decision"], "INCOMPLETE")

    def test_timeout_remains_in_attempt_ledger_and_rejects(self):
        self.c["metrics"][0]["attempts"][0].update(status="timeout", elapsed_ms=10000,
                                                   result_valid=False, error_code="DEADLINE_EXCEEDED")
        item = self.evaluate()["metrics"][0]
        self.assertEqual(item["candidate"]["attempts"], 240)
        self.assertEqual(item["candidate"]["ok"], 239)
        self.assertEqual(item["candidate"]["timeout"], 1)
        self.assertFalse(item["observed_failure_gate_passed"])
        self.assertEqual(item["decision"], "REJECT")

    def test_fast_error_cannot_masquerade_as_speed(self):
        self.c["metrics"][0]["attempts"][0].update(status="error", elapsed_ms=.1,
                                                   result_valid=False, error_code="BAD_RESULT")
        self.assertEqual(self.evaluate()["metrics"][0]["decision"], "REJECT")

    def test_timeout_cannot_be_zero_or_shortened(self):
        self.c["metrics"][0]["attempts"][0].update(status="timeout", elapsed_ms=1,
                                                   result_valid=False, error_code="DEADLINE_EXCEEDED")
        self.assertEqual(self.evaluate()["status"], "INVALID")

    def test_gap_in_attempt_ids_is_rejected(self):
        self.c["metrics"][0]["attempts"][1]["sample_id"] = 3
        self.assertEqual(self.evaluate()["status"], "INVALID")

    def test_cold_warm_mismatch_rejected(self):
        self.c["metrics"][0]["cohort"] = "warm"
        self.assertEqual(self.evaluate()["status"], "INVALID")

    def test_contract_mismatch_rejected(self):
        self.c["contract"]["metrics"][0]["min_improvement_fraction"] = .01
        self.assertEqual(self.evaluate()["status"], "INVALID")

    def test_environment_mismatch_rejected(self):
        self.c["environment"]["network_profile"] = "different-network"
        self.assertEqual(self.evaluate()["status"], "INVALID")

    def test_semantic_endpoint_mismatch_rejected(self):
        self.c["metrics"][0]["semantic_endpoint"] = "loading skeleton shown"
        self.assertEqual(self.evaluate()["status"], "INVALID")

    def test_release_build_required(self):
        self.c["environment"]["build_mode"] = "debug"
        self.assertEqual(self.evaluate()["status"], "INVALID")

    def test_distinct_provenance_required(self):
        self.c["provenance"]["build_id"] = self.b["provenance"]["build_id"]
        self.assertEqual(self.evaluate()["status"], "INVALID")

    def test_same_instrumentation_required(self):
        self.c["provenance"]["collector_version"] = "new-version"
        self.assertEqual(self.evaluate()["status"], "INVALID")

    def test_missing_provenance_rejected(self):
        del self.c["provenance"]["raw_artifact"]
        self.assertEqual(self.evaluate()["status"], "INVALID")

    def test_failure_gate_precedes_insufficient_successes_with_full_ledger(self):
        for attempt in self.c["metrics"][0]["attempts"][:41]:
            attempt.update(status="error", elapsed_ms=1, result_valid=False, error_code="BAD_RESULT")
        item = self.evaluate()["metrics"][0]
        self.assertEqual(item["candidate"]["attempts"], 240)
        self.assertEqual(item["candidate"]["error"], 41)
        self.assertEqual(item["decision"], "REJECT")
        self.assertEqual(item["latency_evidence"], "INCOMPLETE")

    def test_complete_zero_failure_budget_rejects_one_timeout_despite_incomplete_metric(self):
        # Origin is deliberately relabeled solely to test the real-status decision branch.
        for run in (self.b, self.c):
            run["data_origin"] = "real"
            run["contract"]["metrics"][0]["planned_attempts"] = 200
            run["metrics"][0]["attempts"] = run["metrics"][0]["attempts"][:200]
            missing = copy.deepcopy(run["contract"]["metrics"][0])
            missing["id"] = "missing-metric"
            run["contract"]["metrics"].append(missing)
        self.c["metrics"][0]["attempts"][0].update(status="timeout", elapsed_ms=10000,
                                                   result_valid=False, error_code="DEADLINE_EXCEEDED")
        result = self.evaluate()
        self.assertEqual(result["status"], "NO_DEMONSTRATED_IMPROVEMENT")
        self.assertEqual(result["metrics"][0]["decision"], "REJECT")
        self.assertEqual(result["metrics"][0]["latency_evidence"], "INCOMPLETE")
        self.assertEqual(result["metrics"][1]["decision"], "INCOMPLETE")

    def test_partial_run_with_timeout_remains_inconclusive(self):
        self.c["metrics"][0]["attempts"].pop()
        self.c["metrics"][0]["attempts"][0].update(status="timeout", elapsed_ms=10000,
                                                   result_valid=False, error_code="DEADLINE_EXCEEDED")
        item = self.evaluate()["metrics"][0]
        self.assertEqual(item["decision"], "INCOMPLETE")
        self.assertNotIn("observed_failure_gate_passed", item)

    def test_guardrail_regression_is_not_hidden_by_primary_improvement(self):
        for run in (self.b, self.c):
            spec = copy.deepcopy(run["contract"]["metrics"][0])
            spec.update(id="map-cold", scenario="map", role="guardrail")
            metric = copy.deepcopy(run["metrics"][0])
            metric.update(id="map-cold", scenario="map")
            if run is self.c:
                for attempt in metric["attempts"]:
                    attempt["elapsed_ms"] *= 3
            run["contract"]["metrics"].append(spec)
            run["metrics"].append(metric)
        result = self.evaluate()
        self.assertEqual(result["metrics"][0]["decision"], "MEETS_CRITERIA")
        self.assertEqual(result["metrics"][1]["decision"], "REJECT")
        self.assertAlmostEqual(result["metrics"][0]["interval_confidence"], .975)

    def test_correlated_or_paired_data_rejected(self):
        self.c["contract"]["sampling"]["design"] = "paired_blocks"
        self.assertEqual(self.evaluate()["status"], "INVALID")

    def test_missing_independence_evidence_rejected(self):
        self.c["contract"]["sampling"]["independence_evidence"] = ""
        self.assertEqual(self.evaluate()["status"], "INVALID")

    def test_invalid_finite_positive_values_rejected(self):
        for value in (0, -1, math.nan, math.inf, True, "100"):
            with self.subTest(value=value):
                candidate = copy.deepcopy(self.c)
                candidate["metrics"][0]["attempts"][0]["elapsed_ms"] = value
                self.assertEqual(compare(self.b, candidate, allow_synthetic=True)["status"], "INVALID")

    def test_unrepresentable_derived_speedup_returns_json_serializable_invalid(self):
        for run, elapsed in ((self.b, 1e308), (self.c, 1e-6)):
            run["contract"]["metrics"][0]["timeout_ms"] = 1e308
            for attempt in run["metrics"][0]["attempts"]:
                attempt["elapsed_ms"] = elapsed
        result = self.evaluate()
        self.assertEqual(result["status"], "INVALID")
        self.assertIn("speedup", result["reasons"][0])
        json.dumps(result, allow_nan=False)

    def test_huge_integer_is_invalid_instead_of_overflowing(self):
        self.c["metrics"][0]["attempts"][0]["elapsed_ms"] = 10 ** 400
        result = self.evaluate()
        self.assertEqual(result["status"], "INVALID")
        self.assertIn("supported finite range", result["reasons"][0])
        json.dumps(result, allow_nan=False)

    def test_duplicate_json_keys_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "duplicate.json"
            path.write_text('{"a":1,"a":2}')
            with self.assertRaises(Invalid):
                load_json(path)

    def test_nearest_rank_definition(self):
        self.assertEqual(nearest_rank(list(range(1, 21)), .95), 19)
        self.assertEqual(nearest_rank(list(range(1, 21)), .50), 10)

    def test_fabricated_origin_cannot_be_detected_from_metadata(self):
        # Deliberately lying about origin tests a limitation, NOT measurement evidence.
        self.b["data_origin"] = self.c["data_origin"] = "real"
        result = self.evaluate()
        self.assertEqual(result["status"], "VERIFIED_IMPROVEMENT")
        self.assertIn("cannot authenticate", result["limitations"])


if __name__ == "__main__":
    unittest.main()
