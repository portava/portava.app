# PERF-000 — baseline inventory, 2026-12-26

What can be measured for each journey today, what has been, and what stands
between the two. Read at `d29bc5e742` (the release-candidate line,
`1f98dfd5fc`, plus the two program commits).

**No journey has a physical-device, release-build latency on record.** The only
filled numbers are server-side or simulator-side, and none of them is a
production figure. The rows below say which class each number belongs to; a
number from one class is not evidence for another.

## 1. Which commit this is

| Line | Commit | Note |
|---|---|---|
| GitHub `main` | `9cb623a50e` | Exactly the commit the kit reviewed. Nothing has landed on it since. |
| `origin/claude/rumazi-release-candidate` | `1f98dfd5fc` | 2,782 commits ahead of `main`; 5,921 files differ. This is the code that ships. |
| `codex/beta-verified-release-20261226` | `191ab4509f` | Diverged from the release candidate: 3 commits only here, 146 only there. Not used. |

The program works on the release-candidate line. The kit's findings were
written against `main`, and the Wall files it names have changed since:
`routes/wall.ts` by 579 lines, `ContextThreadService.ts` by 49,
`WallProjectionService.ts` by 5. Each finding was re-read against the current
code before being acted on; `REPOSITORY_FINDINGS.md` line numbers no longer
apply.

## 2. Evidence classes used in this program

| Class | What it is | What it can support |
|---|---|---|
| STRUCTURAL | The real route over loopback HTTP against an in-memory fake database, seeded corpus. Counts calls, reads, writes and serialized round-trip depth. Exact and repeatable. | "This request issues N reads in D sequential steps." Not latency. |
| LOCAL-DB | The real route against a real PostgreSQL + PostgREST on loopback (W146). | Loopback latency and real round-trip counts. Not production latency. |
| SIMULATOR | A Release build on the iOS simulator, fixture backend. | Indications only. Host load moved these timings by 2x in the labs. |
| STAGING | Deployed API and database, test traffic. | **None captured.** |
| DEVICE | Physical phone, installed release build. | **None captured.** |
| PRODUCTION | Real users. | **None exists**: production holds 15 posts and 13 profiles. |

## 3. Per journey

"Generic server" means the two timings every request already gets in a release
build: the pino-http request log (`artifacts/api-server/src/app.ts:113`) and the
`Server-Timing: app;dur=` header (`middlewares/telegraphObservability.ts:199`,
mounted at `app.ts:193`). Both are server time to headers only.

"Device set" means: a physical phone, an installed release-type build, a
signed-in test account, a reachable non-production backend, and either an
external trace tool (Instruments, Perfetto, `adb shell dumpsys gfxinfo`) or new
release-safe timing marks in the app.

| Journey | Timing that survives a release build | Evidence on record | Status | Exact dependency |
|---|---|---|---|---|
| Cold launch | None in the app. Native Sentry is off (`src/lib/jsOnlySentry.ts:37`, `enableNative: false`), so there is no app-start measurement. | SIMULATOR, Release, 2026-12-22 (`rumazi-sim-perf-lab`): launch to home p50 3,878 ms, p95 7,641 ms over 200 launches at host load p50 29.6. SIMULATOR 2026-12-17 (`rumazi-ios-startup-lab`): the signed device build was made and not installed. | **NOT_RUN** (device) | Physical iPhone and Android, signed Release install, Instruments or screen recording. |
| Warm tab open | None. `useScreenTiming` returns early outside `__DEV__` (`src/hooks/useScreenTiming.ts:41`, `:49`), and Discovery, Map, Wall, Compass and Safe Return do not call it at all. | `travel-buddy-standalone/docs/perf-baseline.md`: the seven-screen table is empty. SIMULATOR repeat passes for Discovery and Trip Detail only. | **NOT_RUN** | Device set. A simulator Release run needs no phone but is an indication only. |
| Wall first page | Generic server. | STRUCTURAL, this program, 2026-12-26: see section 4. LOCAL-DB, W146, 2026-09-20/21: p50 388 ms, p95 461 ms, 346 round trips, at a commit 3 months older than this one. Production table in W146 is "(not measured)". Client frame times (W149): table empty. | STRUCTURAL **MEASURED**; LOCAL-DB **NOT_RUN at this commit**; everything else **NOT_RUN** | LOCAL-DB: a local PostgreSQL 17 with the Wall's 23 tables, PostgREST, and an `/auth/v1` shim on `127.0.0.1:4000` (W146 "How to reproduce"). Frames: an owner-named Android phone, a release build, a media host, Perfetto. |
| Discovery search | Server timings in the response (`routes/discovery.ts` `meta.timings`) plus generic server. | A July sample of two requests (~215 ms L2 hit). SIMULATOR 2026-12-22. Input-suggestion protocol rows L1–L8 all NOT RUN. | **NOT_RUN** | Device set; for suggestion latency a deployed API plus `INPUT_ASSIST_BASE_URL` and `INPUT_ASSIST_TOKEN`. |
| Map entry and pan | Generic server. The client modules under `src/features/map/perf/` have no importer outside that folder. | LOCAL-DB, September: `/api/map/projection` p50 33.7 ms, p95 42.7 ms. Device protocol rows M254, M255, M258 all NOT RUN. | **NOT_RUN** | Mid-tier Android, a preview-type build aimed at a seeded non-production project (the committed `preview` profile points at production), `map_projection_enabled`, network shaping, `adb` GPU profiling. |
| Trip open and save | Generic server. | Open: SIMULATOR 2026-12-22/23 (first title p50 227 ms). Save: nothing found. | **NOT_RUN** | Open: device set. Save: a writable non-production backend. |
| Telegraph send | Server acceptance latency, kept in memory per process and read through the admin-only `/telegraph/diagnostics`; generic server. | Nothing found. | **NOT_RUN** | Deployed API plus admin access for server percentiles; two accounts on two devices for delivery. |
| Passport open | Generic server. | Nothing found. | **NOT_RUN** | Device set, or simulator Release plus a fixture that serves Passport data. |
| Compass answer | Generic server, which stops at headers and so says nothing about a streamed answer. No first-token or last-token mark exists. | Saved-place reads only (p50 3.2 → 1.3 ms, local). Nothing for the answer. | **NOT_RUN** | An API with AI provider credentials, an account, and first/last-token marks that do not exist yet. |
| Location / Safe Return | Generic server. | Nothing found. | **NOT_RUN** | Device set, location permission, a non-production backend; background behaviour needs a physical phone. |

One structural gap sits behind every client row: **a release build records no
per-screen timing at all.** The app's Sentry tracing would sample at 10% where
a DSN is set, but the redaction in `src/lib/crashInputPrivacy.ts:51` renames
every transaction to `'app'`, so no event can be attributed to a screen. Adding
release-safe marks is a product change with privacy review of its own and is
not attempted here.

## 4. The measured baseline: Wall first page, STRUCTURAL

`GET /api/wall?mode=for_you`, 20 items, seeded 150-post corpus, every post
placed, the production flag set (context threads and Compass handoff on).
Command, from `artifacts/api-server`:

```sh
WALL_BENCH_LEDGER=<file> node --import tsx/esm --test src/test/wallPerformance.test.ts
```

Three runs produced byte-identical ledgers
(`wall-structural.baseline.ledger.run2..4.json`).

| Quantity | Value |
|---|---|
| Serialized round-trip depth, flag cache warm | **47** |
| of which: viewer context, preferences, intent | 7 |
| of which: candidate load | 6 |
| of which: supplementary families, gates, ranking | 14 |
| of which: context threads, one round per item | **20** |
| Depth with the context-thread stage off | 27 |
| Depth by page size 5 / 20 / 40 | 32 / 47 / 67 |
| Database calls, flag cache warm | 272 = 122 reads + 150 writes |
| Database calls, flags uncached | 353 = 203 reads + 150 writes |
| Per-item call slope | 7.3 |
| Calls issued after the response | 0 |

**The largest measured bottleneck is the context-thread stage: 20 of the 47
sequential steps, growing by one per item**, where the rest of the request is
flat in page size. Of those 20 rounds, 12 gather for items whose window is
already full and which therefore cannot carry a thread whatever is read. That
is PERF-001.

The 150 writes are one `rank_events` row per scored candidate, all issued in a
single round, so they cost one step of depth and 150 calls of load. That is the
PERF-004 lead; it is a load question, not a latency one, at this depth.

A separate finding: eight first pages started together on an empty flag cache
issued 160 flag reads, 20 each, with no sharing between them. That is the
PERF-005 lead.

## 5. What production looks like today (read-only aggregate counts, no rows)

| Fact | Value |
|---|---|
| Published public posts | 15, one of them with a place |
| Profiles | 13 |
| `rank_events` rows | 262,671 |
| `wall_enabled`, `wall_context_threads_enabled`, `wall_compass_handoff_enabled` | all true |
| Same context-thread flag on the beta project | false |

So there is no production latency cohort, and the Wall's per-item cost is not
visible in production yet: it appears when pages fill with placed posts. The
structural corpus models that launch-scale page. Nothing here is a claim about
what a user experiences today.

## 6. Repository checks at the baseline

All six passed before any change (`baseline.check_*.txt`): `check:doc-citations`,
`check:citation-targets` (116 of 116), `check:citation-symbols`,
`check:test-registration`, `check:test-runner-flags`, `check:census-integrity`.

One pre-existing, environment-specific failure is recorded so that it is not
later mistaken for a regression: `src/test/mediaImageVariantsBuild.test.ts`
fails 3 of 3 in any worktree nested under the main checkout, because esbuild
reads the parent checkout's `tsconfig.json`, which extends a package that is not
installed there. It fails identically with and without the program's changes.
It runs in the api-server `pretest` step, so `pnpm test` stops before the main
list in such a worktree; the main list has to be run directly.
