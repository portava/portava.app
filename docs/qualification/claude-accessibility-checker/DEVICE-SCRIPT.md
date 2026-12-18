# VoiceOver and TalkBack test script

Status: **not run**. Nobody has used a phone for this job. Source cannot settle the questions below.

## Setup

- iPhone with VoiceOver (Settings, Accessibility, VoiceOver). Android phone with TalkBack.
- A test account with: a trip with two crew members, an event you host and one you do not, a chat with a voice message and a meetup card, a post with a video, a story, and three stamps.
- Note the phone model, OS version and app build.
- Move with a one-finger swipe right. Activate with a double tap.
- For each step write: what was spoken, whether the control got focus, whether it worked.

## Priority 1: can the job be done at all?

Run each on both phones. The report predicts failure on iPhone for steps 1 to 6, except where a step says otherwise. On Android focus may still reach the inner buttons.

| # | Do this | Pass when | Finding |
|---|---|---|---|
| 1 | Open an event. Press RSVP. Choose Going, then Maybe, then Remove RSVP. | Each choice gets its own focus, and the menu can be closed without choosing | A11Y-01 |
| 2 | In a chat, play a voice message, change its speed, move it forward. Answer a meetup card. | Play, speed, position and RSVP each get focus | A11Y-02 |
| 3 | In the same chat, double tap and hold a message. May pass today. | The message actions menu opens. Repeat after the A11Y-02 repair | A11Y-02 |
| 4 | Open another person's profile. Find "More options", then Report, then Block. Cancel at the last step. | The button is named and each choice gets focus | A11Y-03 |
| 5 | Trigger the location prompt. Choose a city by hand. Then open quiet hours and save a time. | Every option gets focus and the choice is saved | A11Y-04 |
| 6 | Open a post with a video. Play and mute it, then open its author. | Each button gets focus and works | A11Y-05 |
| 7 | Double tap once on a wrapper that hides its buttons (the post in step 6, the bubble in step 2). May do anything. | Write down what happens: nothing, closes, or presses an inner button | A11Y-02, A11Y-05 |
| 8 | Write a message and send it. Post a comment. | "Send message" and "Post comment" are spoken | A11Y-06 |
| 9 | Set up Safe Return: choose a time, an alert level and a contact. In a new post choose who can see it. | The chosen option is spoken as selected, and each switch says what it controls | A11Y-07, A11Y-10 |

## Priority 2: errors and recovery

| # | Do this | Pass when |
|---|---|---|
| 10 | Sign in with a wrong password | The error is spoken without searching for it |
| 11 | Ask for a reset email | The button keeps its name while it is sending, and the result is spoken |
| 12 | Set a new password that is refused | The error is spoken |
| 13 | Turn on airplane mode. Open Pulse, Discovery, Trips and Telegraph. Press Retry. | The failure is spoken, Retry has a name, and focus does not jump to the top |
| 14 | Make a chat message fail to send, then retry it | The failed state and the retry are both spoken |

## Priority 3: focus and order

| # | Do this | Pass when |
|---|---|---|
| 15 | Open and close comments, share, report and plan sheets | Focus moves into the sheet, stays there, and returns to the button that opened it |
| 16 | With a sheet open, use the two-finger scrub (iPhone) or Back (Android) | The sheet closes |
| 17 | Open the Roam video feed. Move to the next video. | You can reach the next video and its buttons without a drag |
| 18 | Open a story. Pause, go back, close. | Each can be done without knowing where to tap |
| 19 | Passport, arrange your passport. Move a section. | There is a way to do it without dragging |
| 20 | Open the date picker and change month | The new month is spoken |
| 21 | Get a notification banner while on another screen | It is spoken once and can be dismissed |

## Priority 4: text size, touch and display

| # | Do this | Pass when |
|---|---|---|
| 22 | Set the largest text size. Open Pulse, an event, a trip, a chat, Settings. | No cut-off labels, no buttons pushed off the screen |
| 23 | Without a screen reader, press Close, Back, Save and the small "x" buttons with a thumb | First try works. Items marked `small-target` in `inventory.json` first |
| 24 | Turn on Reduce Motion. Open Pulse and a story. | Nothing important is lost |
| 25 | Turn on Voice Control (iPhone) or Switch Access (Android). Say or scan to Save and Back. | Each control can be chosen by name |

## Recording results

Copy a table row and add: phone, OS, app build, date, spoken text, pass or fail. A pass here does not change a source finding; the checker does that after a repair. A fail on a step with no finding is new and needs its own entry.
