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

Pulse city events identify their surface on the existing authenticated events list. Trips/Plan uses its trip-scoped nearby-events handler. Both can give the authorized event IDs to a server-installed shadow reader after the access checks. The reader must supply a complete snapshot for that viewer, surface, city, trip and clock. The observer receives the comparison privately. Normal requests have no shadow reader installed. The operational Live Pulse rail keeps its own urgency ordering.

The HTTP regressions run the actual routes with fixture storage, a fixed evaluation clock and an in-memory observer. Their logs record the displayed IDs and the shadow result. No client can provide the owner snapshot through the request. Using this ranker for displayed suggestions still requires a trusted application reader for complete source, route, capacity, price and consent facts and a separate serving decision.

From `artifacts/api-server`, run the shadow boundary tests and the loopback route tests.

```sh
node --import tsx/esm --test src/test/masterRankingShadow.test.ts
SUPABASE_URL=http://127.0.0.1:1 SUPABASE_SERVICE_ROLE_KEY=local-fixture-only \
  node --import tsx/esm --test src/test/eventFailedReads.test.ts src/test/livePulse.test.ts \
  src/test/livePulseGemDisclosure.test.ts src/test/livePulseImpressions.test.ts \
  src/test/discoverySurfaceObjectiveRank.test.ts
```
