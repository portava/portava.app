# Events, Gems, hashtags and Grid review

The [local evidence](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/README.md) covers the combined candidate through 11f52e4a1 and the PR branch through 8b801bf5e. The [three earlier deliveries](claude-three-branches-dec17.md) retain their separate results. All changes here are local. Ranking stays in shadow mode, live rescue stays off and RAB gates stay open.

## Completed local work

| Owner | Change | Verification |
| --- | --- | --- |
| Claude, Events | Wizard and edit sheet controls at be452657a, merged at 9998812fc | Eight targets. The wizard ignores old uploads after removal or replacement. |
| Claude, Gems | Submission and form controls at e90d21183, merged at 79055c264 | Six targets. Publication retries can reuse uploaded media. |
| Claude, hashtag feed | Separate author, post and text actions, Back and Report at 4f653151f, merged at 4fd65cf58 | Five targets. A pending report cannot be sent twice. |
| Claude, Grid | Reused a616a724a traces. No production edit. | [Reproduced the comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/grid-comparison.txt). Slow scrolling needed two additional batches for 11 references. Loading eagerly transferred 29.05 MB versus 19.80 MB. Both destination trials left 28 visible tile frames without requests. |
| Codex, Saved and hashtag feed | 501725252, merged with the existing controls at ddbe3d457. The collection projection checks moderation and returns the canonical slug. The existing read and action routes bind it to the saved ID. | Old UUID fallback, rename, slug reuse, blocking, deletion, overlapping pages, late responses, viewer changes, report expiry and missing city coverage. Follow waits for acknowledgement. The UI exposes the selected scope and tab. |

[Source review](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/owners.log) checked the Events patch against its commit and verified all 150 supplied hashes for the other deliveries. [Final comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/delivery-parity.log) retained nine unchanged files and a reviewed merge of the hashtag screen. [133 mounted tests](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/ui-merged.log) passed across the three initial UI deliveries. [37 integrated mobile checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/tag-integrated.log) include the same 18 hashtag cases, 13 Saved cases and six new destination cases. [104 API checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/tag-integrated-api.log) passed. [The corrected fixture](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/tag-checked.log) passed all 29 collection checks and restored the API test type baseline. [All 17 repository checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/tag-integrated-guards.log) passed with the existing limits.

## Events and Gem recovery

[Local follow-up results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/event-cover-edit-dec17/README.md) cover the [Events findings](/Users/areyouok/build/rumazi-event-controls-lab/HANDOFF.md) and the [Gem transfer finding](/Users/areyouok/build/rumazi-gem-controls-lab/REPORT.md). The PR code is at `67de7c99c` and the integrated code is at `bca198629`.

- Event editing reuses the existing PATCH endpoint. Clearing a cover now removes its stale preview fields. Failed replacements keep the saved cover. Eight field checks, 14 mounted tests and 27 API checks passed.
- Event draft saves use the latest edits after 2.5 seconds. Next, Save and Publish share the pending request. A different account, login or draft retires the previous form. All 74 combined wizard cases passed. An unconfirmed creation still needs a check in My Events before a manual retry.
- Gem submission reuses the existing composer's single-file retry. A failed publication reuses the uploaded file. Changing viewer retires the old selection. All 18 mounted cases passed.
- The [latest strict comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/event-cover-edit-dec17/combined-final/accessibility.csv) retained 397 classifications. The Gem Remove handler now clears the old warning as well. Its text changed, so the checker requires manual review. Both photo and video removal passed locally. The [13 open groups](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/event-cover-edit-dec17/combined-final/REPORT.md) include 149 open markers. The complete inventory has 220 classified fixed and 29 changed.

## Remaining checks

At `ddbe3d457`, the strict [398-location inventory](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/combined-final/accessibility.csv) had 221 fixed, 149 open across 97 files and 28 changed. All 19 assigned locations have local behavior results. The Gem picker, Clear and hashtag post markers changed enough to require manual review. The other 16 classified as fixed at that point. [13 groups](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/combined-final/REPORT.md) still fail strict review. Keep physical VoiceOver and TalkBack traversal open.

[Navigation](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/after/report.md) has 1,306 sites. The [two retained annotations](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/tag-preserved.log) still match prior mounted evidence. Saved hashtags now require the updated collection projection and route support. Older responses leave the row available to organize. Confirm deployed compatibility before rollout. The separate Events and Places row review remains open.

[Focused lint](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-controls-dec17/tag-lint.log) reported 23 warnings and zero errors. Shared CI, physical-device and deployment evidence remain outstanding.
