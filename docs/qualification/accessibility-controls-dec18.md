# Accessibility controls on December 18, read again on December 27 and January 1

## Where it stands after the redesign and the repairs of January 1

Read on January 1 at `cc79fac62`, and again with the repairs described below. The strict checker reads 2,523 controls in 2,588 source files. The source digest is `9b6cf4da5076cd00858c479a3aa8ab88195ea6e3b4e4368b142e8a8441b18c16`. It confirms no fault and lists:

| Class | Controls | Read one by one |
| --- | ---: | --- |
| May have a fault | 45 | yes |
| Cannot be followed | 87 | yes |
| Minor: small touch area or no role | 13 | yes |
| Flagged or not followed, on screens outside the ten areas | 34 of 339 | yes |
| Only a device can answer | 112 | only 15, in the components where the redesign added some; all need a person |

The 179 that were read are in the [review list of January 1](accessibility-review-jan01.csv), with one result each. The numbers are those of a checker that was told one thing more: our [`Modal`](../../travel-buddy-standalone/src/components/ui/Modal.tsx) is a window of its own. Without that it puts 121 controls into another class, each only because it takes them as swallowed by a button around the sheet. Most of the 87 have a name and a role. The checker stops at a spread that hands a state or a name to a browser and nothing to a phone. Before the repairs it read 2,532 controls. Nine cards now use `ImagePressable`, which it counts once.

With `--require-reviewed` the check exits 1. No quoted place is open, but 16 of the 17 groups ask for a new review even with the records renewed on December 27, because the redesign replaced the source that they quote. Those records were not renewed again. What the groups look for was judged by the rules on the present source, not place by place for the 398 locations.

### Repaired on January 1

These faults were found by reading. The repairs rest on reading React Native 0.81.5 and on tests that are red without them. Component tests raise the double tap on the control. For five stops the test only reads the source: those of the event page, the public profile, the story composer, the pin legend and the QR sheet. **None was tried on a phone.** An iPhone with VoiceOver still has to confirm them.

**A control with another one over its middle.** On an iPhone with the new architecture of React Native, a double tap of VoiceOver reaches a handler only through `onAccessibilityTap`. Without it iOS touches the middle of the element, and that touch went to whatever lay there. An accessibility action named `activate` does not change that: it is one more entry among the actions. Now each control below hands the double tap to the function of its own press. VoiceOver then sends no touch, so nothing runs twice. A finger does not raise this event. Android does not know it, and keeps the press and the action `activate`.

| Control | What the double tap probably did |
| --- | --- |
| Close menu of [WatchRadialMenu](../../travel-buddy-standalone/src/components/media/WatchRadialMenu.tsx), line 149 | It touched Add to Trip or Telegraph |
| Open your highlights around the photo of the own Passport, [PassportPortrait](../../travel-buddy-standalone/src/components/passport/PassportPortrait.tsx), line 68 | It opened the page for photos |
| Dismiss menu of [MapLongPressMenu](../../travel-buddy-standalone/src/components/map/MapLongPressMenu.tsx), line 251 | It could touch a row of the menu |
| The stops behind 14 other sheets and menus, a post behind its caption, a hidden gem with its tools open, the Watch video under an open caption | The same, where something reached the middle |

The review list names all of them with their lines. The stops behind sheets that ask before they drop text go through `DraftDismiss` in [Modal](../../travel-buddy-standalone/src/components/ui/Modal.tsx), and the double tap asks the same question. In the sheet with several matches, [DisambiguationSheet](../../travel-buddy-standalone/src/platform/input-assistance/components/DisambiguationSheet.tsx), Close was out of reach of VoiceOver altogether, because the sheet beside it was marked as modal. That mark is gone; the window around both keeps the focus in.

**Retry of a picture that failed.** On ten kinds of cards it lay inside one stop, where VoiceOver does not go. Nine now use [`ImagePressable`](../../travel-buddy-standalone/src/components/ui/ImagePressable.tsx), which offers the retry among the actions of the card. The small card of a post that is about to be shared is no button and uses `ImageGroup` from the same file. Nothing that can be seen changed. An eleventh place named before, the photograph of the Passport, was a mistake: it gives way to the initials and never shows Retry.

On an iPhone the actions of a control are read by their `name`, not by their `label`: retryImage, longpress, up.

### Open

- Close message actions in `app/messages/[id].tsx`, line 185, has the same gap as the controls above. The file was being changed elsewhere. Escape closes the sheet as it should.
- The repairs above on a real iPhone, and everything under Remaining verification.

### Safe Return and the Watch menu

All 24 controls of the folder `components/safeReturn` were read by hand, with every file around them. Each has a name, a role and its state. A button keeps its name while it is busy, the timer says its state in words, and every sheet has a named way to close. The checker cannot follow five of them, all because of the spreads above. Two notices of a review that waits did not announce themselves: that its contacts could not be read, and that its end has passed. Both are now `polite` live regions like the others, which Android and a browser read out. An iPhone reads no live region by itself, here as elsewhere: React Native passes none on to iOS.

The backdrop of the Watch menu is a named button beside the four actions, not around them. The menu also closes with Escape, gives the focus back to the video, and does not close by itself while a screen reader is on. On Android the buttons behind the menu may still be reached, as before the redesign.

## Where it stands at `68f4f6b28`

The strict checker reads 3,845 controls in 2,285 source files. The source digest is `6195861d380d6e48cf0aa24d8f3cdbf82704ba54081c91658a1fec8f271c30fa`. It confirms no fault. That does not mean that it has nothing to say. It lists:

| Class | Controls | Read one by one |
| --- | ---: | --- |
| May have a fault | 34 | yes |
| Cannot be followed | 20 | yes |
| Only a device can answer | 125 | needs a person |
| Minor: small touch area or no role | 65, before 247 | yes, see below |
| Flagged or not followed, on screens outside the ten areas | 47 of 655 | yes, see below |

All 291 are in the [review list](dec21-accessibility-review.csv), with one result each. Of the 47, 35 have a small touch area, 6 show a state only by its look, 5 cannot be followed and 1 answers to a gesture alone. The list now has a decision with its reason for each of them. They stand on 43 lines: 36 are repaired and 7 are fine as they are. One of the 47 stays small, Move down in the plan of a layover, because it stands between two other buttons. The place sheet of the map, which only a drag could open, has a button now.

At `46ff9fa9d3` the check with `--require-reviewed` has no open place. With records renewed from a reading of that source, 15 of the 17 groups are fixed. The other two, 07 and 15, hold nine controls that the checker cannot follow, because a shared component receives the name from its callers. Each of the nine was read by hand and has a name. The renewed records are not part of this repository. The records in it are older, and with those 14 groups still ask for a new review.

The check ran again at `441b0a99a1`: 3,849 controls in 2,306 source files, digest `894c9b56aef4a80909fc2edb76b6a0955dbf4d8a1c7bf211f5ae62938148b963`, no fault and no open place. It exits 1, because it asks for 20 places to be read again. Nine are the ones above, unchanged. The other 11 are in five sheets and viewers, and have a name. The checker takes them as swallowed by a button around them. It cannot see that [our `Modal`](../../travel-buddy-standalone/src/components/ui/Modal.tsx) returns the one of React Native, which is a window of its own. In a copy of the same source, where the 187 files name the one of React Native, the 11 are gone and the nine stay.

That copy lists 35 controls that may have a fault. The new one is the second line of the name on a Watch item. Its button is drawn only when there is a line to show. The row of a trip member is on the list as before, with other words.

One fault outside these groups was found and repaired in `3648531f1`. Twenty-six buttons drew a spinner and had no label. Nine of them lost their name while busy, because the spinner takes the place of the words. The others kept their words and did not say that they were busy. One more was found later: the circle card in a chat. Since `ff11382b5` it says Checking your circle… in words. The wider guard of `0f33a1d01` named two other buttons, and both were changed: a flag action of the buddy admin whose label could be empty, and the retry of a saved post, which shared a spinner that it never draws.

`spokenStates.test.ts` finds the next one only where it can follow the source. It follows a spinner in a const, in a function that draws it, in a component of the app, and a press handed over in a spread. It takes a label with an empty branch as missing. It does not see a spinner handed over in a prop, made by a hook, kept in an object or drawn by a package, nor a label that a caller or a function leaves empty, that is kept in an object or a `let`, or that a later spread takes away. A button that answers only to a long press is not read either.

### The 247 minor results

At `58bd4c61f` the checker called 247 controls minor: 245 for a touch area under 44 by 44 points and 3 for a missing role, one of them for both. The size of each was worked out again from the source: what is drawn, padding, minimum size and hitSlop.

| Result | Controls |
| --- | ---: |
| Repaired in `68f4f6b28` by a larger hitSlop | 185 |
| Large enough already: the checker does not read the themed styles or the height of the row | 16 |
| No size at all: a deleted message, where only a long press does something | 2 |
| Left small, because the room belongs to a neighbour or is cut off | 44 |
| **Total** | **247** |

The checker still lists 65: the last three rows and three repaired ones whose size it cannot read. The review list gives the file and the reason for each of the 44. In the header of a chat the icons are 28 wide and 2 apart. Their areas overlap, so each has about 30 points across for itself.

`touchRoom.test.ts` fails when a small icon button is added without a reason. Each reason names the size and the number of the buttons it stands for. It covers 35 of the 44; the size or the shape of the other nine is outside what it reads. It also found 132 small icon buttons outside the 247: 70 on the buddy screens, 12 in the admin and 50 elsewhere. Some of them are also among the 47 above. All 132 are judged now. 127 have 44 by 44 points and five stay smaller, each with its reason in the test, which no longer accepts a button that nobody has judged. It does not see plain text that is drawn later over a hitSlop, and that text would take the touch.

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

Repeat on VoiceOver and TalkBack. Begin on an iPhone with the controls repaired on January 1. Record device, OS, build and observed order for each group. Check that secondary actions fire once without opening the parent, state changes are announced, disabled actions stay inactive and focus returns after dismissal. Include cold links, busy and failed saves, and first and last reorder positions. The menu of a long press on an empty spot of the full map also opens for the middle of the map, as an action of the button "Reset orientation to north"; the pins have the same menu as an action. Keep the roadmap item open pending native evidence.

### Place submission and dismissal

The place type and category now expose separate checked options, the location toggle reports expansion, and the submit button retains a name while busy. Success and error feedback have alert roles. Escape dismisses the sheet. Dismissal invalidates pending upload and submission callbacks and clears the delayed close. A completed submission discards the published draft even when Discovery immediately hides the sheet.

All 11 SubmitPlaceSheet checks in six suites passed, including dismissal before and after success and reopening from Discovery. Jest reported a worker shutdown warning in the four unchanged payload and city suites. The six rating and lifecycle tests exited cleanly in isolation and the full 11 passed with open-handle detection without a handle report. Mobile test type checking stayed at the existing 132 diagnostics in 50 files. Physical announcements and focus return remain open.
