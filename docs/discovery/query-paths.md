# Discovery query paths: cardinality, index rationale, EXPLAIN

*census-discovery DC-15, §54. Written 2026-09-27 by the Discovery database and rollout lane. It answers `docs/specs/discovery-v1/10_Database_Architecture.md` §4 for Discovery's hot reads and writes: "Every new query path must have: expected cardinality, index rationale, EXPLAIN verification where meaningful."*

**Read this first: every plan below is a HARNESS plan, not a production plan.** It was captured on the local PostgreSQL 16 harness (`artifacts/api-server/scripts/local-db`), over synthetic rows at the cardinality in §1, after `ANALYZE`. Production runs PostgreSQL 17.6 over different row counts and a different distribution, and nobody has run `EXPLAIN` there for this document. A harness plan shows that an index is usable by its predicate and what the planner does at the stated scale. It does not show what production does today. The production cardinality column is copied from reads the census recorded, with the date of each read.

To reproduce, run `docs/discovery/query-paths-explain.sql` against the harness. It seeds the rows, analyzes, explains, and then rolls everything back. It must never be pointed at `portava-ci` or production.

`pnpm run check:discovery-query-paths` keeps §4 complete. It fails when any migration creates a table or an index on a Discovery table without a registry row here, and when a row names an object that no migration creates. Since census-discovery §62 an "index" includes one a UNIQUE or EXCLUDE constraint creates, inline in `CREATE TABLE` or through `ALTER TABLE … ADD`, and an unnamed one fails until it is named.

## 1. Cardinality

| table | synthetic (harness) | production, as last read | source of the production figure |
|---|---:|---:|---|
| `discovery_places` | 20,000 (100 cities × 200, 90 % active) | 184 | census-discovery §5, 2026-09-07 |
| `discovery_place_saves` | 20,000 | 0 | §5 |
| `discovery_place_reports` | 1,000 | 0 | §5 |
| `discovery_cache` | 5,000 | 76 | §5 |
| `discovery_geocode_cache` | 2,000 | 20 | §5 |
| `discovery_place_photos` | 20,000 | 15 | §5 |
| `discovery_shadow_serves` | 10,000 | 0 | §5 |
| `rank_events` | 250,000 (50,000 `discovery`, 2,000 dismisses) | 234,224, of which 13 `discovery` | §5; §49.4 (2026-09-27: all rows `schema_version` 1, newest 2026-08-27) |
| `recommendations` | 20,000 | table absent (3376 unapplied) | §49.4 |
| `place_momentum` | 20,000 | table absent (2892 unapplied) | §47.1 |
| `rank_event_outcome_receipts` | 20,000 (10 per viewer) | table absent (3420 unapplied) | §62 |
| `trails` / `content_trails` / `trail_edges` / `trail_follows` / `trail_reports` / `trail_health_snapshots` | 2,000 / 50,000 / 4,000 / 10,000 / 500 / 20,000 | `trails` 0 (2910 applied 2026-09-20); the rest not read | §47.1 |
| `trail_relations` | 3,991 after one rebuild over the rows above (QP-27) | table absent (3416 unapplied) | census-discovery §61 |
| `place_cooccurrence` | 113,358 after one rebuild over 2,000 Trails (100 archived) × 15 place memberships (QP-28) | table absent (3495 unapplied) | census-discovery §95 |

**Expected production growth, where anything states it.** `recommendations` gets one row per served Discovery request while `discovery_serve_log_enabled` is on, which is its value in production (3376's header). `rank_events` gets one `discovery` row per served item per signed-in serve. No document states an expected corpus size for `discovery_places` or `trails`. The synthetic figures are chosen so a plan has something to choose between. They are not a forecast.

## 2. The paths

The serve paths are the ones §47.2 of the census maps. "Rows examined" is the harness's `actual rows` at the scan node, plus `Rows Removed by Filter` where the scan filtered.

### QP-01 Cache A L2 read

`lib/discoveryPersistentCache.ts`: `discovery_cache` by `cache_key`, on every Cache A L1 miss. **Index:** `discovery_cache_pkey`. Harness: Index Scan, 1 row. Production: 76 rows. One lookup per L1 miss.

### QP-02 Geocode cache read

`lib/discoveryPersistentCache.ts`: `discovery_geocode_cache` by `location_key`. **Index:** `discovery_geocode_cache_pkey`. Harness: Index Scan, 1 row. Production: 20 rows.

### QP-03 Curated community rows for a city

`routes/discovery.ts` (`loadCuratedAndCanonicalPlaces`): `city ILIKE x OR city ILIKE x%`, `status = 'active'`, source not a fixture, `ORDER BY saved_count DESC LIMIT 200`. It runs on every `GET /discovery`, cache hit or miss (§47.2). **Index: none usable.** Case-insensitive `ILIKE` cannot use the btree on `city`. Harness: Seq Scan, 200 rows kept of 20,000 (19,800 removed), then Sort. **At production's 184 rows a sequential scan is the right plan, and no index is proposed.** If the corpus grows by two orders of magnitude, the index this path needs is an expression index on `lower(city)` with `text_pattern_ops`, plus a change of predicate to match it. That changes the served rows' matching, so it is not built here.

### QP-04 `GET /discovery/community`

`routes/discovery.ts`: `city ILIKE x`, `status = 'active'`, ordered by `created_at` / `rating` / `saved_count`, with a limit. **Index: none usable** (same reason as QP-03). Harness: Seq Scan, then top-N heapsort. Production: 184 rows.

### QP-05 Saved counts for served OSM ids

`artifacts/api-server/src/routes/discovery.ts:1309#.in("osm_id", osmIds)`: `osm_id IN (…)`. **Index:** `idx_discovery_places_osm_id` (partial, `osm_id IS NOT NULL`). Harness: Index Scan, 5 rows. The unique twin `discovery_places_osm_id_idx` exists as well (§3).

### QP-06 Resolved photo for a card

`lib/discoveryPlacePhotoStore.ts`: `discovery_place_photos` by `place_key`. **Index:** `discovery_place_photos_pkey`. Harness: Index Scan, 1 row. Production: 15 rows.

### QP-07 The viewer's "Not interested" set

`lib/discoveryDismissed.ts`: `rank_events` for this viewer's `discovery` dismisses, newest 500. **Index:** `rank_events_discovery_dismissed` (2995, partial). Harness: Index Only Scan, 125 rows. Since 2027-01-01 the same step also reads what this viewer sent away in Compass: one row of `compass_user_preferences` by `user_id`. **Index:** its primary key (0051). Not measured on the harness. What was sent away is then followed to the other rows of the same place (`lib/discoverySentAway.ts`), a hundred ids at a time: `discovery_places` by `id`, `canonical_location_id` (2053), `osm_id` (0086) and, for seeded rows, `tag`, which has no index; `places` by `id`; `external_place_references` by `place_id` and by provider and id (both 2028). Nothing is asked when nothing was sent away. What was found is kept in the process for four minutes, for a hundred lists at most, and a read that takes more than four seconds is given up. Not measured on the harness either. The lists of trends and the map ask for the same through `lib/lastingDismissals.ts`, once per request of the map and once or twice per list of trends.

### QP-08 The viewer's recently-seen set (the PDE seen penalty)

`lib/discoveryPde.ts`: this viewer's `discovery` rows (not analytics) from the last 24 h. **Index:** `rank_events_user_served_at`. Harness: Index Scan on (user, time), with surface and outcome as filters, 3 rows.

### QP-09 Local momentum over candidate ids

`lib/discoveryLocalMomentum.ts` (behind 2289): `discovery` rows for a candidate id set in a time window, paged. Migration 4495 adds an item-first index for candidate sets that exclude analytics. Its size is bounded by the number of non-analytics Discovery rows. Queries without that exclusion can still use `rank_events_discovery_served_at` (3391). The earlier harness measured 3391. Index Scan Backward over the Discovery rows in the window, filtered by id. **Without 3391's index the same query was a Parallel Seq Scan over all 250,000 rows** (QP-09-before-3391 in the script). 3391 was written for QP-19, and it changes this existing path's plan too. The change is stated here because a new index moving an existing plan is exactly what §4 asks to be verified.

### QP-10 An outcome bound to its exposure by recommendation id

`routes/rankEvents.ts` (§48's binding): `recommendation_id = x AND outcome = 'impression'`. **Index:** `rank_events_recommendation_idempotency_idx` (2891, unique). Harness: Index Scan.

### QP-11 Latest exposure for (viewer, item, surface)

`routes/rankEvents.ts` fallback: `ORDER BY served_at DESC LIMIT 1`. **Index:** `rank_events_user_item`. Harness: Index Scan, with surface as a filter, 1 row.

### QP-12 Search: places by free text

`routes/discoverySearch.ts`: `name / city / blurb ILIKE %q%`, `status = 'active'`. **Index: none usable.** A leading-wildcard `ILIKE` needs a trigram index (`pg_trgm` is installed on the harness and on Supabase), and none exists. Harness: Seq Scan, 1,000 kept of 20,000. Production: 184 rows, where a trigram index would cost more than it saves. The same applies to the two sibling queries in that file (`lib/inputAssistance/searchCandidates.ts:1400`, `:1853`).

### QP-13 Trails for a destination

`services/trails/TrailService.ts`: `destination = x AND lifecycle_status = 'active'`. **Index:** `idx_trails_destination_lifecycle`. Harness: Bitmap Index Scan, 6 rows. Production: 0 Trails.

*census-discovery §77.* Since 3441, `listTrails` sends `destination_key = <canonical key> AND lifecycle_status = 'active'` whenever the destination has a key, so that two spellings of one destination list the same Trails. **Index:** `idx_trails_destination_key` (3441, on `(destination_key, lifecycle_status)`). The raw `destination = x` leg above remains only for destinations with no key. The harness plan for the keyed read is not yet measured.

### QP-14 A Trail's members, newest 500

`TrailService.readMembers`. **Index:** `idx_content_trails_trail` (trail_id, created_at DESC). Harness: Bitmap Index Scan, 10 rows, then Sort. Well under 500 per Trail at this cardinality.

### QP-15 A Trail's edges, both directions

`TrailService` related-Trail walk. **Index:** `trail_edges_pkey` (out-edges) and `idx_trail_edges_to` (in-edges). Harness: Index Scan each way.

### QP-16 A Trail's open reports

`TrailService.readOpenReportCount`. **Index:** `idx_trail_reports_open` (partial, `resolution IS NULL`). Harness: Index Scan.

### QP-17 The hourly health-snapshot guard

`TrailService.recordTrailHealthSnapshot`: one snapshot per Trail per hour. **Index:** `idx_trail_health_recent`. Harness: Index Scan, 1 row.

### QP-18 A viewer's followed Trails

The Trail-affinity input. **Index:** `idx_trail_follows_user`. Harness: Index Scan.

### QP-19 Stop measurement: Discovery exposures in the window

`discovery_stop_measurements()` (3391), at most once per resolver refresh (30 s) per API instance, and only while the engine mode is non-legacy. **Index:** `rank_events_discovery_served_at` (3391, partial `surface = 'discovery'`). Harness: Index Scan over the window. Without it, the planner used `rank_events_user_served_at` as a whole-index scan filtered by surface (QP-19-before-3391), which reads every surface's rows. Production has 13 `discovery` rows, so today the index is nearly free to keep. It exists for the rollout, when it will not be.

### QP-20 Stop measurement: dismisses in the window

3391. **Index:** `rank_events_discovery_dismissed` (2995), used as a scan of every Discovery dismiss, because `outcome_at` is not indexed. Harness: 2,000 rows read for 0 in the window. It is linear in all-time Discovery dismisses, which is 0 in production. If dismisses reach the tens of thousands, an index on `(outcome_at) WHERE outcome = 'dismiss' AND surface = 'discovery'` is the fix. It is not built now.

### QP-21 Per-request serve record window

3376's reports: `recommendations` by `served_at`. **Index:** `recommendations_served_at`. Harness: Index Scan, 120 rows.

### QP-22 Latest momentum for a place

2892's table (no reader yet): `place_id = x ORDER BY computed_at DESC LIMIT 1`. **Index:** `place_momentum_place_computed_idx`. Harness: Index Scan, 1 row. **Reader since census-discovery §58** — `lib/discoveryTrendExplanation.readTrendSnapshot`, behind `discovery_trending_api_enabled` (3410, seeded FALSE), makes two reads: the newest run, `source_surface = 'discovery' ORDER BY computed_at DESC LIMIT 1` (**Index:** `place_momentum_computed_idx`, filter on `source_surface`), then that run's rows for at most 20 served ids, `computed_at = x AND place_id = ANY(…)` (**Index:** `place_momentum_computed_idx` or `place_momentum_place_computed_idx`). Harness, empty table, `enable_seqscan = off`: Index Scan with no Sort node for both. A harness plan at zero rows proves the index is usable, not that the planner chooses it at production volume; the table ships empty and nothing schedules the rebuild.

### QP-23 Shadow divergence report window

`lib/discoveryDivergenceReport.ts`: `discovery_shadow_serves` by serve point and time. **Index:** `discovery_shadow_serves_serve_point_observed_at`. Harness: Bitmap Index Scan, 482 rows.

### QP-24 Discovery's writes to `rank_events`

`lib/discoveryServeLog.ts` and `lib/rankLog.ts` insert one row per served item. `routes/rankEvents.ts` updates or inserts outcomes. An `INSERT` plan says nothing useful. The cost is **index maintenance**: every Discovery row maintains `rank_events_pkey`, `rank_events_user_served_at`, `rank_events_user_item`, `rank_events_features_gin` (a GIN index over the whole `features` jsonb, the most expensive of them), `rank_events_recommendation_idempotency_idx`, and, when it applies, the two partial Discovery indexes (2995, 3391) and `rank_events_event_type`. 3391 adds one partial index that only `surface = 'discovery'` rows pay for. 3420 (§62) adds no index to `rank_events`. A nullable column and a row trigger fire only for an UPDATE that sets `outcome_client_event_id`, which costs one primary-key insert into `rank_event_outcome_receipts`. Production writes nothing to `rank_events` today (newest row 2026-08-27, §49.4).

### QP-25 A keyed outcome's receipt (census-discovery §62, 3420)

`routes/rankEvents.ts` (`readOutcomeReceipt`): `rank_event_outcome_receipts` by `(user_id, client_event_id)`, once per outcome report that carries a `client_event_id`, before any other read. **Index:** the table's primary key, which is also the idempotency arbiter. Harness: Index Scan using `rank_event_outcome_receipts_pkey`, 1 row of 20,000. Expected cardinality: one row per keyed outcome, so at most `rank_events`' outcome count for the client builds that send a key (production: 13 `discovery` rows ever, and no build sends a key yet). The write side is the trigger `rank_events_outcome_receipt`, which fires only on an UPDATE that names `rank_events.outcome_client_event_id`. Only the keyed outcome route does that, so no other `rank_events` write pays for it (QP-24).

### QP-26 A Trail proposal's comparison set, under 3415's lock

*census-discovery §61.* `public.trail_proposal_peers`, which `public.trail_propose` (3415) reads after taking its per-title-token advisory locks, and which is the same filter `TrailService.proposeTrail`'s pre-check sends through PostgREST: `destination = $1 OR destination IS NULL OR slug ILIKE ANY ($patterns)`. **Index:** none is usable, and none is added. The `ILIKE '%tok%'` legs cannot use a b-tree, so the read is a sequential scan of `trails` at any size. Harness, 2,000 Trails: Seq Scan, 2,000 rows removed by filter. **Cardinality:** production holds 0 Trails. The read runs inside the serialised window, so its duration is also how long a colliding proposal waits. If the catalogue grows past a few tens of thousands of Trails, a trigram index on `slug` is the index this path would want. It is not added here, because nothing measured needs it.

### QP-27 The `trail_relations` rebuild

*census-discovery §61.* `public.rebuild_trail_relations` (3416): one `INSERT … SELECT` over `trail_edges`, `trails.parent_trail_id` and a self-join of `content_trails` on (source_type, source_id). **Not a hot path:** nothing calls it and nothing reads its output. **Index:** the parent-pointer branch uses `idx_trails_parent` and an anti-join on `trail_edges_pkey`. The common-content branch groups `content_trails` and merge-joins it with itself: no index serves a whole-table self-join, and none is wanted. Harness, 2,000 Trails, 2,000 edges and 30,000 memberships (10,000 contents held by two Trails): Append of a Seq Scan (2,000 declared edges), a Nested Loop Anti Join (0 pointers without an edge) and a HashAggregate over a Merge Join (9,990 shared pairs → 1,991 relations). 3,991 rows in all. `idx_trail_relations_to` (3416) serves "relations into a Trail", for a reader that does not exist yet. The primary key serves "relations out of a Trail".

### QP-28 The `place_cooccurrence` rebuild

*census-discovery §95 (DV-72, D-W11X3-1).* `public.rebuild_place_cooccurrence` (3495): one `INSERT … SELECT` that groups `content_trails` (source_type `place`) joined to non-archived `trails` per (Trail, place), self-joins it on the Trail, drops Trails holding more than 100 places, and groups the pairs. **Not a hot path:** it runs at most hourly, from the tick behind `discovery_place_cooccurrence_enabled` (3496, FALSE). **Index:** none serves a whole-table self-join, and none is wanted. Harness, 2,000 Trails (100 archived) and 30,000 place memberships (15 per Trail over 10,000 places), the rebuild's SELECT under `EXPLAIN ANALYZE`: a HashAggregate (5 batches, spilling 7.8 MB) over a Hash Join to the size filter, over a Merge Join of the two grouped halves (28,500 memberships each after the archived filter; 199,500 ordered pairs, 228,000 removed by `place_a < place_b`), each half a HashAggregate over a Hash Join of a Seq Scan on `content_trails` and a Seq Scan on `trails`. 113,358 rows. The pair count grows with the square of a Trail's size, which is why the 100-place cap exists.

### QP-29 A place's co-occurring places

*census-discovery §95.* `readPlaceCooccurrence` (lib/discoveryPlaceCooccurrence.ts), behind the same flag: two reads, `place_a = $1` and `place_b = $1`, each `ORDER BY shared_trail_count DESC, <the other id>` `LIMIT 20`. **Index:** the primary key (place_a, place_b) serves the first; `idx_place_cooccurrence_b` (place_b, shared_trail_count DESC) serves the second. Harness, over QP-28's 113,358 rows after `ANALYZE`: `Index Scan using place_cooccurrence_pkey` (20 rows) under a top-N Sort, and `Index Scan using idx_place_cooccurrence_b` under an Incremental Sort presorted on `shared_trail_count`. Cardinality per read: at most 20 rows.

### QP-30 The Trail review queue and a creator's own Trails (census-discovery §122, 3977)

`listPendingTrailReviews` reads `review_state = 'pending' AND lifecycle_status <> 'archived' ORDER BY created_at` (admin
only, at most 100); `listOwnTrails` reads `created_by = <viewer> AND lifecycle_status <> 'archived' ORDER BY created_at
DESC` (at most 50). **Index:** `idx_trails_review_pending` (partial on pending, ordered by `created_at`) and
`idx_trails_created_by_review` (`(created_by, review_state)`, partial on a known creator). Cardinality: pending is
bounded by 3975's three proposals per person per day; a person's own Trails are few.

### QP-31 Reviewed menu visits and Trail selections

Retrieval reads reviewed source facts by source identity or place. A selected layout has 2–16 visits and up to 16 attendees. Each request is tied to its session and trip. Reads follow the current quote and allocation revision, then load each person's contribution and routine decisions. Historical decision rows grow with explicit changes. Local evidence covers source withdrawal, paging and stale approvals.

### QP-32 Trail funding, recovery and departure

Payment review follows the exact native booking and payer. One quote line can have several payer shares. Personal history is paged by payer, trip, creation time and instruction ID. Group budget checks must account for all current obligations, including older unclosed instructions. Recovery looks up an existing instruction, credit, owner receipt or posted movement. The private fare history and budget snapshot read dispute states by instruction. Webhook replay checks processor, dispute and observed state. The local mounted examples verify uniqueness and replay. Production cardinality and query plans require measurements on a populated target.

Retired replacements retain one private registration for each unused pair that both owners have fenced. Registration checks the three unique identities. An organizer reading one request sees only the latest retired review for each predecessor without an active successor. The worker never scans this history to pick a job.

### QP-33 Private Trail-open history and expiry

Migration 4055 locks one preference per signed-in traveler and writes at most one history row per
intentional visit and retry key. A settings read checks for one unexpired open. A recommendation
read can return the traveler’s visible opens from the past 720 hours only while both release gates
and consent are active. The viewer/time index serves the account and cutoff. The separate time index
serves the periodic purge across accounts. The synthetic plans in `query-paths-explain.sql` cover
the two index predicates with 5,000 opens across 50 travelers. PostgreSQL used a bitmap index
scan for 99 current opens from one traveler and an index scan for the 50 expired rows.

### QP-34 A shared recommendation through booking confirmation

Share issuance looks up the signed actor’s single Discovery impression by recommendation ID, then checks active approvals for that recipient and listing. One impression and approval produce at most one share link. A booking selects the latest qualifying tap for its traveler and listing in the preceding 168 hours. The traveler, time and sequence index bounds this read. The booking’s own traveler must affirm completion. The audit lookup uses the existing booking index. A captured processor intent and that evidence can arrive in either order. Repeating either operation preserves the original verified timestamp.

### QP-35 Graph observations by viewer, item and outcome

The Compass graph job reads the observation view in pages ordered by observation key. Each group represents one viewer, item and outcome. Both graph reads exclude impressions and analytics. Index 4493 covers the remaining events in group order and breaks ties on time and event ID. Its upper bound is the number of qualifying event rows. A rebuild may read the entire qualifying subset. The index adds one entry per qualifying insert.

### QP-36 Shared map tiles of the place backup

Only the Supabase function `discovery-photon` uses `discovery_osm_catalog` (4466), and only for a search that Overpass did not answer or for the background preparation of an area. It reads up to five tiles by primary key with a 14-day cutoff. A write upserts up to five tiles, removes the expired ones and everything beyond the newest 4,096, in one short transaction under an advisory lock. The age index serves the removal. Cardinality: at most 4,096 rows. No plan was captured on the harness of this document.

## 3. Findings this document does not fix

- **Duplicate indexes in the baseline**, which no migration in this tree creates, so §4 does not register them. The 2026-08-19 baseline carries `discovery_cache_expires_idx` and `idx_discovery_cache_expires_at` (the same column), `discovery_geocode_cache_expires_idx` and `idx_discovery_geocode_cache_expires_at`, `discovery_places_type_idx` and `discovery_places_place_type_idx`, and `discovery_places_osm_id_idx` (unique) beside `idx_discovery_places_osm_id`. Each pair doubles the write cost for no read. Dropping an index in production is an operator decision, and this lane made none.
- **`discovery_place_saves`** exists only in the baseline, with `discovery_place_saves_pkey (user_id, place_id)` and `discovery_place_saves_user_idx (user_id)`. The second is a prefix of the first.
- **QP-03, QP-04 and QP-12 have no usable index**, which is correct at 184 rows. The spec's "unapplied geo indexes can leave production on sequential scans" is the same class of fact: the plan is right for today's corpus and wrong for a large one.
- **Two indexes duplicated by a constraint (§62).** Both come from migrations in this tree, and both were invisible to the check until §62.
  - `place_momentum_place_run_key` is `UNIQUE (place_id, computed_at)`, and `place_momentum_place_computed_idx` is `(place_id, computed_at DESC)`: the same two columns. A btree scans either way. With the plain index dropped inside the script's transaction, QP-22 is an `Index Scan Backward using place_momentum_place_run_key`, 1 row (QP-22-without-place_momentum_place_computed_idx). Every row a rebuild writes maintains both. 2892 is applied to no production database, so this costs nothing yet.
  - `discovery_place_reports_unique` is `UNIQUE (place_id, reporter_id)`, and `discovery_place_reports_place_idx` is `(place_id)`, its leading column. The planner chose the single-column index for the by-place count. Either index serves that read.
  - Dropping either index is a schema decision for the owner of that table's migration, and §62 made none.

## 4. Index and table registry (checked by `check:discovery-query-paths`)

One row per table or index that a migration in `artifacts/api-server/src/migrations/` creates on a Discovery table. Columns: kind, name, table, the migration(s) that create it, the query path it serves (or "not a hot path" with the reason), and the rationale.

**What counts as an index (§62).** A `CREATE [UNIQUE] INDEX` counts. So does the index a UNIQUE or EXCLUDE constraint builds, inline or added later: it costs the same on every write and the planner can choose it the same way. **A PRIMARY KEY has no row of its own. This is a reading of `10` §4, stated here so it can be contested.** `10` §4 asks each *query path* for an "index rationale". A primary key is not chosen to serve a path. It is the table's row identity, a table has exactly one, and its rationale is the table's own, which the table's row already carries. Where a path uses a primary key, the path's section names it (QP-01, QP-02, QP-06, QP-15). A UNIQUE constraint is an optional design choice with a write cost, so it needs its own reason. The same reading covers `idx_discovery_cache_dest_cat`, which only the baseline creates: no migration makes it, so the check cannot key it, and like §3's duplicates it is recorded rather than registered.

**Harness evidence for the three §62 rows** (`query-paths-explain.sql`, the `§62` block, at the §1 cardinality). None of the three is read on a hot path. Each is an insert-time arbiter. So the meaningful plan is the arbiter itself (`EXPLAIN` of the `INSERT … ON CONFLICT`, without `ANALYZE`, because `ANALYZE` would write), plus the reads that could use the index but do not:

| constraint-backed index | what the harness shows |
|---|---|
| `trails_slug_unique` | A slug-equality probe is an `Index Scan using trails_slug_unique`, 1 row of 2,000. `proposeTrail`'s peer read (`destination = x OR destination IS NULL OR slug ILIKE %x%`) is a `Seq Scan` that keeps 30 rows and removes 1,970. A btree cannot serve a leading-wildcard `ILIKE`, so the constraint gives that read nothing. |
| `place_momentum_place_run_key` | `Conflict Arbiter Indexes: place_momentum_place_run_key` on the rebuild's `ON CONFLICT (place_id, computed_at) DO UPDATE`. QP-22 uses `place_momentum_place_computed_idx` while that index exists, and this one when it does not (§3). |
| `discovery_place_reports_unique` | `Conflict Arbiter Indexes: discovery_place_reports_unique` on `ON CONFLICT (place_id, reporter_id) DO NOTHING`. The by-place count (`routes/admin.ts`) is an `Index Only Scan using discovery_place_reports_place_idx` (§3). |

| kind | name | table | migration | path | rationale |
|---|---|---|---|---|---|
| table | `discovery_places` | `discovery_places` | 0029 | QP-03, QP-04, QP-05, QP-12 | the community / curated corpus: 184 rows in production |
| index | `discovery_places_city_idx` | `discovery_places` | 0029 | not a hot path: every city read is case-insensitive `ILIKE`, which a plain btree cannot serve (QP-03) | kept for exact-match callers; unused by the serve path |
| index | `discovery_places_type_idx` | `discovery_places` | 0029 | not a hot path: duplicated by the baseline's `discovery_places_place_type_idx` (§3) | place-type filter on `/community`, which applies after the city filter |
| index | `discovery_places_created_at_idx` | `discovery_places` | 0029 | QP-04 | newest-first `/community`; at 184 rows the planner sorts instead |
| index | `discovery_places_has_coords_idx` | `discovery_places` | 0060 | not a hot path: map-coordinate filter, no Discovery serve path reads it | partial on rows with coordinates |
| table | `discovery_place_reports` | `discovery_place_reports` | 0061 | not a hot path: written on report, read only by moderation | 0 rows in production |
| index | `discovery_place_reports_place_idx` | `discovery_place_reports` | 0061 | not a hot path: moderation by place | FK-side index on `place_id` (ON DELETE CASCADE from discovery_places) |
| index | `discovery_place_reports_reporter_idx` | `discovery_place_reports` | 0061 | not a hot path: the reporter's own-row policy and account erasure | FK-side index on `reporter_id` |
| index | `discovery_place_reports_unique` | `discovery_place_reports` | 0061 | not a hot path: the one-report-per-(place, reporter) arbiter, probed once per report insert; no writer in this tree, 0 rows in production | `CONSTRAINT … UNIQUE (place_id, reporter_id)`, 0061's "upsert on conflict"; harness: the conflict arbiter (§4 note, §62). Its leading column duplicates `discovery_place_reports_place_idx` (§3) |
| index | `discovery_places_primary_category_idx` | `discovery_places` | 0083 | not a hot path: the tab filter runs in TypeScript after QP-03 | category browse outside the serve path |
| index | `discovery_places_city_category_idx` | `discovery_places` | 0083 | not a hot path: exact-city equality only, and the serve path uses `ILIKE` | Compass / seed tooling reads |
| index | `discovery_places_osm_id_idx` | `discovery_places` | 0086 | QP-05 | uniqueness of an OSM place's row; the baseline adds a non-unique twin (§3) |
| index | `discovery_places_compass_city_idx` | `discovery_places` | 0105 | not a hot path: Compass candidate reads (Compass's paths, not Discovery's) | (city, category, status) |
| index | `discovery_places_compass_category_idx` | `discovery_places` | 0105 | not a hot path: Compass candidate reads | (category, status) |
| table | `rank_events` | `rank_events` | 0153 | QP-07, QP-08, QP-09, QP-10, QP-11, QP-19, QP-20, QP-24 | the behaviour store (`10` §3): 234,224 rows in production |
| index | `rank_events_features_gin` | `rank_events` | 0153 | not a hot path: no Discovery read filters on `features`, and every write pays for it (QP-24) | general jsonb containment for analytics |
| index | `rank_events_user_served_at` | `rank_events` | 0153 | QP-08 | a viewer's history by time |
| index | `rank_events_user_item` | `rank_events` | 0153 | QP-11 | a viewer's exposures of one item, newest first |
| table | `discovery_cache` | `discovery_cache` | 0168 | QP-01 | Cache A's L2: 76 rows in production |
| table | `discovery_geocode_cache` | `discovery_geocode_cache` | 0168 | QP-02 | 20 rows in production |
| index | `discovery_cache_expires_idx` | `discovery_cache` | 0168 | not a hot path: the expiry sweep (`lib/discoveryCacheCleanup.ts`) | range delete on `expires_at`; the baseline duplicates it (§3) |
| index | `discovery_geocode_cache_expires_idx` | `discovery_geocode_cache` | 0168 | not a hot path: the expiry sweep | range delete on `expires_at`; duplicated in the baseline (§3) |
| index | `rank_events_event_type` | `rank_events` | 0197 | not a hot path: analytics `event_type` rows, which Discovery neither writes nor reads | partial on `event_type IS NOT NULL` |
| index | `discovery_places_canonical_location_idx` | `discovery_places` | 2053 | not a hot path: the canonical-location bridge (`lib/placeIdBridge.ts`) | partial on linked rows |
| table | `discovery_shadow_serves` | `discovery_shadow_serves` | 2092 | QP-23 | one row per shadow observation; 0 in production (never in shadow) |
| index | `discovery_shadow_serves_key_observed_at` | `discovery_shadow_serves` | 2092 | not a hot path: per-request-key divergence drill-down in the report script | (destination, category, radius, time) |
| index | `discovery_shadow_serves_serve_point_observed_at` | `discovery_shadow_serves` | 2092 | QP-23 | the divergence report's window |
| index | `discovery_shadow_retention_clock` | `discovery_shadow_serves` | 4075 | QP-23 | one index entry per shadow observation; selects the next bounded batch by original-time provenance, event time and ID |
| index | `discovery_shadow_serves_user_id` | `discovery_shadow_serves` | 2092 | not a hot path: account erasure (ON DELETE CASCADE from auth.users) | FK-side index |
| table | `discovery_place_photos` | `discovery_place_photos` | 2095 | QP-06 | 15 rows in production |
| index | `discovery_place_photos_expires_at_idx` | `discovery_place_photos` | 2095 | not a hot path: the expired / invalid sweep | range scan on `expires_at` |
| index | `discovery_places_source_id` | `discovery_places` | 2121 | not a hot path: source-registry joins (`sources`) | FK-side index on `source_id` |
| index | `rank_events_recommendation_idempotency_idx` | `rank_events` | 2891 | QP-10 | the idempotency arbiter for (recommendation_id, outcome), and the binding lookup |
| table | `place_momentum` | `place_momentum` | 2892 | QP-22 | derived, rebuildable (DV-72); absent from production |
| index | `place_momentum_place_computed_idx` | `place_momentum` | 2892 | QP-22 | latest snapshot per place |
| index | `place_momentum_computed_idx` | `place_momentum` | 2892 | QP-22 | per-run reads and retention; the trend API's newest-run read (census-discovery §58) |
| index | `place_momentum_live_state_idx` | `place_momentum` | 2892 | not a hot path: "what is trending" listing; no reader yet | partial on classified rows |
| index | `place_momentum_place_run_key` | `place_momentum` | 2892 | not a hot path: `rebuild_place_momentum`'s `ON CONFLICT (place_id, computed_at)` arbiter, one probe per row a rebuild writes; QP-22 reads `place_momentum_place_computed_idx` | `CONSTRAINT … UNIQUE (place_id, computed_at)`: one reading per place per run, which makes a rebuild idempotent; harness: the conflict arbiter (§4 note, §62). Same two columns as `place_momentum_place_computed_idx` (§3) |
| table | `trails` | `trails` | 2910 | QP-13 | 0 Trails in production |
| table | `content_trails` | `content_trails` | 2910 | QP-14 | Trail membership |
| table | `trail_edges` | `trail_edges` | 2910 | QP-15 | declared Trail relations |
| table | `trail_health_snapshots` | `trail_health_snapshots` | 2910 | QP-17 | at most one row per Trail per hour |
| table | `trail_follows` | `trail_follows` | 2910 | QP-18 | a viewer's follows |
| table | `trail_reports` | `trail_reports` | 2910 | QP-16 | moderation input to Trail health |
| index | `idx_trails_destination_lifecycle` | `trails` | 2910 | QP-13 | Trails for a destination, by lifecycle |
| index | `idx_trails_destination_key` | `trails` | 3441 | QP-13 (the §77 path) | Trails for a destination by its canonical key, then by lifecycle. `listTrails` filters `destination_key = trail_normalised_destination(x) AND lifecycle_status = 'active'` (census-discovery §77). This replaces the raw-spelling equality for every destination that has a key; a destination with no key (e.g. 東京) still uses `idx_trails_destination_lifecycle`. Cardinality: production holds 0 Trails and 3441 is unapplied everywhere but the harness. The harness plan for this read is NOT yet measured: that is owed at the next harness replay |
| index | `idx_trails_review_pending` | `trails` | 3977 | QP-30 | the admin review queue, oldest first; partial on `review_state = 'pending'` (bounded by 3975's allowance) |
| index | `idx_trails_created_by_review` | `trails` | 3977 | QP-30 | a creator's own Trails with their review state; partial on `created_by IS NOT NULL` |
| index | `idx_trails_parent` | `trails` | 2910 | not a hot path: parent walk on a merge or split | partial on `parent_trail_id IS NOT NULL` |
| index | `trails_slug_unique` | `trails` | 2910 | not a hot path: the uniqueness arbiter probed once per Trail proposal insert (a 23505 is a concurrent duplicate); no read filters `slug` by equality, and the proposal's peer read is `slug ILIKE %token%`, which a btree cannot serve | `CONSTRAINT … UNIQUE (slug)`: `02` §18's canonical handle: one slug is one Trail. Whether two spellings of a theme reach the same slug is the canonicaliser's job (DV-20), not this index's; harness: an equality probe is an Index Scan on it, the peer read a Seq Scan (§4 note, §62) |
| index | `uq_content_trails_label` | `content_trails` | 2910 | not a hot path: a uniqueness constraint (one label per member), probed on insert | enforces `02` §4's one label per (trail, source, relationship, signal) |
| index | `idx_content_trails_trail` | `content_trails` | 2910 | QP-14 | members of a Trail, newest first |
| index | `idx_content_trails_source` | `content_trails` | 2910 | not a hot path: "which Trails is this place in" and the label-cap trigger | (source_type, source_id) |
| index | `uq_content_trails_one_primary` | `content_trails` | 3380 | not a hot path: a partial uniqueness constraint (at most one `primary` label per source), probed on insert under 3380's serialised label-cap trigger | enforces `02` §4's one primary Trail per piece of content under concurrency (census-discovery §51.3); added to this registry by the integrator at the P9 merge (§54 addendum), because P9 was cut before 3380 existed |
| index | `idx_trail_edges_to` | `trail_edges` | 2910 | QP-15 | in-edges; out-edges use the primary key |
| index | `idx_trail_health_recent` | `trail_health_snapshots` | 2910 | QP-17 | the hourly guard and the latest snapshot |
| index | `idx_trail_follows_user` | `trail_follows` | 2910 | QP-18 | a viewer's follows |
| index | `idx_trail_reports_open` | `trail_reports` | 2910 | QP-16 | open reports per Trail |
| index | `rank_events_discovery_dismissed` | `rank_events` | 2995 | QP-07, QP-20 | a viewer's Discovery dismisses (partial) |
| table | `recommendations` | `recommendations` | 3376 | QP-21 | one row per served request; absent from production |
| index | `recommendations_user_served_at` | `recommendations` | 3376 | not a hot path: account erasure and per-viewer audits | partial on signed-in rows |
| index | `recommendations_served_at` | `recommendations` | 3376 | QP-21 | the per-window denominator |
| index | `rank_events_discovery_served_at` | `rank_events` | 3391 | QP-19, QP-09 | Discovery exposures in a window, without scanning other surfaces |
| table | `rank_event_outcome_receipts` | `rank_event_outcome_receipts` | 3420 | QP-25 | one row per keyed outcome that landed. Its primary key `(user_id, client_event_id)` is the only index: the idempotency arbiter, the lookup, and account erasure's cascade (§62) |
| table | `trail_relations` | `trail_relations` | 3416 | not a hot path: a derived projection (`10` §3) that nothing reads and only `rebuild_trail_relations` writes (QP-27) | the Trail Graph of `05` §2 over declared relations and common content. 0 rows in production (3416 unapplied; 0 Trails). Rebuildable by construction (census-discovery §61, DV-72) |
| index | `idx_trail_relations_to` | `trail_relations` | 3416 | not a hot path: "relations into a Trail", for a reader that does not exist yet (QP-27) | (to_trail_id, relation). Out-relations use the primary key (from_trail_id, to_trail_id, relation) |
| table | `place_cooccurrence` | `place_cooccurrence` | 3495 | not a hot path: rebuilt at most hourly behind `discovery_place_cooccurrence_enabled` (QP-28); read per place through its primary key (QP-29) | census-discovery §95 (DV-72): places sharing a non-archived Trail, from Trail membership only — no personal data. 0 rows in production (3495 unapplied). Rebuildable by construction |
| index | `idx_place_cooccurrence_b` | `place_cooccurrence` | 3495 | QP-29 | (place_b, shared_trail_count DESC): the "place is b" half of the neighbour read; the primary key serves the "place is a" half |
| table | `discovery_admin_audit_events` | `discovery_admin_audit_events` | 3486 | not a hot path: one append per Trail admin action, read per Trail by the admin audit route (`subject_id`) | census-discovery §86 (DV-74); append-only; absent from production |
| index | `daae_idempotency_key_unique` | `discovery_admin_audit_events` | 3486 | not a hot path: the replay arbiter, probed once per admin action | one audit row per idempotency key |
| index | `idx_daae_subject` | `discovery_admin_audit_events` | 3486 | not a hot path: the admin audit route, one Trail's rows newest first | (subject_kind, subject_id, created_at DESC) |
| table | `trail_member_exposures` | `trail_member_exposures` | 3487 | not a hot path while `discovery_trail_exploration_enabled` (3485) is FALSE; when on, read once per GET …/modules: `trail_id = $1 AND served_on >= $2` through the primary key's leading `trail_id` | census-discovery §86 (DV-22); one row per (Trail, member, UTC day), no viewer id; absent from production |
| table | `trail_content_suggestions` | `trail_content_suggestions` | 3488 | not a hot path: one insert per stranger's suggestion; the owner's pending list | census-discovery §86 (DC-20); absent from production |
| index | `uq_tcs_pending_label` | `trail_content_suggestions` | 3488 | not a hot path: the one-open-suggestion-per-label arbiter, probed on insert (23505 is a retry) | partial on `state = 'pending'` |
| index | `idx_tcs_owner_pending` | `trail_content_suggestions` | 3488 | not a hot path: GET /v1/discovery/trail-suggestions/pending, one owner's open rows newest first | partial on `state = 'pending'` |
| index | `recommendations_created_at` | `recommendations` | 3501 | not a hot path: the hourly serve-log retention purge (`purge_expired_discovery_recommendations`), `WHERE created_at < now() - keep_days ORDER BY created_at LIMIT n` plus the "more remain?" probe, at most 25 statements an hour | census-discovery §120: the owner's 30-day TESTING retention clock; one entry per row (the table's cardinality). Harness, `enable_seqscan=off`: Bitmap Index Scan on it, `Index Cond: (created_at < (now() - '30 days'))` |
| table | `discovery_daily_trend_counts` | `discovery_daily_trend_counts` | 4048 | not a hot path: daily place and neighborhood refresh | one aggregate per eligible subject and closed UTC day, retained for 30 days |
| table | `discovery_daily_trend_days` | `discovery_daily_trend_days` | 4048 | not a hot path: daily trend rebuild progress | one row per closed day, including days with no qualifying subject |
| table | `discovery_admin_audit_holds` | `discovery_admin_audit_holds` | 4048 | not a hot path: hold lookup during audit expiry | at most one documented hold per audit record |
| index | `trail_member_exposures_retention_day` | `trail_member_exposures` | 4048 | not a hot path: scheduled expiry by display date | bounds the scan to exposures outside the 31-day window |
| index | `trail_content_suggestions_retention_date` | `trail_content_suggestions` | 4048 | not a hot path: scheduled expiry by decision time | only resolved suggestions enter the 90-day expiry scan |
| index | `discovery_admin_audit_retention_time` | `discovery_admin_audit_events` | 4048 | not a hot path: audit expiry by action time | finds candidate events older than 12 months before the legal-hold check |
| table | `discovery_admin_replay_receipts` | `discovery_admin_replay_receipts` | 4053 | not a hot path: moderation retry and conflicting-key lookup | one request digest per normalized audit event, removed with its event |
| table | `trail_audit_staff_assignments` | `trail_audit_staff_assignments` | 4053 | not a hot path: scoped staff audit authorization | one assignment per staff member and Trail, subject to expiry |
| index | `idx_daae_trail_audit_window` | `discovery_admin_audit_events` | 4053 | not a hot path: authorized staff audit history | reads recent Trail audit actions without including place-only records |
| index | `discovery_admin_replay_receipts_audit_id_key` | `discovery_admin_replay_receipts` | 4053 | not a hot path: ties a moderation retry receipt to its original action | one receipt per audit event |
| table | `discovery_trail_open_preferences` | `discovery_trail_open_preferences` | 4055 | QP-33 | one preference and consent version per traveler, locked by primary key when recording or clearing |
| table | `discovery_trail_open_history` | `discovery_trail_open_history` | 4055 | QP-33 | one row per intentional visit, with retry deduplication by primary key and a 720-hour read cutoff |
| index | `idx_trail_open_viewer_time` | `discovery_trail_open_history` | 4055 | QP-33 | account and time cutoff for the private read, settings check and account-scoped deletion |
| index | `idx_trail_open_expiry` | `discovery_trail_open_history` | 4055 | QP-33 | finds expired history across all accounts for physical pruning |
| table | `discovery_booking_referral_approvals` | `discovery_booking_referral_approvals` | 4072 | QP-34 | one time-limited enrollment per approved recipient, listing and optional Trail |
| table | `discovery_booking_referral_links` | `discovery_booking_referral_links` | 4072 | QP-34 | one opaque link per enrollment and actual served recommendation |
| table | `discovery_booking_referral_taps` | `discovery_booking_referral_taps` | 4072 | QP-34 | one timestamped booking action per signed traveler and click receipt |
| table | `discovery_booking_referral_attributions` | `discovery_booking_referral_attributions` | 4072 | QP-34 | one immutable recipient selection per booking, with one optional completion and capture timestamp |
| index | `discovery_referral_approved_recipient` | `discovery_booking_referral_approvals` | 4072 | QP-34 | matches active invited recipients and listings when a link is issued |
| index | `discovery_referral_approval_exposure` | `discovery_booking_referral_links` | 4072 | QP-34 | keeps repeated shares of the same served recommendation idempotent |
| index | `discovery_referral_exposure` | `discovery_booking_referral_links` | 4072 | QP-34 | finds links removed when their served impression expires or is erased |
| index | `discovery_referral_click_idempotency` | `discovery_booking_referral_taps` | 4072 | QP-34 | deduplicates a retried click for the same traveler |
| index | `discovery_referral_links_expiry` | `discovery_booking_referral_links` | 4077 | QP-34 | bounds the cleanup of links at their original impression deadline |
| index | `discovery_referral_attribution_expiry` | `discovery_booking_referral_attributions` | 4077 | QP-34 | drains expired pilot receipts independently of service or the pilot switch |
| index | `discovery_referral_tap_link` | `discovery_booking_referral_taps` | 4077 | QP-34 | drains a popular expired link in bounded tap batches |
| index | `discovery_referral_latest_tap` | `discovery_booking_referral_taps` | 4072 | QP-34 | reads the newest tap in the seven-day booking window with a deterministic tie breaker |

| table | `discovery_osm_catalog` | `discovery_osm_catalog` | 4466 | QP-36 | at most 4,096 map tiles, up to five read by primary key |
| index | `discovery_osm_catalog_age` | `discovery_osm_catalog` | 4466 | QP-36 | expiry, and the removal of everything beyond the newest 4,096, in the order of the index |
| table | `discovery_menu_visits` | `discovery_menu_visits` | 4265 | QP-31 | One current reviewed entry per source kind and item. The source revision and scope are rechecked during menu retrieval. |
| index | `discovery_menu_visits_place` | `discovery_menu_visits` | 4265 | QP-31 | Looks up published candidates by place when reviewing an itinerary stop. |
| table | `trail_itinerary_layouts` | `trail_itinerary_layouts` | 4269 | QP-31 | One row per authored layout revision with an ordered list of 2–16 places. |
| table | `trail_itinerary_requests` | `trail_itinerary_requests` | 4269 | QP-31 | One row per submitted group request links layout, trip, party and session. |
| table | `trail_itinerary_quotes` | `trail_itinerary_quotes` | 4269 | QP-31 | One row per route quote revision on a group request. |
| table | `trail_itinerary_versions` | `trail_itinerary_versions` | 4269 | QP-31 | One row per allocation revision on a route quote. |
| table | `trail_itinerary_contributions` | `trail_itinerary_contributions` | 4269 | QP-31 | One personal response per allocation version and participant. |
| table | `trail_itinerary_decisions` | `trail_itinerary_decisions` | 4269 | QP-31 | One immutable decision per participant revision and allocation version. |
| index | `trail_current_layout` | `trail_itinerary_layouts` | 4269 | QP-31 | The partial unique index permits one current layout per Trail. |
| index | `trail_requests_scope` | `trail_itinerary_requests` | 4269 | QP-31 | Finds active requests for a session and layout during retrieval. |
| index | `trail_current_quote` | `trail_itinerary_quotes` | 4269 | QP-31 | The partial unique index permits one current quote per request. |
| index | `trail_current_split` | `trail_itinerary_versions` | 4269 | QP-31 | The partial unique index permits one current allocation revision per quote. |
| table | `trail_fare_bookings` | `trail_fare_bookings` | 4278 | QP-32 | One native booking per issuer and booking identity. The source receipt survives revisions. |
| table | `trail_fare_instructions` | `trail_fare_instructions` | 4278 | QP-32 | One collection authority per native booking and payer. |
| table | `trail_fare_intent_links` | `trail_fare_intent_links` | 4278 | QP-32 | Links each payment instruction to its processor intent. |
| table | `trail_fare_observations` | `trail_fare_observations` | 4278 | QP-32 | Retains distinct observed processor snapshots so redelivery preserves the original amounts. |
| index | `trail_fare_bookings_by_trip` | `trail_fare_bookings` | 4278 | QP-32 | Finds existing native obligations when calculating a trip budget. |
| index | `trail_fare_payer_history` | `trail_fare_instructions` | 4278 | QP-32 | Pages one payer’s trip history by descending creation time and instruction ID. |
| index | `trail_fare_single_intent` | `trail_fare_intent_links` | 4278 | QP-32 | Prevents one processor and recipient intent from being attached to multiple instructions. |
| index | `trail_fare_bookings_quote_id_line_index_key` | `trail_fare_bookings` | 4278 | QP-32 | Enforces one native booking for a particular quote line. |
| index | `trail_fare_instructions_issuer_booking_payer_key` | `trail_fare_instructions` | 4278 | QP-32 | Prevents repeated registration of the same native booking for the same payer. |
| table | `trail_party_funding` | `trail_party_funding` | 4281 | QP-32 | One group reservation share per trip, allocation revision, generation and payer. |
| table | `trail_party_funding_releases` | `trail_party_funding_releases` | 4281 | QP-32 | Records each release of a previously reserved share. |
| index | `trail_party_funding_payer` | `trail_party_funding` | 4281 | QP-32 | Locates the payer’s existing trip holds in the requested currency. |
| table | `trail_personal_routine_decisions` | `trail_personal_routine_decisions` | 4282 | QP-31 | One private participation decision per trip, person and recurring rule. |
| table | `trail_mixed_recoveries` | `trail_mixed_recoveries` | 4283 | QP-32 | One replacement workflow for a reviewed stop binds the original and both replacement owners. |
| index | `trail_mixed_recoveries_rab_key` | `trail_mixed_recoveries` | 4283 | QP-32 | Each RAB recovery operation can belong to one mixed replacement. |
| index | `trail_mixed_recoveries_roam_key` | `trail_mixed_recoveries` | 4283 | QP-32 | Each Roam recovery operation can belong to one mixed replacement. |
| index | `trail_mixed_recoveries_previous_key` | `trail_mixed_recoveries` | 4283 | QP-32 | A predecessor can have only one successor in the recovery chain. |
| index | `trail_fare_credit_requests_command_key_key` | `trail_fare_credit_requests` | 4285 | QP-32 | Retrying the same command resolves the original fare credit. |
| index | `trail_mixed_recoveries_version_generation_stop_key` | `trail_mixed_recoveries` | 4283 | QP-32 | Serializes replacement registration for one stop in one approved generation. |
| table | `trail_posted_fare_movements` | `trail_posted_fare_movements` | 4284 | QP-32 | One posted movement per instruction and native operation. |
| table | `trail_fare_credit_requests` | `trail_fare_credit_requests` | 4285 | QP-32 | One refund request per instruction and authorized credit. |
| index | `trail_fare_credit_requests_instruction_operation_key` | `trail_fare_credit_requests` | 4285 | QP-32 | Prevents recording one processor refund operation as distinct credits on one instruction. |
| table | `trail_service_observations` | `trail_service_observations` | 4296 | QP-32 | One confirmed service receipt per itinerary version and stop. |
| table | `trail_fare_disputes` | `trail_fare_disputes` | 4320 | QP-32 | Records the processor dispute observations that affect the fare budget. |
| index | `trail_fare_disputes_instruction` | `trail_fare_disputes` | 4320 | QP-32 | Finds the dispute history for one payment instruction. |
| index | `trail_fare_instructions_by_trip` | `trail_fare_instructions` | 4395 | QP-32 | Finds the payments of one trip: other payments for the same activity, and payers to tell once a trip was cancelled. |
| table | `trail_fare_outside_returns` | `trail_fare_outside_returns` | 4395 | QP-32 | Money that an operator returned outside the processor. An entry is corrected, never removed. |
| index | `trail_fare_outside_returns_once` | `trail_fare_outside_returns` | 4395 | QP-32 | Counts the same money once for a case of a payment, and finds what was returned for one payment. |
| table | `trail_retired_replacements` | `trail_retired_replacements` | 4369 | QP-32 | Stores each unsubmitted registration by its original pair ID when Roam permanently retires its consent. |
| index | `trail_retired_replacements_rab_key` | `trail_retired_replacements` | 4369 | QP-32 | Refuses reuse of the fenced Buddy operation during registration. |
| index | `trail_retired_replacements_roam_key` | `trail_retired_replacements` | 4369 | QP-32 | Refuses reuse of the fenced Roam operation during registration. |
| index | `trail_retired_replacements_request` | `trail_retired_replacements` | 4369 | QP-32 | Locates reviews by request, trip and organizer in predecessor and retirement order. |
| index | `rank_events_behavior_observations_idx` | `rank_events` | 4493 | QP-35 | Groups observations by viewer, item and outcome. Excludes impressions and analytics. |
| index | `rank_events_discovery_item_served_idx` | `rank_events` | 4495 | QP-09 | Seeks each requested Discovery item by time, newest first. Includes one entry per Discovery event except analytics. |

## 5. What would turn this red

- A migration that creates a Discovery table or index with no row in §4: `check:discovery-query-paths` fails.
- A plan here that production contradicts. Running `docs/discovery/query-paths-explain.sql` shows only the harness. The production check is an `EXPLAIN` (no `ANALYZE`) of QP-03, QP-07, QP-08, QP-11 and QP-19 by an operator with read access, with the result recorded here beside the harness plan.
