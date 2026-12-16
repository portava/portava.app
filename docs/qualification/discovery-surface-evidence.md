# Where Rumazi recommendations are shown and corrected

December 15, 2026 · PR #832 · Local code through `70ee192ba` · [Commands, raw results and replay inputs](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-shared/README.md)

The inventory covers callers in [the mobile app](../../travel-buddy-standalone). A row identifies a code path. Only the checks specified below count as exercised. Neither a server endpoint nor a mounted card by itself proves a visible impression.

## Which receipt belongs to which action

- **Discovery** uses [VisibleRecommendation](../../travel-buddy-standalone/src/components/discovery/VisibleRecommendation.tsx) and the existing [viewport observer](../../travel-buddy-standalone/src/features/eventMenu/useVisibleEvent.ts). The binding captures the signed-in owner and session. A 22-character issued stamp, item, surface and optional feed session go to `/api/rank-events/visible`. Missing stamps produce no publication. The app checks focus, foreground and scroll clipping, stops observing after a successful report and limits attempts to three. The server checks the issued identity. A feed session can be null independently of the login session.
- **Event menus** use the [event evidence service](../../travel-buddy-standalone/src/services/eventMenuEvidence.ts). The key is the event ID plus the issued menu response. Visibility and a private hide are distinct operations. A save or trip add can wait for an in-flight view. It cannot manufacture one. The two mounted shadow comparisons used synthetic events. They checked the displayed menu, Trips response and cache validator, including the unchanged response and denied access. They did not promote ranking.
- **Private reads** use the existing audience or login generation where indicated. Rechecking a link at read time protects subsequent previews. It cannot recall a previously downloaded image from a device.

## Callers and owners

| Mounted path | Source, identity and visibility | Refresh, correction and evidence |
| --- | --- | --- |
| PulseFits and the Trips detail menu including ExploreTodaySection | Events owns the event ID and per-response attribution for each signed-in menu. The event viewport observer measures exposure. Event detail carries the response to hide, save and trip add. | Menu client and server tests cover action attribution. The detail screen waits for acknowledgement, permits retry and ignores a late reply after an account switch or unmount. Cached return and device restart still need physical verification. |
| Discovery ForYouTab, DiscoveryCategoryTab, DiscoveryWall, place cards | Discovery owns place IDs and stamps, community bylines and feed rows. Viewer and audience generation scope the mounted lists. Unstamped content has no rank receipt. | Place descriptions can be cached separately from live status. Community attribution is viewer-scoped. Rechecked scope changes, delayed replies, bookmarks and live status. A source correction needs a fresh read. |
| DiscoveryMapView, EntityMarkers and MapCarousel | Map projections retain the source item and token when available. A marker without a recommendation remains a map feature. | Canonical moderation is checked by the place reader. Projection and marker checks are local. Native tile and image eviction need device evidence. |
| DiscoveryEventPostsRail | Event posts use post ID, stamp and feed session. A tap has its own report. | Refresh removes the prior visibility binding. A late result cannot supply the next audience's rows. |
| DiscoveryOutputKindsRail | The Discovery response supplies Trail, shared moment or emerging place with `trail/<id>`, `moment/<id>` or place ID and issued stamp. No extra feed session or cursor. | Private reads bypass shared cache. Wrong kinds, missing source IDs, duplicate identities and reused stamps fail validation. Refresh retires previous cards. |
| Search results, SearchSuggestionsPanel and MapSearchSheet | Search owns result ID and stamp. Full search includes paging and history. Map uses input assistance. The separate map-search endpoint is not evidence of a mounted recommendation. | Search drops old rows and pending replies across viewer changes. History writes check scope. The legacy 60-entry, 60-second suggestions cache includes city, rounded coordinates and query. Account and city switches were exercised locally. |
| Gems list, nearby filter, guide and destination | Hidden Gems owns Gem ID and issued recommendation when present. Nearby filters the list locally. Guide submissions are matched to the requested contributor. An unranked guide result has no visibility stamp. | Private surface keys retire prior audiences. Only the latest refresh may finish. Tests include saved state, guide identity, stale destination results and removed access. A separate nearby-Gem endpoint cannot establish client coverage. |
| CompassTravelerRow | Compass owns traveler results and Passport visibility under the signed-in preference. The direct traveler response supplies no invented rank stamp. | Recheck on focus, account and setting change. Preference read failure withholds results on both sides. Explicit opt-out remains off. A missing preference retains the existing default. |
| Profile analytics and private earnings | Creator economy owns the signed-in earnings summary and eligibility. No client-calculated rates or public recommendation receipt. | The private screen discards obsolete reads. Local database route tests cover private access and audited corrections. Screen tests used fixture responses including held and corrected amounts. Claude owns financial changes. |
| Roam Following, Live Plans and linked offers | Roam owns outing IDs, viewer grants, named offers and its own paging. See [catalog evidence](roam/discovery-catalog.md). | Prior catalog evidence and the newer [Trips and Roam checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trips-roam/README.md) cover different runs. No Discovery impression was inferred from a seat request. |

## Corrections and limits

December 15 follow-up · `b452aae20` and `722fc1d36` · [Place and Telegraph evidence](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/place-card-access/README.md)

A single audited place change and restoration reached Map, guide, Saved and Telegraph readers through refreshed fixtures. The original author, another member, departing member and outsider received 3, 2, 0, 2 and 2 permitted card reads across the original, departure, withholding, restoration and later rejoin stages. Saved stayed private. PostgreSQL ran the actual moderation decision. The clients and downstream transport used synthetic identities. The 16 native governance checks, 1,225 API checks and 76 database checks passed. Migration 4324 closes raw client reads of the stored live card while preserving ordinary messages. It must stay installed during application rollback if any references remain. The dedicated reader rechecks history bounds, membership, blocks and the source. The final write still follows a separate authorization read.

The 1,325 local phone component checks include a rejected mid-reconnect page, logout, session replacement, account switch, an unchanged edit timestamp during source withdrawal and deletion before offline reopen. The last check inspects the cache write. Legacy snapshot keys are retired. No device storage erasure or physical restart was verified. Ordinary offline text remains available. The generic card displays a neutral notice. No live detail screen was enabled. Additional historical pages and cross-device behavior remain open.

The server tests follow a canonical place through Map, Saved, Gem guide reads and Telegraph previews. A reused Telegraph reference must check each viewer and recheck withdrawn Memory grants. A single assembled response can reuse a decision for that viewer. Forty Gem references used one source batch and three moderation batches. Unreadable visibility never authorizes a preview. This covers specific readers and grants. A full thread membership and device cache matrix is outstanding.

The shared v2 replay matched 214 ranking inputs and 16 portfolio cases. At 48 candidates Pulse returned c020, c022, c009, c029, c042, c028, c011 and c037. Discovery and Trips/Plan returned c020, c022, c009, c042, c029, c028, c011 and c037. Each matched its respective reference order. The first replay had no HTTP exports. A separate loopback run with the mobile client, Express and synthetic database fixtures added 62 owner snapshots to the same 214 cases. All 276 matched. The 30 HTTP receipts and a separate 30-action transcript across both menus matched. These are overlapping local regressions. No external provider was contacted.

## Events and retained screens

In the initial connected test the client returned eight menus and the observer retained seven. The surrounding HTTP path deliberately isolates observer exceptions. The original log did not identify the missing result. A wall-clock change during an owner read can reject the comparison. The serial test now samples the clock for each request after prior actions and records refusals for assertion outside the callback. The original count, budget, consent, eligibility, digest and action checks remain. Separate production-clock tests require refusal on stale input and drift during ranking.

On event detail, the host controls, attendee views and sheets now retire together if an access check fails, returns a private preview or identifies the wrong event. Only the latest refresh may settle. A pending hide is scoped to that screen. The app reuses the existing event bookmark owner for a parallel viewer-specific read. A failed read offers a retry. A failed removal cannot acknowledge success, and an uncertain toggle rolls back and rereads before a retry. The separate feed collection and Saved list contracts remain in place.

The server checks used local fixtures. The screen tests mounted event detail separately. The connected replay used the mobile event services with native networking and viewport observations simulated. It did not drive native navigation, device image eviction or a process restart.

## Saved events and direct trip additions

December 16 · `4afa18cb4`, `527fdf3ca`, `8b478c88d` · [Local results and reproduction](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/saved-events-and-translation/README.md)

The direct save previously checked only the event state. Saved pages reloaded the entire bookmarked set without viewer checks. A malformed receipt could drop into a direct save or trip addition. The original trip add accepted a member role after departure, yet an older trip owner with no explicit row was refused.

[Event routes](../../artifacts/api-server/src/routes/events.ts) now use the existing block, visibility, eligibility and Trips membership checks before dispatch. A provided receipt requires a valid ID and device session, even on a duplicate request. Independent saves remain available outside a menu. The original unsave can still remove a bookmark after withdrawal. The trip kernel and legacy plan owners remain in place.

The saved page shares the feed's batch filter and [event detail visibility decision](../../artifacts/api-server/src/lib/eventViewAccess.ts). It preserves private invitations and authorized group events, never caches a list for reuse and sorts ties by event ID. The 51-bookmark case checked two pages and one read each of roles, RSVPs, circles and trip membership for the first 50. A withdrawn event can shorten a page. The endpoint retains the original bookmark offsets. No claim of exhaustive mobile paging or automatic invalidation on another device.

The 4336 database waits apply to attributed writes. Direct actions use route checks, with a remaining interval between those reads and the owner write. Access after a concurrent direct write, downstream plan field visibility, native caches and cross-device timing require separate evidence.

## Events list on return

December 16 · `16add575e` and `596f742fe` · [Local tests, inputs and replay](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/event-screen-privacy/README.md)

The [existing Events screen](../../travel-buddy-standalone/app/%28tabs%29/events.tsx) rendered a prior session's cards before it could check access. Its five-minute focus shortcut left revoked cards visible. A delayed page could overwrite a different account, and a pending discard prompt remained usable across sessions. The previous timer-only unit examples cannot establish current screen behavior.

The screen now uses the existing private surface key, focus lifecycle and owned requests. It retires the old snapshot without displaying it. Returning to the screen requests fresh cards, and the primary rows can appear before category results. Refresh failure withholds affected cards and offers a retry. Nearby lookup requires another gesture after refresh. A lost save response triggers a read. Discard requires the reviewed ID and server timestamp, an unchanged owner and one matching deleted row. Earlier clients still protect against an edit during the request.

The privacy fix can add requests on return and reset the scroll position. Device scrolling, location permission dialogs, process death and time to first authorized content still need release measurements. The separate publish path creates the event before removing the draft. Its interrupted cleanup and replay remain to be tested. The first saved page alone cannot establish the state of every bookmark.

## Bookmarks beyond the first page

The saved row still previews page one. A complete first page establishes all bookmark states. On a full, permission-filtered or older page, every returned bookmark is known but missing IDs remain unknown. The existing Events owner checks up to 50 distinct displayed IDs at a time through `POST /events/saved/status`. The request uses the account and session of the list. It carries IDs in the body and the server returns only permitted IDs and bookmark status. A successful response withholding a card removes it across rows. An unavailable check keeps the affected controls hidden and offers retry. The general list's collection flag remains separate.

[Local checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/event-bookmark-pages/README.md) covered a viewer with 51 saves, a different viewer's save, a withdrawn card, denied access and failed reads. The mounted screen sent one extra request for two distinct IDs repeated across sections, none on a complete page. A canceled nearby check can run again after location access returns. Deploy the API before the client. Older APIs without status support leave unconfirmed controls unavailable. Device latency and cross-device changes after the last successful check remain open.

## Event self check-in

The server retains the existing Going RSVP requirement, time window and [TM-EV-01](../ops/testing-mode-flows.md) self-report rule. It checks event access at submission. A Going participant can still see a live friends-only event without a friendship. Blocks, bans, lost circle or trip access and a failed verification check bar attendance. The event and user key protects the first arrival. A conditional fill covers a host-created attendance record with no arrival and preserves host fields.

On a lost response the mobile card reads the existing event detail once for the initiating session and attendee. An unknown result allows explicit retry. A confirmed self-report alone does not establish host confirmation. [Local results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/event-attendance-retry/README.md) distinguish simulated HTTP calls, mounted controls and a PostgreSQL concurrency experiment. The SQL run uses the baseline table and primary key. It does not exercise a hosted API or serialize access withdrawal with the write. RSVP changes during the write, host corrections, waitlist and actual device interruption remain separate checks.

## Telegraph event voice and catch-up

The existing call gateway now consults event visibility before admitting a participant. It rechecks host blocks for staff. The call store distinguishes an unavailable session or roster from an empty room. The authenticated presence read uses private, no-store responses. The card cancels polling and retires its subscription when hidden. A late event, session or superseded request cannot restore listener counts. Returning viewers need a fresh response. Zero joined listeners stays zero. The existing call actions continue to own starting and joining.

The live-reference message subtype now has the same audience classification in both producer lists. The previous dynamic entry assumed a public reference without any copied prose, despite the stored snapshot and optional note. A reader of the ordinary catch-up gets message metadata. Only the dedicated reader checks the current place and thread access to resolve the reference. The generated inventory includes migrations 4324 and 4329. [Local evidence](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/telegraph-event-rooms/README.md) covers the current API and mobile contract separately. It does not prove a running media connection ends at withdrawal. Confirm session ownership during native media connection, in-call withdrawal, provider disconnect and reconnect on physical devices.

## Interrupted private hides

December 16 · `2cf2822b1` · [Local inputs, reruns and checksums](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/interrupted-menu-hides/README.md)

The existing focus refresh could start before a private hide committed. A page arriving later restored a hidden Pulse suggestion. Trips kept the pre-hide card if the response was already on screen. The client also accepted an unexpected status inside an HTTP success response. The new tests reproduced all three cases.

The [existing action service](../../travel-buddy-standalone/src/services/eventMenuEvidence.ts) verifies the original login and an accepted, replayed or private hide receipt. Both screens retire earlier menu reads when a hide settles in the initiating session. A lost response triggers a read without repeating the write. Late replies cannot pop the next screen or discard another viewer's menu. No private list is stored on the device. The server still owns visibility. An uncertain write remains unconfirmed until the next read or explicit retry.

Local coverage includes a returned Trips screen, a delayed Pulse read, a lost reply and a viewer change. A separate loopback run exercised the mobile services and real application routes. It used synthetic accounts and simulated visibility observations. The 222 comparisons include 214 reused inputs and eight fresh HTTP snapshots. The count overlaps the earlier 276-case replay.

## Offline images

December 16 · `2d968139f` · [Local inputs, commands and results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/offline-image-revocation/README.md)

The [existing media cache](../../travel-buddy-standalone/src/services/media/mediaCache.ts) keeps its account-specific keys, indexes, freshness limits and byte budget. While a transfer is pending, denial can remove an individual reference. A newer save, removal or account clear can retire a pending entry. Separate download paths keep an old completion from overwriting or deleting a freshly authorized image. Files are indexed only after the write is checked. The original observation time still determines age. Reads recheck the viewer after storage responds.

Saved place warm-up uses the [same permission checks](../../travel-buddy-standalone/src/services/media/mediaOffline.ts) as a foreground read. An explicit refusal retires both the saved and recently viewed projections. An outage can use a permitted, dated copy. A delayed earlier read cannot restore the refused page. A missing local credential alone does not establish a new server denial.

The local run exercised memory-backed storage and simulated transfers. It did not exercise the native file system, operating system image caches, a process killed during transfer, storage deletion failures or a withdrawal on a second phone. Devices cannot observe a new server decision while disconnected.

## Retained event cards

December 16 · `9379d218b` · [Local inputs, raw logs and commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/graph-and-event-access/README.md)

On the old 4263 functions a retained friends-only event could still produce a new observation after the friendship ended. Both Pulse and Trips/Plan accepted stale actions in nine cases each. [4336](../../artifacts/api-server/src/migrations/4336_event_menu_audience.sql) extends the existing response and action owners. At issue it records the host, exact update instant, visibility and reviewed terms revision privately. The service checks the displayed event against this snapshot. At action time the owner checks the current source and audience again, including after blocked writes. The existing route still handles specialized eligibility. A changed source requires refresh. Earlier receipts stay in place without inventing a source revision. A review withdrawal invalidates the retained card without permanently excluding a newly eligible listing. No rankings or private bindings are served.

Local checks covered both directions of a block, lost friendship, event ban, suspended host, withdrawal, cancellation, a microsecond edit, a new host and a separate reviewed-source correction. A delayed write first returned a refusal while leaving a bookmark. After the fix, revocation during either wait left zero bookmarks and one original observation. The 30-action reference transcript exercises the preserved 4263 contract. Authorization races have separate local evidence.

For rollout, verify 4263 and reviewed source dependencies first. Drain writes, apply 4336 before the new API, verify the registered checksum, signatures, service permissions and schema cache, then restart workers or let the capability cache expire. Refresh older lists before acting. On failure drain and [pause](../../db/rollback/2026-12-16-4336-event-menu-audience-rollback.sql) all seven service calls, retaining receipts. Restore the verified 4336 bodies before [resuming](../../db/rollback/2026-12-16-4336-event-menu-audience-resume.sql). Confirm the original receipt still replays once before reopening. The local rehearsal used a partial template through 4319 plus 4336. Target verification remains open.

Open work includes multi-device revocation, native image caching and a connected dispute correction with Claude’s payment owner. Indoor guidance, sponsorship and new payout rules remain separate. No release gate changes follow from these local runs.
