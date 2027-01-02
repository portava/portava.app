/**
 * Delayed Post Publisher
 *
 * Background job that periodically checks for posts whose delayed-publish window
 * has elapsed and publishes them. Supports two pending states:
 *
 *   pending_location_exit — user has exited the geofence and the confirmation
 *     window has passed (publish_eligible_at is set by POST /api/location/exit-geofence)
 *
 *   pending_delay — user chose a fixed-time delay (publish_after_time ≤ now)
 *
 * Per-post failures are isolated — one bad post never blocks others. Worker health
 * is persisted to the job_health table under key 'delayed_post_publisher'.
 *
 * Configurable via DELAYED_POST_PUBLISH_INTERVAL_MINUTES (default 5).
 */

import { getServiceClient, isServiceClientReady } from "./supabase.js";
import { logger as rootLogger } from "./logger.js";
import { sendPushWithRetry } from "./pushWithRetry.js"; import { afterRelease } from "./postReleaseEffects.js";
import { ensurePlaceDay, isEligiblePlaceDayPost } from "./places/placeDays.js"; import { syncPostPlace } from "./places/postPlace.js"; import { postPlaceWithheld } from "./postSchemas.js"; import { placeWordOf, wordHidesVenue } from "./postPlaceWord.js"; import { withPlaceWords } from "./postPlaceWordRead.js"; import { resolveAccountRestriction } from "./accountStateGate.js"; import { ACCOUNT_DELETION_STARTED, erasureStarted } from "./accountErasureGate.js"; // same line: cited by line

const logger = rootLogger.child({ job: "DelayedPostPublisher" });
import { apiShutdown } from "./apiShutdown.js";
// ── Config ────────────────────────────────────────────────────────────────────

export function parsePublishIntervalMinutes(raw: string | undefined): number {
  const parsed = raw !== undefined ? parseFloat(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 5;
}

const PUBLISH_INTERVAL_MINUTES = parsePublishIntervalMinutes(
  process.env.DELAYED_POST_PUBLISH_INTERVAL_MINUTES,
);

export const PUBLISH_INTERVAL_MS = PUBLISH_INTERVAL_MINUTES * 60 * 1_000;
export const PUBLISH_STARTUP_DELAY_MS = 60 * 1_000; // 1 min after boot

// ── Test-only client injection ────────────────────────────────────────────────

let _testClient: any = null;

export function _setTestClient(client: any | null): void {
  _testClient = client;
}

function resolveClient(): any | null {
  return _testClient ?? (isServiceClientReady ? getServiceClient() : null);
}

// ── Publish counter (for tests) ───────────────────────────────────────────────

export let _publishCallCount = 0;

// ── Push notification helpers ─────────────────────────────────────────────────

async function fetchPushToken(db: any, userId: string): Promise<string | null> {
  const { data, error } = await db
    .from("profiles")
    .select("expo_push_token")
    .eq("id", userId)
    .maybeSingle();
  if (error) {
    logger.warn({ err: error, userId }, "delayedPostPublisher: push token lookup failed");
    return null;
  }
  return (data?.expo_push_token as string | null) ?? null;
}

function buildNotificationBody(post: any): string {
  // Use only the privacy-safe label — public_location_label is the field
  // the server populates based on location_privacy_mode (city name or blurred
  // area label). Never use venue_name directly as it may be more precise
  // than the user's chosen privacy mode allows.
  const label = (post.public_location_label as string | null) ?? null;
  return label ? `Your post at ${label} is now live` : "Your post is now live";
}

// ── Core publish logic ────────────────────────────────────────────────────────

/**
 * Publish a single eligible post. Sets post_status='published', published_at=now(),
 * optionally copies public coordinates, and appends a 'published' event.
 *
 * Returns true when the DB row was successfully updated, false on failure.
 * Callers must check the return value before sending follow-up side-effects
 * (e.g. push notifications) to avoid notifying users for posts that did not
 * actually transition to published.
 */
async function publishPost(db: any, read: any): Promise<boolean> {
  const now = new Date().toISOString(), [post] = await withPlaceWords<any>(db, [read], null, { orThrow: true }); // unreadable: the next tick tries again

  // Reveal coordinates only when the user opted in to exact-location mode, and
  // their settings do not say less. Otherwise public_lat/lng remain null.
  const revealCoords = !wordHidesVenue(placeWordOf(post)) && (
    post.location_privacy_mode === "none" ||
    post.location_privacy_mode === "delayed_until_exit" ||
    post.location_privacy_mode === "delayed_until_time");

  const patch: Record<string, unknown> = {
    post_status: "published",
    published_at: now,
  };
  if (revealCoords && post.original_lat != null) {
    patch.public_lat = post.original_lat;
    patch.public_lng = post.original_lng;
  }

  // Only while the post is still as this tick read it, and still due: an author who cancelled it,
  // released it, archived it, took its location off or put it off to a later time in the meantime wins.
  const { data: moved, error } = await db.from("posts").update(patch).eq("id", post.id)
    .eq("post_status", post.post_status).eq("status", "active").eq("location_privacy_mode", post.location_privacy_mode).lte("publish_eligible_at", now).select("id");

  if (error) {
    logger.warn({ err: error, postId: post.id }, "delayedPostPublisher: failed to publish post");
    return false;
  }
  if (!moved?.length) { logger.info({ postId: post.id }, "delayedPostPublisher: changed by its author since this tick read it; left alone"); return false; }
  // Append published event (non-fatal)
  {
    const { error: evtError } = await db.from("delayed_post_location_events").insert({
      post_id: post.id,
      user_id: post.author_id,
      event_type: "published",
      metadata: { trigger: post.post_status, worker: true },
    });
    if (evtError) {
      logger.warn({ err: evtError, postId: post.id }, "delayedPostPublisher: published event write failed (non-fatal)");
    }
  }

  logger.info({ postId: post.id, mode: post.location_privacy_mode }, "delayedPostPublisher: post published");
  // A held post could only be MATCHED to a place; now that the publish transition has
  // committed it adds its own, if it may (lib/places/postPlace), and only now does
  // the canonical local day materialize, so pending activity never exposes a day.
  const placeId = (await syncPostPlace(db, post.id)).placeId ?? post.canonical_place_id, released = { ...post, ...patch };
  if (placeId && isEligiblePlaceDayPost(released) && !postPlaceWithheld(released)) await ensurePlaceDay(db, placeId, new Date(post.created_at ?? now));
  await afterRelease(db, post.id, logger); return true;
}

/**
 * Check whether the post author has an active Safe Return session.
 * If so, the post is held until Safe Return completes or expires.
 *
 * `null` = the check could not be made, and the caller HOLDS the post for
 * this tick (census-trust §31). This used to answer `false` on a read error —
 * "fail open — don't hold post forever on a DB error" — so an unreadable
 * safe_return_sessions published the post, copying its original coordinates
 * to the public columns, for a user who might be in the middle of a Safe
 * Return. The post is not held forever: it stays eligible, and the next tick
 * (every few minutes) publishes it as soon as the read answers.
 */
async function hasActiveSafeReturn(db: any, userId: string): Promise<boolean | null> {
  const { data, error } = await db
    .from("safe_return_sessions")
    .select("id")
    .eq("user_id", userId)
    .eq("status", "active")
    .limit(1)
    .maybeSingle();
  if (error) {
    logger.warn({ err: error, userId }, "delayedPostPublisher: Safe Return check failed — HOLDING the post this tick");
    return null;
  }
  return !!data;
}

/**
 * Main worker tick: find all eligible posts and publish them.
 * Errors per post are isolated; the job never throws.
 */
export async function runDelayedPostPublisher(opts?: { client?: any }): Promise<{
  published: number;
  skipped: number;
  errors: number;
}> {
  _publishCallCount++;
  const db = (opts && "client" in opts) ? opts.client : resolveClient();  // honor explicit null (was: ?? swallowed it)

  if (!db) {
    logger.warn("delayedPostPublisher: service client not ready — skipping");
    return { published: 0, skipped: 0, errors: 0 };
  }

  const now = new Date().toISOString();

  // Query posts that are ready to publish
  const { data: posts, error: queryErr } = await db
    .from("posts")
    .select("id, author_id, canonical_place_id, created_at, visibility, status, publish_at, location_privacy_mode, original_lat, original_lng, post_status, public_location_label, venue_name")
    .eq("status", "active").is("deleted_at", null).in("post_status", ["pending_location_exit", "pending_delay"]) // one that was deleted or archived while it waited does not go out, and its author is not told so
    .lte("publish_eligible_at", now);

  if (queryErr) {
    logger.error({ err: queryErr }, "delayedPostPublisher: query failed");
    await persistJobHealth(db, now, false);
    return { published: 0, skipped: 0, errors: 1 };
  }

  const eligible: any[] = posts ?? [];
  let published = 0;
  let skipped = 0;
  let errors = 0;

  for (const post of eligible) {
    if (apiShutdown.stopping()) break;
    try {
      // HOLD a banned or suspended author's post. This job publishes on the
      // author's behalf, so a restriction must stop it exactly as the gate stops
      // the author's own request (lib/accountStateGate.ts — the same read). The
      // post stays pending and publishes on a later tick once the restriction
      // expires or is lifted. An UNREADABLE state holds too, retried next tick:
      // publishing on an unread ban is the failure this read exists to prevent.
      // Logged, not written as an event row: a ban can last indefinitely and
      // this runs every tick.
      const authorState = await resolveAccountRestriction(db, post.author_id);
      if (authorState.state === "unavailable" || authorState.restriction.kind !== "none" || await erasureStarted(db, post.author_id, authorState.accountStatus)) { // nor once permanent deletion has started: an attempt that failed leaves the post there
        const reason = authorState.state === "unavailable" ? "account_state_unavailable" : authorState.restriction.kind !== "none" ? `account_${authorState.restriction.kind}` : `${ACCOUNT_DELETION_STARTED}_or_unreadable`;
        logger.warn({ postId: post.id, reason }, "delayedPostPublisher: holding — author restricted or being deleted, or account state unreadable");
        skipped++;
        continue;
      }

      // Hold post if user has active Safe Return — or if that cannot be read.
      const held = await hasActiveSafeReturn(db, post.author_id);
      if (held === null) {
        errors++;
        continue;
      }
      if (held) {
        logger.info({ postId: post.id }, "delayedPostPublisher: holding — Safe Return active");
        skipped++;

        // Log worker_skipped event so operators can see holds (non-fatal)
        const { error: skipEvtError } = await db.from("delayed_post_location_events").insert({
          post_id: post.id,
          user_id: post.author_id,
          event_type: "worker_skipped",
          metadata: { reason: "safe_return_active" },
        });
        if (skipEvtError) {
          logger.warn({ err: skipEvtError, postId: post.id }, "delayedPostPublisher: worker_skipped event write failed (non-fatal)");
        }

        continue;
      }

      const ok = await publishPost(db, post);
      if (!ok) {
        errors++;
        continue;
      }
      published++;

      // Send push notification only on confirmed publish success.
      // Fire-and-forget — never blocks publish count or throws.
      fetchPushToken(db, post.author_id).then((token) => {
        sendPushWithRetry(db, { userId: post.author_id, tokens: [token] }, {
          title: "Post published",
          body: buildNotificationBody(post),
          data: { screen: "post", postId: post.id },
        }).catch(() => {});
      }).catch(() => {});

    } catch (err) {
      logger.error({ err, postId: post.id }, "delayedPostPublisher: per-post error");
      errors++;
    }
  }

  logger.info({ published, skipped, errors }, "delayedPostPublisher: tick complete");
  await persistJobHealth(db, now, true);

  return { published, skipped, errors };
}

/**
 * Record the tick. `last_run_at` is every tick; `last_success_at` only a tick
 * whose selection query answered. A failed query used to write exactly the row
 * a good tick wrote, so a publisher that could not read a single post looked
 * healthy on /api/healthz/delayed-publish, and `last_success_at` was never
 * written at all (production job_health, 2026-10-23: last_success_at null).
 */
async function persistJobHealth(db: any, runAt: string, succeeded: boolean): Promise<void> {
  const row: Record<string, string> = { job: "delayed_post_publisher", last_run_at: runAt, updated_at: runAt };
  if (succeeded) row.last_success_at = runAt;
  const { error } = await db
    .from("job_health")
    .upsert(row, { onConflict: "job" });
  if (error) {
    logger.warn({ err: error }, "delayedPostPublisher: could not persist job health");
  }
}

// ── Health query (for /api/healthz/delayed-publish) ───────────────────────────

type PublisherStatusLevel = "ok" | "overdue" | "critical";

/**
 * Classify the publisher job's staleness.
 *
 * | Elapsed since last run       | Status   |
 * |------------------------------|----------|
 * | < interval + 5 min grace     | ok       |
 * | interval + 5 min to 4×       | overdue  |
 * | ≥ 4 × interval, or null      | critical |
 *
 * For a default 5-min job: ok < 10 min, overdue 10–20 min, critical ≥ 20 min.
 */
export function computePublisherStatus(lastRunAt: string | null): PublisherStatusLevel {
  if (!lastRunAt) return "critical";
  const elapsed = Date.now() - new Date(lastRunAt).getTime();
  const overdueMs  = PUBLISH_INTERVAL_MS + 5 * 60 * 1_000;
  const criticalMs = 4 * PUBLISH_INTERVAL_MS;
  if (elapsed < overdueMs)  return "ok";
  if (elapsed < criticalMs) return "overdue";
  return "critical";
}

/**
 * Query the persistent `job_health` table for the delayed post publisher's last
 * run time. Falls back to critical/null when the client is unavailable or the
 * table row doesn't exist yet (first boot before the first tick).
 */
export async function queryPublisherHealth(): Promise<{
  publisherStatus: PublisherStatusLevel;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
}> {
  const db = resolveClient();
  if (!db) return { publisherStatus: "critical", lastRunAt: null, lastSuccessAt: null };

  try {
    const { data, error } = await db
      .from("job_health")
      .select("last_run_at, last_success_at")
      .eq("job", "delayed_post_publisher")
      .maybeSingle();

    if (error || !data) return { publisherStatus: "critical", lastRunAt: null, lastSuccessAt: null };

    const lastRunAt = ((data as any).last_run_at as string | null) ?? null;
    const lastSuccessAt = ((data as any).last_success_at as string | null) ?? null;
    // Judged on the last SUCCESS: a tick whose query failed published nothing, however recently it ran.
    return { publisherStatus: computePublisherStatus(lastSuccessAt), lastRunAt, lastSuccessAt };
  } catch {
    return { publisherStatus: "critical", lastRunAt: null, lastSuccessAt: null };
  }
}

// ── Scheduler ────────────────────────────────────────────────────────────────

export function startDelayedPostPublisher(): ReturnType<typeof setInterval> {
  const initial = setTimeout(() => {
    apiShutdown.job(() => runDelayedPostPublisher().catch(() => {}));
  }, PUBLISH_STARTUP_DELAY_MS);

  const interval = setInterval(() => {
    apiShutdown.job(() => runDelayedPostPublisher().catch(() => {}));
  }, PUBLISH_INTERVAL_MS);

  interval.unref();
  if (typeof (initial as any).unref === "function") (initial as any).unref();

  logger.info(
    { intervalMinutes: PUBLISH_INTERVAL_MS / 60_000 },
    "delayedPostPublisher: scheduler started",
  );

  return interval;
}
