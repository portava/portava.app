# Claude assignment · When can Trips prove a Trail cannot work?

A traveler can be asked to supply more information even when the confirmed stops and hard deadlines might already rule out the trip. Establish when a conflict is certain, fix only demonstrated cases, and preserve uncertainty everywhere else.

## Independent workspace

Use a fresh private export of `7e8a297ce` from `/Users/areyouok/build/rumazi-pr832` in `/Users/areyouok/build/rumazi-trail-proof-lab`. Record the full SHA. Use the existing Python review and replan adapter in `artifacts/api-server/runtime/trips-handoff/whole_trail.py` and its tests. Keep edits in this lab. Do not touch the original labs, shared checkout, mobile, Events, capacity, notifications, RAB, Payments, live services, SQL or feature flags. Keep ranking in shadow and live rescue off.

## Verified starting set

Read [the previous analysis](/Users/areyouok/build/rumazi-trail-feasibility-lab/work/REPORT.md), [occurrence corrections](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trail-occurrences/README.md) and [pickup corrections](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trail-conflicts/README.md). The previous repairs are already present. Preserve them.

Use `D=/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trail-occurrences`. The comparison evidence is its sibling `trail-conflicts`. Read its COMMANDS.md and measure.py. Direct all outputs, downloads and caches to your own lab. Validate source evidence against the existing manifests.

1. Deduplicate `window2.csv` by ID. Select scope `owner` and outcome `UNPROVEN_IMPOSSIBLE` (2,637). Remove the 437 matching IDs in `deferred-source.csv` because an imported ride might duplicate a required leg. Keep those cases as controls. The remaining **2,200** IDs, sorted lexically and each followed by LF, hash to `aa025985c45aed9b49bd5e675be2c18445a3e8e91c8d77ff46e4c1464f5b2b3c` with SHA-256. I checked each against the frozen jobs.
2. Replay the original concrete jobs and clocks from `$D/work/frozen/*/inputs.jsonl.gz` with the frozen independent answers. Preserve all original expectations. Report any baseline drift before proposing a change. Treat each mismatch as a question. The independent model can assume more than the product contract allows.
3. For each group, give a minimal example and a nearby feasible or genuinely uncertain control. Start where a fixed visit, mandatory passenger movement or firm return contradicts **confirmed** facts even if missing information resolves favorably. Show a short proof that all permitted completions fail. Otherwise retain NEEDS_INFORMATION and identify the missing fact. Preserve privacy in public explanations.
4. Apply a minimal fix to the existing owner only for proved cases. Check repeated places, ride identity, different passengers, overnight windows, waiting, prep and exact boundary seconds. Never infer an absent route, invent a calendar, certify an incomplete search or approve a booking. Leave the 511 ruling cases, 73 validation differences and sponsor, co-location and walking decisions unchanged. Keep the v2 reference, generator, answers and production thresholds intact.
5. Compare the same 37,608 distinct in-contract jobs and 2,440 mutations before and after, separately. Explain every changed verdict. Require zero newly false feasible or infeasible answers, no lost matches and no changes to excluded controls. Replay all changes through both whole review and replanning. Check the existing v2 day, three-stop, replacement, funded-option and 2,048 pickup fixtures on source and packaged code. Report runtime and any limitations.

## Deliver

Return a report with counts by cause, per-ID classification and evidence, minimized fixtures, separate test and repair patches, exact commands, raw results and hashes. A sound explanation for retained uncertainty is a valid result. No quota for changing verdicts. Leave integration and commits in the shared checkout to Codex.
