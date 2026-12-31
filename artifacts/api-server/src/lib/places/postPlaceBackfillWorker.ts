/**
 * postPlaceBackfillWorker — background sweep that resolves existing posts to
 * the venue-level `places` table.
 *
 * Runs every 10 minutes, processes up to 200 rows per tick. Selects posts
 * where canonical_place_id IS NULL AND canonical_location_id IS NOT NULL,
 * attempts resolvePostPlace using the post's own location_name +
 * location_lat/location_lng, and updates canonical_place_id on success.
 *
 * `places` is served to everybody, so resolvePostPlace (./postPlace) adds a place
 * only for a post everybody may see with its place. Every other post here — a
 * postcard draft, a private or a held post — can only be matched to a place that
 * exists, and stays in this selection until there is one. A post whose location
 * was taken off is not selected: it keeps no place.
 *
 * Stops automatically when the backlog reaches 0 (timer cleared).
 *
 * Exported for tests:
 *   runBackfillTick(scOverride?) — one synchronous processing pass.
 *   runGonePostSweep(scOverride?) — one page of the way back: what posts that are
 *   gone left on the shared list (./postPlace, sweepGonePosts).
 */

import { getServiceClient } from "../supabase.js"; import { errorText } from "../logger.js";
import { resolvePostPlace, sweepGonePosts } from "./postPlace.js";
import { classifyBuckets, incrementBucketCounts } from "./bucketClassifier.js";
import { enqueueLivingCacheInvalidation } from "./placeCollections.js";
import { ensurePlaceDay, isEligiblePlaceDayPost } from "./placeDays.js";
import { apiShutdown } from "../apiShutdown.js";
const TICK_INTERVAL_MS = 10 * 60 * 1_000; // 10 minutes
const BATCH_SIZE = 200;

// Persistent run counter (survives across ticks in the same process).
let _runCount = 0;
let _timer: ReturnType<typeof setInterval> | null = null;
/** Where the last full page ended (a post id); null: start at the beginning. */
let _pageAfter: string | null = null;

const BACKLOG_COLUMNS =
  "id, location_name, location_lat, location_lng, location_city, location_country, created_at, visibility, status, post_status, publish_at";

/** The posts still to resolve: a town but no venue, and a location that was not taken off. */
function backlog(sc: any) {
  return sc
    .from("posts")
    .select(BACKLOG_COLUMNS)
    .is("canonical_place_id", null)
    .not("canonical_location_id", "is", null)
    .not("location_privacy_mode", "eq", "hidden");
}

/**
 * A FULL first page may be the same 200 posts on every tick: those that match no
 * place stay in the backlog, and would keep the posts behind them from their turn
 * for ever. Then the backlog is walked by id instead, one page per tick.
 */
async function nextPage(sc: any): Promise<{ data: any[] | null; error: any }> {
  const query = _pageAfter ? backlog(sc).gt("id", _pageAfter) : backlog(sc);
  const result = await query.order("id", { ascending: true }).limit(BATCH_SIZE);
  const rows = result.data ?? [];
  _pageAfter = rows.length === BATCH_SIZE ? rows[rows.length - 1].id : null; // a short page is the last one: start over
  return result;
}

/**
 * One processing tick. Exported so tests can inject a fake client and assert
 * the select-and-update logic without a running timer.
 *
 * Returns { processed, updated, stopped } — `stopped` is true when the backlog
 * was empty (timer has been cleared if it was running).
 */
export async function runBackfillTick(scOverride?: any): Promise<{
  processed: number;
  updated: number;
  stopped: boolean;
}> {
  const sc = scOverride ?? getServiceClient();
  if (!sc) return { processed: 0, updated: 0, stopped: false };

  _runCount++;

  // Select posts that have a city-level canonical location but no venue-level place.
  // We only need the post's own stored coordinates and name — no join required.
  let { data: rows, error } = await backlog(sc).limit(BATCH_SIZE);
  if (!error && rows?.length === BATCH_SIZE) ({ data: rows, error } = await nextPage(sc));

  if (error) {
    console.error(JSON.stringify({
      event: "post_place_backfill.select_error",
      error: errorText(error),
      run: _runCount,
    }));
    return { processed: 0, updated: 0, stopped: false };
  }

  const batch = (rows ?? []) as Array<{
    id: string;
    location_name: string | null;
    location_lat: number | null;
    location_lng: number | null;
    location_city: string | null;
    location_country: string | null;
    created_at: string | null;
    visibility: string | null;
    status: string | null;
    post_status: string | null;
    publish_at: string | null;
  }>;

  if (batch.length === 0) {
    // Backlog empty — log and return; keep the interval alive so posts
    // re-queued by admin "accept" actions are picked up on the next tick
    // without requiring a process restart.
    console.log(JSON.stringify({
      event: "post_place_backfill.backlog_empty",
      run: _runCount,
    }));
    return { processed: 0, updated: 0, stopped: true };
  }

  let updated = 0;

  for (const row of batch) {
    // Skip posts with no location data — can't resolve without name + coords.
    if (!row.location_name || row.location_lat == null || row.location_lng == null) {
      continue;
    }

    try {
      const result = await resolvePostPlace(sc, row.id);

      if (result?.placeId) {
        const { error: updateErr } = await sc
          .from("posts")
          .update({ canonical_place_id: result.placeId })
          .eq("id", row.id)
          .is("canonical_place_id", null); // guard against races

        if (!updateErr) {
          updated++;
          // Enqueue living cache invalidation for this place (best-effort).
          void enqueueLivingCacheInvalidation(result.placeId, sc);
          if (result.listed && isEligiblePlaceDayPost(result.post)) { // a post that does not show its place opens no public day there
            void ensurePlaceDay(sc, result.placeId, new Date(row.created_at ?? Date.now()));
          }
        } else {
          console.warn(JSON.stringify({
            event: "post_place_backfill.update_error",
            post_id: row.id,
            error: errorText(updateErr),
          }));
        }
      }
    } catch (err) {
      // Fail-soft: one bad resolution must not abort the whole batch.
      console.warn(JSON.stringify({
        event: "post_place_backfill.resolve_error",
        post_id: row.id,
        error: errorText(err),
      }));
    }
  }

  console.log(JSON.stringify({
    event: "post_place_backfill.tick_complete",
    processed: batch.length,
    updated,
    run: _runCount,
  }));

  return { processed: batch.length, updated, stopped: false };
}

/**
 * Phase 2: classify posts that have canonical_place_id but haven't been
 * bucket-classified yet, then increment place_coverage_buckets counts.
 *
 * Processes up to BATCH_SIZE posts per tick.
 * Returns { processed, classified } — processed = rows examined,
 * classified = rows that matched at least one bucket.
 * Never throws.
 */
export async function runBucketClassificationTick(scOverride?: any): Promise<{
  processed: number;
  classified: number;
}> {
  const sc = scOverride ?? getServiceClient();
  if (!sc) return { processed: 0, classified: 0 };

  const { data: rows, error } = await sc
    .from("posts")
    .select("id, canonical_place_id, content, category, created_at")
    .eq("bucket_classified", false)
    .not("canonical_place_id", "is", null)
    .order("created_at", { ascending: true })
    .limit(BATCH_SIZE);

  if (error) {
    console.error(JSON.stringify({
      event: "post_bucket_backfill.select_error",
      error: errorText(error),
    }));
    return { processed: 0, classified: 0 };
  }

  const batch = (rows ?? []) as Array<{
    id: string;
    canonical_place_id: string;
    content: string | null;
    category: string | null;
    created_at: string;
  }>;

  if (batch.length === 0) {
    console.log(JSON.stringify({ event: "post_bucket_backfill.backlog_empty" }));
    return { processed: 0, classified: 0 };
  }

  let classified = 0;

  for (const row of batch) {
    try {
      const buckets = classifyBuckets({
        caption:  row.content ?? null,
        category: row.category ?? null,
      });

      const postedAt = row.created_at ?? new Date().toISOString();

      // Attempt to increment bucket counts in place_coverage_buckets.
      const upsertOk = buckets.length === 0
        ? true // nothing to upsert
        : await incrementBucketCounts(sc, row.id, row.canonical_place_id, buckets, postedAt);

      if (upsertOk && buckets.length > 0) classified++;

      // Store classified buckets on the post row.
      // bucket_classified is set true only when there are no matches (genuinely empty)
      // OR when the count upsert succeeded — so a transient DB failure leaves the
      // post available for retry on the next tick.
      await sc
        .from("posts")
        .update({
          post_buckets:      buckets,
          bucket_classified: buckets.length === 0 || upsertOk,
        })
        .eq("id", row.id);
    } catch (err) {
      console.warn(JSON.stringify({
        event: "post_bucket_backfill.classify_error",
        post_id: row.id,
        error: errorText(err),
      }));
    }
  }

  console.log(JSON.stringify({
    event: "post_bucket_backfill.tick_complete",
    processed: batch.length,
    classified,
  }));

  return { processed: batch.length, classified };
}

/** Where the last page of the sweep ended (a reference id); null: start at the beginning. */
let _sweptUpTo: string | null = null;

/** One page of sweepGonePosts per tick, round and round. Never throws: a page that could not be read is read again. */
export async function runGonePostSweep(scOverride?: any): Promise<{ withdrawn: number; waiting: number; failed: number }> {
  const none = { withdrawn: 0, waiting: 0, failed: 0 };
  const sc = scOverride ?? getServiceClient();
  if (!sc) return none;
  try {
    const { next, ...swept } = await sweepGonePosts(sc, _sweptUpTo);
    _sweptUpTo = next;
    if (swept.withdrawn + swept.waiting + swept.failed > 0) console.log(JSON.stringify({ event: "gone_post_sweep.tick_complete", ...swept }));
    return swept;
  } catch (err) {
    console.error(JSON.stringify({ event: "gone_post_sweep.read_error", error: errorText(err) }));
    return none;
  }
}

/**
 * Start the periodic backfill sweep. Safe to call multiple times — a second
 * call while a timer is already running is a no-op.
 */
export function startPostPlaceBackfillWorker(): void {
  if (_timer !== null) return; // already running

  // Run an initial tick immediately, then every TICK_INTERVAL_MS.
  apiShutdown.job(() => runBackfillTick().catch(() => {}));
  apiShutdown.job(() => runBucketClassificationTick().catch(() => {}));
  apiShutdown.job(runGonePostSweep);

  _timer = setInterval(() => {
    apiShutdown.job(() => runBackfillTick().catch(() => {}));
    apiShutdown.job(() => runBucketClassificationTick().catch(() => {}));
    apiShutdown.job(runGonePostSweep);
  }, TICK_INTERVAL_MS);

  console.log(JSON.stringify({
    event: "post_place_backfill.started",
    interval_ms: TICK_INTERVAL_MS,
    batch_size: BATCH_SIZE,
  }));
}
