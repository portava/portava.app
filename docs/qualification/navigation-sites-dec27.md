# Navigation sites the checker could not settle — December 27

Roadmap line 313. The navigation checker lists 34 suspected call sites and 47 that it can only judge at runtime. Each was read at both ends: what opens it, whether the screen exists, whether the parameters are right, where Back leads, and what happens without the object. Nothing here was seen on a device; line 313 stays open for that.

| Result | Suspected | Runtime only |
|---|---|---|
| Fixed, with a test that failed before | 1 | 10 |
| Correct as it was | 32 | 30 |
| In a component that no screen shows | 1 | 7 |

Paths are under `travel-buddy-standalone/`. The numbers are the checker's own, for the source that it read. `navigation-sites-dec27.reviews.json` holds the suspected sites' reasons in the checker's format, tied to the source fragments that make them true.

**Back.** *Push*: the page opens above the present one and Back returns to it. *Replace*: the finished step goes away and Back leads to the page before it. *Outside*: the browser or another app opens and the page stays where it was.

**Cold start.** A page that a link opened first has nothing below it. "Fixed" means that its Back did nothing there and now leads to a tab: 34 pages, `app/__tests__/coldStart.waysBack.component.test.tsx`. "Yes" means it already led somewhere.

## Suspected

| Site | What it opens | Result | Why | Back | Cold start |
|---|---|---|---|---|---|
| S0263 `app/(tabs)/passport.tsx:218` | Preview Public Profile | **Fixed** | Did nothing for an account without a username. Now a notice leads to the username page. `passport.ownHighlightsUnreadable.component.test.tsx` | Push | Tab |
| S0419 `app/events/create/index.tsx:219` | An existing record from "did you mean" | Correct | Only gem, place and event pass, with a checked id, and the route is built from that id. `duplicateDetection.test.ts` | Push; the draft stays | Fixed |
| S0421 `app/events/create/index.tsx:705` | The published event | Correct | An empty id stops with "Could not confirm publication" | Replace | Fixed |
| S0428 `app/events/list.tsx:254` | The host's profile | Correct | Handle, else user id; the profile page resolves both | Push | Fixed |
| S0444 `app/gems/[id].tsx:462` | The gem's place | Correct | Drawn only when the loaded place has this gem's place id | Push | Yes |
| S0462 `app/gems/submit.tsx:304` | An existing record from "did you mean" | Correct | As S0419 | Push; the form stays | Fixed |
| S0499 `app/map/index.tsx:501` | A direct chat | Correct | Opens only with a thread id. The chat takes the other person from the server, so the unread parameter does no harm | Push | Fixed |
| S0514 `app/media-perspective/[id].tsx:60` | A link of the context sheet | Correct | A row without a link is disabled | Push | Fixed |
| S0566 `app/messages/[id].tsx:1674` | View Trip | Correct | Drawn only for a trip chat with a trip id | Push | Yes |
| S0698 `app/reminders/[id].tsx:255` | The reminder's object | Correct | Disabled without a route; the object is read before it opens | Push | Yes |
| S0733 `app/saved-places.tsx:68` | A saved place | Correct | A link that cannot be built disables the row | Push | Fixed |
| S0734 `app/saved.tsx:191` | A saved object | Correct | Without a route the row is plain text that says "unavailable" | Push | Fixed |
| S0799 `app/telegraph/new.tsx:84` | A new direct chat | Correct | As S0499 | Replace | Fixed |
| S0840 `app/u/[username].tsx:205` | A direct chat | Correct | As S0499 | Push | Yes |
| S0889 `src/components/HighlightViewer.tsx:457` | The chat of a reply | Correct | "Sent" exists only with a thread id. `highlightReply.component.test.ts` | Push, after the viewer closed | Fixed on `highlights/[id]` and Messages |
| S0915 `src/components/NotificationToast.tsx:96` | A notice's page | Correct | Every route the server puts in a notice has a screen; an unknown one opens nothing. `notificationRoute.test.ts` | Push | Yes |
| S0943 `src/components/PulseFeedCard.tsx:101` | Shared web link of a post | Correct | `/posts/:id` is the post page | Outside | Yes |
| S0966 `src/components/ReviewsSection.tsx:201` | Write a review | Correct | The gem page passes its place's id with the kind "place" | Push | Fixed on the review page |
| S0973 `src/components/ShareSheet.tsx:91` | Shared web link of a post | Correct | As S0943 | Outside | Yes |
| S1089 `src/components/map/MapCarousel.tsx:988` | A direct chat | Correct | As S0499 | Push | Fixed |
| S1090 `src/components/map/MapCarousel.tsx:997` | Stamps of a country | Correct | Without a country the Passport tab opens | Push | Fixed, and on the country page |
| S1093 `src/components/map/MapEntityActionRow.tsx:447` | A direct chat | Correct | As S0499 | Push | Fixed |
| S1100 `src/components/map/MapEntityPreviewCard.tsx:406` | A direct chat | Not shown | No screen uses the component. The link itself is right, as S0499 | None | None |
| S1106 `src/components/map/MeetHereSheet.tsx:288` | The meetup just made | Correct | Without an id the list of meetups opens. `MeetHereSheet.audience.component.test.tsx` | Push | Fixed on both meetup pages |
| S1107 `src/components/media/AddGemForm.tsx:144` | An existing record from "did you mean" | Correct | As S0419 | Push; the form stays | Yes |
| S1261 `src/features/media/services/perspectiveOpeners.ts:90` | An event or a trip | Correct | The server always names the kind, and the id is that object's id | Push | Yes |
| S1262 `src/features/media/services/perspectiveOpeners.ts:95` | A person | Correct | Username, else user id, which the profile page resolves | Push | Yes |
| S1315 `src/features/telegraph/management/ConversationTools.tsx:109` | The chat a message was forwarded to | Correct | Opens only when the receipt names this thread | Replace | Fixed |
| S1347 `src/features/trips/today/TripTodayCard.tsx:246` | The running layover | Correct | Drawn only with a session id. `TripDetail.runningLayover.component.test.tsx` | Push, once per tap | Fixed on the layover page |
| S1357 `src/features/wall/components/objects/wallItemShared.tsx:418` | The author's profile | Correct | Disabled without a handle | Push | Tab |
| S1384 `src/services/shareAdapters.ts:91` | Shared web link | Correct | The plural paths have their own pages. `shareAdapters.test.ts` | Outside | Yes |
| S1385 `src/services/shareAdapters.ts:575` | Shared link of a map object | Correct | Uses the canonical place id. No link for an id with a slash, a profile without a handle or a private trip | Outside | Yes |
| S1386 `src/services/ssoAuth.ts:232` | The identity provider | Correct | The address comes from the sign-in service. Closing the page and errors give a message | Outside, then back to sign-in | Yes |
| S1388 `src/services/stampShareUtils.ts:67` | Shared web link of a stamp | Correct | Both profile pages read `stamp` and open it. `stampShare.test.ts` | Outside | Yes |

## Runtime only

| Site | What it opens | Result | Why | Back | Cold start |
|---|---|---|---|---|---|
| S0001 `app/(auth)/account-access.tsx:19` | The appeal contact | Correct | Configured address only; a failure is said | Outside | Yes |
| S0008 `app/(auth)/sign-in.tsx:250` | The page after sign-in | Correct | The path comes from the function that decides where a signed-in account belongs | Replace | Yes |
| S0383 `app/create-ai.tsx:71` | The finished image or video | Correct | The app accepts only https on its own storage; a failure is said | Outside | Fixed |
| S0414 `app/event/[id].tsx:1161` | Tickets | Correct | https only; anything else is said. `ticketLink.test.ts` | Outside | Yes |
| S0502 `app/map/index.tsx:2476` | View | Correct | Every map object's route has a screen; without a route nothing opens | Push | Fixed |
| S0503 `app/map/index.tsx:2486` | Add to plan, on the detail page | Correct | As S0502 | Push | Fixed |
| S0504 `app/map/index.tsx:2514` | Book | Correct | As S0502; offered only for a buddy | Push | Fixed |
| S0505 `app/map/index.tsx:2610` | The layover of a trip | Correct | Only a layover marker gives a route. `tripLayoverMarker.component.test.tsx` | Push, once per tap | Fixed |
| S0507 `app/map/index.tsx:3472` | A search result without a position | Correct | As S0502 | Push | Fixed |
| S0581 `app/notifications.tsx:145` | A notice's page | Correct | As S0915 | Push | Fixed |
| S0604 `app/place/[id].tsx:277` | The place's website | **Fixed** | "www.example.com" or two addresses in one field opened nothing. Now https is added, the first address is used, and other schemes are not offered. `placeWebsite.component.test.tsx` | Outside | Yes |
| S0689 `app/profile/verification.tsx:111` | The verification provider | **Fixed** | A page that could not be opened gave no message and left the status unread. `verification.failureUx.component.test.tsx` | Outside | Yes |
| S0741 `app/search.tsx:480` | A search result | Correct | One function builds the route; without one the words are searched. `searchRoute.test.ts` | Push | Yes |
| S0783 `app/settings/privacy-policy.tsx:56` | The privacy policy | Correct | https only; a failure is said. `privacyPolicy.component.test.tsx` | Outside | Yes |
| S0784 `app/settings/privacy-policy.tsx:64` | The provider's policy | Correct | As S0783 | Outside | Yes |
| S0785 `app/settings/privacy-policy.tsx:66` | The privacy contact | Correct | As S0783 | Outside | Yes |
| S0865 `src/components/DiscoveryCardMessage.tsx:326` | A shared place or gem | Correct | Known families only; else it says unavailable. `legacyCardLive.component.test.tsx` | Push | Yes |
| S0932 `src/components/PostCardMessage.tsx:170` | A shared post | Correct | As S0865 | Push | Yes |
| S1028 `src/components/admin/AppealEvidence.tsx:21` | Evidence of an appeal | Correct | The link the applicant gave, with its host named first; a failure is said. Administrators only | Outside | Yes |
| S1064 `src/components/discovery/PlaceDetailSheet.tsx:204` | The place's website | **Fixed** | As S0604 | Outside | Tab |
| S1068 `src/components/discovery/PlaceDetailSheet.tsx:484` | Wikipedia | Correct | The server builds the address | Outside | Tab |
| S1091 `src/components/map/MapCarousel.tsx:1007` | A card's page | Correct | As S0502 | Push | Fixed |
| S1096 `src/components/map/MapEntityPreviewCard.tsx:207` | A map object | Not shown | No screen uses the component | None | None |
| S1097 `src/components/map/MapEntityPreviewCard.tsx:262` | A map object | Not shown | As S1096 | None | None |
| S1098 `src/components/map/MapEntityPreviewCard.tsx:301` | A map object | Not shown | As S1096 | None | None |
| S1099 `src/components/map/MapEntityPreviewCard.tsx:359` | A map object | Not shown | As S1096 | None | None |
| S1101 `src/components/map/MapEntityPreviewCard.tsx:446` | A map object | Not shown | As S1096 | None | None |
| S1102 `src/components/map/MapEntityPreviewCard.tsx:589` | A map object | Not shown | As S1096 | None | None |
| S1169 `src/components/place/PlaceCard.tsx:219` | The place's website | **Fixed** | As S0604 | Outside | Yes |
| S1170 `src/components/place/PlaceCard.tsx:233` | The place's website | **Fixed** | As S0604 | Outside | Yes |
| S1173 `src/components/place/PlaceInfoSection.tsx:195` | The place's website | **Fixed** | As S0604 | Outside | Yes |
| S1176 `src/components/place/living/LivingDestinationPage.tsx:540` | Directions | Correct | The server builds the address of the maps app | Outside | Yes |
| S1178 `src/components/place/living/LivingDestinationPage.tsx:714` | The place's website | **Fixed** | As S0604 | Outside | Yes |
| S1220 `src/components/search/SearchResultCard.tsx:244` | A search result | Correct | As S0741; disabled without a route | Push | Yes |
| S1224 `src/components/share/SharedEntityCard.tsx:88` | A shared object | Not shown | No screen uses the component | None | None |
| S1232 `src/components/trip/TripEntrySection.tsx:214` | An official entry source | Correct | The server requires the address for every rule it gives. `TripEntrySection.serverContract.component.test.tsx` | Outside | Yes |
| S1233 `src/components/trip/TripReadinessCard.tsx:119` | "Fix" on a missing item | **Fixed** | The server names dates, a source or a booking and never a page, so "Fix" did nothing. It now leads to the item's section and is not shown when there is none. `TripReadinessCard.fixLinks.component.test.tsx` | Stays on the page | Yes |
| S1241 `src/features/live/SenseNudgesPanel.tsx:176` | A nudge's page | Correct | As S0915; one without a route says so | Push | Fixed |
| S1242 `src/features/media/components/MediaActionPanels.tsx:84` | Directions | Correct | A failure and a missing position are both said | Outside | Fixed |
| S1280 `src/features/memories/social/MemoryShareSheet.tsx:135` | The shared memory's link | Correct | Used only when it is exactly this memory's path | Outside | Yes |
| S1281 `src/features/memories/social/MemoryShareSheet.tsx:151` | The shared memory's link | Correct | As S1280 | Outside | Yes |
| S1314 `src/features/telegraph/linkPreview/LinkPreviewCard.tsx:23` | A link in a chat | Correct | https only. `linkPreviews.component.test.tsx` | Outside | Yes |
| S1331 `src/features/telegraph/sharedContext/ConversationContext.tsx:130` | A shared object, from the chat's details | **Fixed** | For kinds without a page the server answers "/", and the tap led to Home. It now says that the item cannot be opened. `sharedObjectNoScreen.component.test.tsx` | Push | Yes |
| S1332 `src/features/telegraph/sharing/PortavaObjectMessage.tsx:84` | A shared post or its media | Correct | Only for posts and media, which have a page | Push | Yes |
| S1333 `src/features/telegraph/sharing/PortavaObjectMessage.tsx:95` | A shared object in a chat | **Fixed** | A highlight, neighborhood, booking or buddy service opened Home. The card now has no "open". `sharedObjectNoScreen.component.test.tsx` | Push | Yes |
| S1334 `src/features/telegraph/sharing/SharedMessageMedia.tsx:64` | A shared post or its media | Correct | Only for posts and media, which have a page | Push | Yes |
| S1359 `src/hooks/useNotificationHandler.ts:82` | A tapped system notice | Correct | As S0915. `useNotificationHandler.component.test.tsx` | Push | Yes |

## Outside the 81

| Change | Local evidence |
|---|---|
| A place, event, trip or post shared in a trip or circle chat did not open. It does now, for messages and for cards | `src/components/__tests__/GroupChatScreen.sharedObjects.component.test.tsx` |
| `app/plan/[id].tsx` and `app/profile/[handle].tsx` stayed empty when their link named nothing | `app/__tests__/coldStart.waysBack.component.test.tsx` |
| The Back of every other page, about 45 more, needed a page below it. Each now opens the page that it belongs to. A guard finds a new one | `src/components/ui/__tests__/waysBack.test.ts` |
| The checker calls `MapEntityActionRow.tsx:648` broken. It is right: "Book" is offered only for a buddy, never for the place whose id the checker follows into it | Read at both ends |
| The checker calls `stampShareUtils.ts:66` broken. It is right: `/passport/@name?stamp=…` opens the stamp | `src/services/__tests__/stampShare.test.ts` |
| A Compass card in a chat showed an event without a way to open it. It has a button now, to the page the server names | `src/features/telegraph/__tests__/sharedCardTruth.component.test.tsx` |

Still open: the device checks of line 313. A trip, circle or group chat opened by its id alone has no name (`chat-id-only` below).

## The 30 findings of the manual review

An earlier review of `216ba2797` read both ends of each link and confirmed 30 faults: 2 high, 20 medium and 8 low. Each was looked up again in this tree. **29 are repaired. One, `chat-id-only`, is repaired for chats between two people only.** The tests named here passed together on December 27; one result was only read. Nothing here was seen on a device.

| Finding | Severity | Result | Now | Evidence |
|---|---|---|---|---|
| `protect-area` | High | Repaired | Protected places uses the live centre of the map | `mapActionDispatch.component.test.tsx` |
| `chat-id-only` | High | **Partly** | The kind of chat and the other person come from the server. A trip, circle or group chat opened by its id alone, as from saved messages or message search, is still called "Chat" and has no bar to its trip or circle | `threadEntry.component.test.tsx`, for two people |
| `layover-alert` | Medium | Repaired | A tapped alert may carry its page as `url` | `useNotificationHandler.component.test.tsx` |
| `event-reminder` | Medium | Repaired | As above | `useNotificationHandler.component.test.tsx` |
| `trip-reminder` | Medium | Repaired | The reminder names its trip, and older ones are understood | `tripSharedContent.test.ts`, `useNotificationHandler.component.test.tsx` |
| `recovery-new-link` | Medium | Repaired | The reset form opens, also when signed in | `sign-in.component.test.tsx` |
| `cold-back-trip` | Medium | Repaired | Back opens Trips when no page is below | `TripDetail.readinessRefresh.component.test.tsx` |
| `stamp-back` | Medium | Repaired | Back returns to the page before; else the Passport | `stampLink.component.test.tsx` |
| `trip-edit-return` | Medium | Repaired | One copy of the saved trip stays | `tripEdit.joinAndDiscovery.component.test.tsx` |
| `map-permission` | Medium | Repaired | "Browse without location" opens the map, "Open location settings" the settings | `mapActionDispatch.component.test.tsx` |
| `reminder-place` | Medium | Repaired | The place or the gem opens by its kind | `ReminderDetail.targetNavigation.component.test.tsx` |
| `saved-places` | Medium | Repaired | The same rule; a place without a page cannot be tapped | `savedPlaces.component.test.tsx` |
| `search-create-event` | Medium | Repaired | The event wizard | `search.refusal.component.test.tsx` |
| `search-post-pulse` | Medium | Repaired | The post composer | `search.refusal.component.test.tsx` |
| `pulse-people` | Medium | Repaired | Find Travelers | `PulseLiveButtons.component.test.tsx` |
| `brief-same-trip` | Medium | Repaired | The trip page answers the buttons itself | `TripDetail.scrollArchitecture.component.test.tsx` |
| `trip-city` | Medium | Repaired | Discovery opens for the city of the trip | `discovery.cityFallback.component.test.tsx` |
| `compass-place` | Medium | Repaired | The place opens by its id | `CompassPicksSection.buttons.component.test.tsx`, `CompassPassportSuggestions.owner.component.test.tsx` |
| `shared-discovery-card` | Medium | Repaired | The current place or gem, or a notice that it is unavailable | `legacyCardLive.component.test.tsx` |
| `map-passport-country` | Medium | Repaired | The stamps of that country | `stamps.countryTap.component.test.tsx` |
| `roam-find-here` | Medium | Repaired | A search for the place by name | `WatchFeedList.component.test.tsx` |
| `chat-drawer` | Medium | Repaired | The message | `contentDrawer.component.test.tsx` |
| `passport-notfound-back` | Low | Repaired | The page before; else Pulse | `username.anonMenuAbsent.component.test.tsx` |
| `gem-submit-return` | Low | Repaired | One Hidden Gems list stays | `submit.zeroStateActions.component.test.tsx` |
| `explore-passport-tabs` | Low | Repaired | The tab that was tapped | `explore-portava.liveRoutes.component.test.tsx`, `passport.deepLinkTab.component.test.tsx` |
| `chat-rail` | Low | Repaired | The trip chat that a layover opens no longer draws this strip | Read only: `src/components/GroupChatScreen.tsx` |
| `event-add-trip` | Low | Repaired | Trips reads the name of the event itself. The link carries none, on purpose | `trips.headerDeduplication.component.test.tsx` |
| `share-stamp` | Low | Repaired | The Passport link with a stamp opens the stamp | `username.flagGate.component.test.tsx`, `stampShare.test.ts` |
| `visitor-destinations-tab` | Low | Repaired | A visitor is not offered the tab | `username.flagGate.component.test.tsx` |
| `stamp-journey` | Low | Repaired | Journeys opens at that trip | `StampDetailModal.links.component.test.tsx`, `viewerRouteWrappers.component.test.tsx` |
