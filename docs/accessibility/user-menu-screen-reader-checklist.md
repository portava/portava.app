# User menu screen reader checklist

**Status: every row is NOT RUN.** Simulator, emulator and component test results do not count as
physical-device results. Record emulator runs separately and label them.

Fixture: `travel-buddy-standalone/.qa/menu-focus/README.md`. Use its made-up people or synthetic
accounts on an isolated backend. Never submit a real report.

## Before you start

1. Record the commit, device, OS version, screen reader version and speech engine.
2. Confirm the screen reader speaks aloud. On Android, a Play Store image does not prove that
   TalkBack is installed.
3. On Android, turn on "Display speech output" in TalkBack's developer settings and record the screen.
4. Operate everything with screen reader gestures. Plain taps and `adb` input bypass them.

Record for each row: what was spoken, in order, and which element had focus five seconds later.

## Menu and sheets: TalkBack and VoiceOver

Run M1 to M9 on Circle, trip crew and the mini profile card. Run M1 to M6 on the Buddy profile.

| # | Do this | Expect |
|---|---|---|
| M1 | Double-tap "More options for Ana" | Focus enters the menu. Swiping never reaches the list behind |
| M2 | Close with Cancel, then outside the menu, then Android Back or iPhone two-finger Z | Focus on "More options for Ana" each time |
| M3 | Open Mute, Restrict, Report and Block in turn | Focus on that sheet's title |
| M4 | Close each sheet by every way in M2 | Focus on "More options for Ana" |
| M5 | Confirm Mute, then Restrict, then Report (simulated) | "More options for Ana", then "Ana muted", "Ana restricted" or "Report sent", spoken in full |
| M6 | Confirm Mute for Rex | Sheet stays open and the failure is spoken once |
| M7 | Block Ben while others remain | Next person's button, then "Ben blocked" |
| M8 | Block the last person in the list | Previous person's button, then the result |
| M9 | Block until nobody is left | Selected tab, crew count or list title, then the result |

## Timing and navigation: TalkBack and VoiceOver

| # | Do this | Expect |
|---|---|---|
| T1 | Open and close the menu several times as fast as gestures allow | The button always works. Focus ends on it |
| T2 | Confirm Mute, then reopen the menu at once | "Ana muted" is still spoken in full |
| T3 | Triple-press Mute quickly in the sheet | One change, one result |
| T4 | Mute Ana, restrict Ana, mute Ben without pausing | All three results, in order |
| T5 | Block Sol, Close, open and cancel Ana's menu, wait | "Sol blocked". Focus stays with Ana |
| T6 | Block Sol, Close, swipe to another control, wait | Record where focus goes. The app cannot detect a swipe |
| T7 | Block Sol, Close, open another screen, wait | "Sol blocked". Focus stays on the new screen |
| T8 | Mute Rolf, leave the screen before it finishes | "Could not mute Rolf. Try again." Focus stays put |
| T9 | Sign out during a pending change, on an isolated backend | Nothing is spoken about the earlier account |

## Buddy profile: TalkBack and VoiceOver

| # | Do this | Expect |
|---|---|---|
| B1 | Swipe through the header | "Back" and "Save Buddy" are named buttons |
| B2 | Block Ana | Buddy home opens, focus on "Back", then "Ana blocked" |
| B3 | Block Sol, Close, go back, wait | No screen change when the result arrives |
| B4 | Block Sol, Close, open another screen, wait, return | Buddy home opens only on return |

## Results

| Row | Screen | Device, OS, screen reader | Commit | Spoken | Final focus | Result |
|---|---|---|---|---|---|---|
| All | All | None yet | None | None | None | NOT RUN |
