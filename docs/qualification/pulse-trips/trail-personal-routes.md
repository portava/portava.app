# Trips personal routes for a reviewed Trail

December 12, 2026. This local change extends the Trips split-and-rejoin contract at lines 4984 and 6713 of the [v2 master](</Users/areyouok/Desktop/architecture update/Rumazi_Master_Architecture_Algorithms_and_Implementation_v2_0.md:4984>). The app base is `51ce65ff222e3963dd30db98a09e2a279d439373` plus the existing working tree. Pulse and Trips/Plan remain in shadow mode. RAB release decisions, including live rescue policy, remain open.

## What changed

Trips already owned immutable requests, reviewed route quotes, per-line payer allocations, consent, and participant calendars. The previous routing adapter accepted only the adjacent legs of the organizer’s itinerary. A traveler who visited the museum and went home early could have a quoted ride *to* the museum and still lack a reviewed ride home.

The existing fare queue now returns the occupied adjacent legs and any additional connections needed for the named travelers. Each additional connection is bound to one traveler, exact origin and destination **stop occurrences**, the current request and a quote revision. Two people following the same route get separate quotes unless they explicitly share a reviewed group leg. An adjacent leg with zero riders has no fare line. The publisher still supplies the directed departure window, measurement, expiry, capacity, walking, currency and price. A current adjacent-only quote can be supplemented by publishing a new quote against its original ID. Affected people review the new allocations and decisions before evaluation. [Migration and publisher contract](../../../artifacts/api-server/src/migrations/4277_trail_personal_routes.sql)

The existing Trips worker gives the retained planner each traveler’s own visited places and eligible fares. It checks the route IDs against the approved visit sequence, including a direct return from the last attended stop. Return must allow for the traveler’s own preparation time and meet the earlier of their personal deadline and the group deadline. The account that pays for a fare can remain off the vehicle. The frozen planner, objective and ranking policy were preserved. [Application adapter](../../../artifacts/api-server/runtime/trips-handoff/whole_trail.py)

Trip Plan can now record a group leg with zero riders. It shows actual quoted passengers and amounts for each payable line. Compass displays each person’s permitted lines in travel order while retaining the original allocation order for accounting. Older evaluator signatures exclude new route shapes they cannot interpret. [Organizer control](../../../travel-buddy-standalone/src/features/trips/planning/TrailPartyProposal.tsx) · [Compass projection](../../../artifacts/api-server/src/domain/trips/projections/TripCompassTrailReview.ts)

## Local results

| Mounted case on both surfaces | Expected and observed |
| --- | --- |
| Leaves after the first visit | The rider returns from the museum. The fare is allocated to the sponsor. An 80-second ride and 60 seconds of preparation fit the traveler’s personal deadline exactly. One second less is infeasible. |
| Skips the second visit and rejoins at dinner | The rider goes directly from the museum to the shared dinner, then from dinner to the return point. The diner’s return deadline is checked independently. |
| Two separate first visits | One traveler starts at the museum, the other at the second stop. Both rejoin at dinner. Publishing a fare for the unused leg between the two first visits is refused. |
| Private movement changes the previous location | A private commitment ends at another place. The available quote starts from the old location. Trips reports `NEEDS_INFORMATION`. |
| Missing or stale terms | A missing direct return remains incomplete. Wrong endpoints, a swapped passenger, expired evidence, and selection against a superseded quote were refused. Historical approvals remain on their original version. |

The complete selection suite exercised 24 cases across Pulse and Trips/Plan. Independent reference construction and the application worker produced the same planner results, including chosen routes, departure and arrival instants, costs and verdicts. The API build’s packaged worker also matched all 24. All 12 cases in the prior saved cohort replayed successfully. [Concrete inputs](/Users/areyouok/build/rumazi-local-qualification-4082/trips-detours-dec12/whole.json) · [Source results](/Users/areyouok/build/rumazi-local-qualification-4082/trips-detours-dec12/reference-source.json) · [Packaged results](/Users/areyouok/build/rumazi-local-qualification-4082/trips-detours-dec12/reference-packaged.json) · [Previous cohort](/Users/areyouok/build/rumazi-local-qualification-4082/trips-detours-dec12/previous-cases.log)

181 mounted API tests and 53 mobile component tests passed. The mounted owner workflow also passed on a disposable PostgreSQL 17 cluster, including its concurrent approval and stale-revision check. Application types, test-type baselines and migration checks passed. During development the native run caught an ambiguous SQL column reference, then a changed error code for old malformed quotes. Both were fixed before the final run. The API build retained its existing warning about the root Expo base configuration. [API log](/Users/areyouok/build/rumazi-local-qualification-4082/trips-detours-dec12/http-final.log) · [Native PostgreSQL](/Users/areyouok/build/rumazi-local-qualification-4082/trips-detours-dec12/native-final.log) · [Mobile](/Users/areyouok/build/rumazi-local-qualification-4082/trips-detours-dec12/mobile.log) · [Build](/Users/areyouok/build/rumazi-local-qualification-4082/trips-detours-dec12/build-candidate.log)

## Reproduce

From the checkout root, use the installed dependencies and a writable output directory. The HTTP listener and PostgreSQL fixture run locally with synthetic identities and fare evidence.

```sh
ROOT="$PWD"
OUT="/Users/areyouok/build/rumazi-local-qualification-4082/trips-detours-dec12"
REF="/Users/areyouok/Desktop/architecture update/Rumazi_Combined_Master_Source_Tests_v1_0/vendor/itinerary"
mkdir -p "$OUT"
export EVENT_MENU_RANKING_MODE=shadow SUPABASE_URL=http://127.0.0.1:1 SUPABASE_SERVICE_ROLE_KEY=local-fixture-only
cd "$ROOT/artifacts/api-server"
TRIPS_WHOLE_EXPORT="$OUT/whole.json" node --import tsx/esm --test src/test/eventFailedReads.test.ts src/test/discoveryTrailAccess.test.ts src/test/discoveryTrailSchemaContract.test.ts
TRIPS_NATIVE_RACE_BIN=/opt/homebrew/opt/postgresql@17/bin node --import tsx/esm --test --test-name-pattern="publishes from the four HTTP owners" src/test/eventFailedReads.test.ts
node --import tsx/esm src/scripts/checkMigrationPrefixes.ts
node --import tsx/esm src/scripts/checkMigrationSessionState.ts
node build.mjs
cd "$ROOT"
python3 -B docs/qualification/pulse-trips/replay_reviewed_trail.py "$REF" "$OUT/whole.json" "$OUT/reference-source.json" --require-personal-routes
python3 -B docs/qualification/pulse-trips/replay_reviewed_trail.py "$REF" "$OUT/whole.json" "$OUT/reference-packaged.json" --require-personal-routes --packaged
cd "$ROOT/travel-buddy-standalone"
node_modules/.bin/jest --runInBand --runTestsByPath src/features/trips/planning/__tests__/WholeTrailReviews.component.test.tsx src/features/discovery/trails/__tests__/*.component.test.tsx src/features/trips/plans/__tests__/TripPlanAttendanceCard.component.test.tsx src/features/eventMenu/__tests__/EventMenu.client.component.test.tsx
```

Apply 4277 after 4276, then use the matching API and worker. A rollback should keep immutable quotes, allocations and decisions in place. Independently located private waypoints and intermediate rides without reviewed transfer details still require current, authorized evidence. This qualification covers proposed travel between reviewed stops. Physical devices, deployed transport purchases and funded departure readiness were not exercised.


## Independently reviewed starts and rejoining

Route Plans publishes the traveler's own measured, directed walking quote. Trips binds the selection to that traveler's contribution and checks the route, source revisions, clock, price and party again. The traveler can explicitly use the quoted departure place as their starting point. Withdrawing the walk or losing source freshness causes an unresolved movement to return needs information. A personal walk to the rejoin stop may replace a free solo walking connection. Paid or shared obligations still require their own reviewed change. Compass shows the signed-in traveler's eligible personal walks and flags a starting place that lost its evidence.

Run the replay above with `--require-personal-routes --require-private-walks --check-replan` to require all 34 scenarios across both surfaces. Add `--packaged` to check the worker copied by the API build. The fixture also checks the app's paid-seat guard separately from the pure planner comparison. [Full local record](../master-v2-coverage.md#december-12-local-trips-recovery-and-discovery-verification)
