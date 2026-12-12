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

Migration 4083 provides a service-only, single-statement PostgreSQL read. The handlers pass the authenticated viewer and device session, city, trip, candidate IDs and exact event revisions they already authorized. The reader checks the scope again. A missing or ambiguous context, a changed event or an unpriced external ticket withholds the snapshot. A missing route withholds that candidate. The underlying event list and booking state keep their existing behavior.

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

Migration 4085 adds service-only reads for the session editor and the consent controls. Session recovery requires the same verified viewer, device, city and surface. Trips also checks the trip and membership. A place that has left the city or catalog requires a fresh selection. Writes continue through the four owner interfaces above.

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

The following gaps concern the two event-menu integrations:

- **Reviewed Trips proposals.** Connect a selected candidate to Trips verification through a short-lived proposal bound to its source revision, route, price, viewer and intent. Recheck the current terms and authorization before any plan edit. Existing plan navigation and nearby-place ranking are separate entry points.
- **Future serving modes.** The event-menu host supports off and shadow. The later serving path needs enrolled rollout, durable recommendation identities, idempotent retries and a current authorization check before redisplay. Enabling that path is a separate decision.

## Mixed retrieval in shadow mode

Migration 4088 retrieves reviewed Events, canonical place visits, public Roam occurrences and single-location Discovery Trail visits across the city. The legacy page can contain none of those selected IDs. A themed Trail needs an approved active native row, a canonical place scope and a reviewed visit at that place. Place, Roam and Trail visit facts are published through the admin route `POST /admin/discovery/:kind/:id/visit-review`, where kind is `place`, `roam` or `trail`. Each review binds the native and place revisions, party price, availability interval, safety, expiry and retrieval channels. A Roam review also binds the current checkpoint. Its capacity comes from Roam’s current seat window. Public source-post visibility is checked through Roam’s own permission function. Private Moments and Events requiring specialist age, trust or verification checks are outside this catalog.

The SQL reader scopes by session, membership, moderation, visibility, blocks and personal hides before a channel consumes slots. It groups by canonical candidate ID. Distinct owners claiming the same ID create a conflict and the ID is withheld. Different visits can share a venue. Within each channel, explicit-interest affinity, quality, the PDE tie key and ID determine order. A deterministic round-robin combines channel hits, counting each identity once. These two surfaces have no requested Trail filter. Their channels are nearby, interest, emerging and curated. A Trail visit can be retrieved through any applicable declared channel.

The shadow host uses 128 items per channel and a maximum union of 256 for the PDE input. Its private receipt reports truncated channels, pool truncation, conflicts, examined count and one of `ok`, `partial`, `incomplete` or `no_verified_candidates`. After scoring it repeats the authorized owner read and compares the catalog, context, source and route revisions, and truncation metadata. A race discards the comparison. The client receives the existing list.

For the same-input local replay, set `DISCOVERY_RETRIEVAL_EXPORT="$EVIDENCE/retrieval.json"` when running the loopback `eventFailedReads.test.ts` suite. From the checkout run:

```sh
python3 -B docs/qualification/pulse-trips/replay_retrieval.py "$RETRIEVAL_REFERENCE" "$EVIDENCE/retrieval.json"
```

Use the v2 directory containing `retrieval/engine.py` for `RETRIEVAL_REFERENCE`. The comparison checks the retained engine’s examined IDs in order, both limits and completeness status, and compares the captured application menus with the retained PDE ranker. Production latency, protected-portfolio selection for larger pools, verified multi-stop Trail itineraries and recommendation serving are outside this replay.

## Events review and Route Plans quotes

An Events admin opens `GET /admin/events/:eventId/source-review` for the current event timestamp, admission type, previous decision and next review revision. The existing moderation route accepts `PATCH /admin/events/:eventId/moderate` with `{action: "review_source", review: ...}`. The review uses the source fields described above. The Events publisher verifies the event timestamp, price type, review revision and validity in the same transaction as the decision. A previous command can be replayed without reinstating its superseded price. Feature, restore and host edits are separate actions.

When a routing producer is configured, the route owner can request a round-trip fare from the first stop to a selected place-backed stop on the route screen. The mobile client sends only the two stop IDs to `POST /route-plans/:planId/quote-requests`. Route Plans resolves the current device's Pulse or Trips session, party, currency, plan and stop revisions. A matching request returns its existing ID. A trip-backed stop resolves through the traveler's active, place-backed plan item.

The authorized routing worker reads `GET /route-plans/quote-requests/pending`. The queue returns up to 50 requests with a continuation cursor. The worker completes a request with `POST /route-plans/:planId/quotes` using its request ID, stable command ID, receipt and two independently measured legs. Each leg names both stops, its provider receipt, mode, duration in seconds, party size, integer fare in currency minor units, observation time and expiry. Timestamps use Unix seconds. Both legs must cover the same party and currency. The projected fare is their sum, and the route expires with the first leg to expire. Route Plans commits the original quote and the ranking projection together. A changed completion under the same command conflicts. The service credential stays server-side.

Migration 4087 adds the request queue, completed quote receipts and review editor. The earlier reviewed-source and measured-fare ingestion endpoints remain available. The local HTTP test exercises the admin action, native quote request, producer queue, completion and both shadow reads. It also checks the return-leg expiry immediately before, at and after the cutoff. These tests use synthetic routing receipts. Provider measurements in a deployment require its configured routing worker.

## Visible event evidence in the legacy screens

Pulse and the trip's **Events here** list request a private response receipt. Migration 4086 binds it to the authenticated traveler, verified device, originating surface and trip, the ordered items actually included in the response, and the current planning session when present. A list without an active planning session gets its own session identity. Receipts last up to five minutes and end earlier when their session expires. Shadow proposals have no evidence receipt.

The client reports a visible impression when a focused, foreground card has positive viewport intersection. On native hosts with only measureInWindow, the client measures the card, its vertical page and each enclosing scroll rail in window coordinates. An unavailable measurement earns no impression. A mount, list fetch or tap alone contributes zero impressions. A save or itinerary add may await an already measured impression. The write owner records attribution in the same database transaction as a successful new bookmark or plan item. A duplicate, rejected command or pre-existing bookmark adds no success. The Trips kernel remains responsible for its version, shared event and outbox. Opening the trip picker carries the original Pulse receipt through the selection.

The service-only actor registry controls evidence qualification. The local fixtures enroll their test travelers explicitly. The migration creates an empty registry. An active traveler can choose **Hide from my suggestions** even without evidence qualification. The preference belongs to that traveler across both screens. Public reputation and the reviewed aggregate source remain separately owned. The shadow reader uses actual visible items for session novelty and the traveler's own hides for exclusion.

To reproduce the evidence check, from `artifacts/api-server` run:

```sh
EVENT_MENU_EVIDENCE_EXPORT="$EVIDENCE/evidence.json" node --import tsx/esm --test src/test/eventMenuEvidence.test.ts
```

From the repository root, run `python3 -B docs/qualification/pulse-trips/replay_evidence.py "$REFERENCE" "$EVIDENCE/evidence.json"`. This feeds the same action transcript to the manifest-verified Python EvidenceStore. The authenticated HTTP fixture also runs the mobile services through the actual save, add, hide and visibility routes. Add `EVENT_MENU_ACTION_SNAPSHOTS="$EVIDENCE/action-snapshots.json"` to its environment and pass `--owner-export "$EVIDENCE/action-snapshots.json"` to the ranking replay to include the observed novelty and hide cases.
