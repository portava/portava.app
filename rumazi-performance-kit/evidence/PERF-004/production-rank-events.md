# What production's `rank_events` table holds, by surface and event

Evidence class: PRODUCTION, aggregate counts only. One read-only `GROUP BY` on
2026-12-26; no row contents were read. This is a census of what has been
written, not a measurement of speed.

```sql
select surface, coalesce(event_type, '(null)') as event_type, outcome, count(*)
from public.rank_events group by 1, 2, 3 order by 4 desc;
```

| Surface | Event | Outcome | Rows | Last written |
|---|---|---|---:|---|
| pulse | (none) | impression | 55,979 | 2026-11-22 |
| pulse | ranking_item_scored | analytics | 47,393 | 2026-11-22 |
| pulse | ranking_item_eligible (retired) | analytics | 45,688 | 2026-08-27 |
| pulse | ranking_item_selected | analytics | 41,347 | 2026-11-22 |
| discovery | ranking_item_selected | analytics | 16,415 | 2026-12-19 |
| compass | ranking_item_scored | analytics | 11,380 | 2026-11-14 |
| compass | ranking_item_eligible (retired) | analytics | 11,264 | 2026-08-21 |
| pulse | ranking_diversity_reordered | analytics | 8,683 | 2026-11-22 |
| pulse | ranking_item_exploration_selected | analytics | 6,046 | 2026-11-22 |
| discovery | (none) | impression | 5,643 | 2026-12-19 |
| events | (none) | impression | 5,215 | 2026-11-10 |
| discovery | ranking_item_exploration_selected | analytics | 2,557 | 2026-12-19 |
| compass | (none) | impression | 1,743 | 2026-12-19 |
| pulse | ranking_activity_boost_applied | analytics | 1,191 | 2026-11-22 |
| pulse | ranking_fatigue_penalty_applied | analytics | 948 | 2026-11-16 |
| live_pulse | live_pulse_serve | impression | 890 | 2026-11-12 |
| **wall** | **ranking_item_scored** | analytics | **21** | 2026-11-14 |
| wall | ranking_activity_boost_applied | analytics | 17 | 2026-11-14 |
| wall | ranking_fatigue_penalty_applied | analytics | 13 | 2026-11-14 |

Smaller groups (under 100 rows each) are left out except the Wall's.

## What this says about PERF-004

1. **The Wall's scored-candidate rows are 21 of about 262,700.** PERF-004
   batches exactly those rows, so in production today it changes almost
   nothing. The catalogue there is small (15 posts; the other content
   families the pool draws on were not counted), so a page has few candidates
   to record, and once deployed they would travel in one statement where each had its own.
2. **The 150 → 2 figure is for a full candidate window.** The route fetches up
   to 150 candidates; the benchmark corpus and the local real-database fixture
   both fill that window. The saving is `pool − ceil(pool / 128)` statements a
   page, so it grows with the catalogue and is near zero on an empty one.
3. **One other caller still writes a row per candidate in its own request.**
   On this code line the ranker has three callers. Discovery turns the
   per-candidate rows off (`lib/discoveryPde.ts:711`). The Wall now batches
   them. The Compass feed builder (`compass/CompassFeedBuilder.ts:537`) asks
   for neither, and production holds 11,380 Compass scored rows. That is a
   possible next candidate; its cost per page is unmeasured; it is outside this
   experiment's scope and was not changed.
4. **Pulse's rows are history, not a current target.** Pulse accounts for the
   largest groups above, but nothing on this code line ranks the `pulse`
   surface through this ranker any more, and its last row is dated 2026-11-22.

Whether the production API is running a build that includes the `wall`
analytics label at all was not established here; the last `wall` row is dated
2026-11-14.
