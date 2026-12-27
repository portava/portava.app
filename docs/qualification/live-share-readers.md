# Who reads a live share, a location or a timer, and what ends it (roadmap 323)

Every place in the API server that reads one of these for somebody, with the test that proves that a withdrawal
ends it. Found by looking up every read of the tables below, not from the list of routes. Local tests only: no
device, no push provider, no hosted project. Database suites (`test/db/…`) are named where they exist; they were
not run for this document.

Tables: `safe_return_live_shares`, `safe_return_sessions`, `trip_crew_location_sessions`, `trip_presence_current`,
`user_location_state`, `circle_presence`, `locate_friends_sessions`, `locate_friends_members`, `layover_presence`,
`layover_crew_location_grants`, `location_sessions`, `location_snapshots`, `plan_checkins`,
`rent_buddy_safety_checkins`, `delayed_post_location_events`, and timed locations in `messages`.

Paths are relative to `artifacts/api-server/src`; tests without a folder are in `test/`.

## The rule for all of them

- The reader decides at the moment of the read. A sweep only tidies the row; a late sweep changes no answer.
- The end counts as ended: at the exact moment, not one tick later.
- What cannot be read is a refusal that can be tried again (503), or the person is left out. It is never "shared".
- Withdrawals: Stop, the end time, Pause or Off in Settings, a block in either direction, leaving or removal, a
  closed, banned or suspended account. An account is closed in two places: a ban or a suspension stands in
  `user_account_states`, and somebody who deactivated the account or asked for its deletion stands in
  `profiles.account_status`. A reader that looks at one of them alone misses the other, so it asks
  `lib/contentOwnerAccounts.ts`, which reads both and withholds what it could not read.

## Safe Return: shares

| Reader | Who gets it | Test that a withdrawal ends it |
|---|---|---|
| `GET /safe-return/live-share/:id` (`services/safeReturn/SafeReturnPrivacyGuard.ts`, `SafeReturnLiveShareService.ts`) | the named contact; anybody else reads the same 404 as for a share that does not exist, before anything about its state | `safeReturnShareGrant.test.ts`: the cases of an unrelated account per state, "withdrawing the contact's permission refuses; granting it again restores", "a removed contact loses the view…", "one millisecond before expiry the share is open; exactly at it, it has ended", "a late sweep changes the row and not the answer". `telegraphRlsAuthorizationMatrix.test.ts` RLS-05. `db/safeReturnAccess.db.test.ts` (blocks, overlapping requests) |
| The sender's own list of a session's shares, and the sweep (`lib/safeReturnScheduler.ts`) | the sender | `safeReturnShareGrant.test.ts` "the sweep ends a share at the moment itself, and the sender no longer reads it as open"; `safeReturnExpirySweepVisibility.test.ts`; `safeReturnLiveShareExpiryHonesty.test.ts` |
| The contact's notice about a share | the contact, not across a block | `safeReturnShareGrant.test.ts` (the notice says that it ended); `safeReturnLiveShareRecipientNotice.test.ts` "a contact blocked with the sharer is not notified" |
| `GET /admin/safe-return/logs` (`routes/admin.ts`) | administrators, behind its own flag; a log of events, no place | `safeReturnAdmin.test.ts`, `safeReturn.test.ts` 12a and 12b. History: a withdrawal does not remove it |
| The sweep's state in `routes/health.ts` | nobody's data: only whether the job runs | `schedulerLiveShareSweep.test.ts` |

## Safe Return: timers

| Reader | Who gets it | Test that a withdrawal ends it |
|---|---|---|
| The crew's safety page (`server/trips/readRoutes/tripProjections.ts`), the trip map (`tripMapProjection.ts`), the crew card (`domain/trips/services/TripCrewLocationService.ts`) | the crew that is on the trip now, when the session is shared with it | `tripCrewSharingPaused.test.ts`: "GET /trips/:id/safety…" and "GET /trips/:id/map…" (pause, blocks, unreadable); `tripRecordLiveViews.test.ts` (somebody who has only the record). A call for help stays in view during a pause, on purpose |
| Trip health, impact and lifecycle (`TripHealthProjection.ts`, `TripImpactState.ts`, `routes/trips-expansion.ts`) | the crew: counts and states, no place | `tripRecordLiveViews.test.ts` |
| Alerts (`SafeReturnNotificationService.ts`, `MissedAlertRecovery.ts`, `lib/pushRetrySafety.ts`) | the chosen contacts and crew, at the moment of the alert | `tripCrewSharingPaused.test.ts` "'I need help' is not held back because its sender paused" and the case of the timer that runs out; `tripRecordLiveViews.test.ts` "the alert of a missed check-in goes to the crew that is on the trip now, with the place"; `pushRetryQueue.test.ts` "…a block made meanwhile stops the push"; `db/safeReturnAccess.db.test.ts` |
| The layover crew's notice (`services/layover/LayoverCrewAbortNotice.ts`) | the layover crew, when the traveler asked | `services/layover/__tests__/layoverCrewAbortNotice.test.ts` (left, blocked, paused, Ghost Mode, unreadable) |
| `GET /me/safe-return/contacts/:userId/passport` (`services/passport/PassportConsumerAccess.ts`) | the two people of a session: handle, verified, blocked; no place and no timer | `safeReturnLocateFriendsBoundary.test.ts`. See the open questions |
| `routes/pulse.ts`, `compass/CompassProfileService.ts`, `compass/CompassSafetyAttention.ts`, `lib/delayedPostPublisher.ts` | the person alone (the last one holds back their own post) | `delayedGeotag.test.ts` "skips post when user has active Safe Return session" |

## Trip crew

| Reader | Who gets it | Test that a withdrawal ends it |
|---|---|---|
| The crew, its map and the list of live shares (`routes/tripCrewLocation.ts`, `TripCrewLiveShareService.ts`, `TripCrewLocationService.ts`) | the members named on the share who are on the trip now | `tripCrewLocationExpiredGrant.test.ts` "a grant expiring exactly now is expired…"; `tripCrewShareOrder.test.ts` (Stop, a block in either direction, ended membership, closed account, end of the trip); `tripCrewSharingPaused.test.ts` (pause); `tripCrewShareEndings.test.ts` |
| Removal and leaving (`routes/trips.ts`) | ends the person's own share, and takes them off the others | `deleteMemberSideEffects.test.ts` 3, 7 and 8; `liveShareRevocationFailClosed.test.ts` |
| `GET /trips/:id/presence` (`routes/tripPresence.ts`) | the crew that is on the trip now | `tripCrewSharingPaused.test.ts` "GET /trips/:id/presence does not say where somebody is…" (block, left, removed, banned, deletion), "…leaves a paused member out…", "…asks to try again…"; `tripRetainedRecordAudience.test.ts` "what somebody reported, for each of the two" |
| What a person may do in a chat (`domain/telegraph/policies/conversationCapabilityPolicy.ts`) | the person's own share only | `telegraphConversationCapabilities.test.ts` "a share whose time is over is no grant any more…" |
| Stamps for a trip (`routes/trips.ts`) | the person's own record of having been there; not a live place | `tripCompletionPresenceEvidence.test.ts` |
| Attendance at a meeting point (`routes/geofence.ts`) | the organizer: "arrived" or not, never a point; only who is on the trip now, no name across a block | `tripRecordLiveViews.test.ts`; `geofence.test.ts`; `safetySurfaceFailClosed.test.ts` |

## Where somebody is: `user_location_state`

| Reader | Who gets it | Test that a withdrawal ends it |
|---|---|---|
| The travelers on the map (`lib/mapTravelers.ts`) | people nearby, at the precision that the person chose | `liveReadersWithdrawal.test.ts`: "the travelers on the map, from the kept list" (the list is kept for 20 seconds; each change counts at the next look) and the closed accounts; `mapTravelers.test.ts` (consent, pause, blocks, protected places) |
| The people of a circle on the map (`lib/circleLocationsRead.ts`) | the circle | `liveReadersWithdrawal.test.ts`; `circleLocationsRead.test.ts` (age, consent, pause, both directions of a block, standing) |
| People nearby in chat (`services/telegraph/reachablePeopleQuery.ts`) | the person's own circles and trips, as a distance band | `liveReadersWithdrawal.test.ts`; `nearbyReachableRoute.test.ts` |
| Message requests (`routes/messaging.ts`) | the receiver: the sender's city | `messageRequestSenderCity.test.ts` (paused, switched off, unreadable: no city; "the sender's account is banned", suspended, deactivated, being deleted or not readable: "no city for that sender, and the others stay as they are"; "the accounts cannot be read: the requests are listed, and no city is sent") |
| A Safe Return contact, and an alert | see above | see above |
| City totals (`routes/adminCompass.ts`) | administrators: numbers per city, no person | none needed: it names nobody |
| `routes/location.ts`, `routes/discovery.ts`, `routes/compass.ts`, `compass/CompassLiveEngine.ts`, `compass/CompassNoticeProducer.ts`, `services/location/CompassLocationContext.ts` | the person alone | `locationPrivateCopy.test.ts` |
| `location_sessions`, `location_snapshots` (`services/location/…`, `services/intel/PresenceVerifier.ts`) | nobody: checks of the person's own claims | `zeroRowSafetyMutations.test.ts`, `locationSnapshotPurge.test.ts` |

## Circle status, Locate My Friends, layovers

| Reader | Who gets it | Test that a withdrawal ends it |
|---|---|---|
| Circle status (`lib/circleAccessGuard.ts`: for one, for many, for many viewers; `routes/circle.ts`, `routes/pulse.ts`, `routes/telegraphSharedContext.ts`) | the people of the same trip or event | `circle.test.ts`: "the moment of the end counts as ended: in the circle, for each guard, and in the own view", and the cases "target hidden when…" (sharing off, consent, context off, paused, blocked, expired), and the accounts: "somebody who asked for deletion has no circle status: for each guard, and in the list", the same for "is being deleted" and "is banned", and "an account that cannot be read: no guard shows the person, and each says that it could not look"; `liveReadersWithdrawal.test.ts`: "a circle status, for one", "for many" and "for many viewers", each ": the account of the person who shares", and "who is around, in Compass: the account of the person who shares"; `telegraphSharedContext.test.ts` "safe presence appears only with consent…"; `tripRecordLiveViews.test.ts` |
| Locate My Friends (`lib/locateFriendsSession.ts`, `routes/locateFriends.ts`) | the people in the session | `locateFriendsSession.test.ts` "isSessionActive is false the instant the expiry passes", "DELETES the stored position and closes the membership in one call", "a blocked member is excluded in BOTH directions"; `locateFriendsScopeRecheck.test.ts` S1 to S4 (removed from the trip); `liveReadersWithdrawal.test.ts` (closed accounts) |
| "With a crew" on a passport (`services/passport/PassportProjectionService.ts`) | who may see the owner's place | `safeReturnLocateFriendsBoundary.test.ts`; `passportProjection.test.ts` "with_crew: a member who has left is not with a crew" |
| Who else has a layover (`services/layover/LayoverPresenceStore.ts`) | numbers per city | `layoverPresenceIntents.test.ts`; `layoverExpiryReadersHideExpired.test.ts`; `layoverPrivacyPresenceGate.test.ts` |
| The layover crew's places (`services/layover/LayoverCrewLocation.ts`, `LayoverCrewLocationStore.ts`) | the layover crew | `services/layover/__tests__/layoverCrewLocationRoute.test.ts` (Stop, end, left, block, pause, back at the airport) and `layoverCrewLocationRules.test.ts` |

## Chat, passport, posts, export

| Reader | Who gets it | Test that a withdrawal ends it |
|---|---|---|
| `location.started` and `location.expired` (`lib/telegraphEvents.ts`, `services/telegraph/lifecycleSweep.ts`) | the people of the chat, not across a block with the sharer; no coordinates | `telegraphLiveBlockScope.test.ts`; `telegraphLifecycleEvents.test.ts` |
| A timed location in the list of what is going on (`services/telegraph/layers.ts`, `runningShares.ts`) | the people of the chat | `telegraphLayersNowBound.test.ts` "an expired LOCATION share is TALK even if it was sent a minute ago". The message stays in the chat: see the open questions |
| The place of a stamp (`routes/passport.ts`) | readers of the passport: a place in the past, no live share | `stampReaderPresenceEvidence.test.ts`, `stampReaderCallSites.test.ts` |
| The place of a photo or a post (`lib/mediaLocationVisibility.ts`, `lib/delayedPostPublisher.ts`; `delayed_post_location_events` is read for the author and for limits only) | readers of the post, not before the release and not after the window for the place | `delayedGeotag.test.ts` "withholds location_name again once the 24 h place window has ended…"; `mediaLocationDisclosureLifetime.test.ts` |
| Check-ins on a Buddy booking (`routes/rentABuddySpec.ts`; totals for administrators in `rentABuddyRollout.ts`) | each person their own | `rentBuddyReliabilityRoutes.test.ts` "shows each person their OWN check-ins, not the other person's and not an outsider's" |
| The export (`lib/personalDataExport.ts`) | the person's own rows | `personalDataExport.test.ts` "nothing of a stranger's session comes with it…" |

## Found and repaired while writing this

1. A stranger who asked for a Safe Return share learned that it exists, that it ended or that it was stopped, and
   at the exact end the share still answered.
2. The travelers on the map, a circle on the map, people nearby and Locate My Friends showed people who are banned
   or suspended.
3. The kept list of the map showed somebody for up to 20 seconds after a ban, after they made their profile private,
   or after they switched location sharing or discovery off.
4. `GET /trips/:id/presence` told where somebody is across a block, after they had left or were removed, and with a
   closed account.
5. A circle status was still shown at the exact moment of its end.
6. A circle status was still shown, in the circle, in the head of a chat and in Compass, of somebody who had
   deactivated the account or asked for its deletion: only bans and suspensions were asked for.
7. The city beside a message request was sent whatever the state of the sender's account.

## Open questions, not decided here

- A circle status for a trip without a last day, or an event without an end, is stored without an end time. It is
  marked as old after its time and is not removed. Every share is to have an end; the length needs a decision.
- A timed location in a chat is a message. After its end it leaves the list of what is going on and the app offers
  no directions to its exact point, but the message, as it was sent, stays in the chat until it is deleted.
- `GET /me/safe-return/contacts/:userId/passport` stays open after the session has closed. It gives the handle and
  whether the person is verified, no place.
- Whether the open Safe Return share of a traveler who is suspended goes on.
- In the database a share that is replaced at its exact end is recorded as stopped and not as expired. The reader's
  answer is the same.
