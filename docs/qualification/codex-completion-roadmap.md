# Rumazi completion roadmap for Codex

December 15, 2026 · PR #832 · Original app and v2 upgrades · Local baseline `a94ecb87d`

**Active goal · Local work in progress.** Optional stop comparison runs in shadow with fixture funding. Roam restart and rollback passed on local copies. Trip copy, rejoining and overnight movement checks passed. The four-viewer place correction and Telegraph mobile withdrawal checks passed locally. Invitation return, account changes and API link redaction passed locally. Local password recovery, account controls, logout and export checks passed. Personal reminder ownership and interrupted schedules passed local restart tests. Account moderation, stamp corrections and Passport event isolation passed local checks. Passport previews, shared views and Compass handoff passed local access-change checks. Memory detail, Trust and Safe Return history passed local access-change checks on December 16. Local checks passed for notification delivery inside the app, settings, consent responses and the trip invitation sheet. Local trip invitation checks passed across Circle, Trip Members, Passport, Search and trip detail. Next, verify Requests against the current trip owner and acceptance rules. Funding and venue readers remain pending.

Use this list alongside the [master contract crosswalk](master-v2-coverage.md#contract-crosswalk) and [original app inventory](master-v2-coverage.md#retained-surface-families). A verification task starts with the existing implementation and evidence. Change code only for a demonstrated gap. Each checkbox needs a revision, test or replay command, result and remaining limitation.

## Who owns what

| Owner | Scope |
| --- | --- |
| Codex | Trips/Plan, Compass, Core coordination, Roam, Pulse/Discovery, non-payment app journeys, performance and integrated qualification. Consume authorized financial facts and service receipts. |
| Claude | All RAB work and its eight gates. All Payments work across products, including payer approval, mixed-currency reservations, release, capture, settlement, refunds, recovery, processor and ledger. |
| Integration boundary | Claude supplies a read-only example of current exposure, reserves and creditable receipt lines by payer and currency. Codex tests selection, consent and departure against that contract. Use fixtures while the interface is pending. Coordinate shared edits and migration numbers. Trips owns 4319, Roam owns 4323 and Telegraph owns 4324. Leave 4320–4322 to Claude. Preserve both sets of migration requirements at integration. |

## 1. Trips/Plan — optional choices and reliable venue hours

**Local shadow search verified · TRIP-01/02, PDE-03, DESIGN-03**

December 15 · `999f38b09` and `714c77b20` · [Evidence and replay instructions](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/funded-options/README.md)

The local comparison supports up to eight fixed-start optional visits and 512 search nodes. The reviewed stops and named routes remain required. Ten comparisons matched forty exact v2 evaluations. The mounted tests used a fixture reader. The packaged worker matched all ten cases. No comparison data was served.

- [ ] Connect Claude’s read-only exposure contract and current reviewed optional offers to `readTrailFundedOptions`. Verify the same cases with that reader. Until configured, the existing schedule comparison runs without extra visits. Partial receipt lines, variable start times and alternative paid connections require separate evidence.
- [ ] Obtain venue-specific reviewed opening intervals. The current place review attests visit availability and group access. Nearby venue hours cannot establish the identity or revision of a saved place. The existing compiler passed the overnight and repeated-hour checks.

- [x] Extend the [existing evaluator](../../artifacts/api-server/runtime/trips-handoff/whole_trail.py) at the optional-choice boundary. Keep approved whole Trails and their required legs intact. Only compare options explicitly available for review. Search must never reserve money, cancel a booking or infer a refund.
- [x] For each proposed combination and each payer/currency, require cost plus reserve to fit the limit less existing exposure plus exact selected credit. Count a matching line once. Preserve negative balances, unrelated holds and omitted obligations. Reject substituted or stale evidence. Revalidate the chosen combination using the existing exact evaluator.
- [x] Use small exhaustively enumerated cases as an independent check. Include selection A alone, B alone, both, neither, duplicate receipts, changed quote or payer, mixed currencies, one-unit shortage, missing limits and a search cutoff. At a limit of 100 with 60 already committed and 20 protected, keeping the same 60 leaves 20. Substituting a new 40 while the original remains held leaves a shortage of 20.
- [x] Replay identical inputs through Pulse and Trips/Plan in shadow mode. Compare each concrete choice against the master. Its reference adapter refuses funded optional search, so report the search comparison separately. Surface unsupported or incomplete searches honestly. Never claim an optimum from a partial search.
- [ ] Trace reviewed hours into the [saved-place projection](../../artifacts/api-server/src/domain/trips/projections/TripOpportunityProjection.ts) and [compiler](../../artifacts/api-server/src/domain/trips/services/TripExperienceCompiler.ts). Bind hours to the right venue, revision, local day and full visit. Test overnight openings, closures, stale hours, time changes and revoked access. If an authoritative schedule is unavailable, retain unknown hours and identify the missing source. A bookable slot alone cannot certify opening hours.

**Done when** the suggested selection, shortfall or uncertainty is reproducible from the same facts, and private constraints stay private. Production ranking remains unchanged.

## 2. Trips and Compass — replacements, copies and departure

**Extend verification and fix failures · AUTH-01–03, ITIN-01/02, CHANGE-01–03, CMP-01/02**

December 15 · `447970f9d` · [Commands and logs](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trips-roam/README.md). The copy, replacement and departure runs are separate scenarios. Validation for a particular combination does not cover all possible changes in the same request.

- [x] Verify independent, replayable trip copies for flight, stay, activity, transport and other. The five continuity tests preserved source history, excluded private notes and refused inherited approval. The 15 PostgreSQL checks included each service paired with Roam and separately with a second service and four carrier legs. The 173 focused tests covered calendar, availability, privacy and departure regressions.
- [x] Test copies before and after replacement history and reject commands from the source trip. Verify stale proposal votes and departure after removal and rejoining. All five categories refused changed booking, date, passenger, payer, receipt or revision. Membership changes retired the review. [Tests, exact inputs and results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/replacements-and-return/README.md) · `0735d5418`. The copy uses seeded history. Mounted owner reads are separate.
- [ ] Verify actual cancellation and replacement through an executing non-RAB service owner. Include a later unchanged revision and an ancestor cancellation. Show which approvals carry forward and preserve unrelated commitments. A matching read-only receipt cannot establish execution.
- [x] Extend [departure checks](../../artifacts/api-server/src/domain/trips/projections/TripCompassTrailReview.ts) with a flight, transport and stay, separate direct rejoin, personal pickup, overnight obligations and exact preparation time. Ten cases matched v2 in source and packaged runs, including separate mixed-currency checks. The moving services used zero-fare fixtures. A wrong pickup or one second short withheld departure.
- [ ] Compare the participant, organizer, sponsor and outsider views under those same changes. Combine the moving day with paid private detours and separate payer limits. Show only the authorized reason or action.

**Done when** the private day remains feasible for every affected person, or the app withholds departure and shows a safe next step. A copied itinerary cannot inherit booking or payment authority.

## 3. Core and Roam — recovery across owners

**Verify additional combinations · CORE-01, CHANGE-04–06, ROAM-01, PROD-02**

December 15 · `447970f9d` and `7b1bf2efe` · [Local evidence](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trips-roam/README.md). The two service layouts are enforced by the zero-skip database job. Read-only owner evidence does not establish provider-side cancellation or late execution behavior.

- [x] Exercise opposite publication outages across five service types. Preserve successful siblings, require matching original receipts and repeat cancellation without duplicating credits.
- [x] Verify the earlier Live Plan cutoff, interrupted reads, stale named offers, changed rosters, exact coordinator expiry and corrected recap targets. All 36 mobile tests passed locally. Existing server grants and admission checks remain authoritative.
- [x] Verify Roam worker takeover before reservation and execution, withdrawal followed by restored consent, restart after a lost response, and rollback with a pending reservation. [Recovery results and migration 4323](roam/coordinator-recovery.md) · `6335ea9fb`. Late execution had created one request after expiry. Both deadline races now leave zero new receipts.
- [ ] Extend the [coordinator](../../artifacts/api-server/src/server/trips/roamCoordinator.ts) tests across independent service and carrier publication failures. Repeat the Roam interruption and cancellation cases for the independent owners that support execution. Reconcile a successful sibling from its original receipt. Check one booking, capacity change and calendar obligation per occurrence.
- [ ] Prove late execution is fenced wherever a local owner controls dispatch. Label a fixture that only reads a booking as read-only evidence. Hand financial discrepancies to Claude with the failing input.
- [ ] Retain [Roam admission and seats](roam/seat-allocation.md), [restart and recovery](roam/restart-and-integrations.md) and [discovery](roam/discovery-catalog.md) as regressions. Test changed grants during public Live Plans, Following, backup and last-call offers, host meeting moves after check-in, outing end and recap. Check stale actions after reopening.

**Done when** independent workers converge after interruption, successful reservations survive and stale actions cannot create extra seats, duplicate Trips entries or unauthorized disclosure.

## 4. Pulse and Discovery — trace every remaining recommendation surface

**Verify first · SRC-01/02, PDE-01–03, PRIV-01, DESIGN-02**

December 15 · `98c2aa655` and `70ee192ba` · [Screen and source inventory](discovery-surface-evidence.md) · [Commands, logs and v2 replay](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-shared/README.md)

- [x] Inventory actual callers for Pulse, Trips/Plan, Map, places, nearby Gems, search, suggestions, categories, creator/Trail cards and Roam feeds. Record the source owner, issued item ID, viewer, session, cache, visibility event and downstream correction for each. Separate unused endpoints from mounted screens.
- [ ] Test cold and cached reads, paging, conflicting IDs, withdrawal, unfollow/block mid-read, consent changes and account switching. Verify only visible items generate impressions. Bind saves, trip adds and private hides to the issued item. Check that revoked content cannot return from images, offline fallback or delayed responses.
- [ ] Recheck trend denominators, location/time windows, social graph changes and creator attribution through edits, refunds and disputes. Claude owns monetary adjustments. Verify the consumer sees the correct private result. Keep indoor guidance, sponsorship and new creator payout rules separate where owner decisions are missing.
- [x] Verify stale account, consent and refresh handling on the identified Discovery, search, Gems and Compass readers. Local runs passed 680 mobile component tests, 167 service checks, 663 API checks and 93 Compass checks. The 64 database checks covered permissions, trend parity, graph observations and visibility. Six private creator route checks and two separate screen tests passed. Cross-device caches and connected financial corrections remain open.
- [x] Check the mobile client against the local API and database fixture for private hides, impressions, saves, itinerary adds and consent. The connected comparison matched 276 ranking cases including the original 214, 30 response receipts and 30 separate action outcomes.
- [x] Replay 214 ranking inputs and 16 portfolio cases. Two separate mounted tests checked the visible menu with ranking off versus shadow. See the screen inventory for the exact order.

**Done when** each active surface has an evidence row or a named blocker, and no revoked or unseen item earns an impression or credit.

## 5. Original app — follow corrections from source to screen

**Verify first · PRIV-01, DESIGN-01/03**

December 15 · `98c2aa655` · [Correction evidence](discovery-surface-evidence.md#corrections-and-limits). The 744 local API checks include one canonical moderation change and restoration across Map, Saved, guide and Telegraph reads. A retained card checks each viewer and rechecks withdrawn Memory access. The full membership and device matrix remains open.

- [x] Repair stale event host controls and private hide navigation after scope changes. Detail checks now read the viewer’s bookmark and reconcile uncertain writes. See [event evidence](discovery-surface-evidence.md#events-and-retained-screens) for `70ee192ba`. The focused mobile run passed 30 checks. The API passed 217 event checks and 12 detail checks.
- [x] Follow one audited Places correction and restoration through Map, guides, shared cards and Saved for the author, another member, a departing member and an outsider. The local service and database checks passed at `b452aae20`. Separate mobile tests passed at `722fc1d36`, including a denied reconnect, delayed inbox response and stale offline delete. [Commands, results and limits](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/place-card-access/README.md).
- [ ] Verify 4324 on the authorized target and check a real mobile session through removal, offline restart, account switch and later rejoin. Include older pages, retained navigation and notification previews. The local database works on a partial template. The live column check stopped at its project identity guard.
- [x] Verify invitation return on first sign-in and retire it on logout or account switch. Test delayed previews, token changes before dispatch, interrupted retries and an already-member response. At `5c4afa9e5`, 102 component checks and 51 local helper checks passed. At `1f506a091`, 194 API checks passed including mounted log redaction. [Reproduction and local limits](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/session-invites/README.md).
- [x] Bind password changes to verified recovery and discard stale forms on expiry, navigation, logout and session replacement. At `692a6af48`, 546 mobile checks passed, including synthetic recovery and delayed logout with the installed SDK. See [commands, limits and raw results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/password-recovery/README.md). Retest shared session locking before the SDK major upgrade. Real reset emails and physical-device timing are open.
- [x] Verify account controls, export audience and logout across overlapping sessions locally. At `f83c3179e`, 657 mobile checks, 227 local API checks and 2,427 helper and source checks passed. Admin polling stopped on replacement and stale confirmations and replies were rejected. See [settings evidence](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/profile-account-settings/README.md). Native share sheet timing, offline storage and deployed administration remain open.
- [x] Retire open reminder lists, drafts, detail controls and retained delete prompts across account changes. At `e48bdf81e`, all 19 screen tests passed including same-account session replacement and token refresh. The 709 broader mobile tests include these cases. Fixed 12 mock type errors and lowered the shared test allowance from 144 to 132. See [commands and raw reminder results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/reminder-screens/README.md).
- [x] Verify local reminder storage, newly opened lists and detail links, delayed writes, cancellation, notification content and restart. At `9a0819d95`, 715 mobile checks, 63 local service and route checks and 2,428 helper and source checks passed. Two six-process replays interrupted a snooze between the simulated OS change and the disk commit. Both restored one alert at the original time. See [evidence and reproduction](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/reminder-storage/README.md).
- [ ] Qualify real iOS and Android scheduling, pending legacy alerts, interrupted upgrade and logout on a device. New reminders have owner checks in both layouts. Unattributed legacy data remains in place and hidden until independently verified. Keep the shared switch off. Any rollback must retain owner checks. The phone control tool registered only simulators.
- [x] Check the user moderation form and API after role, session and target changes. At `35e56d3b2`, 613 API and 591 mobile checks passed. The summary distinguishes profile status from enforcement. A missing history, partial result or lost reply requires review. See [commands, raw results and limits](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/account-moderation/README.md).
- [x] Check the testing console entry and admin stamp search, award, revoke and restore at `d4018a017`. All 221 API checks and 53 focused mobile checks passed. A lost revocation response required a read, then restore used the same stamp and a fresh reason. The existing screen still shows the newest 100. The worker teardown warning is tracked in the [same evidence](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/account-moderation/README.md).
- [x] Keep Passport event details out of development logs and queued events with their originating viewer. At `9b42d26a1` and `8c2f06b3d`, 45 focused checks and 2,429 helper and source checks passed. Logout, a replacement session, privacy invalidation and a delayed retry were exercised against simulated SDK and network events. See [Passport evidence](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/account-moderation/README.md#passport-privacy-follow-up).
- [x] Verify Passport Shared Context and its Compass handoff locally at `10261acd6`. One projection now supplies the current viewer, traveler, facts and actions. Dispatch and retry recheck the reviewed window and permission. Covered late reads and replies, earlier expiry, session changes, unfollow, guest links, cold storage, blocked and private profiles. All 91 focused checks passed within 1,394 mobile checks. The unchanged API passed 116 and the separate helper and source run passed 2,432. See [commands, failures, reruns and limits](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/passport-compass/README.md).
- [x] Verify Memory detail and Trust locally through withdrawal, a different viewer or target, late reads and simulated background or resume at `827450ddc`. Checked the resolved survivor of a merge, stale owner and tag actions, an interrupted photo picker, late directions, private score and recovery hints, and contribution counts after a new denial. All 188 focused mobile tests passed within 3,124 broader checks. Two API selections passed 163 and 287 tests. [Commands, failures, reruns and limitations](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/memory-trust/README.md).
- [x] Verify Safe Return history at `46b868335` locally. Checked the actual session IDs and counts returned to a caller among two fixture accounts. Checked sign-out, background, replacement session, account switching, delayed reads, unreadable event counts and empty versus failed history. The 25 focused tests passed within 175 mobile checks, with 45 API and 151 supporting checks. [Commands and raw results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-history/README.md).
- [x] Verify the Activity Center, bell, tab badge, recent items, stream, toast, preferences, Requests and trip invitation sheet locally at `4ac68df7e`. Checked delayed pages, overlapping taps, failures, expiry, audience change, session loss and replacement, foreground return, access refusal, navigation, saved categories and confirmed versus existing invitations. The 67 focused mobile tests passed within 2,787 mobile checks. The separate helper selection passed 41 checks and two API runs passed 177 and 106. [Commands, failures, reruns and limits](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/notifications/README.md).
- [x] Check Circle and Trip Members locally at `20b4e49a5`, including the additional invitation paths in Passport, Search and trip detail. Verified owner and trip scope, inactive versus pending membership, receipt matching, retained callbacks, lost replies and a guest-list recheck before another send. The 109 focused checks passed within 2,373 mobile tests. The separate helper and API runs passed 289 and 461 tests. [Commands, failures, warnings and reruns](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trip-invitations/README.md).
- [ ] Verify Requests against the current trip owner, including older trips with no owner membership row, transfer, cancellation and decline cooldowns. Compare acceptance, private-plan restrictions, blocks and expiry across both invitation routes. Check concurrent accept, cancel and decline, explicit invitation status, unreadable lists and repeat invites after departure in both write paths. Preserve historical membership.
- [ ] Verify native push routing, stream delivery across processes and visibility of stored notices after relationship changes separately.
- [ ] Continue withdrawal checks on other shared views, Memory collections and shares, Trust settings and admin, Safety setup, active sessions, recipients and diagnostics. Cross-device changes, native background timing, picker behavior and device notifications need separate verification.
- [ ] Verify the report queue, other admin and profile settings after account changes. Exercise stale permissions, repeated independent submissions, native timing and deployed access separately.
- [ ] Exercise Telegraph calls, translations and cards, Wall and story upload retries, Events admission and Layover disruption. Verify accessible labels, pending states, focus, retry, back navigation and restoration after interruption. Preserve the existing navigation and tab decisions.

**Done when** each journey has an observed outcome, old data disappears where required and retry cannot duplicate a write. Reuse passing family tests and add only the missing cross-screen checks.

## 6. Performance and final qualification

**Measure and consolidate · QUAL-01, PROD-02, DESIGN-01**

- [ ] Reuse the [six-journey baseline](performance-4140.md). Compare Discovery, Buddy search, Trail details, Trips, booking and payer approval under matched conditions. Coordinate Claude-owned fixes. Record screen and API latency, query/request counts, image bytes, fast-scroll gaps, frame time and memory where observable. Justify any new index with an actual slow plan and write cost.
- [ ] Integrate reviewed changes on one frozen candidate. Verify migration order, grants, permissions and rollback on a disposable database. Run API, mobile and mounted tests, PostgreSQL and worker races, type and security checks, docs and schema checks. Preserve skip thresholds. Record hashes, logs and residual failures by revision.
- [ ] Repeat reserved request-to-booking journeys with independent expected results. Distinguish earlier consumed cases from fresh held-out cases. Keep regression results separate from independent scores. For a numerical Roam grade, compare two independently extracted Linux runs.

**Done locally when** every scoped contract has passing evidence or an explicit unresolved dependency. A blocked contract remains open. Report local completion, shared CI, devices and deployment separately.

## Evidence to retain

| Baseline | Reuse |
| --- | --- |
| `8ed92cf69` | [Earlier repairs and replay evidence](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/verified/README.md), including independent service recovery, mixed departure, private obligations and deferred image cancellation. |
| `016eb843c` | [Local follow-up](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/followup/README.md). Group access opt-in, private comparisons, trip-local display and durable offline conflicts. API main suite 43,071 passed. Mobile 8,995 passed. Separate database job 14 passed. |
| `a94ecb87d` | [Focused comparison evidence](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/trips-comparison/README.md). Exact quote, payer and receipt checks. Ten balances matched the reference. The full suite predates this commit. |

## Release evidence tracked separately

| Dependency | What closes it |
| --- | --- |
| Shared CI and target schema | Release engineering resolves shared media retention and checks the candidate against current migration receipts, including Roam 4309 and 4323, Trips 4319, grants and dependent views. Require a completed green run. Preserve historical tests and retention controls. |
| Physical devices | Release builds on iOS and Android with measured scrolling, network loss, restart, offline conflict resolution, accessibility and cross-device changes. Startup evidence alone covers launch. |
| Owners and pilots | Obtain actual source, venue, coordinator and delivery evidence for the applicable products. Keep all RAB and Payments qualifications with Claude. Existing owner decisions stand. |
| Rollout | Keep ranking in shadow mode, live rescue unconfigured and all RAB gates open. No deployment, policy activation or promotion follows from a local pass. |
