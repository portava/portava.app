# Trips / Core / Roam recovery qualification harness (test-only)

Lab-only. Synthetic people. Disposable PostgreSQL. No hosted service or provider is contacted (`guard.mjs` refuses every non-loopback connection, DNS lookup and fetch). Ranking stays in shadow, live RAB rescue stays off, and release gates stay open. Codex owns integration; nothing here is wired into CI.

## Layout (the lab directory)

```
<lab>/src                  git archive of 6fe9fddd24013691a6549e64cf0db6937b090258 (pnpm install --offline)
<lab>/bin/postgrest        PostgREST 16.6 (local binary)
<lab>/pg/data              disposable PostgreSQL 17 cluster, 127.0.0.1:57461
<lab>/work/frozen-6fe9fdd.tar         the archive, sha256 8bf1bec5…0225
<lab>/work/harness/        this harness (manifests, orchestrator, worker, API process, checker)
<lab>/work/minimal/        smallest runnable failing cases B1 and B2
<lab>/work/negative-control/remove_dispatch_fence.sql   fault injected only into a throwaway template
<lab>/work/proposed-repair/ proposed repairs 01 and 02 (separate deliverable)
<lab>/evidence/<stamp>/    output of one replay
```

## Replay

```
bash <lab>/work/harness/run.sh
```

The script:

1. Verifies the archive hash, regenerates the four manifests and compares them with the hashes recorded before the runs.
2. Checks that it is talking to the lab cluster, then rebuilds the migrated template if it is missing.
3. Builds the lab-only templates `tcr_tpl_r1` (repair 01), `tcr_tpl_r12` (repairs 01+02) and `tcr_tpl_fault` (01+02 with the dispatch fence removed).
4. Runs the phases:
   - minimal cases;
   - BEFORE: frozen chain, every scenario;
   - AFTER-1: repair 01 only, happy path;
   - AFTER: repairs 01+02, mixed matrix;
   - negative controls.
5. Writes `SHA256SUMS`.

Exit codes:

- 0: every primary check passed.
- 1: assertion failures, or blocked or unexercised scenarios. This is the expected exit on the frozen revision.
- 3: a negative control was not rejected.
- 4: setup problem.

Individual pieces:

```
HARNESS_TEMPLATE=<template> node harness.mjs <outdir> [scenario ...]
node check.mjs <manifest.json> <outdir> [--report file] [--only H1,K2]
node negative.mjs <manifest.json> <outdir> <scenario> <negdir>
node barriers.mjs <manifest.json> <report.json> <out-prefix>   # expected beside observed, per barrier
```

## What runs for real, and what is seeded

These run unmodified:

- **Trips review**: `publish_discovery_menu_visit`, `publish_trail_layout`, `publish_event_menu`, `trail_itinerary_binding`, `open_trail_itinerary`, `publish_trail_fares` (the measured-fare producer boundary) and `trail_review_action`. Share, approve and withdraw go through the mounted route `POST /trips/:trip/plan/whole-trails/:request/responses`. Membership loss goes through the mounted `DELETE` members route.
- **Core**: `trail_enqueue_mixed` through `POST /trips/roam/:link/dispatch`, and `runMixedRecovery` then `runRoamCoordinator` in separate worker processes.
- **Roam**: publication, proposal, consent, request, host decision and withdrawal, all through the mounted routes.
- **RAB**: reconcile through `POST /rent-a-buddy/coordination/:booking`.

Seeded, and only as setup facts:

- auth users and profiles, the trip and its memberships;
- places, route plan and stops, trail, plan items and posts;
- the Roam coordinator grant;
- the Roam and places feature flags the routes need (`roam_activity_enabled`, `roam_assisted_offers_enabled`, `roam_public_live_plans_enabled`, `shared_moments_enabled`, `external_places_enabled`, `live_places_enabled`, `place_days_enabled`).

Live RAB rescue is not enabled, and `EVENT_MENU_RANKING_MODE=shadow` is set. Payment provider and Stripe settings are empty. The one external prior confirmation is a Buddy booking with its RAB owner operation, inserted in one labelled transaction with triggers bypassed at the existing RAB boundary. It proves lookup and preservation only.

No protected function is replaced: `identities.jsonl` records the digests of `trail_reviewed_job`, `trail_mixed_native`, the permit, admission and calendar functions, before and after every scenario. Barriers exist only in the worker's transport wrapper (pause before a call, hold after a reply) and as advisory-lock holders. Clock advances are labelled, and only make the 30 s lease due.

## Manifests

- `manifest.json` (v1) and `manifest-independent.json` (ind-1) were written and hashed before any application output was observed. Their `.sha256` files carry the timestamps.
- Amendments `manifest-amendment-1.mjs` (v1.1) and `manifest-independent-amendment-1.mjs` (ind-1.1) were written after the first run. Each verifies the hash of the manifest it amends and records every change with its reason. Results are reported under both versions.
