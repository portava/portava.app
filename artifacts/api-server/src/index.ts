import { startOutcomeRetention } from './lib/telegraphOutcomeRetention.js';
import { startForwardMediaSweep } from './lib/telegraphForwardMediaSweep.js'; import { startVoiceUploadSweep } from './lib/voiceUploadSweep.js'; import { startTrailFareReleaseSweep } from './lib/trailFareReleaseSweep.js'; import { startReturningAccountsSweep } from './lib/returningAccountsSweep.js';
import { startMapNavigationRetentionScheduler } from './lib/mapNavigationRetentionScheduler.js';
import { startTripNearbyRetentionScheduler } from './lib/tripNearbyRetention.js';
// Sentry must be the very first import so it can instrument the process before
// any other module loads.  The module is a no-op when SENTRY_DSN is not set.
import { Sentry } from "./lib/sentry.js"; import "./lib/deploymentEnvironmentGuard.js"; // BEFORE ./app: a PORTAVA_DEPLOYMENT_ENV=beta process exits 1 unless SUPABASE_URL is portava-beta's (lib/deploymentEnvironment.ts)

import app from "./app";
import { logger } from "./lib/logger";
import { startDailyBriefCleanup, queryCleanupHealth } from "./lib/dailyBriefCleanup"; import { startSchedulerHeartbeat } from "./lib/schedulerHeartbeat.js"; // one durable job_health beat a minute: a stop of every scheduler at once is measured at the next boot (on this line so no cited line moves)
import { startSuggestionSeenCleanup } from "./lib/suggestionSeenCleanup";
import { startWeatherCacheCleanup } from "./lib/weatherCacheCleanup";
import { startDiscoveryCacheCleanup } from "./lib/discoveryCacheCleanup";
import { initTelegraphBroadcast } from "./lib/telegraphBroadcast";
import { startSafeReturnScheduler } from "./lib/safeReturnScheduler"; import { startSafetySignalRedriveScheduler } from "./lib/safetySignalRedriveScheduler.js"; // Fable pass 3 §1.1: the durable re-drive of a help request (on this line so no cited line moves)
import { startDelayedPostPublisher } from "./lib/delayedPostPublisher";
import { startCompassAbuseScanScheduler } from "./lib/compassAbuseScanScheduler";
import { startCompassSenseScheduler } from "./lib/compassSenseScheduler"; import { startCompassNoticeScheduler } from "./lib/compassNoticeScheduler.js";
import { startDiscoveryCacheWarmer } from "./lib/discoveryWarmup";
import { startPushRetryWorker, queryPushRetryHealth } from "./lib/pushRetryWorker";
import { startZombieTokenSweeper } from "./lib/zombieTokenSweeper";
import { startEventWaitlistSweeper } from "./lib/eventWaitlistSweeper";
import { startEventLifecycleScheduler } from "./lib/eventLifecycle.js";
import { startCallSweepScheduler } from "./lib/callSweepScheduler";
import { startIntelligenceGraphScheduler } from "./lib/intelligenceGraphScheduler";
import { startIntelCoverageScheduler } from "./lib/intelCoverageScheduler";
import { startInviteSlotReconciler } from "./lib/inviteSlotReconciler";
import { startInviteSlotSweeper } from "./lib/inviteSlotSweeper";
import { getServiceClient } from "./lib/supabase";
import { initCityTimezonePersistence } from "./compass/CompassGraphEngine.js";
import { assertRequiredEnv } from "./lib/envValidation";
import { startWorkerLoop, queryStampWorkerHealth, startHealthMonitorLoop } from "./lib/stamps/generationWorker";
import { startVisualGenerationWorker } from "./lib/visuals/generationWorker";
import { startHiggsfieldGenerationWorker } from "./lib/media/generation/worker.js";
import { startFxRefreshLoop } from "./lib/fxRefreshScheduler"; import "./lib/paymentsStartupLog.js"; // payments/identity provider mode: one startup line, booleans only (lib/paymentsMode.ts)
import { startXXCatalogSweeper } from "./lib/stamps/xxCatalogRepair";
import { startCorrectionSweep } from "./lib/stamps/countryGeocoder";
import { runSchemaDriftCheck } from "./lib/schemaDriftCheck";
import { startCreatorActivityScoreScheduler } from "./lib/creatorActivityScoreScheduler"; import { startPlaceCooccurrenceRebuildScheduler } from "./lib/discoveryPlaceCooccurrence.js"; /* census-discovery §95 (DV-72): hourly, one flag read until discovery_place_cooccurrence_enabled (3496, FALSE) */ import { startCreatorAttributionScheduler } from "./lib/creatorAttributionScheduler"; import { startDiscoveryTrendRebuildScheduler } from "./lib/discoveryTrendRebuildScheduler.js"; // census-discovery §52 (DV-56); §84 (DC-07)
import { startRankingFatigueSweeper } from "./lib/rankingFatigueSweeper";
import { startTrustMaintenanceScheduler } from "./lib/trustMaintenanceScheduler";
import { startBuddyRequestSweeper } from "./lib/rentBuddyRequestSweeper"; import { startEndingNoticeScheduler } from "./lib/rentBuddyEndingNotices";
import { startNotificationMaintenanceScheduler } from "./lib/notificationMaintenanceScheduler.js";
import { startPostPlaceBackfillWorker } from "./lib/places/postPlaceBackfillWorker";
import { startMediaDedupWorker } from "./lib/media/mediaDedupWorker.js"; import { startMediaProcessingWorker } from "./lib/media/mediaProcessingWorker.js"; import { startPendingUploadSweepScheduler } from "./lib/media/pendingUploadSweepScheduler.js"; import { startMessageMediaPartsSweepScheduler } from "./lib/messageMediaPartsSweep.js"; // census-telegraph T223 (3656)
import { startPlaceCollectionsWorker } from "./lib/places/placeCollectionsWorker.js";
import { startCompassSearchDecayFlushScheduler } from "./lib/compassSearchDecayFlushScheduler.js";
import { startStoryRetentionScheduler } from "./lib/storyRetentionScheduler.js"; import { startDiscoveryServeLogRetentionScheduler } from "./lib/discoveryServeLogRetentionScheduler.js"; import { startRankingDebugSamplePurgeScheduler } from "./lib/rankingDebugSamplePurgeScheduler.js"; // census-discovery §120; §133 (DV-52) the flag-gated debug-sample purge
import { startLocationSnapshotPurgeScheduler } from "./lib/locationSnapshotPurgeScheduler.js";
import { startIntelRetentionScheduler } from "./lib/intelRetentionScheduler.js";
import { startSensingRetentionScheduler } from "./lib/sensingRetentionScheduler.js";
import { startSensingPublicationScheduler } from "./lib/sensingPublicationScheduler.js";
import { startLayoverCrewExpiryScheduler } from "./lib/layoverCrewExpiryScheduler.js"; import { startLayoverExternalEventScheduler } from "./lib/layoverExternalEventScheduler.js"; import { startLayoverAuditRetentionScheduler } from "./lib/layoverAuditRetentionScheduler.js"; import { startLayoverPresenceExpiryScheduler } from "./lib/layoverPresenceExpiryScheduler.js"; import { startLayoverMetricsScheduler } from "./lib/layoverMetricsScheduler.js"; import { startLayoverReturnReminderScheduler } from "./lib/layoverReturnReminderScheduler.js"; // OD-MAP-4 on layover_events (census-layover L163); census L196 presence half (3900); census-layover L208-L217 operational metrics (on this line so index.ts keeps its length)
import { startIntelProjectionScheduler } from "./lib/intelProjectionScheduler.js";
import { startTelegraphLifecycleScheduler } from "./server/telegraph/lifecycleScheduler.js";
import { startIntelPromotionScheduler } from "./lib/intelPromotionScheduler.js";
import { startIntelPatternScheduler } from "./lib/intelPatternScheduler.js";
import { startIntelCalibrationScheduler } from "./lib/intelCalibrationScheduler.js";
import { startIntelRewardScheduler } from "./lib/intelRewardScheduler.js";
import { startIntelAttributionScheduler } from "./lib/intelAttributionScheduler.js";
import { registerScopedTrustApplier } from "./lib/intelScopedTrustApply.js";
import { startMemoryProjectionScheduler } from "./lib/memoryProjectionScheduler.js"; import { startMemoryDeletionRedriveScheduler } from "./lib/memoryDeletionRedriveScheduler.js"; // one line: this file is cited by line
import { startMemoryOutboxScheduler } from "./services/memoryProjections/outboxDrainRunner.js"; import { startHighlightExpiryEventScheduler } from "./lib/highlightExpiryEventScheduler.js"; import { startTelegraphOutboxDrainScheduler } from "./lib/telegraphOutboxDrainScheduler.js"; // census H157 (3677), one line so no cited line moves; census-telegraph T154 (3655)
// §61 (census-trips TR440): the Trips outbox loop and the trip projection workers, each started as one thing.
import { startRoamCoordinator } from "./server/trips/roamCoordinator.js";
import { startRoamSlateRetention } from "./services/roam/SlateRetention.js";
import { startRoamDeliveryWorker } from "./services/roam/InboxDelivery.js";
import { startTripOutboxWorker } from "./server/trips/outboxWorker.js";
import { startTripProjectionWorkers } from "./server/trips/projectionWorkers/index.js";
import { startPlaceDayLifecycleWorker } from "./lib/places/placeDaysWorker.js";
import { apiShutdown } from "./lib/apiShutdown.js";
assertRequiredEnv(logger);

// ── Crash backstop for fire-and-forget side effects ──────────────────────────
// ~190 call sites launch best-effort work as `void fn(...)`, and not all of
// those callees swallow their own errors: recordTrustEvent (19 unguarded call
// sites) ends with `if (error) throw new Error(...)` on any trust_events write
// failure. Node's default for an unhandled rejection is to TERMINATE the
// process, so one transient Postgres error on a side effect nobody awaited
// would take down the whole API and every in-flight request with it.
//
// Sentry's OnUnhandledRejection integration registers a listener that masks
// this — but lib/sentry.ts is a no-op unless SENTRY_DSN is set, so the
// protection silently vanishes in exactly the environments least likely to
// have a DSN. This backstop must not depend on the error reporter being
// configured.
//
// These promises are best-effort by contract, so the right response is to log
// loudly and keep serving rather than to die. captureException is safe to call
// unconditionally: without a DSN the SDK is inert.
process.on("unhandledRejection", (reason) => {
  logger.error(
    { err: reason },
    "unhandled promise rejection from fire-and-forget work — request unaffected, side effect lost",
  );
  Sentry.captureException(reason);
});

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const server = app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }
  if (apiShutdown.stopping()) return;
  logger.info({ port }, "Server listening"); if (accountDeletionEnabled()) logger.warn({ setting: ACCOUNT_DELETION_SETTING }, "Permanent account deletion is switched ON on this server");
  startDailyBriefCleanup(); startSchedulerHeartbeat(); // schedulerHeartbeat: reported at /healthz/schedulers, line-neutral
  startSuggestionSeenCleanup();
  startWeatherCacheCleanup();
  startDiscoveryCacheCleanup();
  initTelegraphBroadcast();
  initCommentTypingBroadcast();
  startSafeReturnScheduler(); startSafetySignalRedriveScheduler(); // Telegraph §19 P0: re-attempts a help request the door could not tell, for 15 minutes (services/telegraph/safetyNotifications.ts foot)
  startTripProjectionWorkers(); // reminders, live-share expiry, retention sweep — server/trips/projectionWorkers
  startDelayedPostPublisher();
  startCompassAbuseScanScheduler();
  // Periodic Compass Sense evaluator: delivers nudges to opted-in
  // (aware/active) users even when the app is closed. Passive users are
  // never evaluated; all runSense gates (permissions, quiet hours, dedupe,
  // daily caps) apply unchanged.
  startCompassSenseScheduler(); startCompassNoticeScheduler(); // the personal notices of Compass: two flag reads a pass until compass_personal_notices_enabled is on
  startPushRetryWorker();
  startZombieTokenSweeper();
  startEventWaitlistSweeper();
  startEventLifecycleScheduler(); // open|full|waitlist -> started once now >= starts_at; flag-gated (event_start_transition_enabled, seeded FALSE by 2600), fail-closed
  startCallSweepScheduler();
  startIntelligenceGraphScheduler();
  // Deletes location_snapshots past expires_at. The table's only reader already
  // filters on expires_at, so purging expired rows changes no result; without
  // this, raw coordinates accumulated permanently. DELETE is irreversible, so it
  // is gated behind `location_snapshot_purge_enabled` and fails closed —
  // starting it here is safe even before the flag is turned on.
  startLocationSnapshotPurgeScheduler();
  // Sweeps expired intel_state_snapshots. Derived and recomputable, and already
  // invisible to readers once expired, so this is hygiene. Ships with the tables
  // it sweeps so they never repeat the location_snapshots defect (expires_at with
  // no cleanup job). Flag-gated and fail-closed; safe to start before enabling.
  startIntelRetentionScheduler();
  startMapNavigationRetentionScheduler();
  startTripNearbyRetentionScheduler();
  // TTL sweep for the anonymous sensing store (migration 2315). 2315 shipped
  // purge_expired_sensing_contributions and nothing called it, and there is no
  // pg_cron in src/migrations, so without this a short-lived store kept its rows
  // forever — the location_snapshots defect again. Not flag-gated: an expired
  // row here is already invisible (its only reader filters expires_at) and 72h
  // is a structural CHECK, so a flag would only add a way to retain expired
  // personal data. It is gated on the SCHEMA instead — the sweep probes for the
  // table and never calls the RPC where 2315 is not applied. CORRECTED 2026-10-03, on these three lines so no cited line below moves: this used to continue "which today means production, where this is an inert heartbeat", and that is no longer true. 2315 IS applied to production — read-only catalog query on 2026-10-03: table present, RLS on, one policy, zero rows — so the sweep calls the RPC there and the schema gate protects nothing.
  // Zero rows is a fact about traffic, not a gate.
  startSensingRetentionScheduler();
  // The publisher census-sensing §21.4 named as S39/S24's blocker #2: the one
  // caller of publishThroughDifferencingGate outside tests. Three gates, in
  // order, and it refuses on the first today: the contribution policy must
  // grant `surface` (an owner consent act, not a flag), then
  // sensing_publication_enabled (3313, seeded FALSE), then 2315's table must
  // exist. Runs on its own clock so no request can choose when a cohort is
  // published. Inert on every database until the owner acts.
  startSensingPublicationScheduler();
  // Layover crew expiry (L196). Placed here, beside the other schema-gated
  // retention sweep, because it behaves the same way: it probes for 2984's
  // tables and issues no DELETE where they are absent, so on a database
  // without 2984 it is an inert heartbeat rather than a failure. Its 10-minute
  // startup delay sits just after the sensing sweep's 9 deliberately, so the
  // two retention passes do not contend on boot.
  startLayoverCrewExpiryScheduler(); startLayoverAuditRetentionScheduler(); startLayoverPresenceExpiryScheduler(); startLayoverMetricsScheduler(); startLayoverReturnReminderScheduler(); // OD-MAP-4: pseudonymised layover_events leave at retain_until; census L196: expired layover_presence rows (3900) leave at expires_at (on this line so no cited line moves)
  startIntelPromotionScheduler();
  startIntelProjectionScheduler();
  // Telegraph §13.2's two expiry events. §4.3 says availability "expires
  // automatically and revokes across Telegraph, Discovery and Compass", and
  // census T188 records that expiry was evaluated lazily on read and emitted
  // nothing — so a second device kept a FREE NOW chip until somebody refreshed
  // it. This ends the signal and tells its owner, and does the same for a
  // scoped in-thread location share. Not flag-gated: the availability half
  // DELETEs rows every reader already refuses to render, which is a privacy
  // improvement rather than a behaviour change, and the location half only
  // publishes. See server/telegraph/lifecycleScheduler.ts.
  startTelegraphLifecycleScheduler();
  // Memory + Experience Intelligence projector (spec §22): projects canonical
  // facts + the Experience Graph into memory_projections and sweeps expired
  // memory. Flag-gated on memory_projection, fail-closed; a no-op until enabled.
  startMemoryProjectionScheduler();
  // The Memory outbox consumer (H161/H162). Without this call the consumer
  // has no production caller at all, so it is deliberately beside the
  // projection scheduler rather than anywhere else: it drains the outbox that
  // the kernel writes and hands each event to the same rebuild.
  //
  // NOT flag-gated, and that is the safe direction rather than the loose one.
  // An outbox row can only exist if the kernel wrote it, and memory_kernel_enabled
  // is what gates the kernel — so with the flag off this drains zero rows. A
  // second switch's only distinctive state is the bad one: events written, then
  // stranded unacked because the reader was turned off separately.
  startMemoryOutboxScheduler(); startTelegraphOutboxDrainScheduler(); startMemoryDeletionRedriveScheduler(); startHighlightExpiryEventScheduler(); /* census H157: highlight.expired from the clock (3677); one read of two flags a tick until highlight_expiry_events_enabled AND memory_kernel_enabled */ // census-highlights-memories §AF (H193): re-runs dead-lettered §21 deletions hourly; one flag read a tick until memory_deletion_redrive_enabled (3670, seeded FALSE)
  // Trips spec §19.4 projection worker: drains trip_outbox (2420) into the
  // Map-owned trip_map_projections (2520), keyed by event_id and aggregate_version. Flag-gated on trip_map_projection_worker_enabled,
  // fail-closed; a no-op (one flag read a minute) until enabled. Production
  // has no outbox yet, so it has no input there until 2334→2337→2420→2520 apply.
  startRoamDeliveryWorker();
  startRoamSlateRetention();
  startRoamCoordinator();
  startDepartureNotices();
  startTripOutboxWorker(); // drains trip_outbox for every registered consumer — server/trips/outboxWorker
  // Trips spec §5.3 / §21.3 retention: calls 2789's trip_activity_log_prune()
  // and 2791's trip_reservations_forget_raw_text() every six hours while
  // trip_retention_sweep_enabled (2792) is on. Fail-closed; a no-op until then.
  // IG-08 coverage producer: assembles (zone, claim-family) gap snapshots and
  // (when intel_missions is also on) generates mission candidates. Flag-gated on
  // intel_coverage, fail-closed; a no-op until enabled.
  startIntelCoverageScheduler();
  // IG §12 pattern learning producer: nightly, derives recurring cohort patterns
  // from FINALIZED observations into intel_historical_patterns (Table-19 minimums
  // enforced) and writes invalidation tombstones. Flag-gated on
  // intel_pattern_learning, fail-closed; a no-op until enabled.
  startIntelPatternScheduler();
  // IG §21 daily calibration/density report: read-only funnel + density-gate
  // assessment, logged. Flag-gated on intel_calibration_report, fail-closed; a
  // no-op until enabled. Never certifies the gate while inputs are uninstrumented.
  startIntelCalibrationScheduler();
  // IG-10 reward producer: books NON-CASH earned credits to intel_reward_ledger for
  // contributors whose observations reached the served live state. Flag-gated on
  // intel_rewards, fail-closed, idempotent per observation; a no-op until enabled.
  startIntelRewardScheduler();
  // I4a attribution job: joins outcome events (canonical_events, payload.intel)
  // to the served claim's input observations and writes the append-only Table-22
  // ledger (intel_attributions) + scoped trust. Flag-gated on
  // intel_outcome_attribution_enabled, fail-closed, idempotent per outcome;
  // a no-op until enabled. The §15 scoped-trust fold (2278) runs inside that
  // same pass, on the rows it wrote — registered here so the pass is testable
  // without it.
  registerScopedTrustApplier();
  startIntelAttributionScheduler();
  // Purges the Story archive on the owner-decided windows (365d expired, 30d
  // owner-deleted, 30d engagement). Hourly.
  //
  // Safe to start before migration 2998 is applied, and the reason is narrower
  // than "it reports a failure" — it is an ORDER, so say which:
  // enqueueDueStories runs first and filters .not("deleted_at","is",null);
  // PostgREST errors on a column the database lacks; `throw deletedErr` aborts
  // the pass before purgeExpiredEngagement is reached, so nothing is deleted
  // and the tick records the failure. Reordering those two calls would let the
  // engagement purge delete viewers, reactions and replies on a database with
  // no purge ledger behind it. Keep enqueue first.
  startStoryRetentionScheduler(); startDiscoveryServeLogRetentionScheduler(); startRankingDebugSamplePurgeScheduler(); // census-discovery §133 (DV-52): the hourly purge of debug samples, OFF unless ranking_debug_samples_purge_enabled (3922) is TRUE — no retention ruling recorded; census-discovery §120 (3501): hourly purge of public.recommendations rows past the owner's 30-day TESTING retention (created_at), bounded batches, reported at /healthz/schedulers
  startInviteSlotReconciler();
  startInviteSlotSweeper();
  // Reload coordinate-learned city timezones so a restart doesn't reset
  // brand-new cities to UTC. Fail-soft: errors leave the in-memory resolver
  // fully functional, just non-durable.
  void apiShutdown.track(initCityTimezonePersistence(getServiceClient())).then((loaded) => {
    logger.info({ loaded }, "City timezone persistence initialized");
  });
  // startDiscoveryCacheWarmer calls warmUpDiscoveryCache immediately on startup
  // then repeats hourly so the Postgres L2 cache stays warm across restarts.
  startDiscoveryCacheWarmer(port);

  // Stamp generation worker — only when explicitly enabled via env var
  if (process.env.STAMP_WORKER_ENABLED === "true") {
    const intervalMs = Number(process.env.STAMP_WORKER_INTERVAL_MS) || 30_000;
    startWorkerLoop(intervalMs);
  }

  // Visual generation worker — polls generated_visuals for queued jobs,
  // applies exponential-backoff retries, and emits structured analytics.
  // Unconditionally started: it is a low-overhead poller; jobs are only
  // created when generation is explicitly requested via the API.
  startVisualGenerationWorker();
  startHiggsfieldGenerationWorker();

  // FX daily refresh — only when FX_REFRESH_ENABLED=true. Pulls ECB reference
  // rates (frankfurter.dev) into fx_rates once a day so budget conversions stay
  // current without the manual re-run. Best-effort; never blocks startup.
  if (process.env.FX_REFRESH_ENABLED === "true") {
    startFxRefreshLoop(() => getServiceClient(), logger);
  }

  // Periodic XX-catalog sweep: re-keys/merges catalog entries whose country
  // becomes resolvable (static lookup or geocoding for less-known cities).
  // Disable with STAMP_COUNTRY_SWEEP_ENABLED=false.
  startXXCatalogSweeper(() => getServiceClient());

  // Background correction sweep: evicts in-memory geocode entries that were
  // admin-corrected on another instance (corrected_at updated in the DB) so
  // corrections propagate to instances that haven't seen a recent request for
  // the affected city — without waiting for the full 30-day TTL.
  startCorrectionSweep();

  // Creator Activity Score recalculation job — processes stale scores every
  // 4 hours in batches of 500, stale-first. Pure background work; never on
  // the hot path of a live feed request.
  startCreatorActivityScoreScheduler(); startCreatorAttributionScheduler(); startPlaceCooccurrenceRebuildScheduler(); /* §95 */ startDiscoveryTrendRebuildScheduler(); // census-discovery §52 (DV-56): the travel_partner attribution producer, one flag read an hour until creator_attribution_enabled (2922, seeded FALSE) | §84 (DC-07): rebuild_place_momentum every 5 min, one flag read per tick until discovery_trend_rebuild_scheduler_enabled (3475, seeded FALSE)
  // Post → canonical place backfill: resolves existing posts that have a
  // canonical_location_id but no canonical_place_id to the venue-level
  // places table. Stops automatically when the backlog is exhausted.
  startPostPlaceBackfillWorker();

  // Near-duplicate media collapse worker — groups visually-similar post_media
  // images at the same canonical place using 64-bit pHash difference hashing.
  // Runs every 20 minutes; fail-soft (never affects uploads or post creation).
  startMediaDedupWorker(); startMediaProcessingWorker(); startPendingUploadSweepScheduler(); startMessageMediaPartsSweepScheduler(); startForwardMediaSweep(); startVoiceUploadSweep(); startReturningAccountsSweep(); startTrailFareReleaseSweep(() => app.locals.trailFareOwners); startOutcomeRetention(); // census-media §30 (MD338): claims queued/failed media_assets and completes or fails each; one flag read a minute until media_processing_worker_enabled (3338, seeded FALSE). census-discovery §56 (DV-77): the abandoned-upload sweep — removes a postcard upload whose /complete never ran (its unstripped original, parts, poster, then row); hourly, one flag read a pass until media_pending_upload_sweep_enabled (3400, seeded FALSE)

  // Place collections precompute worker — maintains place_best_of,
  // place_top_contributors, and place_living_cache so popular destination
  // pages are served from precomputed rows in milliseconds.
  // Gated by PLACE_COLLECTIONS_WORKER_ENABLED=true.
  startPlaceCollectionsWorker();
  startPlaceDayLifecycleWorker();

  // Daily search-decay flush — writes post-decay category_weights back to
  // compass_user_preferences and resets each signal row's search_weight to
  // the new baseline so repeated profile reads don't each recompute decay.
  // No-ops when SEARCH_SIGNAL_DECAY_DAYS is disabled in feature_flags.
  startCompassSearchDecayFlushScheduler();

  // Viewer-creator fatigue row cleanup — deletes rows older than 30 days so
  // the viewer_creator_fatigue table doesn't grow unbounded.
  startRankingFatigueSweeper();
  // Drives the Trust engine. The engine was fully built but had no driver:
  // `recalculateTrustScore` ran only on admin action, so on production
  // trust_events accumulated while trust_profiles stayed EMPTY and
  // last_recalculated_at was NULL for every user — no score was ever computed,
  // while trust_profiles.overall_score already gates event RSVPs and ranks the
  // buddy marketplace and Pulse. This pass also lifts expired trust_caps
  // (time-limited ceilings were previously permanent) and ends probation whose
  // term has run. Gated behind `trust_engine_enabled` and fails closed — the
  // same gate recordTrustEvent uses, so events and scoring can never disagree.
  startTrustMaintenanceScheduler();
  // Drives the three time-based Rent-a-Buddy booking transitions. The logic
  // existed as POST /api/internal/buddy-requests/expire but had NO caller —
  // referenced only from a test. Without it no unanswered request expires, no
  // dispute window closes (so a completed booking never auto-confirms), and no
  // reported no-show ever escalates to a dispute.
  startBuddyRequestSweeper();
  startEndingNoticeScheduler(); // what both people of a Buddy booking are told, 15 minutes after any ending (4406)
  // Drives the notification pipeline's two scheduled jobs. Neither had a
  // driver: NotificationDigestService.runForAllUsers and
  // NotificationService.expireOldNotifications were reachable ONLY from
  // POST /internal/notifications/{digest,expire}, and nothing in this
  // repository called those routes — no scheduler, no pg_cron (no migration
  // here contains cron.schedule), no CI job. So no daily digest was ever
  // built, and notifications.expires_at was a column every reader honoured
  // and nothing ever acted on. Expiry runs hourly and is probed first so an
  // unreadable table cannot be reported as an empty one; the digest runs on
  // the first tick of each local day and is retried until a pass actually
  // reads the recipient list. Safe on every instance: the delete is
  // idempotent and the digest is claimed per (user, category, day)
  // downstream. NOTIFICATION_MAINTENANCE_DISABLED=1 opts an instance out.
  startNotificationMaintenanceScheduler(); startLayoverExternalEventScheduler();

  // Startup stamp-worker health summary — log pending queue depth and any
  // jobs stuck in `generating` past their lock (a crashed worker never
  // released them) so operators see queue state immediately on deploy.
  apiShutdown.track(queryStampWorkerHealth()).then((health) => {
    if (!health) return; // service client not configured — skip
    logger.info(
      {
        worker_enabled: health.worker_enabled,
        last_success_at: health.last_success_at,
        queue_depth: health.queue_depth,
        stuck_jobs: health.stuck_jobs.length,
      },
      "startup: stamp generation worker health",
    );
    if (health.stuck_jobs.length > 0) {
      logger.warn(
        { stuck_jobs: health.stuck_jobs },
        "startup: stamp generation jobs stuck in 'generating' past lock expiry — worker may have crashed",
      );
    }
    const pending =
      (health.queue_depth["queued"] ?? 0) + (health.queue_depth["generating"] ?? 0);
    if (pending > 0 && !health.worker_enabled) {
      logger.warn(
        { pending },
        "startup: stamp generation queue has pending jobs but STAMP_WORKER_ENABLED is not 'true' — artwork will not be generated",
      );
    }
  }).catch((startupErr) => {
    logger.warn({ err: startupErr }, "startup: could not query stamp worker health");
  });

  // Periodic stamp-worker health monitor — re-checks queue health every
  // 15 minutes so a mid-run stall (stuck jobs, growing backlog) is warned
  // about while the app runs, not only at startup. Warnings are rate-limited
  // to one per type per hour inside the monitor.
  startHealthMonitorLoop(logger);

  // Startup schema-drift check: probes every declared critical column and
  // SQL function against the live schema and logs one consolidated warning
  // naming everything that is missing plus the migration to apply.  See
  // src/lib/schemaDriftCheck.ts for the declared list.
  (async () => {
    const sc = getServiceClient();
    if (!sc) return; // service client not configured — skip
    await apiShutdown.track(runSchemaDriftCheck(sc, logger));
  })().catch((e) =>
    logger.warn({ err: e }, "startup: schema drift check failed to run"),
  );

  // Startup health check — warn if the cleanup job hasn't run recently.
  // Queries the persistent job_health table so the check is accurate across
  // server restarts (not just for the current process lifecycle).
  apiShutdown.track(queryCleanupHealth()).then(({ cleanupStatus, lastRunAt }) => {
    if (cleanupStatus === "critical") {
      logger.error(
        { lastRunAt },
        "startup: cleanup job is critically overdue — check job_health table",
      );
    } else if (cleanupStatus === "overdue") {
      logger.warn(
        { lastRunAt },
        "startup: cleanup job has not run within the expected window — check job_health table",
      );
    }
  }).catch((startupErr) => {
    logger.warn({ err: startupErr }, "startup: could not query cleanup job health");
  });

  // Startup push retry health check — warn if rows have been stuck in the
  // queue for more than 10 minutes, which suggests the worker may be stalled.
  apiShutdown.track(queryPushRetryHealth()).then((health) => {
    if (!health) return; // service client not yet available — skip
    if (health.queued_count > 0 && health.oldest_queued_at) {
      const ageMs = Date.now() - new Date(health.oldest_queued_at).getTime();
      if (ageMs > 10 * 60 * 1_000) {
        logger.warn(
          { queued_count: health.queued_count, oldest_queued_at: health.oldest_queued_at },
          "startup: push_retry_queue has rows older than 10 minutes — worker may be stalled",
        );
      }
    }
    if (health.failed_count > 0) {
      logger.warn(
        { failed_count: health.failed_count },
        "startup: push_retry_queue has failed rows — some push notifications were not delivered",
      );
    }
  }).catch((startupErr) => {
    logger.warn({ err: startupErr }, "startup: could not query push retry queue health");
  });
});
apiShutdown.bind(server, (err) => {
  logger.error({ err }, "Scheduled API job failed");
  Sentry.captureException(err);
});
import { initCommentTypingBroadcast } from "./lib/commentTyping.js"; import { ACCOUNT_DELETION_SETTING, accountDeletionEnabled } from "./services/accountDeletion/deletionSwitch.js";

import { startDepartureNotices } from "./routes/tripLeave.js";
