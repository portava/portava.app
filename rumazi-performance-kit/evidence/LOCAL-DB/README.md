# LOCAL-DB evidence: the Wall first page against a real PostgreSQL

Evidence class: **LOCAL-DB**. A real PostgreSQL and a real PostgREST, on this
machine's loopback, driven by the repository's own harness
(`artifacts/api-server/src/test/wallFirstPageLiveDb.test.ts`, "W146").

This is not staging, not a device and not production. It shows that the
counted savings are real HTTP requests against a real schema, and it gives a
latency comparison that holds for this stack. It says nothing about a phone on
a mobile network, and the size of the latency effect depends on things that
differ in production (see "What this does not show").

## Result

Twelve rounds. In each round every version present ran once: 5 warm-up
requests, then 20 measured requests of `GET /wall?mode=for_you`, first page,
against a 150-post fixture. The order of the versions was rotated each round.
PERF-004 did not exist for rounds 1–6, so it has rounds 7–12 only.

The four versions over the six rounds they all ran in (7–12):

| Version | Commit | HTTP requests to the database per page | `rank_events` rows one page lands | p50 ms | p95 ms | min–max ms | Samples |
|---|---|---:|---:|---:|---:|---|---:|
| Baseline | `9db5b67b7f` | 275 | 150 | 194.2 | 248.6 | 130.0–271.2 | 120 |
| + PERF-001 | `1fd01879ec` | 227 | 150 | 166.3 | 260.9 | 115.2–390.7 | 120 |
| + PERF-003 | `df55ccd590` | 227 | 150 | 158.8 | 206.4 | 110.7–262.8 | 120 |
| + PERF-004 | `c6f3ffa929` | 79 | 150 | 76.3 | 91.3 | 60.7–133.7 | 120 |

Every round of every version: 16 of 16 harness cases pass, including the case
that the page's ranking analytics land in the real schema under the `wall`
label and that `explore` is still refused.

All rounds each version ran:

| Version | Rounds | Samples | Pooled p50 ms | Pooled p95 ms | p50 of each round, ms |
|---|---:|---:|---:|---:|---|
| Baseline | 12 | 240 | 206.1 | 372.0 | 121.9 148.2 147.7 330.5 350.8 281.4 187.8 232.0 187.3 205.1 187.4 176.6 |
| + PERF-001 | 12 | 240 | 165.3 | 271.3 | 178.7 136.3 145.5 120.2 270.4 180.5 229.1 176.3 170.5 157.1 153.5 157.7 |
| + PERF-003 | 12 | 240 | 160.3 | 322.7 | 119.7 139.9 114.5 315.4 260.4 175.4 161.8 168.2 182.4 151.6 121.7 160.8 |
| + PERF-004 | 6 | 120 | 76.3 | 91.3 | 81.7 76.2 68.4 74.1 76.2 79.8 |

### Comparisons

Ratio = candidate ÷ baseline of the pooled samples, over the rounds both ran
in. The interval is the 2.5th to 97.5th percentile of 10,000 resamples **of
rounds**, keeping the versions of a round together (seed 20261226). The 20
requests of one run share that minute's machine load, so they are not 20
independent draws and are not resampled individually. A reduction is called
resolved only when the whole interval is below 1.

| Comparison | Rounds | Candidate faster at p50 | p50 ratio | p95 ratio | Mean ratio | p50 verdict |
|---|---:|---|---|---|---|---|
| Baseline → PERF-001 | 12 | 10 of 12 | 0.80 [0.65, 0.98] | 0.73 [0.60, 0.98] | 0.80 [0.66, 0.97] | reduction resolved |
| PERF-001 → PERF-003 | 12 | 8 of 12 | 0.97 [0.85, 1.14] | 1.19 [0.78, 1.71] | 1.00 [0.84, 1.26] | not resolved |
| PERF-003 → PERF-004 | 6 | 6 of 6 | 0.48 [0.44, 0.56] | 0.44 [0.43, 0.50] | 0.49 [0.45, 0.54] | reduction resolved |
| Baseline → PERF-001+003 | 12 | 12 of 12 | 0.78 [0.70, 0.90] | 0.87 [0.63, 1.03] | 0.81 [0.73, 0.89] | reduction resolved |
| Baseline → all three | 6 | 6 of 6 | 0.39 [0.35, 0.43] | 0.37 [0.34, 0.43] | 0.39 [0.36, 0.43] | reduction resolved |

Read plainly:

- **PERF-001** (skip gathering for a saturated window): 48 fewer requests a
  page; p50 about a fifth lower. Resolved under the stated rule but borderline:
  the interval reaches 0.98, and dropping any one of 7 of the 12 rounds makes
  it span 1.
- **PERF-003** (issue the viewer's opening reads together): the same number of
  requests, four fewer serial steps. **No latency change is demonstrated
  here.** The interval spans 1. On loopback a round trip is well under a
  millisecond of network, so removing four of them is below this harness's
  noise. Its case rests on the structural depth count, not on this table.
- **PERF-004** (batch the scored-candidate rows): 148 fewer requests a page,
  the same number of rows landed (150; that they are the same rows is shown
  only by the structural test). In rounds 7-12 the pooled p50 was 0.48 of
  PERF-003's [0.44, 0.56]. **Two later reviewer rounds, on a slower host with a
  database sampler running, gave 0.85 and 1.02.** Over all eight the ratio is
  0.47 [0.44, 0.83]. A reduction is supported on this stack; its size is not
  stable.

## What this does not show

1. **Network.** Everything is on loopback. A real round trip costs
   milliseconds to tens of milliseconds, which would make serial depth
   (PERF-003) matter more and CPU matter less than here.
2. **The size of PERF-004's effect.** A likely contributor is contention:
   unbatched inserts briefly fill most of the 30-connection pool while reads
   remain (a reviewer's sampler saw 29-30 in use without batching, 7-9 with).
   Queueing itself was not measured, and per-request CPU was not separated.
   Neither the direction nor the size was tested in production.
3. **A production-sized catalogue.** The fixture fills the 150-candidate
   window. Production holds 15 posts today
   (`../PERF-004/production-rank-events.md`), where PERF-001 and PERF-004 save
   little or nothing.
4. **A quiet machine.** The host was shared with other work throughout
   (1-minute load 10–43 on 14 cores at the start of runs). That is why
   versions were interleaved and why intervals are by round.
5. **The kit's acceptance comparison.** `tools/compare_runs.py` asks for a
   release build and at least 200 independent observations per metric with
   full provenance. These runs are a blocked design on a test harness, so that
   tool was **NOT_RUN** on them and no verdict from it is claimed.
6. **Two schema objects.** Migrations `3982_media_visual_index.sql` (needs
   pgvector) and `4026_intelligence_system_monitor.sql` (needs pg_cron) did not
   apply on this PostgreSQL. Neither is read by the Wall first page.
7. **Auth.** `/auth/v1` is a stub that names the fixture viewer; sign-in cost
   is not measured.

## The measurement variant

`stack/run-w146-samples.sh` runs a temporary copy of the committed harness
with three added lines and deletes the copy afterwards:

- it opts the harness's client into the flag-row cache, as the production
  service client is (`lib/supabase.ts`, `markHotPathCacheableClient`). The
  committed harness does not, and so issues about 117 flag reads a page that a
  warm server process would not;
- it prints the 20 raw samples;
- it counts `rank_events` rows for the viewer before and after one page
  (exact count), to show the rows landed are unchanged.

It also waits 1.5 s before that count, so earlier pages' writes have landed.

Nothing else differs from the committed file, and the same variant ran for
every version.

`earlier-summary-runs/` holds the first 18 runs (three per version, harness as
committed and with the flag cache on), which kept only the harness's summary
line. They are superseded by `raw/` and are kept because the PERF-001 card
quoted them.

## How it was stood up

- PostgreSQL 17.11 (Homebrew), a throwaway cluster on port 54417, built by the
  repository's `artifacts/api-server/scripts/local-db/up.sh` (run with
  `LC_ALL=C`), then `stack/continue-chain.sh` to carry the migration replay
  past the file that needs pg_cron. 816 public tables.
- `service_role` was granted `USAGE` on schema `auth` and `SELECT, INSERT,
  DELETE` on `auth.users`, which the harness documents as its requirement.
- PostgREST 16.6 on 127.0.0.1:3999 (`stack/postgrest.conf`; the secret was
  generated for this database and is not kept).
- `stack/proxy.mjs` on 127.0.0.1:4000: `/auth/v1/*` stub, `/rest/v1/*` to
  PostgREST.
- The harness creates its fixture and deletes it; the database held no rows
  in `posts`, `rank_events` or `auth.users` before and after.

## Files

- `raw/w146.samples.<version>.round<n>.txt` — header (commit, time, load), the
  harness's summary, the 20 samples, the rows-landed count (rounds 7–12), and
  the pass/fail tally.
- `analysis.json` — everything in the tables above, from `stack/analyze_w146.py`.
- `stack/` — the scripts and configuration used.

Reproduce the analysis:

```bash
python3 rumazi-performance-kit/evidence/LOCAL-DB/stack/analyze_w146.py rumazi-performance-kit/evidence/LOCAL-DB/raw
```

---

# Second series — PERF-005, PERF-002 A, and a condition with network delay

Protocol, committed before any sample of it was taken:

- Versions: `perf-000-baseline`, PERF-004, PERF-005, PERF-002 A. Each contains the ones before it.
- Conditions: `loopback` (as above) and `delay10`: the proxy holds every database answer for 10 ms. The delay is a **stand-in for a network round trip, chosen, not measured**. Production's round trip is unknown.
- Eight rounds; both conditions and all versions in every round; order rotated. 20 measured requests a run.
- Same estimator as the first series: ratio of pooled p50 (and p95), 95% interval by resampling rounds. A latency change is claimed for a pair and condition only if its p50 interval lies wholly below 1.
- Primary pairs: PERF-004 → PERF-005 and PERF-005 → PERF-002 A in each condition. Baseline → PERF-002 A is the cumulative figure. A run that fails its harness cases is reported, not dropped.

## Results of the second series

All 64 runs passed 16 of 16 harness cases; every page landed 150 `rank_events` rows. 160 samples per version and condition.

| Condition | Version | DB requests per page | p50 ms | p95 ms |
|---|---|---|---|---|
| loopback | Original | 275 | 116.1 | 187.1 |
| loopback | PERF-001+003+004 (integrated) | 79 | 53.5 | 63.3 |
| loopback | + PERF-005 (held) | 79 | 52.0 | 60.3 |
| loopback | + PERF-002 A (held) | 79 | 47.0 | 57.4 |
| delay10 | Original | 275 | 732.7 | 818.6 |
| delay10 | PERF-001+003+004 (integrated) | 79 | 486.8 | 525.0 |
| delay10 | + PERF-005 (held) | 79 | 476.7 | 515.9 |
| delay10 | + PERF-002 A (held) | 79 | 396.3 | 449.8 |

| Condition | Pair | Rounds faster | p50 ratio [95%] | p95 ratio [95%] | p50 verdict |
|---|---|---|---|---|---|
| loopback | PERF-001+003+004 (integrated) → + PERF-005 (held) | 6/8 | 0.97 [0.93, 1.02] | 0.95 [0.90, 1.00] | not resolved |
| loopback | + PERF-005 (held) → + PERF-002 A (held) | 8/8 | 0.90 [0.87, 0.95] | 0.95 [0.90, 1.07] | lower |
| loopback | PERF-001+003+004 (integrated) → + PERF-002 A (held) | 7/8 | 0.88 [0.84, 0.93] | 0.91 [0.82, 1.04] | lower |
| loopback | Original → PERF-001+003+004 (integrated) | 8/8 | 0.46 [0.42, 0.49] | 0.34 [0.28, 0.45] | lower |
| loopback | Original → + PERF-002 A (held) | 8/8 | 0.41 [0.38, 0.42] | 0.31 [0.28, 0.39] | lower |
| delay10 | PERF-001+003+004 (integrated) → + PERF-005 (held) | 6/8 | 0.98 [0.92, 1.01] | 0.98 [0.93, 1.01] | not resolved |
| delay10 | + PERF-005 (held) → + PERF-002 A (held) | 8/8 | 0.83 [0.81, 0.92] | 0.87 [0.85, 0.88] | lower |
| delay10 | PERF-001+003+004 (integrated) → + PERF-002 A (held) | 8/8 | 0.81 [0.79, 0.86] | 0.86 [0.80, 0.89] | lower |
| delay10 | Original → PERF-001+003+004 (integrated) | 8/8 | 0.66 [0.61, 0.70] | 0.64 [0.59, 0.68] | lower |
| delay10 | Original → + PERF-002 A (held) | 8/8 | 0.54 [0.52, 0.58] | 0.55 [0.51, 0.59] | lower |

Reading it:

- **The integrated changes are resolved in both conditions.** Original → PERF-004 was not named a primary pair in the protocol; it is reported because it is what was integrated. It agrees with the first series.
- **PERF-005 makes one page no faster.** None was expected: it helps pages that miss together, which this harness does not do.
- **PERF-002 A is faster in both.** Fewer rounds matter more when each round costs a round trip.
- With a delay the relative gain is smaller. The likely reason, not tested: the 150 single writes were issued side by side, so batching them saves work and connections but little waiting.
- Eight rounds, one machine shared with other work, one user at a time. Not production latency, not load.

Reproduce: `second-series/series.sh`, then `python3 second-series/analyze.py second-series/raw`. `run-samples.sh` names the first session's scratch directory for its throwaway local token; point it at your own.

---

# Third series — everything accepted, together

Protocol, committed before any sample of it was taken. Versions: `perf-000-baseline`, PERF-004 (integrated before the owner's acceptance), and the program branch with PERF-005, PERF-002 A and PERF-006 merged. Eight interleaved rounds, both conditions, order rotated, same runner and estimator. Primary pairs: baseline → now, and PERF-004 → now.

## Results of the third series

All 48 runs passed 16 of 16. 160 samples per version and condition.

| Condition | Version | p50 ms | p95 ms |
|---|---|---|---|
| loopback | Original | 106.4 | 121.1 |
| loopback | PERF-001+003+004 | 51.1 | 80.0 |
| loopback | All accepted changes | 41.9 | 49.1 |
| delay10 | Original | 739.6 | 771.6 |
| delay10 | PERF-001+003+004 | 506.8 | 524.5 |
| delay10 | All accepted changes | 381.8 | 400.3 |

| Condition | Pair | Rounds faster | p50 ratio [95%] | p95 ratio [95%] |
|---|---|---|---|---|
| loopback | Original → all | 8/8 | 0.39 [0.37, 0.41] | 0.41 [0.38, 0.42] |
| loopback | PERF-001+003+004 → all | 8/8 | 0.82 [0.77, 0.88] | 0.61 [0.55, 0.87] |
| delay10 | Original → all | 8/8 | 0.52 [0.50, 0.54] | 0.52 [0.50, 0.53] |
| delay10 | PERF-001+003+004 → all | 8/8 | 0.75 [0.74, 0.77] | 0.76 [0.75, 0.77] |

Same limits as before: one shared machine, one user at a time, a chosen delay. Not production, not load.
