# Accessibility controls on December 18

At `9f69b25a6`, the [398 original locations](accessibility-controls-dec18.csv) have 357 fixed and 41 stale markers. Stale means the source changed enough to require review. Two real problems survived marker changes. Commit `fba9d9335` separated Follow and Join from Search result links and restored the Discovery gem bookmark name.

The strict scanner with `--require-reviewed` exited unsuccessfully. Four groups passed and 13 require review. The source digest was `8796936e90be467b6b225ac7ebdc5fab9aa6fddde492a22f4fcf9d6d5105eef6`. The combined mounted run passed 520 tests in 51 suites. Those tests do not establish operating system focus behavior.

## Source review of changed markers

| Group | Count | Current implementation |
| --- | ---: | --- |
| 03 | 3 | Public Passport menu and report actions sit separately from dismissal. UserOverflowMenu names its actions. |
| 04 | 1 | WatchRadialMenu separates its backdrop from commands. |
| 06 | 1 | ConciergeCommandBar names the Telegraph send control while waiting. |
| 07 | 6 | Settings, Layover, both stamp views, Compass preferences and TripHeartbeat use named switches. |
| 08 | 8 | Discovery places, Search, profiles, Changing Now, saved collections, hashtags, Add Gem and Postcard separate secondary actions from the main target. |
| 10 | 1 | Safe Return options expose checked and disabled state. |
| 11 | 8 | Memory, location, five Passport controls and public profile provide named back navigation. |
| 12 | 1 | Telegraph includes the title in its dismiss action. |
| 13 | 6 | Discovery names bookmark actions and exposes save state. Postcard and Add Gem name removal controls. Telegraph names save and disinterest actions. |
| 14 | 2 | StoryViewer has named playback, previous, next and close controls and escape handling. |
| 15 | 1 | SubmitPlaceSheet exposes the rating through named radio options with selection state. |
| 16 | 2 | Both Passport layouts offer up and down controls alongside dragging. |
| 17 | 1 | EventCard separates detail navigation from RSVP and Save. |

## Remaining verification

Repeat on VoiceOver and TalkBack. Record device, OS, build and observed order for each group. Check that secondary actions fire once without opening the parent, state changes are announced, disabled actions stay inactive and focus returns after dismissal. Include cold links, busy and failed saves, and first and last reorder positions. Keep the roadmap item open pending native evidence and a fresh strict review.

### Place submission and dismissal

The place type and category now expose separate checked options, the location toggle reports expansion, and the submit button retains a name while busy. Success and error feedback have alert roles. Escape dismisses the sheet. Dismissal invalidates pending upload and submission callbacks and clears the delayed close. A completed submission discards the published draft even when Discovery immediately hides the sheet.

All 11 SubmitPlaceSheet checks in six suites passed, including dismissal before and after success and reopening from Discovery. Jest reported a worker shutdown warning in the four unchanged payload and city suites. The six rating and lifecycle tests exited cleanly in isolation and the full 11 passed with open-handle detection without a handle report. Mobile test type checking stayed at the existing 132 diagnostics in 50 files. Physical announcements and focus return remain open.
