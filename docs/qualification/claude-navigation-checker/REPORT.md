# Rumazi navigation check: findings

Revision `216ba2797bc2e97f051ad1c509e95a6fc4f99c12`, checked offline from source.

**There are 30 confirmed navigation faults: 2 high, 20 medium and 8 low.** Another 44 are suspected and need a device, a server answer or a flag value to settle.

The checker's rules alone confirm 0 faults: no link always points to a missing screen. All 30 were confirmed by reading both ends of the link, for example a button labelled "Create Event" that opens the post composer.

This is a source check. Nothing was run on a phone, and a clean result would not prove that every link works on one.

Run this from the `work` folder:

```bash
node nav-check.cjs --root ../snapshot/travel-buddy-standalone --mode enforce
```

It exits 1 while confirmed faults remain. Replay steps for another revision are in [README.md](README.md).

## Fix these first

| Repair | Clears |
|---|---|
| In `app/map/index.tsx`, use the live map centre for the protect panel, not `cameraCenter` | protect-area (high) |
| In `app/messages/[id].tsx`, take the thread type and the other person from `useConversationHeader` when the link does not carry them | chat-id-only (high), for direct chats |
| In `resolveRoute` in `src/hooks/useNotificationHandler.ts`, accept `data.url`, and `tripReminderId` with `tripId` | layover-alert, event-reminder, trip-reminder |
| Use one "go back, or go to a tab" helper on the trip, event, profile, memory and gem screens | cold-back-trip, and 4 suspected findings |
| Change four wrong destinations, one line each | search-create-event, search-post-pulse, pulse-people, roam-find-here |

## Confirmed

Reproduction steps, conditions and evidence for each are in the "Confirmed" section of [results/report.md](results/report.md). Search for the ID.

### High

| ID | The user | Expected | Actual | Source | Smallest repair |
|---|---|---|---|---|---|
| protect-area | Taps Home, Work or School under Protected places | The map opens with the protect panel | No panel. It appears only after a pin is tapped, and then saves the pin's position | `src/components/map/MapPrivacySection.tsx:38`; screen `app/map/index.tsx:3171` | Use `liveCamera`, then the fallback coordinates, instead of `cameraCenter` at 3171 and 3177 |
| chat-id-only | Opens a chat from Saved messages, message search, an event, the Wall or a highlight reply | The same chat as from the inbox | The header says "Chat". No call buttons, Block, Delete for me or Leave | `SavedMessagesScreen.tsx:128`, `TelegraphInboxScreen.tsx:487` and `:538`, and 6 more; screen `app/messages/[id].tsx` | Fall back to `useConversationHeader` for `threadType` and `otherUserId`. Group callers must also send title and context |

### Medium

| ID | The user | Expected | Actual | Source | Smallest repair |
|---|---|---|---|---|---|
| layover-alert | Taps "Head back to the airport" | The layover | No navigation | `src/hooks/useNotificationHandler.ts:50` | Accept `data.url` in `resolveRoute` |
| event-reminder | Taps an event reminder | The event | No navigation | same | Same change |
| trip-reminder | Taps a trip reminder | The trip | No navigation | same | Add `actionUrl` in `tripSharedContent.ts:180`, and handle `tripReminderId` for reminders already set |
| recovery-new-link | While signed in, taps "Request a new link" on an expired reset link | The reset form | The tabs | `app/(auth)/update-password.tsx:77`; screen `app/(auth)/sign-in.tsx:209` | Skip the redirect when the mode is `forgot-password` |
| cold-back-trip | Joins a trip from an invite link with the app closed, then taps Back | The Trips tab | Nothing happens | `app/trip/[id].tsx:312`, `337`, `349`, `367`, `442` | Reuse the check in `leaveDeletedTrip` (line 99) |
| stamp-back | Taps Back on a stamp | The previous screen | Always their own Passport | `app/stamp/[stampId].tsx:277` | Go back when there is history, otherwise open Passport |
| trip-edit-return | Saves trip edits, then taps Back | Leaves the trip | An old copy of the trip with the old details | `app/trip/edit.tsx:242` | `router.dismissTo`, and reload the trip |
| map-permission | Taps "Not now" on the map's location page | The map, as the page promises | Leaves the map. "Allow location" does nothing | `app/map/index.tsx:624` | Let "Not now" continue, and open phone settings when access is denied |
| reminder-place | Taps the place on a saved-place reminder | The place or gem | "This screen doesn't exist", or the wrong kind of page | `app/reminders/[id].tsx:210` | Remove `db/`, encode the id, and disable the row for other ids |
| saved-places | Taps a saved place that has not synced | The place | "This screen doesn't exist" or "Place not available" | `app/saved-places.tsx:57` | Remove `db/`, encode the id, and send `placeJson` |
| search-create-event | Taps "Create Event" on an empty search | The event wizard | The post composer | `app/search.tsx:797` | Push `/events/create` |
| search-post-pulse | Taps "Post in Pulse" on an empty search | The post composer | The Compass chat | `app/search.tsx:804` | Push `/create` |
| pulse-people | Taps "See all" under People you may know | The list of people | The Discovery places tab | `src/components/PeopleYouMayKnow.tsx:442` | Push `/discover` |
| brief-same-trip | Taps View plan, Plan a meetup or See the poll in the Daily Brief | That section | The same trip page again | `src/components/DailyBriefCard.tsx:528` to `560` | Pass the trip page's own handlers to the card |
| trip-city | Taps the trip's destination card | Discovery for the trip's city | Discovery for the current city | `src/components/trip/TripDestinationInfoCard.tsx:35`; screen `app/(tabs)/discovery.tsx:132` | Read `city` in Discovery |
| compass-place | Taps a place that Compass recommends | The place | Plain Discovery | `CompassPicksSection.tsx:150`, `CompassPassportSuggestions.tsx:81`, `CompassHome.tsx:162`, `TripPage.tsx:794` | Send `placeId` and `placeName`, which Discovery already reads |
| shared-discovery-card | Taps View on a shared gem or place that could not load | The gem or place | An empty sheet titled "Place" | `src/components/DiscoveryCardMessage.tsx:150` | Open `/gems/<id>` or `/place/<id>` by type |
| map-passport-country | Taps a country on the Passport map | That country's stamps | The Passport tab | `src/components/map/MapCarousel.tsx:1020` | Push `/passport/country/<country>` |
| roam-find-here | Taps "Find here" on a Roam video | Search for the place | An empty people search | `src/components/media/WatchFeedList.tsx:232` | Push `/search` with `q` and `type=places` |
| chat-drawer | Taps an item in a chat's shared content | The message | Nothing happens | `app/messages/[id].tsx:2427` | Pass `onOpenMessage` |

### Low

| ID | The user | Expected | Actual | Source | Smallest repair |
|---|---|---|---|---|---|
| passport-notfound-back | Taps Back on "Not Found" | The previous screen | Pulse | `app/passport/[username].tsx:257` | Use the history check the other states have |
| gem-submit-return | Submits a gem, then taps Back | Leaves Hidden Gems | The list again | `app/gems/submit.tsx:657` | `router.dismissTo('/gems')` |
| explore-passport-tabs | Taps Stamps, Memories, Plans or Trips in Explore | That tab | The default tab | `app/explore-portava.tsx:334` | Add `?tab=`, and make Passport apply it when already open |
| chat-rail | Taps a shared plan in the trip chat opened from a layover | The plan | Nothing happens | `src/components/GroupChatScreen.tsx:727` | Pass `onOpenObject` |
| event-add-trip | Taps "Add to trip" on an event | The picker names the event | It says "this event" | `app/event/[id].tsx:1168` | Send `addEventTitle` |
| share-stamp | Opens a shared link to another traveller's stamp | The stamp | Their Passport | `src/services/stampShareUtils.ts:66` | Always link to `travelbuddy://stamp/<id>` |
| visitor-destinations-tab | Taps Destinations on another traveller's Passport | Destinations, or no tab | A blank area | `app/passport/[username].tsx:540` | Hide the tab for visitors |
| stamp-journey | Taps "View Journey" on a stamp | Journeys at that trip | The top of the list | `src/components/stamps/StampDetailModal.tsx:100` | Read `tripId` in `app/passport/journeys.tsx` |

## Suspected

There are 44, each with what would settle it in [results/report.md](results/report.md). The two rated high should be tested first:

- **recovery-gate:** the new-password form may disappear just after a valid reset link opens it, because the account gate removes the screens while the session loads. One real reset link on a phone settles it.
- **pulse-safe-return:** Confirm and Extend on a Live Pulse Safe Return card open a settings list, and the timer keeps running. It matters only if the server sends these actions, which `GET /api/pulse/live` shows.

The rest, by what settles them:

| Needs | Findings |
|---|---|
| A phone | push-replay, sso-callback, place-no-back, push-under-modal, place-json-percent |
| The domain's link files, or a tapped link with the app closed | cold-back-event, cold-back-profile, cold-back-memory, cold-back-gem, share-posts, share-stamp-web |
| A server answer | search-place-gem, search-buddy, search-stamp, search-circle, search-country, search-plan, suggestion-routes, map-search-raw, gem-bookmark-type, saved-place-null, saved-hashtag, gem-review-id, memory-location, passport-memory-id, null-handle, event-mention, pulse-circle, compass-buddy-trip, sense-nudges, permission-toast, prompt-percent, trip-map-share, plans-connect |
| A flag value | media-no-back, moment-no-exit, viewer-stale, media-ask-compass, perspective-view-place, foryou-sheet, compass-map-dead, chat-forward |

## Totals

| Files read | Count | | Call sites | Count |
|---|---|---|---|---|
| Client source | 1,821 | | Confirmed | 46 |
| Screens | 266 | | Suspected | 58 |
| Layouts | 9 | | Runtime-only | 37 |
| `+not-found` | 1 | | Intentional | 311 |
| Tests | 1,799 | | Excluded | 146 |
| Test support | 17 | | Delegated to a helper | 8 |
| | | | Valid | 722 |
| **Total** | **3,913** | | **Total** | **1,328** |

- The 1,328 are 1,249 direct calls and 79 calls through 6 navigation helpers. Every file and call site is in exactly one group.
- One finding can cover several call sites, several findings can share one, and some have none. So 30 findings do not match 46 call sites. Three confirmed findings have no call site: chat-drawer, chat-rail and visitor-destinations-tab.
- 266 screen files make 265 screens, because the map has a separate web file. The registry lists the same 265 plus `+not-found`, with nothing missing in either direction.
- Test files are counted but never enter the link graph.

**Runtime-only (37).** The destination comes from the server, from state or from text built at run time. These are unknown, not safe. Each is listed with its reason.

**Intentional (311).** 257 Back and other history calls, 45 external links, 6 that update the current screen, and 3 redirects. Pulse, Discovery, Roam, RAB and Passport are the visible tabs. Trips, Events, Telegraph, AI and Wall are hidden by design and were not reported. No redirect loops were found.

**Excluded (146).** Links into RAB, purchase, refund, payout and payment screens. Each reaches a screen that exists. Nothing behind them was judged. Two of the nine calls in chat-id-only start in RAB files, but the repair is in the chat screen.

## Leads

No tap goes wrong here, so these are for the owner to decide.

- **Reminders has no way in.** People can create a reminder but cannot find, change or cancel it. The only link is on the old Settings screen, which nothing opens. The privacy information page and the writing-help settings are cut off in the same way.
- **RAB, for whoever owns that work:** `request-buddy`, `marketplace`, `match-quiz`, `availability-calendar`, `earnings-ledger` and the older `offer` screen have no way in from the app. Three registry deep links (`/rent-a-buddy`, `/rent-a-buddy/buddy/[id]` and `/rent-a-buddy/booking/[id]`) match no screen.
- Six smaller ones are in [results/report.md](results/report.md).

## Test evidence

| Check | Result | Exit code | Log |
|---|---|---|---|
| Report mode on the app | 30 confirmed | 0 | [01](results/logs/01-report.txt) |
| Enforce mode on the app | 30 confirmed | 1, as intended | [02](results/logs/02-enforce.txt) |
| Rules only, without the reading | 0 confirmed, 40 suspected | 0 | [03](results/logs/03-rules-only.txt) |
| Synthetic app with good links | 0 confirmed | 0 | [04](results/logs/04-fixture-good.txt) |
| Synthetic app with broken links | 10 confirmed | 1, as intended | [05](results/logs/05-fixture-broken.txt) |
| Synthetic app with redirect loops | 2 loops | 1, as intended | [06](results/logs/06-fixture-cycle.txt) |
| Regression tests | 86 pass, 0 fail | 0 | [07](results/logs/07-tests.txt) |
| Input checksums, before and after | All 3,920 files match | 0 and 0 | [08](results/logs/08-inputs.txt) |

I also edited a temporary copy of the app along the lines of the repairs above. All 30 findings left the confirmed list and no new confirmed fault appeared. Some of those edits were partial, and the copy was never compiled or run. So this shows that the checker notices the edits, not that the repairs work.

## How far to trust this

- **Two readings.** A tracing pass raised each finding, and a separate reader then tried to disprove it at both ends. I re-read the key source lines of the confirmed ones, moved one (search-place-gem) down to suspected, and lowered two suspected ones from high to medium so that the cold-start Back findings match.
- **Expo Router's behaviour is assumed.** Its package is not in the snapshot. cold-back-trip, trip-edit-return and gem-submit-return rely on its normal history behaviour.
- **Server behaviour, flags and permissions were not checked.** The conditions for each finding are in its entry.
- **Wrong labels and dead buttons can still be missed.** The rules cannot see them, so they were found only where someone read the code.
- **A finding that disappears is not proof of a repair.** It leaves the list when its quoted source changes. Read the place again.
- Known false positives are listed in [README.md](README.md).
