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

Pulse city events identify their surface on the existing authenticated events list. Trips/Plan uses its trip-scoped nearby-events handler. Both can give the authorized event IDs to a server-installed shadow reader after the access checks. The reader must supply a complete snapshot for that viewer, surface, city, trip and clock. The observer receives the comparison privately. The server installs the database reader when started with `EVENT_MENU_RANKING_MODE=shadow`. The default is off. The operational Live Pulse rail keeps its own urgency ordering.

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
