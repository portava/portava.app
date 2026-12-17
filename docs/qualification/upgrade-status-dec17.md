# Rumazi original and v2 upgrade status · December 17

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

**Hold the merge.** The [later review of 394e9fc27](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-merge-completion-dec17/README.md) supersedes the earlier staging advice. Preserve main’s explicit admin recovery model. The isolated [operator patch](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-merge-completion-dec17/operator-review.patch) passed nine new regression cases that failed before the repair. It still needs integration. The [latest trial merge](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-merge-completion-dec17/current-merge-tree.log) had 14 conflicting paths. It would retain 4366 without the stated 4365 prerequisite. Resolve that pair against the ledger and existing receipts. Keep the retired worker off.

## Remaining work in priority order

1. **Integrate safely.** Reconcile the deletion contracts, preserve interrupted storage and Auth receipts, apply the reviewed session protections, and resolve migration 4320 and registration conflicts. Compare older Discovery and sign-in branches. Review Passport, analytics and earlier media evidence against the combined tree.
2. **RAB and Payments.** Stop Accept, Decline and Suggest committing after the response deadline during database waits. Rerun the three failing cases and sweep races. Integrate mixed funding, dispute and payout correction, and the paired withdrawal and replacement proposals. The frozen funding run matched 5/30 steps. The corrected fixture’s 30/30 does not close it.
3. **Trips, Compass, Core and Roam.** Exercise late execution, cancellation, interrupted acknowledgements and withdrawal across remaining owners. Verify seats, private calendars and financial receipts together. Close the gap between final review and the location grant. Recheck memory revisions during membership changes.
4. **Pulse, Discovery and original journeys.** Finish source and cache revocation, paging, account changes, impression and attribution checks. Verify Passport recommendations, legacy notification paging and cleanup at logout. Continue shared-card withdrawal, Safe Return, Telegraph interruptions, navigation and accessibility checks. Finish Android background upload compilation and six instrumentation cases.
5. **Performance and integration proof.** Investigate mixed-booking slowdown, Trips timing variation and Roam and Passport image costs. Rehearse migration and worker rollback with pending work on the combined candidate. Repeat independent reserved journeys and the required Linux comparisons.
6. **Release evidence.** Verify the actual target’s migrations, grants and policies, shared CI, historical Layover cases, provider outcomes, physical iOS and Android performance, offline recovery, accessibility, notifications and pilots. Check the installed iPhone signing profile separately from the archived beta profile. All RAB release gates remain open. Live rescue remains off and ranking stays in shadow mode.

## Latest local results

[Candidate tests](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-merge-completion-dec17/README.md) passed 216 event checks, 104 mounted tests, 24 planning checks and 16 repository checks. [Compass and Story](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-actions-story-dec17/README.md) passed 320 tests across 38 suites. The isolated merge passed 298 API tests before the proposed mobile repair. With the patch and fixture updates, it passed 108 mounted tests, 24 planning checks and the recorded type baselines. These runs share tests and must not be added together.
