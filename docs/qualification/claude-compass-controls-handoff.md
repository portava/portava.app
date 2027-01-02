# Claude assignment · Compass memory and recommendation controls

Verify 16 flagged controls in six Compass components. Make it possible to choose who a memory belongs to and operate the actions inside a recommendation without accidentally activating the whole card. Preserve working behavior.

## Separate lab

Use a fresh Claude chat. Export `e4c0705cff658f266962f604dfa8eecd1e5f8788` from `/Users/areyouok/build/rumazi-pr832` under a new private `/Users/areyouok/build/rumazi-compass-controls-lab`. Record the revision. The six components are unchanged from the [source scan](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/mobile-sheets-startup/strict-baseline/inventory.json) at `31a22f69b`. Keep all other checkouts and labs untouched. Local synthetic fixtures only. No real memory changes, shares, follows, trip additions, network services, device builds, push, merge or deployment.

Edit only these files under travel-buddy-standalone/src/components/compass and their focused tests. Keep layouts, identifiers, ordinary taps, long presses and pending states. Use the existing callbacks. Keep all audience, ranking, consent, booking and payment rules intact. Leave services, the shared checker, navigation, Events, RAB, Payments, notification, account, performance and other sheet work untouched. Ranking stays in shadow and live rescue stays off.

| File and original lines | Flags | Check independently |
| --- | ---: | --- |
| [CompassRemembers.tsx](../../travel-buddy-standalone/src/components/compass/CompassRemembers.tsx#L163) 163, 188, 235, 238, 249, 252 | 6 | Personal and circle targets, list filters, save, cancel, edit and removal. Announce the selected option. |
| [CompassChatBlocks.tsx](../../travel-buddy-standalone/src/components/compass/CompassChatBlocks.tsx#L169) 169, 329, 342, 357 | 4 | Data confidence, Add to plan, directions and Why. Verify the card still opens independently. |
| [CompassFeedbackMenu.tsx](../../travel-buddy-standalone/src/components/compass/CompassFeedbackMenu.tsx#L227) 227 | 1 | More options, dismissal and the intended feedback target. |
| [CompassPicksSection.tsx](../../travel-buddy-standalone/src/components/compass/CompassPicksSection.tsx#L242) 242, 261 | 2 | Explanation, main action and parent navigation. |
| [CompassTravelerRow.tsx](../../travel-buddy-standalone/src/components/compass/CompassTravelerRow.tsx#L266) 266, 282 | 2 | Follow and More options independently of opening the profile. |
| [CompassWhySheet.tsx](../../travel-buddy-standalone/src/components/compass/CompassWhySheet.tsx#L53) 53 | 1 | Named close, system back and backdrop. |

## Acceptance

1. Use an unchanged copy of the [reviewed checker](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/passport-reorder/work) and its adjacent baseline. Run `node a11y-check.cjs "$MOBILE" --revision "$SHA" --out "$OUT" --require-reviewed` before and after. Reconcile by component and action. Report the actual exit and remaining findings. Already labeled children may still be grouped under a parent. Verify each claim before editing.
2. Mount real components. Exercise role, name, selection, disabled and busy state, ordinary touch and the accessibility action. Check ancestors. Demonstrate exactly one intended callback and zero sibling or parent effects. Account for unavailable actions and refused or delayed replies. Verify feedback, Why and dismissal never create a save, add or follow.
3. Use two synthetic circles and a personal target. Distinguish filtering the list from choosing who a new memory is for. Preserve confirmation before teaching or deleting. Switching scope during editing must not apply the old draft to another memory. Do not copy private memory text, hidden identifiers or internal scores into labels. Report any issue requiring another owner with a focused failing case.
4. Run existing and new Compass suites, affected parent tests, mobile type checks and mock guard. Keep checker history, classifications and unrelated findings. Include separate VoiceOver and TalkBack steps for physical checks.
5. Return a 16-row before/after crosswalk, exact commands, logs, hashes and separate test and repair patches. Distinguish confirmed repairs, false positives, remaining gaps and unobserved native behavior. Leave integration to Codex.
