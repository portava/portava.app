# Buddy offers: stale actions, queue refresh and two devices

Base `cb1ed848c`. Verified locally on December 18, 2026 against PostgreSQL 17 with the repository's migration chain, and with mounted screens. No SQL, payment contract, CI or roadmap change.

The roadmap's open line about "resuming a stale offer on two devices" describes **Events** waitlist offers. This work covers **Rent a Buddy** offers, as assigned. The Events line stays open.

## What was wrong

| Surface | Before | Now |
|---|---|---|
| Decline (server) | Wrote `declined` over any status. A stale Decline on a second device turned an accepted offer into a declined one. | Changes only a pending offer. A repeat of the same answer succeeds. Any other status answers 409 `invalid_transition` with `currentStatus`. |
| Withdraw (server) | A repeat after a lost reply was refused. | The repeat succeeds. An offer settled another way answers 409 with its status. |
| Offer lists (server) | An offer past its deadline was still listed as `pending`. | Listed as `expired`. |
| Failed reads (server) | Read as "not found" or as an empty queue. | Accept, Decline, Withdraw and the offer list answer 503. The existing empty 200 for an unreadable block list is kept and now carries `unavailable: true`. |
| Traveller offers, My offers, Requests inbox | Read once on mount. A slow earlier read could replace a newer one. | Re-read on return from another screen or the background. The newest read wins. Rows never carry over to another account. |
| Deadlines on screen | An expired offer kept its actions until a manual refresh. | Actions end at the offer's or request's own deadline, without a refresh. |
| Review and Decline | A late Review reply could open checkout after the traveller had left. A failed answer left the old row. | One answer at a time. A late reply does not navigate. Every refusal re-reads the queue. |
| Create Offer | Showed an empty form when the request could not be read, and a generic error when it had closed. | Says the request is unavailable with a retry, or that it closed and nothing was sent. |

## Evidence

- `src/test/db/rabOfferDevices.db.test.ts`: 5 cases through the HTTP routes and a real database. All 5 failed on the base routes for the intended reason and pass now.
- `src/test/rentBuddyTestingModeWiring.test.ts`: 6 new cases failed on the base and pass now.
- `app/(rent-a-buddy)/__tests__/buddyOfferQueues.component.test.tsx`: 25 mounted cases. Of the first 23, 22 failed on the base screens; the other is a control for normal checkout.
- Removing the answer lock, the visit check, the newest-read check or the account key each makes a test fail.
- Every server suite naming Rent a Buddy (97 files): 2,062 tests, 2,053 pass. The 9 failures also occur without this branch, in `p2LaneAConsentPreconditions`, `profileRoleNotSelfWritable`, `rabLifecycleTransitions` and `stateMachineWriters`. The last two concern booking writers in `routes/rentABuddy.ts`, not offers.
- Every related mounted suite (120 files): 876 of 877 tests pass. One checkout test timed out under load and passes alone. 15 Discovery suites could not load in this setup; the one rechecked without this branch fails the same way inside Expo's startup code.
- Server and mobile type checks pass, and neither test type check is above its baseline.

`rentABuddyDtoConsolidation.test.ts` used an offer deadline of September 1, 2026, which has passed, so the row now correctly reads as expired. Its fixture date moved to 2099.

## For integration

- `check:census-freshness` asks `census-trips.md` to name `src/test/db/rabOfferDevices.db.test.ts`. The file only adds Buddy offer tests. The acknowledgement is left to the integrator.
- Already failing on `cb1ed848c`: `census-discovery.md` is stale for `package.json`, `check:citation-targets` is at 131 against a ceiling of 130, and `check:doc-citations` reports 31 broken anchors. This branch adds none.

## Not covered

- `rent_buddy_offers` has no unique key per Buddy and request. If the reply to Send Offer is lost and the Buddy sends again, two offers can exist. Closing this needs a migration.
- The Requests inbox still offers "Send Offer" on a request the Buddy has already answered.
- Another device sees a change when its screen is next opened, focused or refreshed. There is no live push between two screens left open.
- Not tested on physical phones, with real push delivery or against a hosted database.
