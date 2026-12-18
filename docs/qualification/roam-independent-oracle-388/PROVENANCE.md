# Provenance and independence statement

Author: Claude (Fable 5.2), one session, 18 December 2026. Base revision: `e124fac18b028d71a3de2d4c861ae5f88a12c94d` (`origin/rumazi/master-v2-upgrade` at pickup, confirmed against the remote). Branch: `claude/rc-roam-independent-oracle`.

## What the author read

| Document | Parts read | SHA-256 |
|---|---|---|
| Task 7 instructions, `07-independent-oracle.md` | all | `d62a2eee22a3363588efb8623bc0b8478fd3d5e9271d0ef52a81e3169954fa99` |
| `Claude-complex-assignments.md` | lines 1–12 (common instructions) and 91–98 (dependency and parallel-work guidance) only | `1e90b2a3e4d02316df4bb35ad888be0b531ce5e841ccc5b2e110cd3b12c8fd8e` |
| `Rumazi_Roam_Architecture_and_Algorithm_v8.pdf` | all 18 pages | `5c1d330f7a09f59c4d118a6b90230caf33602bb094604edf2215b85310518f1d` |
| `Rumazi_Master_Architecture_Algorithms_and_Implementation_v2_0.md` | lines 4274–4569 (Roam v8 chapter), 6544–6731 (reference store schemas; state and user-language contract; cross-system journeys), 3594–3612 (Roam data in the native owner adapters), 4704–4722 (Roam, RAB and partial service outcomes) | `839b3a8e2359f2f21b9cea3e2f5485780c274da94c6273f9e2e8b256816e56b4` |
| `Rumazi_Trips_Updated_Architecture_and_Algorithm_v1_0_3.pdf` | three excerpts: user actions and private calendars; the Roam request and hold row; duplicate Roam offers | `8efb564ad6bd20566886de91c8ce9fcd57fbb8897e49058b3f0b896efbc952b6` |

These are specifications of the product and of a separate Python reference sandbox. None is the application repository's implementation. `BOOKING_CONTRACT.md`, which the specifications cite, was not available and was not read.

## What the author did not read

- Any source, test, migration or fixture of the application.
- Anything under `docs/qualification/roam/`, including `heldout-dec18/` (earlier oracle, scenarios, expected and first-run files), and `docs/qualification/claude-roam-heldout-dec18.md`.
- `Rumazi_ROAM-01_Seat_Allocation_Audit_2026-12-10.md` and every other audit, result or evidence file.
- The 70 consumed journeys or any description of them.

The branch checkout is sparse: it contains this folder only, so no application file was present in the working tree.

## Exposure the evaluator should know about

1. **File names.** While locating the requirements the author listed file names under `docs/` that contain "roam". The names of the earlier held-out files were seen; their contents were not opened.
2. **One roadmap paragraph.** To identify roadmap item 388 the author read lines 384–392 of `docs/qualification/codex-completion-roadmap.md`. They state aggregate results of the earlier held-out sets (46 of 50 and 19 of 20 matched on macOS, five expectations classified as oracle errors, a separate refused-group retry fix). No scenario, expected value or failing case is described there.
3. **Reference-sandbox material inside the specification.** The master chapter names reference modules and summarizes the sandbox's own validation counts. It also describes one documentation walkthrough of the reference (a pending party of three edited to two, then checked in). Journey J07 edits a party from two to three and was written independently, but the similarity is disclosed.
4. **Assistant memory.** The session loaded an index of one-line project notes. Two lines mention Roam by name without behaviour. No note was opened. The earlier held-out sets carry "claude" in their file name, so earlier sessions of the same assistant family appear to have written them; nothing from those sessions was available in this one beyond the roadmap paragraph in item 2.
5. **Setup mistake.** A setup command was run in the shared `~/build/portava.app` checkout by mistake and narrowed its working tree to this folder's path. It was restored at once (`git sparse-checkout disable`; 11,104 tracked files present, status clean). No file content was displayed or read. `extensions.worktreeConfig` remains enabled in that repository's configuration.

## What was executed

Only the reference model and the package's own tools. The application was not built, started or queried. No database, network service or device was touched; the only network use was installing `fast-check` from the npm registry.
