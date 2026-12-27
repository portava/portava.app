# Speed limits of a release, measured on a phone

This is the procedure and the ledger for roadmap lines 194 and 390. It is not a result: every row of
the ledger says **NOT RUN** until somebody has measured a release build on a real phone.

Numbers from a simulator, an emulator, a development build, Jest or a local harness may not be
entered here. The tests of the measuring code prove the code, not the speed of the app.

## 1. The limits

Approved by the owner on 27 December 2026. They are targets, not measurements. The code holds them in
`travel-buddy-standalone/src/lib/perf/releaseLimits.ts`.

| Limit | From | To | Passes when |
| --- | --- | --- | --- |
| App start, under 3 s | the finger leaves the icon | the first screen a person can use | each of at least 10 runs is under 3000 ms |
| Saved screen, under 0.3 s | the screen is opened | its saved content is drawn | each of at least 10 runs is under 300 ms, for each screen |
| Withdrawn item, within 5 s | the owner of the item presses withdraw | the item is gone from the other phone | each of at least 10 runs is at most 5000 ms, for each surface |
| Scrolling, 55 frames a second | the list begins to move | the list stops | the average **and** the worst second both reach 55 |

This is the strict reading. The median of the runs is printed too, but it does not decide. For
scrolling, the average is all displayed frames divided by the time the list moved. The worst second
is the one-second stretch with the fewest frames. A freeze of 0.4 s in a long scroll leaves the
average above 55 and brings the worst second down to about 36, so an average alone would hide it. Only the owner
may choose a softer reading, and before a run, not after it.

**A run is NOT RUN, never a pass, when** there are fewer than 10 runs, one of them was not finished,
the scroll was made in one direction only or for less than 8 s, the trace does not cover the scroll,
or a row of the trace cannot be read.

Other limits stay as they are and are judged by their own documents: the map
([protocol](../map/device-measurement-protocol.md)), the Wall on Android
([W149](../wall/measurement/W149-frame-time-procedure.md)) and input help
([protocol](../architecture/input-intelligence-performance-protocol.md)).

## 2. The build

The phone is an iPhone 13 Pro. Its display can show 120 frames a second, so 55 is a floor on this
phone. A pass says nothing about older phones or Android.

Follow "Xcode 27: build and install without Expo's run command" in the
[build runbook](../eas-runbook.md), with one more variable on the `xcodebuild` line:

```bash
EXPO_PUBLIC_DEVICE_TIMING=1 PORTAVA_PERSONAL_TEAM=1 SENTRY_DISABLE_AUTO_UPLOAD=true xcodebuild ... -configuration Release ... build
```

With the variable the app writes one row for each opening of a screen to `device-timing.json` in its
own cache folder: the name of the screen, whether the content came from the phone, and times. No
content and no account is written, and nothing is sent. Without the variable the app writes nothing.
No build profile sets it. Do not give this build to testers.

If the file is missing after a screen was opened, the build used an old bundle. Clear the Metro
cache and build again.

Write down before the first run: commit, model and iOS version as the phone reports them
(`xcrun devicectl list devices`, Settings > General > About), Low Power Mode (off), Limit Frame Rate
(off), battery and charger, whether the phone is warm, network, server, and the kind of test account.
Use a test account with test data, not a real person.

## 3. App start

JavaScript cannot see when the phone started the app, so the app cannot time this itself. Its file
holds `sinceJsMs`, the time since its JavaScript began. That is only a part of the start.

1. Start the screen recording of the phone.
2. End the app in the app switcher. Wait 10 s. Tap the icon.
3. Stop when the first screen shows its content and answers a touch.
4. Repeat 10 times signed in and 10 times signed out.
5. Read each time from the recording, frame by frame, from the icon going dark to that screen.
6. `node --import tsx/esm scripts/judge-release-limits.ts start 2410 2380 ...` for each group. Write
   `incomplete` for a run that failed.

The Instruments template App Launch explains where the time goes. It does not replace the recording.

## 4. Saved screens

These screens keep content on the phone: Inbox, Conversation, Passport, Passport details, Map and
Wall. The other tabs keep nothing after the app has ended, so the limit cannot be measured on them.

1. Sign in and open each of the six once, online. Open a conversation that has messages.
2. End the app. Switch on airplane mode.
3. Open the app, then each of the six once.
4. End the app. Repeat until there are 10 starts.
5. Copy the file and judge it:

```bash
xcrun devicectl device copy from --device <IDENTIFIER> --domain-type appDataContainer \
  --domain-identifier com.passporttravelbuddy.app \
  --source Library/Caches/device-timing.json --destination device-timing.json
node --import tsx/esm scripts/judge-release-limits.ts saved device-timing.json
```

Only the first opening after each start counts. A screen that is missing in the output is NOT RUN.
The Wall shows its saved page only after the request has failed, so on a slow network it takes as
long as that failure. Measure the Wall a second time on a slow network and record both.

## 5. Scrolling

Use the fixed feed of the Wall procedure, not a feed from the database.

1. Do steps 2a and 2b of [W149](../wall/measurement/W149-frame-time-procedure.md): 60 items with
   pictures and video. Give the app build of section 2 also the `EXPO_PUBLIC_API_BASE_URL` of W149 step 3.
2. Open the Wall. The iPhone may ask to use the local network: allow it. **Look that pictures and
   video are there.** A feed of empty places scrolls well and proves nothing.
3. In Instruments choose Animation Hitches, the phone and the app. Record.
4. Scroll as in W149 step 4: from item 1 to item 60 and back, without stopping, 8 to 12 s each way.
5. Stop. Read the start and the end of each way, in seconds, from the timeline. Leave the turn out.
6. Save the trace as `scroll.trace`, then:

```bash
xcrun xctrace export --input scroll.trace --toc     # must list displayed-surfaces-interval
xcrun xctrace export --input scroll.trace --output frames.xml \
  --xpath '/trace-toc/run[@number="1"]/data/table[@schema="displayed-surfaces-interval"]'
node --import tsx/esm scripts/judge-release-limits.ts scroll frames.xml 3.0-12.4 13.1-22.8
```

The reader was written from the table description in Xcode 27. It has **not yet read a trace of a
real iPhone**. Before the first result is accepted, compare its average with the Core Animation FPS
instrument over the same seconds. If they differ by more than 2 frames a second, the run is NOT RUN.

Repeat for the inbox, a long conversation, Discovery and Compass, with test data that fills at least
five screens. Name the surface in the ledger. Keep the trace: a number without its trace cannot be checked.

## 6. A withdrawn item

This needs two phones, two test accounts and a hosted test server.

1. Phone B shows the item and nobody touches phone B.
2. Film both phones in one shot, so that there is one clock.
3. On phone A press withdraw.
4. Read the time from the press to the item being gone from phone B. If it is still there after 60 s, write
   `still-shown`.
5. Repeat 10 times for each surface, then
   `node --import tsx/esm scripts/judge-release-limits.ts withdrawn 3200 still-shown ...`

Do it again with the live connection of phone B blocked, and with the two phones on two server
instances. Those are the cases of line 194.

These surfaces cannot meet 5 s today, because they do not ask often enough. Measuring them can only
give a FAIL:

| Surface | Asks again |
| --- | --- |
| Travellers in Discovery, a search by name, the Gems list, the Gems of a guide or a destination page | on a return after 60 s, or not at all |
| Chat request, on the phone of the person who received it | on a return to the page |
| Shared card in a conversation | every 60 s, up to 15 min after failures |
| Meetup card in a conversation | every 30 s |
| Live strip of the Wall, stories, live location, layover crew | every 60 s |
| People on the map; trip crew on the map | every 45 s; every 30 s |

An open conversation (3 s and live events) and open comments (4 s) can meet it. So can the place cards of
For You and of a category, the gems and picks of travelers, the pins of these places on the map of
Discovery, the open page of a place, the posts of events, trails, shared moments and emerging places,
Compass's own list in For You and Compass Picks: every 3 s the phone asks for the cards in view whether they may stay
(`travel-buddy-standalone/src/hooks/useCardRecheck.ts`). Before a run on these:

- Use a server that knows the question. An older one answers with its whole list, and the card stays.
- Withdraw something a person gave. Places of the catalogue and of the map data are not asked about, also
  not when a moderator withholds them. An event that filled up and a place outside a running layover
  window leave with the next read of the list only.
- In Compass's own list these leave by themselves as well: a place somebody gave that a moderator
  withholds, a gem linked to such a place, and the post, event, place, gem or Buddy offer of somebody
  who is banned, suspended, deactivated or being deleted.
- Phone B must have no active Safe Return session. When one begins, on any device, every event, place, gem
  and Buddy card of Compass's own list leaves by itself, except what is there for safety or logistics.
- Do not measure a switch of an operator (a kind, a country or a city that Compass stops offering). The
  cards leave by themselves too, but a server keeps the switches for up to 30 s
  (`artifacts/api-server/src/compass/flags.ts`).
- Do not touch the app and keep the page in front. The phone asks nothing while it is behind another
  page or in the background. After a failed answer it waits 6 s, then longer, up to 60 s, and it keeps
  the card until it gets an answer. So a server that fails gives a FAIL here.

## 7. Ledger

| Limit | Surface | Commit | Phone and iOS | Runs | Printed line | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| App start | signed in | | | | | NOT RUN |
| App start | signed out | | | | | NOT RUN |
| Saved screen | Inbox | | | | | NOT RUN |
| Saved screen | Conversation | | | | | NOT RUN |
| Saved screen | Passport | | | | | NOT RUN |
| Saved screen | Passport details | | | | | NOT RUN |
| Saved screen | Map | | | | | NOT RUN |
| Saved screen | Wall, no network | | | | | NOT RUN |
| Saved screen | Wall, slow network | | | | | NOT RUN |
| Scrolling | Wall, fixed feed | | | | | NOT RUN |
| Scrolling | Inbox | | | | | NOT RUN |
| Scrolling | Conversation | | | | | NOT RUN |
| Scrolling | Discovery | | | | | NOT RUN |
| Scrolling | Compass | | | | | NOT RUN |
| Withdrawn | Discovery card in view | | | | | NOT RUN |
| Withdrawn | Pin on the map of Discovery | | | | | NOT RUN |
| Withdrawn | Open page of a place | | | | | NOT RUN |
| Withdrawn | Post of an event, trail, shared moment, emerging place | | | | | NOT RUN |
| Withdrawn | Compass card in view | | | | | NOT RUN |
| Withdrawn | Chat request, receiver | | | | | NOT RUN |
| Withdrawn | Shared card in a conversation | | | | | NOT RUN |
| Withdrawn | Message in an open conversation | | | | | NOT RUN |

Line 390 also asks for booking and API latency, image bytes and memory. No limit was given for
those, so they are not judged here.
