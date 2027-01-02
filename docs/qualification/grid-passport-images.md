# Roam Grid and Passport stamp images · December 17

[Claude’s delivery](/Users/areyouok/build/rumazi-claude-handoffs/20261217T154339Z-claude-grid-passport-images/README.md) started at `394e9fc27`. [Review and commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/grid-stamps-review-dec17/README.md) cover `01466d055` and the separate combined candidate `5b4343266`. This closes the local MOB-IMG-4 image sizing and rendering review. The original Discovery header experiment and the six-journey baseline stand.

## What changed

- The existing Grid poster now requests a rendition large enough for the tile and screen density. Unknown sizes and smaller originals keep their prior path. Playback remains on the checkout’s existing owner. The combined candidate still authorizes private clips and uses viewer-bound delivery.
- Claude’s scroll optimization keeps the half-visible rule. The review moves geometry publication into React’s commit phase and checks for a scroll while a new layout was being rendered. Loading more, saving offsets and opening a tile still run through the existing handlers.
- Most Recent uses the available stamp thumbnail. A stamp without one retains the existing fallback. The detail view no longer prefetches the same artwork into a separate native image cache. The share capture still waits for the artwork.
- The [mounted trace](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/grid-stamps-review-dec17/grid-metrics.log) identified a second cost. With Claude’s patch, 185 individual lookups reached the batch signer for 185 references. The existing endpoint accepts 50 per request and checks each item. The [hydration hook](../../travel-buddy-standalone/src/services/mediaUrl.ts) now groups single private references mounted together, only for the same viewer epoch, width and quality. It clears the group before dispatch, checks the audience again and provides each caller only its own result. The existing signer still controls grants, chunking, transforms, retry, offline fallback and expiry. No extra persistent cache was added.

## Same 120-item Grid trace

| Measured in the local harness | Original | Claude’s patch | Combined candidate |
|---|---:|---:|---:|
| Signing requests on first open | 24 | 24 | 3 |
| Signing requests across the trace | 168 | 185 | 18 |
| References submitted | 168 | 185 | 185 |
| MasonryGrid renders | 485 | 260 | 260 |
| Changes in tile visibility | 584 | 584 | 584 |
| Play / pause calls | 73 / 67 | 73 / 67 | 73 / 67 |
| Feed page requests | 9 | 9 | 9 |
| Stale viewer or item frames | 0 | 0 | 0 |

The first two columns reuse Claude’s frozen traces. The third ran the same byte-verified harness and fixture against the integrated tree. All 230 item and dimension bindings from the patch matched. The order of some downloads changed. The model estimated 75.43 MB originally and 29.05 MB with the changes. First visible image went from 1,888 to 432 ms in the model. The model uses fixed signing latency and a synthetic network. The server still checks each item, and its latency under load is unmeasured. No claim of a native timing, memory or network result follows.

## Remaining work

- Follow the [device and staging checklist](/Users/areyouok/build/rumazi-claude-handoffs/20261217T154339Z-claude-grid-passport-images/DEVICE-FOLLOWUP.md) for private image and poster transforms, scrolling, real bytes, memory, playback and share capture. The [player follow-up](#grid-video-previews) reduced simultaneous players in the model. The [current Grid loading results](#grid-loading-and-refresh) supersede the earlier off-screen binding and clip figures. The [return comparison](#grid-return-and-viewer-changes) covers local resume time and mounted images. Check the remaining signing calls, native resume, footer focus and peak memory on a release device. Private image disk caching remains disabled.
- At `1c60bd725` the collection chip can use the smaller HTTPS thumbnail when the API returns a single active artwork pair and the full URL exactly matches the definition. Mismatched art, different signatures and unpaired sources keep the original. A failed thumbnail falls back once to the full definition and then to the placeholder. All 16 mounted checks and 17 mapper and grouping tests passed. The original handoff fixture supplied different art, so it remains deliberately on the definition. Measure actual match rate and transfer on device before claiming savings. The [nested grid](#passport-stamp-row-rendering) follows its page viewport.
- The private media signer, reader permissions, underlying API and migration contracts, live rescue, ranking and RAB gates remain unchanged.

## Full stamp collection · December 17

Follow-up F6 is repaired locally at `823f93aec` and on the combined candidate `f2f7239d2`. [Evidence and commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/passport-stamps-modal-dec17/README.md).

The full collection used to issue a second first-page read. Only the tab connected its scroll position to the stamp loader. The [Passport screen](../../travel-buddy-standalone/app/(tabs)/passport.tsx) now gives both views the existing owner list with its loading state, updates and retry. The [full view](../../travel-buddy-standalone/src/components/passport/PassportStampsFullView.tsx) retains its own scroll position and shares the same 400-point threshold. A short list can continue by button. A public profile keeps its own reader. Changing viewers retires the open sheet.

The [existing hook](../../travel-buddy-standalone/src/hooks/usePassport.ts) now discards an old page and its completion callback after refresh. A failed page preserves the loaded stamps, reported total and retry offset. A repeated identifier cannot replace an edit already shown in the list. The server total includes revoked rows and controls paging. The collected count still excludes those rows.

The integrated run passed 78 component tests across 19 suites, including opening the collapsed Stamp collection, automatic and manual paging, late responses, retry, a public profile and an account switch. The existing 132 mobile test type diagnostics across 50 files did not increase. This covers the local owner flow. Offset paging cannot guarantee a consistent snapshot if rows move or disappear between requests. Device scrolling and real service latency remain open.

## Private video posters

The [original backdrop probe](/Users/areyouok/build/rumazi-claude-handoffs/20261217T154339Z-claude-grid-passport-images/followups/GridTile.letterboxBackdrop.followup.component.test.tsx) identified a raw private reference reaching the native image. The web path also passed the reference directly to an image. Resolving it in the caller can lose the private cache classification. The [existing image owner](../../travel-buddy-standalone/src/components/ui/DisplayMediaImage.tsx) now draws the blurred fill with the original reference, viewer and retry scope. Grid changes the presentation of its sized poster in place. Watch and the shared player show one layer at a time. Missing or refused backdrops stay dark and expose no controls.

[Local evidence](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/video-poster-delivery-dec17/README.md) covers upgrade `fc4b40ce0` and integrated `0dfade2f8`. Watch rechecks saved links and preloads only distinct public HTTPS posters from the next two items. In the four synthetic private/public pairs the upgrade used to dispatch two native preloads per pair. Each now dispatches one public preload to the image library used for display. The integration retains its authenticated relay. Tests cover credential refresh and refusal, changing accounts, late replies and the actual cache expiry margins of each checkout. The integrated run passed 212 component checks, 60 Node checks and one web rendering check. Real device scroll costs and transfer sizes remain open.

## Grid video previews

F3 had two costs. At this checkpoint the viewer-scoped signer handled clip authorization in page batches. The player itself also mounted for every loaded video. The [Grid](../../travel-buddy-standalone/src/components/media/MasonryGrid.tsx) now combines the existing half-visible test with the [shared media lifecycle](../../travel-buddy-standalone/src/hooks/useMediaSurfaceActivity.ts). The [tile](../../travel-buddy-standalone/src/components/media/GridTile.tsx) leaves its sized poster in place and gives Expo the muted looping playback setting at load. Leaving view, switching tabs or backgrounding removes the player. The combined app still requires an authorized source.

[Reproduction and raw results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/grid-player-visibility-dec17/README.md) compare the first three revisions with identical fixtures and a native player double. The [shared activity check](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/grid-shared-activity-dec17/README.md) reused those traces and added one run of the final combined app.

| Combined checkout | Peak players | Mounts | Grid renders | React commits |
| --- | ---: | ---: | ---: | ---: |
| `d38346870` baseline | 34 | 64 | 260 | 495 |
| `3d1b5bd0c` visible players | 4 | 73 | 263 | 495 |
| `8d9ca895c` short visits stay on the poster | 3 | 25 | 263 | 536 |
| `35f609177` shared activity owner | 3 | 26 | 260 | 536 |

The first fix increased total mounts during fast scrolling. I used Watch’s 150 ms minimum viewing time for videos entering view. Clips already eligible on their initial render incur no delay. Exit remains immediate. The timer adds React commits. Actual frame times, decoder use and memory need release-device testing.

All 120 items, 584 visibility observations, nine page reads, 18 signing requests for 185 references, image events and viewer navigation matched. No stale poster frames appeared. The [autoplay hook](../../travel-buddy-standalone/src/hooks/useInViewAutoplay.ts) now handles timing only. It runs per tile again. Tile renders rose from 1,085 to 1,129. The intermediate revisions used a per-grid hook and their tile counts cannot be compared. The final combined tests passed 52 checks, including navigation cleanup and private playback. The earlier 117 and 27 checks overlap these.

## Passport stamp row rendering

The [Passport page](../../travel-buddy-standalone/src/components/passport/PassportScrollView.tsx) now gives the [existing stamp grid](../../travel-buddy-standalone/src/components/stamps/StampGrid.tsx) the scrolling viewport in the owner tab, full collection, public Passport, public profile and country screen. React Native measures each row and mounts nearby cards. A partially measured page can look short. The final loaded row must report its layout before the parent can request more within 400 points of the bottom. Leaving the window retires that signal. Manual continuation and retry remain available.

[Local measurements and commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/passport-stamp-window-dec17/README.md) cover `20022920d` and combined `2facf2871`. With 120 stamps including the featured one, the grid initially mounted 21 of 119 distinct cards and peaked at 45. Initial card image bindings fell from 116 to 20. Modeled initial card image bytes fell 82.6%. All six scroll traces reached every loaded card across one, two and three columns. The web checks exercised public filtering, blocking, detail identity and country retry. Release-device frame pacing, transfer size and accessibility focus remain open.

## Stamp withdrawal and profile changes

At `0b9e02c49` and combined `2f6bbad3c`, [StampsTab](../../travel-buddy-standalone/src/components/StampsTab.tsx) drops the previous collection when either person blocks the other or the profile changes. A late reply cannot restore the previous profile. Open details now follow corrections and close when the current collection excludes the stamp. A returning stamp requires a new tap. The existing readers and owner visibility rules are unchanged.

[Reproductions and local results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/passport-stamp-withdrawal-dec17/README.md) include 30 component checks, both web cases and 26 overlapping checks on the combined candidate. The tests supply updated data locally. Cross-device delivery remains open.

## Grid loading and refresh

[Local traces and test results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/grid-poster-window-dec17/README.md) cover `8eddecf82` and `d365bd902`, combined at `38de238bb` and `19f06ee6e`. The existing [MasonryGrid](../../travel-buddy-standalone/src/components/media/MasonryGrid.tsx) starts nearby media immediately and defers distant tiles, including private clip requests on the combined checkout. Dimensions, accessible actions and autoplay thresholds stay intact. [GridFeed](../../travel-buddy-standalone/src/components/media/GridFeed.tsx) now clears both scroll positions on refresh and drops obsolete restoration timers.

The original 120-item trace went from 19 to 12 first-open image bindings and from 89 to 64 duplicate downloads. Completed and partial model bytes fell 10.2%. The first image still appeared at 432 modeled ms. The original probe kept its old offset through refresh. Off-screen bindings fell from 177 to 129 with the original probe and from 168 to 129 with an identical reset on both app versions. All 584 visibility observations matched. The final trace had no unbound visible tiles or stale media.

The first slow scroll issued two more signing calls. Total calls rose from 18 to 20 while references fell from 185 to 162. Returning to Grid showed 628 pending tile observations, up from 547. Peak mounted images stayed at 117. A release phone and authorized staging remain necessary to measure transfer, memory, time to resume and signer cost.

## Grid return and viewer changes

The [local comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/grid-mode-return-dec17/README.md) reuses the previous combined baseline and the same 120 items. At `ef632893b` and combined `5ae2dea9c`, [MasonryGrid](../../travel-buddy-standalone/src/components/media/MasonryGrid.tsx) prepares the top and the clamped return viewport until native scrolling takes over. It releases distant images while retaining accessible tile controls. [GridFeed](../../travel-buddy-standalone/src/components/media/GridFeed.tsx) binds the list, saved scroll position, reads and full-screen handoff to the viewer. A delayed tap can see newly appended rows but cannot launch a removed item.

At the restored position, all seven posts were loaded at 1,712 ms, down from 2,672 ms in the 64 ms samples. Peak mounted images fell from 117 to 97. Modeled transfer including partial requests fell from 26.09 to 19.80 MB. First-screen times and peak players held steady. Cancellations increased. Account changes now start with an empty list and perform a fresh read, adding one feed request and two signed references. All 584 previous visibility changes were preserved. The new layout after switching viewers added four transitions. Signing calls stayed at 20.

## Grid continuation and retry

At `720f21944` and combined `3f81fc769`, the [Grid reader](../../travel-buddy-standalone/src/hooks/useGridFeed.ts) preserves the existing [feed contract](../../artifacts/api-server/src/routes/mediaFeed.ts) when a whole window is filtered. Short or empty batches can continue manually. A failed append retains checked rows for a retry using the same cursor, session and nearby selection. Empty or duplicate-only batches pause automatic loading. A repeated or expired cursor offers a fresh read. The [service](../../travel-buddy-standalone/src/services/mediaFeed.ts) rejects an unexpected session and failed eligibility reads even on HTTP 200. The reader retires visible rows and queued viewer data on refusal.

[44 focused Grid checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/grid-mode-return-dec17/paging-suite.log), [10 service checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/grid-mode-return-dec17/paging-node.log) and the [combined reader cases](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/grid-mode-return-dec17/paging-combined-transport.log) passed. The normal catalog trace matched the previous combined run in all 644 samples and 527 events. The combined reader cases overlap the Grid suite. Native footer focus and actual scrolling remain open.

## Loads for 200 pictures

A run in the iPhone simulator on December 27 at `c6d783a7d3` reported 14 loads after opening, 200 after a slow pass and 486 after a fast pass over 200 local pictures. The counter was never set back, and the fast part went up the list and then down again. So 486 is the sum of three ways through the list, not the cost of one.

[The mounted test](../../travel-buddy-standalone/src/components/media/__tests__/MasonryGrid.imageRequests.component.test.tsx) repeats the same fixture, viewport and scroll steps and gets the same totals:

| Part | Loads | Most for one picture | Counter after it |
| --- | ---: | ---: | ---: |
| Opening | 14 | 1 | 14 |
| Slow, down | 186 | 1 | 200 |
| Fast, up | 142 | 1 | 342 |
| Fast, down | 144 | 1 | 486 |
| Jump to the top | 0 | 0 | 486 |

All 200 tiles were mounted once and stayed mounted. No picture was asked for twice on one way, and no tile on screen was empty at any step. At the bottom the grid still held 58 pictures. The other 142 had been released to limit memory, and these are the 142 that loaded on the way up. The first rows stay held, so a jump to the top costs nothing. An earlier trial of narrower bands raised duplicate downloads, so the bands are unchanged.

A repeated load is not always a repeated download. Public pictures can come from the memory or disk cache. Private pictures are kept in neither, so each return to a released private picture downloads it again. Its signature is reused while valid. The transfer on a real phone and service is not measured.

The search found two faults that do not add to the 486, because on a phone the grid is as wide as the window:

- A public picture was loaded again when only the size of its box changed, although its address holds no size. This also hit the public headers of place cards when the window changed. [DisplayMediaImage](../../travel-buddy-standalone/src/components/ui/DisplayMediaImage.tsx) now starts again for a new size only when the picture is private.
- On a tablet and the web the grid first drew itself as wide as the window, then as wide as its column. Private pictures were signed and requested at both sizes. [MasonryGrid](../../travel-buddy-standalone/src/components/media/MasonryGrid.tsx) now waits there for its own layout before the first request. Phones do not wait.

The code of the other long lists was read for the same cause. The grid tile, the place card header, the profile card, feed photos, Passport postcards and event covers pass a size with the picture. Only the first two take it from the layout. The others are fixed: 52 points for the profile card, 400 pixels for feed photos and postcards, 600 pixels for event covers.

Feed photos, Passport postcards and the event covers in Discovery had another fault. The card signed a private picture at its size, and the image component inside it signed the same picture again as the original. When the original's answer came first, both were loaded. Now only the image component signs, at the size the card gives it ([shared hook](../../travel-buddy-standalone/src/hooks/useSizedMedia.ts)). The covers on event cards had been signed as the original and now use 600 pixels too. If the size is refused or does not load, the picture is signed once more as the original. A cover that is a video file is never given to the native image view. The poster stored beside a private video is signed and loaded in its place, once. Without a poster the placeholder stays. [The mounted test](../../travel-buddy-standalone/src/components/__tests__/privatePictureOnce.component.test.tsx) finds one signature and one load for each private picture on these cards. When the signer gives no answer, for example without a connection or at its rate limit, or when the login token cannot be refreshed for a moment, these cards keep a placeholder and ask again at the next block, mute, dismissal, credential refresh or change of the viewer. After a sign-out nothing can be signed, so the placeholder stays. The next account gets only what is signed for it. A picture that the signer refuses, or whose original does not load either, stays a placeholder on them until the card is given another one. Only the video cover in Discovery asks again after a refusal. A credential refresh of the same account signs and loads nothing again for a picture that is drawn. If the native view asks for its bytes again with the old credential and fails, the picture is asked for once more with the new one. That is so for a private picture. A public one that does not load gives its fallback, also after a refresh. Passport stamps bind one address that does not depend on the layout. The loads of these lists during a fast scroll were not counted.

The [release limits](release-device-limits.md) set no limit for the number of loads or image bytes. Their scrolling limit needs a real phone and stays NOT RUN.
