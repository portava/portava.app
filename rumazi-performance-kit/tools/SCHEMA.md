# Input schema, version 1

The executable validator in `compare_runs.py` is authoritative. Unknown keys, duplicate JSON object keys, booleans used as numbers, NaN and infinity are rejected. The supplied NOT_RUN template documents every top-level and contract field. The `contract` and `environment` objects must match exactly between baseline and candidate; do not change targets after viewing the candidate.

## Top-level fields

| Field | Required value |
|---|---|
| `schema_version` | Integer `1` |
| `measurement_status` | `MEASURED` or `NOT_RUN` |
| `data_origin` | `real`, `synthetic`, or `uncollected` |
| `contract` | Frozen object described below |
| `environment` | All fields shown in the template; nonempty strings |
| `provenance` | All fields shown in the template; nonempty strings |
| `metrics` | List of measured metric objects |

`NOT_RUN` requires `data_origin: uncollected` and `metrics: []`; it is never evaluated as evidence. A measured run cannot use `uncollected`. Only release builds and platforms `ios`, `android`, `api`, or `web` are supported.

## Frozen contract

The contract requires `id`, `version`, `confidence` (0.90 to 0.99), `sampling`, and one to twenty metric specifications. Sampling requires `design: independent_iid`, `analysis_unit: attempt`, a substantive `justification`, and an `independence_evidence` artifact reference. These are assertions for review, not automatically verified facts.

Each metric specification requires exactly these fields:

| Field | Constraint |
|---|---|
| `id` | Unique nonempty string |
| `role` | `primary` or `guardrail`; at least one primary per contract |
| `scenario` | Nonempty scenario identifier |
| `cohort` | `cold` or `warm`; define the actual cache/reset conditions in the contract's referenced evidence |
| `semantic_endpoint` | Identical start event, end event, and result validation definition |
| `unit` | `ms` |
| `timeout_ms` | Positive finite timeout, at least 0.001 |
| `planned_attempts` | Integer 200 to 1,000,000 |
| `min_successes` | Integer 200 through planned_attempts |
| `min_improvement_fraction` | 0.001 to 0.99; used to decide primary improvement |
| `max_regression_fraction` | 0 to 1 |
| `max_failure_rate` | 0 to 0.1 |
| `max_failure_rate_increase` | 0 to 0.1 |

## Measured metric object

Each `metrics[]` object has exactly `id`, `scenario`, `cohort`, `semantic_endpoint`, `unit`, and `attempts`. The first five fields must match that metric's contract specification. Every planned metric is required for a conclusive result.

Each `attempts[]` object has exactly:

| Field | Constraint |
|---|---|
| `sample_id` | Contiguous integer sequence 1, 2, 3, ... including all failures |
| `status` | `ok`, `error`, or `timeout` |
| `elapsed_ms` | Positive finite number, at least 0.000001 |
| `result_valid` | Boolean semantic-result validation outcome |
| `error_code` | Empty string for success; nonempty nonsecret code for errors/timeouts |

`ok` requires `result_valid: true` and elapsed time no greater than the fixed timeout. Failures require `result_valid: false`. A timeout retains its actual observed elapsed duration, which must be at least `timeout_ms`. Partial or absent samples provide incomplete evidence; an explicit guardrail violation in a complete cohort remains decisive even if another metric is incomplete. Extra samples beyond the frozen plan are invalid. Do not substitute fabricated values for failures, missing runs, or censored completion times. Derived ratios, speedups and interval bounds must also be representable as positive finite numbers; otherwise the result is `INVALID`.

## Provenance rules

`commit` is a full lowercase Git object ID of 40 or 64 hexadecimal characters. `started_at_utc` and `ended_at_utc` are ISO-8601 UTC strings ending in `Z`, with end after start. Both runs must use the same `collector_name`, `collector_version`, and canonical `measurement_command`. Each run needs a distinct `run_id`, `commit`, `build_id`, and `raw_artifact`. Keep commands and artifact references free of credentials and personal information.

The utility does not open or authenticate the raw-artifact reference. Another verifier must match the ledger to immutable collector evidence, verify source/build identity, and review result correctness and independence.
