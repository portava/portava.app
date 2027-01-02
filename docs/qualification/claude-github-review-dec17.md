# Claude’s GitHub publication · December 17, 2026

GitHub confirmed all 19 review heads in [portava/portava.app](https://github.com/portava/portava.app). The [original publication](/Users/areyouok/build/rumazi-claude-handoffs/20261218T0135Z-claude-github-publication/INDEX.md) and its three checksums match the files received. The [local reconciliation](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-github-dec17/README.md) covers the 116 R5 IDs once each, plus eight later rows. [Every task](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-github-dec17/tasks.csv) retains the published status, aliases, prior Codex finding, references and limits. The [comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-github-dec17/paths.csv) covers 479 file comparisons across 435 distinct paths. The 19 ranges contain 70 commit occurrences and 68 distinct commits. The two Payments histories share `2617f74b0` and `3a6f4bc27`.

The inspection used PR checkout `1472c61d8` and combined checkout `5505f3537`. The combined checkout contains [main](https://github.com/portava/portava.app/commit/9cb623a50e2b8a7e01a7134c730f1c721cf6a599), [PR 832](https://github.com/portava/portava.app/pull/832) and the earlier [merge](https://github.com/portava/portava.app/commit/394e9fc276202c93dafd8e9072d80670fc7c522e). The newer local commits are separate from the remote PR head `8ed92cf69`. The review fetched branches without switching the app checkout. It published no changes.

## Interpreting the index

| Claude’s publication label | Rows | What the comparison establishes |
| --- | ---: | --- |
| Integrated | 44 | 42 point to app history in the combined tree. Passport focus is present locally at `466998a83`. The remaining one is the separate [launch site](https://github.com/portava/rumazi-launch/commit/d03f47e2224189b4f94cf2232825eeea11631b5c). |
| Published for review | 38 | Includes alternatives, test tools, older pull requests and work carried forward locally. |
| Evidence only | 12 | Reuse the existing report or tests where applicable. |
| Superseded | 16 | Preserve the history and avoid reapplying these changes. |
| Unfinished | 11 | The status at publication includes the Discovery filter case addressed below and the separate agent kit. |
| Blocked | 3 | PAY-WDF, RAB-INTEG-1 and the separate logo files. |

Ninety rows list one or more head SHAs. All matched. Thirty-four have no head listed. All 94 distinct commit references in the index’s “commits” field are reachable from their stated heads. These checks establish identity and ancestry. A head can include an audit or only part of a fix. Use the [prior behavioral review](claude-current-review-dec17.md) and [later test evidence](claude-post-r5.md) for app coverage. Preserve MSG-NOTIF-PROD-1, MSG-SR-TIMER-1 and the MSG-NOTIF-WK-1 investigation limits even though the register labels these integrated.

## Decisions on the 19 branches

The [preview](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-github-dec17/merge-preview.csv) used Git’s merge-tree with the complete local candidate. Eleven branches would conflict, two leave the tree unchanged and six change the tree with no text conflict. No review branch was merged. Each linked commit is the checked tip.

| Tip | Merge preview | Decision |
| --- | --- | --- |
| [RAB-05](https://github.com/portava/portava.app/commit/7151771a0c00e1f5faef61dbae3d5da885e76deb) | Different | Preferred answer-window variant. Its SQL and rollback are still proposals. Require a registered migration, integrated replay and separate quoted-answer coverage. |
| [RAB alternative A](https://github.com/portava/portava.app/commit/c192df471df2d09673fcb7a0c0857cdf6a490e0b) | 1 conflict | Retain as an alternative only. |
| [RAB-06](https://github.com/portava/portava.app/commit/b66f8377e22c21a8b856346a59583f718015be67) | 1 conflict | Device removal has a local variant. Group RAB-TOKEN-1 and MSG-NOTIF-WK-F3 with it. |
| [Telegraph W4](https://github.com/portava/portava.app/commit/527f6ba045ab782ceb271997202683a4cd260632) | 2 conflicts | Retain the [tested timeout and recovery paths](telegraph-w4-review.md). |
| [Grid and Passport](https://github.com/portava/portava.app/commit/d5fa14afe83da8d0dc1e9c8243106d0b8732fc0e) | 5 conflicts | Retain the [local image fixes](grid-passport-images.md). |
| [Payment funding](https://github.com/portava/portava.app/commit/c1bbf854b9a3c2e02ce83f6d49e73800fbf12f95) | 5 conflicts | The head preserves the candidate’s 4320. Keep 4344 and 4347 provisional. The paired withdrawal, lost receipt, shared payer list and departure checks remain distinct. |
| [Payment review](https://github.com/portava/portava.app/commit/9e2adbe2086b5d422e3b64e78e88e7a75669e24c) | 1 conflict | Changes the existing 4320. Isolate credit and evidence corrections before testing with the funding owner. |
| [PAY-4354](https://github.com/portava/portava.app/commit/25baa9b772d322cbdc0ffa3e205549422f80fd45) | Unchanged | All five paths match. Exclude the cast-only lab alternative. |
| [PAY-P5](https://github.com/portava/portava.app/commit/cf877aa896c3eafc5bd612db0a5485e0ea21f2f6) | 1 conflict | Five of six paths match. Retain the later [replacement and consent tests](claude-post-r5.md#paid-replacement). |
| [PAY-P5 O5](https://github.com/portava/portava.app/commit/8c8f20316efc597b5ed78993b4dc449d3543140e) | Unchanged | All three paths match. |
| [Android uploads](https://github.com/portava/portava.app/commit/3f13318a0f255ea16be0a96eb4fd9dc378b294d2) | 7 conflicts | Preserve the local implementation and the outstanding native checks. |
| [Layover](https://github.com/portava/portava.app/commit/1440377b6a7b9f7080a5f54c885f13cf3848f4f3) | 8 conflicts | Keep the corrected replay and point-read checks. |
| [Trips, Core and Roam](https://github.com/portava/portava.app/commit/17fb97569ccdc6576f1bf0b2f69f0018814bb9e4) | Different | Separate qualification harness. Preserve the original registration failure and local fixture assumptions. |
| [Trips performance](https://github.com/portava/portava.app/commit/8b42e8fb646f47e5ab6ed753ec49faa0061e5dd1) | Different | Independent performance tools. The historical timing does not measure this app revision. |
| [Discovery audience](https://github.com/portava/portava.app/commit/38af316fdffb5d8c3bc800fd99b7bacddb151dee) | 13 conflicts | Keep the reviewed local visibility logic and exclude the declined R5 alternative. |
| [Accessibility checker](https://github.com/portava/portava.app/commit/8623e0f142158a77610f5002820e8e22b65a0f0f) | Different | Earlier checker missed seven of twelve cases. Retain the local corrections. |
| [Navigation checker](https://github.com/portava/portava.app/commit/366d6da26e5ada714d56e74e1f37709a1ae3dd02) | Different | Preserve the checker and distinguish manual observations from automated proof. |
| [Diagnostics checker](https://github.com/portava/portava.app/commit/04a8b8b18606ea5c8b970eae087ba58b52e170a3) | Different | Use the existing private diagnostic evidence. Keep those reports local. |
| [Sign-in redesign](https://github.com/portava/portava.app/commit/72250a91ffe4f85fb7d548c7678bc18e7ec9667e) | 1 conflict | Retain current sign-in persistence, error handling and recovery. |

[PR 833](https://github.com/portava/portava.app/pull/833) is separate. It has 17 conflicting paths and a second migration numbered 4320. Resolve the identity, ordering, owner checks and rollback before adoption. PRs 827, 829, 830 and 831 have substantial conflicts and repeated migration numbers too. The preview lists those separately. A clean textual merge alone grants no rollout authority.

## Shared lint failure

GitHub’s [failed step](https://github.com/portava/portava.app/actions/runs/50201419956/job/154823704961) on the alternative RAB answer-window branch reported one error in the Safe Return test helper. The helper blob `16b394d75` was identical on its base, its head and both local checkouts. Running the same lint rules on the affected paths and that helper produced one error in both versions. At `085b54cd3` and `4d671615c`, the test query builder captures the existing store directly in its callbacks. [224 Safe Return checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-github-dec17/safe-return.log) passed. No RAB code or remote branch changed. Keep hosted CI open.

## Discovery filter selection

The publication marked this handoff undelivered. None of the 19 ranges changed DiscoveryCategoryTab. The original two mounted assertions failed against the prior combined component. At `2745bc4d4` and combined `92cf5d2f1`, the existing three button templates now announce radius, minimum rating, sort selection and Nearest availability. The current filter values and callback owners remain authoritative. Both mounted tests passed, including all eleven choices, and all 24 helper checks passed. No new mock is needed. Verify VoiceOver and TalkBack on devices separately. [Local results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-github-dec17/README.md) also document the five corrected source citations on each checkout.

Live rescue stays off. Ranking stays in shadow. RAB and Payments retain their existing owners and release gates.
