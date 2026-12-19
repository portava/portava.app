# Memory profiles, collections and sharing

December 16, 2026 · PR #832 · Original journeys HM-F09 and HM-F13 · local verification

## What changed

- **Sharing and feedback** at `c5706024e`. The existing detail screen passes its active viewer and login to the save, like and share controls. Reversible changes roll back on rejection. The share sheet checks the current audience before reading conversations and again before a link or a message goes out. A reply must identify the sender, destination, Memory, message kind and caption. Closing the sheet or changing logins retires pending work. For an uncertain reply the user is directed to check the conversation before retrying.
- **Private lists** at `dd60a1708`. The timeline, saved albums, place and people history, profile and personal albums use the existing focus and account checks. The collection retires earlier results on background, account or relationship changes. A mismatched subject or a blocked or failed continuation clears earlier pages. The test for a blocked profile reproduces the API's empty response without a continuation field.
- **Profile pages** at `3aa52bd05`. New continuations identify the last visible album by timestamp and ID. The server verifies that boundary again on the next request. Older timestamp cursors remain readable. Equal timestamps, restricted rows and an older visible row after 62 withheld rows have regression coverage. A revoked or deleted boundary forces a refresh. A scan reaching its 500-row budget without a conclusive end or continuation returns an unavailable response. It never publishes a hidden cursor. This can still make extremely sparse pages unavailable.
- **Audience cost**. On the same synthetic request for 30 friends-only albums the route made [60 follow reads before](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/memory-social/memory-social-profile-before.log) and [two after](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/memory-social/memory-social-profile-final.log). These counts come from the test database adapter. No production latency is inferred. A request can reuse its relationship verdict. Album-specific exclusions and custom grants remain independent, trip membership is keyed by trip, and each new request starts fresh. The existing location and cover protections still serialize the response.

## Local evidence

- The final client runs passed 90 detail and sharing cases, 65 browsing cases and a broader 920 tests in 68 suites. The server passed 171 focused cases and 13 profile tests. These selections overlap.
- Four suites require a local database engine. A separate configured run passed 103 tests across embedded SQL and native PostgreSQL, including concurrent import and video operations. Three live-only suites remain unexercised.
- The server and mobile builds passed their type checks. The existing test allowances remain 859 diagnostics across 112 API files and 132 across 50 mobile files. The static comparison still lists 130 unapplied tables. Its historical snapshot cannot establish deployment readiness.
- [Commands, raw results, failed controls, exit statuses and checksums](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/memory-social/README.md) retain the before and after evidence. This work changed no database schema.

## Telegraph review

At `3d994c3e3`, the [conversation privacy inventory](../../artifacts/api-server/src/domain/telegraph/policies/conversationMemoryBoundary.ts) now follows the account and thread preference hook and the shared menu revision. Direct and group screens use reader photos only from the current receipt page. A private hide invalidates menus with a numeric revision. The three stored preferences are boolean display settings.

The [broad run](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/memory-social/memory-social-api-wide.log) passed 3,137 of 3,140 tests. Three checks identified outdated descriptions of those paths. The [affected suite](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/memory-social/memory-social-t366.log) then passed all 96 tests, including two added checks. All [59 related mobile tests](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/memory-social/memory-social-channel-client.log) passed. A later rerun including the inventory correction is recorded below.

## Invitations and suggested albums

At `c91d1e2ef`, the existing timeline and detail screens pass the current session and permission check to invitations, shared-experience actions and the suggested album inbox. The client reuses the authorized request and Trips reader. A late confirmation cannot act on a different session. The client waits for the exact acknowledgement and rechecks uncertain results. A host looking at a participant’s linked album now manages the original shared experience. Withdrawn suggestions disappear and a transient read failure can be retried. Candidate and profile reads prevent shared caching.

The mounted tests caught actions after a viewer change, the wrong host album and stale denied rows. The final selections passed all 69 client and 496 server checks, including 21 mounted scenarios and local SQL. The [failure logs and reruns](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/memory-decisions/README.md) include the Trips import correction.

## Memory search

At `5ca9019fd`, the existing search route uses the same session and revalidation lifecycle as the other private collections. Typing, leaving the screen or changing accounts retires outstanding results. Repeated submissions share one active request. The response must match the requested viewer or audience, place, trip and projection before rows appear. Incomplete pages withhold totals. The existing API now prevents shared caching. Server tests send responses through the same decoder as the app.

The final selections passed 33 client checks and 53 server checks. The [wider mobile run](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/memory-decisions/memory-decisions-client-wide-final.log) passed 975 tests. After the decoder’s types were isolated, the [wider server rerun](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/memory-decisions/memory-decisions-api-wide.log) passed all 3,248 tests with zero skips, including the Telegraph checks above. Both type checks returned to their existing allowances. Selections overlap.

## Trip Memory and Life Chapters

At `5ece08c53`, the trip card, recap and Life Chapters reuse private session, focus and request handling. Delayed replies and old actions retire on session changes. Masked or restricted records cannot authorize creation. The server gives the current owner a specific empty result. Deploy that server change first so an owner on an older API can create from the updated card. Duplicate taps submit once. Creation omits inactive and blocked crew, and unreadable block checks withhold the write.

The [same 90-Memory fixture](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/crew-memory/README.md) went from 160 table calls to 20. The separate 36-participant fixture went from 37 block reads to three. The recap still checks per-row hides and checks membership and blocking again after assembly. These measurements use local table doubles. The strict Layover double now exercises the canonical text-array alias filter. Passed 3,265 API tests, 158 projection and domain checks and 1,104 mobile tests. Counts overlap. The older historical reachability ledger remains pinned.

## Private Compass and personal recaps

At `f543471ba`, Passport reuses the same private session checks for Remembers, Recaps and On This Day. The mobile reader checks the viewer, private audience, publication flag and the UTC interval or anniversary. Leaving retires dialogs and drafts. An action waits for the matching acknowledgement. The unique feedback key in 2183 excludes the corrected value and memory type. A conflict now rechecks the stored correction for this owner and target. An exact retry succeeds, a mismatched value returns 409 without revealing the previous value. The original row survives.

The [paired local run](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/private-compass/README.md) decoded 25 successful responses from mounted server tests through the mobile service. All 357 broader server checks passed. At `d728193eb`, Passport uses the installed safe-area component for the stamp sheet and exposes the close button. The avatar and menu tests wait for actual updates. The four affected suites went from 21 warnings or errors to zero with 20 tests passing. All 1,597 tests across 157 mobile suites passed. The subsets overlap. No live features were enabled.

## Still open

Other media readers, withdrawal while a screen stays visible, native sharing, app termination and cross-device timing require separate checks. A local acknowledgement cannot establish delivery to another device. Ranking remains in shadow. Live rescue stays off. RAB release gates remain open.
