# Claude handoff review · December 17

**Compass and Trail changes are integrated locally.** See the [Trail results](#integrated-trail-checks) and the [50 open roadmap items](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trail-conflict-proofs/outstanding.md) at this revision. The initial Compass review moved the local checkout from `c7df43555` to `ec4d0f714`. No shared release, target update, phone installation, ranking change or live rescue activation. The [previous review](claude-dec17-review.md) still governs RAB and Payments.

[Evidence and reproduction](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-memory-controls/README.md) · [Local commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-memory-controls/COMMANDS.md) · [147 hashes](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-memory-controls/SHA256SUMS) · [Branch and lab snapshot](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-memory-controls/review-snapshot.log)

## Compass controls and memory

The [six component changes](claude-compass-controls-handoff.md) passed all 37 donor checks here. Claude separately reported a failing parent-screen case. Changing from All to Circles while a personal save was pending caused the personal reply to appear under Circles.

The [existing screen](../../travel-buddy-standalone/app/compass-memories.tsx) now checks the current filter and viewer and matches the returned audience before confirming. Changing filters makes one list request. Earlier reads cannot erase a matching save, and an old delete dialog loses authority after the list changes. The [target picker](../../travel-buddy-standalone/src/components/compass/CompassRemembers.tsx) forgets the choice when a circle disappears, even if it returns later. The service and server policies are unchanged.

- [48 focused checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-memory-controls/compass-focus.log), [724 mounted checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-memory-controls/compass-mounted.log) and [77 Node checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-memory-controls/compass-node.log) passed. The selection counts overlap. The production and test type gates passed with the existing baseline. Updated a displaced Trust citation and passed all 15 repository checks.
- The [16-control comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-memory-controls/crosswalk-candidate.csv) has no remaining confirmed finding on those six components. Nine moved to covered, four to other screens, two to minor and one to potential. The Back control on the parent screen also improved. The [app-wide checker](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-memory-controls/compass-scan-candidate.log) still exits 1 with 13 groups needing review. Verify the PostCard feedback wrapper, small targets, focus traversal and announcements on devices.

## Trail proof proposal

Verified in isolation. The candidate plus the combined proposal matched the worker used for [40,048 distinct frozen reviews](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-memory-controls/trail-verified.log). All [27 app tests](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-memory-controls/trail-proposal.log) passed. Recomputed the exact [2,200 target IDs](claude-trail-proof-handoff.md) and compared [2,660 classifications and 2,637 replans](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-memory-controls/trail-labels.log).

| Cases | Observed change |
| --- | --- |
| 1,258 + 510 | Parts A and B proved infeasibility in 1,768 previously unresolved owner cases. |
| 432 | Still uncertain. Review 125 travel-time cases, 117 same-place preparation cases, 77 overlapping commitments, 76 possible ride copies, 34 walks and three passenger lists. |
| 437 | The separate possible duplicate-ride controls remained uncertain. |
| 23 | Additional changes on deliberately modified inputs. Count these separately. |

### Integrated Trail checks

At `0984592aa`, the existing Trips review and replan paths now reject a selection when confirmed visits and named rides already prove a conflict. The [local evidence](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trail-conflict-proofs/README.md) retains the original [seven failing tests](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trail-conflict-proofs/proof-red.log). Codex also reproduced [one more failure](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trail-conflict-proofs/proof-options-red.log) where adding funded options hid a required ride arriving one second late. The comparison now uses the same proof for the fixed stops on Pulse and Trips/Plan. A possible copy still withholds approval if resolving its identity matters.

- [All 40,048 reviews](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trail-conflict-proofs/proof-compare.log) agreed with the verified proposal and 2,660 replans matched the classifications, with the 437 separate possible ride copies still open. Among 37,608 in-contract cases, 36,155 now match. The 869 still uncertain, 511 requiring rulings and 73 validation differences remain separate.
- [Fresh duplicate controls](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trail-conflict-proofs/proof-witness-final.log) preserved uncertainty for all 9,507 known feasible schedules with one added calendar copy. The original feasible schedule remained a possible interpretation. Both builds passed the [39 new examples and 15 frozen controls](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trail-conflict-proofs/proof-controls.log), the [2,048-case pickup grid](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trail-conflict-proofs/proof-grid.log) and [fresh reference cases](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trail-conflict-proofs/proof-current-days.log). The [local PostgreSQL test](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trail-conflict-proofs/proof-pg.log) verified mixed replacement recovery.
- [331 application tests](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trail-conflict-proofs/proof-mounted.log) passed. Local results do not establish deployment, physical-device or provider behavior. The separate notification and Payments issues below and in the [first review](claude-dec17-review.md) remain open.

## Notifications

The proposed production patch applied in isolation. The [test patch](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-memory-controls/notification/candidate-tests.patch) needed a context update to preserve the current Events manager fixture. With a simulated store, the original produced three passes, nine failures and one timeout. All [13 proposed checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-memory-controls/notification-race-repaired.log) passed. Claude’s two-worker recording showed duplicate rows falling from two to one. Two release blockers remain.

1. A lost acknowledgement or a worker exit after storage can leave an inbox item with zero push attempts. A duplicate retry does not dispatch it. Require durable recovery and proof that an acknowledged dispatch is never replayed.
2. In the recorded mixed rollout, an older writer committing second created a second row. Verify cutover with older writers drained and a rollback rehearsal. Both broader runs also missed the sanctioned target script in their isolated tree. Preserve that guard.

## Performance and pending handoffs

Recomputed [six journey medians](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-memory-controls/draft-evidence.log) on the recorded revisions `fd9a88d93` and `8139ae4e2`. Conflict reconciliation on payer approval increased from 11.63 to 13.92 ms in the local test harness with four owner calls on both sides. A formatter variant produced identical output on 8,640 recorded labels. The [independent formatter replay](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trail-conflict-proofs/proof-formatter.log) confirmed identical output and three isolated tests. Verify full-screen impact with the Payments owner before adoption. There is no physical-device timing result here.

At the evidence snapshot, [mixed funding](claude-mixed-funding-handoff.md) reproduced an invalid `paid` enum, and [Telegraph withdrawal](claude-telegraph-withdrawal-handoff.md) had ten passing baseline checks with seven React warnings. Neither delivery directory had a repair. No [legacy credit](claude-discovery-legacy-credit-handoff.md) or [start audit](claude-safe-return-start-audit-handoff.md) package was present at the assigned paths. Recheck for subsequent deliveries.

Verified all 372 earlier hashes for mobile sheets, Events offer recovery and Safe Return timer recovery. Their existing limits remain. Live rescue stays off, ranking in shadow and RAB gates open.

Follow-up at `f104e165a` · [Paired screen comparison](performance-4140.md#december-17-matched-screen-comparison) and [Telegraph withdrawal](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trips-clock-performance/README.md#telegraph-withdrawal). The Trips formatter and request-status repairs passed locally. Live and device evidence remain separate.
