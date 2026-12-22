# Claude assignment · Accessible sharing, comments and reporting

Work in a separate chat and a new private export of `7e8a297ce` from `/Users/areyouok/build/rumazi-pr832` under `/Users/areyouok/build/rumazi-mobile-sheets-lab`. Record the full SHA. Reuse installed JS dependencies read-only. Keep the original checkout, existing labs and iOS build undisturbed. Use mounted tests with synthetic data only. No Metro, Xcode, build directories, simulators, phones, live services or outgoing messages.

## Scope

I compared these six files with `fae97d14a`. All six are unchanged. The [control inventory](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/passport-reorder/crosswalk.csv) lists 19 open findings in them. Verify each in its rendered state. Retain working fixes, including the two existing submit controls. The checker alone cannot establish a screen reader result.

| Owner in travel-buddy-standalone/src/components | Open | Checks |
| --- | ---: | --- |
| EngagementUserListSheet.tsx | 2 | Reach Profile and Follow independently. Close the sheet. |
| CommentsSheet.tsx | 6 | Like, edit or delete the intended comment or reply. Verify close and cancellation. |
| ReportSheet.tsx | 3 | Close from each step and the acknowledgement view. |
| PlaceReportSheet.tsx | 3 | Close from each step and the acknowledgement view. |
| ShareSheet.tsx | 3 | Close from both paths and clear search without dismissing the sheet. |
| DiscoveryShareSheet.tsx | 2 | Clear a search independently of dismissing the sheet. |

Edit only these files and their focused tests. No design-system changes, navigation rewrites, payment or consent changes, backend edits, Events, notifications, account work or release changes. Keep shadow ranking and live rescue settings unchanged.

## Acceptance

1. Copy the [reviewed checker](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/passport-reorder/work) into the new lab. Follow the [strict check and mounted test commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/passport-reorder/COMMANDS.md), using private output directories and the actual snapshot revision. Preserve the checker, inventory and exclusions. Record each original finding and evidence for any false positive.
2. Mount the real sheet and relevant child controls. Write failing tests first where a defect exists. Verify accessibility role, meaningful action name, state and callback using user-facing queries. A test ID alone is insufficient. Respect existing localization and visible identity rules. Keep hidden text and private identifiers out of labels.
3. The profile row currently wraps Follow. Verify the two actions separately. Follow must never open the profile, and visiting the profile must never follow anyone. Keep close-before-navigation ordering, touch targets, visual layout and ripple behavior. Verify pending, success, failure, state restoration and repeated taps with delayed responses.
4. Verify nested reply actions, report and share cancellation, search clearing, keyboard and back behavior where available. Dismissal must never submit, delete, share or mark a report successful. Preserve the existing submitting and retry rules. Keep irreversible outcomes pending until acknowledged. Use local spies and no real recipients.
5. Rerun the unchanged checker, affected consumer and interaction suites, mobile typecheck and mock checks. Map all 19 entries to the result and show no new findings or lost existing controls. Write a separate VoiceOver and TalkBack checklist for later device verification. Leave unobserved native behavior open.

Return a report, red and green outputs, the 19-row crosswalk, exact commands, SHA-256 manifest, separate test and repair patches and any remaining limits. Do not commit into the shared checkout, merge, push or deploy.
