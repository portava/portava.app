# Rumazi performance implementation kit

Prepared 26 December 2026 (Asia/Ho_Chi_Minh). Research and source review, with a portable comparison utility. No Rumazi runtime improvement has been measured by this kit's authors.

## Start here

1. Open the current Rumazi repository in Codex or Claude Code. Keep this folder as `rumazi-performance-kit/` at its root.
2. Give the agent `Rumazi_Codex_Claude_Master_Prompt.md` below. It contains the full execution instruction.
3. Have the agent merge `instructions/AGENTS.append.md` into the repository's existing instructions. Preserve applicable rules, hooks and CI. If needed, use the `CLAUDE.md` import described in `instructions/CLAUDE.append.md`.
4. Begin with baseline repair and the Wall feed experiments in `docs/BACKLOG.md`. Recheck every source observation against the current commit.
5. Keep real raw measurements and completed experiment reports under a project-approved evidence location. The included JSON is an empty template, not a result.

The folder is a workflow pack, not an installer. Nothing in it changes Rumazi merely by being extracted. It does not install a third-party framework, start traffic, change a database, merge a branch, or deploy an app.

## Contents

| File | Purpose |
|---|---|
| `Rumazi_Performance_Research_and_Implementation.md` | Research, recommendation and explanation for the owner and developer |
| `Rumazi_Codex_Claude_Master_Prompt.md` | Full instruction to begin implementation |
| `docs/WORKFLOW.md` | Shared execution loop for both coding tools |
| `docs/REPOSITORY_FINDINGS.md` | Current-source observations, historical evidence and important limitations |
| `docs/MEASUREMENT_CONTRACT.md` | Journeys, controls, statistics, guardrails and starting budgets |
| `docs/BACKLOG.md` | Ordered source-specific experiments and acceptance requirements |
| `docs/EXPERIMENT_TEMPLATE.md` | Record for each retained or rejected change |
| `docs/ACCEPTANCE_TEMPLATE.md` | Honest final performance acceptance report |
| `docs/scorecard.csv` | Blank owner-facing measurement ledger |
| `instructions/` | Small, additive agent instruction snippets |
| `tools/` | Python comparison utility, its README and tests |
| `examples/` | Input template; example data are not Rumazi measurements |

## Important interpretation

A statistically supported result is conditional on the supplied data being authentic and the experiment being valid. A script cannot verify those facts by reading JSON. Use independent review of raw traces and benchmark execution. `NOT_RUN`, missing services and unavailable handsets are explicit incomplete states.

A successful end state is: agreed journeys meet budgets; improvements reproduce; correctness and resource limits hold; investigated alternatives and remaining headroom are documented. It is not a proof that no conceivable future implementation could run faster.

## Research scope

Repository inspected: `portava/portava.app`, default branch snapshot `9cb623a50e2b8a7e01a7134c730f1c721cf6a599`. The mobile source is `travel-buddy-standalone/`; API source is `artifacts/api-server/`. Source review was read-only. Reported historical benchmarks are clearly separated from current measurements. No full repository build, physical-device run, live database benchmark, load test, or production rollout was performed during this research.
