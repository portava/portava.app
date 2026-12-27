# Accessibility controls on December 18, read again on December 27

## Where it stands at `3648531f1`

The strict checker reads 3,845 controls in 2,285 source files. The source digest is `a1906d1b1ba3c63f0838d6e695eaa7f924af169889e56739aeaa6c95d32df5d8`. It finds no open fault. It lists 34 controls that may have one, 20 that it cannot follow, and 125 that only a device can answer. All of them are in the [review list](dec21-accessibility-review.csv), with one result each.

With `--require-reviewed` it still ends with a failure. Its own records are from an older source: 3 of the 17 groups pass and 14 ask for a new review, because 79 of their 398 markers point at source that has changed. All 14 groups were read again. No fault was left in them. With records renewed from that reading, 15 groups pass. Groups 07 and 15 still ask for a person: the checker cannot follow a name that a shared component receives from its callers. Those nine markers were read by hand and each one has a name. The renewed records are not part of this repository.

One fault outside these groups was found and repaired in `3648531f1`. Twenty-six buttons drew a spinner and had no label. Nine of them lost their name while busy, because the spinner takes the place of the words. The others kept their words and did not say that they were busy. `spokenStates.test.ts` now finds the next one.

These are results from reading the source and from mounted tests. They do not establish what a screen reader says on a phone.

## Source review of changed markers

| Group | Markers | Present implementation |
| --- | ---: | --- |
| 02 | 1 | The meetup card is a component of its own. Its outer layer is no stop. Title, creator and replies are buttons. |
| 03 | 3 | The public Passport menu and its report choices sit beside the backdrop, in one modal layer with Escape and a Cancel button. UserOverflowMenu names the person in its button. |
| 04 | 2 | WatchRadialMenu keeps its backdrop beside the commands. The sheet that confirmed a trip change is gone: Telegraph opens the form of the page, filled in. |
| 06 | 1 | ConciergeCommandBar names the send button, also while busy. |
| 07 | 8 | Every switch has a name. SavingSwitch asks for it in its type, and its six callers give fixed words. The shared rows of Settings, Layover, Compass preferences and TripHeartbeat pass on the words that stand beside the switch. |
| 08 | 8 | Place, search, profile, Changing Now and saved collection cards, hashtag posts, Add Gem and Postcard keep each second action outside the main button. |
| 10 | 2 | Safe Return choices are radio buttons that say which is chosen. Meetup replies say selected and busy. |
| 11 | 36 | Every Back button has a name and goes through one shared function. Notifications says Close notifications, creating an event says Leave event creation, and a meetup that is being edited says Cancel editing. |
| 12 | 3 | Place details, the reservation import and a Telegraph recommendation name what they close. |
| 13 | 9 | Reply, save, remove, clear, refresh and Not interested have names. |
| 14 | 2 | StoryViewer has Close, Previous, Pause and Next as buttons. The picture is no stop of its own. |
| 15 | 1 | Each star of a rating is a named radio button. |
| 16 | 2 | Both Passport layouts have Move up and Move down beside the grip. |
| 17 | 1 | EventCard keeps opening the event, RSVP and Save apart. |

The [398 original locations](accessibility-controls-dec18.csv) stay as they were read at `9f69b25a6`: 357 fixed and 41 changed. Their lines are of that revision. The strict run of that day passed four groups. Two real problems were found then, and `fba9d9335` repaired them: Follow and Join were inside Search result links, and the Discovery gem bookmark had lost its name.

## Remaining verification

Repeat on VoiceOver and TalkBack. Record device, OS, build and observed order for each group. Check that secondary actions fire once without opening the parent, state changes are announced, disabled actions stay inactive and focus returns after dismissal. Include cold links, busy and failed saves, and first and last reorder positions. A long press on an empty spot of the Discovery map has no spoken way in the source; the pins have one. Keep the roadmap item open pending native evidence.

### Place submission and dismissal

The place type and category now expose separate checked options, the location toggle reports expansion, and the submit button retains a name while busy. Success and error feedback have alert roles. Escape dismisses the sheet. Dismissal invalidates pending upload and submission callbacks and clears the delayed close. A completed submission discards the published draft even when Discovery immediately hides the sheet.

All 11 SubmitPlaceSheet checks in six suites passed, including dismissal before and after success and reopening from Discovery. Jest reported a worker shutdown warning in the four unchanged payload and city suites. The six rating and lifecycle tests exited cleanly in isolation and the full 11 passed with open-handle detection without a handle report. Mobile test type checking stayed at the existing 132 diagnostics in 50 files. Physical announcements and focus return remain open.
