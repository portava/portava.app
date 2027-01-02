/**
 * Current registry: 83 schedulers; 32 reported, 14 durable, 49 with no trace (the trip departure notices, which only log, and the three Roam workers — coordinator, delivery worker, slate retention — report nothing yet; the retired automatic account-erasure scheduler left the no-trace set and the Higgsfield generation worker reports).
 * Which background schedulers this process starts, and how anyone could tell
 * whether each one is still running.
 *
 * ── WHY THIS FILE EXISTS ─────────────────────────────────────────────────────
 * `index.ts` starts 69 schedulers at boot (68 until the scheduler heartbeat, which reports and writes job_health so the 45 holds; 66 until layover lane 5's presence expiry sweep, census L196, which like the crew sweep leaves no trace; 64 until the Telegraph safety re-drive (Fable pass 3 §1.1), which reports and writes job_health; 63 until lane T-REL's message-media parts sweep, which reports; 62 until lane T-REL's Telegraph outbox drainer and 61 until H-REST's highlight expiry events, each of which reports and writes job_health; 60 until both lane R's layover audit retention sweep and lane H's Memory deletion redrive were merged, 58 until #549; each of those three reports, and the redrive also writes job_health). Every one is a `setInterval` inside
 * the process, and `.replit` sets `deploymentTarget = "autoscale"`, which
 * suspends a container after fifteen idle minutes; a suspended container's
 * event loop does not advance. On 2026-09-30 15:28 all 58 stopped together and
 * nothing said so for fifty-four hours.
 *
 * `GET /healthz/schedulers` already refuses to launder the jobs it knows about:
 * it keeps "healthy", "failing", "stale", "never_ran" and "unknown" apart, and
 * answers 503 rather than making an operator parse a body. What it could not
 * say was how much it was NOT looking at. It reported eleven jobs out of
 * fifty-eight started, and an aggregate over eleven reads exactly like an
 * aggregate over all of them. That is the same defect one level up: not a job
 * that lies about itself, but a surface that lies about its own scope.
 *
 * So this file is the denominator. It is deliberately a plain list rather than
 * anything clever, because `check:scheduler-coverage` has to be able to compare
 * it against the tree:
 *
 *   `start`       the function `index.ts` calls. The guard asserts this set is
 *                 EXACTLY the set of `start…()` statements in `index.ts`, in
 *                 both directions, so a scheduler added without a row here
 *                 fails the build rather than quietly joining the 45.
 *   `reportedAs`  the job names this scheduler contributes to
 *                 `GET /healthz/schedulers`. The guard asserts each one appears
 *                 as a `job: "…"` literal in `routes/health.ts`, and that every
 *                 such literal is claimed by exactly one row.
 *   `persists`    the `public.job_health` keys it writes. Durable: it survives
 *                 the restart that clears every in-memory counter. The guard
 *                 asserts the owning file really writes `job_health`, and that
 *                 every non-test file writing `job_health` is claimed here.
 *
 * A row with NEITHER field is a job whose stopping leaves no trace anywhere:
 * no row to go stale, no counter to read, nothing an operator or an alert could
 * notice. There are 45 of those, and that number is the point of this file.
 * It was 46 until `startHealthMonitorLoop` began writing its own
 * `stamp_health_monitor` row; the monitor reported to the logger only, and logs
 * on this host are not retained anywhere queryable, so nothing outside the
 * process could establish that it had run at all.
 *
 * ── WHAT THIS FILE IS NOT ────────────────────────────────────────────────────
 * It is not a fix. Knowing that 45 jobs are unobservable does not make them
 * observable, and it does nothing at all about the suspension that stops all
 * 58 — that needs either an always-on host or an external trigger per job, and
 * both are the owner's call, not a default anyone should pick in a registry.
 * Nobody has yet assessed which of the 45 are time-critical.
 *
 * It also does not claim 58 is the number of LOOPS. `startTripProjectionWorkers`
 * starts several workers behind one call, and this list counts the call, which
 * is what `index.ts` can be checked against. Where such a call owns a job that
 * does report, the row says so — `tripCrewLiveShareScheduler` and
 * `crew_live_share_cleanup` both arrive through that one entry.
 */

export interface SchedulerRow {
  /** The `start…()` function `index.ts` calls. */
  start: string;
  /** Job names this scheduler contributes to `GET /healthz/schedulers`. */
  reportedAs?: readonly string[];
  /** `public.job_health` keys it writes, which survive a restart. */
  persists?: readonly string[];
}

/**
 * Every scheduler `index.ts` starts, in the order `start…()` sorts.
 * Kept identical to `index.ts` by `check:scheduler-coverage`.
 */
export const STARTED_SCHEDULERS: readonly SchedulerRow[] = [
  { start: "startBuddyRequestSweeper", reportedAs: ["rentBuddyRequestSweeper"] },
  { start: "startCallSweepScheduler", reportedAs: ["callSweepScheduler"] },
  { start: "startCompassAbuseScanScheduler" },
  { start: "startCompassSearchDecayFlushScheduler" },
  { start: "startCompassSenseScheduler" }, { start: "startCompassNoticeScheduler", reportedAs: ["compassNotices"], persists: ["compass_notices"] },
  { start: "startCorrectionSweep" },
  { start: "startCreatorActivityScoreScheduler" },
  { start: "startCreatorAttributionScheduler" },
  { start: "startDailyBriefCleanup", reportedAs: ["dailyBriefCleanup"], persists: ["cleanup"] },
  { start: "startDelayedPostPublisher", persists: ["delayed_post_publisher"] }, { start: "startDepartureNotices" }, // routes/tripLeave.ts: polls only with TRIP_DEPARTURE_NOTICE_WORKER=1; a failed pass is a log line, so 48 -> 49; line-neutral
  { start: "startDiscoveryCacheCleanup" },
  { start: "startDiscoveryCacheWarmer" },
  { start: "startDiscoveryServeLogRetentionScheduler", reportedAs: ["discoveryServeLogRetention"], persists: ["discoveryServeLogRetention"] },
  { start: "startDiscoveryTrendRebuildScheduler" }, { start: "startEndingNoticeScheduler", reportedAs: ["rentBuddyEndingNotices"] }, // 4406; line-neutral
  { start: "startEventLifecycleScheduler" },
  { start: "startEventWaitlistSweeper", reportedAs: ["eventWaitlistSweeper"] },
  { start: "startFxRefreshLoop" },
  { start: "startHealthMonitorLoop", persists: ["stamp_health_monitor"] }, { start: "startHighlightExpiryEventScheduler", reportedAs: ["highlightExpiryEvents"], persists: ["highlightExpiryEvents"] }, // census H157 (3677): reports and writes job_health, so the 45 holds; line-neutral
  { start: "startIntelAttributionScheduler" },
  { start: "startHiggsfieldGenerationWorker", reportedAs: ["higgsfieldGeneration"] },
  { start: "startIntelCalibrationScheduler" },
  { start: "startIntelCoverageScheduler" },
  { start: "startIntelPatternScheduler" },
  { start: "startIntelProjectionScheduler" },
  { start: "startIntelPromotionScheduler" },
  { start: "startMapNavigationRetentionScheduler" },
  { start: "startTripNearbyRetentionScheduler", reportedAs: ["tripNearbyRetention"] },
  { start: "startForwardMediaSweep", reportedAs: ["telegraphForwardMediaSweep"] }, { start: "startVoiceUploadSweep", reportedAs: ["voiceUploadSweep"] }, { start: "startReturningAccountsSweep", reportedAs: ["returningAccounts"] }, { start: "startTrailFareReleaseSweep", reportedAs: ["trailFareRelease"] },
  { start: "startOutcomeRetention", reportedAs: ["telegraphOutcomeRetention"] },
  { start: "startIntelRetentionScheduler" },
  { start: "startIntelRewardScheduler" },
  { start: "startIntelligenceGraphScheduler" },
  { start: "startInviteSlotReconciler", reportedAs: ["inviteSlotReconciler"] },
  { start: "startInviteSlotSweeper", reportedAs: ["inviteSlotSweeper"] },
  { start: "startLayoverCrewExpiryScheduler" }, { start: "startLayoverAuditRetentionScheduler", reportedAs: ["layoverAuditRetention", "layoverSnapshotCompaction"], persists: ["layoverSnapshotCompaction"] },
  { start: "startLayoverExternalEventScheduler" }, { start: "startLayoverPresenceExpiryScheduler" }, { start: "startLayoverMetricsScheduler", reportedAs: ["layoverMetrics"] }, { start: "startLayoverReturnReminderScheduler", reportedAs: ["layoverReturnReminders"] }, // census L196 presence half (3900): unobservable like the crew sweep, so 44 -> 45; line-neutral
  { start: "startLocationSnapshotPurgeScheduler" },
  { start: "startMediaDedupWorker" },
  { start: "startMediaProcessingWorker" },
  { start: "startMemoryOutboxScheduler" }, { start: "startMemoryDeletionRedriveScheduler", reportedAs: ["memoryDeletionRedrive"], persists: ["memoryDeletionRedrive"] }, // census-highlights-memories §AF (H193) + §AV: reports and writes job_health, so the 45 holds; line-neutral
  { start: "startMemoryProjectionScheduler" },
  { start: "startNotificationMaintenanceScheduler", reportedAs: ["notificationMaintenanceScheduler"] },
  { start: "startPendingUploadSweepScheduler" }, { start: "startMessageMediaPartsSweepScheduler", reportedAs: ["messageMediaPartsSweep"] }, // census-telegraph T223 (3656): raw message-media parts past their cutoff; line-neutral
  { start: "startPlaceCollectionsWorker", reportedAs: ["placeCollectionsStaleSweep"] }, // owner ruling 2026-10-17: backlog, max wait and failures at /healthz/schedulers
  { start: "startPlaceCooccurrenceRebuildScheduler" },
  { start: "startPlaceDayLifecycleWorker" },
  { start: "startPostPlaceBackfillWorker" },
  { start: "startPushRetryWorker" },
  { start: "startRankingDebugSamplePurgeScheduler", reportedAs: ["rankingDebugSamplePurge"], persists: ["rankingDebugSamplePurge"] }, // census-discovery §133 (DV-52): reports and writes job_health, so the 45 holds and 68 are started
  { start: "startRankingFatigueSweeper" },
  { start: "startRoamCoordinator" },
  { start: "startRoamDeliveryWorker" },
  { start: "startRoamSlateRetention" },
  { start: "startSafeReturnScheduler" }, { start: "startSafetySignalRedriveScheduler", reportedAs: ["safetySignalRedrive"], persists: ["safetySignalRedrive"] }, { start: "startSchedulerHeartbeat", reportedAs: ["schedulerHeartbeat"], persists: ["scheduler_heartbeat"] }, // Fable pass 3 §1.1: reports and writes job_health, so the 45 holds; lib/schedulerHeartbeat.ts: one beat a minute for the whole process, so a stop of all 69 at once is measured (45 holds); line-neutral
  { start: "startSensingPublicationScheduler" },
  { start: "startSensingRetentionScheduler" },
  { start: "startStoryRetentionScheduler", reportedAs: ["storyRetention"], persists: ["storyRetention"] },
  { start: "startSuggestionSeenCleanup", reportedAs: ["suggestionSeenCleanup"] },
  { start: "startTelegraphLifecycleScheduler" }, { start: "startTelegraphOutboxDrainScheduler", reportedAs: ["telegraphOutboxDrain"], persists: ["telegraphOutboxDrain"] }, // census-telegraph T154 (3655): reports and writes job_health; line-neutral
  { start: "startTripOutboxWorker" },
  { start: "startTripProjectionWorkers", reportedAs: ["tripCrewLiveShareScheduler"], persists: ["crew_live_share_cleanup"] },
  { start: "startTrustMaintenanceScheduler" },
  { start: "startVisualGenerationWorker" },
  { start: "startWeatherCacheCleanup" },
  { start: "startWorkerLoop" },
  { start: "startXXCatalogSweeper" },
  { start: "startZombieTokenSweeper", reportedAs: ["zombieTokenSweeper"] },
] as const;

/** What `GET /healthz/schedulers` can and cannot see, counted from the list above. */
export interface SchedulerCoverage {
  /** Schedulers `index.ts` starts. */
  started: number;
  /** Of those, how many contribute at least one job to this endpoint. */
  reported: number;
  /**
   * Of those, how many write a `public.job_health` row. This is the only count
   * that survives a restart: an in-memory counter comes back cleared, so a
   * missed window is indistinguishable from a fresh process.
   */
  persisted: number;
  /**
   * Schedulers with neither — stopping leaves no trace an operator could read.
   * Named, not just counted, because a number invites rounding and a name
   * invites fixing.
   */
  unobservable: readonly string[];
}

export function schedulerCoverage(
  rows: readonly SchedulerRow[] = STARTED_SCHEDULERS,
): SchedulerCoverage {
  const unobservable = rows
    .filter((r) => (r.reportedAs?.length ?? 0) === 0 && (r.persists?.length ?? 0) === 0)
    .map((r) => r.start);
  return {
    started: rows.length,
    reported: rows.filter((r) => (r.reportedAs?.length ?? 0) > 0).length,
    persisted: rows.filter((r) => (r.persists?.length ?? 0) > 0).length,
    unobservable,
  };
}
