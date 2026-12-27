# Pulse and Trips/Plan ranking replay

This replay compares the application's TypeScript implementation with the v2 master's retained Python menu policy, `rumazi-pde/1.0.0`. It covers the `pulse` and `trip_planning` profiles. It exercises ranking over supplied source facts. Retrieval, booking and shared-plan approval have separate owners.

From the repository root, supply the extracted reference directory and an output directory for synthetic evidence.

```sh
python3 -B docs/qualification/pulse-trips/replay.py \
  "/path/to/Rumazi_Combined_Master_Source_Tests_v1_0/vendor/itinerary/vendor/retrieval/vendor/discovery" \
  /private/tmp/rumazi-ranking-replay
```

The runner checks the reference files against the combined master manifest and writes the concrete inputs once. Python and TypeScript both read that JSON. The output directory contains the inputs, both complete results and a comparison receipt with SHA-256 digests. A difference or missing case fails the run. The comparison includes eligibility and rejection reasons, integer feature values, price with route cost, outbound and return timing, tie keys, exploration, selected order, solver and objective. Both profile outputs for the three-event HTTP fixture are also checked against the committed expected values.

## Application paths

Pulse city events identify their surface on the existing authenticated events list. Trips/Plan uses its trip-scoped nearby-events handler. After access checks, both send the legacy response and invoke the mixed shadow reader for the authenticated viewer, device, surface, city, trip and clock. The event-only reader remains available for the original qualification replay. The observer receives the comparison privately. The server installs the database reader when started with `EVENT_MENU_RANKING_MODE=shadow`. The default is off. The operational Live Pulse rail keeps its own urgency ordering.

The HTTP regressions run the actual routes with fixture storage, a fixed evaluation clock and an in-memory observer. Their logs record the displayed IDs and the shadow result. No client can provide the owner snapshot through the request. Displaying this ranking requires a separate serving decision. The server observer records aggregate counts and refusal codes.

From `artifacts/api-server`, run the shadow boundary tests and the loopback route tests.

```sh
node --import tsx/esm --test src/test/masterRankingShadow.test.ts
SUPABASE_URL=http://127.0.0.1:1 SUPABASE_SERVICE_ROLE_KEY=local-fixture-only \
  node --import tsx/esm --test src/test/eventFailedReads.test.ts src/test/livePulse.test.ts \
  src/test/livePulseGemDisclosure.test.ts src/test/livePulseImpressions.test.ts \
  src/test/discoverySurfaceObjectiveRank.test.ts
```

## Trusted owner reader

Migration 4260 provides a service-only, single-statement PostgreSQL read. The handlers pass the authenticated viewer and device session, city, trip, candidate IDs and exact event revisions they already authorized. The reader checks the scope again. A missing or ambiguous context, a changed event or an unpriced external ticket withholds the snapshot. A missing route withholds that candidate. The underlying event list and booking state keep their existing behavior.

| Fact | Application source |
| --- | --- |
| Scope and window | A current event-menu context from the planning or Pulse session owner binds the viewer and verified device session, surface, city, origin, party, currency, budget, deadline and explicit interests. Trips also requires current accepted membership and the trip destination. A cityless Pulse read requires one unambiguous context. |
| Event and capacity | Events supplies the host, visibility, city, schedule, RSVP state and maximum seats. Going RSVPs and outstanding seat offers determine remaining capacity. A missing maximum is unknown. Blocks, bans and friendship reads apply to the authorized candidate IDs. |
| Source and price | An event owner declaration binds the exact event revision to the place, source validity, reviewed safety, categories, editorial quality and qualified aggregate evidence. Free admission comes from Events. An external ticket requires an explicit amount, currency and party on the matching declaration. |
| Return route | Route plans, stops and two independently measured legs must connect the origin and event place in opposite directions under the same owner and trip. The fare declaration binds the plan revision, both legs, modes, providers, durations, currency and party. The route owner explicitly supplies the total fare, including a free fare. |
| Personalization | History requires a current, unrevoked receipt for the viewer and surface plus enabled Compass history. The read returns an empty history map otherwise. Session interests and scoped exclusions come from the context owner. |

The four supplementary tables accept writes only from trusted server-side owners and the database administrator. The migration creates empty tables. Existing sessions need their owners to publish current declarations before these sessions can produce shadow menus. The local suite supplies synthetic declarations. No production publication or deployment is evidenced by this replay.

To compare the snapshots actually observed in shadow, run from the repository root. The PostgreSQL suite uses PGlite in memory and writes only synthetic fixture data.

```sh
mkdir -p /private/tmp/rumazi-event-reader
(cd artifacts/api-server && EVENT_MENU_TEST_EXPORT=/private/tmp/rumazi-event-reader/owner.json \
  node --import tsx/esm --test src/test/masterRankingReader.test.ts src/test/masterRankingShadow.test.ts)
python3 -B docs/qualification/pulse-trips/replay.py \
  "/path/to/Rumazi_Combined_Master_Source_Tests_v1_0/vendor/itinerary/vendor/retrieval/vendor/discovery" \
  /private/tmp/rumazi-event-reader --owner-export /private/tmp/rumazi-event-reader/owner.json
```

The replay submits each serialized snapshot to both ranking engines. It independently compares the captured observer output with the Python menu, including the context digest, selected IDs, scores and rejection totals. The receipt reports both comparisons.

## Publishing from the owning services

| Owner | Command | Authority and evidence |
| --- | --- | --- |
| Pulse and Trips/Plan | `POST /pulse/event-menu/session` or `POST /trips/:tripId/plan/event-menu/session` | The authenticated traveler publishes the selected origin, time window, budget, party, interests, requirements and exclusions. The service takes the viewer and device from verified authentication, fixes the surface from the route and checks trip membership. A new session can replace the current one by naming its command ID in `replaces`. |
| Events review | `POST /events/:eventId/reviewed-menu-source` | An Events reviewer with the existing admin authorization supplies the source receipt, event timestamp, increasing review revision, safety, taxonomy, qualified aggregates, and the party price for externally ticketed events. Events owns the admission type. |
| Route Plans | `POST /route-plans/:planId/event-menu-fares` | The routing producer supplies its receipt, independently measured outward and return times, modes, providers, total fare and expiry. The write binds the currency and party to the session and verifies the plan, both stops and their revisions. A Trips stop can resolve through the viewer’s active place-backed plan item. The quote is private to this context. |
| Compass privacy settings | `GET` or `POST /compass/settings/event-menu/:surface/consent` | GET returns the disclosure version, text and current receipt. The traveler explicitly grants until a chosen expiry or withdraws. Granting requires Compass history to be enabled. Compass builds the historical category counts from confirmed attendance at completed public events with current reviewed categories. Withdrawal clears the projection. Disabling or deleting the global history setting retires the grants. |

All paths above are relative to the app's API base. Each write includes a UUID `command`. The first successful publication records a receipt. Repeating the identical command acknowledges the original application. Changing its payload yields a conflict. Replaying an old grant after withdrawal leaves the withdrawal in force.

For fare ingestion the route service checks its dedicated `x-route-fare-producer` credential against server configuration `EVENT_MENU_FARE_PRODUCER_SECRET`. The test supplies a local fixture credential. An ordinary estimated route can receive an independently measured quote without changing its itinerary, distances, or booking state. An approximate estimate alone does not publish a fare.

For the full local replay, use the two commands from the reader section and also run the HTTP fixture from `artifacts/api-server`:

```sh
SUPABASE_URL=http://127.0.0.1:1 SUPABASE_SERVICE_ROLE_KEY=local-fixture-only \
EVENT_MENU_PUBLICATION_EXPORT=/private/tmp/rumazi-event-reader/publications.json \
  node --import tsx/esm --test src/test/eventFailedReads.test.ts
```

Pass both files to the Python replay with `--owner-export /private/tmp/rumazi-event-reader/owner.json --owner-export /private/tmp/rumazi-event-reader/publications.json`. The HTTP fixture starts with empty publication tables, uses the registered application routes and executes the real publisher and reader SQL. It exports the exact snapshot and observed menu after each state transition on each surface.

## Publish from the mobile screens

On Pulse, choose a city and open **Event preferences**. On a trip, open **Plan** and use **Event preferences** for its destination. Choose a starting place, return time, currency and total budget. The form also accepts a start time, party size, menu size, interests and required capabilities. A new session defaults to starting now, one traveler and four suggestions. Amounts use the currency's minor units. The editor retains existing exclusions and interest weights when other fields change.

In **Compass settings**, each surface has its own disclosure, duration selection, grant and withdrawal. Choosing a duration requires a separate tap to grant. The editor reads back the saved decision, including after an interrupted response. A failed status read offers a reload. Disabling global history retires both surface grants.

Migration 4262 adds service-only reads for the session editor and the consent controls. Session recovery requires the same verified viewer, device, city and surface. Trips also checks the trip and membership. A place that has left the city or catalog requires a fresh selection. Writes continue through the four owner interfaces above.

Run the reader export above, then run the following commands from the repository root with the local mobile and API dependencies installed. Set `REFERENCE` to the extracted discovery package used by the reader replay.

```sh
EVIDENCE=/private/tmp/rumazi-event-reader
mkdir -p "$EVIDENCE"
(cd artifacts/api-server && \
  SUPABASE_URL=http://127.0.0.1:1 SUPABASE_SERVICE_ROLE_KEY=local-fixture-only \
  EVENT_MENU_PUBLICATION_EXPORT="$EVIDENCE/publications.json" \
  EVENT_MENU_CLIENT_EXPORT="$EVIDENCE/client.json" \
  node --import tsx/esm --test src/test/eventFailedReads.test.ts)
python3 -B docs/qualification/pulse-trips/replay.py "$REFERENCE" "$EVIDENCE" \
  --owner-export "$EVIDENCE/owner.json" \
  --http-export "$EVIDENCE/publications.json" \
  --http-export "$EVIDENCE/client.json"
```

The client test renders the React Native editors and Compass settings, supplies a fixture account, and directs native requests to the real routes on loopback. The route owner publishes a measured fixture fare for each new session. For each surface, the test records the menu after creation, replacement, consent grant and withdrawal. It also interrupts a committed save response, remounts the editor, and interrupts a consent-status read before granting. Separate tests render both parent screens and exercise their post-save refresh callbacks. The Python replay checks each captured menu and its underlying ranking inputs. This is local shadow evidence. Phone navigation, deployment and RAB release qualification have separate evidence requirements.

## Shadow receipts and remaining application work

For a successful event-menu comparison, the observer records the reference policy version, SHA-256 of the canonical ranking result, SHA-256 of the UTF-8 legacy JSON as Express serialized it, and `served: false`. The last field refers to the proposed ranking. Errors record the shadow mode and a refusal code. HEAD and 304 responses carry no menu. The HTTP tests also exercise Unicode, JSON escaping and indentation. The replay checks captured receipts against the manifest-verified Python `DiscoveryService.recommend` in SHADOW mode, using the body read by the fixture HTTP client. Raw bodies and menus are present only in synthetic qualification exports.

The current integration boundaries are listed below.

- **Reviewed Trips proposals.** The Events detail flow on Pulse and Trips/Plan runs the proposal-only check described below. The authenticated Trips owner workflow below supplies the group facts.
- **Future serving modes.** The event-menu host supports off and shadow. The later serving path needs enrolled rollout, durable recommendation identities, idempotent retries and a current authorization check before redisplay. Enabling that path is a separate decision.

## Mixed retrieval in shadow mode

Migration 4265 retrieves reviewed Events, canonical place visits, public Roam occurrences and single-location Discovery Trail visits across the city. The legacy page can contain none of those selected IDs. A themed Trail needs an approved active native row, a canonical place scope and a reviewed visit at that place. Place, Roam and Trail visit facts are published through the admin route `POST /admin/discovery/:kind/:id/visit-review`, where kind is `place`, `roam` or `trail`. Each review binds the native and place revisions, party price, availability interval, safety, expiry and retrieval channels. A Roam review also binds the current checkpoint. Its capacity comes from Roam’s current seat window. Public source-post visibility is checked through Roam’s own permission function. Private Moments and Events requiring specialist age, trust or verification checks are outside this catalog.

The SQL reader scopes by session, membership, moderation, visibility, blocks and personal hides before a channel consumes slots. It groups by canonical candidate ID. Distinct owners claiming the same ID create a conflict and the ID is withheld. Different visits can share a venue. Within each channel, explicit-interest affinity, quality, the PDE tie key and ID determine order. A deterministic round-robin combines channel hits, counting each identity once. These two surfaces have no requested Trail filter. Their channels are nearby, interest, emerging and curated. A Trail visit can be retrieved through any applicable declared channel.

The shadow host uses 128 items per channel and a maximum union of 256 for the PDE input. Its private receipt reports truncated channels, pool truncation, conflicts, examined count and one of `ok`, `partial`, `incomplete` or `no_verified_candidates`. After scoring it repeats the authorized owner read and compares the catalog, context, source and route revisions, and truncation metadata. A race discards the comparison. The client receives the existing list.

For the same-input local replay, set `DISCOVERY_RETRIEVAL_EXPORT="$EVIDENCE/retrieval.json"` when running the loopback `eventFailedReads.test.ts` suite. From the checkout run:

```sh
python3 -B docs/qualification/pulse-trips/replay_retrieval.py "$RETRIEVAL_REFERENCE" "$EVIDENCE/retrieval.json"
```

Use the v2 directory containing `retrieval/engine.py` for `RETRIEVAL_REFERENCE`. The comparison checks the retained engine’s examined IDs in order, both limits and completeness status, and compares the captured application menus with the retained PDE ranker. The mixed-catalog replay now also checks protected ranking scope, optimality and retained portfolio size for newly captured menus. Production latency, verified multi-stop Trail itineraries and recommendation serving require separate qualification.

## Protected portfolio on Pulse and Trips/Plan

The mixed shadow reader scores the examined candidates at one clock, constructs a maximum feasible menu under the place and creator limits, protects a feasible low-exposure choice when possible and retains the highest-utility candidate. It ranks both the portfolio and the protected seed. A strictly better objective selects the seed. A tie keeps the full portfolio. The private receipt records the scope, portfolio size and whether the result is optimal for that portfolio. The reader rechecks the full snapshot and clock before recording the comparison. The public HTTP response still comes from the existing list.

The selector accepts up to 4,096 examined candidates and retains at most 256. The current mixed database reader still caps its examined pool at 256 and reports truncation. In shadow mode an explicit source review can verify the native creator of an Event, Roam outing or Trail. The bonus requires the same candidate, owner and source revision at selection. Missing or withdrawn proof earns no bonus. Named creators retain the two-item menu cap. Both surfaces matched the reference with mixed, truncated and large catalogs.

Run the source-bound regression from the repository root with a writable evidence directory.

```sh
python3 -B docs/qualification/pulse-trips/replay_portfolio.py "$RETRIEVAL_REFERENCE" "$EVIDENCE"
```

The script checks the reference hashes, exports the assembled facts, and compares the TypeScript app with the retained Python engine on the same inputs. It also drives the production shadow comparator for both app profiles. In the original 48-candidate Discovery regression, the beam finds seven and the protected seed finds eight with objective `(8, 1, 57029)`. The same case gives `(8, 1, 53399)` on Pulse and `(8, 1, 56962)` on Trips/Plan. The two app profiles differ at positions four and five. Each matches its reference on all eight IDs, in order. The replay also covers exact and bounded portfolio selection, reduced budgets, equal objectives, empty pools, shared creators, anonymous candidates and an examined pool above 256.

## Selected suggestions into Trips

When the shadow menu and the delivered Events list contain the same event, the server can bind its reviewed terms to the delivered response. The Trips owner supplies an immutable group review scoped to the planning context, candidate, target trip, trip version and validity interval. Migration 4266 provides the service-only review and proposal storage. The review includes named attendees, individual commitments and recurrence coverage, exact payer allocations, both route legs and the firm return. A party count alone cannot supply those facts. Migration 4267 connects the authenticated Trips owner workflow to these reviews. Local qualification uses synthetic accounts and the mounted application routes.

Opening the event from either screen carries the original list receipt to the authorized event-detail read. The service checks the receipt, device, viewer, session, selected item, event version, native trip version and participants’ current access. It reads the current candidate and route and calls the packaged Trips 1.0.3 evaluator. It checks the owners again at the evaluation clock before recording an aggregate result privately. A new revision or clock tick during evaluation requires a fresh check. An elapsed ready time that advances the original planning window changes the reviewed intent. The original list order, event detail and explicit add action remain separately owned.

Each proposal expires at the earliest of five minutes, source expiry and route expiry. The owner review and delivered receipt can shorten the usable interval. Replacing a review requires a new identity and a fresh proposal. The server records only a status or refusal code in operational logs. The worker receives its inputs through stdin and requires local Python 3. Its planner source is checked against SHA-256 `27c3ed8988d0c1fec8aadf42259eef8a10f78bd7bf1e812ebec50724e281609f` before evaluation.

### Trips participants and payers

The application endpoints below run under `/trips/:tripId/plan/event-menu/group-reviews`. The requesting viewer must belong to the trip and own the planning session. Each named attendee and each additional payer must be an active, eligible trip member with access to the event. The server derives the responding person from their authenticated identity.

| Action | What the owner records |
| --- | --- |
| `GET /terms?context=…&event=…` | Current source revision, measured quote ID, party size, activity price, round-trip fare, origin, venue, planning window and expiry. |
| `POST /` | The viewer names the attendees and proposes activity shares in the reviewed currency. The shares must sum to the reviewed activity price. The existing adapter allocates the reviewed round-trip fare to the viewer. Changing the split requires replacing the entire review. |
| `GET /` and `GET /:reviewId` | Each member sees their current requests, the shared event and route terms, and their own amount, revision and approval state. Other members’ private commitments, budgets and payer shares stay out of the response. |
| `POST /:reviewId` | Each person submits their own constraints with `share`. Each positive payer, including a non-attending sponsor, issues their own `approve_amount` for the exact amount, currency and generation. `withdraw_participant` and `withdraw_amount` remove authority for the published proposal. Stale requests return a conflict or an unavailable review. |

Trips reads the participant’s own private plans and their explicit going attendance within the planning window. The reader checks plan scope, selected audience and private-location grants before using a location. An unresolved interval or inaccessible location withholds calendar completeness. Participants can declare additional commitments, recurrence coverage, reserve, accessibility, walking constraints and their own firm return. An omitted calendar or recurrence declaration stays unknown. Trip-wide commitments and potentially overlapping recurrence rules without individual attendance also withhold the corresponding coverage. No external calendar is read by this workflow.

An edit invalidates the prior proposal and requires the current payers to confirm the revised generation. The evaluator reads the authorized source, roster and native calendar again before releasing a shadow result. Removing a member or downgrading them to retained-record access retires their review. Rejoining requires fresh contributions and approvals. These approvals apply only to evaluating the proposal. The app’s existing explicit actions own itinerary changes, booking and payment.

From the repository root, set `DISCOVERY_REFERENCE` to the retained directory containing `pde/handoff.py` and `EVIDENCE` to a writable local directory. These commands exercise the mounted routes and then replay the same materials against the master.

```sh
(cd artifacts/api-server && TRIPS_HANDOFF_EXPORT="$EVIDENCE/mounted.json" EVENT_MENU_RANKING_MODE=shadow SUPABASE_URL=http://127.0.0.1:1 SUPABASE_SERVICE_ROLE_KEY=local-fixture-only node --import tsx/esm --test --test-name-pattern="publishes from the four HTTP owners" src/test/eventFailedReads.test.ts)
python3 -B docs/qualification/pulse-trips/replay_handoff.py "$DISCOVERY_REFERENCE" "$EVIDENCE" --mounted "$EVIDENCE/mounted.json"
```

The replay verifies manifest hashes and compares application-issued envelopes and complete evaluator outcomes. The fixture suite covers paid routes, partial or absent calendar evidence, a private appointment, a missed peer return, changed prices under the same revision, changed allocations, duplicate attendees, changed permission and expiry. The current public screens can open delivered Events. Places, public Roam outings and single-location Trails remain eligible for shadow ranking. Their authorized native selections are described below.

## Native selections from Pulse and Trips/Plan

Migration 4268 lets the existing Trips review owner accept `kind` (`place`, `roam` or `trail`) and `item` on the terms and creation endpoints. The scope is `fixed_location_visit`. The review binds a native object revision, the venue revision, the exact reviewed price and quote, and, for Roam, the meeting checkpoint. Each named member must retain source access. Events keep their existing request format.

When a Pulse or Trips/Plan response is issued, the server stores eligible native proposals from the protected shortlist privately. A place page, Trail detail page or the **View outing details** action can then supply a successful native detail response from the same viewer and device. Ordinary lookups and receipt reconciliation do not claim a selection. A missing review, a mismatched version, a changed checkpoint, revoked access, or multiple eligible planning contexts withhold the evaluation. The visible ranking and public detail responses stay under their existing owners. An outing detail open makes no seat request.

The mounted local fixture creates the group review, records individual contributions and approval, ranks, opens the native detail and calls Trips. It checks all three kinds on both surfaces, reopens stale receipts and compares the selected proposal and complete outcome against the master. The Roam admission read uses a fixture projection. The shortlist, membership, checkpoint and Trips decisions run against the application SQL and evaluator.

```sh
(cd artifacts/api-server && TRIPS_NATIVE_EXPORT="$EVIDENCE/native.json" TRIPS_HANDOFF_EXPORT="$EVIDENCE/events.json" EVENT_MENU_RANKING_MODE=shadow SUPABASE_URL=http://127.0.0.1:1 SUPABASE_SERVICE_ROLE_KEY=local-fixture-only node --import tsx/esm --test --test-name-pattern="publishes from the four HTTP owners" src/test/eventFailedReads.test.ts)
python3 -B docs/qualification/pulse-trips/replay_handoff.py "$DISCOVERY_REFERENCE" "$EVIDENCE" --mounted "$EVIDENCE/events.json" --native "$EVIDENCE/native.json"
python3 -B docs/qualification/pulse-trips/replay_whole_itinerary.py "$ITINERARY_REFERENCE" "$EVIDENCE/whole-itinerary.json"
```

The final command exercises two ordered stops with both travelers’ outbound, connecting and return legs, individual fares, time windows and firm return. It compares the packaged Trips planner to the shared-itinerary reference on the same inputs. The six solver fixtures supplement the mounted whole-Trail replay below. The fixed-location endpoint continues to require one reviewed visit.

## Reviewed whole-Trail selection

Migration 4269 binds an authored Trail to ordered Route Plans stops, current reviewed place facts and a specific Pulse or Trips/Plan session. The route begins at the session origin, visits each stop and returns to the origin. A Trail creator or admin owns the layout revision. The authenticated organizer owns the route plan and selects the attendees and payers from the Trip. The routing publisher supplies the measured time, availability interval, accessibility, whole-party price and expiry for each directed leg, including the last leg home. Consecutive stops at the same place require a zero-cost, zero-time transfer.

| Owner | Entry and evidence |
| --- | --- |
| Trail creator or admin | On focused Trail detail, choose **Edit Trail stops**, find current public places by name, order the visits and publish. The editor reads or replaces the ordered canonical place IDs at `/v1/discovery/trails/:id/itinerary` using the Trail revision and expected previous layout. A withdrawn place is concealed. An authorized editor can obtain the layout ID to replace it. |
| Trips organizer | Open a review under `/trips/:tripId/plan/whole-trails`. Read the current quote and allocate every stop and every leg under the review's `/allocations` route. Each split must balance in currency minor units. |
| Route Plans | The existing authorized routing publisher reads `/route-plans/trail-quote-requests/pending` and posts one versioned set of measurements to `/route-plans/:planId/trail-quotes`. |
| Trip participant or payer | Read their own review and use `/responses` to share, approve or withdraw. Each person approves the exact version, generation, currency and personal share. Trips incorporates the member's permitted calendar. A non-attending sponsor's fare is reserved against their own budget. |
| Traveler | Trail detail displays eligible reviews for the current account and device, ordered stop names, party, personal share and firm return. One tap submits that review to the retained v2 shared-itinerary evaluator. Stale facts require a refresh and a new tap. |

The whole-Trail action uses an explicitly reviewed multi-stop plan. The protected menu continues to rank its supported fixed-location candidates in shadow mode. The app records an aggregate evaluation outcome and acknowledges the review to the initiating traveler. Trip Plan now exposes organizer, attendee and payer actions through these authenticated workflows. The trusted route publisher remains responsible for issuing the exact fares. [Current mobile behavior, tests and limits](whole-trail-group-review.md) Trail detail exercises both the creator’s stop editor and the traveler’s final selection. Migration 4273 gives the editor scoped stop names and a search over the same public place records used during publication. Search returns up to 20 matches and accepts a more specific name. Only a currently eligible public place can enter a new version. If a saved stop becomes private, the editor can replace the itinerary without seeing its old stops. A lost reply or revision conflict triggers a fresh read before another submission. [Local verification](/Users/areyouok/build/rumazi-local-qualification-4082/trail-layout-editor/verification.md)

From the repository root, set `ITINERARY_REFERENCE` to the combined master's `vendor/itinerary` directory and create a local `EVIDENCE` directory.

```sh
(cd artifacts/api-server && TRIPS_WHOLE_EXPORT="$EVIDENCE/whole.json" EVENT_MENU_RANKING_MODE=shadow SUPABASE_URL=http://127.0.0.1:1 SUPABASE_SERVICE_ROLE_KEY=local-fixture-only node --import tsx/esm --test --test-name-pattern="publishes from the four HTTP owners" src/test/eventFailedReads.test.ts)
python3 -B docs/qualification/pulse-trips/replay_reviewed_trail.py "$ITINERARY_REFERENCE" "$EVIDENCE/whole.json" "$EVIDENCE/reference-whole.json"
(cd artifacts/api-server && node build.mjs)
python3 -B docs/qualification/pulse-trips/replay_reviewed_trail.py "$ITINERARY_REFERENCE" "$EVIDENCE/whole.json" "$EVIDENCE/packaged-whole.json" --packaged
```

The mounted comparison exports ten selections with their clocks, reviewed inputs and observed app status. The independent replay constructs the planner inputs from those materials and checks the retained source hash. Both surfaces agreed on the two-stop trip, arrival exactly at the deadline, arrival one second late, incomplete calendar coverage and an underfunded sponsor. The route tests also exercised intervening source withdrawal, membership loss and rejoin, offer expiry, repricing, stop reordering, stale approval and private payer receipts. [Local replay outputs](/Users/areyouok/build/rumazi-local-qualification-4082/pulse-trips-whole-trail/verification.md)


## Events review and Route Plans quotes

An Events admin opens `GET /admin/events/:eventId/source-review` for the current event timestamp, admission type, previous decision and next review revision. The existing moderation route accepts `PATCH /admin/events/:eventId/moderate` with `{action: "review_source", review: ...}`. The review uses the source fields described above. The Events publisher verifies the event timestamp, price type, review revision and validity in the same transaction as the decision. A previous command can be replayed without reinstating its superseded price. Feature, restore and host edits are separate actions.

When a routing producer is configured, the route owner can request a round-trip fare from the first stop to a selected place-backed stop on the route screen. The mobile client sends only the two stop IDs to `POST /route-plans/:planId/quote-requests`. Route Plans resolves the current device's Pulse or Trips session, party, currency, plan and stop revisions. A matching request returns its existing ID. A trip-backed stop resolves through the traveler's active, place-backed plan item.

The authorized routing worker reads `GET /route-plans/quote-requests/pending`. The queue returns up to 50 requests with a continuation cursor. The worker completes a request with `POST /route-plans/:planId/quotes` using its request ID, stable command ID, receipt and two independently measured legs. Each leg names both stops, its provider receipt, mode, duration in seconds, party size, integer fare in currency minor units, observation time and expiry. Timestamps use Unix seconds. Both legs must cover the same party and currency. The projected fare is their sum, and the route expires with the first leg to expire. Route Plans commits the original quote and the ranking projection together. A changed completion under the same command conflicts. The service credential stays server-side.

Migration 4264 adds the request queue, completed quote receipts and review editor. The earlier reviewed-source and measured-fare ingestion endpoints remain available. The local HTTP test exercises the admin action, native quote request, producer queue, completion and both shadow reads. It also checks the return-leg expiry immediately before, at and after the cutoff. These tests use synthetic routing receipts. Provider measurements in a deployment require its configured routing worker.

## Visible event evidence in the legacy screens

Pulse and the trip's **Events here** list request a private response receipt. Migration 4263 binds it to the authenticated traveler, verified device, originating surface and trip, the ordered items actually included in the response, and the current planning session when present. A list without an active planning session gets its own session identity. Receipts last up to five minutes and end earlier when their session expires. Shadow proposals have no evidence receipt.

The client reports a visible impression when a focused, foreground card has positive viewport intersection. On native hosts with only measureInWindow, the client measures the card, its vertical page and each enclosing scroll rail in window coordinates. An unavailable measurement earns no impression. A mount, list fetch or tap alone contributes zero impressions. A save or itinerary add may await an already measured impression. The write owner records attribution in the same database transaction as a successful new bookmark or plan item. A duplicate, rejected command or pre-existing bookmark adds no success. The Trips kernel remains responsible for its version, shared event and outbox. Opening the trip picker carries the original Pulse receipt through the selection.

The service-only actor registry controls evidence qualification. The local fixtures enroll their test travelers explicitly. The migration creates an empty registry. An active traveler can choose **Hide from my suggestions** even without evidence qualification. The preference belongs to that traveler across both screens. Public reputation and the reviewed aggregate source remain separately owned. The shadow reader uses actual visible items for session novelty and the traveler's own hides for exclusion.

To reproduce the evidence check, from `artifacts/api-server` run:

```sh
EVENT_MENU_EVIDENCE_EXPORT="$EVIDENCE/evidence.json" node --import tsx/esm --test src/test/eventMenuEvidence.test.ts
```

From the repository root, run `python3 -B docs/qualification/pulse-trips/replay_evidence.py "$REFERENCE" "$EVIDENCE/evidence.json"`. This feeds the same action transcript to the manifest-verified Python EvidenceStore. The authenticated HTTP fixture also runs the mobile services through the actual save, add, hide and visibility routes. Add `EVENT_MENU_ACTION_SNAPSHOTS="$EVIDENCE/action-snapshots.json"` to its environment and pass `--owner-export "$EVIDENCE/action-snapshots.json"` to the ranking replay to include the observed novelty and hide cases.

## Pulse navigation

The December 12 local screen pass exercised the mounted landing page and destination components with in-process account and service fixtures. The Pulse section of the v2 master names city context, Explore Today, live opportunities, people, Circle, Buddy and Layover. Trips owns invitations and booking actions. The app's Trips shortcut and retained invite destinations were included in the same audit.

| Entry | Local acceptance evidence |
| --- | --- |
| City, Explore Today and Trips | The city picker opens from Pulse. City read failure exposes Retry, recovery restores the city section, and a foreground event opens its canonical detail. Trips remains reachable with an empty live rail. |
| Operational Live Pulse | The existing server owner orders Safe Return first, followed by time-critical owned work. Ranked menu observation preserves the displayed list on both planning surfaces. Component checks cover live-plan routing, scoped refresh and session attribution. |
| People and Circle | The person card opens the permitted profile. The Circle invitation carries its exact context, and Manage opens Circle. A failed read clears prior people suggestions and exposes Retry. A delayed Circle read cannot reintroduce a withdrawn card. Returning to Pulse reopens these data owners. |
| Buddy and Layover | Both general Buddy links retain the selected city and all five service chips resolve to supported category keys. View all opens results. Legacy category aliases remain readable. Coordinates are accepted as a pair for the intended city. An unreadable availability count is shown as unavailable. Layover opens with the selected city and closing the sheet restores Pulse. |
| Invites and feedback | Local tests cover the sign-in detour for trip invites, expiration, the meetup inbox, detail routes and context-specific back behavior. Separate mounted regressions exercise impressions, saves, trip adds and private hides. |
| Broader dependencies | Circle and People own the consented social graph and profile eligibility. Discovery and Trails own geography, evidence freshness, source diversity and trend explanations. Creator and Finance owners control entitlement and settlement. These screen tests establish entry, recovery and scope; they do not qualify those underlying products or field economics. |

[Screen tests and raw results](/Users/areyouok/build/rumazi-local-qualification-4082/pulse-trips-whole-trail/verification.md)

## Qualified event trends on Pulse and Trips/Plan

The v2 master describes distinct-actor planning interest and trend in Discovery. The reference arithmetic lives in `vendor/itinerary/vendor/retrieval/vendor/discovery/docs/EVIDENCE.md`. The original Discovery place trend model, non-event catalog declarations and the public response remain unchanged.

The authorized Events reviewer can select a server calculation for one source revision. In the existing `review_source` request, replace the three fields `exposures`, `successes` and `trend_bp` with `"evidence_source":"qualified_actions"`. Keep the event revision, quote, owner and validity fields. The service refuses an ambiguous declaration. The source editor shows `previous_review.qualified_evidence`. A true value means the three stored zero placeholders are unused. The live calculation runs inside the private shadow read. A later review can return to externally reviewed figures. Replaying the old command cannot switch it back.

[Migration 4341](../../../artifacts/api-server/src/migrations/4341_event_menu_qualified_signals.sql) extends the existing service-only actor registry. Only an administrator assigns an opaque community UUID and qualification (owner decision, 27 December 2026): [4461](../../../artifacts/api-server/src/migrations/4461_event_community_assignment.sql) does it through one function that keeps who did it and why, and takes direct writes away from the server. Which communities exist, and who belongs to one, is not decided. No account is enrolled by this change. Assignment is immutable and can predate many qualification changes. A revoked actor's history remains intact. It stops contributing while revoked. Do not infer communities from friendships, city, account ID or payment history.

1. Issue the existing authorized list after community assignment. Only a matching source revision, audience, active actor, trip access where applicable and current qualification can contribute. New actions get their first receipt time from the database. Existing rows with unknown arrival times stay out of the calculation.
2. Count distinct viewers with a visible impression in the seven-day interval. A save or Trip addition needs a prior visible impression on that same response and event. Both the occurrence and the first receipt must be available at the clock being evaluated. A hide remains a private choice.
3. Count each person once per window. Require three independent communities with current successes. Use the earliest qualifying success for decay. The start second of the current half belongs only to that half. Retrieval uses the same denominator before applying the emerging channel's fewer-than-20 rule. The final owner read checks again before recording a comparison.
4. Before rollout, verify the target receipts, function definitions, trigger installation, role permissions and query plan. Schedule the index build for the target's write load: on a local database with 1,000,000 event actions the file held them for 0.1 to 0.5 seconds, for readers too, and one open transaction in its way stopped everybody behind it. Run it by hand with `SET lock_timeout = '2s';` above it. If it gives up, nothing has changed; run it again ([measurements](../roam/apply-4428-4432.md#locks)). The [operational pause](../../../db/rollback/2026-12-16-4341-event-menu-qualified-signals-rollback.sql) withholds the new calculation, dependent shadow reads and new opt-ins. Ordinary event actions and the consent owner remain available. [Resume](../../../db/rollback/2026-12-16-4341-event-menu-qualified-signals-resume.sql) after rechecking the deployment. Neither step deletes history.

[Local tests and reproduction](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/event-trend/README.md) include 16 reference checkpoints, both shadow results, a 257-event catalog, access changes and local PostgreSQL plans. The test uses fixture communities. No deployment target or real community assignments were qualified.

## Linking a reviewed visit to its original booking

A group review uses a Route Plans command. A historical service uses a whole Trail quote, line and invoice. Matching UUIDs alone cannot associate those two. The [Trips reader](../../../artifacts/api-server/src/lib/masterRanking/wholeTrail.ts) calls [4342](../../../artifacts/api-server/src/migrations/4342_trail_option_bookings.sql) once per review pass. It first runs the authorized [4340 review](../../../artifacts/api-server/src/migrations/4340_trip_reviewed_options.sql) with the viewer, session, selected Trail version and evaluation clock.

For an opted-in place with a service identifier, the reader checks the original invoice and its Trail request, quote, stop, version, generation, split, issuer occurrence, source, passengers and times. It reconstructs the original service and review fingerprints under 4308. The order of the approved passengers can change. A conflicting invoice or missing proof for an outstanding match withholds comparison. The service role can invoke this restricted read without reading the booking table directly.

Payments still owns the live receipt, settlement, dispute, refund and exposure calculation. It receives the original service quote only for a linked option. Trips checks the returned line and native receipt before associating its credit with the route review. The original booking ID and service quote stay outside planner inputs. A change to either review invalidates the previous comparison. No new reservation, consent or payment is created. Withdrawal of an option does not release the original obligation.

The [mounted test](../../../artifacts/api-server/src/test/helpers/linkedOptionalBooking.ts) uses an approved shuttle whose arrival coincides with museum entry. The viewer has 1,100 minor units including a 100-unit reserve. Two services of 150 each, a 590-unit outbound leg and a 110-unit return fit exactly. One service is already booked. Another payer covers their own items. At 591 outbound, even skipping the museum leaves the old invoice outstanding. The v2 host independently evaluates each concrete selection. The original example with two optional visits still runs separately.

Before deployment verify receipts and definitions for the group review, restricted booking read, Trail service digest and payment commands, including 4320. Check grants and query plans on the authorized target. [Rollback 4342](../../../db/rollback/2026-12-16-4342-trail-option-bookings-rollback.sql) pauses linked comparisons without deleting invoices or reviews. Retain 4320 dispute history and never substitute the route command in an older credit reader. The [current Payments follow-up](../claude-optional-receipts.md) tracks unresolved issuer discrepancies. [Local evidence and commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/linked-options/README.md)
