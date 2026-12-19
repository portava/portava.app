# Rumazi original and v2 upgrade status · December 17 snapshot

**Use the [current roadmap](codex-completion-roadmap.md#december-17-integration-review) for assignments.** This page preserves the counts and findings at `49e15a6a0`. Later local integration resolved the 14 conflicting paths. The roadmap tracks outstanding work once, including the release checks. Consult [P5](claude-post-r5.md#paid-replacement), [the RAB answer deadline](claude-post-r5.md#rab-deadline) and [W4](telegraph-w4-review.md) before assigning work from the original findings.

**88% of the tracked local checklist** is checked. **76% of the full checklist** is checked. This measures the [Codex roadmap](codex-completion-roadmap.md) through `49e15a6a0`. It includes evidence reviews, repairs and integrated contributions from both assistants. The master’s 37 requirements span many surfaces. There is no verified percentage for all production code or all app functionality.

I counted each roadmap checkbox once. Of 241 items, 183 are checked, 26 open items include local implementation, investigation or integration, and 32 open items primarily require device, deployment or external evidence. Mixed items stay in the local backlog. The local estimate is 183/209 and the full measure is 183/241. A small test and a large integration each count once. A checked review can still identify a blocker. See [every item and its classification](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-merge-completion-dec17/roadmap.csv) and [counting method](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-merge-completion-dec17/scope.py).

| Roadmap section | Checked | Local or mixed open | External open |
| --- | ---: | ---: | ---: |
| Integration and Claude review | 24 | 9 | 3 |
| Trips/Plan options and hours | 11 | 0 | 3 |
| Trips and Compass changes | 21 | 1 | 1 |
| Core and Roam recovery | 18 | 3 | 2 |
| Pulse and Discovery | 22 | 2 | 3 |
| Original app journeys | 81 | 8 | 20 |
| Performance and final qualification | 6 | 3 | 0 |
| Total | 183 | 26 | 32 |

## Claude handoffs

**Subsequent local integration.** [Candidate 0e2ca2bf3](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/integrated-main-dec17/README.md) resolves the trial merge and carries the operator repair. The following counts and conflict report describe the earlier snapshot. Shared release and target receipt checks remain open.

The [R5 register review](claude-r5-review.md) covers 116 records. At that review’s revision, 83 were marked completed by Claude. Of those, 33 were integrated and seven had equivalent behavior. Another 24 were absent from that candidate, five partial, eight evidence-only, four superseded, one unknown and one outside the app. Some absent entries are tools or alternative branches. Counting them as 24 missing features would overstate the work. These records overlap the roadmap and include RAB and Payments assignments outside it.

**Original merge hold at this snapshot.** The [later review of 394e9fc27](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-merge-completion-dec17/README.md) supersedes the earlier staging advice. Preserve main’s explicit admin recovery model. The isolated [operator patch](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-merge-completion-dec17/operator-review.patch) passed nine new regression cases that failed before the repair. It was awaiting integration at this revision. The [original trial merge](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-merge-completion-dec17/current-merge-tree.log) had 14 conflicting paths. That trial would retain 4366 without the stated 4365 prerequisite. Resolve that pair against the ledger and existing receipts. Keep the retired worker off.

## Remaining work in priority order

Use [the active checklist](codex-completion-roadmap.md) and its recorded decisions. The original action list is retained in Git history. For each entry compare the owner, affected files, inputs, environment and acceptance condition with existing evidence. Record a missing merge, an untested boundary or an outstanding release prerequisite separately from completed implementation.

## Local results at this snapshot

[Candidate tests](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-merge-completion-dec17/README.md) passed 216 event checks, 104 mounted tests, 24 planning checks and 16 repository checks. [Compass and Story](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-actions-story-dec17/README.md) passed 320 tests across 38 suites. The isolated merge passed 298 API tests before the proposed mobile repair. With the patch and fixture updates, it passed 108 mounted tests, 24 planning checks and the recorded type baselines. These runs share tests and must not be added together.
